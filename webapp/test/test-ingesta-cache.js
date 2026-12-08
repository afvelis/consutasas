/**
 * Test de regresión de la ingesta del snapshot: getRates() + persistRates().
 *
 * Ejecutar: node webapp/test/test-ingesta-cache.js
 *
 * Cubre los dos hallazgos P2 del review de assets/app.js:
 *  - P2-1: el caché `ct_rates` no debe congelarse cuando el `generatedAt` guardado
 *    (o el que está en memoria) es inválido o está en el futuro (reloj adelantado).
 *  - P2-3: dejar la regresión cubierta con casos sobre el flujo real `getRates`,
 *    con `fetch` simulado y `localStorage` simulado.
 * Y el hallazgo P1: un 200 sin `generatedAt` (stub del Worker) no es un snapshot
 * válido — no se adopta, no se persiste y solo sirve para reintentar raw (casos 13
 * y 14).
 *
 * Los casos reproducen lo que vive el usuario: `init()` pre-aplica el caché a
 * `S.rates` y luego llama `refreshRates(false)`, así que el snapshot en memoria
 * también participa. Los casos 11 y 12 hacen una recarga completa (sandbox nuevo).
 *
 * Casos que NO deben cambiar de comportamiento (cortocircuito y anti-CDN):
 *  - el caché nunca se sobrescribe con un `generatedAt` más viejo;
 *  - no se re-sella `fetchedAt` cuando el `generatedAt` es el mismo;
 *  - el cortocircuito de 5 min solo aplica si el dato tiene menos de 15 min.
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const engine = require(path.join(__dirname, '../assets/engine.js'));

// ==================== CONSTANTES ====================
// GENERATED_AT fijos: OLD es un instante pasado y estable; NEW es dinámico con
// 1 min de antigüedad para que el snapshot pase la cota de 15 min (`datoOk`).
const GEN_OLD = '2026-12-07T04:08:14Z';
const GEN_NEW = new Date(Date.now() - 60 * 1000).toISOString();
const GEN_CORRUPTO = 'no-es-fecha';
// Cuerpo del scaffold del Worker sin publicar: un 200 con `generatedAt: null`
// (el mismo stub que vigila build.sh con process.exit(3)).
const STUB = { generatedAt: null, meta: { source: 'worker-scaffold' } };
const LS_RATES = 'ct_rates';
const LS_RATES_PREV = 'ct_rates_prev';
const MIN = 60 * 1000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

var passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + e.message); failed++; }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ==================== FIXTURE DE RATES ====================
// Mismos pares que webapp/test/test-casos-calculos.js: VES(300/280), PEN(4/3.5),
// USD(1/1), COP(4200/4000), EUR(1.08/1.05).
function ratesData(generatedAt) {
  return {
    fixture: true,
    schema: 'consutasas/rates.v1',
    generatedAt: generatedAt,
    pairs: {
      VES: { code: 'VES', status: 'ok', compra: 300, venta: 280 },
      PEN: { code: 'PEN', status: 'ok', compra: 4, venta: 3.5 },
      USD: { code: 'USD', status: 'ok', compra: 1, venta: 1 },
      COP: { code: 'COP', status: 'ok', compra: 4200, venta: 4000 },
      EUR: { code: 'EUR', status: 'ok', compra: 1.08, venta: 1.05 }
    },
    eurRef: { usd: 1, ves: 300, fixture: true, source: 'fixture', date: '2026-01-01' }
  };
}

function ratesJson(generatedAt) { return JSON.stringify(ratesData(generatedAt)); }

// ==================== DOM simulado para app.js ====================
function makeEl(id) {
  var el = {
    id: id, value: '', hidden: false, dataset: {}, textContent: '', className: '',
    _html: '', handlers: {}, selectedIndex: 0, options: [], files: []
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function () { return this._html; },
    set: function (v) { this._html = String(v); }
  });
  el.addEventListener = function (t, f) { (el.handlers[t] = el.handlers[t] || []).push(f); };
  el.classList = { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } };
  el.style = {};
  el.setAttribute = el.getAttribute = el.click = el.focus = el.remove = el.reset = function () {};
  el.scrollIntoView = el.appendChild = el.querySelectorAll = function () { return []; };
  return el;
}

var docStub = {
  readyState: 'complete',
  getElementById: function (id) { return makeEl(id); },
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; },
  createElement: function (t) { return makeEl('dyn-' + t); },
  addEventListener: function () {},
  body: makeEl('body'),
  visibilityState: 'visible'
};

// localStorage simulado; `__failSet` reproduce una escritura que lanza
// (cuota llena / modo privado estricto) sin romper las lecturas.
function storageStub() {
  var m = new Map();
  var st = {
    __failSet: false,
    getItem: function (k) { return m.has(k) ? m.get(k) : null; },
    setItem: function (k, v) {
      if (st.__failSet) throw new Error('QuotaExceededError (stub)');
      m.set(k, String(v));
    },
    removeItem: function (k) { m.delete(k); },
    clear: function () { m.clear(); },
    __m: m
  };
  return st;
}

// ==================== Sandbox con fetch simulado ====================
// `fetchState.body` es lo que devuelve la próxima petición de rates.json al
// Worker (la fuente primaria); `fetchState.rawBody` lo que devuelve el respaldo
// raw, que solo se pide si la lectura del Worker falla (null = también falla).
// Las peticiones al estado del bot (api.github.com) se contestan 403 para no
// depender de red ni ensuciar el contador de rates.
var appSource = fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8');

function mockFetch(fetchState, url) {
  var u = String(url);
  if (u.indexOf('api.github.com') >= 0) {
    fetchState.botCalls++;
    return Promise.resolve({
      ok: false, status: 403,
      json: function () { return Promise.resolve({}); },
      text: function () { return Promise.resolve(''); }
    });
  }
  var esRaw = u.indexOf('raw.githubusercontent.com') >= 0;
  fetchState.ratesCalls++;
  if (esRaw) fetchState.rawCalls++;
  var body = esRaw ? fetchState.rawBody : fetchState.body;
  if (body == null) {
    return Promise.resolve({ ok: false, status: 500, text: function () { return Promise.resolve(''); } });
  }
  return Promise.resolve({
    ok: true, status: 200,
    text: function () { return Promise.resolve(body); },
    json: function () { return Promise.resolve(JSON.parse(body)); }
  });
}

/**
 * Crea un contexto vm nuevo con app.js cargado (equivale a abrir la webapp).
 * @param {{cacheRaw?: string, body?: string, rawBody?: string}} opts `cacheRaw` =
 *   contenido previo de `ct_rates` (recarga de página); `body` = respuesta del
 *   Worker a rates.json; `rawBody` = respuesta del respaldo raw.
 */
function crearSandbox(opts) {
  opts = opts || {};
  var storage = storageStub();
  if (opts.cacheRaw != null) storage.setItem(LS_RATES, opts.cacheRaw);
  var fetchState = {
    body: opts.body != null ? opts.body : null,
    rawBody: opts.rawBody != null ? opts.rawBody : null,
    ratesCalls: 0,
    rawCalls: 0,
    botCalls: 0
  };

  var sandbox = {
    console: console,
    document: docStub,
    window: { confirm: function () { return true; }, scrollTo: function () {}, addEventListener: function () {}, removeEventListener: function () {} },
    globalThis: {},
    URL: { createObjectURL: function () { return 'b'; } },
    URLSearchParams: URLSearchParams,
    Blob: class {},
    FileReader: class { readAsText() { if (this.onload) this.onload(); } },
    sessionStorage: storageStub(),
    localStorage: storage,
    TextEncoder: TextEncoder,
    crypto: crypto,
    Intl: Intl,
    Date: Date,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: function () { return 0; },
    JSON: JSON,
    Math: Math,
    CTEngine: engine,
    fetch: function (url) { return mockFetch(fetchState, url); }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  var ctx = vm.createContext(sandbox);
  vm.runInContext(appSource, ctx, { filename: 'app.js' });
  return { sandbox: sandbox, storage: storage, fetchState: fetchState, ctx: ctx };
}

function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// Espera acotada a que se cumpla una condición (los flujos de init() no devuelven
// promesa). Devuelve false al agotar el plazo: el caso lo reporta como ✗ en vez de
// abortar el archivo entero.
async function esperarHasta(cond, ms) {
  var t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) return false;
    await esperar(20);
  }
  return true;
}

// Espera a que init() complete su descarga inicial (S.fx armado) y a que la
// petición de estado del bot ya haya salido.
async function esperarInit(env) {
  var CT = env.sandbox.CT;
  var t0 = Date.now();
  while (!(CT && CT.S && CT.S.fx && env.fetchState.botCalls > 0)) {
    if (Date.now() - t0 > 5000) throw new Error('timeout esperando init()');
    await esperar(20);
  }
  await esperar(30); // deja asentar los .then() de init (bot status, ledger)
}

function sembrarCache(env, generatedAt, fetchedAt) {
  env.storage.setItem(LS_RATES, JSON.stringify({ data: ratesData(generatedAt), fetchedAt: fetchedAt }));
}

function sembrarCacheCrudo(env, raw) { env.storage.setItem(LS_RATES, raw); }

function leerCache(env) { return env.sandbox.CT.readCachedRates(); }

// Lo que hace init() al arrancar: el caché pasa a S.rates antes de pedir red.
function preAplicarCache(env) {
  var cached = leerCache(env);
  env.sandbox.CT.S.rates = cached ? cached.data : null;
  env.sandbox.CT.S.fetchedAt = cached ? cached.fetchedAt : null;
}

// Estado limpio por caso: sin caché, sin snapshot en memoria y contador a cero.
function limpiarEstado(env) {
  env.storage.removeItem(LS_RATES);
  env.storage.removeItem(LS_RATES_PREV);
  env.storage.__failSet = false;
  env.fetchState.body = null;
  env.fetchState.rawBody = null;
  env.fetchState.ratesCalls = 0;
  env.fetchState.rawCalls = 0;
  env.sandbox.CT.S.rates = null;
  env.sandbox.CT.S.fx = null;
  env.sandbox.CT.S.fetchedAt = null;
}

console.log('');
console.log('='.repeat(70));
console.log('  TEST: ingesta y caché del snapshot (getRates / persistRates)');
console.log('='.repeat(70));
console.log('');
console.log('[GEN_OLD] ' + GEN_OLD);
console.log('[GEN_NEW] ' + GEN_NEW);
console.log('');

// Salvaguarda: nunca colgar el CI.
setTimeout(function () {
  console.log('');
  console.log('✗ TIMEOUT global: el test no terminó en 20 s');
  console.log('===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK =====');
  process.exit(1);
}, 20000).unref();

async function main() {
  // Sesión principal: init() descarga GEN_OLD para que S.fx quede armado.
  var env = crearSandbox({ body: ratesJson(GEN_OLD) });
  await esperarInit(env);
  console.log('  ✓ app.js loaded (sesión principal)');
  var CT = env.sandbox.CT;

  // ============================================================
  // 1) No pisa el caché con un snapshot más viejo (CDN atrasado)
  // ============================================================
  console.log('[Caso 1] caché GEN_NEW · fetch GEN_OLD → no debe escribir');
  await (async function () {
    limpiarEstado(env);
    var fetchedAtPrevio = new Date(Date.now() - MIN).toISOString();
    sembrarCache(env, GEN_NEW, fetchedAtPrevio);
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_OLD); // CDN sirviendo bytes atrasados
    await CT.getRates({ force: true });
    var cache = leerCache(env);
    test('caché conserva su generatedAt (no lo pisa uno más viejo)', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
    test('caché conserva su fetchedAt (no re-sella con dato viejo)', function () {
      assert(cache && cache.fetchedAt === fetchedAtPrevio, 'fetchedAt=' + (cache && cache.fetchedAt));
    });
    // Defensa en capas: sin snapshot en memoria (llamada directa a la capa de
    // persistencia) `persistRates` también rechaza el snapshot atrasado.
    CT.S.rates = null;
    env.fetchState.ratesCalls = 0;
    await CT.getRates({ force: true });
    var cache2 = leerCache(env);
    test('persistRates rechaza el snapshot viejo aunque no haya guard en memoria', function () {
      assert(cache2 && cache2.data.generatedAt === GEN_NEW && cache2.fetchedAt === fetchedAtPrevio,
        'generatedAt=' + (cache2 && cache2.data.generatedAt) + ' fetchedAt=' + (cache2 && cache2.fetchedAt));
    });
  })();

  // ============================================================
  // 2) Sí escribe cuando el snapshot es más nuevo
  // ============================================================
  console.log('[Caso 2] caché GEN_OLD · fetch GEN_NEW → debe escribir');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_OLD, new Date(Date.now() - 10 * MIN).toISOString());
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: true });
    var cache = leerCache(env);
    test('caché adopta el generatedAt nuevo', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
  })();

  // ============================================================
  // 3) No re-sella fetchedAt si el generatedAt es el mismo
  // ============================================================
  console.log('[Caso 3] caché GEN_NEW · fetch GEN_NEW → fetchedAt intacto');
  await (async function () {
    limpiarEstado(env);
    var fetchedAtPrevio = new Date(Date.now() - 2 * MIN).toISOString();
    sembrarCache(env, GEN_NEW, fetchedAtPrevio);
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: true });
    var cache = leerCache(env);
    test('no re-sella fetchedAt cuando el generatedAt es igual', function () {
      assert(cache && cache.fetchedAt === fetchedAtPrevio, 'fetchedAt=' + (cache && cache.fetchedAt));
    });
  })();

  // ============================================================
  // 4) Un fetchedAt en el futuro (reloj adelantado) no bloquea el refetch
  // ============================================================
  console.log('[Caso 4] caché GEN_OLD con fetchedAt = ahora + 1 h → debe refetchear');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_OLD, new Date(Date.now() + HORA).toISOString());
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: false });
    var cache = leerCache(env);
    test('fetchedAt futuro no bloquea: se adopta GEN_NEW', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
  })();

  // ============================================================
  // 5) P2-1: generatedAt corrupto en caché no congela la escritura
  // ============================================================
  console.log('[Caso 5] caché con generatedAt corrupto → debe escribir GEN_NEW');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_CORRUPTO, new Date(Date.now() - 10 * MIN).toISOString());
    preAplicarCache(env); // S.rates.generatedAt = 'no-es-fecha', como tras una recarga
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: false });
    var cache = leerCache(env);
    test('generatedAt corrupto no congela el caché (se escribe GEN_NEW)', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
    test('generatedAt corrupto en memoria no impide adoptar el snapshot', function () {
      assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NEW, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 6) P2-1: generatedAt futuro en caché no congela la escritura
  // ============================================================
  console.log('[Caso 6] caché con generatedAt = ahora + 1 día → debe escribir GEN_NEW');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, new Date(Date.now() + DIA).toISOString(), new Date(Date.now() - 30 * 1000).toISOString());
    preAplicarCache(env); // reloj adelantado: S.rates.generatedAt en el futuro
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: false });
    var cache = leerCache(env);
    test('generatedAt futuro no congela el caché (se escribe GEN_NEW)', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
    test('generatedAt futuro en memoria no impide adoptar el snapshot', function () {
      assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NEW, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 7) Dato de >15 min fuerza refetch aunque el caché local sea reciente
  // ============================================================
  console.log('[Caso 7] caché GEN_OLD con fetchedAt = ahora − 1 min → debe refetchear');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_OLD, new Date(Date.now() - MIN).toISOString());
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_NEW);
    await CT.getRates({ force: false });
    var cache = leerCache(env);
    test('dato de >15 min fuerza fetch aunque el caché local sea reciente', function () {
      assert(env.fetchState.ratesCalls === 1, 'fetch llamado ' + env.fetchState.ratesCalls + ' vez/veces');
    });
    test('tras el refetch se adopta GEN_NEW', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
  })();

  // ============================================================
  // 8) Dato de <15 min y caché de <5 min: cortocircuito, sin fetch
  // ============================================================
  console.log('[Caso 8] caché GEN_NEW reciente → no debe llamar a fetch');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_NEW, new Date(Date.now() - 10 * 1000).toISOString());
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_OLD); // si se llamara, el cambio sería observable
    await CT.getRates({ force: false });
    test('dato <15 min y caché <5 min: no llama a fetch', function () {
      assert(env.fetchState.ratesCalls === 0, 'fetch llamado ' + env.fetchState.ratesCalls + ' vez/veces');
    });
  })();

  // ============================================================
  // 9) localStorage que lanza al escribir no rompe el flujo
  // ============================================================
  console.log('[Caso 9] localStorage.setItem lanza → no debe lanzar y aplica en memoria');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_OLD, new Date(Date.now() - 10 * MIN).toISOString());
    preAplicarCache(env);
    env.fetchState.body = ratesJson(GEN_NEW);
    var lanzo = null;
    env.storage.__failSet = true;
    try {
      await CT.getRates({ force: true });
    } catch (e) {
      lanzo = e;
    } finally {
      env.storage.__failSet = false;
    }
    test('persistRates no lanza si localStorage.setItem falla', function () {
      assert(!lanzo, 'lanzó: ' + (lanzo && lanzo.message));
    });
    test('con localStorage roto el snapshot se aplica igual en memoria', function () {
      assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NEW, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 10) JSON corrupto en ct_rates: no lanza y se recupera con el fetch
  // ============================================================
  console.log('[Caso 10] JSON corrupto en ct_rates → no debe lanzar');
  await (async function () {
    limpiarEstado(env);
    sembrarCacheCrudo(env, '{"data": {"generatedAt": "2026-12'); // JSON truncado
    env.fetchState.body = ratesJson(GEN_NEW);
    var lanzo = null;
    try {
      await CT.getRates({ force: false });
    } catch (e) {
      lanzo = e;
    }
    test('JSON corrupto en ct_rates no lanza', function () {
      assert(!lanzo, 'lanzó: ' + (lanzo && lanzo.message));
    });
    test('JSON corrupto en ct_rates se recupera con el fetch', function () {
      var cache = leerCache(env);
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
  })();

  // ============================================================
  // 11) Recarga completa con ct_rates corrupto: el caché queda curado
  // ============================================================
  console.log('[Caso 11] recarga con ct_rates corrupto · fetch GEN_NEW → caché curado');
  await (async function () {
    var env11 = crearSandbox({
      cacheRaw: JSON.stringify({ data: ratesData(GEN_CORRUPTO), fetchedAt: new Date(Date.now() - 10 * MIN).toISOString() }),
      body: ratesJson(GEN_NEW)
    });
    await esperarInit(env11);
    var cache = leerCache(env11);
    test('recarga con ct_rates corrupto: el caché se cura con GEN_NEW', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
    test('recarga con ct_rates corrupto: el snapshot en memoria es GEN_NEW', function () {
      assert(env11.sandbox.CT.S.rates && env11.sandbox.CT.S.rates.generatedAt === GEN_NEW,
        'S.rates=' + (env11.sandbox.CT.S.rates && env11.sandbox.CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 12) Recarga completa con ct_rates en el futuro: el caché queda curado
  // ============================================================
  console.log('[Caso 12] recarga con ct_rates +1 día · fetch GEN_NEW → caché curado');
  await (async function () {
    var env12 = crearSandbox({
      cacheRaw: JSON.stringify({ data: ratesData(new Date(Date.now() + DIA).toISOString()), fetchedAt: new Date(Date.now() - 30 * 1000).toISOString() }),
      body: ratesJson(GEN_NEW)
    });
    await esperarInit(env12);
    var cache = leerCache(env12);
    test('recarga con ct_rates futuro: el caché se cura con GEN_NEW', function () {
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
    });
    test('recarga con ct_rates futuro: el snapshot en memoria es GEN_NEW', function () {
      assert(env12.sandbox.CT.S.rates && env12.sandbox.CT.S.rates.generatedAt === GEN_NEW,
        'S.rates=' + (env12.sandbox.CT.S.rates && env12.sandbox.CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 13) P1: un 200 sin generatedAt (stub del Worker) no se adopta
  // ============================================================
  console.log('[Caso 13] Worker 200 con el stub (generatedAt:null) · raw cae → caché intacto');
  await (async function () {
    limpiarEstado(env);
    var fetchedAtPrevio = new Date(Date.now() - 10 * MIN).toISOString();
    sembrarCache(env, GEN_OLD, fetchedAtPrevio);
    preAplicarCache(env);
    env.fetchState.body = JSON.stringify(STUB); // el Worker sirve el scaffold
    env.fetchState.rawBody = null;              // y raw tampoco responde
    await CT.getRates({ force: true });
    var cache = leerCache(env);
    test('el stub no se adopta: se reintenta UNA vez contra raw', function () {
      assert(env.fetchState.ratesCalls === 2, 'lecturas=' + env.fetchState.ratesCalls);
      assert(env.fetchState.rawCalls === 1, 'reintentos a raw=' + env.fetchState.rawCalls);
    });
    test('con raw caído se sirve el caché previo (fromCache honesto)', function () {
      assert(CT.S.rates && CT.S.rates.generatedAt === GEN_OLD, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
      assert(CT.S.fromCache === true, 'fromCache=' + CT.S.fromCache);
    });
    test('el caché no se contamina con el stub', function () {
      assert(cache && cache.data.generatedAt === GEN_OLD, 'generatedAt=' + (cache && cache.data.generatedAt));
      assert(cache.fetchedAt === fetchedAtPrevio, 'fetchedAt=' + (cache && cache.fetchedAt));
      assert(env.storage.getItem(LS_RATES).indexOf('worker-scaffold') < 0, 'el stub llegó a ct_rates');
    });

    // Visitante sin caché (sandbox nuevo): el stub tampoco debe quedar guardado
    // ni mostrado — este es el caso en que antes se persistía en localStorage.
    var envSinCache = crearSandbox({ body: JSON.stringify(STUB) });
    var reintentoRaw = await esperarHasta(function () { return envSinCache.fetchState.rawCalls >= 1; }, 5000);
    await esperar(40);
    test('sin caché previo el stub no se persiste ni se muestra', function () {
      assert(reintentoRaw, 'no se reintentó raw: el stub se adoptó');
      assert(envSinCache.storage.getItem(LS_RATES) == null,
        'ct_rates=' + envSinCache.storage.getItem(LS_RATES));
      assert(envSinCache.sandbox.CT.S.rates == null,
        'S.rates=' + (envSinCache.sandbox.CT.S.rates && envSinCache.sandbox.CT.S.rates.generatedAt));
    });
  })();

  // ============================================================
  // 14) P1: sin generatedAt en el Worker, raw sí trae el snapshot bueno
  // ============================================================
  console.log('[Caso 14] Worker 200 sin generatedAt · raw sirve GEN_NEW → se adopta de raw');
  await (async function () {
    limpiarEstado(env);
    sembrarCache(env, GEN_OLD, new Date(Date.now() - 10 * MIN).toISOString());
    preAplicarCache(env);
    env.fetchState.body = JSON.stringify(STUB);
    env.fetchState.rawBody = ratesJson(GEN_NEW);
    await CT.getRates({ force: true });
    var cache = leerCache(env);
    test('el snapshot bueno de raw se adopta como raw-fallback', function () {
      assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NEW, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
      assert(CT.S.updateSource === 'raw-fallback', 'updateSource=' + CT.S.updateSource);
      assert(CT.S.fromCache === false, 'fromCache=' + CT.S.fromCache);
    });
    test('un solo reintento a raw y el caché adopta GEN_NEW (nunca el stub)', function () {
      assert(env.fetchState.rawCalls === 1, 'reintentos a raw=' + env.fetchState.rawCalls);
      assert(cache && cache.data.generatedAt === GEN_NEW, 'generatedAt=' + (cache && cache.data.generatedAt));
      assert(env.storage.getItem(LS_RATES).indexOf('worker-scaffold') < 0, 'el stub llegó a ct_rates');
    });
  })();
}

main().then(function () {
  finalizar();
}).catch(function (e) {
  console.log('  ✗ error fatal: ' + (e && e.message));
  console.log(e && e.stack ? e.stack : '');
  failed++;
  finalizar();
});

function finalizar() {
  var total = passed + failed;
  console.log('');
  console.log('===== RESULTADO: ' + passed + '/' + total + ' OK =====');
  process.exit(failed ? 1 : 0);
}
