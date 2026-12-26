#!/usr/bin/env node
/* Pruebas de la sincronización con la nube (FASE 2, frontend) —
 * `node webapp/test/test-sync.js`.
 *
 * Carga `webapp/assets/sync.js` con `engine.js` reales (una copia por
 * dispositivo) y una NUBE SIMULADA en memoria que replica el contrato del
 * Worker (`workers/sync-worker/src/index.js`): GET /ledger paginado + head,
 * POST /ledger/movement idempotente por clientId (seq/hash los asigna la nube),
 * PUT /ledger/meta con CAS sobre baseRev (409 rev_conflict con `current`),
 * POST /ledger/bootstrap solo con la nube vacía, auth Bearer y CORS lógico.
 *
 * Cubre:
 *   1. Hash del cliente idéntico al del Worker (fixture fijo con hash esperado).
 *   2. Sin token → estado unconfigured y CERO peticiones; `#sync=<token>` se
 *      guarda y se limpia del hash; 401 → unauthorized.
 *   3. Cola offline: 2 movimientos sin red → pendientes, libro local válido;
 *      al volver la red se empujan en orden y quedan confirmados.
 *   4. Pull incremental + reconstrucción: pendientes locales + 3 remotos →
 *      primero los de la PC, después el del teléfono, cadena verifyChain OK y
 *      hashes idénticos a los del servidor.
 *   5. Reversa offline con refHash/refClientId: resuelve el seq definitivo y el
 *      prefijo `note` REVERSA #N (tanto de un pendiente como de un confirmado).
 *   6. Idempotencia: POST exitoso con fallo de red → reintento con el mismo
 *      clientId → duplicate:true, sin duplicar.
 *   7. Full resync cuando falla la continuidad de la cadena.
 *   8. Meta: adopción de rev remota; meta_dirty + rev remota nueva → conflict;
 *      PUT rev_conflict no pisa; adopción y sobrescritura resuelven.
 *   9. App: `token_expired` del refresh de tasas abre el modal guiado y el botón
 *      «Ya lo actualicé, reintentar» reintenta; «Reiniciar libro» conserva
 *      ct_sync_token y limpia cola/estado de sync; modal Nube y badge presentes.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WEBAPP = path.join(__dirname, '..');
const enginePath = require.resolve(path.join(WEBAPP, 'assets', 'engine.js'));
const syncPath = require.resolve(path.join(WEBAPP, 'assets', 'sync.js'));
const appSrc = fs.readFileSync(path.join(WEBAPP, 'assets', 'app.js'), 'utf8');
const syncSrc = fs.readFileSync(path.join(WEBAPP, 'assets', 'sync.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(WEBAPP, 'assets', 'engine.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(WEBAPP, 'index.html'), 'utf8');
const buildSrc = fs.readFileSync(path.join(WEBAPP, 'build.sh'), 'utf8');

const TOKEN = 'sync_test_token_123';

let passed = 0, failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert falló'); }
async function caso(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ': ' + (e && e.message ? e.message : e)); }
}
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

/* Guard duro: la suite nunca queda colgada. */
const guard = setTimeout(function () {
  console.log('\n===== SYNC: TIMEOUT (>20 s) =====');
  process.exit(1);
}, 20000);
guard.unref();

async function until(fn, ms) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > (ms || 3000)) return false;
    await new Promise(r => setTimeout(r, 5));
  }
  return true;
}

/* Copias frescas de engine.js/sync.js por dispositivo (cada módulo tiene su
 * propio estado y sus wrappers sobre el motor). */
function freshModule(p) {
  delete require.cache[p];
  return require(p);
}

/* Almacén tipo Storage: además del Map, cada clave queda como propiedad propia
 * para que Object.keys(storage) la vea (lo usa el barrido de Reiniciar libro). */
function crearAlmacen() {
  const m = new Map();
  const store = {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); store[k] = String(v); },
    removeItem: k => { m.delete(k); delete store[k]; }
  };
  return store;
}

// ==================== Nube simulada (contrato del Worker) ====================

function crearNube(token) {
  const serverEng = freshModule(enginePath);
  const nube = {
    token: token || TOKEN,
    metaDoc: null,
    movements: [],
    clients: new Map(),
    requests: [],
    postResults: [],
    offline: false,
    failNextPostAfterCommit: false,
    forzarBusy: false,
    delayMs: 0,
    active: 0,
    maxActive: 0
  };

  function ok(body, status) { return { status: status || 200, body: body }; }
  function fail(status, error, message, extra) {
    return { status: status, body: Object.assign({ ok: false, error: error, message: message }, extra || {}) };
  }
  function normalizarPayload(p) {
    if (!p || typeof p !== 'object') return 'payload debe ser objeto';
    if (!p.settings || typeof p.settings !== 'object' || Array.isArray(p.settings)) return 'settings inválido';
    if (!Array.isArray(p.accounts) || !p.accounts.length) return 'accounts inválido';
    for (const a of p.accounts) {
      if (!a || typeof a.id !== 'string' || !a.id.trim() || typeof a.name !== 'string' || !a.name.trim() ||
          serverEng.CURRENCIES.indexOf(a.currency) < 0) return 'accounts inválida';
    }
    if (!p.periods || typeof p.periods !== 'object' || Array.isArray(p.periods)) return 'periods inválido';
    return null;
  }
  function targetReversa(meta) {
    if (!meta || typeof meta !== 'object') return undefined;
    if (meta.reversalOf !== undefined) return meta.reversalOf;
    if (meta.case && typeof meta.case === 'object' && meta.case.reversalOf !== undefined) return meta.case.reversalOf;
    return undefined;
  }
  function esReversaDe(m, seq) {
    const meta = m.meta || {};
    return meta.reversalOf === seq || (meta.case && meta.case.reversalOf === seq);
  }
  function cabeza() {
    const last = nube.movements[nube.movements.length - 1];
    return last ? { seq: last.seq, hash: last.hash } : { seq: 0, hash: 'GENESIS' };
  }

  /* Alta directa en la nube (simula a otro dispositivo que ya sincronizó). */
  nube.agregarMovimiento = function (input) {
    assert(nube.metaDoc, 'nube.agregarMovimiento requiere meta inicializada');
    const temp = {
      settings: clone(nube.metaDoc.payload.settings),
      accounts: clone(nube.metaDoc.payload.accounts),
      periods: clone(nube.metaDoc.payload.periods),
      movements: clone(nube.movements)
    };
    const rec = serverEng.appendMovement(temp, clone(input));
    nube.movements = temp.movements;
    return clone(rec);
  };
  nube.resetMovimientos = function () { nube.movements = []; nube.clients = new Map(); };
  nube.reiniciarNube = function () { nube.metaDoc = null; nube.movements = []; nube.clients = new Map(); };
  nube.setMetaDirecto = function (payload) { nube.metaDoc = { rev: 1, payload: clone(payload) }; };

  /* Genera una cadena válida de `n` movimientos directo en la nube (para
     probar la paginación de 500 con hasMore/nextSince). */
  nube.generarCadena = function (n) {
    assert(nube.metaDoc, 'nube.generarCadena requiere meta inicializada');
    const temp = {
      settings: clone(nube.metaDoc.payload.settings),
      accounts: clone(nube.metaDoc.payload.accounts),
      periods: clone(nube.metaDoc.payload.periods),
      movements: []
    };
    for (let i = 1; i <= n; i++) {
      serverEng.appendMovement(temp, movContribution(i, 'Pág ' + i, '2026-01-15'));
    }
    nube.movements = temp.movements;
    return temp.movements.length;
  };

  function ruta(method, pathname, params, body, auth) {
    if (!auth || auth !== 'Bearer ' + nube.token) {
      return fail(401, 'unauthorized', 'Token ausente o inválido.');
    }
    if (method === 'GET' && pathname === '/ledger') {
      const since = Number(params.get('since') || 0);
      const metaSince = Number(params.get('metaSince') || 0);
      const head = cabeza();
      const rev = nube.metaDoc ? nube.metaDoc.rev : 0;
      const todos = nube.movements.slice().sort((a, b) => a.seq - b.seq).filter(m => m.seq > since);
      const hasMore = todos.length > 500;
      const page = hasMore ? todos.slice(0, 500) : todos;
      const meta = nube.metaDoc && nube.metaDoc.rev > metaSince
        ? { rev: nube.metaDoc.rev, payload: clone(nube.metaDoc.payload) }
        : null;
      return ok({
        ok: true, head: head, rev: rev, movements: clone(page),
        hasMore: hasMore, nextSince: page.length ? page[page.length - 1].seq : since, meta: meta
      });
    }
    if (method === 'POST' && pathname === '/ledger/movement') {
      if (nube.forzarBusy) {
        nube.forzarBusy = false;
        return fail(409, 'busy', 'No se pudo reservar un seq tras 5 intentos; reintentá.');
      }
      const clientId = body && body.clientId;
      const movement = body && body.movement;
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(clientId)) {
        return fail(400, 'invalid_movement', 'clientId inválido.');
      }
      if (nube.clients.has(clientId)) {
        nube.postResults.push({ duplicate: true, clientId: clientId, seq: nube.clients.get(clientId).seq });
        return ok({ ok: true, duplicate: true, movement: clone(nube.clients.get(clientId)) });
      }
      if (!nube.metaDoc) return fail(409, 'meta_required', 'La nube no tiene meta todavía.');
      if (!movement || typeof movement !== 'object') return fail(400, 'invalid_movement', 'movement inválido.');
      const meta = movement.meta && typeof movement.meta === 'object' ? movement.meta : {};
      const revOf = targetReversa(meta);
      if (revOf !== undefined && revOf !== null) {
        if (!Number.isInteger(revOf) || revOf < 1) return fail(400, 'invalid_reversal', 'reversalOf inválido.');
        if (!nube.movements.some(m => m.seq === revOf)) {
          return fail(400, 'invalid_reversal', 'El movimiento ' + revOf + ' no existe en el libro.');
        }
        if (nube.movements.some(m => esReversaDe(m, revOf))) {
          return fail(409, 'reversal_exists', 'El movimiento ' + revOf + ' ya tiene una reversa.');
        }
      }
      const temp = {
        settings: clone(nube.metaDoc.payload.settings),
        accounts: clone(nube.metaDoc.payload.accounts),
        periods: clone(nube.metaDoc.payload.periods),
        movements: clone(nube.movements)
      };
      let rec;
      try {
        rec = serverEng.appendMovement(temp, clone(movement));
      } catch (e) {
        const msg = e && e.message ? e.message : 'Movimiento inválido.';
        if (/está cerrado/.test(msg)) return fail(409, 'period_closed', msg);
        return fail(400, 'invalid_movement', msg);
      }
      nube.movements = temp.movements;
      nube.clients.set(clientId, rec);
      nube.postResults.push({ duplicate: false, clientId: clientId, seq: rec.seq });
      return ok({ ok: true, duplicate: false, movement: clone(rec) });
    }
    if (method === 'PUT' && pathname === '/ledger/meta') {
      if (!body || !Number.isInteger(body.baseRev) || body.baseRev < 0) {
        return fail(400, 'invalid_meta', 'baseRev inválido.');
      }
      const errPayload = normalizarPayload(body.payload);
      if (errPayload) return fail(400, 'invalid_meta', errPayload);
      const currentRev = nube.metaDoc ? nube.metaDoc.rev : 0;
      if (body.baseRev !== currentRev) {
        return fail(409, 'rev_conflict', 'La meta cambió: rev actual ' + currentRev + ', baseRev ' + body.baseRev + '.', {
          current: { rev: currentRev, payload: nube.metaDoc ? clone(nube.metaDoc.payload) : null }
        });
      }
      nube.metaDoc = { rev: currentRev + 1, payload: clone(body.payload) };
      return ok({ ok: true, rev: nube.metaDoc.rev, updatedAt: new Date().toISOString() });
    }
    if (method === 'POST' && pathname === '/ledger/bootstrap') {
      if (nube.metaDoc) return fail(409, 'already_initialized', 'La nube ya tiene libro.');
      if (!body || typeof body !== 'object') return fail(400, 'invalid_meta', 'Se espera {payload, movements}.');
      const errPayload = normalizarPayload(body.payload);
      if (errPayload) return fail(400, 'invalid_meta', errPayload);
      const movs = body.movements;
      if (!Array.isArray(movs)) return fail(400, 'invalid_chain', 'movements debe ser un array.');
      if (movs.length) {
        if (!serverEng.verifyChain(movs) || movs.some((m, i) => m.seq !== i + 1)) {
          return fail(400, 'invalid_chain', 'La cadena no verifica.');
        }
        const vistos = new Set();
        for (const m of movs) {
          const meta = m.meta || {};
          const vals = [meta.reversalOf];
          if (meta.case && typeof meta.case === 'object') vals.push(meta.case.reversalOf);
          for (const v of vals) {
            if (v === undefined || v === null) continue;
            if (!Number.isInteger(v) || v < 1) return fail(400, 'invalid_chain', 'reversalOf inválido.');
            if (vistos.has(v)) return fail(400, 'invalid_chain', 'reversa duplicada.');
            vistos.add(v);
          }
        }
      }
      nube.movements = clone(movs);
      nube.metaDoc = { rev: 1, payload: clone(body.payload) };
      nube.clients = new Map();
      return ok({ ok: true, seq: nube.movements.length, rev: 1 });
    }
    return fail(404, 'not_found', 'Ruta desconocida.');
  }

  nube.fetch = async function (url, init) {
    nube.active = (nube.active || 0) + 1;
    if (nube.active > (nube.maxActive || 0)) nube.maxActive = nube.active;
    try {
      if (nube.delayMs) await new Promise(r => setTimeout(r, nube.delayMs));
      const method = (init && init.method) || 'GET';
      const headers = (init && init.headers) || {};
      const u = new URL(String(url));
      const pathname = u.pathname.replace(/\/+$/, '') || '/';
      let body = null;
      if (init && init.body) {
        try { body = JSON.parse(init.body); } catch (e) { body = null; }
      }
      nube.requests.push({ method: method, path: pathname, url: String(url), body: clone(body), auth: headers.Authorization || headers.authorization || null });
      if (nube.offline) throw new Error('Failed to fetch');
      if (init && init.body && String(init.body).length > 256 * 1024) {
        const grande = { ok: false, error: 'payload_too_large', message: 'El cuerpo supera el máximo de 256 KB.' };
        return {
          ok: false, status: 413,
          json: async function () { return clone(grande); },
          text: async function () { return JSON.stringify(grande); }
        };
      }
      const res = ruta(method, pathname, u.searchParams, body, headers.Authorization || headers.authorization || null);
      if (nube.failNextPostAfterCommit && method === 'POST' && pathname === '/ledger/movement') {
        nube.failNextPostAfterCommit = false;
        // El Worker ya confirmó el alta; la respuesta se pierde en la red.
        throw new Error('Failed to fetch');
      }
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async function () { return clone(res.body); },
        text: async function () { return JSON.stringify(res.body); }
      };
    } finally {
      nube.active = Math.max(0, (nube.active || 1) - 1);
    }
  };

  return nube;
}

// ==================== Dispositivo (engine + sync aislados) ====================

function crearDispositivo(nube, options) {
  options = options || {};
  const eng = freshModule(enginePath);
  const sync = freshModule(syncPath);
  const store = options.store || crearAlmacen();
  let ledger = options.ledger || eng.createInitialState();
  if (options.token) store.setItem('ct_sync_token', options.token);
  const device = {
    eng: eng,
    sync: sync,
    store: store,
    nube: nube,
    statuses: [],
    onStatus: null,
    get ledger() { return ledger; },
    set ledger(v) { ledger = v; },
    init: function (extra) {
      if (extra && extra.token && !store.getItem('ct_sync_token')) store.setItem('ct_sync_token', extra.token);
      sync.init(Object.assign({
        engine: eng,
        getLedger: function () { return ledger; },
        setLedger: function (state) { ledger = state; },
        onStatus: function (info) { device.statuses.push(info); if (device.onStatus) device.onStatus(info); },
        storage: store,
        fetch: nube.fetch,
        debounceMs: 60000
      }, extra || {}));
      return device;
    },
    save: function () { eng.save(ledger, store); return device; },
    append: function (mv) {
      const rec = eng.appendMovement(ledger, mv);
      eng.save(ledger, store);
      return rec;
    }
  };
  return device;
}

function movContribution(amount, note, date) {
  return {
    date: date || '2026-01-15',
    type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: amount, rateAt: 1 },
    note: note || 'Aporte',
    meta: {}
  };
}
function movWithdrawal(amount, note, date) {
  return {
    date: date || '2026-01-16',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: amount, rateAt: 1 },
    note: note || 'Retiro',
    meta: {}
  };
}

/* Crea una nube con meta inicial (libro vacío) usando un dispositivo "PC" que
 * hace bootstrap. Devuelve { nube, pc }. */
async function nubeConMeta() {
  const nube = crearNube(TOKEN);
  const pc = crearDispositivo(nube, { token: TOKEN }).init();
  const res = await pc.sync.bootstrap();
  assert(res && res.ok, 'bootstrap inicial de la nube falló: ' + JSON.stringify(res));
  return { nube, pc };
}

const RATES_FIXTURE = {
  fixture: true, schema: 'consutasas/rates.v1',
  generatedAt: new Date().toISOString(),
  generatedAtCaracas: '2026-01-15T08:00:00-04:00',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
    PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
    COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
    CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 950 },
    MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 20 }
  },
  eurRef: { fixture: true, source: 'frankfurter', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 }
};

/* Entorno app completo en VM (engine + sync + app) con DOM/storage simulados y
 * fetch enrutable (sirve rates.json y delega la nube a `nube.fetch`). */
function crearEntornoApp(config) {
  config = config || {};
  const byId = new Map();
  const dynEls = [];
  const downloads = [];
  let recargas = 0;
  function makeEl(id) {
    const listeners = {};
    const attrs = {};
    let cls = '';
    const el = {
      id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
      disabled: false, checked: false, files: [], options: [], selectedIndex: 0, _html: '', nodeType: 1,
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v); },
      get className() { return cls; },
      set className(v) { cls = String(v); },
      classList: {
        toggle(c, force) {
          const on = force === undefined ? cls.split(/\s+/).indexOf(c) < 0 : force;
          const set = new Set(cls.split(/\s+/).filter(Boolean));
          if (on) set.add(c); else set.delete(c);
          cls = Array.from(set).join(' ');
          return on;
        },
        contains(c) { return cls.split(/\s+/).indexOf(c) >= 0; },
        add(c) { el.classList.toggle(c, true); },
        remove(c) { el.classList.toggle(c, false); }
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k] || null; },
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      removeEventListener() {},
      querySelectorAll() { return []; },
      appendChild() {}, remove() {}, click() {}, reset() {}, focus() {}, scrollIntoView() {},
      parentNode: null
    };
    el.__listeners = listeners;
    el.__attrs = attrs;
    return el;
  }
  const documentStub = {
    readyState: 'complete',
    getElementById(id) { if (!byId.has(id)) byId.set(id, makeEl(id)); return byId.get(id); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createElement(tag) { const e = makeEl('dyn-' + tag); dynEls.push(e); return e; },
    addEventListener() {},
    body: makeEl('body'),
    visibilityState: 'visible'
  };
  documentStub.body.appendChild = () => {};
  ['dialog-alertas', 'dialog-confirm', 'dialog-capital-wrap', 'dialog-confirm-op', 'dialog-pago-persona',
    'dialog-sync', 'dialog-token-tasas', 'dialog-reiniciar', 'modal-overlay']
    .forEach(id => { documentStub.getElementById(id).hidden = true; });

  const store = config.store || crearAlmacen();
  const ss = crearAlmacen();
  const sandbox = {
    document: documentStub,
    localStorage: store,
    sessionStorage: ss,
    location: { hostname: 'localhost', hash: '', reload: function () { recargas++; } },
    history: { replaceState() {} },
    setInterval: () => 0,
    setTimeout, clearTimeout,
    console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, parseFloat, parseInt, isNaN,
    URL: {
      createObjectURL: function (blob) { downloads.push(blob); return 'blob:x'; },
      revokeObjectURL: function () {}
    },
    URLSearchParams,
    Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
    FileReader: function () {
      const self = this;
      this.readAsText = function (file) {
        self.result = file && file._text != null ? file._text : '';
        if (typeof self.onload === 'function') self.onload();
      };
    },
    TextEncoder, crypto
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  sandbox.addEventListener = function () {};
  sandbox.fetch = function (url, init) {
    const u = String(url);
    if (config.nube && u.indexOf('consutasas-sync') >= 0) return config.nube.fetch(url, init);
    if (u.indexOf('/refresh') >= 0) {
      return Promise.resolve({
        ok: true, status: 200,
        json: async function () { return { ok: true, dispatched: true }; },
        text: async function () { return '{"ok":true}'; }
      });
    }
    if (u.indexOf('api.github.com') >= 0) {
      return Promise.resolve({ ok: false, status: 403, json: async function () { return {}; }, text: async function () { return ''; } });
    }
    const body = Object.assign({}, RATES_FIXTURE, { generatedAt: new Date().toISOString() });
    return Promise.resolve({
      ok: true, status: 200,
      json: async function () { return body; },
      text: async function () { return JSON.stringify(body); }
    });
  };

  vm.createContext(sandbox);
  vm.runInContext(engineSrc, sandbox, { filename: 'engine.js' });
  if (config.ledger) {
    sandbox.CTEngine.save(config.ledger, store);
  }
  if (config.keys) {
    Object.keys(config.keys).forEach(function (k) { store.setItem(k, config.keys[k]); });
  }
  if (!config.sinSync) vm.runInContext(syncSrc, sandbox, { filename: 'sync.js' });
  vm.runInContext(appSrc, sandbox, { filename: 'app.js' });

  function fire(id, type, ev) {
    const handlers = (byId.get(id).__listeners || {})[type] || [];
    handlers.forEach(fn => fn(ev || { target: byId.get(id) }));
  }
  return {
    sandbox: sandbox,
    store: store,
    el: id => documentStub.getElementById(id),
    fire: fire,
    getToast: () => dynEls.filter(e => e.id === 'toast')[0] || null,
    downloads: downloads,
    recargas: () => recargas
  };
}

// ==================== Suite ====================

(async () => {
  // ============================================================
  console.log('\n[1] Estáticos: index.html, build.sh y contrato de UI');
  check('index.html carga engine.js → sync.js → app.js (orden correcto)',
    indexSrc.indexOf('assets/engine.js') > 0 &&
    indexSrc.indexOf('assets/sync.js') > indexSrc.indexOf('assets/engine.js') &&
    indexSrc.indexOf('assets/app.js') > indexSrc.indexOf('assets/sync.js'));
  check('index.html CSP connect-src incluye el Worker de sincronización',
    /connect-src[^"]*https:\/\/consutasas-sync\.secrfinanzas\.workers\.dev/.test(indexSrc));
  check('index.html tiene badge Nube en la cabecera y modal #dialog-sync fuera de <main>',
    /id="badge-sync"/.test(indexSrc) &&
    indexSrc.indexOf('id="dialog-sync"') > indexSrc.indexOf('</main>') &&
    /id="sync-token"[^>]*type="password"/.test(indexSrc));
  check('index.html modal Nube tiene los botones pedidos',
    /id="sync-ahora"/.test(indexSrc) && /Sincronizar ahora/.test(indexSrc) &&
    /id="sync-subir"/.test(indexSrc) && /Subir libro de este dispositivo/.test(indexSrc) &&
    /id="sync-bajar"/.test(indexSrc) && /Traer libro/.test(indexSrc) &&
    /id="sync-respaldo"/.test(indexSrc) && /Crear respaldo JSON/.test(indexSrc) &&
    /id="sync-desvincular"/.test(indexSrc) && /Desvincular este dispositivo/.test(indexSrc) &&
    /id="sync-divergencia"/.test(indexSrc) &&
    /id="sync-divergencia-reemplazar"[^>]*>Reemplazar mi libro por el de la nube</.test(indexSrc) &&
    /id="sync-divergencia-desvincular"/.test(indexSrc) &&
    /id="sync-conflicto-adoptar"/.test(indexSrc) && /id="sync-conflicto-sobrescribir"/.test(indexSrc));
  check('app.js rastrea local_divergent, Descartar pendiente y conserva el botón de desvincular',
    /local_divergent/.test(appSrc) && /Descartar pendiente/.test(appSrc) &&
    /data-sync-discard/.test(appSrc) && /sync-divergencia-reemplazar/.test(appSrc) &&
    /sync-desvincular/.test(appSrc) &&
    !/loc\.hash\s*=\s*newHash/.test(syncSrc));
  check('app.js deshabilita los botones de conflicto mientras hay sync en curso', /adoptarBtn\.disabled = ocupado/.test(appSrc) && /sobrescribirBtn\.disabled = ocupado/.test(appSrc));
  check('reiniciarLibro documenta que desvincula y tiene fallback de borrado directo de ct_sync_token sin CTSync',
    !/dispositivo sigue vinculado/.test(appSrc) &&
    /barrido genérico NO borra ct_sync_token/.test(appSrc) &&
    /if \(sync\) \{[\s\S]{0,400}else if \(teniaToken && typeof localStorage !== 'undefined'\)/.test(appSrc));
  check('index.html modal Nube explica cómo vincular el teléfono (token)',
    /sync-ayuda/.test(indexSrc) && /#sync=/.test(indexSrc) && /token/.test(indexSrc));
  check('index.html modal de reinicio avisa que el dispositivo queda desvinculado y la nube conserva su copia',
    /desvinculado de la nube/.test(indexSrc) && /conserva su copia/.test(indexSrc));
  check('index.html modal de token de tasas tiene título, pasos exactos y botón de reintento',
    /El token de tasas necesita renovarse/.test(indexSrc) &&
    /Fine-grained tokens/.test(indexSrc) && /afvelis\/consutasas/.test(indexSrc) &&
    /Actions: Read and write/.test(indexSrc) &&
    /consutasas-rates-test/.test(indexSrc) && /Variables and Secrets/.test(indexSrc) &&
    /GH_TOKEN/.test(indexSrc) &&
    /id="btn-token-tasas-reintentar"[^>]*>Ya lo actualicé, reintentar</.test(indexSrc));
  check('build.sh copia sync.js a dist/assets (sin minificar) y conserva su <script>',
    /cp assets\/engine\.js assets\/sync\.js assets\/tasas\.js dist\/assets\//.test(buildSrc) &&
    /sed[^\n]*index\.html > dist\/index\.html/.test(buildSrc) &&
    !/sync\.js.*min/.test(buildSrc));

  // ============================================================
  console.log('\n[2] Hash del cliente idéntico al del Worker (fixture fijo)');
  await caso('appendMovement produce el hash esperado del Worker y la nube asigna el mismo', async () => {
    const esperado = '925b917a34e34207bf1c7f39158ceecde1f6b804b5a6d024f86b06f2b9c5540c';
    const fixture = {
      date: '2026-01-15', type: 'transfer',
      in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
      out: { account: 'binance', currency: 'USD', amount: 95, rateAt: 1 },
      note: 'Transferencia de prueba ñ 😀',
      meta: { ambito: 'negocio' }
    };
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    const local = d.append(fixture);
    assert(local.hash === esperado, 'hash local=' + local.hash + ' esperado=' + esperado);
    const remoto = nube.agregarMovimiento(fixture);
    assert(remoto.hash === esperado, 'hash nube=' + remoto.hash + ' esperado=' + esperado);
    assert(local.prevHash === 'GENESIS' && remoto.prevHash === 'GENESIS', 'prevHash inicial');
  });

  // ============================================================
  console.log('\n[3] Token: sin token cero requests, #sync= se guarda y se limpia, 401 unauthorized');
  await caso('sin token: estado unconfigured, sin requests y sin encolar mutaciones', async () => {
    const nube = crearNube(TOKEN);
    const d = crearDispositivo(nube).init();
    d.append(movContribution(5, 'sin token'));
    const info = await d.sync.syncNow();
    assert(info.status === 'unconfigured', 'status=' + info.status);
    assert(nube.requests.length === 0, 'requests=' + nube.requests.length);
    assert(d.sync.peekQueue().length === 0, 'queue=' + d.sync.peekQueue().length);
    assert(d.eng.verifyChain(d.ledger.movements), 'libro local válido');
  });

  await caso('#sync=<token> se guarda en ct_sync_token y se limpia del hash con history.replaceState', async () => {
    const nube = crearNube(TOKEN);
    const urls = [];
    globalThis.location = { hash: '#sync=' + encodeURIComponent(TOKEN) + '&tab=cuentas', pathname: '/app/', search: '?x=1' };
    globalThis.history = {
      replaceState: function (st, title, url) {
        urls.push(url);
        globalThis.location.hash = url.indexOf('#') >= 0 ? url.slice(url.indexOf('#')) : '';
      }
    };
    try {
      const d = crearDispositivo(nube);
      d.init();
      assert(d.store.getItem('ct_sync_token') === TOKEN, 'token guardado=' + d.store.getItem('ct_sync_token'));
      assert(urls.length === 1 && /^\/app\/\?x=1#tab=cuentas$/.test(urls[0]), 'replaceState url=' + JSON.stringify(urls));
      assert(globalThis.location.hash === '#tab=cuentas', 'hash final=' + globalThis.location.hash);
      assert(!/sync=/.test(urls[0]), 'sync= quedó en la URL');
      assert(d.sync.status().tokenSet === true, 'tokenSet falso');
    } finally {
      delete globalThis.location;
      delete globalThis.history;
    }
  });

  await caso('401 de la nube → estado unauthorized con motivo', async () => {
    const nube = crearNube(TOKEN);
    const d = crearDispositivo(nube, { token: 'token_incorrecto' }).init();
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'unauthorized', 'status=' + info.status);
    assert(info.lastErrorCode === 'unauthorized', 'code=' + info.lastErrorCode);
    assert(nube.requests.length >= 1 && nube.requests[0].auth === 'Bearer token_incorrecto', 'auth enviada');
  });

  // ============================================================
  console.log('\n[4] Cola offline: 2 movimientos → pendientes y empuje en orden');
  await caso('offline registra 2 en cola (libro local válido) y al volver la red se confirman en orden', async () => {
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow(); // estado al día con la nube vacía (meta rev1)
    assert(d.sync.status().lastRev === 1, 'lastRev inicial=' + d.sync.status().lastRev);

    nube.offline = true;
    d.append(movContribution(10, 'Offline 1'));
    d.append(movContribution(20, 'Offline 2'));
    const q = d.sync.peekQueue();
    assert(q.length === 2, 'queue=' + q.length);
    assert(q[0].input.note === 'Offline 1' && q[1].input.note === 'Offline 2', 'orden de la cola');
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena local válida con pendientes');
    assert(d.ledger.movements.length === 2, 'libro local con 2 movimientos');

    await d.sync.syncNow();
    assert(d.sync.status().status === 'offline', 'status offline=' + d.sync.status().status);
    assert(d.sync.peekQueue().length === 2, 'la cola se mantiene offline');

    nube.offline = false;
    const requestsAntes = nube.requests.length;
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'idle', 'status final=' + info.status);
    assert(info.pending === 0, 'pending=' + info.pending);
    assert(nube.movements.length === 2, 'nube movimientos=' + nube.movements.length);
    assert(d.ledger.movements.length === 2, 'libro local=' + d.ledger.movements.length);
    assert(d.eng.verifyChain(d.ledger.movements) && d.eng.verifyChain(nube.movements), 'cadenas válidas');
    assert(d.ledger.movements[0].hash === nube.movements[0].hash &&
      d.ledger.movements[1].hash === nube.movements[1].hash, 'hashes cliente === nube');
    const posts = nube.requests.slice(requestsAntes).filter(r => r.method === 'POST' && r.path === '/ledger/movement');
    assert(posts.length === 2, 'POSTs=' + posts.length);
    assert(posts[0].body.movement.note === 'Offline 1' && posts[1].body.movement.note === 'Offline 2', 'POSTs en orden FIFO');
    assert(posts[0].body.clientId === q[0].clientId && posts[1].body.clientId === q[1].clientId, 'clientId estable');
  });

  // ============================================================
  console.log('\n[5] Pull incremental: PC primero, teléfono después, hashes iguales al server');
  await caso('pendiente local + 3 remotos → orden PC→teléfono, verifyChain OK y hashes idénticos', async () => {
    const { nube, pc } = await nubeConMeta();
    // PC sube 2 movimientos
    pc.append(movContribution(100, 'PC 1'));
    pc.append(movContribution(101, 'PC 2'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 2, 'nube base=' + nube.movements.length);

    const tel = crearDispositivo(nube, { token: TOKEN }).init();
    await tel.sync.syncNow();
    assert(tel.ledger.movements.length === 2 && tel.sync.status().lastSeq === 2, 'teléfono sincronizado base');

    // Teléfono sin red registra 1 pendiente
    nube.offline = true;
    tel.append(movContribution(777, 'Teléfono pendiente'));
    assert(tel.sync.peekQueue().length === 1, 'pendiente del teléfono');
    assert(tel.ledger.movements.length === 3, 'libro tentativo del teléfono=3');
    nube.offline = false;

    // La PC (otro dispositivo) agrega 3 movimientos más a la nube
    pc.append(movContribution(201, 'PC 3'));
    pc.append(movContribution(202, 'PC 4'));
    pc.append(movContribution(203, 'PC 5'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 5, 'nube con 5=' + nube.movements.length);
    const remotos = clone(nube.movements.slice(2, 5));

    const reqAntes = nube.requests.length;
    await tel.sync.syncNow();
    const info = tel.sync.status();
    assert(info.status === 'idle', 'status teléfono=' + info.status);
    assert(info.pending === 0, 'pending=' + info.pending);
    assert(nube.movements.length === 6, 'nube con 6=' + nube.movements.length);
    assert(tel.ledger.movements.length === 6, 'libro teléfono=6');
    assert(tel.eng.verifyChain(tel.ledger.movements), 'verifyChain teléfono');
    for (let i = 0; i < remotos.length; i++) {
      const local = tel.ledger.movements[2 + i];
      assert(local.seq === remotos[i].seq && local.hash === remotos[i].hash,
        'movimiento remoto #' + (2 + i + 1) + ' hash distinto: ' + local.hash + ' vs ' + remotos[i].hash);
      assert(local.note === remotos[i].note, 'nota remota distinta');
    }
    assert(tel.ledger.movements[5].note === 'Teléfono pendiente', 'pendiente quedó al final');
    assert(tel.ledger.movements[5].hash === nube.movements[5].hash, 'hash final teléfono === nube');
    const reqTel = nube.requests.slice(reqAntes);
    assert(reqTel.some(r => r.method === 'GET' && /since=2\b/.test(r.url)), 'pull incremental desde since=2');
    assert(reqTel.filter(r => r.method === 'POST' && r.path === '/ledger/movement').length === 1, 'un solo POST');
  });

  // ============================================================
  console.log('\n[6] Reversa offline con refHash/refClientId y seq definitivo');
  await caso('reversa de un pendiente resuelve el seq definitivo y el note REVERSA #N', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(10, 'M1'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 1, 'nube base=1');

    const tel = crearDispositivo(nube, { token: TOKEN }).init();
    await tel.sync.syncNow();
    assert(tel.ledger.movements.length === 1, 'teléfono base=1');

    // Offline: aporte pendiente A (tentativo local #2) y su reversa (tentativo #3)
    nube.offline = true;
    const A = tel.append(movContribution(20, 'Aporte pendiente'));
    assert(A.seq === 2, 'A tentativo seq=2, got ' + A.seq);
    const rev = tel.append({
      date: '2026-01-17', type: 'withdrawal',
      out: { account: 'zelle', currency: 'USD', amount: 20, rateAt: 1 },
      note: 'REVERSA #2: Aporte pendiente',
      meta: { reversalOf: 2 }
    });
    assert(rev.seq === 3, 'reversa tentativa seq=3, got ' + rev.seq);
    const q = tel.sync.peekQueue();
    assert(q.length === 2, 'cola=2');
    assert(q[0].localHash === A.hash, 'localHash del pendiente');
    assert(q[1].refHash === A.hash, 'refHash de la reversa=' + q[1].refHash);
    assert(q[1].refClientId === q[0].clientId, 'refClientId de la reversa');

    // Mientras el teléfono está offline, la PC publica 2 movimientos (seq 2 y 3)
    nube.offline = false;
    pc.append(movContribution(201, 'Remoto 2'));
    pc.append(movContribution(202, 'Remoto 3'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 3, 'nube con 3=' + nube.movements.length);

    await tel.sync.syncNow();
    const info = tel.sync.status();
    assert(info.status === 'idle', 'status=' + info.status + ' err=' + info.lastError);
    assert(info.pending === 0, 'pending=' + info.pending);
    assert(nube.movements.length === 5, 'nube con 5=' + nube.movements.length);
    const Arem = nube.movements[3];
    const revRem = nube.movements[4];
    assert(Arem.note === 'Aporte pendiente' && Arem.seq === 4, 'A remoto seq=' + Arem.seq);
    assert(revRem.seq === 5 && revRem.meta && revRem.meta.reversalOf === 4,
      'reversa remota meta.reversalOf=' + JSON.stringify(revRem.meta));
    assert(/^REVERSA #4/.test(revRem.note || ''), 'note remoto=' + revRem.note);
    assert(tel.ledger.movements.length === 5 && tel.eng.verifyChain(tel.ledger.movements), 'libro teléfono válido');
    assert(tel.ledger.movements[4].hash === revRem.hash, 'hash final teléfono === nube');
  });

  await caso('reversa offline de un movimiento ya confirmado guarda refHash y se empuja bien', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(10, 'M1 confirmado'));
    await pc.sync.syncNow();
    const tel = crearDispositivo(nube, { token: TOKEN }).init();
    await tel.sync.syncNow();

    nube.offline = true;
    tel.append({
      date: '2026-01-18', type: 'withdrawal',
      out: { account: 'zelle', currency: 'USD', amount: 10, rateAt: 1 },
      note: 'REVERSA #1: M1 confirmado',
      meta: { reversalOf: 1 }
    });
    const q = tel.sync.peekQueue();
    assert(q.length === 1, 'cola=1');
    assert(q[0].refHash === nube.movements[0].hash, 'refHash del confirmado');
    assert(!q[0].refClientId, 'no debe tener refClientId');
    nube.offline = false;
    await tel.sync.syncNow();
    assert(nube.movements.length === 2, 'nube con 2');
    const r = nube.movements[1];
    assert(r.meta.reversalOf === 1 && /^REVERSA #1/.test(r.note), 'reversa confirmada');
    assert(tel.eng.verifyChain(tel.ledger.movements), 'cadena teléfono válida');
  });

  // ============================================================
  console.log('\n[7] Idempotencia: fallo de red tras POST exitoso → mismo clientId → duplicate');
  await caso('reintento con el mismo clientId devuelve duplicate y no duplica el libro', async () => {
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.append(movContribution(42, 'Idempotente'));
    const q = d.sync.peekQueue();
    assert(q.length === 1, 'cola=1');
    const cid = q[0].clientId;

    nube.failNextPostAfterCommit = true;
    await d.sync.syncNow();
    assert(nube.movements.length === 1, 'la nube sí guardó el movimiento=' + nube.movements.length);
    assert(d.sync.peekQueue().length === 1, 'el pendiente sigue en la cola');
    const primerPost = nube.requests.filter(r => r.method === 'POST' && r.path === '/ledger/movement');
    assert(primerPost.length === 1 && primerPost[0].body.clientId === cid, 'primer POST con clientId');

    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'idle', 'status=' + info.status + ' err=' + info.lastError);
    assert(nube.movements.length === 1, 'la nube no duplicó: ' + nube.movements.length);
    assert(d.ledger.movements.length === 1, 'libro local=' + d.ledger.movements.length);
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena local válida');
    const posts = nube.requests.filter(r => r.method === 'POST' && r.path === '/ledger/movement');
    assert(posts.length === 2 && posts[1].body.clientId === cid, 'reintento con el mismo clientId');
    assert(nube.postResults.some(r => r.duplicate === true), 'el server respondió duplicate:true');
  });

  // ============================================================
  console.log('\n[8] Continuidad rota / cadena local no prefijo → local_divergent (no pisa) y reemplazo explícito');
  await caso('cadena remota distinta en el mismo tramo → local_divergent y downloadAll reemplaza', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(1, 'Viejo 1'));
    pc.append(movContribution(2, 'Viejo 2'));
    await pc.sync.syncNow();
    const tel = crearDispositivo(nube, { token: TOKEN }).init();
    await tel.sync.syncNow();
    assert(tel.sync.status().lastSeq === 2, 'teléfono con 2 viejos');
    const viejosHashes = tel.ledger.movements.map(m => m.hash);

    // La nube se reinicia y se bootstrapea otro libro (3 movimientos distintos)
    nube.reiniciarNube();
    const otra = crearDispositivo(nube);
    otra.append(movContribution(11, 'Nuevo 1'));
    otra.append(movContribution(12, 'Nuevo 2'));
    otra.append(movContribution(13, 'Nuevo 3'));
    otra.store.setItem('ct_sync_token', TOKEN);
    otra.init();
    const boot = await otra.sync.bootstrap();
    assert(boot && boot.ok, 'bootstrap de la otra PC');
    const nuevos = clone(nube.movements);

    const reqAntes = nube.requests.length;
    await tel.sync.syncNow();
    const info = tel.sync.status();
    assert(info.status === 'local_divergent', 'status=' + info.status + ' err=' + info.lastError);
    assert(info.localDivergent && /no coincide con el de la nube/.test(info.localDivergent.reason || ''), 'motivo=' + JSON.stringify(info.localDivergent));
    assert(tel.ledger.movements.length === 2 &&
      tel.ledger.movements[0].hash === viejosHashes[0] && tel.ledger.movements[1].hash === viejosHashes[1],
      'el libro local quedó intacto');
    assert(tel.eng.verifyChain(tel.ledger.movements), 'cadena local intacta');
    assert(info.lastSeq === 2 && info.lastHash === viejosHashes[1], 'estado local sin pisar');
    const gets = nube.requests.slice(reqAntes).filter(r => r.method === 'GET' && r.path === '/ledger');
    assert(gets.length >= 2 && /since=0\b/.test(gets[1].url), 'se pidió full pull since=0');

    // Recién con acción explícita (downloadAll) se reemplaza el libro local
    const dl = await tel.sync.downloadAll();
    assert(dl && dl.ok, 'downloadAll=' + JSON.stringify(dl));
    assert(tel.ledger.movements.length === 3, 'libro reemplazado=3, got ' + tel.ledger.movements.length);
    assert(tel.eng.verifyChain(tel.ledger.movements), 'cadena tras reemplazo');
    for (let i = 0; i < 3; i++) {
      assert(tel.ledger.movements[i].hash === nuevos[i].hash, 'hash #' + (i + 1) + ' distinto');
      assert(tel.ledger.movements[i].note === nuevos[i].note, 'nota #' + (i + 1) + ' distinta');
    }
    const post = tel.sync.status();
    assert(post.status === 'idle' && post.localDivergent === null, 'estado tras reemplazo');
    assert(post.lastSeq === 3 && post.lastHash === nuevos[2].hash, 'estado actualizado tras reemplazo');
  });

  // ============================================================
  console.log('\n[9] Meta: adopción de rev, conflicto por meta_dirty y rev_conflict');
  await caso('meta: adopción de rev remota; meta_dirty + rev nueva → conflict; resolver adoptar/sobrescribir', async () => {
    const { nube, pc } = await nubeConMeta();
    const tel = crearDispositivo(nube, { token: TOKEN }).init();
    await pc.sync.syncNow();
    await tel.sync.syncNow();
    assert(pc.sync.status().lastRev === 1 && tel.sync.status().lastRev === 1, 'rev inicial 1');

    // PC agrega una cuenta y publica rev 2
    pc.ledger.accounts.push({ id: 'nube-banco', name: 'Banco Nube', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    assert(pc.sync.metaDirty() === true, 'PC meta_dirty tras save');
    await pc.sync.syncNow();
    assert(pc.sync.status().lastRev === 2, 'PC rev=' + pc.sync.status().lastRev);
    assert(nube.metaDoc && nube.metaDoc.rev === 2, 'nube rev=2');
    assert(pc.sync.metaDirty() === false, 'PC meta_dirty limpio');

    // Teléfono (sin cambios locales) adopta la rev remota
    await tel.sync.syncNow();
    assert(tel.sync.status().lastRev === 2, 'tel rev=' + tel.sync.status().lastRev);
    assert(tel.ledger.accounts.some(a => a.id === 'nube-banco'), 'tel adoptó cuenta remota');
    assert(tel.sync.metaDirty() === false, 'tel meta_dirty false');

    // PC publica rev 3 (agrega nube-dos); teléfono cambia meta local (local-x) → conflict
    pc.ledger.accounts.push({ id: 'nube-dos', name: 'Banco Dos', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    assert(tel.sync.status().lastRev === 2, 'tel sigue en rev2');
    tel.ledger.accounts.push({ id: 'local-x', name: 'Local X', currency: 'USD', country: null, kind: 'bank' });
    tel.save();
    assert(tel.sync.metaDirty() === true, 'tel meta_dirty true');
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 3, 'nube rev=3');
    const putsAntesTel = nube.requests.filter(r => r.method === 'PUT' && r.path === '/ledger/meta').length;
    await tel.sync.syncNow();
    const conflictInfo = tel.sync.status();
    assert(conflictInfo.status === 'conflict', 'status conflict=' + conflictInfo.status);
    assert(conflictInfo.conflict && conflictInfo.conflict.rev === 3, 'conflict.rev=' + JSON.stringify(conflictInfo.conflict && conflictInfo.conflict.rev));
    assert(tel.ledger.accounts.some(a => a.id === 'local-x') && !tel.ledger.accounts.some(a => a.id === 'nube-dos'),
      'el teléfono no pisó su meta local ni adoptó la remota en conflict');
    assert(nube.requests.filter(r => r.method === 'PUT' && r.path === '/ledger/meta').length === putsAntesTel,
      'no se envió PUT durante el conflict');

    // Resolver adoptando la remota
    const ad = await tel.sync.resolveConflictAdoptRemote();
    assert(ad && ad.ok === true, 'adopt ok=' + JSON.stringify(ad));
    assert(tel.sync.status().lastRev === 3, 'tel rev tras adoptar=' + tel.sync.status().lastRev);
    assert(tel.ledger.accounts.some(a => a.id === 'nube-dos') && !tel.ledger.accounts.some(a => a.id === 'local-x'),
      'tel adoptó nube-dos y descartó local-x');
    assert(tel.sync.status().status === 'idle' && tel.sync.metaDirty() === false, 'tel limpio tras adoptar');

    // rev_conflict real en PUT: tel cambia local (local-y), PC publica rev4, tel empuja meta con baseRev vieja
    tel.ledger.accounts.push({ id: 'local-y', name: 'Local Y', currency: 'USD', country: null, kind: 'bank' });
    tel.save();
    pc.ledger.accounts.push({ id: 'nube-cuatro', name: 'Banco Cuatro', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 4, 'nube rev=4');
    const pushMetaRes = await tel.sync.pushMeta();
    assert(pushMetaRes && pushMetaRes.error === 'rev_conflict', 'pushMeta error=' + JSON.stringify(pushMetaRes));
    assert(tel.sync.status().status === 'conflict' && tel.sync.status().conflict.rev === 4, 'conflict rev4');
    assert(nube.metaDoc.rev === 4 && nube.metaDoc.payload.accounts.some(a => a.id === 'nube-cuatro') &&
      !nube.metaDoc.payload.accounts.some(a => a.id === 'local-y'), 'la nube NO fue pisada por el rev_conflict');
    assert(tel.ledger.accounts.some(a => a.id === 'local-y'), 'tel conserva su cambio local');

    // Resolver sobrescribiendo con baseRev = current.rev (4)
    const ow = await tel.sync.resolveConflictOverwriteLocal();
    assert(ow && ow.ok === true, 'overwrite ok=' + JSON.stringify(ow));
    assert(nube.metaDoc.rev === 5, 'nube rev=5 tras sobrescribir, got ' + nube.metaDoc.rev);
    assert(nube.metaDoc.payload.accounts.some(a => a.id === 'local-y'), 'la nube ahora tiene local-y');
    assert(tel.sync.status().status === 'idle' && tel.sync.metaDirty() === false && tel.sync.status().conflict === null,
      'tel limpio tras sobrescribir');
  });

  // ============================================================
  console.log('\n[9b] Rechazo del Worker (period_closed) y bootstrap/downloadAll');
  await caso('period_closed deja el pendiente con el motivo real y no rompe el libro local', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.ledger.periods['2026-01'] = { closedAt: new Date().toISOString() };
    pc.save();
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 2 && nube.metaDoc.payload.periods['2026-01'].closedAt, 'nube con 2026-01 cerrado');

    const d = crearDispositivo(nube, { token: TOKEN });
    // Estado ya al día en rev 2 para que el pull no adopte el periodo cerrado:
    // el rechazo debe venir del Worker en el POST.
    d.store.setItem('ct_sync_state', JSON.stringify({
      lastSeq: 0, lastHash: 'GENESIS', lastRev: 2, lastSyncAt: null,
      lastError: null, lastErrorCode: null, status: 'idle', conflict: null, remoteEmpty: false
    }));
    d.init();
    d.append(movContribution(9, 'Mes cerrado', '2026-01-20'));
    assert(d.sync.peekQueue().length === 1, 'pendiente encolado');
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'error', 'status=' + info.status);
    assert(info.lastErrorCode === 'period_closed', 'code=' + info.lastErrorCode);
    assert(/cerrado/.test(info.lastError || ''), 'motivo=' + info.lastError);
    const q = d.sync.peekQueue();
    assert(q.length === 1 && /cerrado/.test(q[0].lastError || ''), 'pendiente marcado con lastError');
    assert(nube.movements.length === 0, 'el Worker no agregó el movimiento');
    assert(d.eng.verifyChain(d.ledger.movements), 'libro local sigue válido');
  });

  await caso('bootstrap sube el libro local; already_initialized no pisa; downloadAll trae el libro', async () => {
    const nube = crearNube(TOKEN);
    const pc = crearDispositivo(nube);
    pc.append(movContribution(5, 'Libro PC 1'));
    pc.append(movContribution(6, 'Libro PC 2'));
    pc.store.setItem('ct_sync_token', TOKEN);
    pc.init();
    const boot = await pc.sync.bootstrap();
    assert(boot && boot.ok && boot.seq === 2 && boot.rev === 1, 'bootstrap=' + JSON.stringify(boot));
    assert(nube.movements.length === 2 && nube.movements[0].note === 'Libro PC 1', 'libro subido');
    assert(pc.sync.peekQueue().length === 0, 'cola limpia tras bootstrap');

    const tel = crearDispositivo(nube);
    tel.append(movContribution(99, 'Libro tel'));
    tel.store.setItem('ct_sync_token', TOKEN);
    tel.init();
    const boot2 = await tel.sync.bootstrap();
    assert(boot2 && boot2.ok === false && boot2.error === 'already_initialized',
      'already_initialized=' + JSON.stringify(boot2));
    assert(nube.movements.length === 2, 'la nube del ganador quedó intacta');

    const nuevo = crearDispositivo(nube, { token: TOKEN }).init();
    const dl = await nuevo.sync.downloadAll();
    assert(dl && dl.ok && dl.movements === 2, 'downloadAll=' + JSON.stringify(dl));
    assert(nuevo.ledger.movements.length === 2 && nuevo.eng.verifyChain(nuevo.ledger.movements), 'libro local traído');
    assert(nuevo.ledger.movements[0].hash === nube.movements[0].hash &&
      nuevo.ledger.movements[1].hash === nube.movements[1].hash, 'hashes traídos');
    const info = nuevo.sync.status();
    assert(info.lastSeq === 2 && info.lastRev === 1 && info.status === 'idle',
      'estado tras downloadAll=' + JSON.stringify({ seq: info.lastSeq, rev: info.lastRev, status: info.status }));
  });

  // ============================================================
  console.log('\n[9c] P0: divergencia local no pisa el libro; nube vacía sigue ofreciendo Subir libro');
  await caso('(a) libro local con movimientos + nube poblada + token nuevo → local_divergent y libro intacto', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(50, 'Nube 1'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 1, 'nube poblada con 1');

    const d = crearDispositivo(nube);
    d.append(movContribution(7, 'Local 1'));
    d.append(movContribution(8, 'Local 2'));
    const hashesLocales = d.ledger.movements.map(m => m.hash);
    d.store.setItem('ct_sync_token', TOKEN);
    d.init();
    const reqAntes = nube.requests.length;
    const info = await d.sync.syncNow();
    assert(info.status === 'local_divergent', 'status=' + info.status + ' err=' + info.lastError);
    assert(info.localDivergent && /no coincide con el de la nube/.test(info.localDivergent.reason || ''), 'motivo=' + JSON.stringify(info.localDivergent));
    assert(info.localDivergent.localMovements === 2 && info.localDivergent.remoteSeq === 1,
      'detalle=' + JSON.stringify(info.localDivergent));
    assert(d.ledger.movements.length === 2 &&
      d.ledger.movements[0].hash === hashesLocales[0] && d.ledger.movements[1].hash === hashesLocales[1],
      'libro local intacto');
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena local válida');
    const reqNuevas = nube.requests.slice(reqAntes);
    assert(reqNuevas.length > 0 && reqNuevas.every(r => r.method === 'GET'),
      'solo GET, sin escribir en la nube: ' + JSON.stringify(reqNuevas.map(r => r.method + ' ' + r.path)));
    assert(nube.movements.length === 1 && nube.metaDoc.rev === 1, 'nube sin cambios');
  });

  await caso('(b) nube vacía + libro local con movimientos → remoteEmpty y libro intacto (Subir libro habilitado)', async () => {
    const nube = crearNube(TOKEN);
    const d = crearDispositivo(nube);
    d.append(movContribution(7, 'Local 1'));
    d.append(movContribution(8, 'Local 2'));
    const hashesLocales = d.ledger.movements.map(m => m.hash);
    d.store.setItem('ct_sync_token', TOKEN);
    d.init();
    const info = await d.sync.syncNow();
    assert(info.status !== 'local_divergent', 'no debe ser local_divergent: ' + info.status);
    assert(info.localDivergent === null, 'localDivergent debe ser null');
    assert(info.remoteEmpty === true, 'remoteEmpty=' + info.remoteEmpty);
    assert(d.ledger.movements.length === 2 &&
      d.ledger.movements[0].hash === hashesLocales[0] && d.ledger.movements[1].hash === hashesLocales[1],
      'libro local intacto');
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena local válida');
    assert(nube.movements.length === 0 && !nube.metaDoc, 'nube sigue vacía');
    assert(nube.requests.every(r => r.method === 'GET'), 'sin escrituras mientras la nube está vacía');
  });

  // ============================================================
  console.log('\n[9d] P2: mutex de operaciones, paginación >500, 413, busy y Descartar pendiente');
  await caso('P2.2: pull/pushMeta/syncNow concurrentes no se solapan (máx. 1 request activo)', async () => {
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.ledger.accounts.push({ id: 'mutex-acc', name: 'Mutex', currency: 'USD', country: null, kind: 'bank' });
    d.save();
    assert(d.sync.metaDirty() === true, 'meta_dirty=true');
    nube.delayMs = 10;
    nube.maxActive = 0;
    nube.active = 0;
    const p1 = d.sync.syncNow();
    const p2 = d.sync.pull();
    const p3 = d.sync.pushMeta();
    await Promise.all([p1, p2, p3]);
    nube.delayMs = 0;
    assert(nube.maxActive === 1, 'requests solapados: maxActive=' + nube.maxActive);
    const info = d.sync.status();
    assert(info.status !== 'error' && info.status !== 'conflict', 'estado tras concurrencia=' + info.status + ' ' + info.lastError);
    assert(nube.metaDoc.rev === 2, 'meta publicada una sola vez, rev=' + nube.metaDoc.rev);
  });

  await caso('P2.5: paginación >500 movimientos con hasMore/nextSince', async () => {
    const { nube } = await nubeConMeta();
    nube.generarCadena(501);
    assert(nube.movements.length === 501, 'nube con 501');
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'idle', 'status=' + info.status + ' err=' + info.lastError);
    assert(d.ledger.movements.length === 501, 'libro con 501=' + d.ledger.movements.length);
    assert(info.lastSeq === 501 && info.lastHash === nube.movements[500].hash, 'estado final');
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena de 501 válida');
    const gets = nube.requests.filter(r => r.method === 'GET' && r.path === '/ledger');
    assert(gets.length === 2, 'GETs=' + gets.length);
    assert(/since=0\b/.test(gets[0].url) && /since=500\b/.test(gets[1].url),
      'urls=' + gets.map(g => g.url).join(' | '));
  });

  await caso('P2.5: 413 payload_too_large deja el pendiente rechazado con el motivo', async () => {
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    const grande = movContribution(10, 'Gigante');
    grande.note = new Array(300 * 1024 + 1).join('x');
    d.append(grande);
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'error', 'status=' + info.status);
    assert(info.lastErrorCode === 'payload_too_large', 'code=' + info.lastErrorCode);
    const q = d.sync.peekQueue();
    assert(q.length === 1 && q[0].lastErrorCode === 'payload_too_large', 'item marcado');
    assert(nube.movements.length === 0, 'no se agregó en la nube');
    assert(d.eng.verifyChain(d.ledger.movements), 'libro local sigue válido');
  });

  await caso('P2.5: 409 busy se reintenta y luego confirma el movimiento', async () => {
    const { nube } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.append(movContribution(15, 'Busy'));
    nube.forzarBusy = true;
    await d.sync.syncNow();
    let info = d.sync.status();
    assert(info.status === 'error' && info.lastErrorCode === 'busy', 'tras busy: ' + info.status + '/' + info.lastErrorCode);
    assert(d.sync.peekQueue().length === 1, 'pendiente se mantiene');
    assert(nube.movements.length === 0, 'todavía no entró');
    await d.sync.syncNow();
    info = d.sync.status();
    assert(info.status === 'idle' && info.pending === 0, 'tras reintento: ' + info.status + '/' + info.pending);
    assert(nube.movements.length === 1 && d.ledger.movements.length === 1, 'confirmado una vez');
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena válida');
  });

  await caso('P2.4: Descartar pendiente rechazado libera la cola FIFO y quita el movimiento del libro local', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.ledger.periods['2026-01'] = { closedAt: new Date().toISOString() };
    pc.save();
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 2, 'nube rev2 con periodo cerrado');
    const d = crearDispositivo(nube, { token: TOKEN });
    d.store.setItem('ct_sync_state', JSON.stringify({
      lastSeq: 0, lastHash: 'GENESIS', lastRev: 2, lastSyncAt: null,
      lastError: null, lastErrorCode: null, status: 'idle', conflict: null, remoteEmpty: false
    }));
    d.init();
    d.append(movContribution(9, 'Rechazado', '2026-01-20'));
    d.append(movContribution(11, 'Válido', '2026-02-10'));
    await d.sync.syncNow();
    let q = d.sync.peekQueue();
    assert(q.length === 2, 'cola=2');
    assert(q[0].lastErrorCode === 'period_closed', 'primero rechazado=' + q[0].lastErrorCode);
    assert(d.sync.status().status === 'error', 'status error con la cola frenada');
    const res = d.sync.discardPending(q[0].clientId);
    assert(res && res.ok === true, 'discard=' + JSON.stringify(res));
    assert(res.discarded.indexOf(q[0].clientId) >= 0, 'descartó el rechazado');
    q = d.sync.peekQueue();
    assert(q.length === 1 && q[0].input.note === 'Válido', 'queda solo el válido');
    assert(d.ledger.movements.length === 1 && d.ledger.movements[0].note === 'Válido',
      'libro local sin el rechazado: ' + d.ledger.movements.map(m => m.note));
    assert(d.eng.verifyChain(d.ledger.movements), 'cadena local válida tras descartar');
    await d.sync.syncNow();
    const info = d.sync.status();
    assert(info.status === 'idle' && info.pending === 0, 'cola destrabada: ' + info.status + '/' + info.pending);
    assert(nube.movements.length === 1 && nube.movements[0].note === 'Válido', 'solo se empujó el válido');
    assert(d.ledger.movements.length === 1 && d.eng.verifyChain(d.ledger.movements), 'libro final');
  });

  // ============================================================
  console.log('\n[10] App: token_expired abre el modal guiado y reintenta; reinicio desvincula y limpia sync');
  {
    /* DOM simulado mínimo (mismo patrón que test-pagos-ui.js). */
    const byId = new Map();
    const dynEls = [];
    function makeEl(id) {
      const listeners = {};
      const attrs = {};
      let cls = '';
      const el = {
        id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
        disabled: false, checked: false, files: [], options: [], selectedIndex: 0, _html: '', nodeType: 1,
        get innerHTML() { return this._html; },
        set innerHTML(v) { this._html = String(v); },
        get className() { return cls; },
        set className(v) { cls = String(v); },
        classList: {
          toggle(c, force) {
            const on = force === undefined ? cls.split(/\s+/).indexOf(c) < 0 : force;
            const set = new Set(cls.split(/\s+/).filter(Boolean));
            if (on) set.add(c); else set.delete(c);
            cls = Array.from(set).join(' ');
            return on;
          },
          contains(c) { return cls.split(/\s+/).indexOf(c) >= 0; },
          add(c) { el.classList.toggle(c, true); },
          remove(c) { el.classList.toggle(c, false); }
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return attrs[k] || null; },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener() {},
        querySelectorAll() { return []; },
        appendChild() {}, remove() {}, click() {}, reset() {}, focus() {}, scrollIntoView() {},
        parentNode: null
      };
      el.__listeners = listeners;
      el.__attrs = attrs;
      return el;
    }
    const documentStub = {
      readyState: 'complete',
      getElementById(id) { if (!byId.has(id)) byId.set(id, makeEl(id)); return byId.get(id); },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      createElement(tag) { const e = makeEl('dyn-' + tag); dynEls.push(e); e.click = function () {}; return e; },
      addEventListener() {},
      body: makeEl('body'),
      visibilityState: 'visible'
    };
    documentStub.body.appendChild = () => {};
    ['dialog-alertas', 'dialog-confirm', 'dialog-capital-wrap', 'dialog-confirm-op', 'dialog-pago-persona',
      'dialog-sync', 'dialog-token-tasas', 'dialog-reiniciar', 'modal-overlay']
      .forEach(id => { documentStub.getElementById(id).hidden = true; });

    const FIXTURE = {
      fixture: true, schema: 'consutasas/rates.v1',
      generatedAt: new Date().toISOString(),
      generatedAtCaracas: '2026-01-15T08:00:00-04:00',
      pairs: {
        VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
        PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
        COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
        CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 950 },
        MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 20 }
      },
      eurRef: { fixture: true, source: 'frankfurter', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 }
    };
    const store = crearAlmacen();
    const ss = crearAlmacen();
    let refreshCalls = 0;
    let expired = true;
    let ratesGen = new Date().toISOString();
    let recargas = 0;

    const engine = freshModule(enginePath);
    const sandbox = {
      document: documentStub,
      localStorage: store,
      sessionStorage: ss,
      location: { hostname: 'localhost', reload: function () { recargas++; } },
      history: { replaceState() {} },
      setInterval: () => 0,
      // Timers del sandbox comprimidos (≤5 ms) como en test-refresh-bot.js: el
      // sondeo del bot no espera los 5 s reales.
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(Number(ms) || 0, 5)),
      clearTimeout,
      console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, parseFloat, parseInt, isNaN,
      URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
      URLSearchParams,
      Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
      FileReader: function () {},
      TextEncoder, crypto,
      CTEngine: engine,
      fetch: async function (url, init) {
        const u = String(url);
        if (u.indexOf('consutasas-rates-test') >= 0 && u.indexOf('/refresh') >= 0) {
          refreshCalls++;
          if (expired) {
            return {
              ok: false, status: 502,
              json: async () => ({ ok: false, status: 401, error: 'token_expired', message: 'El token GH_TOKEN de GitHub expiró o es inválido.' }),
              text: async () => '{"ok":false,"error":"token_expired"}'
            };
          }
          ratesGen = new Date(Date.now() + 1000).toISOString();
          return {
            ok: true, status: 200,
            json: async () => ({ ok: true, dispatched: true, status: 204 }),
            text: async () => '{"ok":true,"dispatched":true}'
          };
        }
        if (u.indexOf('api.github.com') >= 0) {
          return { ok: false, status: 403, json: async () => ({}), text: async () => '' };
        }
        const body = Object.assign({}, FIXTURE, { generatedAt: ratesGen });
        return {
          ok: true, status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body)
        };
      }
    };
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    sandbox.addEventListener = function () {};

    vm.createContext(sandbox);
    vm.runInContext(syncSrc, sandbox, { filename: 'sync.js' });
    vm.runInContext(appSrc, sandbox, { filename: 'app.js' });
    const CT = sandbox.CT;
    const el = id => sandbox.document.getElementById(id);
    function fire(id, type, ev) {
      const handlers = (el(id).__listeners || {})[type] || [];
      handlers.forEach(fn => fn(ev || { target: el(id) }));
    }
    const getToast = () => dynEls.filter(e => e.id === 'toast')[0] || null;

    check('app: CTSync quedó cargado y CT.S disponible', !!sandbox.CTSync && !!CT && !!CT.S);
    const listo = await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000);
    check('app: init cargó tasas y libro', listo === true);

    const r = await CT.triggerBot().then(() => null, e => e);
    check('triggerBot propaga error con código token_expired', !!r && r.code === 'token_expired', r && (r.message + ' / ' + r.code));

    await CT.refreshWithBot({ forceTrigger: true, source: 'manual', pollIntervalMs: 2, pollTimeoutMs: 40 });
    check('token_expired abre el modal guiado #dialog-token-tasas',
      el('dialog-token-tasas').hidden === false &&
      documentStub.body.classList.contains('modal-open'));

    expired = false;
    const callsAntes = refreshCalls;
    fire('btn-token-tasas-reintentar', 'click');
    const cerro = await until(() => el('dialog-token-tasas').hidden === true, 3000);
    check('«Ya lo actualicé, reintentar» reintenta el refresh y cierra el modal',
      cerro && refreshCalls > callsAntes,
      'cerro=' + cerro + ' calls=' + refreshCalls + ' antes=' + callsAntes);
    check('toast de éxito al reintentar', !!getToast() && /reintentada/.test(getToast().textContent || ''),
      getToast() && getToast().textContent);

    // Modal Nube: se abre desde el badge y muestra estado sin configurar
    fire('badge-sync', 'click');
    check('badge Nube abre #dialog-sync con estado y ayuda',
      el('dialog-sync').hidden === false && /sin configurar/.test(el('sync-estado').textContent || '') &&
      /token/.test(el('sync-ayuda').textContent || el('sync-token').placeholder || ''));
    fire('sync-cerrar', 'click');
    check('cerrar el modal Nube limpia overlay/body.modal-open',
      el('dialog-sync').hidden === true && !documentStub.body.classList.contains('modal-open'));

    // Reiniciar libro: conserva ct_sync_token y limpia cola/estado/meta_dirty
    store.setItem('ct_sync_token', 'tok_preservado');
    store.setItem('ct_sync_state', JSON.stringify({ lastSeq: 1, lastHash: 'x', lastRev: 1 }));
    store.setItem('ct_sync_queue', JSON.stringify([{ clientId: 'abc12345', input: {} }]));
    store.setItem('ct_sync_meta_dirty', 'true');
    store.setItem('ct_movements', '[]');
    fire('btn-reiniciar', 'click');
    el('reiniciar-texto').value = 'BORRAR';
    fire('reiniciar-texto', 'input', { target: el('reiniciar-texto') });
    check('modal Reiniciar habilita el botón con BORRAR', el('reiniciar-ok').disabled === false);
    fire('reiniciar-ok', 'click');
    check('Reiniciar libro desvincula el dispositivo y limpia cola/estado de sync',
      store.getItem('ct_sync_token') === null &&
      store.getItem('ct_sync_state') === null &&
      store.getItem('ct_sync_queue') === null &&
      store.getItem('ct_sync_meta_dirty') === null &&
      recargas === 1,
      JSON.stringify({
        token: store.getItem('ct_sync_token'),
        state: store.getItem('ct_sync_state'),
        queue: store.getItem('ct_sync_queue'),
        dirty: store.getItem('ct_sync_meta_dirty'),
        recargas: recargas
      }));
    check('Reiniciar libro avisa que quedó desvinculado y la nube conserva su copia',
      !!getToast() && /quedó desvinculado de la nube/.test(getToast().textContent || '') &&
      /conserva su copia/.test(getToast().textContent || ''),
      getToast() && getToast().textContent);
  }

  // ============================================================
  console.log('\n[11] App: divergencia local (P0), import con token (P1), Descartar pendiente (P2.4), migrateLegacy (P2.3)');
  await caso('P0 app: local_divergent explica, ofrece reemplazar (con respaldo JSON) o desvincular; confirmar reemplazo trae la nube', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(101, 'Nube A'));
    pc.append(movContribution(102, 'Nube B'));
    await pc.sync.syncNow();
    const nubeHashes = nube.movements.map(m => m.hash);

    const localEng = freshModule(enginePath);
    const local = localEng.createInitialState();
    localEng.appendMovement(local, movContribution(7, 'Local pre-token'));
    const localHash = local.movements[0].hash;

    const env = crearEntornoApp({ nube: nube, ledger: local, keys: { ct_sync_token: TOKEN } });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');

    const info = await CTSync.syncNow();
    assert(info.status === 'local_divergent', 'status=' + info.status + ' err=' + info.lastError);
    assert(CT.S.ledger.movements.length === 1 && CT.S.ledger.movements[0].hash === localHash, 'libro local intacto');
    check('badge muestra libro local distinto', /libro local distinto/.test(env.el('badge-sync').textContent || ''),
      env.el('badge-sync').textContent);
    check('alerta de divergencia explica el motivo',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Libro local distinto al de la nube' &&
      /Este dispositivo tiene un libro local que no coincide con el de la nube/.test(env.el('dialog-confirm-message').textContent || ''),
      env.el('dialog-confirm-title').textContent + ' / ' + env.el('dialog-confirm-message').textContent);
    env.fire('dialog-confirm-ok', 'click');

    env.fire('badge-sync', 'click');
    assert(env.el('dialog-sync').hidden === false, 'modal Nube abierto');
    assert(env.el('sync-divergencia').hidden === false, 'sección de divergencia visible');
    check('modal Nube explica la divergencia y ofrece las dos acciones',
      /Este dispositivo tiene un libro local que no coincide con el de la nube/.test(env.el('sync-divergencia-texto').textContent || '') &&
      !!env.el('sync-divergencia-reemplazar') && !!env.el('sync-divergencia-desvincular'),
      env.el('sync-divergencia-texto').textContent);

    // P2-2: si crearRespaldoSync falla, NO se reemplaza el libro y se avisa el motivo
    const createUrlOriginal = env.sandbox.URL.createObjectURL;
    env.sandbox.URL.createObjectURL = function () { throw new Error('disco lleno'); };
    env.fire('sync-divergencia-reemplazar', 'click');
    check('Reemplazar pide confirmación propia y avisa del respaldo JSON',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Reemplazar mi libro por el de la nube' &&
      /respaldo JSON/i.test(env.el('dialog-confirm-message').textContent || ''),
      env.el('dialog-confirm-title').textContent + ' / ' + env.el('dialog-confirm-message').textContent);
    env.fire('dialog-confirm-ok', 'click');
    check('si el respaldo falla se aborta el reemplazo con modal y motivo real',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'No se pudo crear el respaldo' &&
      /disco lleno/.test(env.el('dialog-confirm-message').textContent || '') &&
      CT.S.ledger.movements.length === 1 && CT.S.ledger.movements[0].hash === localHash &&
      CTSync.status().status === 'local_divergent' && env.downloads.length === 0,
      JSON.stringify({ title: env.el('dialog-confirm-title').textContent, msg: env.el('dialog-confirm-message').textContent, n: CT.S.ledger.movements.length, st: CTSync.status().status }));
    env.fire('dialog-confirm-ok', 'click');
    env.sandbox.URL.createObjectURL = createUrlOriginal;

    env.fire('sync-divergencia-reemplazar', 'click');
    env.fire('dialog-confirm-ok', 'click');
    assert(await until(() => CT.S.ledger.movements.length === 2 &&
      CT.S.ledger.movements[0].hash === nubeHashes[0] && CT.S.ledger.movements[1].hash === nubeHashes[1], 3000),
      'el libro no se reemplazó por el de la nube: ' + JSON.stringify(CT.S.ledger.movements.map(m => m.note)));
    check('el reemplazo descargó antes un respaldo JSON local', env.downloads.length >= 1, 'downloads=' + env.downloads.length);
    check('tras el reemplazo el estado queda al día y sin divergencia',
      CTSync.status().status === 'idle' && CTSync.status().localDivergent === null,
      JSON.stringify({ status: CTSync.status().status, div: CTSync.status().localDivergent }));

    // Botón global Desvincular este dispositivo
    env.fire('sync-desvincular', 'click');
    check('Desvincular pide confirmación propia',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Desvincular este dispositivo');
    env.fire('dialog-confirm-ok', 'click');
    check('Desvincular borra token/estado/cola y conserva el libro local',
      env.store.getItem('ct_sync_token') === null &&
      env.store.getItem('ct_sync_state') === null &&
      env.store.getItem('ct_sync_queue') === null &&
      CT.S.ledger.movements.length === 2 &&
      !!env.getToast() && /desvinculado/.test(env.getToast().textContent || ''),
      JSON.stringify({ tok: env.store.getItem('ct_sync_token'), n: CT.S.ledger.movements.length }));
  });

  await caso('P1 app: importar respaldo con token resetea sync → local_divergent con aviso y permite desvincular', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(201, 'Nube 1'));
    pc.append(movContribution(202, 'Nube 2'));
    await pc.sync.syncNow();

    const backupEng = freshModule(enginePath);
    const backupLedger = backupEng.createInitialState();
    backupEng.appendMovement(backupLedger, movContribution(33, 'Importado'));
    const backupJson = JSON.stringify(backupEng.exportState(backupLedger));

    const env = crearEntornoApp({ nube: nube, keys: { ct_sync_token: TOKEN } });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');
    await CTSync.syncNow();
    assert(CT.S.ledger.movements.length === 2, 'libro inicial sincronizado con la nube');

    const fileInput = env.el('hist-imp-file');
    fileInput.files = [{ _text: backupJson }];
    env.fire('hist-imp-file', 'change', { target: fileInput });
    assert(await until(() => CT.S.ledger.movements.length === 1 &&
      CT.S.ledger.movements[0].note === 'Importado' &&
      CTSync.status().status === 'local_divergent', 3000),
      'tras importar no quedó local_divergent: ' + JSON.stringify({ n: CT.S.ledger.movements.map(m => m.note), st: CTSync.status().status }));
    const st = CTSync.peekState();
    assert(st.lastSeq === 0, 'lastSeq debe quedar 0 tras reset, got ' + st.lastSeq);
    assert(CTSync.peekQueue().length === 0, 'sin cola tras reset/import');
    assert(env.store.getItem('ct_sync_meta_dirty') === null || env.store.getItem('ct_sync_meta_dirty') === 'false',
      'import no debe marcar meta_dirty: ' + env.store.getItem('ct_sync_meta_dirty'));
    check('alerta de import explica que el respaldo importado no es el libro de la nube',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Libro local distinto al de la nube' &&
      /El respaldo importado no es el libro de la nube/.test(env.el('dialog-confirm-message').textContent || ''),
      env.el('dialog-confirm-title').textContent + ' / ' + env.el('dialog-confirm-message').textContent);
    check('toast de import avisa que la sincronización se reinició',
      !!env.getToast() && /Sincronización reiniciada/.test(env.getToast().textContent || ''),
      env.getToast() && env.getToast().textContent);

    env.fire('dialog-confirm-ok', 'click');
    env.fire('badge-sync', 'click');
    assert(env.el('sync-divergencia').hidden === false, 'divergencia visible en modal Nube');
    env.fire('sync-divergencia-desvincular', 'click');
    check('Desvincular desde la divergencia pide confirmación',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Desvincular este dispositivo');
    env.fire('dialog-confirm-ok', 'click');
    check('Desvincular desde divergencia deja libro importado intacto y sin token',
      env.store.getItem('ct_sync_token') === null &&
      env.store.getItem('ct_sync_state') === null &&
      CT.S.ledger.movements.length === 1 && CT.S.ledger.movements[0].note === 'Importado',
      JSON.stringify({ tok: env.store.getItem('ct_sync_token'), n: CT.S.ledger.movements.length }));
  });

  await caso('P2.4 app: rechazo period_closed muestra modal y el botón Descartar pendiente (confirmación) descongela la cola', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.ledger.periods['2026-01'] = { closedAt: new Date().toISOString() };
    pc.save();
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 2, 'nube rev2');
    const env = crearEntornoApp({
      nube: nube,
      keys: {
        ct_sync_token: TOKEN,
        ct_sync_state: JSON.stringify({ lastSeq: 0, lastHash: 'GENESIS', lastRev: 2, lastSyncAt: null, lastError: null, lastErrorCode: null, status: 'idle', conflict: null, remoteEmpty: false })
      }
    });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');
    env.sandbox.CTEngine.appendMovement(CT.S.ledger, movContribution(9, 'Mes cerrado', '2026-01-20'));
    env.sandbox.CTEngine.save(CT.S.ledger);
    const cid = CTSync.peekQueue()[0] && CTSync.peekQueue()[0].clientId;
    assert(!!cid, 'pendiente encolado');
    await CTSync.syncNow();
    assert(CTSync.status().status === 'error' && CTSync.status().lastErrorCode === 'period_closed',
      'rechazo: ' + CTSync.status().status + '/' + CTSync.status().lastErrorCode);
    check('mes cerrado abre el modal propio con el motivo real',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Mes cerrado en la nube' &&
      /cerrado/.test(env.el('dialog-confirm-message').textContent || ''),
      env.el('dialog-confirm-title').textContent + ' / ' + env.el('dialog-confirm-message').textContent);
    env.fire('dialog-confirm-ok', 'click');
    env.fire('badge-sync', 'click');
    assert(env.el('dialog-sync').hidden === false, 'modal Nube abierto');
    check('sección de rechazos muestra el botón Descartar pendiente',
      env.el('sync-rechazos').hidden === false &&
      /Descartar pendiente/.test(env.el('sync-rechazos').innerHTML || '') &&
      env.el('sync-rechazos').innerHTML.indexOf('data-sync-discard="' + cid + '"') >= 0,
      env.el('sync-rechazos').innerHTML);
    env.fire('sync-rechazos', 'click', { target: { dataset: { syncDiscard: cid } } });
    check('Descartar pendiente pide confirmación propia',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'Descartar pendiente');
    env.fire('dialog-confirm-ok', 'click');
    assert(await until(() => CTSync.peekQueue().length === 0 && CT.S.ledger.movements.length === 0 &&
      CTSync.status().status === 'idle', 3000),
      'la cola no se descongeló: q=' + CTSync.peekQueue().length + ' movs=' + CT.S.ledger.movements.length +
      ' st=' + CTSync.status().status);
    check('descartar deja toast de éxito y estado sin rechazos',
      !!env.getToast() && /Pendiente descartado/.test(env.getToast().textContent || '') &&
      CTSync.status().status === 'idle',
      JSON.stringify({
        toast: env.getToast() && env.getToast().textContent,
        st: CTSync.status().status,
        busy: CTSync.isBusy(),
        q: CTSync.peekQueue().length,
        movs: CT.S.ledger.movements.length,
        reqs: nube.requests.length
      }));
  });

  await caso('P2.3 app: migrateLegacy no encola si falla a mitad; si publica OK encola los nuevos al final', async () => {
    const nube = crearNube(TOKEN);
    const env = crearEntornoApp({ nube: nube, keys: { ct_sync_token: TOKEN } });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');

    const valido = function (obs, fecha) {
      return { fecha: fecha, origen: 'USD', destino: 'VES', sale: 100, entry: 28000, obs: obs };
    };
    const invalido = { fecha: '2026-01-12', origen: 'USD', destino: 'VES', sale: 0, entry: 0, obs: 'Legacy Bad' };
    env.store.setItem('consumo_operations', JSON.stringify([valido('Legacy A', '2026-01-10'), invalido]));
    CT.migrateLegacy();
    check('migración fallida no deja movimientos ni pendientes encolados',
      CT.S.ledger.movements.length === 0 && CTSync.peekQueue().length === 0,
      JSON.stringify({ movs: CT.S.ledger.movements.length, queue: CTSync.peekQueue().length }));
    env.fire('dialog-confirm-ok', 'click');

    env.store.setItem('consumo_operations', JSON.stringify([
      valido('Legacy A', '2026-01-10'),
      valido('Legacy B', '2026-01-11')
    ]));
    CT.migrateLegacy();
    const q = CTSync.peekQueue();
    check('migración exitosa encola al final los movimientos nuevos en orden',
      CT.S.ledger.movements.length === 2 && q.length === 2 &&
      q[0].input.note === 'Legacy A' && q[1].input.note === 'Legacy B' &&
      CT.S.ledger.movements[0].hash === q[0].localHash &&
      CT.S.ledger.movements[1].hash === q[1].localHash &&
      env.sandbox.CTEngine.verifyChain(CT.S.ledger.movements),
      JSON.stringify({ movs: CT.S.ledger.movements.length, q: q.map(i => i.input.note), hashes: q.map(i => i.localHash) }));
  });

  // ============================================================
  console.log('\n[12] P2-1..P2-6: mutex en discard/overwrite, fallo de respaldo, fallo de save, reinicio en vuelo, fallback sin CTSync, guard de divergente');
  await caso('P2-1: discardPending con ciclo en vuelo espera al ciclo y no pisa la cola reasignada', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.ledger.periods['2026-01'] = { closedAt: new Date().toISOString() };
    pc.save();
    await pc.sync.syncNow();
    const d = crearDispositivo(nube, { token: TOKEN });
    d.store.setItem('ct_sync_state', JSON.stringify({
      lastSeq: 0, lastHash: 'GENESIS', lastRev: 2, lastSyncAt: null,
      lastError: null, lastErrorCode: null, status: 'idle', conflict: null, remoteEmpty: false
    }));
    d.init();
    d.append(movContribution(9, 'Rechazado en vuelo', '2026-01-20'));
    const cid = d.sync.peekQueue()[0].clientId;
    nube.delayMs = 15;
    const ciclo = d.sync.syncNow();
    const descarte = d.sync.discardPending(cid);
    assert(descarte && typeof descarte.then === 'function', 'discardPending debe diferirse (promesa) con ciclo en vuelo');
    const [infoCiclo, res] = await Promise.all([ciclo, descarte]);
    nube.delayMs = 0;
    assert(infoCiclo && infoCiclo.status === 'error', 'el ciclo en vuelo dejó el rechazo: ' + JSON.stringify(infoCiclo && infoCiclo.status));
    assert(res && res.ok === true && res.discarded.indexOf(cid) >= 0, 'descarte diferido=' + JSON.stringify(res));
    assert(d.sync.peekQueue().length === 0, 'cola vacía tras descartar');
    assert(d.ledger.movements.length === 0 && d.eng.verifyChain(d.ledger.movements), 'libro local limpio');
    assert(nube.maxActive === 1, 'requests solapados: maxActive=' + nube.maxActive);
  });

  await caso('P2-1: resolveConflictOverwriteLocal pasa por el mutex y espera al ciclo en vuelo', async () => {
    const { nube, pc } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.ledger.accounts.push({ id: 'local-a', name: 'Local A', currency: 'USD', country: null, kind: 'bank' });
    d.save();
    pc.ledger.accounts.push({ id: 'remoto-b', name: 'Remoto B', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    await pc.sync.syncNow();
    assert(nube.metaDoc.rev === 2, 'nube rev2');
    const conflicto = await d.sync.pushMeta();
    assert(conflicto && conflicto.error === 'rev_conflict', 'conflicto=' + JSON.stringify(conflicto));
    assert(d.sync.status().status === 'conflict', 'estado conflict');
    nube.delayMs = 15;
    nube.maxActive = 0;
    const ciclo = d.sync.syncNow();
    const ow = d.sync.resolveConflictOverwriteLocal();
    const [infoCiclo, res] = await Promise.all([ciclo, ow]);
    nube.delayMs = 0;
    assert(res && res.ok === true, 'overwrite=' + JSON.stringify(res));
    assert(nube.maxActive === 1, 'overwrite se solapó con el ciclo: maxActive=' + nube.maxActive);
    assert(nube.metaDoc.rev === 3, 'nube rev3, got ' + nube.metaDoc.rev);
    assert(nube.metaDoc.payload.accounts.some(a => a.id === 'local-a'), 'la nube tiene la meta local');
    assert(infoCiclo && infoCiclo.status !== 'error', 'ciclo sin error: ' + (infoCiclo && infoCiclo.status));
  });

  await caso('P2 residual: resolveConflictAdoptRemote espera al ciclo en vuelo antes de adoptar', async () => {
    const { nube, pc } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.ledger.accounts.push({ id: 'local-a', name: 'Local A', currency: 'USD', country: null, kind: 'bank' });
    d.save();
    pc.ledger.accounts.push({ id: 'remoto-b', name: 'Remoto B', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    await pc.sync.syncNow();
    const conflicto = await d.sync.pushMeta();
    assert(conflicto && conflicto.error === 'rev_conflict', 'conflicto=' + JSON.stringify(conflicto));
    assert(d.sync.status().status === 'conflict', 'estado conflict previo');
    nube.delayMs = 20;
    const ciclo = d.sync.syncNow();
    const adopt = d.sync.resolveConflictAdoptRemote();
    // Mientras el ciclo sigue en vuelo, adoptar NO debe haber tocado el libro local.
    assert(d.ledger.accounts.some(a => a.id === 'local-a') &&
      !d.ledger.accounts.some(a => a.id === 'remoto-b'),
      'resolveConflictAdoptRemote mutó el libro antes de que asiente el ciclo');
    const [, res] = await Promise.all([ciclo, adopt]);
    nube.delayMs = 0;
    assert(res && res.ok === true, 'adopt=' + JSON.stringify(res));
    assert(d.ledger.accounts.some(a => a.id === 'remoto-b') &&
      !d.ledger.accounts.some(a => a.id === 'local-a'),
      'adopt no aplicó la meta remota tras esperar');
    assert(d.sync.status().status === 'idle' && d.sync.status().conflict === null, 'estado tras adoptar');
  });

  await caso('P2 residual: pushMetaWithBase bloquea la sobrescritura si local_divergent (cero requests, nube intacta)', async () => {
    const { nube, pc } = await nubeConMeta();
    const d = crearDispositivo(nube, { token: TOKEN }).init();
    await d.sync.syncNow();
    d.ledger.accounts.push({ id: 'local-a', name: 'Local A', currency: 'USD', country: null, kind: 'bank' });
    d.save();
    pc.ledger.accounts.push({ id: 'remoto-b', name: 'Remoto B', currency: 'USD', country: null, kind: 'bank' });
    pc.save();
    await pc.sync.syncNow();
    const conflicto = await d.sync.pushMeta();
    assert(conflicto && conflicto.error === 'rev_conflict', 'conflicto=' + JSON.stringify(conflicto));
    assert(d.sync.status().conflict && d.sync.status().conflict.rev === 2, 'conflicto rev2');
    // Movimiento local extra (sin encolar) para provocar divergencia conservando el conflict
    d.sync.suspendCapture();
    d.eng.appendMovement(d.ledger, movContribution(5, 'Local extra'));
    d.eng.save(d.ledger, d.store);
    d.sync.resumeCapture();
    const info = await d.sync.syncNow();
    assert(info.status === 'local_divergent', 'debe quedar local_divergent: ' + info.status);
    assert(d.sync.status().conflict && d.sync.status().conflict.rev === 2, 'conflict preservado bajo divergencia');
    const reqAntes = nube.requests.length;
    const metaAntes = JSON.stringify(nube.metaDoc);
    const movsAntes = JSON.stringify(d.ledger.movements);
    const res = await d.sync.resolveConflictOverwriteLocal();
    assert(res && res.ok === false && res.error === 'local_divergent',
      'debe bloquear sobrescritura: ' + JSON.stringify(res));
    assert(nube.requests.length === reqAntes, 'hubo requests con local_divergent: ' + (nube.requests.length - reqAntes));
    assert(JSON.stringify(nube.metaDoc) === metaAntes, 'la nube se tocó con local_divergent');
    assert(JSON.stringify(d.ledger.movements) === movsAntes, 'el libro local cambió con local_divergent');
  });

  await caso('P2-3: si falla el save del import, la cola de sync del libro viejo queda intacta', async () => {
    const backupEng = freshModule(enginePath);
    const backupLedger = backupEng.createInitialState();
    backupEng.appendMovement(backupLedger, movContribution(33, 'Importado'));
    const backupJson = JSON.stringify(backupEng.exportState(backupLedger));

    const env = crearEntornoApp({ nube: crearNube(TOKEN), keys: { ct_sync_token: TOKEN } });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');
    env.sandbox.CTEngine.appendMovement(CT.S.ledger, movContribution(5, 'Viejo pendiente'));
    env.sandbox.CTEngine.save(CT.S.ledger);
    assert(CTSync.peekQueue().length === 1, 'cola inicial=1');
    const cid = CTSync.peekQueue()[0].clientId;

    env.sandbox.CTEngine.save = function () { throw new Error('disco lleno'); };
    const fileInput = env.el('hist-imp-file');
    fileInput.files = [{ _text: backupJson }];
    env.fire('hist-imp-file', 'change', { target: fileInput });
    check('fallo de save del import avisa con modal y no publica el respaldo',
      env.el('dialog-confirm').hidden === false &&
      env.el('dialog-confirm-title').textContent === 'No se pudo guardar el respaldo' &&
      /disco lleno/.test(env.el('dialog-confirm-message').textContent || '') &&
      CT.S.ledger.movements.length === 1 && CT.S.ledger.movements[0].note === 'Viejo pendiente',
      env.el('dialog-confirm-title').textContent + ' / ' + env.el('dialog-confirm-message').textContent);
    const cola = CTSync.peekQueue();
    const colaStorage = JSON.parse(env.store.getItem('ct_sync_queue') || '[]');
    check('la cola de pendientes del libro viejo sigue intacta tras el save fallido',
      cola.length === 1 && cola[0].clientId === cid && cola[0].input.note === 'Viejo pendiente' &&
      colaStorage.length === 1 && colaStorage[0].clientId === cid,
      JSON.stringify({ cola: cola.length, storage: colaStorage.length, cid: cid }));
  });

  await caso('P2-4: reiniciarLibro espera el ciclo de sync en vuelo y no deja el libro re-persistido', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(1, 'Remoto para el pull en vuelo'));
    await pc.sync.syncNow();
    assert(nube.movements.length === 1, 'nube con 1 movimiento');
    nube.delayMs = 40;

    const env = crearEntornoApp({ nube: nube, keys: { ct_sync_token: TOKEN } });
    const CT = env.sandbox.CT;
    const CTSync = env.sandbox.CTSync;
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');
    const ciclo = CTSync.syncNow();
    assert(CTSync.isBusy() === true, 'el ciclo debe estar en vuelo');
    env.fire('btn-reiniciar', 'click');
    env.el('reiniciar-texto').value = 'BORRAR';
    env.fire('reiniciar-texto', 'input', { target: env.el('reiniciar-texto') });
    env.fire('reiniciar-ok', 'click');
    check('con ciclo en vuelo el reinicio espera a que asiente (no recarga de inmediato)', env.recargas() === 0,
      'recargas=' + env.recargas());
    assert(await until(() => env.recargas() === 1, 4000), 'el reinicio no recargó tras asentar el ciclo');
    await ciclo;
    nube.delayMs = 0;
    check('tras el reinicio en vuelo no quedan claves del libro ni token/estado de sync',
      env.store.getItem('ct_movements') === null &&
      env.store.getItem('ct_accounts') === null &&
      env.store.getItem('ct_settings') === null &&
      env.store.getItem('ct_periods') === null &&
      env.store.getItem('ct_sync_token') === null &&
      env.store.getItem('ct_sync_state') === null &&
      env.store.getItem('ct_sync_queue') === null &&
      env.store.getItem('ct_sync_meta_dirty') === null,
      JSON.stringify({
        mov: env.store.getItem('ct_movements'), acc: env.store.getItem('ct_accounts'),
        set: env.store.getItem('ct_settings'), per: env.store.getItem('ct_periods'),
        tok: env.store.getItem('ct_sync_token'), st: env.store.getItem('ct_sync_state'),
        q: env.store.getItem('ct_sync_queue'), dirty: env.store.getItem('ct_sync_meta_dirty')
      }));
  });

  await caso('P2-5: sin CTSync global, reiniciarLibro borra ct_sync_token del storage como fallback', async () => {
    const env = crearEntornoApp({ sinSync: true, keys: { ct_sync_token: 'tok_fallback', ct_movements: '[]' } });
    const CT = env.sandbox.CT;
    assert(!env.sandbox.CTSync, 'sinSync no debe cargar CTSync');
    assert(await until(() => CT.S && CT.S.fx && CT.S.ledger, 5000), 'app no inicializó');
    env.fire('btn-reiniciar', 'click');
    env.el('reiniciar-texto').value = 'BORRAR';
    env.fire('reiniciar-texto', 'input', { target: env.el('reiniciar-texto') });
    env.fire('reiniciar-ok', 'click');
    check('fallback sin CTSync: reinicio elimina ct_sync_token y claves del libro',
      env.store.getItem('ct_sync_token') === null &&
      env.store.getItem('ct_movements') === null &&
      env.recargas() === 1 &&
      !!env.getToast() && /quedó desvinculado de la nube/.test(env.getToast().textContent || ''),
      JSON.stringify({ tok: env.store.getItem('ct_sync_token'), mov: env.store.getItem('ct_movements'), rec: env.recargas() }));
  });

  await caso('P2-6: pushQueue/pushMeta con local_divergent activo no escriben en la nube', async () => {
    const { nube, pc } = await nubeConMeta();
    pc.append(movContribution(50, 'Nube 1'));
    await pc.sync.syncNow();
    const d = crearDispositivo(nube);
    d.append(movContribution(7, 'Local 1'));
    d.store.setItem('ct_sync_token', TOKEN);
    d.init();
    let info = await d.sync.syncNow();
    assert(info.status === 'local_divergent', 'precondición local_divergent: ' + info.status);
    // Encima de la divergencia: nuevo pendiente y meta dirty
    d.append(movContribution(8, 'Local 2'));
    d.ledger.accounts.push({ id: 'div-acc', name: 'Div Acc', currency: 'USD', country: null, kind: 'bank' });
    d.save();
    assert(d.sync.peekQueue().length >= 1 && d.sync.metaDirty() === true, 'precondición cola+metaDirty');
    const reqAntes = nube.requests.length;
    const metaAntes = clone(nube.metaDoc);
    const movsAntes = clone(nube.movements);
    const rq = await d.sync.pushQueue();
    const rm = await d.sync.pushMeta();
    assert(rq && rq.localDivergent === true, 'pushQueue debe ser bloqueado: ' + JSON.stringify(rq));
    assert(rm && rm.localDivergent === true, 'pushMeta debe ser bloqueado: ' + JSON.stringify(rm));
    assert(nube.requests.length === reqAntes, 'hubo requests a la nube con divergencia: ' + (nube.requests.length - reqAntes));
    assert(JSON.stringify(nube.metaDoc) === JSON.stringify(metaAntes), 'la meta de la nube no se tocó');
    assert(JSON.stringify(nube.movements) === JSON.stringify(movsAntes), 'los movimientos de la nube no se tocaron');
    info = d.sync.status();
    assert(info.status === 'local_divergent', 'estado sigue local_divergent: ' + info.status);
  });

  console.log('\n===== SYNC: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('error no esperado:', e && e.stack ? e.stack : e);
  process.exit(1);
});
