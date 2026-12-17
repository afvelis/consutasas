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
 *   7. confirmar con un importe inválido (vacío / 0 / -5) no registra nada: el
 *      diálogo queda abierto y el aviso visible es el modal de alerta de la app
 *      (#dialog-confirm, título «Monto inválido» y el motivo real del campo), no un
 *      toast tapado por el overlay; cerrarlo con «Entendido» preserva overlay y
 *      body.modal-open porque #dialog-confirm-op sigue visible;
 *   8. teclear un monto inválido sustituye el desglose viejo por el aviso y al
 *      volver a un monto válido reaparecen las 9 filas;
 *   9. un doble clic en «Confirmar y registrar» produce UN movimiento y UN toast
 *      de éxito (sin «No hay cotización válida…»).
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
/* En index.html los modales nacen ocultos; el stub no parsea atributos. #dialog-confirm-op
 * importa: closeConfirmAction() no limpia overlay mientras siga visible. */
['dialog-confirm-op', 'dialog-confirm', 'dialog-capital-wrap'].forEach(id => {
  documentStub.getElementById(id).hidden = true;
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
/* Disparar handlers como lo haría el navegador: el stub no tiene árbol, se invoca el
 * listener que app.js enganchó (patrón de test-capital-ui.js). */
const click = id => ((el(id).__listeners || {}).click || []).forEach(fn => fn());
function input(id, value) {
  el(id).value = value;
  ((el(id).__listeners || {}).input || []).forEach(fn => fn());
}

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

  /* ===== confirmar con importes inválidos: aviso en el modal de alerta ===== */
  console.log('\n[Test] Confirmar con monto ilegible no registra a ciegas (aviso en modal)');
  const MOTIVO_VACIO_DEP = '«Cliente deposita» está vacío o no es un número. Escribe un monto mayor que cero.';
  const MOTIVO_CERO_DEP = '«Cliente deposita» debe ser mayor que cero.';
  const MOTIVO_VACIO_ENT = '«Tú entregas» está vacío o no es un número. Escribe un monto mayor que cero.';
  const MOTIVO_CERO_ENT = '«Tú entregas» debe ser mayor que cero.';

  function checkAvisoMontoInvalido(label, motivoEsperado) {
    const ok = el('dialog-confirm-ok'), cancel = el('dialog-confirm-cancel');
    check(label + ': el aviso es el modal #dialog-confirm (no un toast tapado por el overlay)',
      el('dialog-confirm').hidden === false, 'hidden=' + el('dialog-confirm').hidden);
    check(label + ': título «Monto inválido»',
      el('dialog-confirm-title').textContent === 'Monto inválido',
      JSON.stringify(el('dialog-confirm-title').textContent));
    check(label + ': el mensaje es el motivo real del campo',
      el('dialog-confirm-message').textContent === motivoEsperado,
      JSON.stringify(el('dialog-confirm-message').textContent));
    check(label + ': aviso de un solo botón — Cancelar oculto, OK «Entendido» y clase btn-danger',
      cancel.hidden === true && ok.textContent === 'Entendido' &&
      ok.classList.contains('btn-danger') && !ok.classList.contains('btn-primary'),
      'cancel.hidden=' + cancel.hidden + ' ok=' + JSON.stringify(ok.textContent) + ' clase=' + ok.className);
  }

  /* «Entendido» cierra solo el aviso: el diálogo de confirmación sigue abierto con su
   * overlay y el fondo bloqueado, porque el usuario todavía corrige el monto. */
  function checkAvisoCerradoPreservaOverlay(label) {
    click('dialog-confirm-ok');
    check(label + ': Entendido oculta solo #dialog-confirm',
      el('dialog-confirm').hidden === true, 'hidden=' + el('dialog-confirm').hidden);
    check(label + ': #dialog-confirm-op sigue visible con overlay activo y body.modal-open',
      el('dialog-confirm-op').hidden === false &&
      el('modal-overlay').classList.contains('active') &&
      documentStub.body.classList.contains('modal-open'),
      'op.hidden=' + el('dialog-confirm-op').hidden +
      ' overlay=' + el('modal-overlay').classList.contains('active') +
      ' modal-open=' + documentStub.body.classList.contains('modal-open'));
  }

  const casosInvalidos = [
    { label: 'depósito vacío', campo: 'confirm-deposit', valor: '', motivo: MOTIVO_VACIO_DEP },
    { label: 'depósito 0', campo: 'confirm-deposit', valor: '0', motivo: MOTIVO_CERO_DEP },
    { label: 'depósito -5', campo: 'confirm-deposit', valor: '-5', motivo: MOTIVO_CERO_DEP },
    { label: 'entrega vacía', campo: 'confirm-delivered', valor: '', motivo: MOTIVO_VACIO_ENT },
    { label: 'entrega 0', campo: 'confirm-delivered', valor: '0', motivo: MOTIVO_CERO_ENT },
    { label: 'entrega -5', campo: 'confirm-delivered', valor: '-5', motivo: MOTIVO_CERO_ENT }
  ];
  casosInvalidos.forEach(function (caso) {
    CT.registrarCaso();
    check(caso.label + ': el diálogo se abre con valores válidos', el('dialog-confirm-op').hidden === false);
    const antes = CT.S.ledger.movements.length;
    el(caso.campo).value = caso.valor;
    clearToast();
    click('confirm-ok');
    check(caso.label + ': NO appende movimiento', CT.S.ledger.movements.length === antes,
      antes + ' → ' + CT.S.ledger.movements.length);
    check(caso.label + ': #dialog-confirm-op sigue abierto (el usuario corrige)',
      el('dialog-confirm-op').hidden === false);
    checkAvisoMontoInvalido(caso.label, caso.motivo);
    checkAvisoCerradoPreservaOverlay(caso.label);
  });

  /* Ambos campos inválidos: el mensaje concatena los dos motivos con un espacio. */
  CT.registrarCaso();
  const antesAmbos = CT.S.ledger.movements.length;
  el('confirm-deposit').value = '';
  el('confirm-delivered').value = '0';
  clearToast();
  click('confirm-ok');
  check('ambos inválidos: NO appende movimiento', CT.S.ledger.movements.length === antesAmbos,
    antesAmbos + ' → ' + CT.S.ledger.movements.length);
  checkAvisoMontoInvalido('ambos inválidos', MOTIVO_VACIO_DEP + ' ' + MOTIVO_CERO_ENT);
  checkAvisoCerradoPreservaOverlay('ambos inválidos');

  /* ===== teclear un monto inválido no deja las cifras viejas a la vista ===== */
  console.log('\n[Test] Input inválido: el desglose viejo se sustituye por el aviso de monto inválido');
  CT.S.rates = ratesAds;
  CT.S.fx = engine.buildFx(ratesAds);
  el('casos-monto').value = '100';
  CT.renderTab('casos');
  CT.registrarCaso();
  const bdQuote = el('confirm-breakdown').innerHTML;
  check('quote válido de partida: 9 filas y el importe 26.784,00',
    (bdQuote.match(/class="kv"/g) || []).length === 9 && /26\.784,00/.test(bdQuote), bdQuote.slice(0, 300));

  input('confirm-deposit', '0');
  const bdMalo = el('confirm-breakdown').innerHTML;
  check('depósito 0: el desglose NO conserva las cifras viejas (26.784,00 ni filas kv)',
    !/26\.784,00/.test(bdMalo) && !/class="kv"/.test(bdMalo), bdMalo.slice(0, 300));
  check('depósito 0: el desglose muestra el aviso ámbar con el motivo real',
    /class="warnline"/.test(bdMalo) && /Monto inválido/.test(bdMalo) && bdMalo.indexOf(MOTIVO_CERO_DEP) >= 0,
    bdMalo.slice(0, 400));
  check('depósito 0: #confirm-msg lleva el motivo y clase warnline',
    el('confirm-msg').textContent === MOTIVO_CERO_DEP && /warnline/.test(el('confirm-msg').className),
    JSON.stringify(el('confirm-msg').textContent) + ' / ' + el('confirm-msg').className);

  input('confirm-deposit', '200');
  const bdNuevo = el('confirm-breakdown').innerHTML;
  check('depósito 200: vuelve el desglose completo de 9 filas',
    (bdNuevo.match(/class="kv"/g) || []).length === 9, bdNuevo.slice(0, 300));
  check('depósito 200: desaparece el aviso de monto inválido y se limpia #confirm-msg',
    !/Monto inválido/.test(bdNuevo) && el('confirm-msg').textContent === '',
    bdNuevo.slice(0, 200) + ' | msg=' + JSON.stringify(el('confirm-msg').textContent));

  /* ===== recálculo normal deposit↔delivered y registro válido ===== */
  console.log('\n[Test] Recálculo deposit↔delivered y registro válido (1 movimiento)');
  CT.registrarCaso();
  const d100 = parseNumInput(el('confirm-delivered').value);
  input('confirm-deposit', '150');
  const d150 = parseNumInput(el('confirm-delivered').value);
  check('deposit 150 → delivered se recalcula en proporción (×1,5)',
    Number.isFinite(d150) && Math.abs(d150 / d100 - 1.5) < 0.01, d100 + ' → ' + d150);
  input('confirm-delivered', String(d100));
  check('delivered vuelve a ' + d100 + ' → deposit regresa a ~100',
    Math.abs(parseNumInput(el('confirm-deposit').value) - 100) < 0.5,
    el('confirm-deposit').value);
  check('tras el recálculo el desglose sigue teniendo 9 filas',
    (el('confirm-breakdown').innerHTML.match(/class="kv"/g) || []).length === 9);
  const antesValido = CT.S.ledger.movements.length;
  clearToast();
  click('confirm-ok');
  check('registro válido: UN movimiento', CT.S.ledger.movements.length === antesValido + 1,
    antesValido + ' → ' + CT.S.ledger.movements.length);
  check('registro válido: toast «Operación registrada (movimiento #N).»',
    /^Operación registrada \(movimiento #\d+\)\.$/.test(toastText()), JSON.stringify(toastText()));
  check('tras registrar: el diálogo se cierra y el overlay queda limpio',
    el('dialog-confirm-op').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'),
    'op.hidden=' + el('dialog-confirm-op').hidden +
    ' overlay=' + el('modal-overlay').classList.contains('active') +
    ' modal-open=' + documentStub.body.classList.contains('modal-open'));
  check('tras registrar: #confirm-ok vuelve a estar habilitado', el('confirm-ok').disabled === false,
    String(el('confirm-ok').disabled));

  /* ===== doble clic en «Confirmar y registrar» ===== */
  console.log('\n[Test] Doble clic en #confirm-ok: un movimiento y un solo toast');
  CT.registrarCaso();
  const antesDoble = CT.S.ledger.movements.length;
  clearToast();
  click('confirm-ok');
  click('confirm-ok');
  const movDoble = CT.S.ledger.movements[CT.S.ledger.movements.length - 1];
  check('doble clic: UN solo movimiento', CT.S.ledger.movements.length === antesDoble + 1,
    antesDoble + ' → ' + CT.S.ledger.movements.length);
  check('doble clic: un solo toast de éxito, sin «No hay cotización válida…»',
    toastText() === 'Operación registrada (movimiento #' + movDoble.seq + ').' &&
    !/No hay cotización válida/.test(toastText()), JSON.stringify(toastText()));
  check('doble clic: #dialog-confirm-op queda cerrado y sin overlay',
    el('dialog-confirm-op').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));

  console.log('\n===== MODAL-INPUTS: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
