/* Pruebas de los AVISOS DE ERROR de acciones explícitas — `node webapp/test/test-avisos-error-ui.js`.
 *
 * `avisoError(titulo, mensaje)` conserva el toast (compatibilidad con los tests y
 * conducta previa) y abre ADEMÁS el modal de alerta de la app (#dialog-confirm vía
 * showMessageAction, botón único «Entendido» en danger). El overlay es genérico: si
 * ya había un modal abierto debajo (ajuste de saldo, compensar, préstamo, cobro…), al
 * cerrar el aviso se preservan overlay y body.modal-open; si el aviso salió desde
 * <main> (sin modal debajo), se limpian.
 *
 * Cobertura representativa:
 *   1. Casos / registro: falta identificar monedas y cotización inválida → toast +
 *      modal «Error en el caso» / «No se pudo registrar»; al cerrar desde main queda
 *      overlay limpio;
 *   2. Ajustar saldo: fallo simulado de engine.save → modal «No se pudo guardar el
 *      saldo» sobre #dialog-saldo-cuenta; al cerrar el aviso el modal de saldo sigue
 *      abierto con overlay, y al cancelarlo se limpia;
 *   3. Compensar descubierto: validación inválida («Datos inválidos») y fallo de
 *      guardado («No se pudo compensar») → modal sobre #dialog-compensar, que se
 *      conserva con overlay al cerrar el aviso;
 *   4. Préstamos / cobro: sin tasas al abrir préstamo, fallo al guardar préstamo y
 *      cobro de préstamo inexistente → modal con su título; overlay preservado sobre
 *      #dialog-prestamo y limpio tras cancelar;
 *   5. Histórico: fallo al guardar reversa, cerrar mes sin mes elegido y fallo de
 *      closePeriod → modal «No se pudo registrar la reversa» / «No se pudo cerrar el
 *      mes»; al cerrar cada aviso se limpia overlay.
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
async function until(fn, ms) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > (ms || 5000)) return false;
    await new Promise(r => setTimeout(r, 10));
  }
  return true;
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

/* ---------- DOM simulado (con listeners y nodos «Corregir» del histórico) ---------- */
function makeEl(id) {
  const listeners = {};
  const attrs = {};
  let cls = '';
  const el = {
    id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
    disabled: false, checked: false, files: [], options: [], selectedIndex: 0, _html: '',
    __buttons: null,
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); this.__buttons = null; },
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
    querySelectorAll(sel) {
      if (sel === '[data-correct-seq]') {
        if (!el.__buttons) {
          el.__buttons = [];
          const re = /data-correct-seq="([^"]+)"/g;
          let m;
          while ((m = re.exec(el._html || ''))) {
            const seq = m[1];
            const node = {
              dataset: { correctSeq: seq },
              __listeners: {},
              getAttribute(k) { return k === 'data-correct-seq' ? seq : null; },
              addEventListener(type, fn) {
                (node.__listeners[type] = node.__listeners[type] || []).push(fn);
              }
            };
            el.__buttons.push(node);
          }
        }
        return el.__buttons;
      }
      return [];
    },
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
/* En index.html los modales nacen ocultos; el stub no parsea atributos. */
['dialog-alertas', 'dialog-confirm', 'dialog-capital-wrap', 'dialog-confirm-op',
  'dialog-pago-persona', 'dialog-saldo-cuenta', 'dialog-prestamo', 'dialog-cobro',
  'dialog-compensar', 'dialog-informe-persona', 'dialog-historial-pagos', 'dialog-contrib',
  'dialog-withdraw', 'dialog-convert', 'dialog-flujo-interno', 'dialog-reiniciar']
  .forEach(id => { documentStub.getElementById(id).hidden = true; });

const mkStore = () => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  };
};

const sandbox = {
  document: documentStub,
  localStorage: mkStore(),
  sessionStorage: mkStore(),
  location: { hostname: 'localhost' },
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(FIXTURE) }),
  setInterval: () => 0,
  setTimeout, clearTimeout,
  console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, RegExp,
  parseFloat, parseInt, isNaN, isFinite,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  FileReader: function () {},
  CTEngine: engine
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
  console.error('\n===== AVISOS-ERROR-UI: 0/1 OK, 1 fallida =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const toastText = () => {
  const t = dynEls.filter(e => e.id === 'toast')[0];
  return t ? t.textContent : '';
};
function fire(id, type, ev) {
  const handlers = (el(id).__listeners || {})[type] || [];
  handlers.forEach(fn => fn(ev || { target: el(id) }));
}
function click(id) { fire(id, 'click', { target: el(id) }); }
function setVal(id, v, type) { el(id).value = v; fire(id, type || 'input', { target: el(id) }); }
function overlayActivo() {
  return el('modal-overlay').classList.contains('active') &&
    documentStub.body.classList.contains('modal-open');
}
function overlayLimpio() {
  return !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open');
}
function detalleAviso() {
  return JSON.stringify({
    hidden: el('dialog-confirm').hidden,
    titulo: el('dialog-confirm-title').textContent,
    mensaje: el('dialog-confirm-message').textContent,
    ok: el('dialog-confirm-ok').textContent,
    clase: el('dialog-confirm-ok').className,
    cancelHidden: el('dialog-confirm-cancel').hidden,
    toast: toastText()
  });
}
function esAviso(titulo, motivo, toastEsperado) {
  const toast = toastEsperado == null ? motivo : toastEsperado;
  return el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === titulo &&
    el('dialog-confirm-message').textContent === motivo &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === true &&
    toastText() === toast;
}

(async () => {
  check('CT queda expuesto con avisoError y showConfirmAction', !!CT &&
    typeof CT.avisoError === 'function' && typeof CT.showConfirmAction === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  /* ============ [1] Casos: errores de monedas y cotización ============ */
  console.log('\n[1] Casos: error al identificar monedas y cotización inválida → toast + modal');
  CT.S.pairKey = null;
  CT.registrarCaso();
  const msgMonedas = 'Error: no se pudo identificar las monedas del caso.';
  check('sin monedas: aviso modal «Error en el caso» con el motivo y el toast exacto',
    esAviso('Error en el caso', msgMonedas), detalleAviso());
  check('sin monedas: overlay activo y body.modal-open mientras el aviso está abierto', overlayActivo());
  click('dialog-confirm-ok');
  check('al cerrar el aviso desde main: modal oculto y overlay/body limpios',
    el('dialog-confirm').hidden === true && overlayLimpio(), detalleAviso());

  CT.S.pairKey = 'VES/PEN';
  CT.S.modo = { dir: 'AB', _fwd: true };
  el('casos-monto').value = '';
  CT.registrarCaso();
  const msgCot = 'Monto a depositar inválido.';
  check('cotización inválida: aviso modal «No se pudo registrar» con el error del motor y toast',
    esAviso('No se pudo registrar', msgCot), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso de cotización deja overlay/body limpios', overlayLimpio());

  /* ============ [2] Ajustar saldo: error al guardar sobre el modal de saldo ============ */
  console.log('\n[2] Ajustar saldo: fallo de guardado → modal sobre #dialog-saldo-cuenta y overlay preservado');
  const stSaldo = engine.createInitialState();
  engine.appendMovement(stSaldo, {
    date: '2026-01-10', type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    meta: { ambito: 'negocio' }
  });
  CT.S.ledger = stSaldo;
  CT.renderCuentas();
  fire('cuentas-lista', 'click', {
    target: { closest: sel => sel === '[data-ajustar]' ? { dataset: { ajustar: 'zelle' } } : null }
  });
  check('se abre #dialog-saldo-cuenta con overlay', el('dialog-saldo-cuenta').hidden === false && overlayActivo());
  setVal('saldo-nuevo', '120', 'input');
  const saveOrigSaldo = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try { click('saldo-guardar'); } finally { engine.save = saveOrigSaldo; }
  const msgSaldo = 'No se pudo registrar el saldo: disco lleno';
  check('fallo al guardar saldo: aviso modal «No se pudo guardar el saldo» con el motivo y toast',
    esAviso('No se pudo guardar el saldo', msgSaldo), detalleAviso());
  check('el modal de saldo sigue visible debajo con overlay/body.modal-open',
    el('dialog-saldo-cuenta').hidden === false && overlayActivo());
  click('dialog-confirm-ok');
  check('al cerrar el aviso, #dialog-saldo-cuenta sigue abierto con overlay y body.modal-open',
    el('dialog-confirm').hidden === true && el('dialog-saldo-cuenta').hidden === false && overlayActivo(),
    JSON.stringify([el('dialog-confirm').hidden, el('dialog-saldo-cuenta').hidden,
      el('modal-overlay').className, documentStub.body.className]));
  click('saldo-cancelar');
  check('al cerrar el modal de saldo, overlay y body.modal-open se limpian',
    el('dialog-saldo-cuenta').hidden === true && overlayLimpio());

  /* ============ [3] Compensar descubierto: validación y fallo de guardado ============ */
  console.log('\n[3] Compensar: validación inválida y fallo de guardado → aviso sobre #dialog-compensar');
  const stComp = engine.createInitialState();
  engine.appendMovement(stComp, {
    date: '2026-01-10', type: 'contribution',
    in: { account: 'panama', currency: 'USD', amount: 200, rateAt: 1 },
    meta: { ambito: 'negocio' }
  });
  engine.appendMovement(stComp, {
    date: '2026-01-11', type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    meta: { ambito: 'negocio' }
  });
  CT.S.ledger = stComp;
  CT.S.fx = engine.buildFx(FIXTURE);
  CT.renderTesoreria();
  fire('tesoreria-tabla', 'click', {
    target: { closest: sel => sel === '[data-compensar]' ? { dataset: { compensar: 'zelle' } } : null }
  });
  check('se abre #dialog-compensar con overlay', el('dialog-compensar').hidden === false && overlayActivo());
  el('comp-cuenta').value = 'panama';
  fire('comp-cuenta', 'change', { target: el('comp-cuenta') });
  setVal('comp-monto', '0', 'input');
  click('comp-ok');
  check('compensar con monto inválido: aviso modal «Datos inválidos» con el motivo y toast',
    esAviso('Datos inválidos', 'Revisá el monto, la tasa y el saldo de la cuenta de pago.'), detalleAviso());
  check('el modal de compensar sigue visible debajo con overlay', el('dialog-compensar').hidden === false && overlayActivo());
  click('dialog-confirm-ok');
  check('al cerrar el aviso, #dialog-compensar sigue abierto con overlay',
    el('dialog-confirm').hidden === true && el('dialog-compensar').hidden === false && overlayActivo());
  setVal('comp-monto', '100', 'input');
  const saveOrigComp = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try { click('comp-ok'); } finally { engine.save = saveOrigComp; }
  check('compensar con fallo de guardado: aviso modal «No se pudo compensar» con el motivo y toast',
    esAviso('No se pudo compensar', 'No se pudo registrar: disco lleno'), detalleAviso());
  check('el modal de compensar sigue visible debajo con overlay', el('dialog-compensar').hidden === false && overlayActivo());
  click('dialog-confirm-ok');
  check('al cerrar el aviso, #dialog-compensar sigue abierto con overlay',
    el('dialog-confirm').hidden === true && el('dialog-compensar').hidden === false && overlayActivo());
  click('comp-cancel');
  check('al cancelar compensar, overlay y body.modal-open se limpian',
    el('dialog-compensar').hidden === true && overlayLimpio());

  /* ============ [4] Préstamos / cobro: errores → aviso ============ */
  console.log('\n[4] Préstamos y cobro: sin tasas, fallo al guardar préstamo y cobro inexistente');
  const stPres = engine.createInitialState();
  engine.appendMovement(stPres, {
    date: '2026-01-10', type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 500, rateAt: 1 },
    meta: { ambito: 'negocio' }
  });
  CT.S.ledger = stPres;
  const fxPres = engine.buildFx(FIXTURE);
  CT.S.fx = null;
  click('btn-nuevo-prestamo');
  check('abrir préstamo sin tasas: aviso modal «No se pudo crear el préstamo» con el motivo y toast',
    esAviso('No se pudo crear el préstamo', 'Faltan las tasas para valorar el prestamo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('sin modal debajo, al cerrar el aviso se limpia overlay/body', overlayLimpio());
  CT.S.fx = fxPres;

  click('btn-nuevo-prestamo');
  check('se abre #dialog-prestamo con overlay', el('dialog-prestamo').hidden === false && overlayActivo());
  setVal('pr-persona', 'Ana', 'input');
  setVal('pr-monto', '30', 'input');
  el('pr-cuenta').value = 'zelle';
  fire('pr-cuenta', 'change', { target: el('pr-cuenta') });
  const saveOrigPres = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try { click('pr-ok'); } finally { engine.save = saveOrigPres; }
  check('fallo al guardar préstamo: aviso modal «No se pudo registrar» con el motivo y toast',
    esAviso('No se pudo registrar', 'No se pudo registrar: disco lleno'), detalleAviso());
  check('el modal de préstamo sigue visible debajo con overlay', el('dialog-prestamo').hidden === false && overlayActivo());
  click('dialog-confirm-ok');
  check('al cerrar el aviso, #dialog-prestamo sigue abierto con overlay',
    el('dialog-confirm').hidden === true && el('dialog-prestamo').hidden === false && overlayActivo());
  click('pr-cancel');
  check('al cancelar el préstamo, overlay y body.modal-open se limpian',
    el('dialog-prestamo').hidden === true && overlayLimpio());

  fire('prestamos-tabla', 'click', {
    target: { closest: sel => sel === '[data-cobrar]' ? { dataset: { cobrar: 'no-existe' } } : null }
  });
  check('cobrar préstamo inexistente: aviso modal «No se pudo cobrar» con «Prestamo no encontrado.» y toast',
    esAviso('No se pudo cobrar', 'Prestamo no encontrado.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso de cobro desde main deja overlay/body limpios', overlayLimpio());

  /* ============ [5] Histórico: reversa y cierre de mes ============ */
  console.log('\n[5] Histórico: fallo de reversa, cerrar mes sin mes y fallo de closePeriod');
  const stHist = engine.createInitialState();
  engine.appendMovement(stHist, {
    date: '2026-01-10', type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    out: { account: 'panama', currency: 'USD', amount: 90, rateAt: 1 },
    note: 'trade prueba', meta: {}
  });
  CT.S.ledger = stHist;
  CT.S.fx = engine.buildFx(FIXTURE);
  CT.renderHistorico();
  const btnCorr = el('hist-lista').querySelectorAll('[data-correct-seq]')[0];
  check('el botón «Corregir» del histórico está bindeado', !!(btnCorr && btnCorr.__listeners.click && btnCorr.__listeners.click.length));
  btnCorr.__listeners.click.forEach(fn => fn({ target: btnCorr }));
  check('«Corregir» abre la confirmación de reversa', el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'Corregir operación');
  const saveOrigHist = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try { click('dialog-confirm-ok'); } finally { engine.save = saveOrigHist; }
  check('fallo al guardar reversa: aviso modal «No se pudo registrar la reversa» con el motivo y toast',
    esAviso('No se pudo registrar la reversa', 'No se pudo registrar reversa: disco lleno'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso de reversa limpia overlay/body', overlayLimpio());

  el('hist-cierre-mes').value = '';
  click('hist-cerrar');
  check('cerrar mes sin mes elegido: aviso modal «No se pudo cerrar el mes» con el motivo y toast',
    esAviso('No se pudo cerrar el mes', 'No hay mes para cerrar.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso de mes sin mes limpia overlay/body', overlayLimpio());

  el('hist-cierre-mes').value = '2025-12';
  click('hist-cerrar');
  check('«Cerrar mes» abre la confirmación de la app', el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'Cerrar mes');
  const closeOrig = engine.closePeriod;
  engine.closePeriod = function () { throw new Error('periodo roto'); };
  try { click('dialog-confirm-ok'); } finally { engine.closePeriod = closeOrig; }
  check('fallo de closePeriod: aviso modal «No se pudo cerrar el mes» con el motivo y toast',
    esAviso('No se pudo cerrar el mes', 'No se pudo cerrar: periodo roto'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso de closePeriod limpia overlay/body', overlayLimpio());

  console.log('\n===== AVISOS-ERROR-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
