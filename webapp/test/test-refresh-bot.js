/**
 * Test del disparo del bot desde la app: CT.triggerBot + CT.refreshWithBot.
 *
 * Ejecutar: node webapp/test/test-refresh-bot.js
 *
 * Cubre el contrato del Worker (`POST /refresh` → workflow_dispatch de
 * rates.yml) y el sondeo de rates.json:
 *  - snapshot fresco (< 15 min) sin `forceTrigger` → solo lectura, sin gastar
 *    un run del bot (`/refresh` no se llama);
 *  - snapshot con ≥ 15 min → dispara y sondea hasta ver un `generatedAt` nuevo;
 *  - lectura del snapshot: el Worker por defecto; si la lectura del Worker falla
 *    (red, HTTP no-ok, cuerpo no parseable o un 200 sin `generatedAt`, como el stub
 *    del Worker) se reintenta UNA vez contra raw y el snapshot adoptado queda con
 *    `S.updateSource === 'raw-fallback'`;
 *  - `/refresh` 500, `{ok:false}` o red caída → solo lectura + aviso, sin lanzar;
 *  - bot que nunca publica → timeout con aviso, sin excepción y sin dejar el
 *    flag `S.botPolling` activo;
 *  - `forceTrigger:true` dispara aunque el snapshot sea fresco (botón «Forzar bot»);
 *  - dos llamadas concurrentes comparten un único polling;
 *  - auto-disparo de arranque (`CT.autoRefreshIfStale`): solo con el snapshot a
 *    15 min o más, una vez por carga y sin reintentos en bucle;
 *  - el sondeo no spamea el banner «Sin cambios» (solo se avisa fuera del
 *    polling: durante el sondeo que el snapshot aún no cambió es lo esperado);
 *  - `/refresh` colgado → `triggerBot` aborta con «Worker sin respuesta» y el
 *    polling cae a la lectura sin dejar `S.botPolling` activo;
 *  - clic en «Actualizar» con un sondeo ya en vuelo → la etiqueta dice «en
 *    segundo plano» (sin contador), no se abre un segundo `/refresh` y
 *    `CT.botPollInFlight()` refleja el vuelo.
 *
 * Sin red: `fetch` simulado (Worker y rates.json). Los tiempos del sondeo se
 * inyectan con `pollIntervalMs` / `pollTimeoutMs` para no esperar los 5 s / 180 s
 * reales —y el `setTimeout` del sandbox los comprime, porque el auto-disparo no
 * recibe esos parámetros (los llama la app)—; el test termina siempre (guard de
 * 20 s y process.exit).
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const engine = require(path.join(__dirname, '../assets/engine.js'));
const appSource = fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8');
// Dueño de la etiqueta de los botones Actualizar / Forzar bot: se carga solo en
// el caso 17 (clic sobre un sondeo ya en vuelo), al final, para no cambiar el
// entorno del resto de casos.
const tasasSource = fs.readFileSync(path.join(__dirname, '../assets/tasas.js'), 'utf8');

// ==================== CONSTANTES ====================
const MIN = 60 * 1000;
// 30 min: por encima de BOT_TRIGGER_MIN_AGE_MS (15 min) → dispara el bot.
const GEN_OLD = new Date(Date.now() - 30 * MIN).toISOString();
// 20 min: mismo umbral superado, es el escenario del auto-disparo al arrancar.
const GEN_VEINTE = new Date(Date.now() - 20 * MIN).toISOString();
// 5 min: por debajo del umbral → solo lectura.
const GEN_CINCO = new Date(Date.now() - 5 * MIN).toISOString();
// 1 min: por debajo del umbral → solo lectura.
const GEN_FRESCO = new Date(Date.now() - MIN).toISOString();
// Lo que publicaría el bot (más nuevo que GEN_OLD y que GEN_FRESCO).
const GEN_NUEVO = new Date(Date.now() - 2000).toISOString();
const LS_RATES = 'ct_rates';
const LS_RATES_PREV = 'ct_rates_prev';

let passed = 0, failed = 0;
const bannerHistory = []; // cada mensaje que banner() escribe (señal de aviso)
// Mensajes que banner() escribió MIENTRAS `S.botPolling` era true: el sondeo no
// debe avisar «Sin cambios» en cada iteración (Caso 13).
const bannerDurantePolling = [];

function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function caso(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + (e && e.message)); failed++; }
}

// ==================== FIXTURE DE RATES ====================
// Mismos pares que webapp/test/test-ingesta-cache.js (el motor necesita el
// snapshot para armar S.fx; el bot solo añade `generatedAt`).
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

// ==================== DOM simulado (elementos persistentes) ====================
// getElementById devuelve SIEMPRE el mismo nodo por id: así se puede leer el
// estado que los handlers dejan (textContent del banner, disabled del botón…).
const byId = new Map();

function makeEl(id) {
  if (byId.has(id)) return byId.get(id);
  const el = {
    id: id, value: '', hidden: false, dataset: {}, className: '',
    _text: '', _html: '', handlers: {}, selectedIndex: 0, options: [], files: [], style: {}
  };
  Object.defineProperty(el, 'textContent', {
    get: function () { return this._text; },
    set: function (v) {
      this._text = String(v);
      if (id === 'banner') {
        bannerHistory.push(this._text);
        const S = sandbox.CT && sandbox.CT.S;
        if (S && S.botPolling) bannerDurantePolling.push(this._text);
      }
    }
  });
  Object.defineProperty(el, 'innerHTML', {
    get: function () { return this._html; },
    set: function (v) { this._html = String(v); }
  });
  el.addEventListener = function (t, f) { (el.handlers[t] = el.handlers[t] || []).push(f); };
  el.classList = { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } };
  el.setAttribute = el.getAttribute = el.click = el.focus = el.remove = el.reset = function () {};
  el.scrollIntoView = el.appendChild = el.querySelectorAll = function () { return []; };
  byId.set(id, el);
  return el;
}

const docStub = {
  readyState: 'complete',
  getElementById: function (id) { return makeEl(id); },
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; },
  createElement: function (t) { return makeEl('dyn-' + t); },
  addEventListener: function () {},
  body: makeEl('body'),
  visibilityState: 'visible'
};

function storageStub() {
  const m = new Map();
  return {
    getItem: function (k) { return m.has(k) ? m.get(k) : null; },
    setItem: function (k, v) { m.set(k, String(v)); },
    removeItem: function (k) { m.delete(k); },
    clear: function () { m.clear(); },
    __m: m
  };
}

// ==================== fetch simulado ====================
// `state.ratesReply(n)` decide el cuerpo de la n-ésima lectura del snapshot
// (null → 500), tanto si la sirve el Worker como el respaldo raw; `state.workerReply()`
// decide la respuesta del `POST /refresh`. `state.workerRatesFails` simula un
// Worker que no puede servir el snapshot (503) para probar el respaldo raw;
// `state.workerRatesStub` simula el 200 con el scaffold (`generatedAt: null`), que
// tampoco es un snapshot válido.
const WORKER_HOST = 'consutasas-rates-test.secrfinanzas.workers.dev';
const STUB_BODY = JSON.stringify({ generatedAt: null, meta: { source: 'worker-scaffold' } });
const state = {
  workerCalls: 0,        // POST /refresh
  workerMethods: [],
  workerUrls: [],
  workerRatesCalls: 0,   // GET /rates.json servido por el Worker
  workerRatesFails: false,
  workerRatesStub: false,
  rawCalls: 0,           // GET al respaldo raw.githubusercontent.com
  ratesCalls: 0,         // lecturas de snapshot servidas (Worker o raw)
  workerReply: null,
  ratesReply: null
};

function okReply() {
  return Promise.resolve({
    ok: true, status: 200,
    json: function () { return Promise.resolve({ ok: true, dispatched: true, status: 204 }); },
    text: function () { return Promise.resolve('{"ok":true,"dispatched":true,"status":204}'); }
  });
}
function statusReply(code) {
  return function () {
    return Promise.resolve({
      ok: false, status: code,
      json: function () { return Promise.resolve({ ok: false }); },
      text: function () { return Promise.resolve(''); }
    });
  };
}
function rechazoReply() {
  return function () {
    return Promise.resolve({
      ok: true, status: 200,
      json: function () { return Promise.resolve({ ok: false, error: 'sin token' }); },
      text: function () { return Promise.resolve('{"ok":false}'); }
    });
  };
}
function redReply() { return function () { return Promise.reject(new Error('Failed to fetch')); }; }
// Worker que nunca responde: solo rechaza cuando el `signal` del AbortController
// de triggerBot aborta (timeout BOT_TRIGGER_TIMEOUT_MS comprimido por el sandbox).
function colgadoReply(opts) {
  return new Promise(function (resolve, reject) {
    const sig = opts && opts.signal;
    if (!sig || typeof sig.addEventListener !== 'function') return; // sin señal: cuelga
    sig.addEventListener('abort', function () {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
}

function mockFetch(url, opts) {
  const u = String(url);
  if (u.indexOf('api.github.com') >= 0) {
    // Estado del último run: 403 para no depender de red ni del rate limit.
    return Promise.resolve({ ok: false, status: 403, json: function () { return Promise.resolve({}); }, text: function () { return Promise.resolve(''); } });
  }
  if (u.indexOf(WORKER_HOST) >= 0) {
    if (u.indexOf('/refresh') >= 0) {
      state.workerCalls++;
      state.workerMethods.push((opts && opts.method) || 'GET');
      state.workerUrls.push(u);
      return state.workerReply(opts);
    }
    // Lectura del snapshot por el Worker: la fuente por defecto en producción.
    state.workerRatesCalls++;
    if (state.workerRatesFails) {
      return Promise.resolve({ ok: false, status: 503, json: function () { return Promise.resolve({ ok: false }); }, text: function () { return Promise.resolve(''); } });
    }
    if (state.workerRatesStub) {
      // 200 con el scaffold: no cuenta como lectura servida (el respaldo raw
      // conserva su propia secuencia en `ratesReply`).
      return Promise.resolve({
        ok: true, status: 200,
        text: function () { return Promise.resolve(STUB_BODY); },
        json: function () { return Promise.resolve(JSON.parse(STUB_BODY)); }
      });
    }
    return ratesPayloadReply();
  }
  // Respaldo raw: solo se pide si la lectura del Worker falló.
  state.rawCalls++;
  return ratesPayloadReply();
}

function ratesPayloadReply() {
  state.ratesCalls++;
  const body = state.ratesReply(state.ratesCalls);
  if (body == null) {
    return Promise.resolve({ ok: false, status: 500, json: function () { return Promise.resolve({}); }, text: function () { return Promise.resolve(''); } });
  }
  return Promise.resolve({
    ok: true, status: 200,
    text: function () { return Promise.resolve(body); },
    json: function () { return Promise.resolve(JSON.parse(body)); }
  });
}

// ==================== Sandbox ====================
const storage = storageStub();
const sandbox = {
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
  // Timers comprimidos (≤ 5 ms): el auto-disparo llama a refreshWithBot sin
  // `pollIntervalMs`, así que el sondeo de 5 s quedaría en 5 s reales por caso.
  setTimeout: function (fn, ms) { return setTimeout(fn, Math.min(Number(ms) || 0, 5)); },
  clearTimeout: clearTimeout,
  setInterval: function () { return 0; }, // sin auto-refresh de 60 s en el test
  JSON: JSON,
  // AbortController no existe en los contextos vm: triggerBot lo usa para cortar
  // el POST /refresh colgado (Caso 14).
  AbortController: AbortController,
  Math: Math,
  CTEngine: engine,
  fetch: function (url, opts) { return mockFetch(url, opts); }
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
state.workerReply = okReply;
state.ratesReply = function () { return ratesJson(GEN_FRESCO); };

const ctx = vm.createContext(sandbox);
vm.runInContext(appSource, ctx, { filename: 'app.js' });
const CT = sandbox.CT;

function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// Espera a que se cumpla una condición del flujo asíncrono (el auto-disparo no
// devuelve promesa: se observa su efecto). Timeout para no colgar el caso.
async function esperarHasta(cond, que) {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > 3000) throw new Error('timeout esperando ' + que);
    await esperar(5);
  }
}

// Estado limpio por caso: snapshot en memoria, contadores y avisos a cero.
function preparar(generado) {
  state.workerCalls = 0;
  state.workerMethods.length = 0;
  state.workerUrls.length = 0;
  state.workerRatesCalls = 0;
  state.workerRatesFails = false;
  state.workerRatesStub = false;
  state.rawCalls = 0;
  state.ratesCalls = 0;
  state.workerReply = okReply;
  state.ratesReply = function () { return ratesJson(generado); };
  storage.removeItem(LS_RATES);
  storage.removeItem(LS_RATES_PREV);
  CT.S.rates = ratesData(generado);
  CT.S.fetchedAt = new Date().toISOString();
  CT.S.fromCache = false;
  CT.S.botPolling = false;
  CT.S.botAutoTriggered = false; // carga de página nueva: el auto-disparo puede correr
  bannerHistory.length = 0;
  bannerDurantePolling.length = 0;
}

function avisoQueCoincide(re) { return bannerHistory.filter(function (m) { return re.test(m); }); }
function avisoDurantePolling(re) { return bannerDurantePolling.filter(function (m) { return re.test(m); }); }

console.log('');
console.log('='.repeat(70));
console.log('  TEST: disparo del bot (triggerBot / refreshWithBot)');
console.log('='.repeat(70));
console.log('[GEN_OLD] ' + GEN_OLD);
console.log('[GEN_FRESCO] ' + GEN_FRESCO);
console.log('[GEN_NUEVO] ' + GEN_NUEVO);
console.log('');

// Salvaguarda: nunca colgar el CI.
setTimeout(function () {
  console.log('');
  console.log('✗ TIMEOUT global: el test no terminó en 20 s');
  console.log('===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK =====');
  process.exit(1);
}, 20000).unref();

async function main() {
  // Esperar el init() de app.js (descarga inicial + estado del bot).
  const t0 = Date.now();
  while (!(CT.S && CT.S.fx && state.ratesCalls > 0)) {
    if (Date.now() - t0 > 5000) throw new Error('timeout esperando init()');
    await esperar(20);
  }
  await esperar(30);

  // ============================================================
  // 0) Contrato del Worker: solo res.ok + body.ok === true
  // ============================================================
  console.log('[Caso 0] triggerBot: contrato del Worker (POST /refresh)');
  await caso('acepta res.ok + {ok:true} y usa POST', async () => {
    preparar(GEN_FRESCO);
    const r = await CT.triggerBot();
    assert(r === true, 'devolvió ' + r);
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(state.workerMethods[0] === 'POST', 'método=' + state.workerMethods[0]);
    assert(/\/refresh$/.test(state.workerUrls[0]), 'url=' + state.workerUrls[0]);
  });
  await caso('HTTP 500 → Error «Worker 500»', async () => {
    preparar(GEN_FRESCO);
    state.workerReply = statusReply(500);
    let msg = '';
    try { await CT.triggerBot(); } catch (e) { msg = e.message; }
    assert(msg === 'Worker 500', 'mensaje=' + msg);
  });
  await caso('{ok:false} → Error «dispatch rechazado»', async () => {
    preparar(GEN_FRESCO);
    state.workerReply = rechazoReply();
    let msg = '';
    try { await CT.triggerBot(); } catch (e) { msg = e.message; }
    assert(msg === 'dispatch rechazado', 'mensaje=' + msg);
  });
  await caso('red caída → Error «sin red»', async () => {
    preparar(GEN_FRESCO);
    state.workerReply = redReply();
    let msg = '';
    try { await CT.triggerBot(); } catch (e) { msg = e.message; }
    assert(msg === 'sin red', 'mensaje=' + msg);
  });

  // ============================================================
  // 1) Snapshot fresco sin forceTrigger: solo lectura
  // ============================================================
  console.log('[Caso 1] edad < 15 min y forceTrigger:false → NO dispara, sí lee');
  await caso('no llama a /refresh y hace una sola lectura', async () => {
    preparar(GEN_FRESCO);
    const snap = await CT.refreshWithBot({ forceTrigger: false, source: 'manual' });
    assert(state.workerCalls === 0, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(state.ratesCalls === 1, 'lecturas=' + state.ratesCalls);
    assert(snap && snap.generatedAt === GEN_FRESCO, 'generatedAt=' + (snap && snap.generatedAt));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
  });

  // ============================================================
  // 2) Snapshot viejo: dispara y sondea hasta ver el generatedAt nuevo
  // ============================================================
  console.log('[Caso 2] edad ≥ 15 min → /refresh y sondeo hasta el snapshot nuevo');
  await caso('dispara el bot y termina en éxito al ver generatedAt nuevo', async () => {
    preparar(GEN_OLD);
    state.ratesReply = function (n) { return n <= 1 ? ratesJson(GEN_OLD) : ratesJson(GEN_NUEVO); };
    const t = Date.now();
    const snap = await CT.refreshWithBot({ forceTrigger: false, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 2000 });
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(state.ratesCalls >= 2, 'lecturas=' + state.ratesCalls);
    assert(snap && snap.generatedAt === GEN_NUEVO, 'generatedAt=' + (snap && snap.generatedAt));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
    assert(avisoQueCoincide(/no publicó/).length === 0, 'aviso de timeout inesperado: ' + bannerHistory.join(' | '));
    assert(Date.now() - t < 5000, 'tardó ' + (Date.now() - t) + ' ms');
  });

  // ============================================================
  // 3) /refresh 500 → solo lectura con aviso, sin lanzar
  // ============================================================
  console.log('[Caso 3] /refresh responde 500 → solo lectura + aviso');
  await caso('cae a la lectura, avisa y no lanza', async () => {
    preparar(GEN_OLD);
    state.workerReply = statusReply(500);
    const snap = await CT.refreshWithBot({ forceTrigger: false, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 50 });
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(state.ratesCalls === 1, 'lecturas=' + state.ratesCalls);
    assert(snap && snap.generatedAt === GEN_OLD, 'generatedAt=' + (snap && snap.generatedAt));
    assert(avisoQueCoincide(/No se pudo disparar el bot \(Worker 500\)/).length === 1,
      'avisos=' + JSON.stringify(bannerHistory));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
  });

  // ============================================================
  // 4) /refresh {ok:false} → mismo comportamiento que 3
  // ============================================================
  console.log('[Caso 4] /refresh responde {ok:false} → solo lectura + aviso');
  await caso('cae a la lectura, avisa «dispatch rechazado» y no lanza', async () => {
    preparar(GEN_OLD);
    state.workerReply = rechazoReply();
    const snap = await CT.refreshWithBot({ forceTrigger: false, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 50 });
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(state.ratesCalls === 1, 'lecturas=' + state.ratesCalls);
    assert(snap && snap.generatedAt === GEN_OLD, 'generatedAt=' + (snap && snap.generatedAt));
    assert(avisoQueCoincide(/dispatch rechazado/).length === 1, 'avisos=' + JSON.stringify(bannerHistory));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
  });

  // ============================================================
  // 5) El bot nunca publica → timeout con aviso y sin flag colgado
  // ============================================================
  console.log('[Caso 5] el bot nunca publica → timeout con aviso, sin excepción');
  await caso('termina con aviso, devuelve el último snapshot y limpia botPolling', async () => {
    preparar(GEN_OLD);
    state.ratesReply = function () { return ratesJson(GEN_OLD); };
    // Ventana por defecto (cuando nadie inyecta `pollTimeoutMs`): 180 s, porque el
    // ciclo real medido son 37-51 s y 90 s expiraba justo en el borde.
    assert(/BOT_POLL_TIMEOUT_MS = 180000\b/.test(appSource), 'la ventana por defecto no es 180000 ms');
    const t = Date.now();
    const snap = await CT.refreshWithBot({ forceTrigger: false, source: 'manual', pollIntervalMs: 2, pollTimeoutMs: 40 });
    assert(snap && snap.generatedAt === GEN_OLD, 'generatedAt=' + (snap && snap.generatedAt));
    assert(avisoQueCoincide(/El bot está tardando más de lo esperado\. Seguirá actualizándose en segundo plano/).length === 1,
      'avisos=' + JSON.stringify(bannerHistory));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
    assert(state.ratesCalls > 1, 'lecturas=' + state.ratesCalls);
    assert(Date.now() - t < 5000, 'tardó ' + (Date.now() - t) + ' ms');
  });

  // ============================================================
  // 6) forceTrigger con snapshot fresco → sí dispara (botón «Forzar bot»)
  // ============================================================
  console.log('[Caso 6] forceTrigger:true con edad < 15 min → sí dispara');
  await caso('llama a /refresh aunque el snapshot sea fresco', async () => {
    preparar(GEN_FRESCO);
    state.ratesReply = function (n) { return n <= 1 ? ratesJson(GEN_FRESCO) : ratesJson(GEN_NUEVO); };
    const snap = await CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 2000 });
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(snap && snap.generatedAt === GEN_NUEVO, 'generatedAt=' + (snap && snap.generatedAt));
  });

  // ============================================================
  // 7) Dos llamadas concurrentes → un solo polling
  // ============================================================
  console.log('[Caso 7] dos llamadas concurrentes → la segunda no abre otro polling');
  await caso('comparten el sondeo (un único /refresh)', async () => {
    preparar(GEN_OLD);
    state.ratesReply = function (n) { return n <= 1 ? ratesJson(GEN_OLD) : ratesJson(GEN_NUEVO); };
    const p1 = CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 2000 });
    const p2 = CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 2000 });
    const enVuelo = CT.S.botPolling;
    const par = await Promise.all([p1, p2]);
    assert(enVuelo === true, 'botPolling no estaba activo durante el sondeo');
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(par[0] && par[0].generatedAt === GEN_NUEVO, 'p1 generatedAt=' + (par[0] && par[0].generatedAt));
    assert(par[1] && par[1].generatedAt === GEN_NUEVO, 'p2 generatedAt=' + (par[1] && par[1].generatedAt));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
  });

  // ============================================================
  // 8) Auto-disparo al arrancar con snapshot de 20 min → una vez
  // ============================================================
  console.log('[Caso 8] arranque con snapshot de 20 min → auto-disparo una vez');
  await caso('llama a /refresh automáticamente y avisa por banner', async () => {
    preparar(GEN_VEINTE); // 20 min ≥ BOT_TRIGGER_MIN_AGE_MS
    state.ratesReply = function () { return ratesJson(GEN_NUEVO); };
    CT.autoRefreshIfStale();
    await esperarHasta(function () {
      return CT.S.rates && CT.S.rates.generatedAt === GEN_NUEVO && CT.S.botPolling === false;
    }, 'el snapshot nuevo tras el auto-disparo');
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(CT.S.botAutoTriggered === true, 'botAutoTriggered=' + CT.S.botAutoTriggered);
    assert(avisoQueCoincide(/Tasas de hace 20 min\. Actualizando en segundo plano/).length === 1,
      'avisos=' + JSON.stringify(bannerHistory));
  });

  // ============================================================
  // 9) Arranque con snapshot de 5 min → no gasta un run del bot
  // ============================================================
  console.log('[Caso 9] arranque con snapshot de 5 min → NO auto-dispara');
  await caso('no llama a /refresh con el dato todavía fresco', async () => {
    preparar(GEN_CINCO);
    CT.autoRefreshIfStale();
    await esperar(60);
    assert(state.workerCalls === 0, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(CT.S.botAutoTriggered === false, 'botAutoTriggered=' + CT.S.botAutoTriggered);
    assert(CT.S.rates && CT.S.rates.generatedAt === GEN_CINCO, 'generatedAt=' + (CT.S.rates && CT.S.rates.generatedAt));
  });

  // ============================================================
  // 10) Dos arranques simulados en la misma carga → un solo /refresh
  // ============================================================
  console.log('[Caso 10] autoRefreshIfStale() dos veces → una sola llamada a /refresh');
  await caso('el guard S.botAutoTriggered corta el segundo disparo', async () => {
    preparar(GEN_VEINTE);
    state.ratesReply = function () { return ratesJson(GEN_NUEVO); };
    CT.autoRefreshIfStale();   // primer arranque simulado
    CT.autoRefreshIfStale();   // segundo, con el polling aún en vuelo
    await esperarHasta(function () {
      return CT.S.rates && CT.S.rates.generatedAt === GEN_NUEVO && CT.S.botPolling === false;
    }, 'el snapshot nuevo tras el auto-disparo');
    CT.autoRefreshIfStale();   // tercero, ya terminado el ciclo
    await esperar(60);
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(CT.S.botAutoTriggered === true, 'botAutoTriggered=' + CT.S.botAutoTriggered);
  });

  // ============================================================
  // 11) /refresh 500 en el auto-disparo → no lanza ni reintenta en bucle
  // ============================================================
  console.log('[Caso 11] auto-disparo con /refresh 500 → aviso, sin excepción ni bucle');
  await caso('la app sigue usable y botAutoTriggered no reintenta', async () => {
    preparar(GEN_VEINTE);
    state.workerReply = statusReply(500);
    state.ratesReply = function () { return ratesJson(GEN_VEINTE); }; // el bot no publicó nada
    CT.autoRefreshIfStale();
    await esperarHasta(function () {
      return state.ratesCalls >= 1 && CT.S.botPolling === false &&
        avisoQueCoincide(/No se pudo disparar el bot \(Worker 500\)/).length === 1;
    }, 'el aviso de fallo del Worker');
    assert(CT.S.botAutoTriggered === true, 'botAutoTriggered=' + CT.S.botAutoTriggered);
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(CT.S.rates && CT.S.rates.generatedAt === GEN_VEINTE, 'generatedAt=' + (CT.S.rates && CT.S.rates.generatedAt));
    // Un arranque más en la misma carga no vuelve a disparar (sin bucle de runs).
    CT.autoRefreshIfStale();
    // La app sigue usable: el refresco normal de la pestaña no lanza.
    await CT.refreshRates(false, 'auto');
    await esperar(60);
    assert(state.workerCalls === 1, '/refresh reintentado: ' + state.workerCalls + ' veces');
    assert(CT.S.rates && CT.S.rates.generatedAt === GEN_VEINTE, 'generatedAt=' + (CT.S.rates && CT.S.rates.generatedAt));
  });

  // ============================================================
  // 12) Tras el auto-disparo exitoso, el snapshot en memoria es el nuevo
  // ============================================================
  console.log('[Caso 12] auto-disparo exitoso → generatedAt en memoria es el nuevo');
  await caso('adopta el snapshot del bot (generatedAt + updateSource)', async () => {
    preparar(GEN_VEINTE);
    state.ratesReply = function () { return ratesJson(GEN_NUEVO); };
    const antes = CT.S.rates.generatedAt;
    CT.autoRefreshIfStale();
    await esperarHasta(function () {
      return CT.S.rates && CT.S.rates.generatedAt === GEN_NUEVO && CT.S.botPolling === false;
    }, 'el snapshot nuevo tras el auto-disparo');
    assert(antes === GEN_VEINTE, 'generatedAt inicial=' + antes);
    assert(CT.S.rates.generatedAt === GEN_NUEVO, 'generatedAt final=' + CT.S.rates.generatedAt);
    assert(CT.S.updateSource === 'auto', 'updateSource=' + CT.S.updateSource);
  });

  // ============================================================
  // 13) El sondeo no spamea «Sin cambios» (banner solo fuera del polling)
  // ============================================================
  console.log('[Caso 13] sondeo con generatedAt sin cambio → sin banner «Sin cambios»');
  await caso('no avisa «Sin cambios» con S.botPolling activo (sí fuera del polling)', async () => {
    preparar(GEN_OLD);
    state.ratesReply = function () { return ratesJson(GEN_OLD); }; // el bot no publica
    await CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 2, pollTimeoutMs: 60 });
    assert(state.ratesCalls >= 3, 'iteraciones del sondeo=' + state.ratesCalls);
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
    assert(avisoDurantePolling(/Sin cambios/).length === 0,
      'spam de «Sin cambios» durante el polling: ' + JSON.stringify(bannerDurantePolling));
    assert(avisoQueCoincide(/El bot está tardando más de lo esperado/).length === 1,
      'aviso de timeout=' + JSON.stringify(bannerHistory));
    // Fuera del polling el aviso sigue vivo: un force manual con el mismo
    // generatedAt sí dice «Sin cambios» (una vez, no por iteración).
    bannerHistory.length = 0;
    await CT.refreshRates(true, 'manual');
    assert(avisoQueCoincide(/Sin cambios \(último \d{2}:\d{2} UTC\)/).length === 1,
      'avisos fuera del polling=' + JSON.stringify(bannerHistory));
  });

  // ============================================================
  // 14) /refresh colgado → aborta (12 s) con mensaje legible
  // ============================================================
  console.log('[Caso 14] Worker colgado → triggerBot aborta y el polling se libera');
  await caso('rechaza «Worker sin respuesta» (no «sin red») y limpia botPolling', async () => {
    preparar(GEN_OLD);
    state.workerReply = colgadoReply; // no resuelve hasta el abort del timeout
    const t = Date.now();
    // Carrera con 1,5 s: si triggerBot no abortara, el caso falla en vez de
    // dejar la promesa colgada (el timeout real son 12 s); en el sandbox el
    // setTimeout comprimido lo dispara en ~5 ms.
    const r = await Promise.race([
      CT.triggerBot().then(function () { return { msg: '' }; },
        function (e) { return { msg: e && e.message }; }),
      esperar(1500).then(function () { return { msg: null }; })
    ]);
    assert(r.msg === 'Worker sin respuesta',
      'mensaje=' + r.msg + (r.msg === null ? ' (triggerBot no abortó: promesa colgada)' : ''));
    assert(Date.now() - t < 1000, 'el abort tardó ' + (Date.now() - t) + ' ms');
    // Integración: el sondeo cae a la lectura y libera el flag (sin promesa colgada).
    preparar(GEN_OLD);
    state.workerReply = colgadoReply;
    state.ratesReply = function () { return ratesJson(GEN_OLD); };
    const snap = await Promise.race([
      CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 30 }),
      esperar(1500).then(function () { throw new Error('refreshWithBot no terminó (Worker colgado sin abort)'); })
    ]);
    assert(snap && snap.generatedAt === GEN_OLD, 'generatedAt=' + (snap && snap.generatedAt));
    assert(CT.S.botPolling === false, 'botPolling quedó activo');
    assert(avisoQueCoincide(/No se pudo disparar el bot \(Worker sin respuesta\)/).length === 1,
      'avisos=' + JSON.stringify(bannerHistory));
  });

  // ============================================================
  // 15) Worker 503 en la lectura → un reintento contra raw
  // ============================================================
  console.log('[Caso 15] lectura del Worker 503 → reintento contra raw (raw-fallback)');
  await caso('adopta el snapshot de raw y queda con updateSource = raw-fallback', async () => {
    preparar(GEN_OLD);
    state.workerRatesFails = true;
    state.ratesReply = function () { return ratesJson(GEN_NUEVO); }; // lo que publicó el bot
    await CT.getRates({ force: true, source: 'manual' });
    assert(state.workerRatesCalls === 1, 'lecturas al Worker=' + state.workerRatesCalls);
    assert(state.rawCalls === 1, 'reintentos contra raw=' + state.rawCalls);
    assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NUEVO,
      'generatedAt=' + (CT.S.rates && CT.S.rates.generatedAt));
    assert(CT.S.updateSource === 'raw-fallback', 'updateSource=' + CT.S.updateSource);
    assert(CT.S.fromCache === false, 'fromCache=' + CT.S.fromCache);
  });

  // ============================================================
  // 16) El Worker sirve el stub (200 sin generatedAt) durante el sondeo
  // ============================================================
  console.log('[Caso 16] el Worker devuelve el stub (generatedAt:null) → no se adopta');
  await caso('el sondeo reintenta raw y adopta lo publicado, nunca el stub', async () => {
    preparar(GEN_OLD);
    state.workerRatesStub = true;
    state.ratesReply = function () { return ratesJson(GEN_NUEVO); }; // lo que publicó el bot
    const snap = await CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 1, pollTimeoutMs: 2000 });
    assert(state.workerRatesCalls >= 1, 'lecturas al Worker=' + state.workerRatesCalls);
    assert(state.rawCalls >= 1, 'reintentos contra raw=' + state.rawCalls);
    assert(snap && snap.generatedAt === GEN_NUEVO, 'generatedAt=' + (snap && snap.generatedAt));
    assert(CT.S.rates && CT.S.rates.generatedAt === GEN_NUEVO, 'S.rates=' + (CT.S.rates && CT.S.rates.generatedAt));
    assert(CT.S.updateSource === 'raw-fallback', 'updateSource=' + CT.S.updateSource);
    const guardado = storage.getItem(LS_RATES) || '';
    assert(guardado.indexOf('worker-scaffold') < 0, 'el stub se persistió en ct_rates');
    assert(guardado.indexOf(GEN_NUEVO) >= 0, 'ct_rates no tiene el snapshot adoptado');
  });

  // ============================================================
  // 17) Clic en «Actualizar» con un sondeo ya en vuelo
  // ============================================================
  console.log('[Caso 17] clic del botón con un sondeo en curso → «en segundo plano»');
  vm.runInContext(tasasSource, ctx, { filename: 'tasas.js' }); // dueño de la etiqueta
  await caso('etiqueta «en segundo plano», un solo /refresh y botPollInFlight fiel', async () => {
    preparar(GEN_OLD);
    state.ratesReply = function () { return ratesJson(GEN_OLD); }; // el bot no publica → timeout
    // Sondeo en vuelo, como el que deja abierto el auto-disparo al arrancar.
    const enVuelo = CT.refreshWithBot({ forceTrigger: true, source: 'auto', pollIntervalMs: 5, pollTimeoutMs: 100 });
    assert(CT.botPollInFlight() === true, 'botPollInFlight() = false con el sondeo en vuelo');
    const refsAntes = state.workerCalls;
    const label = docStub.getElementById('btn-refresh-label');
    label.textContent = '';
    const click = (docStub.getElementById('btn-refresh').handlers.click || [])[0];
    assert(typeof click === 'function', 'btn-refresh sin handler de click (bindRefresh)');
    click(); // handler real del botón: delega en CT.onRefreshClick → botRefresh
    assert(/en segundo plano/.test(label.textContent),
      'etiqueta con el sondeo ajeno en curso=' + JSON.stringify(label.textContent));
    assert(state.workerCalls === refsAntes, 'el clic abrió un segundo /refresh: ' + state.workerCalls);
    await enVuelo;
    await esperar(30); // margen para el cierre visual de botRefresh
    assert(state.workerCalls === 1, '/refresh llamado ' + state.workerCalls + ' veces');
    assert(CT.botPollInFlight() === false, 'botPollInFlight() quedó true tras el timeout');
    assert(label.textContent === 'Actualizar', 'etiqueta final=' + JSON.stringify(label.textContent));
  });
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
  const total = passed + failed;
  console.log('');
  console.log('===== RESULTADO: ' + passed + '/' + total + ' OK =====');
  process.exit(failed ? 1 : 0);
}
