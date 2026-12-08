/* Regression tests for the confirmation modal inputs — `node webapp/test/test-modal-inputs.js`.
 *
 * Bug de producto: showConfirmDialog() poblaba los <input type="number"> con
 * fmtEN(), que produce "26,784.00". Un input numérico rechaza ese string (queda
 * VACÍO) y, si algún día el valor sobreviviera, parseFloat("26,784.00".replace(',','.'))
 * daba 26.78. Aquí se cubre:
 *   1. el modal escribe el valor "machine" ("26784.00", sin comas) en los inputs;
 *   2. también con importes de 7 cifras (1.081.457,14 → "1081457.14");
 *   3. Number(input.value) es finito y > 0 (antes: '' → 0/NaN);
 *   4. parseNumInput() tolera "26,784.00", "26.784,00", "26784.00" y devuelve NaN
 *      sin número utilizable;
 *   5. el desglose visual sigue en formato es-VE (Bs 26.784,00);
 *   6. confirmar el modal registra UN movimiento con out.amount === 26784 (no 26.78);
 *   7. confirmar con un monto ≤ 0 (0 / -5) no registra nada: el diálogo queda
 *      abierto y se emite el toast (el request no llega al motor).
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
  console.error('\n===== MODAL-INPUTS: TIMEOUT (>20 s) =====');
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
  console.error('\n===== MODAL-INPUTS: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const txt = id => String(el(id).value);
// El toast se crea con document.createElement('div') y luego recibe id='toast';
// dynEls permite leerlo aunque el stub no lo enganche al árbol (patrón de tasas-tests.js).
const getToast = () => dynEls.filter(e => e.id === 'toast')[0] || null;
const toastText = () => (getToast() ? getToast().textContent : '');
const clearToast = () => { const t = getToast(); if (t) t.textContent = ''; };
// Alias con guarda: si el helper falta (regresión), los checks salen ✗ en vez de
// reventar el archivo con un TypeError y ocultar el resto de la evidencia.
const numInput = (n, dec) => (typeof CT.numInput === 'function' ? CT.numInput(n, dec) : '«numInput ausente»');
const parseNumInput = v => (typeof CT.parseNumInput === 'function' ? CT.parseNumInput(v) : NaN);

(async () => {
  check('CT queda expuesto (numInput / parseNumInput)', !!CT && typeof CT.numInput === 'function' && typeof CT.parseNumInput === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  /* ===== helpers puros: numInput / parseNumInput ===== */
  console.log('\n[Test] numInput() y parseNumInput()');
  check('numInput(26784) = "26784.00" (sin separador de miles)', numInput(26784, 2) === '26784.00', numInput(26784, 2));
  check('numInput(1081457.14) = "1081457.14"', numInput(1081457.14, 2) === '1081457.14', numInput(1081457.14, 2));
  check('numInput(NaN) = "" (no inventa)', numInput(NaN, 2) === '', JSON.stringify(numInput(NaN, 2)));
  check('numInput produce un valor que un input[type=number] SÍ acepta', /^-?\d+(\.\d+)?$/.test(numInput(26784, 2)), numInput(26784, 2));

  check('parseNumInput("26,784.00") = 26784', parseNumInput('26,784.00') === 26784, String(parseNumInput('26,784.00')));
  check('parseNumInput("26.784,00") = 26784', parseNumInput('26.784,00') === 26784, String(parseNumInput('26.784,00')));
  check('parseNumInput("26784.00") = 26784', parseNumInput('26784.00') === 26784, String(parseNumInput('26784.00')));
  check('parseNumInput("") es NaN', Number.isNaN(parseNumInput('')), String(parseNumInput('')));
  check('parseNumInput("abc") es NaN', Number.isNaN(parseNumInput('abc')), String(parseNumInput('abc')));
  check('parseNumInput(null/undefined) es NaN', Number.isNaN(parseNumInput(null)) && Number.isNaN(parseNumInput(undefined)));

  /* ===== modal: importe >= 1.000 → valor machine, no vacío ===== */
  console.log('\n[Test] showConfirmDialog puebla los inputs en formato machine');
  CT.parts.casos();
  check('estado inicial del caso: VES/PEN ba-fwd', CT.S.pairKey === 'VES/PEN' && CT.S.modo && CT.S.modo.id === 'ba-fwd',
    CT.S.pairKey + ' / ' + (CT.S.modo && CT.S.modo.id));

  // Ads que producen compra 3,75 / venta 1.080,00 → 100 PEN = 26.784,00 VES.
  const ratesAds = JSON.parse(JSON.stringify(CT.S.rates));
  ratesAds.pairs.PEN.ads = {
    compra: [
      { price: 3.5, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 3.75, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 3.8, min: 200, max: 1000000, available: 1000000, platform: 'binance' }
    ],
    venta: [
      { price: 3.7, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 3.4, min: 1, max: 1000000, available: 1000000, platform: 'binance' }
    ]
  };
  ratesAds.pairs.VES.ads = {
    compra: [
      { price: 1000, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 1005, min: 1, max: 1000000, available: 1000000, platform: 'binance' }
    ],
    venta: [
      { price: 1100, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 1080, min: 1, max: 1000000, available: 1000000, platform: 'binance' },
      { price: 1070, min: 1, max: 5000, available: 1000000, platform: 'binance' }
    ]
  };
  const ratesSinAds = CT.S.rates;
  CT.S.rates = ratesAds;
  CT.S.fx = engine.buildFx(ratesAds);
  CT.S.scOriginMode = 'best';
  CT.S.scDestMode = 'best';

  el('casos-monto').value = '100';
  el('casos-cuenta-in').value = 'peru';
  el('casos-cuenta-out').value = 'efectivo-ves';
  CT.renderTab('casos');

  const q = CT.quoteEscenario();
  check('quote del caso: deposit 100 / delivered 26784', q && q.ok && q.deposit === 100 && Math.round(q.delivered * 100) / 100 === 26784,
    JSON.stringify(q && { deposit: q.deposit, delivered: q.delivered, error: q.error }));

  CT.registrarCaso();
  check('el diálogo de confirmación se abre', el('dialog-confirm-op').hidden === false);
  check('confirm-deposit.value === "100.00"', txt('confirm-deposit') === '100.00', JSON.stringify(txt('confirm-deposit')));
  check('confirm-delivered.value === "26784.00" (sin comas)', txt('confirm-delivered') === '26784.00', JSON.stringify(txt('confirm-delivered')));
  check('confirm-delivered no contiene comas', txt('confirm-delivered').indexOf(',') < 0, txt('confirm-delivered'));
  check('Number(confirm-delivered.value) es finito y > 0 (el bug original daba "")',
    Number.isFinite(Number(txt('confirm-delivered'))) && Number(txt('confirm-delivered')) > 0, JSON.stringify(txt('confirm-delivered')));
  check('Number(confirm-deposit.value) es finito y > 0',
    Number.isFinite(Number(txt('confirm-deposit'))) && Number(txt('confirm-deposit')) > 0, JSON.stringify(txt('confirm-deposit')));

  /* El desglose visual NO cambia: sigue en formato es-VE. */
  const bd = el('confirm-breakdown').innerHTML;
  check('el desglose visual mantiene formato es-VE (Bs 26.784,00)', /26\.784,00/.test(bd) && /Bs/.test(bd), bd.slice(0, 400));

  /* ===== importe de 7 cifras ===== */
  console.log('\n[Test] Importe de 7 cifras (1.081.457,14)');
  CT.S.rates = ratesSinAds;
  CT.S.fx = engine.buildFx(ratesSinAds);
  el('casos-monto').value = '3700';
  CT.renderTab('casos');
  CT.registrarCaso();
  check('confirm-delivered.value === "1081457.14"', txt('confirm-delivered') === '1081457.14', JSON.stringify(txt('confirm-delivered')));
  check('confirm-deposit.value === "3700.00"', txt('confirm-deposit') === '3700.00', JSON.stringify(txt('confirm-deposit')));
  check('importe de 7 cifras: Number(value) finito y > 0 (el bug original daba "")',
    Number.isFinite(Number(txt('confirm-delivered'))) && Number(txt('confirm-delivered')) > 0, JSON.stringify(txt('confirm-delivered')));
  check('importe de 7 cifras: parseNumInput devuelve el valor exacto (no 1081.45)', parseNumInput(txt('confirm-delivered')) === 1081457.14,
    String(parseNumInput(txt('confirm-delivered'))));

  /* ===== confirmar el modal registra el importe correcto ===== */
  console.log('\n[Test] Confirmar (#confirm-ok) registra out.amount = 26784');
  CT.S.rates = ratesAds;
  CT.S.fx = engine.buildFx(ratesAds);
  el('casos-monto').value = '100';
  CT.renderTab('casos');
  CT.registrarCaso();
  const antes = CT.S.ledger.movements.length;
  // Click real en #confirm-ok: bindConfirmDialog() enganchó confirmarOperacion.
  const okBtn = el('confirm-ok');
  const handlers = (okBtn.__listeners && okBtn.__listeners.click) || [];
  check('#confirm-ok tiene el handler de confirmación enganchado', handlers.length > 0, String(handlers.length));
  handlers.forEach(fn => fn());
  const despues = CT.S.ledger.movements.length;
  const mv = CT.S.ledger.movements[despues - 1];
  check('confirmar appende UN solo movimiento', despues === antes + 1, antes + ' → ' + despues);
  check('el movimiento registra out.amount === 26784 (no 26.78)',
    mv != null && Math.round(mv.out.amount * 100) / 100 === 26784, JSON.stringify(mv && mv.out));
  check('el movimiento registra in.amount === 100 en PEN',
    mv != null && mv.in.amount === 100 && mv.in.currency === 'PEN', JSON.stringify(mv && mv.in));
  check('el diálogo se cierra tras confirmar', el('dialog-confirm-op').hidden === true);

  /* ===== confirmar con un campo vacío: no registra y avisa ===== */
  console.log('\n[Test] Confirmar con monto ilegible no registra a ciegas');
  CT.registrarCaso();
  const antesVacio = CT.S.ledger.movements.length;
  el('confirm-deposit').value = '';
  ((el('confirm-ok').__listeners || {}).click || []).forEach(fn => fn());
  check('campo vacío: NO appende movimiento', CT.S.ledger.movements.length === antesVacio,
    antesVacio + ' → ' + CT.S.ledger.movements.length);
  check('campo vacío: el diálogo sigue abierto (el usuario corrige)', el('dialog-confirm-op').hidden === false);

  /* ===== confirmar con monto ≤ 0: no registra y avisa ===== */
  console.log('\n[Test] Confirmar con monto ≤ 0 (0 / -5) no registra a ciegas');
  [['0', 'cero'], ['-5', 'negativo']].forEach(function (caso) {
    const badValue = caso[0], label = caso[1];
    CT.registrarCaso();
    check('monto ' + label + ': el diálogo se abre con valores válidos', el('dialog-confirm-op').hidden === false);
    clearToast();
    const antesCero = CT.S.ledger.movements.length;
    el('confirm-delivered').value = badValue;
    ((el('confirm-ok').__listeners || {}).click || []).forEach(fn => fn());
    check('monto ' + label + ' (' + badValue + '): NO appende movimiento',
      CT.S.ledger.movements.length === antesCero, antesCero + ' → ' + CT.S.ledger.movements.length);
    check('monto ' + label + ' (' + badValue + '): el diálogo sigue abierto', el('dialog-confirm-op').hidden === false);
    check('monto ' + label + ' (' + badValue + '): emite el toast de «mayores que cero»',
      getToast() !== null && getToast().hidden === false && /mayores que cero/i.test(toastText()),
      JSON.stringify(toastText()));
  });

  console.log('\n===== MODAL-INPUTS: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
