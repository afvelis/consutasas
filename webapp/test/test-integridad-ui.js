/* Integridad del respaldo en la UI — `node webapp/test/test-integridad-ui.js`.
 *
 * El usuario importó un respaldo manipulado y el rechazo salía solo como toast
 * discreto (3,2 s y desaparece). Ahora `importLedger` conserva el toast y abre
 * además el modal de alerta de la app (#dialog-confirm vía showMessageAction) con el
 * motivo exacto que devuelve el motor. Se cubre:
 *   1. respaldo con hash roto → libro intacto (ni `S.ledger` ni sus movimientos
 *      cambian), toast «Respaldo rechazado: …» y modal con título «Respaldo
 *      rechazado», el mensaje exacto del motor, OK «Entendido» en btn-danger,
 *      Cancelar oculto, overlay activo y body.modal-open; al pulsar Entendido se
 *      cierra y limpia overlay/modal-open;
 *   2. archivo con JSON malformado y archivo ilegible (FileReader onerror) → mismo
 *      tratamiento: toast «JSON inválido: …» + modal «JSON inválido» / «No se pudo
 *      leer el archivo.», libro intacto;
 *   3. respaldo válido → NO abre modal, toast de éxito y el libro se reemplaza;
 *   4. migración v1 con error → toast + modal «No se pudo migrar»; el informativo
 *      «No hay operaciones v1…» sigue siendo solo toast.
 *
 * El flujo se dispara por el camino real de la UI: el listener `change` que
 * `bindHistorico()` deja en `#hist-imp-file`, con un `FileReader` simulado.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const engine = require('../assets/engine.js');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8');

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.error('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}

const FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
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

/* ---------- DOM simulado ---------- */
function makeEl(id) {
  const listeners = {};
  const attrs = {};
  let cls = '';
  const el = {
    id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
    disabled: false, checked: false, files: [], options: [], selectedIndex: 0, _html: '',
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
    querySelectorAll() { return []; },
    appendChild() {}, remove() {}, click() {}, reset() {}, focus() {},
    scrollIntoView() {}
  };
  el.__listeners = listeners;
  el.__attrs = attrs;
  return el;
}

const byId = new Map();
const dynEls = [];
const documentStub = {
  readyState: 'complete',
  getElementById(id) {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  },
  querySelectorAll(sel) {
    if (sel === '.tab') return ['casos', 'cuentas', 'balance', 'historico', 'tasas'].map(t => documentStub.getElementById('tab-' + t));
    if (sel === '.navbtn') return ['casos', 'cuentas', 'balance', 'historico', 'tasas'].map(t => documentStub.getElementById('nav-' + t));
    return [];
  },
  createElement(tag) { const e = makeEl('dyn-' + tag); dynEls.push(e); return e; },
  addEventListener() {},
  body: null
};
documentStub.body = makeEl('body');
documentStub.body.appendChild = () => {};

['casos', 'cuentas', 'balance', 'historico', 'tasas'].forEach(t => {
  documentStub.getElementById('tab-' + t).hidden = t !== 'casos';
  documentStub.getElementById('nav-' + t).dataset = { tab: t };
});
/* En index.html los modales nacen ocultos; el stub no parsea atributos. Este es el
 * mismo estado que closeConfirmAction() consulta para decidir si limpia el overlay. */
documentStub.getElementById('dialog-confirm').hidden = true;
documentStub.getElementById('dialog-alertas').hidden = true;
documentStub.getElementById('dialog-capital-wrap').hidden = true;
documentStub.getElementById('dialog-confirm-op').hidden = true;
documentStub.getElementById('dialog-pago-persona').hidden = true;

const mkStore = () => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  };
};

/* FileReader simulado: entrega el contenido del archivo falso o dispara `onerror`
 * cuando el archivo viene marcado como ilegible. */
let ultimoReader = null;
function FakeFileReader() { ultimoReader = this; }
FakeFileReader.prototype.readAsText = function (file) {
  if (file && file.__ilegible) {
    if (typeof this.onerror === 'function') this.onerror({ target: this });
    return;
  }
  this.result = file ? file.__contenido : '';
  if (typeof this.onload === 'function') this.onload({ target: this });
};

const sandbox = {
  document: documentStub,
  localStorage: mkStore(),
  sessionStorage: mkStore(),
  location: { hostname: 'localhost' },
  fetch: async (url) => {
    const body = String(url).indexOf('api.github.com') >= 0 ? {} : FIXTURE;
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body)
    };
  },
  setInterval: () => 0,
  setTimeout, clearTimeout,
  console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, RegExp,
  parseFloat, parseInt, isNaN, isFinite,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  FileReader: FakeFileReader,
  confirm: function () { return true; },
  CTEngine: engine,
  TextEncoder, crypto
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.window = sandbox;
sandbox.scrollTo = function () {};
sandbox.addEventListener = function (type, fn) {
  sandbox.listeners = sandbox.listeners || {};
  sandbox.listeners[type] = (sandbox.listeners[type] || []).concat(fn);
};

try {
  vm.createContext(sandbox);
  vm.runInContext(appSrc, sandbox, { filename: 'app.js' });
} catch (e) {
  check('app.js evalúa sin lanzar', false, e.message);
  console.error('\n===== INTEGRIDAD-UI: 0/1 OK, 1 fallida =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const toastText = () => {
  const t = dynEls.filter(e => e.id === 'toast')[0];
  return t ? t.textContent : '';
};
const modal = () => el('dialog-confirm');
const modalAbierto = () =>
  modal().hidden === false &&
  el('modal-overlay').classList.contains('active') &&
  documentStub.body.classList.contains('modal-open');
const modalCerradoLimpio = () =>
  modal().hidden === true &&
  !el('modal-overlay').classList.contains('active') &&
  !documentStub.body.classList.contains('modal-open');
function click(id) {
  const handlers = (el(id).__listeners || {})['click'] || [];
  handlers.forEach(fn => fn({ target: el(id) }));
}

/* Dispara el flujo real de importación: el listener `change` de #hist-imp-file. */
function importar(archivo) {
  const input = el('hist-imp-file');
  const handlers = (input.__listeners || {})['change'] || [];
  check('el listener change de #hist-imp-file está bindeado', handlers.length === 1,
    'listeners=' + handlers.length);
  input.files = [archivo];
  ultimoReader = null;
  handlers.forEach(fn => fn({ target: input }));
  return input;
}

function respaldoValido(unMovimiento) {
  const st = engine.createInitialState();
  if (unMovimiento) {
    engine.appendMovement(st, {
      date: '2026-01-10',
      type: 'legacy',
      in: { account: null, currency: 'VES', amount: 28000 },
      out: null,
      note: 'respaldo válido',
      meta: {}
    });
  }
  return engine.exportState(st);
}

(async () => {
  check('CT queda expuesto y #hist-imp-file bindeado por bindHistorico()',
    !!CT && typeof CT.migrateLegacy === 'function' && typeof CT.showMessageAction === 'function');
  const t0 = Date.now();
  while (!(CT.S && CT.S.ledger && CT.S.fx && CT.S.rates)) {
    if (Date.now() - t0 > 5000) { check('init() completa (ledger + fx)', false, 'timeout'); process.exit(1); }
    await new Promise(r => setTimeout(r, 10));
  }
  check('init() completa: ledger, fx y tasas cargados', true);
  check('#dialog-confirm nace oculto (no se abre solo)', modalCerradoLimpio());

  const ledgerInicial = CT.S.ledger;
  const movsIniciales = JSON.stringify(ledgerInicial.movements);

  /* ============ [1] Respaldo manipulado (hash roto) ============ */
  console.log('\n[1] Respaldo manipulado: toast + modal con el motivo exacto, libro intacto');
  const manipulado = respaldoValido(true);
  manipulado.movements[0].note = 'nota cambiada tras exportar';
  importar({ name: 'manipulado.json', __contenido: JSON.stringify(manipulado) });

  check('el FileReader recibió el archivo (flujo real de importación)', !!ultimoReader);
  check('el libro NO cambia: S.ledger es el mismo objeto y con los mismos movimientos',
    CT.S.ledger === ledgerInicial && JSON.stringify(CT.S.ledger.movements) === movsIniciales);
  check('se conserva el toast «Respaldo rechazado: <motivo>»',
    toastText() === 'Respaldo rechazado: Cadena de hashes inválida: el respaldo fue alterado.',
    JSON.stringify(toastText()));
  check('se abre #dialog-confirm con overlay y body.modal-open', modalAbierto());
  check('título «Respaldo rechazado» y mensaje con el motivo exacto del motor',
    el('dialog-confirm-title').textContent === 'Respaldo rechazado' &&
    el('dialog-confirm-message').textContent === 'Cadena de hashes inválida: el respaldo fue alterado.',
    JSON.stringify([el('dialog-confirm-title').textContent, el('dialog-confirm-message').textContent]));
  check('botón «Entendido» en btn-danger (sin btn-primary) y Cancelar oculto',
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === true,
    JSON.stringify([el('dialog-confirm-ok').textContent, el('dialog-confirm-ok').className,
      el('dialog-confirm-cancel').hidden]));

  click('dialog-confirm-ok');
  check('al pulsar Entendido el modal se cierra y limpia overlay/body.modal-open', modalCerradoLimpio());
  check('tras cerrar: el libro sigue intacto', CT.S.ledger === ledgerInicial &&
    JSON.stringify(CT.S.ledger.movements) === movsIniciales);

  /* Formato ajeno (no `consutasas/v2`): mismo tratamiento con el motivo del motor. */
  console.log('\n[1b] Respaldo con formato ajeno: motivo exacto en el modal');
  importar({ name: 'ajeno.json', __contenido: JSON.stringify({ format: 'otra-app/v1', movements: [] }) });
  check('formato ajeno: toast + modal con «Respaldo inválido: se espera `consutasas/v2` con movimientos.»',
    toastText() === 'Respaldo rechazado: Respaldo inválido: se espera `consutasas/v2` con movimientos.' &&
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'Respaldo rechazado' &&
    el('dialog-confirm-message').textContent === 'Respaldo inválido: se espera `consutasas/v2` con movimientos.',
    JSON.stringify([toastText(), el('dialog-confirm-message').textContent]));
  click('dialog-confirm-ok');
  check('formato ajeno: al cerrar el modal queda limpio y el libro intacto',
    modalCerradoLimpio() && CT.S.ledger === ledgerInicial);

  /* ============ [2] Archivo ilegible / JSON malformado ============ */
  console.log('\n[2] JSON malformado y archivo ilegible: toast + modal «JSON inválido»');
  importar({ name: 'roto.json', __contenido: '{ esto no es json' });
  check('JSON malformado: se conserva el toast «JSON inválido: no se pudo leer el archivo.»',
    toastText() === 'JSON inválido: no se pudo leer el archivo.', JSON.stringify(toastText()));
  check('JSON malformado: modal «JSON inválido» con «No se pudo leer el archivo.» y OK Entendido en danger',
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'JSON inválido' &&
    el('dialog-confirm-message').textContent === 'No se pudo leer el archivo.' &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    el('dialog-confirm-cancel').hidden === true,
    JSON.stringify([el('dialog-confirm').hidden, el('dialog-confirm-title').textContent,
      el('dialog-confirm-message').textContent]));
  check('JSON malformado: el libro queda intacto', CT.S.ledger === ledgerInicial &&
    JSON.stringify(CT.S.ledger.movements) === movsIniciales);
  click('dialog-confirm-ok');
  check('JSON malformado: Entendido cierra y limpia overlay/body.modal-open', modalCerradoLimpio());

  importar({ name: 'ilegible.json', __ilegible: true });
  check('FileReader onerror: mismo toast y mismo modal «JSON inválido» / «No se pudo leer el archivo.»',
    toastText() === 'JSON inválido: no se pudo leer el archivo.' &&
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'JSON inválido' &&
    el('dialog-confirm-message').textContent === 'No se pudo leer el archivo.',
    JSON.stringify([toastText(), el('dialog-confirm-title').textContent,
      el('dialog-confirm-message').textContent]));
  check('FileReader onerror: el libro queda intacto', CT.S.ledger === ledgerInicial &&
    JSON.stringify(CT.S.ledger.movements) === movsIniciales);
  click('dialog-confirm-ok');
  check('FileReader onerror: Entendido cierra y limpia overlay/body.modal-open', modalCerradoLimpio());

  /* ============ [3] Importación válida ============ */
  console.log('\n[3] Importación válida: sin modal, toast de éxito y libro reemplazado');
  const valido = respaldoValido(true);
  importar({ name: 'valido.json', __contenido: JSON.stringify(valido) });
  check('respaldo válido: NO se abre el modal', modal().hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));
  check('respaldo válido: toast de éxito con el conteo de movimientos',
    toastText() === 'Respaldo importado: 1 movimientos.', JSON.stringify(toastText()));
  check('respaldo válido: el libro se reemplaza por el importado (1 movimiento, cadena íntegra)',
    CT.S.ledger !== ledgerInicial && CT.S.ledger.movements.length === 1 &&
    engine.verifyChain(CT.S.ledger.movements) === true,
    'movs=' + CT.S.ledger.movements.length);

  /* ============ [3b] Respaldo válido pero falla el guardado ============ */
  console.log('\n[3b] Respaldo válido con engine.save fallando: S.ledger intacto y modal «No se pudo guardar el respaldo»');
  const ledgerAntesSave = CT.S.ledger;
  const movsAntesSave = JSON.stringify(CT.S.ledger.movements);
  const saveOriginal = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try {
    const validoSinMovs = respaldoValido(false);
    importar({ name: 'valido-save-falla.json', __contenido: JSON.stringify(validoSinMovs) });
  } finally {
    engine.save = saveOriginal;
  }
  check('save falla: se conserva el toast «No se pudo guardar el respaldo: disco lleno»',
    toastText() === 'No se pudo guardar el respaldo: disco lleno', JSON.stringify(toastText()));
  check('save falla: S.ledger NO se reemplaza (mismo objeto y mismos movimientos)',
    CT.S.ledger === ledgerAntesSave && JSON.stringify(CT.S.ledger.movements) === movsAntesSave &&
    CT.S.ledger.movements.length === 1,
    JSON.stringify([CT.S.ledger === ledgerAntesSave, CT.S.ledger.movements.length]));
  check('save falla: modal «No se pudo guardar el respaldo» con el motivo exacto, OK Entendido danger y Cancelar oculto',
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'No se pudo guardar el respaldo' &&
    el('dialog-confirm-message').textContent === 'disco lleno' &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    el('dialog-confirm-cancel').hidden === true,
    JSON.stringify([modal().hidden, el('dialog-confirm-title').textContent,
      el('dialog-confirm-message').textContent]));
  click('dialog-confirm-ok');
  check('save falla: al cerrar Entendido se limpia overlay/body.modal-open y el libro sigue intacto',
    modalCerradoLimpio() && CT.S.ledger === ledgerAntesSave &&
    JSON.stringify(CT.S.ledger.movements) === movsAntesSave);

  /* ============ [4] Migración v1 con error ============ */
  console.log('\n[4] Migración v1: error con modal, informativo solo como toast');
  sandbox.localStorage.setItem('consumo_operations', JSON.stringify([
    { fecha: '2026-01-05', origen: 'HACK', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2 }
  ]));
  const ledgerTrasImport = CT.S.ledger;
  CT.migrateLegacy();
  check('migración con error: toast «No se pudo migrar: <motivo>» y modal con el motivo exacto',
    toastText() === 'No se pudo migrar: Moneda inválida en out: null' &&
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'No se pudo migrar' &&
    el('dialog-confirm-message').textContent === 'Moneda inválida en out: null' &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    el('dialog-confirm-cancel').hidden === true,
    JSON.stringify([toastText(), el('dialog-confirm-title').textContent,
      el('dialog-confirm-message').textContent]));
  click('dialog-confirm-ok');
  check('migración con error: Entendido cierra y limpia overlay/body.modal-open', modalCerradoLimpio());
  check('migración con error: el libro queda intacto',
    CT.S.ledger === ledgerTrasImport && CT.S.ledger.movements.length === 1);

  /* ============ [4b] Lote de 3 ops con la 2ª inválida: atómico, 0 aplicadas ============ */
  console.log('\n[4b] Migración v1 atómica: lote de 3 ops con la 2ª inválida no deja migración parcial');
  const ledgerAntesLote = CT.S.ledger;
  const movsAntesLote = JSON.stringify(CT.S.ledger.movements);
  sandbox.localStorage.setItem('consumo_operations', JSON.stringify([
    { fecha: '2026-01-05', origen: 'PEN', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2 },
    { fecha: '2026-01-06', origen: 'HACK', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2 },
    { fecha: '2026-01-07', origen: 'PEN', destino: 'VES', sale: 50, saleRate: 3.7, entry: 13, entryRate: 14.2 }
  ]));
  CT.migrateLegacy();
  check('lote 3 ops: falla la 2ª con toast «No se pudo migrar: Moneda inválida en out: null» y modal',
    toastText() === 'No se pudo migrar: Moneda inválida en out: null' &&
    modalAbierto() &&
    el('dialog-confirm-title').textContent === 'No se pudo migrar' &&
    el('dialog-confirm-message').textContent === 'Moneda inválida en out: null',
    JSON.stringify([toastText(), el('dialog-confirm-title').textContent,
      el('dialog-confirm-message').textContent]));
  check('lote 3 ops: el libro conserva el MISMO objeto y 0 movimientos aplicados (ni el 1º ni el 3º)',
    CT.S.ledger === ledgerAntesLote && JSON.stringify(CT.S.ledger.movements) === movsAntesLote &&
    CT.S.ledger.movements.length === 1,
    JSON.stringify([CT.S.ledger === ledgerAntesLote, CT.S.ledger.movements.length,
      CT.S.ledger.movements.map(m => m.seq + ':' + m.type)]));
  click('dialog-confirm-ok');
  check('lote 3 ops: Entendido cierra y limpia overlay/body.modal-open', modalCerradoLimpio());

  sandbox.localStorage.removeItem('consumo_operations');
  CT.migrateLegacy();
  check('sin operaciones v1: el informativo sigue siendo solo toast (no abre modal)',
    toastText() === 'No hay operaciones v1 en este dispositivo.' &&
    modal().hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'),
    JSON.stringify([toastText(), modal().hidden]));

  console.log('\n===== INTEGRIDAD-UI: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
