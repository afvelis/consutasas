/**
 * Cloudflare Worker de sincronización multi-dispositivo del libro ConsuTasas
 * (consutasas-sync, v1.0.0). Sin dependencias: ESM + `crypto.subtle` + D1.
 *
 * La nube guarda DOS cosas, con reglas de escritura distintas:
 *  - `movements`: libro append-only. Cada alta la hace el Worker: lee el head,
 *    toma `seq = head.seq + 1`, encadena `prevHash` y calcula el hash con el
 *    MISMO `canonicalJson` + SHA-256 que `webapp/assets/engine.js` (si cambia
 *    una coma, la cadena del cliente deja de verificar). El `client_id` hace la
 *    idempotencia: reintentar el mismo POST devuelve el movimiento ya guardado.
 *  - `meta_doc` (+ `meta_history`): settings/cuentas/periodos como documento
 *    único con `rev` monótono y compare-and-swap sobre `baseRev`, para que dos
 *    dispositivos no se pisen (el que pierde recibe `rev_conflict` + el estado
 *    vigente y fusiona).
 *
 * Todos los endpoints exigen `Authorization: Bearer <SYNC_TOKEN>` salvo
 * `GET /health` y el preflight `OPTIONS`. El token es un secret del Worker y
 * nunca sale en una respuesta. CORS se abre solo para la app publicada
 * (https://afvelis.github.io) y para desarrollo local en cualquier puerto.
 */

const SERVICE = 'consutasas-sync';
const VERSION = '1.0.0';

/** Semilla de la cadena: mismo literal que `GENESIS` en webapp/assets/engine.js. */
const GENESIS = 'GENESIS';

/** Tipos de movimiento aceptados (espejo de `MOVEMENT_TYPES` del motor). */
const MOVEMENT_TYPES = ['operation', 'transfer', 'withdrawal', 'contribution', 'exchange', 'legacy', 'opening'];

/** Monedas válidas de una cuenta (espejo de `CURRENCIES` del motor). */
const CURRENCIES = ['USD', 'VES', 'PEN', 'COP', 'CLP', 'MXN', 'EUR'];

/** Versión del motor (espejo de `VERSION` en webapp/assets/engine.js). */
const ENGINE_VERSION = '2.0.0';

/** Límites del Worker (documentados en README). */
const MAX_BODY_BYTES = 256 * 1024;
const PAGE_LIMIT = 500;
const SEQ_RETRIES = 5;
const META_HISTORY_KEEP = 50;
const BOOTSTRAP_CHUNK = 50;

/** Validaciones de forma: mismas expresiones que el motor / el esquema. */
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Orígenes con permiso de CORS: la app publicada y localhost/127.0.0.1 en cualquier puerto. */
const ALLOWED_ORIGIN_RE = /^(https:\/\/afvelis\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?)$/;

/**
 * SQL que usa el Worker, centralizado y simple a propósito: el test lo simula
 * con un stub en memoria que despacha por el texto de la consulta.
 */
const SQL = {
  /** Último movimiento de la cadena (head). */
  head: 'SELECT seq, hash FROM movements ORDER BY seq DESC LIMIT 1',
  /** Idempotencia: movimiento ya guardado con ese client_id. */
  byClientId: 'SELECT seq, payload FROM movements WHERE client_id = ? LIMIT 1',
  /** Existencia de un seq (destino de una reversa). */
  bySeq: 'SELECT seq FROM movements WHERE seq = ? LIMIT 1',
  /** Página de movimientos posteriores a `since` (se pide LIMIT+1 para saber si hay más). */
  since: 'SELECT payload FROM movements WHERE seq > ? ORDER BY seq ASC LIMIT ?',
  /** Libro completo para /ledger/export. */
  all: 'SELECT payload FROM movements ORDER BY seq ASC',
  /**
   * Limpieza de restos de un bootstrap que falló a medias. Condicionada a que NO
   * exista meta_doc: si otro dispositivo completó un bootstrap mientras tanto,
   * este DELETE no toca su libro (meta_doc es la marca de "libro inicializado").
   */
  deleteMovements: 'DELETE FROM movements WHERE NOT EXISTS (SELECT 1 FROM meta_doc WHERE id = 1)',
  /** Alta de movimiento: si el seq ya lo tomó otro, no inserta (reintento). */
  insert:
    'INSERT INTO movements (seq, hash, client_id, payload, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(seq) DO NOTHING',
  /**
   * Alta de movimiento del bootstrap: sin client_id (no viene de un dispositivo)
   * y con la misma guarda que el DELETE. Así el bootstrap que llega tarde a una
   * carrera no escribe NADA: su metaInsert choca con la PK y responde 409 sin
   * haber mezclado su cadena con la del ganador.
   */
  insertBootstrap:
    'INSERT INTO movements (seq, hash, client_id, payload, created_at) SELECT ?, ?, NULL, ?, ? WHERE NOT EXISTS (SELECT 1 FROM meta_doc WHERE id = 1)',
  /** Documento de meta (id siempre 1). */
  meta: 'SELECT rev, payload FROM meta_doc WHERE id = 1',
  /**
   * Compare-and-swap del documento de meta: el DO UPDATE solo aplica si la rev
   * vigente sigue siendo la `baseRev` leída (último bind). Si otro dispositivo
   * escribió en medio no actualiza nada y el INSERT de meta_history choca con
   * UNIQUE(rev), que es lo que aborta el batch.
   */
  metaUpsert:
    'INSERT INTO meta_doc (id, rev, payload, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, payload = excluded.payload, updated_at = excluded.updated_at WHERE meta_doc.rev = ?',
  /** Alta de meta del bootstrap (rev 1, solo con la base sin meta_doc). */
  metaInsert: 'INSERT INTO meta_doc (id, rev, payload, updated_at) VALUES (1, 1, ?, ?)',
  /**
   * Historial de revisiones de meta (se poda a las últimas 50). Solo inserta si
   * meta_doc quedó realmente en esa rev: así un CAS perdido contra una rev muy
   * vieja (fuera de la ventana de historial, sin choque de UNIQUE) tampoco deja
   * una fila huérfana.
   */
  historyInsert:
    'INSERT INTO meta_history (rev, payload, updated_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM meta_doc WHERE id = 1 AND rev = ?)',
  historyPrune: 'DELETE FROM meta_history WHERE rev <= ?',
  /** ¿Ya hay una reversa de ese seq? Mira meta.reversalOf y meta.case.reversalOf. */
  reversal:
    "SELECT seq FROM movements WHERE json_extract(payload, '$.meta.reversalOf') = ? OR json_extract(payload, '$.meta.case.reversalOf') = ? LIMIT 1",
};

// ==================== JSON canónico + SHA-256 (idénticos al motor) ====================

/**
 * Copia literal de `canonicalJson` de webapp/assets/engine.js: claves ordenadas
 * recursivamente, `undefined` omitido en objetos, arrays en su orden. Cualquier
 * diferencia aquí invalida la cadena SHA-256 del libro; el test cruzado
 * (test/worker-tests.js) compara ambas implementaciones con ≥40 fixtures.
 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object' || (Array.isArray(value) === false && value instanceof Date)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

/**
 * SHA-256 en hex minúsculas del texto UTF-8, con `crypto.subtle` (a diferencia
 * del motor, aquí es async). Mismo resultado que `sha256Hex` del motor.
 */
async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) out += ('0' + view[i].toString(16)).slice(-2);
  return out;
}

/** Texto que entra al hash de un movimiento (sin `hash` ni `id`, con `prevHash`). */
function hashInput(m, prevHash) {
  return {
    seq: m.seq,
    date: m.date,
    type: m.type,
    in: m.in,
    out: m.out,
    note: m.note || '',
    meta: m.meta || {},
    prevHash,
  };
}

/** Hash de un movimiento: sha256(canonicalJson({seq,date,type,in,out,note,meta,prevHash})). */
async function movementHash(clean) {
  return sha256Hex(canonicalJson(clean));
}

/**
 * Verifica la cadena completa (mismo criterio que `verifyChain` del motor) y,
 * además, que los `reversalOf` guardados tengan el tipo que produce el motor
 * (null o entero >= 1): un string o un objeto no puede ser una reversa válida.
 * @returns {Promise<string|null>} motivo del fallo, o null si es válida.
 */
async function chainError(movements) {
  if (!Array.isArray(movements)) return 'La cadena debe ser un array de movimientos.';
  let prevHash = GENESIS;
  const reversasVistas = new Set();
  for (let i = 0; i < movements.length; i++) {
    const m = movements[i];
    if (!isPlainObject(m)) return 'El movimiento #' + (i + 1) + ' no es un objeto.';
    if (m.seq !== i + 1) {
      return 'Numeración inconsistente: se esperaba seq ' + (i + 1) + ' y llegó ' + JSON.stringify(m.seq) + '.';
    }
    if (m.prevHash !== prevHash) {
      return 'prevHash inválido en seq ' + m.seq + ': se esperaba ' + prevHash + '.';
    }
    const hash = await movementHash(hashInput(m, prevHash));
    if (m.hash !== hash) return 'hash inválido en seq ' + m.seq + '.';
    const revErr = reversalTypeError(m.meta);
    if (revErr) return 'reversalOf inválido en seq ' + m.seq + ': ' + revErr;
    // Reversas duplicadas: dos movimientos no pueden revertir el mismo seq. El
    // POST lo re-chequea antes de insertar, pero sin índice único sobre
    // reversalOf una carrera puede dejar un duplicado; con el libro entero a la
    // vista (bootstrap/export) se detecta y la cadena deja de ser válida.
    for (const objetivo of reversalTargets(m.meta)) {
      if (reversasVistas.has(objetivo)) {
        return 'reversa duplicada en seq ' + m.seq + ': el movimiento ' + objetivo + ' ya tiene una reversa.';
      }
      reversasVistas.add(objetivo);
    }
    prevHash = m.hash;
  }
  return null;
}

/**
 * El `reversalOf` de un movimiento ya guardado (meta.reversalOf o
 * meta.case.reversalOf), si aparece, debe ser null o un entero >= 1.
 * @returns {string|null} motivo del fallo, o null si los tipos son válidos.
 */
function reversalTypeError(meta) {
  if (!isPlainObject(meta)) return null;
  const campos = [];
  if (meta.reversalOf !== undefined) campos.push(['meta.reversalOf', meta.reversalOf]);
  if (isPlainObject(meta.case) && meta.case.reversalOf !== undefined) {
    campos.push(['meta.case.reversalOf', meta.case.reversalOf]);
  }
  for (const [nombre, valor] of campos) {
    if (valor === null) continue;
    if (!Number.isInteger(valor) || valor < 1) return nombre + ' debe ser null o un entero >= 1.';
  }
  return null;
}

/**
 * Objetivos de reversa (enteros >= 1) que declara un movimiento ya guardado,
 * sin repetir: mira `meta.reversalOf` y `meta.case.reversalOf` (si las dos
 * apuntan al mismo seq es la misma reversa, no un duplicado).
 * @returns {number[]}
 */
function reversalTargets(meta) {
  if (!isPlainObject(meta)) return [];
  const valores = [meta.reversalOf];
  if (isPlainObject(meta.case)) valores.push(meta.case.reversalOf);
  const out = [];
  for (const v of valores) {
    if (Number.isInteger(v) && v >= 1 && out.indexOf(v) < 0) out.push(v);
  }
  return out;
}

// ==================== Helpers de forma / HTTP ====================

function isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

/** Quita la barra final (salvo en la raíz) para que `/ledger/` y `/ledger` sean la misma ruta. */
function normalizePath(pathname) {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/** Origen permitido de CORS, o null si no está en la allowlist. */
function allowedOrigin(origin) {
  return typeof origin === 'string' && ALLOWED_ORIGIN_RE.test(origin) ? origin : null;
}

/** Cabeceras comunes: JSON, sin caché, Vary: Origin y CORS solo si el origen está permitido. */
function baseHeaders(origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  const allowed = allowedOrigin(origin);
  if (allowed) headers['Access-Control-Allow-Origin'] = allowed;
  return headers;
}

/**
 * Respuesta JSON (compacta: hasta 500 movimientos por página). El cuerpo nunca
 * incluye el token: los mensajes de error son textos fijos, no interpolan
 * cabeceras.
 */
function jsonResponse(body, { status = 200, origin = null } = {}) {
  return new Response(JSON.stringify(body), { status, headers: baseHeaders(origin) });
}

function respond(request, body, status = 200) {
  return jsonResponse(body, { status, origin: request.headers.get('Origin') });
}

/** Error uniforme: `{ok:false, error:<código>, message:<español>, ...extra}`. */
function fail(request, status, error, message, extra = {}) {
  return respond(request, { ok: false, error, message, ...extra }, status);
}

/** Preflight CORS: 204 sin cuerpo, con los métodos/cabeceras que usa la app. */
function preflightResponse(request) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  const allowed = allowedOrigin(request.headers.get('Origin'));
  if (allowed) headers['Access-Control-Allow-Origin'] = allowed;
  return new Response(null, { status: 204, headers });
}

/** Comparación en tiempo constante (XOR byte a byte) entre dos textos. */
function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const left = enc.encode(String(a));
  const right = enc.encode(String(b));
  let diff = left.length ^ right.length;
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) diff |= (left[i] | 0) ^ (right[i] | 0);
  return diff === 0;
}

/** Token del header `Authorization: Bearer <token>`, o null si no viene bien formado. */
function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m ? m[1] : null;
}

/**
 * Lee el cuerpo como JSON aplicando el tope de 256 KB (por Content-Length y,
 * si no lo traen, midiendo el texto en UTF-8).
 * @returns {Promise<{value?: any, error?: 'payload_too_large'|'invalid_json'}>}
 */
async function readJson(request) {
  const declared = request.headers.get('content-length');
  if (declared != null && Number(declared) > MAX_BODY_BYTES) return { error: 'payload_too_large' };
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return { error: 'payload_too_large' };
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    return { error: 'invalid_json' };
  }
}

/** Traduce el fallo de lectura del cuerpo a la respuesta HTTP que corresponde. */
function failRead(request, code) {
  if (code === 'payload_too_large') {
    return fail(request, 413, 'payload_too_large', 'El cuerpo supera el máximo de 256 KB.');
  }
  return fail(request, 400, 'invalid_json', 'El cuerpo debe ser JSON válido.');
}

/** Entero >= 0 de un query param (ausente o vacío → valor por defecto); null si es inválido. */
function parseNonNegativeInt(raw, fallback) {
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

// ==================== Validaciones de dominio ====================

/** Copia de `num` del motor: número finito o null (cualquier otra cosa se descarta). */
function num(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}

/**
 * Copia literal de `isValidDate` del motor: fecha YYYY-MM-DD con calendario real
 * (rechaza 2026-13-45 y 2026-02-31, que una regex sola dejaría pasar).
 */
function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  if (!isFinite(t)) return false;
  const d = new Date(t);
  return (
    d.getUTCFullYear() === +s.slice(0, 4) &&
    d.getUTCMonth() === +s.slice(5, 7) - 1 &&
    d.getUTCDate() === +s.slice(8, 10)
  );
}

/**
 * Normaliza una entrada/salida como `_assertEntry` del motor: `{account,
 * currency, amount, rateAt}` (descarta claves extra, `rateAt` no numérico →
 * null). Que la normalización sea idéntica es lo que hace que el hash del Worker
 * coincida con el que calcularía `appendMovement` para el mismo movimiento.
 * @returns {{entry?: object|null, error?: string}}
 */
function normalizeEntry(raw, campo) {
  if (raw === null || raw === undefined) return { entry: null };
  if (!isPlainObject(raw)) return { error: campo + ' debe ser un objeto o null.' };
  const amount = num(raw.amount);
  if (amount === null || amount <= 0) return { error: 'Monto de ' + campo + ' debe ser > 0.' };
  if (CURRENCIES.indexOf(raw.currency) < 0) {
    return { error: 'Moneda inválida en ' + campo + ': ' + raw.currency };
  }
  return { entry: { account: raw.account || null, currency: raw.currency, amount: amount, rateAt: num(raw.rateAt) } };
}

/**
 * Valida un movimiento entrante con las mismas reglas que `appendMovement`
 * (tipo, fecha de calendario real, entradas/salidas y reglas por tipo).
 * Devuelve el movimiento normalizado —solo los campos del motor; un `seq`,
 * `hash`, `prevHash` o `id` que venga en el cuerpo se descarta porque lo asigna
 * el servidor— o el motivo en español. La comprobación de que la cuenta existe
 * y opera esa moneda necesita las cuentas del meta vigente: la hace
 * `entriesAccountsError` después de leer `meta_doc`.
 * @returns {{movement?: object, error?: string}}
 */
function validateMovementInput(raw) {
  if (!isPlainObject(raw)) return { error: 'movement debe ser un objeto.' };

  const type = raw.type;
  if (MOVEMENT_TYPES.indexOf(type) < 0) {
    return { error: 'type inválido: se espera uno de ' + MOVEMENT_TYPES.join(', ') + '.' };
  }

  // date: fecha de calendario real; null solo en `legacy` (el único tipo que
  // puede venir de la app v1 sin fecha), igual que `appendMovement`.
  const date = raw.date === undefined ? null : raw.date;
  if (date === null) {
    if (type !== 'legacy') return { error: 'date es obligatoria salvo en movimientos legacy.' };
  } else if (!isValidDate(date)) {
    return { error: 'date inválida: se espera una fecha real YYYY-MM-DD o null (solo legacy).' };
  }

  const entrada = normalizeEntry(raw.in, 'in');
  if (entrada.error) return { error: entrada.error };
  const salida = normalizeEntry(raw.out, 'out');
  if (salida.error) return { error: salida.error };
  const entry = entrada.entry;
  const exit = salida.entry;

  // Reglas por tipo, calcadas de `appendMovement`.
  if (!entry && !exit) return { error: 'El movimiento no tiene ni entrada ni salida.' };
  if (type === 'withdrawal' && entry) return { error: 'Un retiro solo tiene salida.' };
  if (type === 'contribution' && exit) return { error: 'Un aporte solo tiene entrada.' };
  if (type === 'opening' && exit) return { error: 'Un asiento de apertura solo tiene entrada.' };
  if (type === 'opening' && !entry) return { error: 'Un asiento de apertura necesita una entrada (in).' };

  const note = raw.note === undefined ? '' : raw.note;
  if (typeof note !== 'string') return { error: 'note debe ser un string.' };

  const meta = raw.meta === undefined ? {} : raw.meta;
  if (!isPlainObject(meta)) return { error: 'meta debe ser un objeto.' };

  return { movement: { date, type, in: entry, out: exit, note, meta } };
}

/**
 * Parte de `_assertEntry` que necesita las cuentas del meta vigente: la cuenta
 * existe y opera la moneda de la entrada.
 * @returns {string|null} motivo del fallo, o null si las cuentas son válidas.
 */
function entriesAccountsError(mv, accounts) {
  for (const campo of ['in', 'out']) {
    const entry = mv[campo];
    if (!entry || entry.account == null) continue;
    const acc = accounts.find((a) => a && a.id === entry.account) || null;
    if (!acc) return 'Cuenta desconocida en ' + campo + ': ' + entry.account + '.';
    if (acc.currency !== entry.currency) {
      return 'La cuenta ' + entry.account + ' no opera ' + entry.currency + '.';
    }
  }
  return null;
}

/**
 * Valor de `reversalOf` declarado por el movimiento: el de `meta.reversalOf` si
 * viene (aunque sea null), si no el de `meta.case.reversalOf`.
 */
function reversalTarget(meta) {
  if (!isPlainObject(meta)) return undefined;
  if (meta.reversalOf !== undefined) return meta.reversalOf;
  if (isPlainObject(meta.case) && meta.case.reversalOf !== undefined) return meta.case.reversalOf;
  return undefined;
}

/**
 * Valida la forma de `{settings, accounts, periods}` con el mismo criterio que
 * `CTEngine.importState` (un payload que aquí pase tiene que poder importarse).
 * @returns {{error?: string}}
 */
function validateMetaPayload(p) {
  if (!isPlainObject(p)) return { error: 'payload debe ser un objeto {settings, accounts, periods}.' };
  if (!isPlainObject(p.settings)) return { error: 'settings debe ser un objeto.' };

  const accounts = p.accounts;
  if (!Array.isArray(accounts) || accounts.length === 0) {
    return { error: 'accounts debe ser un array no vacío.' };
  }
  const vistos = new Set();
  for (const a of accounts) {
    if (
      !isPlainObject(a) ||
      typeof a.id !== 'string' ||
      a.id.trim() === '' ||
      typeof a.name !== 'string' ||
      a.name.trim() === '' ||
      CURRENCIES.indexOf(a.currency) < 0
    ) {
      return {
        error: 'accounts inválidas: cada cuenta necesita id y name no vacíos y currency en ' + CURRENCIES.join('/') + '.',
      };
    }
    if (vistos.has(a.id)) return { error: 'accounts con id duplicado: ' + a.id };
    vistos.add(a.id);
  }

  if (!isPlainObject(p.periods)) return { error: 'periods debe ser un objeto.' };
  for (const k of Object.keys(p.periods)) {
    if (!PERIOD_RE.test(k) || !isPlainObject(p.periods[k])) {
      return { error: 'periods inválidos: claves YYYY-MM (mes 01-12) con valor objeto.' };
    }
  }
  return {};
}

// ==================== Endpoints ====================

/** GET /ledger?since=&metaSince= → movimientos posteriores a `since` + meta si cambió. */
async function handleGetLedger(request, env, url) {
  const since = parseNonNegativeInt(url.searchParams.get('since'), 0);
  const metaSince = parseNonNegativeInt(url.searchParams.get('metaSince'), 0);
  if (since === null || metaSince === null) {
    return fail(request, 400, 'invalid_query', 'since y metaSince deben ser enteros >= 0.');
  }

  const db = env.DB;
  const headRow = await db.prepare(SQL.head).first();
  const head = headRow ? { seq: headRow.seq, hash: headRow.hash } : { seq: 0, hash: GENESIS };
  const metaRow = await db.prepare(SQL.meta).first();
  const rev = metaRow ? metaRow.rev : 0;

  // Se pide un movimiento de más (PAGE_LIMIT+1) para saber si hay página siguiente.
  const rows = await db.prepare(SQL.since).bind(since, PAGE_LIMIT + 1).all();
  const list = (rows && rows.results) || [];
  const hasMore = list.length > PAGE_LIMIT;
  const page = hasMore ? list.slice(0, PAGE_LIMIT) : list;
  const movements = page.map((r) => JSON.parse(r.payload));
  const nextSince = movements.length ? movements[movements.length - 1].seq : since;
  const meta = metaRow && metaRow.rev > metaSince ? { rev: metaRow.rev, payload: safeParse(metaRow.payload) } : null;

  return respond(request, { ok: true, head, rev, movements, hasMore, nextSince, meta });
}

/** POST /ledger/movement → alta idempotente de un movimiento con seq/hash del servidor. */
async function handlePostMovement(request, env) {
  const body = await readJson(request);
  if (body.error) return failRead(request, body.error);
  const payload = body.value;
  if (!isPlainObject(payload)) {
    return fail(request, 400, 'invalid_movement', 'Se espera un objeto {clientId, movement}.');
  }

  const clientId = payload.clientId;
  if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
    return fail(request, 400, 'invalid_movement', 'clientId inválido: 8..80 caracteres [A-Za-z0-9_-].');
  }
  const check = validateMovementInput(payload.movement);
  if (check.error) return fail(request, 400, 'invalid_movement', check.error);
  const mv = check.movement;

  const db = env.DB;

  // Idempotencia primero: un reintento del mismo POST devuelve lo ya guardado.
  const existing = await db.prepare(SQL.byClientId).bind(clientId).first();
  if (existing) {
    return respond(request, { ok: true, duplicate: true, movement: JSON.parse(existing.payload) });
  }

  // Sin meta no se puede validar periodo cerrado, cuentas ni mantener el libro coherente.
  const metaRow = await db.prepare(SQL.meta).first();
  if (!metaRow) {
    return fail(request, 409, 'meta_required', 'La nube no tiene meta todavía: subí primero PUT /ledger/meta o POST /ledger/bootstrap.');
  }
  const metaPayload = safeParse(metaRow.payload) || {};
  const periods = isPlainObject(metaPayload.periods) ? metaPayload.periods : {};

  const periodId = mv.date ? mv.date.slice(0, 7) : null;
  if (periodId && periods[periodId] && periods[periodId].closedAt) {
    return fail(request, 409, 'period_closed', 'El periodo ' + periodId + ' está cerrado; no se aceptan movimientos de ' + mv.date + '.', {
      period: periodId,
    });
  }

  // Cuentas: la parte de `_assertEntry` que necesita el meta vigente.
  const accounts = Array.isArray(metaPayload.accounts) ? metaPayload.accounts : [];
  const accountsErr = entriesAccountsError(mv, accounts);
  if (accountsErr) return fail(request, 400, 'invalid_movement', accountsErr);

  // Reversas: el destino debe existir y solo puede haber una reversa por movimiento.
  // `reversalOf: null` es el caso legacy (el movimiento se marcó como reversa sin
  // identificar el original) y se permite tal cual.
  const reversalOf = reversalTarget(mv.meta);
  if (reversalOf !== undefined && reversalOf !== null) {
    if (!Number.isInteger(reversalOf) || reversalOf < 1) {
      return fail(request, 400, 'invalid_reversal', 'reversalOf debe ser null o un entero >= 1.');
    }
    const target = await db.prepare(SQL.bySeq).bind(reversalOf).first();
    if (!target) {
      return fail(request, 400, 'invalid_reversal', 'El movimiento ' + reversalOf + ' no existe en el libro.');
    }
    const repeated = await db.prepare(SQL.reversal).bind(reversalOf, reversalOf).first();
    if (repeated) return reversalExistsResponse(request, reversalOf, repeated.seq);
  }

  // Asignación atómica de seq: se lee el head, se calcula el hash y se inserta
  // con ON CONFLICT(seq) DO NOTHING. Si otro dispositivo ganó ese seq, se relee
  // el head y se reintenta con el hash correcto (nunca se reutiliza el hash).
  const now = new Date().toISOString();
  for (let attempt = 0; attempt < SEQ_RETRIES; attempt++) {
    // Re-chequeo de reversa justo antes de insertar: entre el pre-chequeo y este
    // INSERT otro dispositivo pudo crear la misma reversa (no hay índice único
    // sobre reversalOf). Queda una ventana residual entre este SELECT y el
    // INSERT (ver README): el bootstrap/export la detecta como libro inválido.
    if (reversalOf !== undefined && reversalOf !== null) {
      const repeated = await db.prepare(SQL.reversal).bind(reversalOf, reversalOf).first();
      if (repeated) return reversalExistsResponse(request, reversalOf, repeated.seq);
    }
    const headRow = await db.prepare(SQL.head).first();
    const seq = headRow ? headRow.seq + 1 : 1;
    const prevHash = headRow ? headRow.hash : GENESIS;
    // Mismo `hashInput` que usa la verificación de cadena (bootstrap/export).
    const clean = hashInput({ seq, ...mv }, prevHash);
    const hash = await movementHash(clean);
    const record = { ...clean, hash, id: 'mv-' + seq };

    let result = null;
    try {
      result = await db.prepare(SQL.insert).bind(seq, hash, clientId, JSON.stringify(record), now).run();
    } catch (err) {
      // El índice único de client_id solo salta si otra petición con el mismo
      // clientId ganó la carrera: se responde como duplicado, no como error.
      const raced = await db.prepare(SQL.byClientId).bind(clientId).first();
      if (raced) return respond(request, { ok: true, duplicate: true, movement: JSON.parse(raced.payload) });
      continue;
    }
    if (result && result.meta && result.meta.changes === 1) {
      return respond(request, { ok: true, duplicate: false, movement: record });
    }
  }
  return fail(request, 409, 'busy', 'No se pudo reservar un seq tras ' + SEQ_RETRIES + ' intentos; reintentá.');
}

/** 409 `reversal_exists`: el movimiento objetivo ya tiene una reversa. */
function reversalExistsResponse(request, reversalOf, existingSeq) {
  return fail(request, 409, 'reversal_exists', 'El movimiento ' + reversalOf + ' ya tiene una reversa (seq ' + existingSeq + ').', {
    reversalOf,
    seq: existingSeq,
  });
}

/** 409 `rev_conflict` con el estado vigente (lo que el cliente necesita para fusionar). */
function metaRevConflict(request, row, baseRev) {
  const currentRev = row ? row.rev : 0;
  return respond(
    request,
    {
      ok: false,
      error: 'rev_conflict',
      message: 'La meta cambió: rev actual ' + currentRev + ', baseRev ' + baseRev + '.',
      current: { rev: currentRev, payload: row ? safeParse(row.payload) : null },
    },
    409
  );
}

/** PUT /ledger/meta → compare-and-swap de settings/cuentas/periodos sobre `baseRev`. */
async function handlePutMeta(request, env) {
  const body = await readJson(request);
  if (body.error) return failRead(request, body.error);
  const payload = body.value;
  if (!isPlainObject(payload)) {
    return fail(request, 400, 'invalid_meta', 'Se espera un objeto {baseRev, payload}.');
  }
  const baseRev = payload.baseRev;
  if (!Number.isInteger(baseRev) || baseRev < 0) {
    return fail(request, 400, 'invalid_meta', 'baseRev debe ser un entero >= 0.');
  }
  const check = validateMetaPayload(payload.payload);
  if (check.error) return fail(request, 400, 'invalid_meta', check.error);

  const db = env.DB;
  const row = await db.prepare(SQL.meta).first();
  const currentRev = row ? row.rev : 0;
  if (baseRev !== currentRev) return metaRevConflict(request, row, baseRev);

  const rev = baseRev + 1;
  const updatedAt = new Date().toISOString();
  const stored = JSON.stringify(payload.payload);
  // Un solo batch: meta vigente (con la guarda del CAS) + historial + poda a las
  // últimas 50 revisiones. El `WHERE meta_doc.rev = baseRev` del upsert impide
  // pisar una rev que otro dispositivo escribió después de nuestro SELECT; en ese
  // caso el INSERT del historial choca con UNIQUE(rev) y el batch entero se
  // revierte, así que el desempate se decide releyendo meta_doc.
  try {
    const results = await db.batch([
      db.prepare(SQL.metaUpsert).bind(rev, stored, updatedAt, baseRev),
      db.prepare(SQL.historyInsert).bind(rev, stored, updatedAt, rev),
      db.prepare(SQL.historyPrune).bind(rev - META_HISTORY_KEEP),
    ]);
    const aplicado =
      !!results &&
      results[0] && results[0].meta && results[0].meta.changes === 1 &&
      results[1] && results[1].meta && results[1].meta.changes === 1;
    if (!aplicado) {
      // El CAS no aplicó (baseRev obsoleta más allá de la ventana del historial):
      // se decide releyendo, igual que cuando el batch revienta.
      const after = await db.prepare(SQL.meta).first();
      if ((after ? after.rev : 0) !== baseRev) return metaRevConflict(request, after, baseRev);
      throw new Error('CAS de meta sin efecto con la rev vigente');
    }
    return respond(request, { ok: true, rev, updatedAt });
  } catch (err) {
    const after = await db.prepare(SQL.meta).first();
    if ((after ? after.rev : 0) !== baseRev) return metaRevConflict(request, after, baseRev);
    throw err; // la rev no cambió: es un fallo real de D1 → 500 internal_error
  }
}

/**
 * POST /ledger/bootstrap → carga inicial: meta + cadena verificada, solo
 * mientras no exista `meta_doc`. La cadena se valida con el mismo criterio que
 * `importState` antes de escribir nada; los movimientos se escriben en tandas y
 * `meta_doc`/`meta_history` al final, así que un fallo a mitad es recuperable
 * (el reintento limpia los restos y reescribe).
 */
async function handleBootstrap(request, env) {
  const body = await readJson(request);
  if (body.error) return failRead(request, body.error);
  const payload = body.value;
  if (!isPlainObject(payload)) {
    return fail(request, 400, 'invalid_meta', 'Se espera un objeto {payload, movements}.');
  }

  const db = env.DB;
  // La única marca fiable de "libro inicializado" es meta_doc: POST /movement y
  // PUT /meta lo exigen, así que una base con movimientos y SIN meta_doc solo
  // puede ser un bootstrap que falló a medias → se puede reintentar (abajo se
  // limpian los restos antes de reinsertar).
  const metaRow = await db.prepare(SQL.meta).first();
  if (metaRow) {
    return fail(request, 409, 'already_initialized', 'La nube ya tiene libro: el bootstrap solo se permite con la base vacía.');
  }

  const check = validateMetaPayload(payload.payload);
  if (check.error) return fail(request, 400, 'invalid_meta', check.error);

  const movements = payload.movements;
  if (!Array.isArray(movements)) {
    return fail(request, 400, 'invalid_chain', 'movements debe ser un array.');
  }
  const err = await chainError(movements);
  if (err) return fail(request, 400, 'invalid_chain', err);

  const now = new Date().toISOString();
  const stored = JSON.stringify(payload.payload);
  // Los movimientos van primero (en tandas de 50) y meta_doc al final: mientras
  // meta_doc no exista la base sigue siendo "no inicializada", así que si un
  // batch falla a mitad el reintento borra el prefijo y reescribe todo. La
  // validación de la cadena ya ocurrió arriba: aquí solo se escriben datos que
  // ya pasaron el hash.
  //
  // El DELETE y cada INSERT van condicionados a `NOT EXISTS (meta_doc)`: si otro
  // dispositivo completó su bootstrap en medio, este intento no borra ni mezcla
  // nada (el desempate lo decide metaInsert con su PK).
  const statements = [db.prepare(SQL.deleteMovements)];
  movements.forEach((m) => {
    // El payload se guarda tal cual vino; si el respaldo no traía `id`, se agrega.
    const record = m.id !== undefined ? m : { ...m, id: 'mv-' + m.seq };
    statements.push(db.prepare(SQL.insertBootstrap).bind(m.seq, m.hash, JSON.stringify(record), now));
  });
  for (let i = 0; i < statements.length; i += BOOTSTRAP_CHUNK) {
    const results = await db.batch(statements.slice(i, i + BOOTSTRAP_CHUNK));
    // El primer statement es el DELETE condicionado (puede afectar 0 filas con el
    // libro vacío); los demás son INSERT condicionados: si alguno insertó 0 filas
    // es que apareció un meta_doc (otro bootstrap ganó la carrera).
    const desde = i === 0 ? 1 : 0;
    const aplicado = results.slice(desde).every((r) => r && r.meta && r.meta.changes === 1);
    if (!aplicado) return await bootstrapLostRace(request, db);
  }
  // Re-chequeo final antes de escribir meta_doc: la cadena tal como quedó en la
  // base tiene que ser exactamente la validada (mismo largo y mismos hashes). Si
  // otro bootstrap intercaló una tanda suya entre dos de las nuestras, la cadena
  // no verifica y NO se escribe meta_doc: la base sigue siendo "no inicializada",
  // así que el reintento la limpia y la reescribe en vez de quedar mixta.
  const guardados = await leerMovimientos(db);
  const problema =
    guardados.length !== movements.length
      ? 'la base tiene ' + guardados.length + ' movimientos y el bootstrap trae ' + movements.length
      : await chainError(guardados);
  if (problema) {
    if (await db.prepare(SQL.meta).first()) return await bootstrapLostRace(request, db);
    throw new Error('Cadena inconsistente antes de escribir meta_doc: ' + problema);
  }
  try {
    await db.batch([
      db.prepare(SQL.metaInsert).bind(stored, now),
      db.prepare(SQL.historyInsert).bind(1, stored, now, 1),
    ]);
  } catch (err) {
    // Otro dispositivo completó un bootstrap entre medio: metaInsert choca con la
    // PK. Si meta_doc ya existe es un 409; si no, el fallo es de D1 → 500.
    if (await db.prepare(SQL.meta).first()) return await bootstrapLostRace(request, db);
    throw err;
  }
  return respond(request, { ok: true, seq: movements.length, rev: 1 });
}

/**
 * Desempate de un bootstrap que perdió la carrera: si `meta_doc` ya existe es un
 * `409 already_initialized` (el libro del ganador queda intacto); si no existe,
 * los INSERT condicionados no aplicaron por otra causa y es un 500.
 */
async function bootstrapLostRace(request, db) {
  if (await db.prepare(SQL.meta).first()) {
    return fail(request, 409, 'already_initialized', 'Otro bootstrap completó el libro mientras se escribía este.');
  }
  throw new Error('Los INSERT del bootstrap no aplicaron y meta_doc sigue vacío');
}

/** Lee todos los movimientos guardados (payload parseado), en orden de seq. */
async function leerMovimientos(db) {
  const rows = await db.prepare(SQL.all).all();
  return ((rows && rows.results) || []).map((r) => JSON.parse(r.payload));
}

/**
 * GET /ledger/export → respaldo con la forma de `CTEngine.exportState`
 * (`consutasas/v2` + `integrity` + `manifest`) que `CTEngine.importState`
 * acepta sin cambios.
 */
async function handleExport(request, env) {
  const db = env.DB;
  const metaRow = await db.prepare(SQL.meta).first();
  if (!metaRow) {
    return fail(request, 409, 'meta_required', 'La nube no tiene meta todavía: no hay nada que exportar.');
  }
  const metaPayload = safeParse(metaRow.payload) || {};
  const settings = isPlainObject(metaPayload.settings) ? metaPayload.settings : {};
  const accounts = Array.isArray(metaPayload.accounts) ? metaPayload.accounts : [];
  const periods = isPlainObject(metaPayload.periods) ? metaPayload.periods : {};

  const movements = await leerMovimientos(db);

  // El motor estampa siempre su constante (`exportState` → VERSION), no la
  // versión que traiga settings: el export tiene que ser idéntico al suyo.
  const version = ENGINE_VERSION;
  const exportedAt = new Date().toISOString();
  const integrity = await sha256Hex(canonicalJson({ settings, accounts, movements, periods }));
  const closed = Object.keys(periods).filter((k) => periods[k] && periods[k].closedAt);
  const err = await chainError(movements);

  // Pasivos acumulados con el mismo cálculo que `manifest()` del motor: solo
  // operaciones con `meta.case`, usando `raw` (la reversa trae el raw negativo,
  // así que se suma sin guards > 0).
  const liabilities = { diezmo: 0, tercero: 0 };
  for (const m of movements) {
    if (m && m.type === 'operation' && m.meta && m.meta.case) {
      const c = m.meta.case;
      const raw = c.raw || { diezmo: c.diezmo, tercero: c.tercero };
      liabilities.diezmo += raw.diezmo || 0;
      liabilities.tercero += raw.tercero || 0;
    }
  }

  return respond(request, {
    format: 'consutasas/v2',
    version,
    exportedAt,
    settings,
    accounts,
    movements,
    periods,
    integrity: { algo: 'sha256', value: integrity },
    // Misma forma y mismos valores que `CTEngine.manifest()` (periodsClosed como
    // array de claves, chainHead null con libro vacío, pasivos acumulados);
    // `chainOk` se re-verifica aquí sobre la cadena tal como está en D1.
    manifest: {
      engine: 'consutasas/engine',
      version,
      generatedAt: exportedAt,
      counts: { accounts: accounts.length, movements: movements.length, periods: closed.length },
      chainOk: err === null,
      chainHead: movements.length ? movements[movements.length - 1].hash : null,
      periodsClosed: closed,
      liabilitiesAccrued: liabilities,
    },
  });
}

// ==================== Dispatch ====================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = normalizePath(url.pathname);

    // Preflight CORS: sin auth (el navegador no manda Authorization en el preflight).
    if (request.method === 'OPTIONS') return preflightResponse(request);

    // Health: sin auth y sin datos del libro.
    if (request.method === 'GET' && pathname === '/health') {
      return respond(request, { ok: true, service: SERVICE, version: VERSION, now: new Date().toISOString() });
    }

    // Auth obligatoria para todo lo demás.
    const secret = env && env.SYNC_TOKEN;
    if (!secret) {
      return fail(request, 500, 'missing_secret', 'Falta el secret SYNC_TOKEN en el Worker.');
    }
    const token = bearerToken(request);
    if (!token || !constantTimeEqual(token, secret)) {
      return fail(request, 401, 'unauthorized', 'Token ausente o inválido.');
    }

    try {
      if (request.method === 'GET' && pathname === '/ledger') return await handleGetLedger(request, env, url);
      if (request.method === 'POST' && pathname === '/ledger/movement') return await handlePostMovement(request, env);
      if (request.method === 'PUT' && pathname === '/ledger/meta') return await handlePutMeta(request, env);
      if (request.method === 'POST' && pathname === '/ledger/bootstrap') return await handleBootstrap(request, env);
      if (request.method === 'GET' && pathname === '/ledger/export') return await handleExport(request, env);
    } catch (err) {
      return fail(request, 500, 'internal_error', 'Error interno del Worker: ' + shortError(err));
    }

    return fail(request, 404, 'not_found', 'Ruta desconocida: ' + request.method + ' ' + pathname);
  },
};

/** Mensaje corto de un error desconocido, sin datos sensibles (SQL/stack). */
function shortError(err) {
  const base = (err && err.message) || String(err);
  return base.length > 160 ? base.slice(0, 160) + '…' : base;
}

// Superficie para el test cruzado con webapp/assets/engine.js.
export { canonicalJson, sha256Hex, movementHash, GENESIS };
