/* Pruebas de UI de los modales «Nuevo prestamo» y «Cobrar prestamo» —
 * `node webapp/test/test-prestamos-ui.js`.
 *
 * Los dos modales son de una SOLA moneda: la del préstamo. El selector de cuenta se
 * filtra por esa moneda y el importe que se escribe en el libro es el mismo que se ve
 * en pantalla (no hay cambio de divisa oculto):
 *   Nuevo prestamo — la moneda es USD en el tipo A y la de `#pr-moneda` en el B;
 *     `#pr-cuenta` solo ofrece cuentas NO archivadas de esa moneda con saldo nativo > 0
 *     y se reconstruye al cambiar tipo o moneda; sin cuentas (o sin tasa publicada, o
 *     con saldo insuficiente) el resumen avisa y «Crear prestamo» queda deshabilitado.
 *     El asiento es UN `withdrawal` con `out.currency = moneda`, `out.amount = monto`
 *     (sin convertir) y `out.rateAt` = la tasa de HOY de esa moneda (lo que valora el
 *     motor); `meta.prestamo = { tipo, moneda, monto, tasaOrigen }` es la deuda.
 *   Cobrar prestamo — `#co-cuenta` solo ofrece cuentas NO archivadas de la moneda del
 *     préstamo (una entrada admite saldo 0); el monto se prellena con el pendiente
 *     llevado a esa moneda y la tasa de hoy editable; sin cuentas de esa moneda hay
 *     placeholder, aviso y «Cobrar» deshabilitado.
 * Aquí se cubre, con DOM simulado y el motor real:
 *   1. index.html tiene los dos modales con sus selectores de cuenta.
 *   2. Abrir «Nuevo prestamo» (tipo A): `#pr-cuenta` solo ofrece cuentas USD no
 *      archivadas con saldo (Zelle, Panamá); ni VES (Provincial) ni PEN (Perú) ni la
 *      archivada ni las de saldo 0; Moneda y Tasa de origen ocultas y fijadas en USD.
 *   3. Tipo B con moneda VES: el selector se reconstruye (solo Provincial) y no
 *      conserva la cuenta anterior (Zelle).
 *   4. Cambiar a PEN: solo Perú (tampoco conserva la anterior).
 *   5. Cambiar a EUR (sin cuentas con saldo): placeholder «— sin cuentas EUR con saldo —»,
 *      botón deshabilitado y aviso en `#pr-resumen`.
 *   6. Moneda sin tasa publicada: aviso «Sin tasa publicada para MXN…» y deshabilitado.
 *   7. Saldo insuficiente: aviso con el saldo NATIVO de la cuenta y nada grabado.
 *   8. Crear préstamo tipo B VES 12.000 a tasa 1.200 desde Provincial: withdrawal en
 *      VES 12.000 con `rateAt` = fx VES de hoy, meta.prestamo correcto y deuda US$ 10.
 *   9. Cobrar: `#co-cuenta` solo con las cuentas VES, monto prellenado en VES, y el
 *      cobro graba UN `contribution` en VES con su `rateAt` y `meta` intacto.
 *  10. Cobrar un préstamo PEN: solo Perú (no se ofrece Zelle ni Provincial); si se
 *      archiva Perú no queda ninguna cuenta PEN → placeholder, aviso y deshabilitado.
 *  11. Pendiente total prellenado: el resto se pinta «US$ 0,0000», nunca «US$ -0,0000».
 *  12. Manipular el DOM (forzar una cuenta de otra moneda) no graba nada: ni préstamo
 *      ni cobro; el resumen sigue en la moneda del préstamo.
 *  13. El resumen no esconde conversiones: en tipo A todo va en USD y en tipo B el
 *      importe sale en su moneda y la deuda en USD a la tasa de ORIGEN.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const engine = require('../assets/engine.js');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.error('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}

/* El test nunca debe quedarse colgado: guard duro de 20 s. */
const guard = setTimeout(function () {
  console.error('\n===== PRESTAMOS-UI: TIMEOUT (>20 s) =====');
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

/* ================= fixture del snapshot (VES venta 1.100 → unitsPerUsd) ================= */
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
  console.error('\n===== PRESTAMOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const fmtUsd = v => (typeof CT.fmtUsd === 'function' ? CT.fmtUsd(v) : '«fmtUsd ausente»');
const fmtMoney = (v, c) => (typeof CT.fmtMoney === 'function' ? CT.fmtMoney(v, c) : '«fmtMoney ausente»');
const numInput = (n, dec) => (typeof CT.numInput === 'function' ? CT.numInput(n, dec) : '«numInput ausente»');
const getToast = () => dynEls.filter(e => e.id === 'toast')[0] || null;
const toastText = () => (getToast() ? getToast().textContent : '');
const clearToast = () => { const t = getToast(); if (t) t.textContent = ''; };

/* Disparar handlers como lo haría el navegador: los controles del modal no se buscan
 * en el DOM (el stub no tiene árbol), se invoca el listener que app.js enganchó. */
function fire(id, type, ev) {
  const handlers = (el(id).__listeners || {})[type] || [];
  handlers.forEach(fn => fn(ev || { target: el(id) }));
}
function click(id) { fire(id, 'click', { target: el(id) }); }
function setVal(id, value, type) {
  el(id).value = value;
  fire(id, type || 'change');
}
/* El stub no emula la selección de un <select>: tras repoblar innerHTML, .value no
 * cambia solo. `opciones(id)` lee las cuentas que el navegador ofrecería. */
function opciones(id) {
  const html = el(id).innerHTML;
  const out = [];
  const re = /<option value="([^"]*)">([\s\S]*?)<\/option>/g;
  let m;
  while ((m = re.exec(html)) !== null) out.push({ value: m[1], label: m[2] });
  return out;
}
function valores(id) { return opciones(id).map(o => o.value); }
/* Clic en el botón «Cobrar» de la tabla (delegación por `data-cobrar`). */
function clickCobrar(prestamoId) {
  fire('prestamos-tabla', 'click', {
    target: { closest: () => ({ dataset: { cobrar: prestamoId } }) }
  });
}

(async () => {
  check('CT queda expuesto (fmtUsd / fmtMoney / numInput)',
    !!CT && typeof CT.fmtUsd === 'function' && typeof CT.fmtMoney === 'function' && typeof CT.numInput === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;
  const tasaVes = CT.S.fx.unitsPerUsd.VES;   // 1.100
  const tasaPen = CT.S.fx.unitsPerUsd.PEN;   // 3,7

  /* Semilla de saldos: aperturas en las cuentas que usan los dos modales. El resto de
   * cuentas quedan a 0 (no deben ofrecerse para prestar) y `efectivo-ves` nace archivada. */
  function apertura(cuenta, moneda, monto, tasa) {
    return engine.appendMovement(st, {
      date: '2026-01-05',
      type: 'opening',
      in: { account: cuenta, currency: moneda, amount: monto, rateAt: tasa },
      note: 'Apertura de prueba'
    });
  }
  apertura('zelle', 'USD', 100, 1);
  apertura('panama', 'USD', 50, 1);
  apertura('provincial', 'VES', 200000, tasaVes);
  apertura('peru', 'PEN', 500, tasaPen);
  apertura('mexico', 'MXN', 500, CT.S.fx.unitsPerUsd.MXN);

  /* ============ [1] index.html: los dos modales y sus selectores ============ */
  console.log('\n[1] index.html: modales de préstamo con sus selectores de cuenta');
  check('existe #dialog-prestamo con #pr-tipo, #pr-moneda y #pr-cuenta',
    /id="dialog-prestamo"/.test(indexSrc) && /id="pr-cuenta"/.test(indexSrc) &&
    /id="pr-tipo"/.test(indexSrc) && /id="pr-moneda"/.test(indexSrc));
  check('existe #dialog-cobro con #co-cuenta y #co-monto',
    /id="dialog-cobro"/.test(indexSrc) && /id="co-cuenta"/.test(indexSrc) && /id="co-monto"/.test(indexSrc));

  /* ============ [2] Abrir «Nuevo prestamo»: tipo A = solo cuentas USD con saldo ============ */
  console.log('\n[2] Abrir «Nuevo prestamo» (tipo A): #pr-cuenta solo con cuentas USD no archivadas con saldo');
  click('btn-nuevo-prestamo');
  check('el modal se abre', el('dialog-prestamo').hidden === false);
  check('tipo A por defecto, Moneda oculta, deshabilitada y fijada en USD',
    el('pr-tipo').value === 'A' && el('pr-moneda').value === 'USD' &&
    el('pr-moneda-campo').hidden === true && el('pr-moneda').disabled === true);
  check('Tipo A: el campo «Tasa de origen» queda oculto', el('pr-tasa-campo').hidden === true);
  check('el rótulo del monto muestra la moneda del préstamo: (USD)',
    el('pr-monto-moneda').textContent === '(USD)', el('pr-monto-moneda').textContent);
  const opsA = valores('pr-cuenta');
  check('#pr-cuenta ofrece SOLO las cuentas USD no archivadas con saldo (Zelle y Panamá, en orden del libro)',
    JSON.stringify(opsA) === JSON.stringify(['zelle', 'panama']), JSON.stringify(opsA));
  const htmlA = el('pr-cuenta').innerHTML;
  check('no aparecen cuentas VES (Provincial) ni PEN (Perú) ni MXN (México)',
    !/provincial|mercantil|banesco|activo|venezuela/i.test(htmlA) && !/peru|Perú/i.test(htmlA) && !/mexico|México/i.test(htmlA),
    htmlA);
  check('no aparecen la cuenta archivada (Efectivo VES) ni las USD con saldo 0 (Binance, Efectivo USD, Zinli)',
    !/efectivo-ves|Efectivo VES/i.test(htmlA) && !/binance/i.test(htmlA) && !/efectivo-usd/i.test(htmlA) && !/zinli/i.test(htmlA),
    htmlA);
  check('la cuenta seleccionada es la primera de la lista (zelle)', el('pr-cuenta').value === 'zelle', el('pr-cuenta').value);
  check('sin persona ni monto, «Crear prestamo» arranca deshabilitado', el('pr-ok').disabled === true);

  setVal('pr-persona', 'Chiqui', 'input');
  setVal('pr-monto', '30', 'input');
  const resumenA = el('pr-resumen').innerHTML;
  check('resumen tipo A: «Se presta US$ 30,0000 = US$ 30,0000» (todo en USD, sin conversión)',
    resumenA.indexOf('Se presta') >= 0 &&
    resumenA.indexOf(fmtMoney(30, 'USD') + ' = ' + fmtUsd(30)) >= 0, resumenA);
  check('resumen tipo A: no aparece ninguna cifra en otra moneda (ni Bs ni S/)',
    !/Bs |S\/ /.test(resumenA), resumenA);
  check('con persona, monto y cuenta USD con saldo, «Crear prestamo» se habilita', el('pr-ok').disabled === false);

  /* ============ [3] Tipo B + moneda VES: el selector se reconstruye ============ */
  console.log('\n[3] Tipo B + moneda VES: #pr-cuenta se reconstruye y no conserva la cuenta anterior');
  check('antes de cambiar, la cuenta elegida es zelle (USD)', el('pr-cuenta').value === 'zelle');
  setVal('pr-tipo', 'B');
  check('tipo B muestra Moneda y Tasa de origen y habilita el selector de moneda',
    el('pr-moneda-campo').hidden === false && el('pr-tasa-campo').hidden === false && el('pr-moneda').disabled === false);
  check('tipo B: la moneda por defecto es la primera distinta de USD con tasa (VES)',
    el('pr-moneda').value === 'VES', el('pr-moneda').value);
  const opsVes = valores('pr-cuenta');
  check('#pr-cuenta ofrece SOLO las cuentas VES con saldo (Provincial): ni Zelle ni Perú ni las VES a 0',
    JSON.stringify(opsVes) === JSON.stringify(['provincial']), JSON.stringify(opsVes));
  check('la cuenta anterior (zelle) NO se conserva: queda seleccionada la primera (provincial)',
    el('pr-cuenta').value === 'provincial', el('pr-cuenta').value);
  check('la tasa de origen se prellena con la tasa de HOY de la moneda (1.100)',
    el('pr-tasa').value === String(tasaVes), el('pr-tasa').value);
  check('el rótulo del monto pasa a (VES)', el('pr-monto-moneda').textContent === '(VES)', el('pr-monto-moneda').textContent);

  /* ============ [4] Cambiar moneda a PEN: solo Perú ============ */
  console.log('\n[4] Cambiar la moneda a PEN: solo Perú');
  setVal('pr-moneda', 'PEN');
  const opsPen = valores('pr-cuenta');
  check('#pr-cuenta ofrece SOLO la cuenta PEN (Perú)', JSON.stringify(opsPen) === JSON.stringify(['peru']), JSON.stringify(opsPen));
  check('la cuenta anterior (provincial, VES) NO se conserva: queda Perú',
    el('pr-cuenta').value === 'peru', el('pr-cuenta').value);
  check('la tasa de origen pasa a la del PEN (3,7)', el('pr-tasa').value === String(tasaPen), el('pr-tasa').value);

  /* ============ [5] Cambiar a EUR (sin cuentas con saldo): placeholder y aviso ============ */
  console.log('\n[5] Cambiar a EUR (sin cuentas con saldo): placeholder, botón deshabilitado y aviso');
  setVal('pr-moneda', 'EUR');
  const opsEur = opciones('pr-cuenta');
  check('con moneda sin cuentas con saldo, #pr-cuenta tiene el placeholder «— sin cuentas EUR con saldo —»',
    opsEur.length === 1 && opsEur[0].value === '' && opsEur[0].label === '— sin cuentas EUR con saldo —',
    JSON.stringify(opsEur));
  check('el placeholder deja el selector sin cuenta (value "")', el('pr-cuenta').value === '', el('pr-cuenta').value);
  check('mensaje visible para prestar: «⚠ No hay cuentas EUR con saldo para prestar.»',
    el('pr-resumen').innerHTML.indexOf('⚠ No hay cuentas EUR con saldo para prestar.') >= 0,
    el('pr-resumen').innerHTML);
  check('sin cuentas de la moneda, «Crear prestamo» queda deshabilitado', el('pr-ok').disabled === true);
  const movsAntesEur = st.movements.length;
  click('pr-ok');
  check('pulsar «Crear prestamo» sin cuentas no graba nada ni cierra el modal',
    st.movements.length === movsAntesEur && el('dialog-prestamo').hidden === false,
    movsAntesEur + ' → ' + st.movements.length);

  /* ============ [6] Moneda sin tasa publicada: aviso visible ============ */
  console.log('\n[6] Moneda sin tasa publicada en el snapshot: aviso y botón deshabilitado');
  const fxConTasas = CT.S.fx;
  const ratesSinMxn = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxn.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxn);
  setVal('pr-moneda', 'MXN');
  check('MXN tiene cuenta con saldo (México), así que el aviso no es el de «sin cuentas»',
    JSON.stringify(valores('pr-cuenta')) === JSON.stringify(['mexico']), JSON.stringify(valores('pr-cuenta')));
  check('aviso visible: «⚠ Sin tasa publicada para MXN: el préstamo no se puede registrar.»',
    el('pr-resumen').innerHTML.indexOf('⚠ Sin tasa publicada para MXN: el préstamo no se puede registrar.') >= 0,
    el('pr-resumen').innerHTML);
  check('sin tasa publicada, «Crear prestamo» queda deshabilitado (no en silencio)',
    el('pr-ok').disabled === true);
  const movsAntesSinTasa = st.movements.length;
  click('pr-ok');
  check('pulsar «Crear prestamo» sin tasa no graba nada ni cierra el modal',
    st.movements.length === movsAntesSinTasa && el('dialog-prestamo').hidden === false,
    movsAntesSinTasa + ' → ' + st.movements.length);
  CT.S.fx = fxConTasas;

  /* ============ [7] Saldo insuficiente: mensaje nativo y nada grabado ============ */
  console.log('\n[7] Saldo insuficiente: aviso con el saldo NATIVO de la cuenta y nada grabado');
  setVal('pr-moneda', 'VES');
  check('vuelta a VES: la cuenta es Provincial', el('pr-cuenta').value === 'provincial', el('pr-cuenta').value);
  setVal('pr-persona', 'Ana', 'input');
  setVal('pr-monto', '250000', 'input');
  check('con 250.000 VES sobre un saldo de 200.000 VES: mensaje con el saldo en su moneda',
    el('pr-resumen').innerHTML.indexOf(
      '⚠ La cuenta elegida no tiene saldo suficiente (tiene ' + fmtMoney(200000, 'VES') + ').'
    ) >= 0, el('pr-resumen').innerHTML);
  check('el aviso NO convierte el saldo a USD', el('pr-resumen').innerHTML.indexOf(fmtUsd(200000 / tasaVes)) < 0,
    el('pr-resumen').innerHTML);
  check('con saldo insuficiente, «Crear prestamo» queda deshabilitado', el('pr-ok').disabled === true);
  const movsAntesSaldo = st.movements.length;
  click('pr-ok');
  check('pulsar «Crear prestamo» con saldo insuficiente no graba nada ni cierra el modal',
    st.movements.length === movsAntesSaldo && el('dialog-prestamo').hidden === false,
    movsAntesSaldo + ' → ' + st.movements.length);

  /* ============ [8] Crear préstamo tipo B VES 12.000 a tasa 1.200 desde Provincial ============ */
  console.log('\n[8] Crear préstamo tipo B VES 12.000 a tasa de origen 1.200 desde Provincial');
  setVal('pr-monto', '12000', 'input');
  setVal('pr-tasa', '1200', 'input');
  const resumenB = el('pr-resumen').innerHTML;
  check('resumen tipo B: «Se presta Bs 12.000,00 = US$ 10,0000» (monto en su moneda, deuda a la tasa de ORIGEN)',
    resumenB.indexOf(fmtMoney(12000, 'VES') + ' = ' + fmtUsd(10)) >= 0, resumenB);
  check('el resumen NO valoriza el monto a la tasa de hoy (10,9090) ni lo pinta como USD',
    resumenB.indexOf(fmtUsd(12000)) < 0 && resumenB.indexOf(fmtUsd(12000 / tasaVes)) < 0, resumenB);
  check('sin avisos, «Crear prestamo» está habilitado', el('pr-ok').disabled === false);
  clearToast();
  const antesPrestamo = st.movements.length;
  click('pr-ok');
  const mvPrestamo = st.movements[st.movements.length - 1];
  check('registra UN solo movimiento', st.movements.length === antesPrestamo + 1,
    antesPrestamo + ' → ' + st.movements.length);
  check('es un withdrawal desde provincial en VES por 12.000 con rateAt = fx VES de hoy (1.100)',
    mvPrestamo && mvPrestamo.type === 'withdrawal' && mvPrestamo.out.account === 'provincial' &&
    mvPrestamo.out.currency === 'VES' && mvPrestamo.out.amount === 12000 && mvPrestamo.out.rateAt === tasaVes,
    JSON.stringify(mvPrestamo && mvPrestamo.out));
  check('nota «Prestamo a Ana»', mvPrestamo && mvPrestamo.note === 'Prestamo a Ana', mvPrestamo && mvPrestamo.note);
  check('meta: person Ana, concepto prestamo, prestamoId y prestamo {tipo B, VES, 12000, 1200}',
    mvPrestamo && mvPrestamo.meta.person === 'Ana' && mvPrestamo.meta.concepto === 'prestamo' &&
    typeof mvPrestamo.meta.prestamoId === 'string' && mvPrestamo.meta.prestamoId.indexOf('pr-') === 0 &&
    JSON.stringify(mvPrestamo.meta.prestamo) === JSON.stringify({ tipo: 'B', moneda: 'VES', monto: 12000, tasaOrigen: 1200 }),
    JSON.stringify(mvPrestamo && mvPrestamo.meta));
  const prestamoId = mvPrestamo && mvPrestamo.meta.prestamoId;
  const listaPrestamos = engine.prestamos(st, CT.S.fx).prestamos;
  const pVes = listaPrestamos.filter(p => p.id === prestamoId)[0];
  check('la deuda del préstamo es US$ 10 (12.000 / 1.200) y hoy vale 10,9090 (12.000 / 1.100)',
    pVes && pVes.usdOrigen === 10 && pVes.usdHoy === 10.909,
    JSON.stringify(pVes && { usdOrigen: pVes.usdOrigen, usdHoy: pVes.usdHoy }));
  check('el pie del préstamo pendiente es el usdHoy (10,9090)', pVes && pVes.pendienteUsd === 10.909,
    pVes && String(pVes.pendienteUsd));
  check('el saldo de Provincial baja en 12.000 VES (188.000)',
    engine.accountBalance(st, 'provincial').native === 188000,
    String(engine.accountBalance(st, 'provincial').native));
  check('toast: «Prestamo a Ana registrado: Bs 12.000,00 (US$ 10,0000).»',
    toastText() === 'Prestamo a Ana registrado: ' + fmtMoney(12000, 'VES') + ' (' + fmtUsd(10) + ').',
    JSON.stringify(toastText()));
  check('el modal se cierra tras registrar', el('dialog-prestamo').hidden === true);

  /* ============ [9] Cobrar el préstamo VES: solo cuentas VES ============ */
  console.log('\n[9] Cobrar el préstamo VES: #co-cuenta solo con cuentas VES, monto y tasa en VES');
  clickCobrar(prestamoId);
  check('el modal de cobro se abre', el('dialog-cobro').hidden === false);
  check('la cabecera muestra persona, tipo y pendiente',
    /Ana/.test(el('co-prestamo-info').innerHTML) && /pendiente/.test(el('co-prestamo-info').innerHTML),
    el('co-prestamo-info').innerHTML);
  const opsCobroVes = valores('co-cuenta');
  check('#co-cuenta ofrece SOLO las cuentas VES no archivadas (Provincial, Mercantil, Banesco, Activo, Venezuela)',
    JSON.stringify(opsCobroVes) === JSON.stringify(['provincial', 'mercantil', 'banesco', 'activo', 'venezuela']),
    JSON.stringify(opsCobroVes));
  const htmlCobroVes = el('co-cuenta').innerHTML;
  check('no se ofrece ninguna cuenta de otra moneda (ni Zelle, ni Panamá, ni Perú, ni México) ni la archivada',
    !/zelle|panama|Panamá|peru|Perú|mexico|México|efectivo-ves/i.test(htmlCobroVes), htmlCobroVes);
  check('la cuenta preseleccionada es la primera de esa moneda (provincial)',
    el('co-cuenta').value === 'provincial', el('co-cuenta').value);
  check('la tasa de hoy se prellena con la del VES (1.100) y queda editable',
    el('co-tasa').value === String(tasaVes), el('co-tasa').value);
  const montoEsperado = numInput(pVes.pendienteUsd * tasaVes, 2);
  check('el monto se prellena con el pendiente llevado a VES (10,909 × 1.100 = 11.999,90)',
    el('co-monto').value === montoEsperado, JSON.stringify([el('co-monto').value, montoEsperado]));
  check('el rótulo del monto muestra la moneda del préstamo: (VES)',
    el('co-monto-moneda').textContent === '(VES)', el('co-monto-moneda').textContent);
  const resumenCobro = el('co-resumen').innerHTML;
  check('resumen: «Cobras Bs 11.999,90 = US$ 10,9090»',
    resumenCobro.indexOf(fmtMoney(11999.9, 'VES') + ' = ' + fmtUsd(11999.9 / tasaVes)) >= 0, resumenCobro);
  check('resumen: «Pendiente tras el cobro US$ 0,0000» (sin ruido de coma flotante)',
    resumenCobro.indexOf('Pendiente tras el cobro') >= 0 && resumenCobro.indexOf(fmtUsd(0)) >= 0 &&
    resumenCobro.indexOf('-0,0000') < 0, resumenCobro);
  check('con cuenta y monto válidos, «Cobrar» queda habilitado', el('co-ok').disabled === false);
  clearToast();
  const antesCobro = st.movements.length;
  click('co-ok');
  const mvCobro = st.movements[st.movements.length - 1];
  check('registra UN solo movimiento', st.movements.length === antesCobro + 1, antesCobro + ' → ' + st.movements.length);
  check('es un contribution en provincial (VES) por 11.999,90 con rateAt = 1.100 (sin cambiar de divisa)',
    mvCobro && mvCobro.type === 'contribution' && mvCobro.in.account === 'provincial' &&
    mvCobro.in.currency === 'VES' && mvCobro.in.amount === 11999.9 && mvCobro.in.rateAt === tasaVes,
    JSON.stringify(mvCobro && mvCobro.in));
  check('nota «Cobro de prestamo de Ana» y meta con person/concepto/prestamoId',
    mvCobro && mvCobro.note === 'Cobro de prestamo de Ana' &&
    mvCobro.meta.person === 'Ana' && mvCobro.meta.concepto === 'cobro' && mvCobro.meta.prestamoId === prestamoId,
    JSON.stringify([mvCobro && mvCobro.note, mvCobro && mvCobro.meta]));
  const pTrasCobro = engine.prestamos(st, CT.S.fx).prestamos.filter(p => p.id === prestamoId)[0];
  check('el préstamo queda cobrado (pendiente ≤ 0,01)',
    pTrasCobro && pTrasCobro.estado === 'cobrado', JSON.stringify(pTrasCobro && pTrasCobro.estado));
  check('toast: «Cobro de Ana registrado: Bs 11.999,90 (US$ 10,9090).»',
    toastText() === 'Cobro de Ana registrado: ' + fmtMoney(11999.9, 'VES') + ' (' + fmtUsd(11999.9 / tasaVes) + ').',
    JSON.stringify(toastText()));
  check('el modal de cobro se cierra tras registrar', el('dialog-cobro').hidden === true);

  /* ============ [10] Cobrar un préstamo PEN: solo Perú; sin cuentas PEN no se puede ============ */
  console.log('\n[10] Cobrar un préstamo PEN: solo Perú y, sin cuentas PEN, placeholder + aviso + deshabilitado');
  const penId = 'pr-pen-1';
  engine.appendMovement(st, {
    date: '2026-01-10', type: 'withdrawal',
    out: { account: 'peru', currency: 'PEN', amount: 370, rateAt: tasaPen },
    note: 'Prestamo a Peru',
    meta: {
      person: 'Peru', concepto: 'prestamo', prestamoId: penId,
      prestamo: { tipo: 'B', moneda: 'PEN', monto: 370, tasaOrigen: tasaPen }
    }
  });
  clickCobrar(penId);
  check('#co-cuenta ofrece SOLO la cuenta PEN (Perú)',
    JSON.stringify(valores('co-cuenta')) === JSON.stringify(['peru']), JSON.stringify(valores('co-cuenta')));
  check('la cuenta preseleccionada es peru y la tasa de hoy es la del PEN (3,7)',
    el('co-cuenta').value === 'peru' && el('co-tasa').value === String(tasaPen),
    JSON.stringify([el('co-cuenta').value, el('co-tasa').value]));
  check('el monto se prellena en soles (100 USD de pendiente × 3,7 = 370,00)',
    el('co-monto').value === numInput(100 * tasaPen, 2), JSON.stringify(el('co-monto').value));
  check('el rótulo del monto muestra (PEN) y no se ofrece ninguna cuenta de otra moneda',
    el('co-monto-moneda').textContent === '(PEN)' && !/zelle|provincial/i.test(el('co-cuenta').innerHTML),
    JSON.stringify([el('co-monto-moneda').textContent, el('co-cuenta').innerHTML]));

  /* Archivar Perú deja la moneda del préstamo sin cuentas donde recibir el cobro. */
  const peruAcc = engine.accountById(st, 'peru');
  peruAcc.archived = true;
  clickCobrar(penId);
  const opsSinPen = opciones('co-cuenta');
  check('sin cuentas de la moneda, #co-cuenta tiene el placeholder «— sin cuentas PEN —»',
    opsSinPen.length === 1 && opsSinPen[0].value === '' && opsSinPen[0].label === '— sin cuentas PEN —',
    JSON.stringify(opsSinPen));
  check('el placeholder deja el selector sin cuenta (value "")', el('co-cuenta').value === '', el('co-cuenta').value);
  check('aviso visible: «⚠ No hay cuentas PEN para recibir el cobro.»',
    el('co-resumen').innerHTML.indexOf('⚠ No hay cuentas PEN para recibir el cobro.') >= 0,
    el('co-resumen').innerHTML);
  check('sin cuentas de la moneda, «Cobrar» queda deshabilitado', el('co-ok').disabled === true);
  const movsAntesSinPen = st.movements.length;
  click('co-ok');
  check('pulsar «Cobrar» sin cuentas no graba nada ni cierra el modal',
    st.movements.length === movsAntesSinPen && el('dialog-cobro').hidden === false,
    movsAntesSinPen + ' → ' + st.movements.length);
  peruAcc.archived = false;
  click('co-cancel');
  check('cancelar cierra el modal de cobro sin grabar', el('dialog-cobro').hidden === true &&
    st.movements.length === movsAntesSinPen);

  /* ============ [11] Pendiente total prellenado: nunca «US$ -0,0000» ============ */
  console.log('\n[11] Prellenar el pendiente completo no pinta «US$ -0,0000» (ruido de coma flotante)');
  /* 130 VES a 1.100: usdHoy = 0,118 (redondeo a 3 decimales del motor); el prellenado
   * 0,118 × 1.100 = 129,80 VES vuelve a 0,11800000000000001 USD, así que el resto es
   * −1,4e-17 y sin normalizar se pintaría «US$ -0,0000». */
  const ruidoId = 'pr-ruido-1';
  engine.appendMovement(st, {
    date: '2026-01-11', type: 'withdrawal',
    out: { account: 'provincial', currency: 'VES', amount: 130, rateAt: tasaVes },
    note: 'Prestamo a Ruido',
    meta: {
      person: 'Ruido', concepto: 'prestamo', prestamoId: ruidoId,
      prestamo: { tipo: 'B', moneda: 'VES', monto: 130, tasaOrigen: tasaVes }
    }
  });
  clickCobrar(ruidoId);
  const resumenRuido = el('co-resumen').innerHTML;
  check('el resto se pinta «US$ 0,0000» y en ningún caso «US$ -0,0000»',
    resumenRuido.indexOf('Pendiente tras el cobro') >= 0 &&
    resumenRuido.indexOf(fmtUsd(0)) >= 0 && resumenRuido.indexOf('-0,0000') < 0, resumenRuido);
  check('el monto prellenado es el pendiente llevado a VES (129,80)',
    el('co-monto').value === numInput(0.118 * tasaVes, 2), JSON.stringify(el('co-monto').value));
  click('co-cancel');

  /* ============ [12] Manipular el DOM no cuela una cuenta de otra moneda ============ */
  console.log('\n[12] Forzar en el DOM una cuenta de otra moneda no graba nada');
  click('btn-nuevo-prestamo');
  setVal('pr-persona', 'Eva', 'input');
  setVal('pr-monto', '10', 'input');
  check('tipo A: la cuenta ofrecida es USD (zelle) y el préstamo está listo',
    el('pr-cuenta').value === 'zelle' && el('pr-ok').disabled === false,
    JSON.stringify([el('pr-cuenta').value, el('pr-ok').disabled]));
  el('pr-cuenta').value = 'provincial'; // VES: manipulación del DOM
  fire('pr-cuenta', 'change');
  check('con una cuenta VES forzada en tipo A (USD), «Crear prestamo» queda deshabilitado',
    el('pr-ok').disabled === true, String(el('pr-ok').disabled));
  check('el resumen sigue mostrando el préstamo en USD (no lo reinterpreta como VES)',
    el('pr-monto-moneda').textContent === '(USD)' &&
    el('pr-resumen').innerHTML.indexOf(fmtMoney(10, 'USD')) >= 0, el('pr-resumen').innerHTML);
  const movsAntesDom = st.movements.length;
  click('pr-ok');
  check('pulsar «Crear prestamo» con la cuenta forzada no graba nada ni cierra el modal',
    st.movements.length === movsAntesDom && el('dialog-prestamo').hidden === false,
    movsAntesDom + ' → ' + st.movements.length);
  click('pr-cancel');

  /* El mismo forzado en el cobro: el préstamo es PEN y se fuerza una cuenta USD. */
  clickCobrar(penId);
  check('el cobro PEN arranca con peru y monto en soles',
    el('co-cuenta').value === 'peru' && el('co-ok').disabled === false,
    JSON.stringify([el('co-cuenta').value, el('co-ok').disabled]));
  el('co-cuenta').value = 'zelle'; // USD: manipulación del DOM
  fire('co-cuenta', 'change');
  check('con una cuenta USD forzada en un préstamo PEN, «Cobrar» queda deshabilitado',
    el('co-ok').disabled === true, String(el('co-ok').disabled));
  const resumenForzado = el('co-resumen').innerHTML;
  check('el resumen del cobro sigue en soles (S/ 370,00 = US$ 100,0000) y no en dólares',
    resumenForzado.indexOf(fmtMoney(370, 'PEN') + ' = ' + fmtUsd(100)) >= 0 &&
    resumenForzado.indexOf(fmtUsd(370)) < 0, resumenForzado);
  const movsAntesDomCobro = st.movements.length;
  click('co-ok');
  check('pulsar «Cobrar» con la cuenta forzada no graba nada ni cierra el modal',
    st.movements.length === movsAntesDomCobro && el('dialog-cobro').hidden === false,
    movsAntesDomCobro + ' → ' + st.movements.length);
  click('co-cancel');

  console.log('\n===== PRESTAMOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
