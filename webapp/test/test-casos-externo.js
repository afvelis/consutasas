/* Casos: la selección de cuentas sobrevive a los repintados y el modal confirma
 * las cuentas que el usuario vio — `node webapp/test/test-casos-externo.js`.
 *
 * Bug de producto: `renderCuentaSelects()` repuebla los selects de cuenta en cada
 * `renderCasos()` / `renderTab('casos')` / `refreshRates()` (auto-refresh de 60 s,
 * visibilitychange, online/offline, afterLedgerMutation) y los reseteaba a las
 * cuentas primarias. El usuario elegía «— externo (sin cuenta) —» en «Cuenta desde
 * la que sales lo entregado» (#casos-cuenta-out), pasaba un rato o cambiaba de
 * pestaña, confirmaba, y el movimiento salía de la cuenta primaria sin avisar.
 * Además, con el modal de confirmación abierto, un auto-refresh podía cambiar la
 * selección antes de pulsar «Confirmar y registrar».
 *
 * Se cubre:
 *   1. regresión: `''` (externo) sobrevive a renderTab('casos'); un id no primario
 *      también, y el lado `in` conserva igual (USD/USD);
 *   2. flujo completo: monto 10, out externo, tras los repintados →
 *      registrarCaso() + confirmarOperacion() graba in PERÚ 10 PEN y out sin cuenta
 *      (null) en VES, y la banda de alertas lo reporta (1 movimiento sin cuenta,
 *      lado salida) con tarjeta informativa SIN botones;
 *   3. snapshot al confirmar: con el modal abierto se cambia el DOM de
 *      #casos-cuenta-out (refresh simulado) y la operación sale con la cuenta
 *      capturada (null), no con la que dejó el refresh;
 *   4. cambio de par/moneda: si la moneda del lado cambia, el selector vuelve a la
 *      primaria (no se conserva una selección de otra moneda);
 *   5. modo USD/USD (rama Zelle de confirmarOperacion, sin escenario): captura y
 *      valida las mismas cuentas.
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

/* El test nunca debe quedarse colgado: guard duro de 20 s. */
const guard = setTimeout(function () {
  console.error('\n===== CASOS-EXTERNO: TIMEOUT (>20 s) =====');
  process.exit(1);
}, 20000);
guard.unref();

async function until(fn, ms) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > (ms || 5000)) return false;
    await new Promise(r => setTimeout(r, 10));
  }
  return true;
}

/* ================= fixture del snapshot ================= */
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

/* ================= DOM simulado ================= */
function makeEl(id) {
  const listeners = {};
  const attrs = {};
  let cls = '';
  const el = {
    id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
    files: [], options: [], selectedIndex: 0, _html: '',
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
const dynEls = []; // elementos creados vía createElement (p. ej. el toast)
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
documentStub.getElementById('dialog-alertas').hidden = true;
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

const sandbox = {
  document: documentStub,
  localStorage: mkStore(),
  sessionStorage: mkStore(),
  location: { hostname: 'localhost' },
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(FIXTURE) }),
  setInterval: () => 0,
  setTimeout, clearTimeout,
  console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, parseFloat, parseInt, isNaN,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  FileReader: function () {},
  CTEngine: engine
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.window = sandbox;
sandbox.addEventListener = function (type, fn) {
  sandbox.listeners = sandbox.listeners || {};
  sandbox.listeners[type] = (sandbox.listeners[type] || []).concat(fn);
};

try {
  vm.createContext(sandbox);
  vm.runInContext(appSrc, sandbox, { filename: 'app.js' });
} catch (e) {
  check('app.js evalúa sin lanzar', false, e.message);
  console.error('\n===== CASOS-EXTERNO: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const value = id => String(el(id).value);
const resumenText = () => el('alertas-resumen').textContent;
const panelHtml = () => el('alertas-panel').innerHTML;

/* Click real en «Confirmar y registrar»: bindConfirmDialog() enganchó confirmarOperacion. */
function confirmar() {
  const handlers = (el('confirm-ok').__listeners || {}).click || [];
  if (handlers.length === 0) return false;
  handlers.forEach(fn => fn());
  return el('dialog-confirm-op').hidden === true;
}

/* Tarjeta del movimiento alertado dentro del panel de alertas (desde el texto
 * «Movimiento #N» hasta el cierre de su <div class="alert-card">). */
function tarjetaMovimiento(html, seq) {
  const i = html.indexOf('Movimiento #' + seq);
  if (i < 0) return null;
  const start = html.lastIndexOf('<div class="alert-card', i);
  const end = html.indexOf('</div>', i);
  return html.slice(start, end < 0 ? html.length : end + 6);
}

(async () => {
  check('CT queda expuesto (renderTab / registrarCaso / confirmarOperacion)',
    !!CT && typeof CT.renderTab === 'function' && typeof CT.registrarCaso === 'function' &&
    typeof CT.confirmarOperacion === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;

  /* ============ [1] Regresión: el repintado no roba la selección ============ */
  console.log('\n[1] La selección de cuentas sobrevive a renderTab / renderCasos / afterLedgerMutation');
  CT.parts.casos();
  check('estado inicial del caso: VES/PEN ba-fwd (deposita PEN, entrega VES)',
    CT.S.pairKey === 'VES/PEN' && CT.S.modo && CT.S.modo.id === 'ba-fwd',
    CT.S.pairKey + ' / ' + (CT.S.modo && CT.S.modo.id));
  check('estado inicial: out arranca en la primaria VES (provincial)', value('casos-cuenta-out') === 'provincial',
    JSON.stringify(value('casos-cuenta-out')));
  check('estado inicial: in arranca en la primaria PEN (peru)', value('casos-cuenta-in') === 'peru',
    JSON.stringify(value('casos-cuenta-in')));

  el('casos-cuenta-out').value = ''; // «— externo (sin cuenta) —»
  CT.renderTab('casos');
  check('tras renderTab(\'casos\') el out sigue en externo (\'\')',
    value('casos-cuenta-out') === '', JSON.stringify(value('casos-cuenta-out')));
  CT.renderCasos();
  check('tras renderCasos() el out sigue en externo', value('casos-cuenta-out') === '',
    JSON.stringify(value('casos-cuenta-out')));
  CT.afterLedgerMutation(); // camino de las mutaciones del libro
  CT.renderTab('casos');
  check('tras afterLedgerMutation() + renderTab el out sigue en externo',
    value('casos-cuenta-out') === '', JSON.stringify(value('casos-cuenta-out')));
  check('el in no se movió: sigue en peru', value('casos-cuenta-in') === 'peru',
    JSON.stringify(value('casos-cuenta-in')));
  check('las opciones del select de out siguen incluyendo «— externo (sin cuenta) —»',
    /value=""[^>]*>— externo \(sin cuenta\) —/.test(el('casos-cuenta-out').innerHTML),
    el('casos-cuenta-out').innerHTML.slice(0, 200));

  /* Un id no primario también sobrevive (mercantil es VES, no primaria). */
  el('casos-cuenta-out').value = 'mercantil';
  CT.renderTab('casos');
  check('un id no primario (mercantil) también sobrevive al repintado',
    value('casos-cuenta-out') === 'mercantil', JSON.stringify(value('casos-cuenta-out')));

  /* El lado `in` conserva igual: en USD/USD hay varias cuentas USD. */
  CT.selectPair('USD/USD');
  CT.renderTab('casos');
  el('casos-cuenta-in').value = 'binance';
  el('casos-cuenta-out').value = '';
  CT.renderTab('casos');
  check('USD/USD: el lado in conserva una cuenta no primaria (binance) y el out el externo',
    value('casos-cuenta-in') === 'binance' && value('casos-cuenta-out') === '',
    JSON.stringify({ in: value('casos-cuenta-in'), out: value('casos-cuenta-out') }));

  /* ============ [2] Flujo completo con out externo ============ */
  console.log('\n[2] Monto 10 con out externo: el movimiento sale sin cuenta y la banda lo avisa');
  CT.selectPair('VES/PEN');
  CT.renderTab('casos');
  el('casos-monto').value = '10';
  el('casos-cuenta-in').value = 'peru';
  el('casos-cuenta-out').value = '';
  CT.renderTab('casos'); // repintado (auto-refresh) antes de registrar
  CT.renderResultado();
  check('antes de registrar: in peru, out externo, monto 10',
    value('casos-cuenta-in') === 'peru' && value('casos-cuenta-out') === '' && value('casos-monto') === '10',
    JSON.stringify({ in: value('casos-cuenta-in'), out: value('casos-cuenta-out'), monto: value('casos-monto') }));

  const movsAntes = st.movements.length;
  CT.registrarCaso();
  check('el modal de confirmación se abre', el('dialog-confirm-op').hidden === false);
  check('confirmar registra UN movimiento', confirmar() && st.movements.length === movsAntes + 1,
    movsAntes + ' → ' + st.movements.length);

  const mv = st.movements[st.movements.length - 1];
  check('movimiento: operation con in.account=peru, in.amount=10 en PEN',
    mv.type === 'operation' && mv.in.account === 'peru' && mv.in.amount === 10 && mv.in.currency === 'PEN',
    JSON.stringify(mv.in));
  check('movimiento: out SIN cuenta (null) en VES',
    mv.out.account === null && mv.out.currency === 'VES' && mv.out.amount > 0,
    JSON.stringify(mv.out));

  const alertas = engine.alertasMovimientos(st);
  check('CTEngine.alertasMovimientos reporta el movimiento sin cuenta en la salida',
    alertas.sinCuenta.length === 1 && alertas.sinCuenta[0].seq === mv.seq &&
    alertas.sinCuenta[0].lado === 'salida',
    JSON.stringify(alertas.sinCuenta));
  check('la banda #alertas-resumen dice «1 movimiento sin cuenta»',
    /1 movimiento sin cuenta/.test(resumenText()), resumenText());
  const panel = panelHtml();
  const tarjeta = tarjetaMovimiento(panel, mv.seq);
  check('el panel pinta la tarjeta del movimiento sin cuenta («la salida no tiene cuenta»)',
    !!tarjeta && /la salida no tiene cuenta/.test(tarjeta), tarjeta || panel);
  check('la tarjeta del movimiento sin cuenta no ofrece botones',
    !!tarjeta && tarjeta.indexOf('<button') < 0 && tarjeta.indexOf('data-aid') < 0, tarjeta || panel);

  /* ============ [3] Snapshot de cuentas al abrir el modal ============ */
  console.log('\n[3] Snapshot al confirmar: un refresh con el modal abierto no cambia la cuenta');
  CT.renderTab('casos');
  check('estado previo: out en externo', value('casos-cuenta-out') === '',
    JSON.stringify(value('casos-cuenta-out')));
  CT.registrarCaso();
  check('modal abierto con out externo', el('dialog-confirm-op').hidden === false);
  /* Refresh simulado: el DOM del select pasa a la primaria VES antes de confirmar. */
  el('casos-cuenta-out').value = 'provincial';
  const movsAntesSnap = st.movements.length;
  check('confirmar registra el movimiento', confirmar() && st.movements.length === movsAntesSnap + 1,
    movsAntesSnap + ' → ' + st.movements.length);
  const mvSnap = st.movements[st.movements.length - 1];
  check('el movimiento usa la cuenta capturada al abrir el modal: out.account === null (no provincial)',
    mvSnap.out.account === null && mvSnap.out.currency === 'VES', JSON.stringify(mvSnap.out));
  check('el in capturado sigue siendo peru', mvSnap.in.account === 'peru', JSON.stringify(mvSnap.in));
  check('tras confirmar, el modal se cierra y limpia la foto pendiente',
    el('dialog-confirm-op').hidden === true);
  /* Cancelar también limpia la foto: reabrir y cancelar no arrastra cuentas viejas. */
  CT.renderTab('casos');
  el('casos-cuenta-out').value = 'mercantil';
  CT.registrarCaso();
  ((el('confirm-cancel').__listeners || {}).click || []).forEach(fn => fn());
  check('cancelar cierra el modal', el('dialog-confirm-op').hidden === true);
  CT.renderTab('casos');
  check('tras cancelar, la selección del formulario sigue siendo la del usuario (mercantil)',
    value('casos-cuenta-out') === 'mercantil', JSON.stringify(value('casos-cuenta-out')));

  /* ============ [4] Cambio de par / de moneda → primaria ============ */
  console.log('\n[4] Cambio de par con otra moneda: el selector vuelve a la primaria');
  el('casos-cuenta-out').value = 'mercantil'; // VES, no primaria
  CT.renderTab('casos');
  CT.selectPair('PEN/COP'); // modo por defecto ba-fwd: deposita COP, entrega PEN
  CT.renderTab('casos');
  check('PEN/COP: el par nuevo entrega PEN (no VES)', CT.S.pairKey === 'PEN/COP' &&
    CT.S.modo && CT.S.modo.dir === 'BA', CT.S.pairKey + ' / ' + (CT.S.modo && CT.S.modo.id));
  check('cambio de par: el out vuelve a la primaria de su moneda (peru)',
    value('casos-cuenta-out') === 'peru', JSON.stringify(value('casos-cuenta-out')));
  check('cambio de par: el in vuelve a la primaria de su moneda (colombia)',
    value('casos-cuenta-in') === 'colombia', JSON.stringify(value('casos-cuenta-in')));
  /* Aunque un lado comparta moneda con el par anterior, el cambio de par resetea. */
  CT.selectPair('VES/COP'); // entrega VES (misma moneda out que VES/PEN)
  CT.renderTab('casos');
  el('casos-cuenta-out').value = '';
  CT.selectPair('VES/PEN'); // vuelve a entregar VES
  CT.renderTab('casos');
  check('cambio de par con la misma moneda out: el out vuelve a la primaria (provincial), no conserva externo',
    value('casos-cuenta-out') === 'provincial', JSON.stringify(value('casos-cuenta-out')));
  /* Cambio de modo que invierte las monedas del par (misma pareja VES/PEN). */
  el('casos-cuenta-out').value = '';
  CT.renderTab('casos');
  CT.setModo('ab-fwd'); // ahora deposita VES y entrega PEN
  check('cambio de modo con otra moneda out: el out vuelve a la primaria de PEN (peru)',
    value('casos-cuenta-out') === 'peru', JSON.stringify(value('casos-cuenta-out')));
  CT.setModo('ba-fwd'); // restaurar el modo por defecto del par

  /* ============ [5] USD/USD (rama sin escenario de confirmarOperacion) ============ */
  console.log('\n[5] USD/USD: misma captura de cuentas para la rama Zelle');
  CT.selectPair('USD/USD');
  CT.renderTab('casos');
  el('casos-cuenta-in').value = 'zelle';
  el('casos-cuenta-out').value = '';
  CT.renderTab('casos'); // repintado: externo sobrevive
  check('USD/USD: out externo sobrevive al repintado', value('casos-cuenta-out') === '',
    JSON.stringify(value('casos-cuenta-out')));
  el('casos-monto').value = '100';
  CT.renderResultado();
  CT.registrarCaso();
  check('USD/USD: el modal de confirmación se abre', el('dialog-confirm-op').hidden === false);
  el('casos-cuenta-out').value = 'panama'; // refresh simulado antes de confirmar
  const movsAntesZ = st.movements.length;
  check('USD/USD: confirmar registra el movimiento', confirmar() && st.movements.length === movsAntesZ + 1,
    movsAntesZ + ' → ' + st.movements.length);
  const mvZ = st.movements[st.movements.length - 1];
  check('USD/USD: in capturado zelle y out capturado sin cuenta (null), no panama',
    mvZ.in.account === 'zelle' && mvZ.in.currency === 'USD' &&
    mvZ.out.account === null && mvZ.out.currency === 'USD',
    JSON.stringify({ in: mvZ.in, out: mvZ.out }));
  const alertasZ = engine.alertasMovimientos(st);
  check('USD/USD: el movimiento sin cuenta se suma a las alertas del motor',
    alertasZ.sinCuenta.length === 3 && alertasZ.sinCuenta[2].seq === mvZ.seq &&
    alertasZ.sinCuenta[2].lado === 'salida',
    JSON.stringify(alertasZ.sinCuenta));

  console.log('\n===== CASOS-EXTERNO: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
