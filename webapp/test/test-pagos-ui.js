/* Pruebas de UI del modal «Pagar a <persona>» — `node webapp/test/test-pagos-ui.js`.
 *
 * El modal tiene DOS flujos y un solo tope: la DEUDA pendiente de la persona (derivada
 * del libro con personLedger).
 *   - Flujo simple (por defecto, «Pagar en cuotas» desmarcado): UN `withdrawal` por el
 *     «Monto a pagar» desde la cuenta elegida, con nota «Pago a <persona>»; el monto no
 *     puede superar la deuda.
 *   - Flujo en cuotas («Pagar en cuotas» marcado): «Monto a pagar» desaparece y la
 *     sección de cuotas es una LISTA EDITABLE sin objetivo. Cada cuota se valora en USD
 *     contra la deuda restante (deuda − Σ cuotas) y se registra un `withdrawal` por
 *     cuota, notado «Pago a <persona> (cuota i/N)». Lo que las cuotas no cubran queda
 *     pendiente en la deuda derivada.
 * Aquí se cubre, con DOM simulado y el motor real:
 *   1. index.html tiene los controles nuevos, el bloque de cuotas oculto y ya NO tiene
 *      «Recalcular» ni «Falta por repartir».
 *   2. Al abrir: «Deuda pendiente» visible, objetivo = deuda completa, casilla desmarcada,
 *      sección de cuotas oculta, cuenta por defecto la primera no archivada y fecha de hoy.
 *   3. Tope duro: monto > deuda (+0,009) bloquea «Confirmar pago» con su mensaje; vacío,
 *      0 o no numérico bloquea con «…debe ser un número mayor a 0.»; con monto válido
 *      el aviso informativo es «Pagas <monto>; aún debes <resto>.» (parcial) o
 *      «Deuda completa: pulse Confirmar pago.» (dentro de 0,009 de la deuda).
 *   4. Modo simple: confirma UN withdrawal con nota «Pago a <persona>», baja la deuda y
 *      un segundo clic no duplica nada.
 *   5. Modo cuotas: «Monto a pagar» oculto, cuotas 0,50 Zelle + 1,50 Panamá, «Deuda
 *      restante después del pago» (4,52 → 3,02 → 0,00), mensajes orientativos, «Quitar»
 *      que recalcula y renumera, rechazo de cuota que supera la deuda, confirmación con
 *      2 withdrawals (cuota 1/2 y 2/2) y deuda resultante 3,02; cuota única en VES
 *      conserva nativo + rateAt y el toast va en singular.
 *   6. Cancelar no deja rastro y reabrir el modal reinicia el estado.
 *   7. El botón «Pagar» del informe abre este mismo modal para esa persona.
 *   8. Pago parcial: 2 sobre una deuda de 5,02 avisa «Pagas US$ 2,00; aún debes US$ 3,02.»
 *      y deja «Pendiente» 3,02 en personLedger.
 *   9. Informe: un pago en VES se muestra en Bs + «≈ USD» con su tasa, y sin tasa se
 *      muestra el nativo con «— sin tasa —» (nunca como si fueran USD).
 *  10. Modo simple desde cuenta no-USD sin tasa publicada: mensaje claro y «Confirmar
 *      pago» deshabilitado (no se graba un débito con magnitud equivocada).
 *  11. Modo simple desde cuenta VES con tasa: el nativo se redondea a 2 decimales y
 *      lleva su rateAt.
 *  12. Desmarcar «Pagar en cuotas» con cuotas cargadas limpia la lista (sin estado
 *      oculto) y restaura «Monto a pagar» con la deuda completa.
 *  13. Huecos: deuda 0 bloquea confirmar (simple y en cuotas), nombre con caracteres
 *      HTML se escapa y en cuotas se rechaza cualquier cuota sobre deuda 0.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const engine = require('../assets/engine.js');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const stylesSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'styles.css'), 'utf8');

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
  deuda('Ana', 5.02);      // flujo en cuotas (0,50 Zelle + 1,50 Panamá → quedan 3,02)
  deuda('Luis', 30);       // informe → pagar + cancelar
  deuda('Marta', 5.02);    // pago parcial (2 → Pendiente 3,02)

  const balanceDe = persona => {
    const libro = engine.personLedger(st, CT.S.fx);
    return libro[persona] ? libro[persona].balance : 0;
  };

  /* ============ [1] index.html: controles del rediseño ============ */
  console.log('\n[1] index.html: controles nuevos, sin «Recalcular» ni «Falta por repartir»');
  check('tiene «Deuda pendiente» (#pago-deuda)', /id="pago-deuda"/.test(indexSrc));
  check('tiene la casilla «Pagar en cuotas» (#pago-cuotas-toggle)', /id="pago-cuotas-toggle"[^>]*type="checkbox"|type="checkbox"[^>]*id="pago-cuotas-toggle"/.test(indexSrc));
  check('tiene la etiqueta «Pagar en cuotas»', /Pagar en cuotas/.test(indexSrc));
  check('«Monto a pagar» tiene su contenedor #pago-objetivo-wrap con label e input',
    /id="pago-objetivo-wrap"[\s\S]*?for="pago-objetivo">Monto a pagar</.test(indexSrc) &&
    /id="pago-objetivo-wrap"[\s\S]*?id="pago-objetivo"/.test(indexSrc));
  check('tiene «Monto de la cuota» con #pago-monto', /for="pago-monto">Monto de la cuota</.test(indexSrc) && /id="pago-monto"/.test(indexSrc));
  check('la sección de cuotas arranca oculta (#pago-cuotas-seccion hidden)', /id="pago-cuotas-seccion" hidden/.test(indexSrc));
  const bloqueCuotas = (indexSrc.match(/<div id="pago-cuotas-seccion"[\s\S]*?<\/div>\s*<\/div>/) || [''])[0];
  check('el bloque de cuotas (monto, añadir, lista y restante) vive dentro de #pago-cuotas-seccion',
    /id="pago-monto"/.test(bloqueCuotas) && /id="pago-anadir"/.test(bloqueCuotas) &&
    /id="pago-cuotas"/.test(bloqueCuotas) && /id="pago-restante"/.test(bloqueCuotas),
    bloqueCuotas.slice(0, 200));
  check('«Confirmar pago» arranca deshabilitado', /id="pago-ok"[^>]*disabled/.test(indexSrc));
  check('ya NO existe #pago-recalcular (ni el botón «Recalcular»)', !/pago-recalcular/.test(indexSrc) && !/pago-recalcular/.test(appSrc));
  check('ya NO existe el texto ni el control «Falta por repartir»',
    !/Falta por repartir/i.test(appSrc) && !/Falta por repartir/i.test(indexSrc) &&
    !/Falta por repartir/i.test(stylesSrc));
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
  check('«Monto a pagar» visible en modo simple (#pago-objetivo-wrap sin hidden)',
    el('pago-objetivo-wrap').hidden === false);
  check('la sección de cuotas arranca oculta', el('pago-cuotas-seccion').hidden === true);
  check('sin cuotas, la línea de deuda restante queda vacía y oculta con la sección',
    el('pago-restante').textContent === '', JSON.stringify(el('pago-restante').textContent));
  check('la cuenta por defecto es la primera no archivada (zelle)',
    /^<option value="zelle">/.test(el('pago-cuenta').innerHTML), el('pago-cuenta').innerHTML.slice(0, 80));
  check('la fecha arranca en hoy', el('pago-fecha').value === CT.todayISO(), el('pago-fecha').value);
  check('con deuda y objetivo válidos, «Confirmar pago» queda habilitado', el('pago-ok').disabled === false);
  check('objetivo = deuda completa: aviso «Deuda completa: pulse Confirmar pago.»',
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.', JSON.stringify(el('pago-msg').textContent));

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
  setValue('pago-objetivo', '2');
  check('monto parcial (2 sobre 5,02): «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  check('monto parcial: aviso exacto «Pagas US$ 2,00; aún debes US$ 3,02.»',
    el('pago-msg').textContent === 'Pagas ' + fmtUsd(2) + '; aún debes ' + fmtUsd(3.02) + '.' &&
    el('pago-msg').textContent === 'Pagas US$ 2,00; aún debes US$ 3,02.',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '5.02');
  check('monto = deuda: vuelve a habilitarse con «Deuda completa: pulse Confirmar pago.»',
    el('pago-ok').disabled === false && el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  setValue('pago-objetivo', '5.029');
  check('tolerancia de 0,009: 5,029 sobre 5,02 sigue permitido y cuenta como deuda completa',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  setValue('pago-objetivo', '5.015');
  check('monto a 0,005 de la deuda (dentro de 0,009): también es deuda completa',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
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

  /* ============ [5] Modo cuotas: lista editable de descuentos, sin objetivo ============ */
  console.log('\n[5] Modo cuotas: lista editable, deuda restante y confirmación');
  abrirDesdeLista('Ana');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('Ana: deuda 5,02 y objetivo prellenado con la deuda',
    el('pago-deuda').textContent === fmtUsd(5.02) && el('pago-objetivo').value === numInput(5.02, 2),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);
  check('Ana: la sección de cuotas sigue oculta con la casilla desmarcada', el('pago-cuotas-seccion').hidden === true);
  setChecked('pago-cuotas-toggle', true);
  check('marcar «Pagar en cuotas» despliega la sección de cuotas', el('pago-cuotas-seccion').hidden === false);
  check('marcar «Pagar en cuotas» OCULTA «Monto a pagar» (#pago-objetivo-wrap hidden)',
    el('pago-objetivo-wrap').hidden === true);
  check('«Monto de la cuota» se prellena con la deuda en la moneda de la cuenta (USD 5,02)',
    el('pago-monto').value === numInput(5.02, 2), JSON.stringify(el('pago-monto').value));
  check('«Deuda restante después del pago» arranca en la deuda (5,02)',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(5.02),
    el('pago-restante').textContent);
  check('sin cuotas: «Confirmar pago» deshabilitado y sin mensaje',
    el('pago-ok').disabled === true && el('pago-msg').textContent === '',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));

  /* Validaciones al añadir cuota (sin objetivo: el tope es la deuda pendiente). */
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
  el('pago-monto').value = 'x';
  click('pago-anadir');
  check('añadir con monto no numérico: «El monto de la cuota debe ser mayor que 0.»',
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.', JSON.stringify(el('pago-msg').textContent));
  el('pago-monto').value = '6';
  click('pago-anadir');
  check('añadir con monto > deuda: mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(6) + ') supera la deuda pendiente (' + fmtUsd(5.02) + ').',
    JSON.stringify(el('pago-msg').textContent));
  const fxConTasas = CT.S.fx;
  const ratesSinMxn = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxn.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxn);
  el('pago-cuenta').value = 'mexico';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cuenta sin tasa publicada: «Monto de la cuota» no se prellena con USD crudo',
    el('pago-monto').value === '', JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '100';
  click('pago-anadir');
  check('añadir en moneda sin tasa: mensaje exacto',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: la cuota no se puede sumar al pago.',
    JSON.stringify(el('pago-msg').textContent));
  CT.S.fx = fxConTasas;
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('al volver a Zelle: «Monto de la cuota» se reprellena con la deuda (5,02)',
    el('pago-monto').value === numInput(5.02, 2), JSON.stringify(el('pago-monto').value));

  /* Cuota 1: 0,50 desde Zelle (USD). */
  el('pago-monto').value = '0.5';
  click('pago-anadir');
  check('cuota 1 (Zelle) entra en la lista como «1. Zelle» con su monto nativo y ≈ USD',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /0,50/.test(el('pago-cuotas').innerHTML) &&
    /≈/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 240));
  check('tras 0,50 USD: «Deuda restante después del pago: US$ 4,52»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(4.52),
    el('pago-restante').textContent);
  check('con 1 cuota y deuda pendiente: mensaje orientativo exacto',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(0.5) + '; quedarán ' + fmtUsd(4.52) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('con 1 cuota (aunque no cubra la deuda): «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  check('tras añadir: «Monto de la cuota» se reprellena con el resto (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));

  /* Cuota 2: cambiar a Panamá (USD) y añadir 1,50. */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cambiar a Panamá reprellena «Monto de la cuota» con el resto en la moneda nueva (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '1.5';
  click('pago-anadir');
  check('la lista tiene las dos cuotas: «1. Zelle» y «2. Panamá»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /2\. Panamá/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('cada fila lleva su botón «Quitar»',
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 2,
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('tras 2,00 USD en cuotas: «Deuda restante después del pago: US$ 3,02»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(3.02),
    el('pago-restante').textContent);
  check('con 2 cuotas y deuda pendiente: «Se pagará US$ 2,00; quedarán US$ 3,02 pendientes.»',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(2) + '; quedarán ' + fmtUsd(3.02) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('con 2 cuotas parciales: «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  check('tras añadir: «Monto de la cuota» se reprellena con el resto (3,02)',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));

  /* La fecha no pisa lo que el usuario teclea en «Monto de la cuota». */
  el('pago-monto').value = '0.75';
  fire('pago-fecha', 'change', { target: el('pago-fecha') });
  check('cambiar la fecha no pisa «Monto de la cuota»', el('pago-monto').value === '0.75', el('pago-monto').value);
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cambiar la cuenta sí reprellena «Monto de la cuota» (3,02)',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));

  /* Cuota que supera la deuda pendiente (3,02): se rechaza con el mensaje exacto. */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  el('pago-monto').value = '4';
  click('pago-anadir');
  check('cuota que supera la deuda pendiente: mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(4) + ') supera la deuda pendiente (' + fmtUsd(3.02) + ').',
    JSON.stringify(el('pago-msg').textContent));
  check('la cuota rechazada no entra en la lista',
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 2 &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(3.02),
    el('pago-cuotas').innerHTML.slice(0, 300));

  /* Quitar una cuota recalcula la deuda restante y renumera la lista. */
  fire('pago-cuotas', 'click', { target: { dataset: { quitarCuota: '1' } } });
  check('quitar la 2ª cuota (Panamá) deja solo «1. Zelle»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && !/Panamá/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 200));
  check('tras quitar Panamá: «Deuda restante después del pago: US$ 4,52»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(4.52),
    el('pago-restante').textContent);
  check('tras quitar: mensaje «Se pagará US$ 0,50; quedarán US$ 4,52 pendientes.»',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(0.5) + '; quedarán ' + fmtUsd(4.52) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('tras quitar: «Monto de la cuota» se reprellena con el resto (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));

  /* Reponer la cuota de Panamá (1,50 USD). */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  el('pago-monto').value = '1.5';
  click('pago-anadir');
  check('vuelven a estar las dos cuotas: «1. Zelle» y «2. Panamá»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /2\. Panamá/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));

  /* Cubrir la deuda completa (3,02 restantes con una cuota de Zelle): restante 0. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('al cambiar a Zelle el monto se reprellena con los 3,02 pendientes',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '3.02';
  click('pago-anadir');
  check('deuda completa: «Deuda restante después del pago: US$ 0,00»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(0),
    el('pago-restante').textContent);
  check('deuda completa: mensaje «Deuda completa: pulse Confirmar pago.»',
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.', JSON.stringify(el('pago-msg').textContent));
  check('deuda completa: «Monto de la cuota» queda vacío (nada por repartir)',
    el('pago-monto').value === '', JSON.stringify(el('pago-monto').value));
  check('deuda completa: «Confirmar pago» habilitado', el('pago-ok').disabled === false);

  /* Volver al escenario de 2 cuotas parciales (0,50 Zelle + 1,50 Panamá) para confirmar. */
  fire('pago-cuotas', 'click', { target: { dataset: { quitarCuota: '2' } } });
  check('quitar la 3ª cuota devuelve la deuda restante a 3,02',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(3.02),
    el('pago-restante').textContent);
  check('con 2 cuotas parciales: mensaje y confirmar habilitado',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(2) + '; quedarán ' + fmtUsd(3.02) + ' pendientes.' &&
    el('pago-ok').disabled === false, JSON.stringify(el('pago-msg').textContent));

  /* El objetivo oculto NO condiciona el modo cuotas (aunque esté vacío). */
  setValue('pago-objetivo', '');
  check('en cuotas, un «Monto a pagar» oculto inválido no bloquea ni cambia el mensaje',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(2) + '; quedarán ' + fmtUsd(3.02) + ' pendientes.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));

  /* Confirmar: un withdrawal por cuota, en orden, con notas cuota i/N; queda deuda 3,02. */
  clearToast();
  const antesCuotas = st.movements.length;
  click('pago-ok');
  click('pago-ok'); // doble clic: no debe duplicar
  const mv1 = st.movements[antesCuotas];
  const mv2 = st.movements[antesCuotas + 1];
  check('registra exactamente 2 movimientos (ni 1 ni 4)', st.movements.length === antesCuotas + 2,
    antesCuotas + ' → ' + st.movements.length);
  check('cuota 1/2: withdrawal de Zelle por 0,50 USD',
    mv1 && mv1.type === 'withdrawal' && mv1.out.account === 'zelle' && mv1.out.amount === 0.5 && mv1.out.currency === 'USD',
    JSON.stringify(mv1 && mv1.out));
  check('cuota 1/2: nota «Pago a Ana (cuota 1/2)»', mv1 && mv1.note === 'Pago a Ana (cuota 1/2)', mv1 && mv1.note);
  check('cuota 2/2: withdrawal de Panamá por 1,50 USD',
    mv2 && mv2.out.account === 'panama' && mv2.out.amount === 1.5 && mv2.out.currency === 'USD',
    JSON.stringify(mv2 && mv2.out));
  check('cuota 2/2: nota «Pago a Ana (cuota 2/2)»', mv2 && mv2.note === 'Pago a Ana (cuota 2/2)', mv2 && mv2.note);
  check('las dos cuotas llevan meta.person = Ana y nada de meta.concepto',
    mv1 && mv2 && mv1.meta.person === 'Ana' && mv2.meta.person === 'Ana' &&
    mv1.meta.concepto === undefined && mv2.meta.concepto === undefined,
    JSON.stringify([mv1 && mv1.meta, mv2 && mv2.meta]));
  check('la deuda de Ana queda en 3,02 (las cuotas parciales no cubren todo)',
    balanceDe('Ana') === 3.02, String(balanceDe('Ana')));
  check('toast: «Pago de US$ 2,00 a Ana registrado en 2 cuotas.»',
    toastText() === 'Pago de ' + fmtUsd(2) + ' a Ana registrado en 2 cuotas.', JSON.stringify(toastText()));
  check('el modal se cierra tras confirmar en cuotas', el('dialog-pago-persona').hidden === true);

  /* Cuota única en VES: conserva monto nativo y rateAt, y el toast usa singular. */
  deuda('CuotasVes', 5.02);
  abrirDesdeLista('CuotasVes');
  el('pago-cuenta').value = 'provincial';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('cuenta VES en cuotas: «Monto de la cuota» se prellena en bolívares (5.522,00)',
    el('pago-monto').value === numInput(5.02 * tasaVes, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '5522';
  click('pago-anadir');
  check('cuota VES de 5.522 Bs: ≈ US$ 5,02 y deuda restante 0,00',
    /≈/.test(el('pago-cuotas').innerHTML) && /5,02/.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(0),
    el('pago-cuotas').innerHTML.slice(0, 240));
  check('cuota única completa: mensaje «Deuda completa: pulse Confirmar pago.»',
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.', JSON.stringify(el('pago-msg').textContent));
  clearToast();
  const antesVes = st.movements.length;
  click('pago-ok');
  const mvVes = st.movements[antesVes];
  check('cuota VES única: withdrawal de Provincial en VES con rateAt',
    st.movements.length === antesVes + 1 && mvVes && mvVes.out.account === 'provincial' &&
    mvVes.out.currency === 'VES' && mvVes.out.amount === 5522 && mvVes.out.rateAt === tasaVes,
    JSON.stringify(mvVes && mvVes.out));
  check('cuota VES única: nota «Pago a CuotasVes (cuota 1/1)»',
    mvVes && mvVes.note === 'Pago a CuotasVes (cuota 1/1)', mvVes && mvVes.note);
  check('cuota VES única: toast en singular «en 1 cuota.»',
    toastText() === 'Pago de ' + fmtUsd(5.02) + ' a CuotasVes registrado en 1 cuota.', JSON.stringify(toastText()));
  check('cuota VES única: la deuda de CuotasVes queda en 0', balanceDe('CuotasVes') === 0, String(balanceDe('CuotasVes')));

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
  check('objetivo parcial: aviso exacto «Pagas US$ 2,00; aún debes US$ 3,02.»',
    el('pago-msg').textContent === 'Pagas US$ 2,00; aún debes US$ 3,02.',
    JSON.stringify(el('pago-msg').textContent));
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
  deuda('InformeVes', 10);
  engine.appendMovement(st, {
    date: '2026-01-12', type: 'withdrawal',
    out: { account: 'provincial', currency: 'VES', amount: 11000, rateAt: tasaVes },
    note: 'Pago a InformeVes',
    meta: { person: 'InformeVes' }
  });
  fire('personas-lista', 'click', { target: { dataset: { informePersona: 'InformeVes' } } });
  const detalleVes = el('informe-persona-detalle').innerHTML;
  check('el pago en VES se muestra en Bs con su ≈ USD',
    detalleVes.indexOf(CT.fmtMoney(11000, 'VES') + ' ≈ ' + fmtUsd(10)) >= 0,
    detalleVes.slice(0, 600));
  check('el pago en VES ya NO se muestra como «US$ 11.000,00»',
    detalleVes.indexOf(fmtUsd(11000)) < 0, 'aparece ' + fmtUsd(11000));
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
  setValue('pago-objetivo', '10');
  check('cuenta MXN sin tasa con monto parcial: el aviso de sin tasa tapa al informativo',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: el pago no se puede registrar desde esa cuenta.',
    JSON.stringify(el('pago-msg').textContent));
  setValue('pago-objetivo', '20');
  check('cuenta MXN sin tasa en modo simple: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  const antesSinTasa = st.movements.length;
  click('pago-ok');
  check('ni invocando el handler se graba el pago ni se cierra el modal',
    st.movements.length === antesSinTasa && el('dialog-pago-persona').hidden === false,
    antesSinTasa + ' → ' + st.movements.length);
  CT.S.fx = fxConTasas2;
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('al volver a una cuenta con tasa, confirmar se habilita y vuelve el aviso informativo',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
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
  console.log('\n[12] Desmarcar «Pagar en cuotas» limpia la lista y restaura «Monto a pagar»');
  deuda('Toggle', 50);
  abrirDesdeLista('Toggle');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('en cuotas: «Monto a pagar» oculto', el('pago-objetivo-wrap').hidden === true);
  el('pago-monto').value = '20';
  click('pago-anadir');
  check('con una cuota cargada, la lista la muestra',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 120));
  setValue('pago-objetivo', '10'); // objetivo oculto manipulado: al desmarcar debe restaurarse
  setChecked('pago-cuotas-toggle', false);
  check('al desmarcar: «Monto a pagar» vuelve a ser visible', el('pago-objetivo-wrap').hidden === false);
  check('al desmarcar: sección oculta y lista limpia (sin estado oculto)',
    el('pago-cuotas-seccion').hidden === true &&
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    !/data-quitar-cuota/.test(el('pago-cuotas').innerHTML),
    JSON.stringify([el('pago-cuotas-seccion').hidden, el('pago-cuotas').innerHTML]));
  check('al desmarcar: «Monto a pagar» se restaura prellenado con la deuda (50.00)',
    el('pago-objetivo').value === numInput(50, 2), JSON.stringify(el('pago-objetivo').value));
  check('al desmarcar: línea de deuda restante vacía', el('pago-restante').textContent === '',
    JSON.stringify(el('pago-restante').textContent));
  check('al desmarcar: modo simple con objetivo válido deja confirmar habilitado y avisa deuda completa',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  setChecked('pago-cuotas-toggle', true);
  check('al volver a marcar: lista vacía y restante vuelve a la deuda completa (50,00)',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(50),
    el('pago-restante').textContent);
  click('pago-cancel');

  /* ============ [13] Huecos: deuda 0 (simple y cuotas) y nombre con HTML ============ */
  console.log('\n[13] Huecos: deuda 0 bloquea confirmar (simple y cuotas) y nombre con HTML');
  check('Chiqui quedó con deuda 0 tras su pago', balanceDe('Chiqui') === 0, String(balanceDe('Chiqui')));
  abrirDesdeLista('Chiqui');
  check('abrir con deuda 0: «Deuda pendiente» en US$ 0 y objetivo 0.00',
    el('pago-deuda').textContent === fmtUsd(0) && el('pago-objetivo').value === numInput(0, 2),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo').value);
  check('abrir con deuda 0: «Confirmar pago» deshabilitado con aviso de monto > 0',
    el('pago-ok').disabled === true &&
    el('pago-msg').textContent === 'El monto a pagar debe ser un número mayor a 0.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  /* Deuda 0 en cuotas: no hay deuda que descontar, ninguna cuota entra y no se confirma. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('deuda 0 en cuotas: «Deuda restante después del pago: US$ 0,00» y confirmar deshabilitado',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(0) &&
    el('pago-ok').disabled === true,
    JSON.stringify([el('pago-restante').textContent, el('pago-ok').disabled]));
  el('pago-monto').value = '1';
  click('pago-anadir');
  check('deuda 0 en cuotas: añadir 1 USD se rechaza con el mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(1) + ') supera la deuda pendiente (' + fmtUsd(0) + ').',
    JSON.stringify(el('pago-msg').textContent));
  const antesDeudaCero = st.movements.length;
  click('pago-ok');
  check('deuda 0 en cuotas: ni confirmando se registra nada',
    st.movements.length === antesDeudaCero && el('dialog-pago-persona').hidden === false,
    antesDeudaCero + ' → ' + st.movements.length);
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

  console.log('\n===== PAGOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
