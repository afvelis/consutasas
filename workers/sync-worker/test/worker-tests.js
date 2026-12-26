/**
 * Test standalone del Worker de sincronización (consutasas-sync).
 *
 * Ejecutar: node workers/sync-worker/test/worker-tests.js
 *
 * Sin red y sin D1 real: `env.DB` es un stub en memoria que despacha por el
 * texto de la SQL (el Worker centraliza sus consultas en `SQL` justamente para
 * que el stub sea confiable) y `batch()` es atómico como en D1.
 *
 * Incluye el TEST CRUZADO contra `webapp/assets/engine.js`: `canonicalJson` y
 * SHA-256 del Worker deben dar exactamente lo mismo que el motor (si divergen,
 * la cadena del libro deja de verificar en el cliente), y un movimiento creado
 * por `appendMovement` debe recibir del Worker el mismo hash.
 */

import worker, {
  canonicalJson as workerCanonicalJson,
  sha256Hex as workerSha256Hex,
  movementHash as workerMovementHash,
  GENESIS as WORKER_GENESIS,
} from '../src/index.js';
import engine from '../../../webapp/assets/engine.js';

const WORKER_BASE = 'https://sync.example';
const TOKEN = 'sync_test_token_no_debe_salir';
const ORIGIN_PROD = 'https://afvelis.github.io';

let passed = 0;
let failed = 0;
/** Cuerpos de respuesta vistos (assert explícito de que el token nunca sale). */
const respuestasVistas = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function caso(name, fn) {
  try {
    await fn();
    console.log('  ✓ ' + name);
    passed++;
  } catch (e) {
    console.log('  ✗ ' + name + ': ' + (e && e.message));
    failed++;
  }
}

// ==================== Stub de D1 en memoria ====================

/**
 * Base D1 simulada: tablas `movements`, `meta_doc`, `meta_history` con el
 * esquema real (incluidos los índices únicos de hash y client_id). Devuelve
 * `prepare(sql).bind(...).first()/.all()/.run()` y `batch()` (transaccional:
 * snapshot + rollback si un statement lanza).
 */
function crearDB() {
  const state = { movements: [], meta_doc: null, meta_history: [] };
  /** Interferencias programables por caso (ver `db.gancho`). */
  const ganchos = [];

  function porSeq(seq) {
    return state.movements.find((f) => f.seq === seq) || null;
  }
  function ordenados() {
    return state.movements.slice().sort((a, b) => a.seq - b.seq);
  }
  function normalizar(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
  }

  /** Ejecuta los ganchos que correspondan a la fase (antes/después de la SQL). */
  function correrGanchos(q, args, despues) {
    for (let i = 0; i < ganchos.length; i++) {
      const g = ganchos[i];
      if (g.despues !== despues || !g.re.test(q)) continue;
      if (g.unaVez) ganchos.splice(i, 1);
      g.accion(state, args);
      return;
    }
  }

  /** Ejecuta una SQL del Worker. `first` = fila o null; `all` = filas; `changes` = filas afectadas. */
  function ejecutar(sql, args) {
    const q = normalizar(sql);
    const ok = (extra) => Object.assign({ first: null, all: [], changes: 0 }, extra);

    if (/^SELECT seq, hash FROM movements ORDER BY seq DESC LIMIT 1$/i.test(q)) {
      const desc = ordenados().reverse();
      return ok({ first: desc.length ? { seq: desc[0].seq, hash: desc[0].hash } : null });
    }
    if (/^SELECT seq, payload FROM movements WHERE client_id = \? LIMIT 1$/i.test(q)) {
      const fila = state.movements.find((f) => f.client_id === args[0]) || null;
      return ok({ first: fila ? { seq: fila.seq, payload: fila.payload } : null });
    }
    if (/^SELECT seq FROM movements WHERE seq = \? LIMIT 1$/i.test(q)) {
      const fila = porSeq(args[0]);
      return ok({ first: fila ? { seq: fila.seq } : null });
    }
    if (/^SELECT payload FROM movements WHERE seq > \? ORDER BY seq ASC LIMIT \?$/i.test(q)) {
      const filas = ordenados()
        .filter((f) => f.seq > args[0])
        .slice(0, args[1])
        .map((f) => ({ payload: f.payload }));
      return ok({ all: filas });
    }
    if (/^SELECT payload FROM movements ORDER BY seq ASC$/i.test(q)) {
      return ok({ all: ordenados().map((f) => ({ payload: f.payload })) });
    }
    if (/^DELETE FROM movements WHERE NOT EXISTS \(SELECT 1 FROM meta_doc WHERE id = 1\)$/i.test(q)) {
      // Guarda del bootstrap: con meta_doc presente no borra nada.
      if (state.meta_doc) return ok({});
      const antes = state.movements.length;
      state.movements = [];
      return ok({ changes: antes });
    }
    if (/^INSERT INTO movements \(seq, hash, client_id, payload, created_at\) VALUES \(\?, \?, \?, \?, \?\) ON CONFLICT\(seq\) DO NOTHING$/i.test(q)) {
      const [seq, hash, clientId, payload, createdAt] = args;
      if (porSeq(seq)) return ok({}); // ON CONFLICT(seq) DO NOTHING
      if (clientId != null && state.movements.some((f) => f.client_id === clientId)) {
        throw new Error('UNIQUE constraint failed: movements.client_id');
      }
      if (state.movements.some((f) => f.hash === hash)) {
        throw new Error('UNIQUE constraint failed: movements.hash');
      }
      state.movements.push({ seq, hash, client_id: clientId, payload, created_at: createdAt });
      return ok({ changes: 1 });
    }
    if (/^INSERT INTO movements \(seq, hash, client_id, payload, created_at\) SELECT \?, \?, NULL, \?, \? WHERE NOT EXISTS \(SELECT 1 FROM meta_doc WHERE id = 1\)$/i.test(q)) {
      // Guarda del bootstrap: con meta_doc presente no inserta (0 filas).
      if (state.meta_doc) return ok({});
      const [seq, hash, payload, createdAt] = args;
      if (porSeq(seq)) throw new Error('UNIQUE constraint failed: movements.seq');
      if (state.movements.some((f) => f.hash === hash)) throw new Error('UNIQUE constraint failed: movements.hash');
      state.movements.push({ seq, hash, client_id: null, payload, created_at: createdAt });
      return ok({ changes: 1 });
    }
    if (/^SELECT rev, payload FROM meta_doc WHERE id = 1$/i.test(q)) {
      return ok({ first: state.meta_doc ? { rev: state.meta_doc.rev, payload: state.meta_doc.payload } : null });
    }
    if (/^INSERT INTO meta_doc \(id, rev, payload, updated_at\) VALUES \(1, \?, \?, \?\) ON CONFLICT\(id\) DO UPDATE SET rev = excluded\.rev, payload = excluded\.payload, updated_at = excluded\.updated_at WHERE meta_doc\.rev = \?$/i.test(q)) {
      const [rev, payload, updatedAt, baseRev] = args;
      if (!state.meta_doc) {
        // Sin fila previa el ON CONFLICT(id) no aplica: INSERT plano.
        state.meta_doc = { id: 1, rev, payload, updated_at: updatedAt };
        return ok({ changes: 1 });
      }
      // WHERE meta_doc.rev = ?: si otro dispositivo escribió en medio, no toca nada.
      if (state.meta_doc.rev !== baseRev) return ok({});
      state.meta_doc = { id: 1, rev, payload, updated_at: updatedAt };
      return ok({ changes: 1 });
    }
    if (/^INSERT INTO meta_doc \(id, rev, payload, updated_at\) VALUES \(1, 1, \?, \?\)$/i.test(q)) {
      const [payload, updatedAt] = args;
      if (state.meta_doc) throw new Error('UNIQUE constraint failed: meta_doc.id');
      state.meta_doc = { id: 1, rev: 1, payload, updated_at: updatedAt };
      return ok({ changes: 1 });
    }
    if (/^INSERT INTO meta_history \(rev, payload, updated_at\) SELECT \?, \?, \? WHERE EXISTS \(SELECT 1 FROM meta_doc WHERE id = 1 AND rev = \?\)$/i.test(q)) {
      const [rev, payload, updatedAt, revGuardada] = args;
      // WHERE EXISTS (...): solo con meta_doc en esa rev.
      if (!state.meta_doc || state.meta_doc.rev !== revGuardada) return ok({});
      if (state.meta_history.some((f) => f.rev === rev)) {
        throw new Error('UNIQUE constraint failed: meta_history.rev');
      }
      state.meta_history.push({ rev, payload, updated_at: updatedAt });
      return ok({ changes: 1 });
    }
    if (/^DELETE FROM meta_history WHERE rev <= \?$/i.test(q)) {
      const antes = state.meta_history.length;
      state.meta_history = state.meta_history.filter((f) => f.rev > args[0]);
      return ok({ changes: antes - state.meta_history.length });
    }
    if (/^SELECT seq FROM movements WHERE json_extract\(payload, '\$\.meta\.reversalOf'\) = \? OR json_extract\(payload, '\$\.meta\.case\.reversalOf'\) = \? LIMIT 1$/i.test(q)) {
      const objetivo = args[0];
      for (const fila of ordenados()) {
        const payload = JSON.parse(fila.payload);
        const meta = payload.meta || {};
        const a = meta.reversalOf;
        const b = meta.case ? meta.case.reversalOf : undefined;
        // Igualdad estricta: en SQL `NULL = <n>` no es cierto, así que null nunca matchea.
        if (a === objetivo || b === objetivo) return ok({ first: { seq: fila.seq } });
      }
      return ok({});
    }
    throw new Error('SQL no soportada por el stub: ' + q);
  }

  /** Ejecuta una SQL entrelazando los ganchos `antes`/`despues` que matcheen. */
  function ejecutarConGanchos(sql, args) {
    const q = normalizar(sql);
    correrGanchos(q, args, false);
    const resultado = ejecutar(sql, args);
    correrGanchos(q, args, true);
    return resultado;
  }

  function sentencia(sql, args) {
    return {
      sql,
      args,
      async first() {
        return ejecutarConGanchos(sql, args).first;
      },
      async all() {
        return { results: ejecutarConGanchos(sql, args).all };
      },
      async run() {
        return { meta: { changes: ejecutarConGanchos(sql, args).changes } };
      },
    };
  }

  return {
    state,
    /**
     * Interferencia programable (para simular carreras y fallos de D1):
     * `db.gancho(/regex SQL/, (state, args) => {...})` corre antes del statement
     * que matchee (o después, con `{ despues: true }`); puede mutar el estado
     * (simular a otro dispositivo) o lanzar (simular un error de D1).
     */
    gancho(re, accion, { despues = false, unaVez = true } = {}) {
      ganchos.push({ re, accion, despues, unaVez });
    },
    prepare(sql) {
      const base = sentencia(sql, []);
      return {
        bind: (...args) => sentencia(sql, args),
        first: () => base.first(),
        all: () => base.all(),
        run: () => base.run(),
      };
    },
    async batch(statements) {
      const snapshot = JSON.parse(JSON.stringify(state));
      const results = [];
      try {
        for (const stmt of statements) results.push(await stmt.run());
      } catch (err) {
        state.movements = snapshot.movements;
        state.meta_doc = snapshot.meta_doc;
        state.meta_history = snapshot.meta_history;
        throw err;
      }
      return results;
    },
  };
}

function nuevoEnv() {
  return { SYNC_TOKEN: TOKEN, DB: crearDB() };
}

const conToken = (extra = {}) => Object.assign({ Authorization: 'Bearer ' + TOKEN }, extra);

/** Llama al Worker como lo haría la app y registra el cuerpo devuelto. */
async function pedir(env, path, { method = 'GET', headers = {}, body = null } = {}) {
  const init = { method, headers: Object.assign({}, headers) };
  if (body !== null) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
  }
  const res = await worker.fetch(new Request(WORKER_BASE + path, init), env, {});
  const text = await res.text();
  respuestasVistas.push(text);
  return { res, text, json: text ? JSON.parse(text) : null };
}

// ==================== Fixtures ====================

/** Tasas FICTIONALES de test (mismas que webapp/test/engine-tests.js: fixture:true). */
const FIXTURE_RATES = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-15T12:00:00Z',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
    PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
    COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
    CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 950 },
    MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 20 },
  },
  eurRef: { fixture: true, source: 'frankfurter', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 },
};

/** Estado del motor con `n` transferencias encadenadas por `appendMovement`. */
function estadoConMovimientos(n) {
  const state = engine.createInitialState();
  for (let i = 0; i < n; i++) {
    engine.appendMovement(state, {
      date: '2026-01-15',
      type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100 + i, rateAt: 1 },
      out: { account: 'binance', currency: 'USD', amount: 95 + i, rateAt: 1 },
      note: 'Transferencia #' + (i + 1) + ' ñ 😀',
      meta: { ambito: 'negocio', indice: i + 1 },
    });
  }
  return state;
}

/** Payload de meta (settings/accounts/periods) listo para PUT /ledger/meta o bootstrap. */
function payloadDeMeta(state) {
  return {
    settings: JSON.parse(JSON.stringify(state.settings)),
    accounts: JSON.parse(JSON.stringify(state.accounts)),
    periods: JSON.parse(JSON.stringify(state.periods || {})),
  };
}

/** Cadena sintética de `n` movimientos válidos (hash calculado con el Worker). */
async function cadenaSintetica(n) {
  const movements = [];
  let prevHash = WORKER_GENESIS;
  for (let i = 1; i <= n; i++) {
    const clean = {
      seq: i,
      date: '2026-01-15',
      type: 'contribution',
      in: { account: 'zelle', currency: 'USD', amount: i, rateAt: 1 },
      out: null,
      note: 'aporte ' + i,
      meta: {},
      prevHash,
    };
    const hash = await workerSha256Hex(workerCanonicalJson(clean));
    movements.push(Object.assign({}, clean, { hash, id: 'mv-' + i }));
    prevHash = hash;
  }
  return movements;
}

/**
 * Movimiento suelto y encadenado, con el hash calculado por el Worker: sirve
 * como "competidor" en los tests de carrera (otro dispositivo que escribe a la
 * vez) y como resto huérfano de un bootstrap fallido.
 */
async function movimientoEncadenado(seq, prevHash, nota, meta) {
  const clean = {
    seq,
    date: '2026-02-09',
    type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 5, rateAt: 1 },
    out: null,
    note: nota,
    meta: meta || {},
    prevHash: prevHash || engine.GENESIS,
  };
  const hash = await workerSha256Hex(workerCanonicalJson(clean));
  return Object.assign({}, clean, { hash, id: 'mv-' + seq });
}

/** Recalcula la cadena de una lista de movimientos (para probar cadenas con datos raros pero hash válido). */
async function rehashChain(movs) {
  let prevHash = engine.GENESIS;
  const out = [];
  for (const m of movs) {
    const clean = {
      seq: m.seq, date: m.date, type: m.type, in: m.in, out: m.out,
      note: m.note || '', meta: m.meta || {}, prevHash,
    };
    const hash = await workerSha256Hex(workerCanonicalJson(clean));
    out.push(Object.assign({}, m, { prevHash, hash, id: 'mv-' + m.seq }));
    prevHash = hash;
  }
  return out;
}

/** Movimiento de entrada válido (sin seq/hash: los pone el servidor). */
function movimientoValido(extra = {}) {
  return Object.assign(
    {
      date: '2026-02-10',
      type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
      out: { account: 'binance', currency: 'USD', amount: 95, rateAt: 1 },
      note: 'Transferencia ñ 😀 "comillas"',
      meta: { ambito: 'negocio' },
    },
    extra
  );
}

/** ≥40 fixtures para el test cruzado de canonicalización. */
function fixturesCanonicos() {
  const FX = engine.buildFx(FIXTURE_RATES);
  const estado = engine.createInitialState();
  const ejecucion = engine.executeCase(estado, FX, {
    pair: ['VES', 'PEN'],
    deposit: 1000,
    date: '2026-01-15',
    depositAccount: 'provincial',
    deliverAccount: 'peru',
    note: 'Caso fixture',
  });
  const casoMotor = (ejecucion.movement && ejecucion.movement.meta && ejecucion.movement.meta.case) || {};
  if (ejecucion.ok !== true || Object.keys(casoMotor).length < 15) {
    throw new Error('fixture meta.case del motor incompleto: ' + JSON.stringify(ejecucion).slice(0, 200));
  }

  const casoCompleto = {
    kind: 'p2p',
    pair: ['VES', 'PEN'],
    direction: 'AB',
    commission: 7.35,
    commissionPct: 7,
    marginPct: null,
    overridden: false,
    reversed: false,
    referencial: false,
    grossUsd: 1.234567890123,
    profitUsd: 0.0987654321,
    base: 0.0987654321,
    diezmo: 0.0074074074,
    tercero: 0.024691358,
    neto: 0.0666666666,
    raw: { profit: 0.09876543210000001, tercero: 0.024691358025, diezmo: 0.0074074074075 },
    rateAtIn: 1000,
    rateAtOut: 3.5,
    terceroNombre: 'José "Pepe" Núñez',
    originMode: 'p2p',
    destMode: 'p2p',
    originManualRate: 1.02,
    destManualRate: null,
    ancla: 'BCV',
    variableEditada: 3.123456,
    commissionUsd: 0.08641975308641975,
    retainedUsd: 91.46913580246914,
    effectiveRate: 1000 / (3.5 * 1.02),
    rateInfo: {
      originRate: 1000,
      destRate: 3.5,
      quotedRate: 3.5,
      effectiveRate: 1000 / (3.5 * 1.02),
      marketRate: 3.71,
      originSource: 'p2p',
      destSource: 'manual',
      originSystemRate: 1000,
      destSystemRate: 3.7,
      originManualRate: 1.02,
      destManualRate: null,
      originSecurityFactor: 1.02,
      destSecurityFactor: 1,
      adUsed: { rate: 1000, available: 5000.5, min: 10, max: 900 },
      originRefUsd: 10,
      destRefUsd: 20,
    },
  };

  const movimientoCompleto = {
    seq: 42,
    date: '2026-02-10',
    type: 'operation',
    in: { account: 'provincial', currency: 'VES', amount: 1000.5, rateAt: 1000 },
    out: { account: 'peru', currency: 'PEN', amount: 0.2857142857142857, rateAt: 3.5 },
    note: 'Caso VES→PEN (referencial) "con comillas" \\ y salto\n',
    meta: { case: casoCompleto, ambito: 'negocio', reversalOf: null },
    prevHash: 'a'.repeat(64),
  };

  return [
    // Primitivos y números límite (incluye -0, decimales largos y enteros grandes).
    null, true, false, 0, -0, 1, -1, 0.1, 0.2, 0.1 + 0.2, 1 / 3, -1 / 7,
    1.7976931348623157e308, 5e-324, 1e21, 1e-7, 123456789012345678, 9007199254740991,
    -9007199254740991, 1234567890.123456, -0.0000001, 1e-300,
    // Strings: comillas, backslash, saltos, unicode con emojis y acentos.
    '', 'simple', 'comillas "dobles" y \'simples\'', 'backslash \\ y salto\nlínea y tab\ttab',
    'acentos: ñ á é í ó ú ü Ñ', 'emojis 😀🚀👨‍👩‍👧‍👦 y bandera 🇻🇪',
    'control \u0000\u0001\u001f y nbsp \u00a0', 'separadores \u2028\u2029 y escapes \ud83d\ude00',
    // Arrays (incluidos anidados y con objetos desordenados).
    [], [1, 2, 3], [null, null, 0], [[1, [2, [3]]]], [{ b: 1, a: 2 }, { a: 3 }],
    // Objetos: orden de claves, claves numéricas, claves unicode, undefined y null.
    {}, { b: 1, a: 2 }, { 2: 'x', 10: 'y', 1: 'z' },
    { 'a"b': 1, 'c\\d': 2, 'ñ': 3, '😀': 4 }, { a: undefined, b: 1 },
    { a: null, b: false, c: '' }, { z: { y: [1, { x: null }] }, a: -0 },
    { fecha: new Date('2026-01-15T12:00:00.000Z') },
    // meta.case completo del motor (generado por executeCase) y versión con todos los campos.
    { case: casoMotor, ambito: 'negocio' },
    { case: casoCompleto, ambito: 'negocio' },
    // Movimiento completo con prevHash.
    movimientoCompleto,
  ];
}

console.log('');
console.log('='.repeat(70));
console.log('  TEST: Worker sync (consutasas-sync) — auth, ledger, meta, export');
console.log('='.repeat(70));
console.log('');

// Salvaguarda: nunca colgar el CI.
setTimeout(function () {
  console.log('');
  console.log('✗ TIMEOUT global: el test no terminó en 30 s');
  console.log('===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK =====');
  process.exit(1);
}, 30000).unref();

async function main() {
  const envBase = nuevoEnv();

  // ============================================================
  console.log('[Caso 1] GET /health sin auth');
  await caso('responde 200 con service/version/now y cabeceras de no-store', async () => {
    const { res, json } = await pedir(envBase, '/health');
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(json.service === 'consutasas-sync', 'service=' + json.service);
    assert(json.version === '1.0.0', 'version=' + json.version);
    assert(typeof json.now === 'string' && !isNaN(Date.parse(json.now)), 'now=' + json.now);
    assert(res.headers.get('Cache-Control') === 'no-store', 'Cache-Control=' + res.headers.get('Cache-Control'));
    assert(res.headers.get('Vary') === 'Origin', 'Vary=' + res.headers.get('Vary'));
    assert(res.headers.get('Access-Control-Allow-Origin') === null, 'ACAO inesperado sin Origin');
    // Sin secret configurado, /health sigue respondiendo (no filtra nada).
    const sinSecret = await pedir({ DB: crearDB() }, '/health');
    assert(sinSecret.res.status === 200, 'health sin secret=' + sinSecret.res.status);
  });

  // ============================================================
  console.log('[Caso 2] Auth: 401 sin token / token malo, 500 sin secret');
  await caso('GET /ledger sin Authorization → 401 unauthorized', async () => {
    const { res, json } = await pedir(envBase, '/ledger');
    assert(res.status === 401, 'status=' + res.status);
    assert(json.ok === false && json.error === 'unauthorized', 'body=' + JSON.stringify(json));
    assert(typeof json.message === 'string' && json.message.length > 0, 'sin message');
  });
  await caso('token inválido → 401 y no toca la base', async () => {
    const env = nuevoEnv();
    const { res, json } = await pedir(env, '/ledger', { headers: { Authorization: 'Bearer otro-token' } });
    assert(res.status === 401, 'status=' + res.status);
    assert(json.error === 'unauthorized', 'error=' + json.error);
    const sinBearer = await pedir(env, '/ledger', { headers: { Authorization: TOKEN } });
    assert(sinBearer.res.status === 401, 'sin Bearer=' + sinBearer.res.status);
  });
  await caso('env sin SYNC_TOKEN → 500 missing_secret', async () => {
    const { res, json } = await pedir({ DB: crearDB() }, '/ledger', { headers: conToken() });
    assert(res.status === 500, 'status=' + res.status);
    assert(json.ok === false && json.error === 'missing_secret', 'body=' + JSON.stringify(json));
  });
  await caso('OPTIONS responde 204 sin auth', async () => {
    const { res, text } = await pedir(envBase, '/ledger', { method: 'OPTIONS', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 204, 'status=' + res.status);
    assert(text === '', 'cuerpo=' + text);
  });

  // ============================================================
  console.log('[Caso 3] CORS: solo app publicada y localhost/127.0.0.1');
  await caso('orígenes permitidos reciben Access-Control-Allow-Origin', async () => {
    const permitidos = [
      'https://afvelis.github.io',
      'http://localhost:8080',
      'http://localhost:5173',
      'http://127.0.0.1:8080',
      'http://127.0.0.1:3000',
    ];
    for (const origin of permitidos) {
      const { res } = await pedir(envBase, '/health', { headers: { Origin: origin } });
      assert(res.headers.get('Access-Control-Allow-Origin') === origin, origin + ' → ' + res.headers.get('Access-Control-Allow-Origin'));
      assert(res.headers.get('Vary') === 'Origin', 'Vary con ' + origin);
    }
  });
  await caso('orígenes ajenos no reciben Access-Control-Allow-Origin', async () => {
    const prohibidos = [
      'https://evil.example',
      'https://afvelis.github.io.evil.example',
      'http://localhost.evil.example',
      'https://localhost:8080',
      'http://afvelis.github.io',
      'null',
    ];
    for (const origin of prohibidos) {
      const { res } = await pedir(envBase, '/health', { headers: { Origin: origin } });
      assert(res.headers.get('Access-Control-Allow-Origin') === null, origin + ' → ACAO=' + res.headers.get('Access-Control-Allow-Origin'));
    }
  });
  await caso('preflight permite GET, POST, PUT y las cabeceras Authorization/Content-Type', async () => {
    const { res } = await pedir(envBase, '/ledger/movement', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8080' } });
    assert(res.status === 204, 'status=' + res.status);
    assert(res.headers.get('Access-Control-Allow-Origin') === 'http://localhost:8080', 'ACAO=' + res.headers.get('Access-Control-Allow-Origin'));
    assert(res.headers.get('Access-Control-Allow-Methods') === 'GET, POST, PUT, OPTIONS', 'methods=' + res.headers.get('Access-Control-Allow-Methods'));
    assert(res.headers.get('Access-Control-Allow-Headers') === 'Authorization, Content-Type', 'headers=' + res.headers.get('Access-Control-Allow-Headers'));
    assert(res.headers.get('Cache-Control') === 'no-store', 'Cache-Control=' + res.headers.get('Cache-Control'));
    const ajeno = await pedir(envBase, '/ledger', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    assert(ajeno.res.status === 204, 'preflight ajeno status=' + ajeno.res.status);
    assert(ajeno.res.headers.get('Access-Control-Allow-Origin') === null, 'preflight ajeno con ACAO');
  });

  // ============================================================
  console.log('[Caso 4] Rutas desconocidas y cuerpo demasiado grande');
  await caso('404 not_found en ruta/método desconocidos', async () => {
    const { res, json } = await pedir(envBase, '/no-existe', { headers: conToken() });
    assert(res.status === 404, 'status=' + res.status);
    assert(json.ok === false && json.error === 'not_found', 'body=' + JSON.stringify(json));
    const malMetodo = await pedir(envBase, '/ledger', { method: 'POST', headers: conToken(), body: {} });
    assert(malMetodo.res.status === 404, 'POST /ledger status=' + malMetodo.res.status);
  });
  await caso('cuerpo > 256 KB → 413 payload_too_large', async () => {
    const env = nuevoEnv();
    const grande = JSON.stringify({ clientId: 'cliente-0001', movement: movimientoValido(), relleno: 'x'.repeat(300 * 1024) });
    const { res, json } = await pedir(env, '/ledger/movement', { method: 'POST', headers: conToken(), body: grande });
    assert(res.status === 413, 'status=' + res.status);
    assert(json.error === 'payload_too_large', 'error=' + json.error);
    assert(env.DB.state.movements.length === 0, 'escribió algo con el cuerpo gigante');
  });
  await caso('JSON inválido → 400 invalid_json', async () => {
    const { res, json } = await pedir(envBase, '/ledger/movement', { method: 'POST', headers: conToken(), body: '{no-json' });
    assert(res.status === 400, 'status=' + res.status);
    assert(json.ok === false && json.error === 'invalid_json', 'body=' + JSON.stringify(json));
  });

  // ============================================================
  console.log('[Caso 5] TEST CRUZADO: canonicalJson + SHA-256 idénticos al motor');
  await caso('canonicalJson y hash coinciden en ≥40 fixtures variados', async () => {
    const fixtures = fixturesCanonicos();
    assert(fixtures.length >= 40, 'fixtures=' + fixtures.length);
    for (let i = 0; i < fixtures.length; i++) {
      const valor = fixtures[i];
      const workerJson = workerCanonicalJson(valor);
      const engineJson = engine.canonicalJson(valor);
      assert(workerJson === engineJson, 'canonicalJson #' + i + ' difiere:\n  worker=' + workerJson + '\n  engine=' + engineJson);
      const workerHash = await workerSha256Hex(workerJson);
      const engineHash = engine.sha256Hex(engineJson);
      assert(workerHash === engineHash, 'hash #' + i + ' difiere: worker=' + workerHash + ' engine=' + engineHash);
      assert(/^[0-9a-f]{64}$/.test(workerHash), 'hash no hex #' + i);
    }
  });
  await caso('GENESIS del Worker es el mismo literal que el del motor', async () => {
    assert(WORKER_GENESIS === engine.GENESIS, 'worker=' + WORKER_GENESIS + ' engine=' + engine.GENESIS);
  });
  await caso('movementHash coincide con el hash de un movimiento real de appendMovement', async () => {
    const state = engine.createInitialState();
    const mv = engine.appendMovement(state, {
      date: '2026-01-15',
      type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
      out: { account: 'binance', currency: 'USD', amount: 95, rateAt: 1 },
      note: 'Transferencia de prueba ñ 😀',
      meta: { ambito: 'negocio' },
    });
    const clean = {
      seq: mv.seq,
      date: mv.date,
      type: mv.type,
      in: mv.in,
      out: mv.out,
      note: mv.note,
      meta: mv.meta,
      prevHash: mv.prevHash,
    };
    const hashWorker = await workerMovementHash(clean);
    assert(clean.prevHash === engine.GENESIS, 'prevHash del primero=' + clean.prevHash);
    assert(hashWorker === mv.hash, 'hash worker=' + hashWorker + ' engine=' + mv.hash);
    // Segundo movimiento: el encadenamiento (prevHash = hash anterior) también coincide.
    const mv2 = engine.appendMovement(state, {
      date: '2026-01-16',
      type: 'contribution',
      in: { account: 'zelle', currency: 'USD', amount: 50, rateAt: 1 },
      note: 'Aporte',
      meta: {},
    });
    const clean2 = {
      seq: mv2.seq, date: mv2.date, type: mv2.type, in: mv2.in, out: mv2.out,
      note: mv2.note, meta: mv2.meta, prevHash: mv2.prevHash,
    };
    assert(clean2.prevHash === mv.hash, 'prevHash del segundo=' + clean2.prevHash);
    assert((await workerMovementHash(clean2)) === mv2.hash, 'hash del segundo no coincide');
    assert(engine.verifyChain(state.movements), 'verifyChain del motor');
  });

  // ============================================================
  console.log('[Caso 6] GET /ledger vacío');
  await caso('base vacía → head {seq:0,hash:GENESIS}, rev 0, sin movimientos ni meta', async () => {
    const env = nuevoEnv();
    const { res, json } = await pedir(env, '/ledger', { headers: conToken() });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(json.head.seq === 0 && json.head.hash === engine.GENESIS, 'head=' + JSON.stringify(json.head));
    assert(json.rev === 0, 'rev=' + json.rev);
    assert(Array.isArray(json.movements) && json.movements.length === 0, 'movements=' + JSON.stringify(json.movements));
    assert(json.hasMore === false, 'hasMore=' + json.hasMore);
    assert(json.nextSince === 0, 'nextSince=' + json.nextSince);
    assert(json.meta === null, 'meta=' + JSON.stringify(json.meta));
  });
  await caso('since/metaSince inválidos → 400 invalid_query', async () => {
    const env = nuevoEnv();
    for (const query of ['since=-1', 'since=abc', 'since=1.5', 'metaSince=-2', 'metaSince=x', 'since=99999999999999999999']) {
      const { res, json } = await pedir(env, '/ledger?' + query, { headers: conToken() });
      assert(res.status === 400, query + ' → status=' + res.status);
      assert(json.error === 'invalid_query', query + ' → error=' + json.error);
    }
  });

  // ============================================================
  console.log('[Caso 7] POST /ledger/movement: meta_required y alta feliz');
  await caso('sin meta en la nube → 409 meta_required', async () => {
    const env = nuevoEnv();
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: movimientoValido() },
    });
    assert(res.status === 409, 'status=' + res.status);
    assert(json.ok === false && json.error === 'meta_required', 'body=' + JSON.stringify(json));
    assert(env.DB.state.movements.length === 0, 'escribió sin meta');
  });
  await caso('PUT /ledger/meta crea rev 1 y luego el movimiento recibe seq 1 con prevHash GENESIS', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const put = await pedir(env, '/ledger/meta', {
      method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) },
    });
    assert(put.res.status === 200, 'PUT status=' + put.res.status);
    assert(put.json.ok === true && put.json.rev === 1, 'PUT body=' + JSON.stringify(put.json));
    assert(typeof put.json.updatedAt === 'string', 'updatedAt=' + put.json.updatedAt);
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: movimientoValido() },
    });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true && json.duplicate === false, 'body=' + JSON.stringify(json));
    const mv = json.movement;
    assert(mv.seq === 1, 'seq=' + mv.seq);
    assert(mv.prevHash === engine.GENESIS, 'prevHash=' + mv.prevHash);
    assert(mv.id === 'mv-1', 'id=' + mv.id);
    const esperado = engine.sha256Hex(engine.canonicalJson({
      seq: 1, date: mv.date, type: mv.type, in: mv.in, out: mv.out, note: mv.note, meta: mv.meta, prevHash: engine.GENESIS,
    }));
    assert(mv.hash === esperado, 'hash=' + mv.hash + ' esperado=' + esperado);
    assert(env.DB.state.movements.length === 1 && env.DB.state.movements[0].client_id === 'cliente-0001', 'fila DB');
  });
  await caso('secuencia 1..3 encadenada y verificable por verifyChain del motor', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const creados = [];
    for (let i = 1; i <= 3; i++) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-000' + i, movement: movimientoValido({ note: 'Movimiento ' + i }) },
      });
      assert(res.status === 200, 'alta ' + i + ' status=' + res.status);
      creados.push(json.movement);
    }
    assert(creados.map((m) => m.seq).join(',') === '1,2,3', 'seqs=' + creados.map((m) => m.seq).join(','));
    assert(creados[1].prevHash === creados[0].hash, 'prevHash 2');
    assert(creados[2].prevHash === creados[1].hash, 'prevHash 3');
    assert(engine.verifyChain(creados), 'verifyChain del motor rechazó la cadena del Worker');
    const ledger = await pedir(env, '/ledger', { headers: conToken() });
    assert(ledger.json.head.seq === 3 && ledger.json.head.hash === creados[2].hash, 'head=' + JSON.stringify(ledger.json.head));
    assert(ledger.json.movements.length === 3, 'movements=' + ledger.json.movements.length);
    assert(ledger.json.nextSince === 3, 'nextSince=' + ledger.json.nextSince);
    assert(ledger.json.hasMore === false, 'hasMore=' + ledger.json.hasMore);
  });
  await caso('el movimiento del Worker tiene el MISMO hash que appendMovement para los mismos campos', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const entrada = {
      date: '2026-01-15',
      type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
      out: { account: 'binance', currency: 'USD', amount: 95, rateAt: 1 },
      note: 'Transferencia de prueba ñ 😀',
      meta: { ambito: 'negocio' },
    };
    const motor = engine.appendMovement(state, JSON.parse(JSON.stringify(entrada)));
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const { json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: entrada },
    });
    assert(json.movement.hash === motor.hash, 'worker=' + json.movement.hash + ' engine=' + motor.hash);
    assert(workerCanonicalJson(json.movement) === engine.canonicalJson(motor), 'registro canónico distinto');
  });
  await caso('seq/hash/prevHash/id del cliente se ignoran (los asigna el servidor)', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const { json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-0001', movement: movimientoValido({ seq: 99, hash: 'f'.repeat(64), prevHash: 'otro', id: 'mv-99' }) },
    });
    const mv = json.movement;
    assert(mv.seq === 1 && mv.id === 'mv-1', 'seq/id=' + mv.seq + '/' + mv.id);
    assert(mv.prevHash === engine.GENESIS, 'prevHash=' + mv.prevHash);
    assert(mv.hash !== 'f'.repeat(64), 'aceptó el hash del cliente');
    assert(engine.verifyChain([mv]), 'hash recalculado inválido');
  });
  await caso('idempotencia: mismo clientId → duplicate true y no crece el libro', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const body = { clientId: 'cliente-idem-1', movement: movimientoValido() };
    const primera = await pedir(env, '/ledger/movement', { method: 'POST', headers: conToken(), body });
    const segunda = await pedir(env, '/ledger/movement', { method: 'POST', headers: conToken(), body });
    assert(primera.json.duplicate === false, '1ª duplicate=' + primera.json.duplicate);
    assert(segunda.res.status === 200, '2ª status=' + segunda.res.status);
    assert(segunda.json.duplicate === true, '2ª duplicate=' + segunda.json.duplicate);
    assert(segunda.json.movement.seq === primera.json.movement.seq, 'seq distinto en el duplicado');
    assert(segunda.json.movement.hash === primera.json.movement.hash, 'hash distinto en el duplicado');
    assert(env.DB.state.movements.length === 1, 'creció a ' + env.DB.state.movements.length);
  });

  // ============================================================
  console.log('[Caso 8] Validaciones 400 invalid_movement');
  await caso('clientId, type, date, in/out, note y meta inválidos → 400 con motivo', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const malos = [
      { nombre: 'clientId corto', body: { clientId: 'corto', movement: movimientoValido() } },
      { nombre: 'clientId con espacios', body: { clientId: 'cliente 0001', movement: movimientoValido() } },
      { nombre: 'clientId con ñ', body: { clientId: 'cliente-ñ0001', movement: movimientoValido() } },
      { nombre: 'clientId larguísimo', body: { clientId: 'c'.repeat(81), movement: movimientoValido() } },
      { nombre: 'sin movement', body: { clientId: 'cliente-0001' } },
      { nombre: 'movement no objeto', body: { clientId: 'cliente-0001', movement: 'x' } },
      { nombre: 'type inválido', body: { clientId: 'cliente-0001', movement: movimientoValido({ type: 'compra' }) } },
      { nombre: 'sin type', body: { clientId: 'cliente-0001', movement: { date: '2026-02-10' } } },
      { nombre: 'date malformada', body: { clientId: 'cliente-0001', movement: movimientoValido({ date: '10/02/2026' }) } },
      { nombre: 'date null en operation', body: { clientId: 'cliente-0001', movement: movimientoValido({ type: 'operation', date: null }) } },
      { nombre: 'date numérica', body: { clientId: 'cliente-0001', movement: movimientoValido({ date: 20260210 }) } },
      { nombre: 'in string', body: { clientId: 'cliente-0001', movement: movimientoValido({ in: 'zelle' }) } },
      { nombre: 'out array', body: { clientId: 'cliente-0001', movement: movimientoValido({ out: [] }) } },
      { nombre: 'note número', body: { clientId: 'cliente-0001', movement: movimientoValido({ note: 42 }) } },
      { nombre: 'meta array', body: { clientId: 'cliente-0001', movement: movimientoValido({ meta: [] }) } },
      { nombre: 'meta null', body: { clientId: 'cliente-0001', movement: movimientoValido({ meta: null }) } },
    ];
    for (const casoMalo of malos) {
      const { res, json } = await pedir(env, '/ledger/movement', { method: 'POST', headers: conToken(), body: casoMalo.body });
      assert(res.status === 400, casoMalo.nombre + ' → status=' + res.status);
      assert(json.ok === false && json.error === 'invalid_movement', casoMalo.nombre + ' → ' + JSON.stringify(json));
      assert(typeof json.message === 'string' && json.message.length > 0, casoMalo.nombre + ' sin message');
    }
    assert(env.DB.state.movements.length === 0, 'escribió con cuerpos inválidos: ' + env.DB.state.movements.length);
    // Casos límite válidos: in/out ausentes, note ausente, meta ausente y legacy sin fecha.
    const sinExtras = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-0001', movement: { type: 'contribution', date: '2026-02-10', in: { account: 'zelle', currency: 'USD', amount: 5, rateAt: 1 } } },
    });
    assert(sinExtras.res.status === 200, 'sin extras status=' + sinExtras.res.status);
    assert(sinExtras.json.movement.note === '' && JSON.stringify(sinExtras.json.movement.meta) === '{}', 'defaults note/meta');
    assert(sinExtras.json.movement.out === null, 'out por defecto=' + JSON.stringify(sinExtras.json.movement.out));
    const legacy = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: {
        clientId: 'cliente-legacy-1',
        movement: { type: 'legacy', date: null, in: { account: 'zelle', currency: 'USD', amount: 1, rateAt: null }, note: 'v1' },
      },
    });
    assert(legacy.res.status === 200, 'legacy status=' + legacy.res.status + ' ' + legacy.text.slice(0, 120));
    assert(legacy.json.movement.date === null, 'legacy date=' + legacy.json.movement.date);
  });

  // ============================================================
  console.log('[Caso 9] Periodo cerrado');
  await caso('mes con closedAt → 409 period_closed; otro mes pasa', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    state.periods = { '2026-01': { closedAt: '2026-02-01T00:00:00Z', closedBy: 'test' } };
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const cerrado = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-0001', movement: movimientoValido({ date: '2026-01-20' }) },
    });
    assert(cerrado.res.status === 409, 'status=' + cerrado.res.status);
    assert(cerrado.json.ok === false && cerrado.json.error === 'period_closed', 'body=' + JSON.stringify(cerrado.json));
    assert(cerrado.json.period === '2026-01', 'period=' + cerrado.json.period);
    const abierto = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-0002', movement: movimientoValido({ date: '2026-02-03' }) },
    });
    assert(abierto.res.status === 200, 'mes abierto status=' + abierto.res.status);
    assert(env.DB.state.movements.length === 1, 'movimientos=' + env.DB.state.movements.length);
  });

  // ============================================================
  console.log('[Caso 10] Reversas');
  await caso('reversalOf válido, inválido, duplicado y null (legacy)', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    for (let i = 1; i <= 2; i++) {
      const alta = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-000' + i, movement: movimientoValido({ note: 'base ' + i }) },
      });
      assert(alta.res.status === 200, 'alta base ' + i + '=' + alta.res.status);
    }
    const validos = [
      { valor: 1, clientId: 'cliente-rev-0001', meta: { ambito: 'negocio', reversalOf: 1 } },
    ];
    for (const v of validos) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: v.clientId, movement: movimientoValido({ meta: v.meta }) },
      });
      assert(res.status === 200, 'reversa válida status=' + res.status + ' body=' + JSON.stringify(json));
      assert(json.movement.seq === 3, 'seq de la reversa=' + json.movement.seq);
    }
    // Duplicada sobre el mismo seq (meta.reversalOf).
    const dup = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-rev-0002', movement: movimientoValido({ meta: { reversalOf: 1 } }) },
    });
    assert(dup.res.status === 409, 'dup status=' + dup.res.status);
    assert(dup.json.error === 'reversal_exists' && dup.json.reversalOf === 1 && dup.json.seq === 3, 'dup body=' + JSON.stringify(dup.json));
    // Reversa por meta.case.reversalOf del seq 2 y luego duplicado por meta.reversalOf.
    const porCase = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-rev-0003', movement: movimientoValido({ meta: { ambito: 'negocio', case: { reversalOf: 2 } } }) },
    });
    assert(porCase.res.status === 200, 'case.reversalOf status=' + porCase.res.status + ' ' + JSON.stringify(porCase.json));
    assert(porCase.json.movement.seq === 4, 'seq=' + porCase.json.movement.seq);
    const dupCase = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-rev-0004', movement: movimientoValido({ meta: { reversalOf: 2 } }) },
    });
    assert(dupCase.res.status === 409, 'dupCase status=' + dupCase.res.status);
    assert(dupCase.json.error === 'reversal_exists' && dupCase.json.reversalOf === 2 && dupCase.json.seq === 4, 'dupCase body=' + JSON.stringify(dupCase.json));
    // Invalidaciones.
    const invalidos = [
      { clientId: 'cliente-rev-0005', valor: 99 },
      { clientId: 'cliente-rev-0006', valor: 0 },
      { clientId: 'cliente-rev-0007', valor: -1 },
      { clientId: 'cliente-rev-0008', valor: 'uno' },
      { clientId: 'cliente-rev-0009', valor: 1.5 },
      { clientId: 'cliente-rev-0010', valor: true },
    ];
    for (const inv of invalidos) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(),
        body: { clientId: inv.clientId, movement: movimientoValido({ meta: { reversalOf: inv.valor } }) },
      });
      assert(res.status === 400, 'reversalOf=' + JSON.stringify(inv.valor) + ' status=' + res.status);
      assert(json.ok === false && json.error === 'invalid_reversal', 'reversalOf=' + JSON.stringify(inv.valor) + ' → ' + JSON.stringify(json));
    }
    // null (legacy) se permite.
    const nulo = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-rev-0011', movement: movimientoValido({ meta: { reversalOf: null, ambito: 'legacy' } }) },
    });
    assert(nulo.res.status === 200, 'reversalOf null status=' + nulo.res.status + ' ' + JSON.stringify(nulo.json));
    assert(env.DB.state.movements.length === 5, 'movimientos=' + env.DB.state.movements.length);
  });

  // ============================================================
  console.log('[Caso 11] PUT /ledger/meta: rev monótono, rev_conflict y validaciones');
  await caso('baseRev 0 → rev 1, baseRev 1 → rev 2, con historial', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    const uno = await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload } });
    assert(uno.json.rev === 1, 'rev 1=' + uno.json.rev);
    const payload2 = payloadDeMeta(state);
    payload2.settings.diezmo = 0.11;
    payload2.periods = { '2026-01': { closedAt: '2026-02-01T00:00:00Z' } };
    const dos = await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 1, payload: payload2 } });
    assert(dos.res.status === 200 && dos.json.rev === 2, 'rev 2=' + JSON.stringify(dos.json));
    assert(env.DB.state.meta_doc.rev === 2, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
    const guardado = JSON.parse(env.DB.state.meta_doc.payload);
    assert(guardado.settings.diezmo === 0.11, 'settings no persistidos: ' + guardado.settings.diezmo);
    assert(guardado.periods['2026-01'].closedAt === '2026-02-01T00:00:00Z', 'periods no persistidos');
    assert(env.DB.state.meta_history.map((h) => h.rev).join(',') === '1,2', 'historial=' + env.DB.state.meta_history.map((h) => h.rev).join(','));
  });
  await caso('baseRev desactualizado → 409 rev_conflict con current', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload } });
    const { res, json } = await pedir(env, '/ledger/meta', {
      method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) },
    });
    assert(res.status === 409, 'status=' + res.status);
    assert(json.ok === false && json.error === 'rev_conflict', 'body=' + JSON.stringify(json));
    assert(json.current && json.current.rev === 1, 'current.rev=' + (json.current && json.current.rev));
    assert(json.current.payload.settings.diezmo === 0.1, 'current.payload incompleto');
    assert(env.DB.state.meta_doc.rev === 1, 'meta_doc.rev cambió=' + env.DB.state.meta_doc.rev);
  });
  await caso('payload/baseRev inválidos → 400 invalid_meta', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const base = payloadDeMeta(state);
    const malos = [
      { nombre: 'sin payload', body: { baseRev: 0 } },
      { nombre: 'payload no objeto', body: { baseRev: 0, payload: 'x' } },
      { nombre: 'settings no objeto', body: { baseRev: 0, payload: Object.assign({}, base, { settings: [] }) } },
      { nombre: 'sin settings', body: { baseRev: 0, payload: { accounts: base.accounts, periods: {} } } },
      { nombre: 'accounts vacío', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [] }) } },
      { nombre: 'accounts no array', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: {} }) } },
      { nombre: 'cuenta sin id', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ name: 'X', currency: 'USD' }] }) } },
      { nombre: 'cuenta con id vacío', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ id: '  ', name: 'X', currency: 'USD' }] }) } },
      { nombre: 'cuenta sin name', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ id: 'x', currency: 'USD' }] }) } },
      { nombre: 'cuenta con name vacío', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ id: 'x', name: ' ', currency: 'USD' }] }) } },
      { nombre: 'cuenta con currency inválida', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ id: 'x', name: 'X', currency: 'BTC' }] }) } },
      { nombre: 'ids duplicados', body: { baseRev: 0, payload: Object.assign({}, base, { accounts: [{ id: 'x', name: 'X', currency: 'USD' }, { id: 'x', name: 'Y', currency: 'USD' }] }) } },
      { nombre: 'periods no objeto', body: { baseRev: 0, payload: Object.assign({}, base, { periods: [] }) } },
      { nombre: 'periods clave inválida', body: { baseRev: 0, payload: Object.assign({}, base, { periods: { '2026-13': {} } }) } },
      { nombre: 'periods clave sin mes', body: { baseRev: 0, payload: Object.assign({}, base, { periods: { '2026': {} } }) } },
      { nombre: 'periods valor array', body: { baseRev: 0, payload: Object.assign({}, base, { periods: { '2026-01': [] } }) } },
      { nombre: 'periods valor null', body: { baseRev: 0, payload: Object.assign({}, base, { periods: { '2026-01': null } }) } },
      { nombre: 'baseRev negativo', body: { baseRev: -1, payload: base } },
      { nombre: 'baseRev string', body: { baseRev: '0', payload: base } },
      { nombre: 'baseRev decimal', body: { baseRev: 1.5, payload: base } },
      { nombre: 'sin baseRev', body: { payload: base } },
    ];
    for (const malo of malos) {
      const { res, json } = await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: malo.body });
      assert(res.status === 400, malo.nombre + ' → status=' + res.status);
      assert(json.ok === false && json.error === 'invalid_meta', malo.nombre + ' → ' + JSON.stringify(json));
      assert(typeof json.message === 'string' && json.message.length > 0, malo.nombre + ' sin message');
    }
    assert(env.DB.state.meta_doc === null, 'escribió meta con payloads inválidos');
  });
  await caso('meta_history se poda a las últimas 50 revisiones', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    for (let rev = 0; rev < 52; rev++) {
      const { res } = await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: rev, payload } });
      assert(res.status === 200, 'put rev ' + rev + ' status=' + res.status);
    }
    const revs = env.DB.state.meta_history.map((h) => h.rev).sort((a, b) => a - b);
    assert(revs.length === 50, 'historial=' + revs.length);
    assert(revs[0] === 3 && revs[revs.length - 1] === 52, 'rango=' + revs[0] + '..' + revs[revs.length - 1]);
    assert(env.DB.state.meta_doc.rev === 52, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
  });

  // ============================================================
  console.log('[Caso 12] GET /ledger con metaSince y paginación');
  await caso('meta solo si rev > metaSince', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const conMeta = await pedir(env, '/ledger?metaSince=0', { headers: conToken() });
    assert(conMeta.json.meta && conMeta.json.meta.rev === 1, 'meta=' + JSON.stringify(conMeta.json.meta));
    assert(conMeta.json.meta.payload.settings.diezmo === 0.1, 'meta.payload.settings');
    assert(Array.isArray(conMeta.json.meta.payload.accounts) && conMeta.json.meta.payload.accounts.length === 16, 'meta.payload.accounts');
    assert(conMeta.json.rev === 1, 'rev=' + conMeta.json.rev);
    const sinMeta = await pedir(env, '/ledger?metaSince=1', { headers: conToken() });
    assert(sinMeta.json.meta === null, 'meta=' + JSON.stringify(sinMeta.json.meta));
    const sinMetaDefault = await pedir(env, '/ledger?metaSince=5', { headers: conToken() });
    assert(sinMetaDefault.json.meta === null, 'meta con metaSince=5=' + JSON.stringify(sinMetaDefault.json.meta));
  });
  await caso('paginación: 505 movimientos → página de 500 + hasMore y luego 5', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const movimientos = await cadenaSintetica(505);
    const boot = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(),
      body: { payload: payloadDeMeta(state), movements: movimientos },
    });
    assert(boot.res.status === 200, 'bootstrap status=' + boot.res.status + ' ' + boot.text.slice(0, 200));
    const primera = await pedir(env, '/ledger?since=0', { headers: conToken() });
    assert(primera.json.movements.length === 500, '1ª página=' + primera.json.movements.length);
    assert(primera.json.hasMore === true, 'hasMore 1ª=' + primera.json.hasMore);
    assert(primera.json.nextSince === 500, 'nextSince 1ª=' + primera.json.nextSince);
    assert(primera.json.head.seq === 505, 'head.seq=' + primera.json.head.seq);
    assert(primera.json.head.hash === movimientos[504].hash, 'head.hash');
    const segunda = await pedir(env, '/ledger?since=' + primera.json.nextSince, { headers: conToken() });
    assert(segunda.json.movements.length === 5, '2ª página=' + segunda.json.movements.length);
    assert(segunda.json.hasMore === false, 'hasMore 2ª=' + segunda.json.hasMore);
    assert(segunda.json.nextSince === 505, 'nextSince 2ª=' + segunda.json.nextSince);
    assert(segunda.json.movements[4].seq === 505, 'último seq=' + segunda.json.movements[4].seq);
    assert(segunda.json.movements[0].seq === 501, 'primer seq de la 2ª=' + segunda.json.movements[0].seq);
    const alDia = await pedir(env, '/ledger?since=505', { headers: conToken() });
    assert(alDia.json.movements.length === 0, 'since=505 movements=' + alDia.json.movements.length);
    assert(alDia.json.nextSince === 505, 'since=505 nextSince=' + alDia.json.nextSince);
    assert(alDia.json.hasMore === false, 'since=505 hasMore=' + alDia.json.hasMore);
  });

  // ============================================================
  console.log('[Caso 13] POST /ledger/bootstrap');
  await caso('base vacía → carga meta rev 1 y la cadena del motor; client_id null', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(3);
    state.periods = { '2026-01': { closedAt: '2026-02-01T00:00:00Z' } };
    const exportado = engine.exportState(state);
    const { res, json, text } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(),
      body: { payload: payloadDeMeta(state), movements: exportado.movements },
    });
    assert(res.status === 200, 'status=' + res.status + ' ' + text.slice(0, 200));
    assert(json.ok === true && json.seq === 3 && json.rev === 1, 'body=' + JSON.stringify(json));
    assert(env.DB.state.movements.length === 3, 'movimientos=' + env.DB.state.movements.length);
    assert(env.DB.state.movements.every((f) => f.client_id === null), 'client_id no nulo');
    assert(env.DB.state.meta_doc.rev === 1, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
    assert(env.DB.state.meta_history.length === 1 && env.DB.state.meta_history[0].rev === 1, 'historial');
    const ledger = await pedir(env, '/ledger', { headers: conToken() });
    assert(ledger.json.movements.length === 3, 'ledger movements=' + ledger.json.movements.length);
    assert(engine.verifyChain(ledger.json.movements), 'verifyChain del motor');
    assert(ledger.json.movements[0].id === 'mv-1', 'id del bootstrap=' + ledger.json.movements[0].id);
    // Re-bootstrap → 409 already_initialized.
    const otra = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(),
      body: { payload: payloadDeMeta(state), movements: exportado.movements },
    });
    assert(otra.res.status === 409, 're-bootstrap status=' + otra.res.status);
    assert(otra.json.error === 'already_initialized', 'error=' + otra.json.error);
  });
  await caso('bootstrap no permitido si solo hay meta_doc', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: [] },
    });
    assert(res.status === 409, 'status=' + res.status);
    assert(json.error === 'already_initialized', 'error=' + json.error);
  });
  await caso('cadena inválida → 400 invalid_chain y NO escribe nada', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(3);
    const buenos = engine.exportState(state).movements;
    const casos = [
      { nombre: 'hash alterado', movements: buenos.map((m, i) => (i === 1 ? Object.assign({}, m, { hash: 'f'.repeat(64) }) : m)) },
      { nombre: 'prevHash alterado', movements: buenos.map((m, i) => (i === 2 ? Object.assign({}, m, { prevHash: 'e'.repeat(64) }) : m)) },
      { nombre: 'seq salteado', movements: buenos.map((m, i) => (i === 2 ? Object.assign({}, m, { seq: 5 }) : m)) },
      { nombre: 'nota alterada', movements: buenos.map((m, i) => (i === 0 ? Object.assign({}, m, { note: 'otra' }) : m)) },
      { nombre: 'primer prevHash distinto', movements: buenos.map((m, i) => (i === 0 ? Object.assign({}, m, { prevHash: 'd'.repeat(64) }) : m)) },
      { nombre: 'movements no array', movements: 'nada' },
      { nombre: 'elemento no objeto', movements: [null] },
    ];
    for (const c of casos) {
      const { res, json } = await pedir(env, '/ledger/bootstrap', {
        method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: c.movements },
      });
      assert(res.status === 400, c.nombre + ' → status=' + res.status);
      assert(json.ok === false && json.error === 'invalid_chain', c.nombre + ' → ' + JSON.stringify(json));
      assert(typeof json.message === 'string' && json.message.length > 0, c.nombre + ' sin message');
      assert(env.DB.state.movements.length === 0, c.nombre + ': escribió movimientos');
      assert(env.DB.state.meta_doc === null, c.nombre + ': escribió meta_doc');
      assert(env.DB.state.meta_history.length === 0, c.nombre + ': escribió historial');
    }
    // Payload de meta inválido → 400 invalid_meta sin escribir.
    const malaMeta = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: { settings: {}, accounts: [], periods: {} }, movements: buenos },
    });
    assert(malaMeta.res.status === 400, 'meta inválida status=' + malaMeta.res.status);
    assert(malaMeta.json.error === 'invalid_meta', 'meta inválida error=' + malaMeta.json.error);
    assert(env.DB.state.movements.length === 0, 'meta inválida escribió movimientos');
  });
  await caso('bootstrap agrega id:mv-<seq> a los movimientos que no lo traen', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const sinId = (await cadenaSintetica(2)).map((m) => ({ seq: m.seq, date: m.date, type: m.type, in: m.in, out: m.out, note: m.note, meta: m.meta, prevHash: m.prevHash, hash: m.hash }));
    const { res } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: sinId },
    });
    assert(res.status === 200, 'status=' + res.status);
    const ledger = await pedir(env, '/ledger', { headers: conToken() });
    assert(ledger.json.movements[0].id === 'mv-1' && ledger.json.movements[1].id === 'mv-2', 'ids=' + ledger.json.movements.map((m) => m.id).join(','));
  });
  await caso('bootstrap grande (505 movimientos) se escribe en tandas de 50', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const movements = await cadenaSintetica(505);
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.seq === 505, 'seq=' + json.seq);
    assert(env.DB.state.movements.length === 505, 'movimientos=' + env.DB.state.movements.length);
    assert(env.DB.state.meta_doc.rev === 1, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
  });

  // ============================================================
  console.log('[Caso 14] GET /ledger/export');
  await caso('sin meta → 409 meta_required', async () => {
    const { res, json } = await pedir(nuevoEnv(), '/ledger/export', { headers: conToken() });
    assert(res.status === 409, 'status=' + res.status);
    assert(json.ok === false && json.error === 'meta_required', 'body=' + JSON.stringify(json));
  });
  await caso('export de un libro bootstrapeado pasa CTEngine.importState sin lanzar', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(4);
    state.periods = { '2026-01': { closedAt: '2026-02-01T00:00:00Z' }, '2026-02': {} };
    const original = engine.exportState(state);
    await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(),
      body: { payload: payloadDeMeta(state), movements: original.movements },
    });
    const { res, json } = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.format === 'consutasas/v2', 'format=' + json.format);
    assert(json.version === engine.VERSION, 'version=' + json.version);
    assert(typeof json.exportedAt === 'string' && !isNaN(Date.parse(json.exportedAt)), 'exportedAt=' + json.exportedAt);
    assert(json.movements.length === 4, 'movements=' + json.movements.length);
    assert(json.movements.map((m) => m.seq).join(',') === '1,2,3,4', 'orden=' + json.movements.map((m) => m.seq).join(','));
    assert(json.movements[0].id === 'mv-1', 'id=' + json.movements[0].id);
    assert(json.integrity.algo === 'sha256', 'algo=' + json.integrity.algo);
    const esperado = engine.sha256Hex(engine.canonicalJson({
      settings: json.settings, accounts: json.accounts, movements: json.movements, periods: json.periods,
    }));
    assert(json.integrity.value === esperado, 'integrity=' + json.integrity.value + ' esperado=' + esperado);
    assert(json.manifest.engine === 'consutasas/engine', 'manifest.engine=' + json.manifest.engine);
    assert(json.manifest.version === engine.VERSION, 'manifest.version=' + json.manifest.version);
    assert(json.manifest.counts.accounts === 16, 'counts.accounts=' + json.manifest.counts.accounts);
    assert(json.manifest.counts.movements === 4, 'counts.movements=' + json.manifest.counts.movements);
    assert(json.manifest.counts.periods === 1, 'counts.periods=' + json.manifest.counts.periods);
    assert(json.manifest.chainOk === true, 'chainOk=' + json.manifest.chainOk);
    assert(json.manifest.chainHead === json.movements[3].hash, 'chainHead=' + json.manifest.chainHead);
    assert(JSON.stringify(json.manifest.periodsClosed) === JSON.stringify(['2026-01']),
      'periodsClosed=' + JSON.stringify(json.manifest.periodsClosed));
    assert(JSON.stringify(json.manifest.liabilitiesAccrued) === JSON.stringify({ diezmo: 0, tercero: 0 }),
      'liabilitiesAccrued=' + JSON.stringify(json.manifest.liabilitiesAccrued));
    let importado;
    try {
      importado = engine.importState(json);
    } catch (e) {
      throw new Error('importState lanzó: ' + (e && e.message));
    }
    assert(importado.movements.length === 4, 'importState movements=' + importado.movements.length);
    assert(engine.verifyChain(importado.movements), 'verifyChain tras import');
    assert(importado.settings.diezmo === state.settings.diezmo, 'settings importados');
    assert(importado.periods['2026-01'].closedAt === '2026-02-01T00:00:00Z', 'periods importados');
    assert(importado.accounts.length === 16, 'accounts importadas=' + importado.accounts.length);
  });
  await caso('export con settings.version vieja estampa siempre ENGINE_VERSION (igual que exportState)', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(1);
    state.settings.version = '1.9.9';
    const original = engine.exportState(state);
    assert(original.version === engine.VERSION, 'exportState.version=' + original.version);
    const boot = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: original.movements },
    });
    assert(boot.res.status === 200, 'bootstrap status=' + boot.res.status);
    const { json } = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(json.version === engine.VERSION, 'export.version=' + json.version);
    assert(json.manifest.version === engine.VERSION, 'manifest.version=' + json.manifest.version);
    assert(json.version === original.version, 'version distinta de exportState');
    assert(json.manifest.version === original.manifest.version, 'manifest.version distinta de exportState');
    assert(json.settings.version === '1.9.9', 'settings.version no se preserva: ' + json.settings.version);
    engine.importState(json); // no debe lanzar
  });
  await caso('export vacío (solo meta) → chainHead null (como el motor), importState también pasa', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const { res, json } = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.movements.length === 0, 'movements=' + json.movements.length);
    assert(json.manifest.chainHead === null, 'chainHead=' + json.manifest.chainHead);
    assert(JSON.stringify(json.manifest.periodsClosed) === '[]', 'periodsClosed=' + JSON.stringify(json.manifest.periodsClosed));
    assert(JSON.stringify(json.manifest.liabilitiesAccrued) === JSON.stringify({ diezmo: 0, tercero: 0 }), 'liabilitiesAccrued');
    assert(json.manifest.chainOk === true, 'chainOk=' + json.manifest.chainOk);
    assert(json.manifest.counts.movements === 0 && json.manifest.counts.periods === 0, 'counts=' + JSON.stringify(json.manifest.counts));
    engine.importState(json); // no debe lanzar
  });
  await caso('export de movimientos creados por POST /ledger/movement también importa', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    for (let i = 1; i <= 2; i++) {
      await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-000' + i, movement: movimientoValido({ note: 'Alta directa ' + i }) },
      });
    }
    const { json } = await pedir(env, '/ledger/export', { headers: conToken() });
    const importado = engine.importState(json);
    assert(importado.movements.length === 2, 'movements=' + importado.movements.length);
    assert(engine.verifyChain(importado.movements), 'verifyChain del export');
  });

  // ============================================================
  console.log('[Caso 15] Validaciones espejo de appendMovement');
  await caso('fechas de calendario imposibles → 400 invalid_movement', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    // El motor rechaza estas fechas con isValidDate; una regex sola las dejaría pasar.
    const imposibles = ['2026-13-45', '2026-02-31', '2026-00-10', '2026-04-31', '2025-02-29', '2026-02-00', '2026-1-5'];
    for (const fecha of imposibles) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: movimientoValido({ date: fecha }) },
      });
      assert(res.status === 400, fecha + ' → status=' + res.status);
      assert(json.error === 'invalid_movement', fecha + ' → error=' + json.error);
    }
    assert(env.DB.state.movements.length === 0, 'aceptó fechas imposibles');
    // El 29/02 solo existe en bisiesto: 2024 sí, 2025 no (ya probado arriba).
    const bisiesto = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0002', movement: movimientoValido({ date: '2024-02-29' }) },
    });
    assert(bisiesto.res.status === 200, '2024-02-29 status=' + bisiesto.res.status);
  });
  await caso('reglas por tipo: retiro/aporte/apertura y movimiento sin in ni out', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const entrada = { account: 'zelle', currency: 'USD', amount: 10, rateAt: 1 };
    const salida = { account: 'binance', currency: 'USD', amount: 9, rateAt: 1 };
    const rechazados = [
      { nombre: 'sin in ni out', movement: { date: '2026-02-10', type: 'transfer', note: 'x' } },
      { nombre: 'withdrawal con in', movement: { date: '2026-02-10', type: 'withdrawal', in: entrada } },
      { nombre: 'contribution con out', movement: { date: '2026-02-10', type: 'contribution', in: entrada, out: salida } },
      { nombre: 'opening con out', movement: { date: '2026-02-10', type: 'opening', in: entrada, out: salida } },
      { nombre: 'opening sin in', movement: { date: '2026-02-10', type: 'opening', out: salida } },
    ];
    for (const r of rechazados) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: r.movement },
      });
      assert(res.status === 400, r.nombre + ' → status=' + res.status);
      assert(json.error === 'invalid_movement', r.nombre + ' → ' + JSON.stringify(json));
    }
    const aceptados = [
      { nombre: 'withdrawal solo out', movement: { date: '2026-02-10', type: 'withdrawal', out: salida } },
      { nombre: 'contribution solo in', movement: { date: '2026-02-10', type: 'contribution', in: entrada } },
      { nombre: 'opening con in', movement: { date: '2026-02-10', type: 'opening', in: entrada } },
      { nombre: 'exchange con in y out', movement: { date: '2026-02-10', type: 'exchange', in: entrada, out: salida } },
    ];
    for (let i = 0; i < aceptados.length; i++) {
      const a = aceptados[i];
      const { res } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-acepta-' + i, movement: a.movement },
      });
      assert(res.status === 200, a.nombre + ' → status=' + res.status);
    }
    assert(env.DB.state.movements.length === 4, 'movimientos=' + env.DB.state.movements.length);
  });
  await caso('in/out: monto > 0, moneda válida, cuenta conocida y moneda de la cuenta', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const rechazados = [
      { nombre: 'amount 0', movement: movimientoValido({ in: { account: 'zelle', currency: 'USD', amount: 0, rateAt: 1 } }) },
      { nombre: 'amount negativo', movement: movimientoValido({ in: { account: 'zelle', currency: 'USD', amount: -5, rateAt: 1 } }) },
      { nombre: 'amount string', movement: movimientoValido({ in: { account: 'zelle', currency: 'USD', amount: '100', rateAt: 1 } }) },
      { nombre: 'amount ausente', movement: movimientoValido({ out: { account: 'binance', currency: 'USD', rateAt: 1 } }) },
      { nombre: 'currency inválida', movement: movimientoValido({ in: { account: 'zelle', currency: 'BTC', amount: 10, rateAt: 1 } }) },
      { nombre: 'cuenta desconocida', movement: movimientoValido({ in: { account: 'fantasma', currency: 'USD', amount: 10, rateAt: 1 } }) },
      { nombre: 'cuenta de otra moneda', movement: movimientoValido({ in: { account: 'peru', currency: 'USD', amount: 10, rateAt: 1 } }) },
    ];
    for (const r of rechazados) {
      const { res, json } = await pedir(env, '/ledger/movement', {
        method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: r.movement },
      });
      assert(res.status === 400, r.nombre + ' → status=' + res.status);
      assert(json.error === 'invalid_movement', r.nombre + ' → ' + JSON.stringify(json));
    }
    assert(env.DB.state.movements.length === 0, 'aceptó in/out inválidos');
  });
  await caso('rateAt no numérico y claves extra se normalizan igual que el motor (mismo hash)', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const entrada = {
      date: '2026-01-15',
      type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: '3.5', extra: 'se descarta' },
      out: { account: 'binance', currency: 'USD', amount: 95 },
      note: 'Normalización ñ 😀',
      meta: { ambito: 'negocio' },
    };
    const motor = engine.appendMovement(state, JSON.parse(JSON.stringify(entrada)));
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: entrada },
    });
    assert(res.status === 200, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 150));
    assert(motor.in.rateAt === null, 'el motor no normalizó rateAt=' + JSON.stringify(motor.in.rateAt));
    assert(json.movement.in.rateAt === null, 'rateAt=' + JSON.stringify(json.movement.in.rateAt));
    assert(json.movement.in.extra === undefined, 'in.extra no se descartó');
    assert(json.movement.hash === motor.hash, 'worker=' + json.movement.hash + ' engine=' + motor.hash);
  });

  // ============================================================
  console.log('[Caso 16] Carreras del POST /ledger/movement');
  await caso('el INSERT pierde el seq → reintenta con el head nuevo y la cadena verifica', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const rival = await movimientoEncadenado(1, null, 'otro dispositivo');
    // Antes del INSERT, otro dispositivo ocupa el seq 1 (ON CONFLICT(seq) DO NOTHING → changes 0).
    env.DB.gancho(/^INSERT INTO movements .* ON CONFLICT\(seq\) DO NOTHING$/, (st) => {
      st.movements.push({
        seq: 1, hash: rival.hash, client_id: 'dispositivo-b',
        payload: JSON.stringify(rival), created_at: new Date().toISOString(),
      });
    });
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: movimientoValido() },
    });
    assert(res.status === 200, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 150));
    assert(json.duplicate === false, 'duplicate=' + json.duplicate);
    assert(json.movement.seq === 2, 'seq=' + json.movement.seq);
    assert(json.movement.prevHash === rival.hash, 'prevHash=' + json.movement.prevHash);
    assert(env.DB.state.movements.length === 2, 'movimientos=' + env.DB.state.movements.length);
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.movements.length === 2, 'libro=' + libro.json.movements.length);
    assert(engine.verifyChain(libro.json.movements), 'la cadena (rival + movimiento) no verifica');
  });
  await caso('carrera de client_id: UNIQUE en el INSERT → duplicate con el movimiento ya guardado', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const rival = await movimientoEncadenado(3, 'a'.repeat(64), 'mismo dispositivo reintentando');
    // Otro intento con el MISMO clientId ya quedó guardado en otro seq: el INSERT
    // no choca por seq pero sí por el índice único parcial de client_id.
    env.DB.gancho(/^INSERT INTO movements .* ON CONFLICT\(seq\) DO NOTHING$/, (st) => {
      st.movements.push({
        seq: 3, hash: rival.hash, client_id: 'cliente-carrera-1',
        payload: JSON.stringify(rival), created_at: new Date().toISOString(),
      });
    });
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-carrera-1', movement: movimientoValido() },
    });
    assert(res.status === 200, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 150));
    assert(json.ok === true && json.duplicate === true, 'body=' + JSON.stringify(json).slice(0, 150));
    assert(json.movement.seq === 3 && json.movement.note === 'mismo dispositivo reintentando',
      'movement=' + JSON.stringify(json.movement).slice(0, 150));
    assert(env.DB.state.movements.length === 1, 'insertó de más: ' + env.DB.state.movements.length);
  });

  // ============================================================
  console.log('[Caso 17] Carrera del CAS en PUT /ledger/meta');
  await caso('otro dispositivo gana el rev entre el SELECT y el batch → 409 rev_conflict con current', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload } });
    // Justo después de que nuestro SELECT vea rev 1, otro dispositivo escribe rev 2.
    const otro = payloadDeMeta(state);
    otro.settings.diezmo = 0.2;
    env.DB.gancho(
      /^SELECT rev, payload FROM meta_doc WHERE id = 1$/,
      (st) => {
        const guardado = JSON.stringify(otro);
        st.meta_doc = { id: 1, rev: 2, payload: guardado, updated_at: new Date().toISOString() };
        st.meta_history.push({ rev: 2, payload: guardado, updated_at: new Date().toISOString() });
      },
      { despues: true }
    );
    const nuevo = payloadDeMeta(state);
    nuevo.settings.diezmo = 0.15;
    const { res, json } = await pedir(env, '/ledger/meta', {
      method: 'PUT', headers: conToken(), body: { baseRev: 1, payload: nuevo },
    });
    assert(res.status === 409, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.ok === false && json.error === 'rev_conflict', 'body=' + JSON.stringify(json).slice(0, 200));
    assert(json.current && json.current.rev === 2, 'current.rev=' + (json.current && json.current.rev));
    assert(json.current.payload.settings.diezmo === 0.2, 'current.payload=' + JSON.stringify(json.current.payload.settings));
    // El batch no pisó la rev del otro dispositivo.
    assert(env.DB.state.meta_doc.rev === 2, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
    assert(JSON.parse(env.DB.state.meta_doc.payload).settings.diezmo === 0.2, 'payload pisado');
    assert(env.DB.state.meta_history.map((h) => h.rev).join(',') === '1,2',
      'historial=' + env.DB.state.meta_history.map((h) => h.rev).join(','));
  });
  await caso('baseRev obsoleta más allá de la ventana del historial → 409 sin tocar meta_doc', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload } });
    // El SELECT ve rev 1, pero antes del batch el libro salta a rev 61 con el
    // historial podado (solo 12..61): la rev 2 que escribiríamos ya no está en
    // meta_history, así que UNIQUE no puede desempatar. Solo la guarda del CAS
    // (WHERE meta_doc.rev = baseRev) impide retroceder meta_doc a la rev 2.
    const lejano = payloadDeMeta(state);
    lejano.settings.diezmo = 0.77;
    env.DB.gancho(
      /^SELECT rev, payload FROM meta_doc WHERE id = 1$/,
      (st) => {
        const guardado = JSON.stringify(lejano);
        st.meta_doc = { id: 1, rev: 61, payload: guardado, updated_at: new Date().toISOString() };
        st.meta_history = [];
        for (let rev = 12; rev <= 61; rev++) {
          st.meta_history.push({ rev, payload: guardado, updated_at: new Date().toISOString() });
        }
      },
      { despues: true }
    );
    const nuevo = payloadDeMeta(state);
    nuevo.settings.diezmo = 0.99;
    const { res, json } = await pedir(env, '/ledger/meta', {
      method: 'PUT', headers: conToken(), body: { baseRev: 1, payload: nuevo },
    });
    assert(res.status === 409, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.error === 'rev_conflict', 'error=' + json.error);
    assert(json.current.rev === 61, 'current.rev=' + json.current.rev);
    assert(json.current.payload.settings.diezmo === 0.77, 'current.payload=' + JSON.stringify(json.current.payload.settings));
    assert(env.DB.state.meta_doc.rev === 61, 'meta_doc.rev retrocedió a ' + env.DB.state.meta_doc.rev);
    assert(JSON.parse(env.DB.state.meta_doc.payload).settings.diezmo === 0.77, 'payload pisado por una rev vieja');
    const revs = env.DB.state.meta_history.map((h) => h.rev).sort((a, b) => a - b);
    assert(revs[0] === 12 && revs[revs.length - 1] === 61, 'historial tocado: ' + revs[0] + '..' + revs[revs.length - 1]);
  });
  await caso('el batch falla sin que cambie la rev → 500 internal_error (no 409 falso)', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const payload = payloadDeMeta(state);
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload } });
    env.DB.gancho(/^INSERT INTO meta_doc .* ON CONFLICT\(id\) DO UPDATE/, () => {
      throw new Error('D1_ERROR: fallo simulado de escritura');
    });
    const { res, json } = await pedir(env, '/ledger/meta', {
      method: 'PUT', headers: conToken(), body: { baseRev: 1, payload: payloadDeMeta(state) },
    });
    assert(res.status === 500, 'status=' + res.status);
    assert(json.ok === false && json.error === 'internal_error', 'body=' + JSON.stringify(json).slice(0, 200));
    assert(env.DB.state.meta_doc.rev === 1, 'meta_doc.rev=' + env.DB.state.meta_doc.rev);
    assert(env.DB.state.meta_history.length === 1, 'historial=' + env.DB.state.meta_history.length);
  });

  // ============================================================
  console.log('[Caso 18] Bootstrap recuperable');
  await caso('bootstrap concurrente: el que llega tarde recibe 409 y no borra ni mezcla el libro del ganador', async () => {
    const env = nuevoEnv();
    const stateB = engine.createInitialState();
    const exportB = await cadenaSintetica(2);
    // El ganador (dispositivo A) tiene otro libro: 3 transferencias y otro diezmo.
    const stateA = estadoConMovimientos(3);
    stateA.settings.diezmo = 0.13;
    const exportA = engine.exportState(stateA);
    // Justo antes del DELETE condicionado de B, A completa su bootstrap entero.
    env.DB.gancho(/^DELETE FROM movements WHERE NOT EXISTS/, (st) => {
      const payloadA = JSON.stringify(payloadDeMeta(stateA));
      st.meta_doc = { id: 1, rev: 1, payload: payloadA, updated_at: new Date().toISOString() };
      st.meta_history.push({ rev: 1, payload: payloadA, updated_at: new Date().toISOString() });
      exportA.movements.forEach((m) =>
        st.movements.push({
          seq: m.seq, hash: m.hash, client_id: null,
          payload: JSON.stringify(m), created_at: new Date().toISOString(),
        })
      );
    });
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(stateB), movements: exportB },
    });
    assert(res.status === 409, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.ok === false && json.error === 'already_initialized', 'body=' + JSON.stringify(json).slice(0, 200));
    // El libro de A queda intacto: sus 3 movimientos y su meta, sin nada de B.
    assert(env.DB.state.movements.length === 3, 'movimientos=' + env.DB.state.movements.length);
    assert(env.DB.state.movements.map((f) => f.seq).join(',') === '1,2,3',
      'seqs=' + env.DB.state.movements.map((f) => f.seq).join(','));
    assert(JSON.parse(env.DB.state.meta_doc.payload).settings.diezmo === 0.13, 'meta de A pisada');
    assert(env.DB.state.meta_history.length === 1, 'historial=' + env.DB.state.meta_history.length);
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.movements.length === 3, 'libro=' + libro.json.movements.length);
    assert(libro.json.movements.every((m) => m.note.indexOf('Transferencia #') === 0),
      'movimientos mezclados: ' + libro.json.movements.map((m) => m.note).join(' | '));
    assert(engine.verifyChain(libro.json.movements), 'la cadena de A no verifica');
    assert(libro.json.rev === 1, 'rev=' + libro.json.rev);
  });
  await caso('bootstrap rechaza cadena con dos reversas del mismo seq', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const base = await cadenaSintetica(3);
    const dup = await rehashChain(base.map((m, i) => (i === 1 || i === 2 ? Object.assign({}, m, { meta: { reversalOf: 1 } }) : m)));
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: dup },
    });
    assert(res.status === 400, 'status=' + res.status);
    assert(json.error === 'invalid_chain', 'error=' + json.error);
    assert(/reversa duplicada/.test(json.message || ''), 'message=' + json.message);
    assert(env.DB.state.movements.length === 0, 'escribió movimientos');
    assert(env.DB.state.meta_doc === null, 'escribió meta_doc');
    // El mismo seq en meta.reversalOf y meta.case.reversalOf es UNA reversa (no duplicado).
    const envOk = nuevoEnv();
    const doble = await rehashChain(base.map((m, i) =>
      (i === 1 ? Object.assign({}, m, { meta: { reversalOf: 1, case: { reversalOf: 1 } } }) : m)
    ));
    const ok = await pedir(envOk, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: doble },
    });
    assert(ok.res.status === 200, 'doble campo status=' + ok.res.status + ' ' + ok.text.slice(0, 150));
  });
  await caso('dos reversas de originales distintos son válidas (bootstrap 200 y export chainOk:true)', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const base = await cadenaSintetica(4);
    // seq 3 revierte el 1 y seq 4 revierte el 2: dos reversas, originales distintos.
    const conReversas = await rehashChain(base.map((m, i) => {
      if (i === 2) return Object.assign({}, m, { meta: { reversalOf: 1 } });
      if (i === 3) return Object.assign({}, m, { meta: { reversalOf: 2 } });
      return m;
    }));
    const boot = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: conReversas },
    });
    assert(boot.res.status === 200, 'status=' + boot.res.status + ' ' + boot.text.slice(0, 200));
    assert(boot.json.seq === 4 && boot.json.rev === 1, 'body=' + JSON.stringify(boot.json));
    const { json } = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(json.movements.length === 4, 'movements=' + json.movements.length);
    assert(json.manifest.chainOk === true, 'chainOk=' + json.manifest.chainOk);
    assert(engine.verifyChain(json.movements), 'verifyChain');
    const importado = engine.importState(json);
    assert(importado.movements.length === 4, 'importState movements=' + importado.movements.length);
    assert(importado.movements[2].meta.reversalOf === 1 && importado.movements[3].meta.reversalOf === 2,
      'reversalOf importados: ' + JSON.stringify(importado.movements.map((m) => m.meta.reversalOf)));
  });
  await caso('cadena mezclada antes de meta_doc → 500 sin escribir meta_doc y el reintento completa', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const movements = await cadenaSintetica(120);
    const rival = await movimientoEncadenado(121, 'f'.repeat(64), 'tanda de otro bootstrap');
    let inserts = 0;
    // Entre dos tandas nuestras, otro bootstrap alcanza a meter una tanda suya
    // (fila de más al final): la cadena de la base ya no es la validada.
    env.DB.gancho(
      /^INSERT INTO movements \(seq, hash, client_id, payload, created_at\) SELECT \?, \?, NULL, \?, \? WHERE NOT EXISTS/,
      (st) => {
        inserts++;
        if (inserts === 60) {
          st.movements.push({
            seq: 121, hash: rival.hash, client_id: null,
            payload: JSON.stringify(rival), created_at: new Date().toISOString(),
          });
        }
      },
      { unaVez: false }
    );
    const primera = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(primera.res.status === 500, 'status=' + primera.res.status + ' ' + primera.text.slice(0, 200));
    assert(primera.json.ok === false && primera.json.error === 'internal_error',
      'body=' + JSON.stringify(primera.json).slice(0, 200));
    assert(env.DB.state.meta_doc === null, 'escribió meta_doc con la cadena mezclada');
    assert(env.DB.state.meta_history.length === 0, 'escribió historial con la cadena mezclada');
    assert(env.DB.state.movements.length === 121, 'movimientos=' + env.DB.state.movements.length);
    // Sin meta_doc la base sigue "no inicializada": el reintento limpia y completa.
    const segunda = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(segunda.res.status === 200, 'reintento status=' + segunda.res.status + ' ' + segunda.text.slice(0, 200));
    assert(env.DB.state.movements.length === 120, 'movimientos tras reintento=' + env.DB.state.movements.length);
    assert(env.DB.state.meta_doc && env.DB.state.meta_doc.rev === 1, 'meta_doc tras reintento');
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.head.seq === 120, 'head.seq=' + libro.json.head.seq);
    assert(engine.verifyChain(libro.json.movements), 'verifyChain tras el reintento');
  });
  await caso('re-chequeo de chainError antes de meta_doc: una fila pisada bloquea el metaInsert', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const movements = await cadenaSintetica(3);
    let inserts = 0;
    // Mismo largo (3 filas), pero el payload del seq 2 queda pisado por otra
    // tanda con el hash viejo: lo caza el chainError previo al metaInsert.
    env.DB.gancho(
      /^INSERT INTO movements \(seq, hash, client_id, payload, created_at\) SELECT \?, \?, NULL, \?, \? WHERE NOT EXISTS/,
      (st) => {
        inserts++;
        if (inserts === 3) {
          const fila = st.movements.find((f) => f.seq === 2);
          const alterado = Object.assign({}, JSON.parse(fila.payload), { note: 'pisado por otra tanda' });
          fila.payload = JSON.stringify(alterado);
        }
      },
      { unaVez: false }
    );
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(res.status === 500, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.ok === false && json.error === 'internal_error', 'body=' + JSON.stringify(json).slice(0, 200));
    assert(/hash inválido en seq 2/.test(json.message || ''), 'message=' + json.message);
    assert(env.DB.state.meta_doc === null, 'escribió meta_doc con la cadena rota');
    assert(env.DB.state.movements.length === 3, 'movimientos=' + env.DB.state.movements.length);
    // Recuperable: sin meta_doc, el reintento limpia y completa.
    const reintento = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(reintento.res.status === 200, 'reintento status=' + reintento.res.status + ' ' + reintento.text.slice(0, 200));
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.movements.length === 3 && libro.json.head.seq === 3, 'libro=' + libro.json.movements.length);
    assert(engine.verifyChain(libro.json.movements), 'verifyChain tras el reintento');
  });
  await caso('base parcial sin meta_doc → limpia los restos y completa', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(2);
    const exportado = engine.exportState(state);
    const huerfano = await movimientoEncadenado(1, null, 'resto de un bootstrap anterior');
    env.DB.state.movements.push({
      seq: 1, hash: huerfano.hash, client_id: null,
      payload: JSON.stringify(huerfano), created_at: new Date().toISOString(),
    });
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(),
      body: { payload: payloadDeMeta(state), movements: exportado.movements },
    });
    assert(res.status === 200, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.seq === 2 && json.rev === 1, 'body=' + JSON.stringify(json));
    assert(env.DB.state.movements.length === 2, 'movimientos=' + env.DB.state.movements.length);
    assert(env.DB.state.meta_doc && env.DB.state.meta_doc.rev === 1, 'meta_doc no escrito al final');
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.movements[0].note === exportado.movements[0].note, 'no limpió el resto huérfano');
    assert(engine.verifyChain(libro.json.movements), 'cadena');
  });
  await caso('cadena inválida con restos parciales → 400 y los restos no se tocan', async () => {
    const env = nuevoEnv();
    const state = estadoConMovimientos(2);
    const exportado = engine.exportState(state);
    const huerfano = await movimientoEncadenado(1, null, 'resto de un bootstrap anterior');
    env.DB.state.movements.push({
      seq: 1, hash: huerfano.hash, client_id: null,
      payload: JSON.stringify(huerfano), created_at: new Date().toISOString(),
    });
    const roto = exportado.movements.map((m, i) => (i === 1 ? Object.assign({}, m, { hash: 'f'.repeat(64) }) : m));
    const { res, json } = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: roto },
    });
    assert(res.status === 400, 'status=' + res.status);
    assert(json.error === 'invalid_chain', 'error=' + json.error);
    assert(env.DB.state.movements.length === 1 && env.DB.state.movements[0].note === undefined,
      'los restos se tocaron: ' + env.DB.state.movements.length);
    assert(env.DB.state.meta_doc === null, 'escribió meta_doc con la cadena inválida');
  });
  await caso('fallo en un batch intermedio → el reintento completa sin duplicados', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const movements = await cadenaSintetica(120);
    let inserts = 0;
    env.DB.gancho(
      /^INSERT INTO movements \(seq, hash, client_id, payload, created_at\) SELECT \?, \?, NULL, \?, \? WHERE NOT EXISTS/,
      () => {
        inserts++;
        if (inserts === 60) throw new Error('D1_ERROR: fallo simulado a mitad del bootstrap');
      },
      { unaVez: false }
    );
    const primera = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(primera.res.status === 500, '1er intento status=' + primera.res.status);
    assert(env.DB.state.meta_doc === null, 'meta_doc no debe existir tras el fallo');
    const prefijo = env.DB.state.movements.length;
    assert(prefijo > 0 && prefijo < 120, 'prefijo escrito=' + prefijo);
    const segunda = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
    });
    assert(segunda.res.status === 200, '2º intento status=' + segunda.res.status + ' ' + segunda.text.slice(0, 200));
    assert(env.DB.state.movements.length === 120, 'movimientos=' + env.DB.state.movements.length);
    assert(env.DB.state.meta_doc && env.DB.state.meta_doc.rev === 1, 'meta_doc.rev tras el reintento');
    const libro = await pedir(env, '/ledger', { headers: conToken() });
    assert(libro.json.movements.length === 120, 'libro=' + libro.json.movements.length);
    assert(libro.json.head.seq === 120, 'head.seq=' + libro.json.head.seq);
    const seqs = libro.json.movements.map((m) => m.seq).join(',');
    const esperados = Array.from({ length: 120 }, (_, i) => i + 1).join(',');
    assert(seqs === esperados, 'seqs duplicados o faltantes');
    assert(engine.verifyChain(libro.json.movements), 'verifyChain del reintento');
  });
  await caso('bootstrap rechaza reversalOf con tipo inválido en la cadena', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    const base = await cadenaSintetica(2);
    const conReversal = async (metaDe) => {
      const copia = base.map((m, i) => (i === 0 ? Object.assign({}, m, { meta: metaDe }) : m));
      return rehashChain(copia);
    };
    const malos = [
      { nombre: 'string', meta: { reversalOf: 'uno' } },
      { nombre: 'objeto', meta: { reversalOf: {} } },
      { nombre: 'cero', meta: { reversalOf: 0 } },
      { nombre: 'negativo', meta: { reversalOf: -1 } },
      { nombre: 'decimal', meta: { reversalOf: 1.5 } },
      { nombre: 'booleano', meta: { reversalOf: true } },
      { nombre: 'case string', meta: { case: { reversalOf: '2' } } },
    ];
    for (const malo of malos) {
      const movements = await conReversal(malo.meta);
      const { res, json } = await pedir(env, '/ledger/bootstrap', {
        method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
      });
      assert(res.status === 400, malo.nombre + ' → status=' + res.status);
      assert(json.error === 'invalid_chain', malo.nombre + ' → ' + JSON.stringify(json).slice(0, 150));
      assert(/reversalOf/.test(json.message || ''), malo.nombre + ' → message=' + json.message);
    }
    assert(env.DB.state.movements.length === 0, 'escribió movimientos con reversalOf inválido');
    // Los tipos válidos (null, entero >= 1, y case.reversalOf) pasan.
    for (const bueno of [{ reversalOf: null }, { reversalOf: 1 }, { case: { reversalOf: 2 } }]) {
      const envOk = nuevoEnv();
      const movements = await conReversal(bueno);
      const { res } = await pedir(envOk, '/ledger/bootstrap', {
        method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements },
      });
      assert(res.status === 200, JSON.stringify(bueno) + ' → status=' + res.status);
    }
  });

  // ============================================================
  console.log('[Caso 19] manifest del export alineado a CTEngine.manifest()');
  await caso('mismas claves y mismos valores (counts, periodsClosed array, liabilitiesAccrued)', async () => {
    const env = nuevoEnv();
    const FX = engine.buildFx(FIXTURE_RATES);
    const state = engine.createInitialState();
    engine.executeCase(state, FX, {
      pair: ['VES', 'PEN'], deposit: 1000, date: '2026-01-15',
      depositAccount: 'provincial', deliverAccount: 'peru', note: 'caso 1',
    });
    engine.executeCase(state, FX, {
      pair: ['USD', 'USD'], deposit: 320, date: '2026-01-16',
      depositAccount: 'zelle', deliverAccount: 'efectivo-usd', note: 'caso 2',
    });
    state.periods = { '2026-01': { closedAt: '2026-02-01T00:00:00Z' }, '2026-02': {} };
    const exportado = engine.exportState(state);
    const boot = await pedir(env, '/ledger/bootstrap', {
      method: 'POST', headers: conToken(), body: { payload: payloadDeMeta(state), movements: exportado.movements },
    });
    assert(boot.res.status === 200, 'bootstrap status=' + boot.res.status);
    const { json } = await pedir(env, '/ledger/export', { headers: conToken() });
    const motor = engine.manifest(state);
    assert(
      JSON.stringify(Object.keys(json.manifest).sort()) === JSON.stringify(Object.keys(motor).sort()),
      'claves del manifest: ' + JSON.stringify(Object.keys(json.manifest).sort()) + ' vs ' + JSON.stringify(Object.keys(motor).sort())
    );
    assert(json.manifest.engine === motor.engine, 'engine=' + json.manifest.engine);
    assert(json.manifest.version === motor.version, 'version=' + json.manifest.version + ' vs ' + motor.version);
    assert(JSON.stringify(json.manifest.counts) === JSON.stringify(motor.counts),
      'counts=' + JSON.stringify(json.manifest.counts) + ' vs ' + JSON.stringify(motor.counts));
    assert(json.manifest.chainOk === motor.chainOk && json.manifest.chainOk === true, 'chainOk=' + json.manifest.chainOk);
    assert(json.manifest.chainHead === motor.chainHead, 'chainHead=' + json.manifest.chainHead + ' vs ' + motor.chainHead);
    assert(JSON.stringify(json.manifest.periodsClosed) === JSON.stringify(motor.periodsClosed),
      'periodsClosed=' + JSON.stringify(json.manifest.periodsClosed) + ' vs ' + JSON.stringify(motor.periodsClosed));
    assert(JSON.stringify(json.manifest.periodsClosed) === JSON.stringify(['2026-01']),
      'periodsClosed=' + JSON.stringify(json.manifest.periodsClosed));
    assert(JSON.stringify(json.manifest.liabilitiesAccrued) === JSON.stringify(motor.liabilitiesAccrued),
      'liabilitiesAccrued=' + JSON.stringify(json.manifest.liabilitiesAccrued) + ' vs ' + JSON.stringify(motor.liabilitiesAccrued));
    assert(json.manifest.liabilitiesAccrued.diezmo > 0 && json.manifest.liabilitiesAccrued.tercero > 0,
      'pasivos en cero: ' + JSON.stringify(json.manifest.liabilitiesAccrued));
    assert(json.manifest.generatedAt === json.exportedAt, 'generatedAt distinto de exportedAt');
  });

  // ============================================================
  console.log('[Caso 20] Reversa: TOCTOU y cadena con duplicados');
  await caso('la reversa rival aparece tras el pre-chequeo → el re-chequeo del bucle da 409', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const base = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(), body: { clientId: 'cliente-0001', movement: movimientoValido({ note: 'base' }) },
    });
    assert(base.res.status === 200, 'base status=' + base.res.status);
    // Justo después del pre-chequeo (primer SELECT de reversa), otro dispositivo
    // inserta su reversa del seq 1.
    const rival = await movimientoEncadenado(2, base.json.movement.hash, 'reversa rival', { reversalOf: 1 });
    env.DB.gancho(
      /^SELECT seq FROM movements WHERE json_extract\(payload/,
      (st) => {
        st.movements.push({
          seq: 2, hash: rival.hash, client_id: 'cliente-rival-1',
          payload: JSON.stringify(rival), created_at: new Date().toISOString(),
        });
      },
      { despues: true }
    );
    const { res, json } = await pedir(env, '/ledger/movement', {
      method: 'POST', headers: conToken(),
      body: { clientId: 'cliente-0002', movement: movimientoValido({ meta: { reversalOf: 1 } }) },
    });
    assert(res.status === 409, 'status=' + res.status + ' ' + JSON.stringify(json).slice(0, 200));
    assert(json.ok === false && json.error === 'reversal_exists', 'body=' + JSON.stringify(json).slice(0, 200));
    assert(json.reversalOf === 1 && json.seq === 2, 'body=' + JSON.stringify(json).slice(0, 200));
    assert(env.DB.state.movements.length === 2, 'movimientos=' + env.DB.state.movements.length);
  });
  await caso('export marca chainOk:false con reversas duplicadas o un hash roto', async () => {
    const env = nuevoEnv();
    const state = engine.createInitialState();
    await pedir(env, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    const base = await cadenaSintetica(3);
    // Duplicado sembrado directo en la base: simula una carrera vieja que el POST
    // dejó pasar antes de existir el re-chequeo.
    const dup = await rehashChain(base.map((m, i) => (i === 1 || i === 2 ? Object.assign({}, m, { meta: { reversalOf: 1 } }) : m)));
    dup.forEach((m) =>
      env.DB.state.movements.push({
        seq: m.seq, hash: m.hash, client_id: null,
        payload: JSON.stringify(m), created_at: new Date().toISOString(),
      })
    );
    const uno = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(uno.res.status === 200, 'status=' + uno.res.status);
    assert(uno.json.movements.length === 3, 'movements=' + uno.json.movements.length);
    assert(uno.json.manifest.chainOk === false, 'chainOk con duplicados=' + uno.json.manifest.chainOk);
    // Un hash roto también baja chainOk (el export sigue respondiendo 200).
    const roto = Object.assign({}, dup[1], { note: 'alterado a mano' });
    env.DB.state.movements[1] = Object.assign({}, env.DB.state.movements[1], { payload: JSON.stringify(roto) });
    const dos = await pedir(env, '/ledger/export', { headers: conToken() });
    assert(dos.res.status === 200, 'status con hash roto=' + dos.res.status);
    assert(dos.json.manifest.chainOk === false, 'chainOk con hash roto=' + dos.json.manifest.chainOk);
    // Con la cadena original del motor, chainOk vuelve a true.
    const envOk = nuevoEnv();
    await pedir(envOk, '/ledger/meta', { method: 'PUT', headers: conToken(), body: { baseRev: 0, payload: payloadDeMeta(state) } });
    base.forEach((m) =>
      envOk.DB.state.movements.push({
        seq: m.seq, hash: m.hash, client_id: null,
        payload: JSON.stringify(m), created_at: new Date().toISOString(),
      })
    );
    const ok = await pedir(envOk, '/ledger/export', { headers: conToken() });
    assert(ok.json.manifest.chainOk === true, 'chainOk con cadena sana=' + ok.json.manifest.chainOk);
  });

  // ============================================================
  console.log('[Caso 21] El token nunca sale en una respuesta');
  await caso('ningún cuerpo devuelto contiene el SYNC_TOKEN', async () => {
    assert(respuestasVistas.length > 60, 'respuestas registradas=' + respuestasVistas.length);
    const fugas = respuestasVistas.filter((body) => body.indexOf(TOKEN) >= 0);
    assert(fugas.length === 0, 'el token aparece en ' + fugas.length + ' respuesta(s)');
  });
}

main()
  .then(function () {
    finalizar();
  })
  .catch(function (e) {
    console.log('  ✗ error fatal: ' + (e && e.message));
    console.log(e && e.stack ? e.stack : '');
    failed++;
    finalizar();
  });

function finalizar() {
  const total = passed + failed;
  console.log('');
  console.log('===== RESULTADO: ' + passed + '/' + total + ' OK =====');
  process.exit(failed ? 1 : 0);
}
