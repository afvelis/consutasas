/* Pruebas de UI del modal «Pagar a <persona>» — `node webapp/test/test-pagos-ui.js`.
 *
 * El rediseño del modal (repaso manual) deja DOS flujos y un solo tope: la DEUDA
 * pendiente de la persona (derivada del libro con personLedger).
 *   - Flujo simple (por defecto, «Pagar en cuotas» desmarcado): UN `withdrawal` por el
 *     «Monto a pagar» desde la cuenta elegida, con nota «Pago a <persona>».
 *   - Flujo en cuotas («Pagar en cuotas» marcado): se despliega la sección de cuotas y
 *     se registra un `withdrawal` por cuota, notado «Pago a <persona> (cuota i/N)».
 * Aquí se cubre, con DOM simulado y el motor real:
 *   1. index.html tiene los controles nuevos y ya NO tiene «Recalcular».
 *   2. Al abrir: «Deuda pendiente» visible, objetivo = deuda completa, casilla desmarcada,
 *      sección de cuotas oculta, cuenta por defecto la primera no archivada y fecha de hoy.
 *   3. Tope duro: monto > deuda (+0,009) bloquea «Confirmar pago» con su mensaje; vacío,
 *      0 o no numérico bloquea con «…debe ser un número mayor a 0.».
 *   4. Modo simple: confirma UN withdrawal con nota «Pago a <persona>», baja la deuda y
 *      un segundo clic no duplica nada.
 *   5. Modo cuotas: validaciones al añadir, «Falta por repartir» en USD, «Quitar» de una
 *      cuota (renumera), «Monto completo» con «+ Añadir cuota» deshabilitado, aviso de
 *      cuotas que superan el monto y confirmación con 2 withdrawals (cuota 1/2 y 2/2).
 *   6. Cancelar no deja rastro y reabrir el modal reinicia el estado.
 *   7. El botón «Pagar» del informe abre este mismo modal para esa persona.
 *   8. Pago parcial: 2 sobre una deuda de 5,02 deja «Pendiente» 3,02 en personLedger.
 *   9. Informe: un pago en VES se muestra en Bs + «≈ USD» con su tasa, y sin tasa se
 *      muestra el nativo con «— sin tasa —» (nunca como si fueran USD).
 *  10. Modo simple desde cuenta no-USD sin tasa publicada: mensaje claro y «Confirmar
 *      pago» deshabilitado (no se graba un débito con magnitud equivocada).
 *  11. Modo simple desde cuenta VES con tasa: el nativo se redondea a 2 decimales y
 *      lleva su rateAt.
 *  12. Desmarcar «Pagar en cuotas» con cuotas cargadas limpia la lista (sin estado
 *      oculto) y recalcula.
 *  13. Huecos: deuda 0 bloquea confirmar, nombre con caracteres HTML se escapa y
 *      «Falta por repartir: —» con objetivo inválido.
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
  console.error('\n===== PAGOS-UI: TIMEOUT (>20 s) =====');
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
  console.error('\n===== PAGOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const fmtUsd = v => (typeof CT.fmtUsd === 'function' ? CT.fmtUsd(v) : '«fmtUsd ausente»');
const numInput = (n, dec) => (typeof CT.numInput === 'function' ? CT.numInput(n, dec) : '«numInput ausente»');
const getToast = () => dynEls.filter(e => e.id === 'toast')[0] || null;
const toastText = () => (getToast() ? getToast().textContent : '');
const clearToast = () => { const t = getToast(); if (t) t.textContent = ''; };

/* Disparar handlers como lo haría el navegador: los botones del modal no se buscan en
 * el DOM (el stub no tiene árbol), se invoca el listener que app.js enganchó. */
function fire(id, type, ev) {
  const handlers = (el(id).__listeners || {})[type] || [];
  handlers.forEach(fn => fn(ev));
}
function click(id) { fire(id, 'click', { target: el(id) }); }
function setValue(id, value) { el(id).value = value; fire(id, 'input', { target: el(id) }); fire(id, 'change', { target: el(id) }); }
function setChecked(id, on) { el(id).checked = !!on; fire(id, 'change', { target: el(id) }); }
/* Abre el modal como el usuario: delegación de #personas-lista (data-pago-persona). */
function abrirDesdeLista(persona) {
  fire('personas-lista', 'click', { target: { dataset: { pagoPersona: persona } } });
}

(async () => {
  check('CT queda expuesto (fmtUsd / numInput)', !!CT && typeof CT.fmtUsd === 'function' && typeof CT.numInput === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;
  const tasaVes = CT.S.fx.unitsPerUsd.VES;

  /* Semilla: una operación con 25 % a nombre de cada persona (la deuda sale de ahí).
   * `diezmo: 0` para que la única deuda de la prueba sea la de esa persona. */
  function deuda(persona, tercero) {
    return engine.appendMovement(st, {
      date: '2026-01-10',
      type: 'operation',
      in: { account: 'zelle', currency: 'USD', amount: 100 },
      out: { account: null, currency: 'VES', amount: 28000 },
      note: 'Caso ' + persona,
      meta: { case: { pair: ['USD', 'VES'], base: tercero, tercero: tercero, diezmo: 0, terceroNombre: persona } }
    });
  }
  deuda('Chiqui', 5.02);   // flujo simple + topes
  deuda('Ana', 100);       // flujo en cuotas
  deuda('Luis', 30);       // informe → pagar + cancelar
  deuda('Marta', 5.02);    // pago parcial (2 → Pendiente 3,02)

  const balanceDe = persona => {
    const libro = engine.personLedger(st, CT.S.fx);
    return libro[persona] ? libro[persona].balance : 0;
  };

  /* ============ [1] index.html: controles del rediseño ============ */
  console.log('\n[1] index.html: controles nuevos y sin «Recalcular»');
  check('tiene «Deuda pendiente» (#pago-deuda)', /id="pago-deuda"/.test(indexSrc));
  check('tiene la casilla «Pagar en cuotas» (#pago-cuotas-toggle)', /id="pago-cuotas-toggle"[^>]*type="checkbox"|type="checkbox"[^>]*id="pago-cuotas-toggle"/.test(indexSrc));
  check('tiene la etiqueta «Pagar en cuotas»', /Pagar en cuotas/.test(indexSrc));
  check('tiene «Monto de la cuota» con #pago-monto', /for="pago-monto">Monto de la cuota</.test(indexSrc) && /id="pago-monto"/.test(indexSrc));
  check('la sección de cuotas arranca oculta (#pago-cuotas-seccion hidden)', /id="pago-cuotas-seccion" hidden/.test(indexSrc));
  check('«Confirmar pago» arranca deshabilitado', /id="pago-ok"[^>]*disabled/.test(indexSrc));
  check('ya NO existe #pago-recalcular (ni el botón «Recalcular»)', !/pago-recalcular/.test(indexSrc) && !/pago-recalcular/.test(appSrc));
  check('app.js no referencia prefillPagoPersona/restantePagoPersona/recalcularPagoPersona',
    !/prefillPagoPersona|restantePagoPersona|recalcularPagoPersona/.test(appSrc));

  /* ============ [2] Abrir desde la lista de personas ============ */
  console.log('\n[2] Abrir «Pagar a Chiqui»: estado inicial');
  abrirDesdeLista('Chiqui');
  check('el modal se abre', el('dialog-pago-persona').hidden === false);
  check('el título lleva el nombre', el('pago-persona-nombre').textContent === 'Chiqui', el('pago-persona-nombre').textContent);
  check('«Deuda pendiente» muestra fmtUsd de la deuda (' + fmtUsd(5.02) + ')',
    el('pago-deuda').textContent === fmtUsd(5.02), JSON.stringify(el('pago-deuda').textContent));
  check('«Monto a pagar» se prellena con la deuda completa (5.02)',
    el('pago-objetivo').value === numInput(5.02, 2), JSON.stringify(el('pago-objetivo').value));
  check('«Pagar en cuotas» arranca desmarcado', el('pago-cuotas-toggle').checked === false);
  check('la sección de cuotas arranca oculta', el('pago-cuotas-seccion').hidden === true);
  check('la cuenta por defecto es la primera no archivada (zelle)',
    /^<option value="zelle">/.test(el('pago-cuenta').innerHTML), el('pago-cuenta').innerHTML.slice(0, 80));
  check('la fecha arranca en hoy', el('pago-fecha').value === CT.todayISO(), el('pago-fecha').value);
  check('con deuda y objetivo válidos, «Confirmar pago» queda habilitado', el('pago-ok').disabled === false);
  check('sin avisos al abrir', el('pago-msg').textContent === '', JSON.stringify(el('pago-msg').textContent));

  /* El stub no emula la selección de un <select> (innerHTML no cambia .value): se fija a
   * mano la cuenta que el navegador tendría seleccionada por defecto. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });

  /* ============ [3] Tope duro del «Monto a pagar» ============ */
  console.log('\n[3] «Monto a pagar»: no se puede pagar más que la deuda');
  setValue('pago-objetivo', '6');
  check('monto > deuda: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  check('monto > deuda: mensaje exacto',
    el('pago-msg').textContent === 'No puedes pagar más de lo que debes (' + fmtUsd(5.02) + ')',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '');
  check('monto vacío: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  check('monto vacío: mensaje exacto',
    el('pago-msg').textContent === 'El monto a pagar debe ser un número mayor a 0.',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '0');
  check('monto 0: mensaje exacto',
    el('pago-msg').textContent === 'El monto a pagar debe ser un número mayor a 0.',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '5.02');
  check('monto = deuda: vuelve a habilitarse y se limpia el aviso',
    el('pago-ok').disabled === false && el('pago-msg').textContent === '',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '5.029');
  check('tolerancia de 0,009: 5,029 sobre 5,02 sigue permitido', el('pago-ok').disabled === false);
  setValue('pago-objetivo', '5.02');

  /* ============ [4] Modo simple: un solo withdrawal ============ */
  console.log('\n[4] Modo simple: UN withdrawal con nota «Pago a Chiqui»');
  clearToast();
  const antesSimple = st.movements.length;
  click('pago-ok');
  const mvSimple = st.movements[st.movements.length - 1];
  check('registra UN solo movimiento', st.movements.length === antesSimple + 1, antesSimple + ' → ' + st.movements.length);
  check('tipo withdrawal desde la cuenta elegida (zelle)',
    mvSimple && mvSimple.type === 'withdrawal' && mvSimple.out.account === 'zelle',
    JSON.stringify(mvSimple && mvSimple.out));
  check('importe nativo = «Monto a pagar» en USD (5.02)',
    mvSimple && Math.round(mvSimple.out.amount * 100) / 100 === 5.02 && mvSimple.out.currency === 'USD',
    JSON.stringify(mvSimple && mvSimple.out));
  check('nota «Pago a Chiqui» (sin «cuota 1/1»)', mvSimple && mvSimple.note === 'Pago a Chiqui', mvSimple && mvSimple.note);
  check('meta.person = Chiqui y sin meta.concepto',
    mvSimple && mvSimple.meta && mvSimple.meta.person === 'Chiqui' && mvSimple.meta.concepto === undefined,
    JSON.stringify(mvSimple && mvSimple.meta));
  check('guarda la fecha del campo', mvSimple && mvSimple.date === el('pago-fecha').value, mvSimple && mvSimple.date);
  check('la deuda queda en 0', balanceDe('Chiqui') === 0, String(balanceDe('Chiqui')));
  check('toast: «Pago de US$ 5,0200 a Chiqui registrado.»',
    toastText() === 'Pago de ' + fmtUsd(5.02) + ' a Chiqui registrado.', JSON.stringify(toastText()));
  check('el modal se cierra tras confirmar', el('dialog-pago-persona').hidden === true);
  click('pago-ok');
  check('un segundo clic no registra nada más (sesión descartada)',
    st.movements.length === antesSimple + 1, String(st.movements.length));

  /* ============ [5] Modo cuotas ============ */
  console.log('\n[5] Modo cuotas: sección desplegable, Falta por repartir, Quitar y confirmación');
  abrirDesdeLista('Ana');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('Ana: deuda 100 y objetivo prellenado', el('pago-deuda').textContent === fmtUsd(100) && el('pago-objetivo').value === '100.00',
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);
  check('Ana: la sección de cuotas sigue oculta con la casilla desmarcada', el('pago-cuotas-seccion').hidden === true);
  setChecked('pago-cuotas-toggle', true);
  check('marcar «Pagar en cuotas» despliega la sección', el('pago-cuotas-seccion').hidden === false);
  check('«Monto de la cuota» se prellena con lo que falta en la moneda de la cuenta (USD 100)',
    el('pago-monto').value === numInput(100, 2), JSON.stringify(el('pago-monto').value));
  check('«Falta por repartir» = objetivo (nada repartido)',
    el('pago-restante').textContent === 'Falta por repartir: ' + fmtUsd(100), el('pago-restante').textContent);
  check('sin cuotas y con falta, «Confirmar pago» está deshabilitado', el('pago-ok').disabled === true);

  /* Validaciones al añadir cuota (conservan los mensajes de siempre). */
  el('pago-cuenta').value = '';
  el('pago-monto').value = '10';
  click('pago-anadir');
  check('añadir sin cuenta: «Elegí la cuenta de la que sale el pago.»',
    el('pago-msg').textContent === 'Elegí la cuenta de la que sale el pago.', JSON.stringify(el('pago-msg').textContent));
  el('pago-cuenta').value = 'zelle';
  el('pago-monto').value = '0';
  click('pago-anadir');
  check('añadir con monto 0: «El monto de la cuota debe ser mayor que 0.»',
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.', JSON.stringify(el('pago-msg').textContent));
  el('pago-monto').value = '150';
  click('pago-anadir');
  check('añadir con monto > falta: mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(150) + ') supera lo que falta por repartir (' + fmtUsd(100) + ').',
    JSON.stringify(el('pago-msg').textContent));
  const fxConTasas = CT.S.fx;
  const ratesSinMxn = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxn.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxn);
  el('pago-cuenta').value = 'mexico';
  el('pago-monto').value = '100';
  click('pago-anadir');
  check('añadir en moneda sin tasa: mensaje exacto',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: la cuota no se puede sumar al pago.',
    JSON.stringify(el('pago-msg').textContent));
  CT.S.fx = fxConTasas;
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });

  /* Cuota 1: desde Provincial (VES) — 55.000 Bs = 50 USD. */
  el('pago-cuenta').value = 'provincial';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cambiar a cuenta VES reprellena el monto en su moneda',
    el('pago-monto').value === numInput(100 * tasaVes, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = String(50 * tasaVes);
  click('pago-anadir');
  check('cuota 1 (VES) entra en la lista como «1. Provincial»',
    /1\. Provincial/.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 200));
  check('tras 1 cuota de 50 USD: «Falta por repartir: US$ 50,0000»',
    el('pago-restante').textContent === 'Falta por repartir: ' + fmtUsd(50), el('pago-restante').textContent);
  check('con falta > 0,01 y cuotas: mensaje «Falta por repartir … para poder confirmar.»',
    el('pago-msg').textContent === 'Falta por repartir ' + fmtUsd(50) + ' para poder confirmar.',
    JSON.stringify(el('pago-msg').textContent));
  check('con falta, «Confirmar pago» sigue deshabilitado', el('pago-ok').disabled === true);

  /* Cuota 2: desde Zelle (USD) — 50 USD. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('volver a cuenta USD reprellena lo que falta en USD (50.00)',
    el('pago-monto').value === numInput(50, 2), JSON.stringify(el('pago-monto').value));
  click('pago-anadir');
  check('la lista tiene las dos cuotas renumeradas (1. y 2.)',
    /1\. Provincial/.test(el('pago-cuotas').innerHTML) && /2\. Zelle/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('cada fila lleva su botón «Quitar»',
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 2,
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('monto completo: «Falta por repartir: US$ 0,0000»',
    el('pago-restante').textContent === 'Falta por repartir: ' + fmtUsd(0), el('pago-restante').textContent);
  check('monto completo: mensaje «Monto completo: pulse Confirmar pago.»',
    el('pago-msg').textContent === 'Monto completo: pulse Confirmar pago.', JSON.stringify(el('pago-msg').textContent));
  check('monto completo: «+ Añadir cuota» deshabilitado', el('pago-anadir').disabled === true);
  check('monto completo: «Confirmar pago» habilitado', el('pago-ok').disabled === false);

  /* Quitar la cuota 1 (la de VES): vuelve a faltar 50 USD y la lista renumera. */
  fire('pago-cuotas', 'click', { target: { dataset: { quitarCuota: '0' } } });
  check('quitar la 1ª cuota deja solo la de Zelle, renumerada como «1. Zelle»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && !/Provincial/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 200));
  check('tras quitar: «Falta por repartir: US$ 50,0000»',
    el('pago-restante').textContent === 'Falta por repartir: ' + fmtUsd(50), el('pago-restante').textContent);
  check('tras quitar: aviso de lo que falta y confirmar deshabilitado',
    el('pago-msg').textContent === 'Falta por repartir ' + fmtUsd(50) + ' para poder confirmar.' &&
    el('pago-ok').disabled === true, JSON.stringify(el('pago-msg').textContent));
  check('tras quitar: «+ Añadir cuota» vuelve a habilitarse', el('pago-anadir').disabled === false);

  /* Reponer la cuota de VES (50 USD en bolívares). */
  el('pago-cuenta').value = 'provincial';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('el monto se reprellena con los 50 USD que faltan en VES',
    el('pago-monto').value === numInput(50 * tasaVes, 2), JSON.stringify(el('pago-monto').value));
  click('pago-anadir');
  check('vuelven a estar las dos cuotas: 1. Zelle y 2. Provincial',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /2\. Provincial/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));

  /* Bajar el objetivo por debajo de lo cargado: aviso de cuotas que superan y bloqueo. */
  setValue('pago-objetivo', '60');
  check('cuotas > objetivo: mensaje exacto',
    el('pago-msg').textContent === 'Las cuotas cargadas (' + fmtUsd(100) + ') superan el monto a pagar: quitá una cuota o subí el monto.',
    JSON.stringify(el('pago-msg').textContent));
  check('cuotas > objetivo: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  setValue('pago-objetivo', '70');
  check('objetivo 70 (sigue por debajo de 100 cargados): sigue bloqueado', el('pago-ok').disabled === true);
  setValue('pago-objetivo', '100');
  check('objetivo de vuelta en 100: monto completo y confirmar habilitado',
    el('pago-msg').textContent === 'Monto completo: pulse Confirmar pago.' && el('pago-ok').disabled === false,
    JSON.stringify(el('pago-msg').textContent));

  /* Confirmar: un withdrawal por cuota, en orden, con notas cuota i/N. */
  clearToast();
  const antesCuotas = st.movements.length;
  click('pago-ok');
  click('pago-ok'); // doble clic: no debe duplicar
  const mv1 = st.movements[antesCuotas];
  const mv2 = st.movements[antesCuotas + 1];
  check('registra exactamente 2 movimientos (ni 1 ni 4)', st.movements.length === antesCuotas + 2,
    antesCuotas + ' → ' + st.movements.length);
  check('cuota 1/2: withdrawal de Zelle por 50 USD',
    mv1 && mv1.type === 'withdrawal' && mv1.out.account === 'zelle' && mv1.out.amount === 50 && mv1.out.currency === 'USD',
    JSON.stringify(mv1 && mv1.out));
  check('cuota 1/2: nota «Pago a Ana (cuota 1/2)»', mv1 && mv1.note === 'Pago a Ana (cuota 1/2)', mv1 && mv1.note);
  check('cuota 2/2: withdrawal de Provincial por 55.000 VES con rateAt',
    mv2 && mv2.out.account === 'provincial' && mv2.out.amount === 50 * tasaVes && mv2.out.currency === 'VES' && mv2.out.rateAt === tasaVes,
    JSON.stringify(mv2 && mv2.out));
  check('cuota 2/2: nota «Pago a Ana (cuota 2/2)»', mv2 && mv2.note === 'Pago a Ana (cuota 2/2)', mv2 && mv2.note);
  check('las dos cuotas llevan meta.person = Ana y nada de meta.concepto',
    mv1 && mv2 && mv1.meta.person === 'Ana' && mv2.meta.person === 'Ana' &&
    mv1.meta.concepto === undefined && mv2.meta.concepto === undefined,
    JSON.stringify([mv1 && mv1.meta, mv2 && mv2.meta]));
  check('la deuda de Ana baja a 0', balanceDe('Ana') === 0, String(balanceDe('Ana')));
  check('toast: «Pago de US$ 100,0000 a Ana registrado en 2 cuotas.»',
    toastText() === 'Pago de ' + fmtUsd(100) + ' a Ana registrado en 2 cuotas.', JSON.stringify(toastText()));
  check('el modal se cierra tras confirmar en cuotas', el('dialog-pago-persona').hidden === true);

  /* ============ [6] y [7] Informe → Pagar, cancelar sin rastro y reapertura limpia ============ */
  console.log('\n[6] El botón «Pagar» del informe abre este modal y cancelar no deja rastro');
  const movsAntesLuis = st.movements.length;
  fire('personas-lista', 'click', { target: { dataset: { informePersona: 'Luis' } } });
  check('el informe se abre con la persona y su botón «Pagar» apunta a ella',
    el('dialog-informe-persona').hidden === false && el('informe-pagar').dataset.persona === 'Luis',
    JSON.stringify(el('informe-pagar').dataset));
  click('informe-pagar');
  check('«Pagar» cierra el informe y abre el modal de pago de Luis',
    el('dialog-informe-persona').hidden === true &&
    el('dialog-pago-persona').hidden === false &&
    el('pago-persona-nombre').textContent === 'Luis',
    el('pago-persona-nombre').textContent);
  check('Luis: deuda 30 en «Deuda pendiente» y objetivo 30.00',
    el('pago-deuda').textContent === fmtUsd(30) && el('pago-objetivo').value === '30.00',
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  el('pago-monto').value = '10';
  click('pago-anadir');
  check('Luis: la cuota de 10 USD queda en la sesión (aún sin registrar)',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && st.movements.length === movsAntesLuis,
    el('pago-cuotas').innerHTML.slice(0, 120));
  click('pago-cancel');
  check('cancelar cierra el modal', el('dialog-pago-persona').hidden === true);
  check('cancelar no escribe NINGÚN movimiento', st.movements.length === movsAntesLuis,
    movsAntesLuis + ' → ' + st.movements.length);
  check('cancelar no toca la deuda de Luis', balanceDe('Luis') === 30, String(balanceDe('Luis')));
  abrirDesdeLista('Luis');
  check('reabrir reinicia el estado: cuotas vacías, casilla desmarcada y sección oculta',
    el('pago-cuotas-toggle').checked === false && el('pago-cuotas-seccion').hidden === true &&
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    !/data-quitar-cuota/.test(el('pago-cuotas').innerHTML),
    JSON.stringify([el('pago-cuotas-toggle').checked, el('pago-cuotas-seccion').hidden, el('pago-cuotas').innerHTML]));
  check('reabrir reprellena el objetivo con la deuda intacta (30.00)',
    el('pago-objetivo').value === '30.00', JSON.stringify(el('pago-objetivo').value));
  click('pago-cancel');

  /* ============ [8] Pago parcial ============ */
  console.log('\n[8] Pago parcial: 2 sobre una deuda de 5,02 deja Pendiente 3,02');
  abrirDesdeLista('Marta');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setValue('pago-objetivo', '2');
  check('objetivo parcial (2 < 5,02) es válido y habilita confirmar', el('pago-ok').disabled === false);
  const antesParcial = st.movements.length;
  click('pago-ok');
  check('el pago parcial registra UN movimiento', st.movements.length === antesParcial + 1,
    antesParcial + ' → ' + st.movements.length);
  const libroMarta = engine.personLedger(st, CT.S.fx)['Marta'];
  check('personLedger: paid 2, balance (Pendiente) 3,02',
    libroMarta && libroMarta.paid === 2 && libroMarta.balance === 3.02,
    JSON.stringify(libroMarta && { paid: libroMarta.paid, balance: libroMarta.balance }));
  check('la deuda restante se vuelve a ofrecer al reabrir el modal (3.02)',
    (function () {
      abrirDesdeLista('Marta');
      const ok = el('pago-deuda').textContent === fmtUsd(3.02) && el('pago-objetivo').value === '3.02';
      click('pago-cancel');
      return ok;
    })(),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);

  /* ============ [9] Informe: pago en VES con su moneda y tasa ============ */
  console.log('\n[9] Informe: pagos en VES valorados en su moneda + ≈ USD');
  fire('personas-lista', 'click', { target: { dataset: { informePersona: 'Ana' } } });
  const detalleAna = el('informe-persona-detalle').innerHTML;
  check('el pago en VES de Ana se muestra en Bs con su ≈ USD',
    detalleAna.indexOf(CT.fmtMoney(50 * tasaVes, 'VES') + ' ≈ ' + fmtUsd(50)) >= 0,
    detalleAna.slice(0, 600));
  check('el pago en VES ya NO se muestra como «US$ 55.000,00»',
    detalleAna.indexOf(fmtUsd(50 * tasaVes)) < 0, 'aparece ' + fmtUsd(50 * tasaVes));
  click('informe-cerrar');
  check('el informe se cierra con «Cerrar»', el('dialog-informe-persona').hidden === true);

  deuda('SinTasaInforme', 10);
  engine.appendMovement(st, {
    date: '2026-01-12', type: 'withdrawal',
    out: { account: 'provincial', currency: 'VES', amount: 11000 },
    note: 'Pago a SinTasaInforme',
    meta: { person: 'SinTasaInforme' }
  });
  fire('personas-lista', 'click', { target: { dataset: { informePersona: 'SinTasaInforme' } } });
  const detalleSinTasa = el('informe-persona-detalle').innerHTML;
  check('pago en VES sin rateAt: nativo en Bs y «— sin tasa —» (no inventa USD)',
    detalleSinTasa.indexOf(CT.fmtMoney(11000, 'VES') + ' ≈ — sin tasa —') >= 0,
    detalleSinTasa.slice(0, 600));
  click('informe-cerrar');

  /* ============ [10] Modo simple desde cuenta no-USD sin tasa ============ */
  console.log('\n[10] Pago simple desde cuenta no-USD sin tasa publicada');
  deuda('SinTasaMxn', 20);
  abrirDesdeLista('SinTasaMxn');
  const fxConTasas2 = CT.S.fx;
  const ratesSinMxn2 = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxn2.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxn2);
  el('pago-cuenta').value = 'mexico';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cuenta MXN sin tasa en modo simple: mensaje exacto',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: el pago no se puede registrar desde esa cuenta.',
    JSON.stringify(el('pago-msg').textContent));
  check('cuenta MXN sin tasa en modo simple: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  const antesSinTasa = st.movements.length;
  click('pago-ok');
  check('ni invocando el handler se graba el pago ni se cierra el modal',
    st.movements.length === antesSinTasa && el('dialog-pago-persona').hidden === false,
    antesSinTasa + ' → ' + st.movements.length);
  CT.S.fx = fxConTasas2;
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('al volver a una cuenta con tasa, confirmar se habilita y se limpia el aviso',
    el('pago-ok').disabled === false && el('pago-msg').textContent === '',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  click('pago-cancel');

  /* ============ [11] Modo simple desde cuenta VES: redondeo y rateAt ============ */
  console.log('\n[11] Pago simple desde cuenta VES con tasa: nativo redondeado a 2 decimales');
  deuda('Redondeo', 5.02);
  abrirDesdeLista('Redondeo');
  el('pago-cuenta').value = 'provincial';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setValue('pago-objetivo', '5.02');
  check('cuenta VES con tasa: «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  const antesRedondeo = st.movements.length;
  click('pago-ok');
  const mvRedondeo = st.movements[st.movements.length - 1];
  check('registra UN withdrawal desde Provincial en VES con rateAt',
    st.movements.length === antesRedondeo + 1 && mvRedondeo &&
    mvRedondeo.type === 'withdrawal' && mvRedondeo.out.account === 'provincial' &&
    mvRedondeo.out.currency === 'VES' && mvRedondeo.out.rateAt === tasaVes,
    JSON.stringify(mvRedondeo && mvRedondeo.out));
  check('amount nativo = 5,02 × 1.100 = 5522 exacto (sin 5521.999… ni 5522.000…1)',
    mvRedondeo && mvRedondeo.out.amount === 5522, mvRedondeo && String(mvRedondeo.out.amount));
  check('la deuda de Redondeo queda en 0', balanceDe('Redondeo') === 0, String(balanceDe('Redondeo')));

  /* ============ [12] Desmarcar «Pagar en cuotas» limpia las cuotas ============ */
  console.log('\n[12] Desmarcar «Pagar en cuotas» con cuotas cargadas limpia la lista');
  deuda('Toggle', 50);
  abrirDesdeLista('Toggle');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  el('pago-monto').value = '20';
  click('pago-anadir');
  check('con una cuota cargada, la lista la muestra',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 120));
  setChecked('pago-cuotas-toggle', false);
  check('al desmarcar: sección oculta y lista limpia (sin estado oculto)',
    el('pago-cuotas-seccion').hidden === true &&
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    !/data-quitar-cuota/.test(el('pago-cuotas').innerHTML),
    JSON.stringify([el('pago-cuotas-seccion').hidden, el('pago-cuotas').innerHTML]));
  check('al desmarcar: modo simple con objetivo válido deja confirmar habilitado sin aviso',
    el('pago-ok').disabled === false && el('pago-msg').textContent === '',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  setChecked('pago-cuotas-toggle', true);
  check('al volver a marcar: lista vacía y «Falta por repartir» vuelve al objetivo (50)',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Falta por repartir: ' + fmtUsd(50),
    el('pago-restante').textContent);
  click('pago-cancel');

  /* ============ [13] Huecos: deuda 0, nombre con HTML y restante con objetivo inválido ============ */
  console.log('\n[13] Huecos: deuda 0, nombre con caracteres HTML y «Falta por repartir: —»');
  check('Chiqui quedó con deuda 0 tras su pago', balanceDe('Chiqui') === 0, String(balanceDe('Chiqui')));
  abrirDesdeLista('Chiqui');
  check('abrir con deuda 0: «Deuda pendiente» en US$ 0 y objetivo 0.00',
    el('pago-deuda').textContent === fmtUsd(0) && el('pago-objetivo').value === numInput(0, 2),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);
  check('abrir con deuda 0: «Confirmar pago» deshabilitado con aviso de monto > 0',
    el('pago-ok').disabled === true &&
    el('pago-msg').textContent === 'El monto a pagar debe ser un número mayor a 0.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  click('pago-cancel');

  const NOMBRE_HTML = '<b>Eve</b> & "Co"';
  deuda(NOMBRE_HTML, 15);
  CT.renderPersonas();
  const listaHtml = el('personas-lista').innerHTML;
  check('la lista de personas escapa el nombre con caracteres HTML',
    listaHtml.indexOf('&lt;b&gt;Eve&lt;/b&gt; &amp; &quot;Co&quot;') >= 0 &&
    listaHtml.indexOf('<b>Eve</b>') < 0,
    listaHtml.slice(0, 500));
  abrirDesdeLista(NOMBRE_HTML);
  check('el modal muestra el nombre tal cual (textContent) y su deuda',
    el('pago-persona-nombre').textContent === NOMBRE_HTML &&
    el('pago-deuda').textContent === fmtUsd(15) && el('pago-ok').disabled === false,
    JSON.stringify([el('pago-persona-nombre').textContent, el('pago-deuda').textContent]));
  click('pago-cancel');

  abrirDesdeLista('Toggle');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  setValue('pago-objetivo', '0');
  check('objetivo inválido (0) en cuotas: «Falta por repartir: —»',
    el('pago-restante').textContent === 'Falta por repartir: —',
    JSON.stringify(el('pago-restante').textContent));
  setValue('pago-objetivo', '999');
  check('objetivo inválido (> deuda) en cuotas: «Falta por repartir: —»',
    el('pago-restante').textContent === 'Falta por repartir: —',
    JSON.stringify(el('pago-restante').textContent));
  click('pago-cancel');

  console.log('\n===== PAGOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
