/* Pruebas de UI del modal «Pagar a <persona>» — `node webapp/test/test-pagos-ui.js`.
 *
 * El modal tiene DOS flujos y un solo tope: la DEUDA pendiente de la persona (derivada
 * del libro con personLedger). La fecha del asiento es SIEMPRE HOY (`todayISO()`,
 * fijada al confirmar): el modal no tiene campo de fecha.
 *   - Flujo simple (por defecto, «Pagar en cuotas» desmarcado): «Monto a pagar» es un
 *     importe CONGELADO (solo lectura) con la deuda completa; «Confirmar pago» registra
 *     UN `withdrawal` por esa deuda total desde la cuenta elegida, con nota
 *     «Pago a <persona>».
 *   - Flujo en cuotas («Pagar en cuotas» marcado): «Monto a pagar» desaparece y la
 *     sección de cuotas es una LISTA EDITABLE sin objetivo, con un bloque de resumen
 *     de deuda («Deuda … · Pagas ahora … · Queda …») donde estaba la Fecha. Cada cuota
 *     se valora en USD contra la deuda restante (deuda − Σ cuotas) y se registra un
 *     `withdrawal` por cuota, notado «Pago a <persona> (cuota i/N)». Lo que las cuotas
 *     no cubran queda pendiente en la deuda derivada.
 * Aquí se cubre, con DOM simulado y el motor real:
 *   1. index.html tiene los controles nuevos, el bloque de cuotas oculto, el resumen de
 *      deuda oculto, «Monto a pagar» sin input editable, ningún campo Fecha y ya NO
 *      tiene «Recalcular» ni «Falta por repartir».
 *   2. Al abrir: «Deuda pendiente» visible, «Monto a pagar» congelado con la deuda,
 *      casilla desmarcada, sección de cuotas y resumen ocultos, cuenta por defecto la
 *      primera no archivada y aviso «Deuda completa: pulse Confirmar pago.».
 *   3. «Monto a pagar» está congelado: no hay input ni handler que lo edite; el modal
 *      no engancha ningún campo de fecha.
 *   4. Modo simple: confirma UN withdrawal con nota «Pago a <persona>», fecha de hoy,
 *      importe = deuda completa, baja la deuda a 0 y un segundo clic no duplica nada.
 *   5. Modo cuotas: «Monto a pagar» oculto, resumen de deuda en vivo (Deuda/Pagas
 *      ahora/Queda) al añadir 0,50 Zelle + 1,50 Panamá (Pagas 2,00 · Queda 3,02),
 *      «Deuda restante después del pago» (4,52 → 3,02 → 0,00), mensajes orientativos,
 *      «Quitar» que recalcula y renumera, rechazo de cuota que supera la deuda,
 *      confirmación con 2 withdrawals (cuota 1/2 y 2/2) con fecha de hoy y deuda
 *      resultante 3,02; cuota única en VES conserva nativo + rateAt y toast singular.
 *   6. Cancelar no deja rastro y reabrir el modal reinicia el estado.
 *   7. El botón «Pagar» del informe abre este mismo modal para esa persona.
 *   8. Pago parcial: 1 cuota de 2,00 sobre una deuda de 5,02 avisa «Se pagará US$ 2,00;
 *      quedarán US$ 3,02 pendientes.» y deja «Pendiente» 3,02 en personLedger.
 *   9. Informe: un pago en VES se muestra en Bs + «≈ USD» con su tasa, y sin tasa se
 *      muestra el nativo con «— sin tasa —» (nunca como si fueran USD).
 *  10. Modo simple desde cuenta no-USD sin tasa publicada: mensaje claro y «Confirmar
 *      pago» deshabilitado (no se graba un débito con magnitud equivocada).
 *  11. Modo simple desde cuenta VES con tasa: el nativo se redondea a 2 decimales y
 *      lleva su rateAt.
 *  12. Desmarcar «Pagar en cuotas» con cuotas cargadas limpia la lista (sin estado
 *      oculto), oculta el resumen y deja «Monto a pagar» congelado en la deuda.
 *  13. Huecos: deuda 0 bloquea confirmar (simple y en cuotas) con «No hay deuda
 *      pendiente para esta persona.», nombre con caracteres HTML se escapa y en cuotas
 *      se rechaza cualquier cuota sobre deuda 0.
 *  14. Errores de validación en el AVISO de la app: al pulsar «+ Añadir cuota» los
 *      rechazos (monto vacío/«abc»/0, cuota > deuda pendiente, sin cuenta, moneda sin
 *      tasa) abren #dialog-confirm (showMessageAction: título, motivo exacto, botón único
 *      «Entendido» en danger y Cancelar oculto) y dejan el texto también en #pago-msg; al
 *      cerrar el aviso, #dialog-pago-persona sigue abierto con overlay activo y
 *      body.modal-open, la lista no cambia y una cuota válida posterior funciona igual.
 *      El fallo del motor al confirmar también abre el aviso con su motivo.
 *  15. Apilado (z-index): con body.modal-open, #dialog-pago-persona baja a 9999 (encima
 *      del overlay 9998 y debajo de #dialog-confirm 10050), así el aviso se ve sobre el
 *      modal de pago; #dialog-confirm-op (9999) y #dialog-capital-wrap (10000) también
 *      quedan debajo del aviso.
 *  16. Editar «Monto de la cuota» tras un error de validación («abc» o cuota > deuda)
 *      limpia el texto viejo de #pago-msg al teclear (evento input), conserva lo
 *      tecleado y no abre avisos; «+ Añadir cuota» con 0.20 carga la cuota y deja el
 *      estado informativo vigente (que teclear después no borra).
 *  17. Aviso de saldo al elegir Zinli (saldo 0): modal «Cuenta sin saldo» con el mensaje
 *      exacto; «Entendido» lo cierra y el pago sigue abierto con overlay. Al añadir una
 *      cuota que supera el saldo avisa «Saldo insuficiente» y la cuota SÍ queda añadida;
 *      confirmar registra un solo withdrawal y la cuenta queda en negativo.
 *  18. Cuota que supera el saldo (0,50 con cuota 1,00) avisa «Saldo insuficiente» con
 *      importes exactos y se añade; cuota que no lo supera (0,40; 0,50 = saldo exacto)
 *      no abre aviso. Los avisos no tocan #pago-msg ni duplican movimientos.
 *  19. Modo simple con cuenta sin saldo: confirmación «Sí, pagar» (danger) / «Cancelar»;
 *      Cancelar no registra y deja el modal utilizable; Sí registra una sola vez (doble
 *      clic no duplica). Saldo exactamente igual al pago no pide confirmación.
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
/* En index.html los modales nacen ocultos; el stub no parsea atributos. Importa que
 * #dialog-capital-wrap y #dialog-confirm-op arranquen ocultos: closeConfirmAction() no
 * limpia overlay mientras siga visible cualquiera de los modales que el aviso tapa. */
['dialog-alertas', 'dialog-confirm', 'dialog-capital-wrap', 'dialog-confirm-op', 'dialog-pago-persona']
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
const fmtMoney = (v, code) => (typeof CT.fmtMoney === 'function' ? CT.fmtMoney(v, code) : '«fmtMoney ausente»');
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
function setChecked(id, on) { el(id).checked = !!on; fire(id, 'change', { target: el(id) }); }
/* Abre el modal como el usuario: delegación de #personas-lista (data-pago-persona). */
function abrirDesdeLista(persona) {
  fire('personas-lista', 'click', { target: { dataset: { pagoPersona: persona } } });
}

/* Aviso de la app (#dialog-confirm vía showMessageAction): visible, con título y motivo
 * exactos, botón único «Entendido» en danger y «Cancelar» oculto. */
function esAviso(titulo, motivo) {
  return el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === titulo &&
    el('dialog-confirm-message').textContent === motivo &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === true;
}
function detalleAviso() {
  return JSON.stringify({
    hidden: el('dialog-confirm').hidden,
    titulo: el('dialog-confirm-title').textContent,
    mensaje: el('dialog-confirm-message').textContent,
    ok: el('dialog-confirm-ok').textContent,
    clase: el('dialog-confirm-ok').className,
    cancelHidden: el('dialog-confirm-cancel').hidden
  });
}
/* Cerrado el aviso, el modal de pago sigue abierto con overlay activo y body.modal-open. */
function pagoConOverlay() {
  return el('dialog-pago-persona').hidden === false &&
    el('modal-overlay').classList.contains('active') &&
    documentStub.body.classList.contains('modal-open');
}
function detalleAvisoYCierre() {
  return JSON.stringify({
    avisoHidden: el('dialog-confirm').hidden,
    pagoPersonaHidden: el('dialog-pago-persona').hidden,
    overlay: el('modal-overlay').classList.contains('active'),
    modalOpen: documentStub.body.classList.contains('modal-open')
  });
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
  console.log('\n[1] index.html: controles nuevos, sin Fecha editable, sin «Recalcular» ni «Falta por repartir»');
  check('tiene «Deuda pendiente» (#pago-deuda)', /id="pago-deuda"/.test(indexSrc));
  check('tiene la casilla «Pagar en cuotas» (#pago-cuotas-toggle)', /id="pago-cuotas-toggle"[^>]*type="checkbox"|type="checkbox"[^>]*id="pago-cuotas-toggle"/.test(indexSrc));
  check('tiene la etiqueta «Pagar en cuotas»', /Pagar en cuotas/.test(indexSrc));
  const wrapObjetivo = (indexSrc.match(/<div id="pago-objetivo-wrap"[\s\S]*?<\/div>/) || [''])[0];
  check('«Monto a pagar» conserva el rótulo y muestra el importe congelado SIN input editable',
    /id="pago-objetivo-wrap"/.test(wrapObjetivo) && /Monto a pagar/.test(wrapObjetivo) &&
    /id="pago-objetivo-valor"/.test(wrapObjetivo) && !/<input/.test(wrapObjetivo),
    wrapObjetivo);
  check('ya NO existe el input editable #pago-objetivo (ni en index.html ni en app.js)',
    !/id="pago-objetivo"/.test(indexSrc) && !/['"]pago-objetivo['"]/.test(appSrc));
  check('tiene el bloque de resumen de deuda #pago-resumen-deuda (oculto al arrancar)',
    /id="pago-resumen-deuda"[^>]*hidden/.test(indexSrc));
  check('#pago-resumen-deuda vive donde estaba la Fecha (después de las cuotas y antes de los botones)',
    indexSrc.indexOf('id="pago-resumen-deuda"') > indexSrc.indexOf('id="pago-cuotas-seccion"') &&
    indexSrc.indexOf('id="pago-resumen-deuda"') < indexSrc.indexOf('id="pago-ok"'));
  const modalPago = (indexSrc.match(/<div class="card dialog-pago-persona"[\s\S]*?id="pago-msg"><\/p>/) || [''])[0];
  check('el modal NO tiene campo Fecha (#pago-fecha ni type="date")',
    !/pago-fecha/.test(indexSrc) && !/pago-fecha/.test(appSrc) &&
    !/type="date"/.test(modalPago),
    modalPago.slice(0, 200));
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

  /* Apilado del aviso: en index.html #dialog-confirm va ANTES que #dialog-pago-persona,
   * así que si ambos quedan a 10050 el pago tapa el aviso. La regla de body.modal-open
   * baja el pago a 9999 (sobre #modal-overlay = 9998 y bajo #dialog-confirm = 10050). */
  const zConfirm = Number((stylesSrc.match(/\.dialog-confirm\s*\{[\s\S]*?z-index:\s*(\d+);/) || [])[1]);
  const zPagoModalOpen = Number((stylesSrc.match(/body\.modal-open #dialog-pago-persona\s*\{\s*z-index:\s*(\d+);\s*\}/) || [])[1]);
  const zOpModalOpen = Number((stylesSrc.match(/body\.modal-open #dialog-confirm-op\s*\{[\s\S]*?z-index:\s*(\d+);/) || [])[1]);
  const zCapital = Number((stylesSrc.match(/\.capital-modal,\s*\.dialog-persona,\s*\.dialog-pago-persona,\s*\.dialog-informe-persona\s*\{\s*z-index:\s*(\d+);\s*\}/) || [])[1]);
  check('styles.css: body.modal-open baja #dialog-pago-persona a 9999 (sobre overlay 9998 y bajo #dialog-confirm 10050)',
    zPagoModalOpen === 9999 && zPagoModalOpen > 9998 && zConfirm === 10050 && zPagoModalOpen < zConfirm &&
    indexSrc.indexOf('id="dialog-confirm"') < indexSrc.indexOf('id="dialog-pago-persona"'),
    JSON.stringify({ zConfirm, zPagoModalOpen }));
  check('styles.css: #dialog-confirm-op (9999) y #dialog-capital-wrap (10000) quedan también bajo #dialog-confirm (10050)',
    zOpModalOpen === 9999 && zCapital === 10000 &&
    zOpModalOpen > 9998 && zCapital > 9998 &&
    zOpModalOpen < zConfirm && zCapital < zConfirm,
    JSON.stringify({ zConfirm, zOpModalOpen, zCapital }));

  /* ============ [2] Abrir desde la lista de personas ============ */
  console.log('\n[2] Abrir «Pagar a Chiqui»: estado inicial');
  abrirDesdeLista('Chiqui');
  check('el modal se abre', el('dialog-pago-persona').hidden === false);
  check('el título lleva el nombre', el('pago-persona-nombre').textContent === 'Chiqui', el('pago-persona-nombre').textContent);
  check('«Deuda pendiente» muestra fmtUsd de la deuda (' + fmtUsd(5.02) + ')',
    el('pago-deuda').textContent === fmtUsd(5.02), JSON.stringify(el('pago-deuda').textContent));
  check('«Monto a pagar» (congelado) muestra fmtUsd de la deuda completa (5,02)',
    el('pago-objetivo-valor').textContent === fmtUsd(5.02), JSON.stringify(el('pago-objetivo-valor').textContent));
  check('«Pagar en cuotas» arranca desmarcado', el('pago-cuotas-toggle').checked === false);
  check('«Monto a pagar» visible en modo simple (#pago-objetivo-wrap sin hidden)',
    el('pago-objetivo-wrap').hidden === false);
  check('la sección de cuotas arranca oculta', el('pago-cuotas-seccion').hidden === true);
  check('el resumen de deuda arranca oculto y vacío en modo simple',
    el('pago-resumen-deuda').hidden === true && el('pago-resumen-deuda').textContent === '',
    JSON.stringify([el('pago-resumen-deuda').hidden, el('pago-resumen-deuda').textContent]));
  check('sin cuotas, la línea de deuda restante queda vacía y oculta con la sección',
    el('pago-restante').textContent === '', JSON.stringify(el('pago-restante').textContent));
  check('la cuenta por defecto es la primera no archivada (zelle)',
    /^<option value="zelle">/.test(el('pago-cuenta').innerHTML), el('pago-cuenta').innerHTML.slice(0, 80));
  check('con deuda y «Monto a pagar» congelado, «Confirmar pago» queda habilitado', el('pago-ok').disabled === false);
  check('aviso de modo simple: «Deuda completa: pulse Confirmar pago.»',
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.', JSON.stringify(el('pago-msg').textContent));

  /* El stub no emula la selección de un <select> (innerHTML no cambia .value): se fija a
   * mano la cuenta que el navegador tendría seleccionada por defecto. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Zelle (con saldo) NO abre el aviso de saldo',
    el('dialog-confirm').hidden === true, detalleAviso());

  /* ============ [3] «Monto a pagar» congelado y sin campo Fecha ============ */
  console.log('\n[3] «Monto a pagar» congelado: no editable y sin campo Fecha');
  check('app.js no engancha ningún handler al input de «Monto a pagar»',
    ((el('pago-objetivo').__listeners || {}).input || []).length === 0 &&
    ((el('pago-objetivo').__listeners || {}).change || []).length === 0);
  check('app.js no engancha ningún handler a #pago-fecha',
    ((el('pago-fecha').__listeners || {}).change || []).length === 0);
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('cambiar la cuenta no altera el importe congelado (sigue siendo la deuda 5,02)',
    el('pago-objetivo-valor').textContent === fmtUsd(5.02) && el('pago-ok').disabled === false,
    JSON.stringify([el('pago-objetivo-valor').textContent, el('pago-ok').disabled]));

  /* ============ [4] Modo simple: un solo withdrawal por la deuda completa ============ */
  console.log('\n[4] Modo simple: UN withdrawal por la deuda completa con nota «Pago a Chiqui» y fecha de hoy');
  clearToast();
  const antesSimple = st.movements.length;
  click('pago-ok');
  const mvSimple = st.movements[st.movements.length - 1];
  check('registra UN solo movimiento', st.movements.length === antesSimple + 1, antesSimple + ' → ' + st.movements.length);
  check('tipo withdrawal desde la cuenta elegida (zelle)',
    mvSimple && mvSimple.type === 'withdrawal' && mvSimple.out.account === 'zelle',
    JSON.stringify(mvSimple && mvSimple.out));
  check('importe nativo = deuda completa en USD (5.02)',
    mvSimple && Math.round(mvSimple.out.amount * 100) / 100 === 5.02 && mvSimple.out.currency === 'USD',
    JSON.stringify(mvSimple && mvSimple.out));
  check('nota «Pago a Chiqui» (sin «cuota 1/1»)', mvSimple && mvSimple.note === 'Pago a Chiqui', mvSimple && mvSimple.note);
  check('meta.person = Chiqui y sin meta.concepto',
    mvSimple && mvSimple.meta && mvSimple.meta.person === 'Chiqui' && mvSimple.meta.concepto === undefined,
    JSON.stringify(mvSimple && mvSimple.meta));
  check('el movimiento lleva la fecha de HOY (todayISO), no la de un campo',
    mvSimple && mvSimple.date === CT.todayISO(),
    JSON.stringify([mvSimple && mvSimple.date, CT.todayISO()]));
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
  check('Ana: deuda 5,02 y «Monto a pagar» congelado con la deuda',
    el('pago-deuda').textContent === fmtUsd(5.02) && el('pago-objetivo-valor').textContent === fmtUsd(5.02),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo-valor').textContent);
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
  check('resumen de deuda visible en cuotas con Σ = 0: «Deuda 5,0200 · Pagas ahora 0,0000 · Queda 5,0200»',
    el('pago-resumen-deuda').hidden === false &&
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(0) + ' · Queda: ' + fmtUsd(5.02),
    JSON.stringify([el('pago-resumen-deuda').hidden, el('pago-resumen-deuda').textContent]));
  check('sin cuotas: «Confirmar pago» deshabilitado y sin mensaje',
    el('pago-ok').disabled === true && el('pago-msg').textContent === '',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));

  /* Validaciones al añadir cuota (sin objetivo: el tope es la deuda pendiente). Cada
   * rechazo abre el AVISO de la app (#dialog-confirm) con el motivo exacto y deja el
   * mismo texto en #pago-msg; al cerrarlo, el pago sigue abierto con overlay y
   * body.modal-open y la lista no cambia. */
  el('pago-cuenta').value = '';
  el('pago-monto').value = '10';
  click('pago-anadir');
  check('añadir sin cuenta: «Elegí la cuenta de la que sale el pago.»',
    el('pago-msg').textContent === 'Elegí la cuenta de la que sale el pago.', JSON.stringify(el('pago-msg').textContent));
  check('añadir sin cuenta: aviso de la app «Cuota inválida» con el motivo',
    esAviso('Cuota inválida', 'Elegí la cuenta de la que sale el pago.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrar el aviso deja el modal de pago abierto con overlay activo y body.modal-open',
    el('dialog-confirm').hidden === true && pagoConOverlay(), detalleAvisoYCierre());
  check('el rechazo no toca la lista: sigue «Sin cuotas todavía.»',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 120));
  el('pago-cuenta').value = 'zelle';
  el('pago-monto').value = '0';
  click('pago-anadir');
  check('añadir con monto 0: «El monto de la cuota debe ser mayor que 0.»',
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.', JSON.stringify(el('pago-msg').textContent));
  check('añadir con monto 0: aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.'), detalleAviso());
  click('dialog-confirm-ok');
  check('monto 0: tras cerrar el aviso, el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());
  el('pago-monto').value = 'x';
  click('pago-anadir');
  check('añadir con monto no numérico: «El monto de la cuota debe ser mayor que 0.»',
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.', JSON.stringify(el('pago-msg').textContent));
  check('añadir con monto no numérico: aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.'), detalleAviso());
  click('dialog-confirm-ok');
  el('pago-monto').value = '6';
  click('pago-anadir');
  check('añadir con monto > deuda: mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(6) + ') supera la deuda pendiente (' + fmtUsd(5.02) + ').',
    JSON.stringify(el('pago-msg').textContent));
  check('añadir con monto > deuda: aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'La cuota (' + fmtUsd(6) + ') supera la deuda pendiente (' + fmtUsd(5.02) + ').'),
    detalleAviso());
  click('dialog-confirm-ok');
  const fxConTasas = CT.S.fx;
  const ratesSinMxn = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxn.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxn);
  el('pago-cuenta').value = 'mexico';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir México (saldo 0) avisa «Cuenta sin saldo» con el mensaje exacto',
    esAviso('Cuenta sin saldo', 'México (MXN) no tiene saldo (' + fmtMoney(0, 'MXN') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrado el aviso de saldo, el modal de pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());
  check('cuenta sin tasa publicada: «Monto de la cuota» no se prellena con USD crudo',
    el('pago-monto').value === '', JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '100';
  click('pago-anadir');
  check('añadir en moneda sin tasa: mensaje exacto',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: la cuota no se puede sumar al pago.',
    JSON.stringify(el('pago-msg').textContent));
  check('añadir en moneda sin tasa: aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'Sin tasa publicada para MXN: la cuota no se puede sumar al pago.'),
    detalleAviso());
  click('dialog-confirm-ok');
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
  check('resumen en vivo tras 0,50: «Deuda 5,0200 · Pagas ahora 0,5000 · Queda 4,5200»',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(0.5) + ' · Queda: ' + fmtUsd(4.52),
    el('pago-resumen-deuda').textContent);
  check('con 1 cuota y deuda pendiente: mensaje orientativo exacto',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(0.5) + '; quedarán ' + fmtUsd(4.52) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('con 1 cuota (aunque no cubra la deuda): «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  check('tras añadir: «Monto de la cuota» se reprellena con el resto (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));

  /* Cuota 2: cambiar a Panamá (USD) y añadir 1,50. */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Panamá (saldo 0) avisa «Cuenta sin saldo» con el mensaje exacto',
    esAviso('Cuenta sin saldo', 'Panamá (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cambiar a Panamá reprellena «Monto de la cuota» con el resto en la moneda nueva (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '1.5';
  click('pago-anadir');
  check('cuota de 1,50 en Panamá (saldo 0) avisa «Saldo insuficiente» con el mensaje exacto',
    esAviso('Saldo insuficiente', 'Panamá (USD) tiene ' + fmtMoney(0, 'USD') +
      ' y esta cuota es ' + fmtMoney(1.5, 'USD') +
      ': tras el pago la cuenta quedará en negativo.'), detalleAviso());
  check('la cuota de Panamá SÍ queda añadida pese al aviso',
    /2\. Panamá/.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 300));
  click('dialog-confirm-ok');
  check('la lista tiene las dos cuotas: «1. Zelle» y «2. Panamá»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /2\. Panamá/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('cada fila lleva su botón «Quitar»',
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 2,
    el('pago-cuotas').innerHTML.slice(0, 300));
  check('tras 2,00 USD en cuotas: «Deuda restante después del pago: US$ 3,02»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(3.02),
    el('pago-restante').textContent);
  check('resumen en vivo tras 0,50 + 1,50: «Deuda 5,0200 · Pagas ahora 2,0000 · Queda 3,0200»',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(2) + ' · Queda: ' + fmtUsd(3.02),
    el('pago-resumen-deuda').textContent);
  check('con 2 cuotas y deuda pendiente: «Se pagará US$ 2,00; quedarán US$ 3,02 pendientes.»',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(2) + '; quedarán ' + fmtUsd(3.02) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('con 2 cuotas parciales: «Confirmar pago» habilitado', el('pago-ok').disabled === false);
  check('tras añadir: «Monto de la cuota» se reprellena con el resto (3,02)',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));

  /* No hay campo Fecha en el modal: nada fuera de la cuenta o las cuotas reprellena
   * «Monto de la cuota»; cambiar la cuenta sí lo hace. */
  el('pago-monto').value = '0.75';
  check('el modal no tiene listener de fecha que pueda pisar «Monto de la cuota»',
    ((el('pago-fecha').__listeners || {}).change || []).length === 0);
  fire('pago-fecha', 'change', { target: el('pago-fecha') });
  check('«Monto de la cuota» conserva lo tecleado (0,75)', el('pago-monto').value === '0.75', el('pago-monto').value);
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('re-elegir Panamá (saldo 0) vuelve a avisar «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'Panamá (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cambiar la cuenta sí reprellena «Monto de la cuota» (3,02)',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));

  /* Cuota que supera la deuda pendiente (3,02): se rechaza con el mensaje exacto. */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Panamá (saldo 0) avisa «Cuenta sin saldo» (y se cierra con Entendido)',
    esAviso('Cuenta sin saldo', 'Panamá (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  el('pago-monto').value = '4';
  click('pago-anadir');
  check('cuota que supera la deuda pendiente: mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(4) + ') supera la deuda pendiente (' + fmtUsd(3.02) + ').',
    JSON.stringify(el('pago-msg').textContent));
  check('cuota que supera la deuda pendiente: aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'La cuota (' + fmtUsd(4) + ') supera la deuda pendiente (' + fmtUsd(3.02) + ').'),
    detalleAviso());
  click('dialog-confirm-ok');
  check('cuota rechazada: tras cerrar el aviso el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());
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
  check('tras quitar: el resumen recalcula (Pagas 0,5000 · Queda 4,5200)',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(0.5) + ' · Queda: ' + fmtUsd(4.52),
    el('pago-resumen-deuda').textContent);
  check('tras quitar: mensaje «Se pagará US$ 0,50; quedarán US$ 4,52 pendientes.»',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(0.5) + '; quedarán ' + fmtUsd(4.52) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  check('tras quitar: «Monto de la cuota» se reprellena con el resto (4,52)',
    el('pago-monto').value === numInput(4.52, 2), JSON.stringify(el('pago-monto').value));

  /* Reponer la cuota de Panamá (1,50 USD). */
  el('pago-cuenta').value = 'panama';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Panamá (saldo 0) avisa «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'Panamá (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  el('pago-monto').value = '1.5';
  click('pago-anadir');
  check('reponer la cuota de Panamá (saldo 0) avisa «Saldo insuficiente» y la añade igual',
    esAviso('Saldo insuficiente', 'Panamá (USD) tiene ' + fmtMoney(0, 'USD') +
      ' y esta cuota es ' + fmtMoney(1.5, 'USD') +
      ': tras el pago la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('vuelven a estar las dos cuotas: «1. Zelle» y «2. Panamá»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /2\. Panamá/.test(el('pago-cuotas').innerHTML),
    el('pago-cuotas').innerHTML.slice(0, 300));

  /* Cubrir la deuda completa (3,02 restantes con una cuota de Zelle): restante 0. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Zelle (con saldo) NO abre aviso de saldo',
    el('dialog-confirm').hidden === true, detalleAviso());
  check('al cambiar a Zelle el monto se reprellena con los 3,02 pendientes',
    el('pago-monto').value === numInput(3.02, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '3.02';
  click('pago-anadir');
  check('deuda completa: «Deuda restante después del pago: US$ 0,00»',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(0),
    el('pago-restante').textContent);
  check('deuda completa: el resumen muestra Pagas 5,0200 · Queda 0,0000',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(5.02) + ' · Queda: ' + fmtUsd(0),
    el('pago-resumen-deuda').textContent);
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
  check('con 2 cuotas parciales: resumen (Pagas 2,0000 · Queda 3,0200) y confirmar habilitado',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(5.02) + ' · Pagas ahora: ' + fmtUsd(2) + ' · Queda: ' + fmtUsd(3.02) &&
    el('pago-ok').disabled === false, el('pago-resumen-deuda').textContent);
  check('con 2 cuotas parciales: mensaje exacto',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(2) + '; quedarán ' + fmtUsd(3.02) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));

  /* Confirmar: un withdrawal por cuota, en orden, con notas cuota i/N y fecha de hoy;
   * queda deuda 3,02. */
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
  check('las dos cuotas llevan la fecha de HOY (todayISO)',
    mv1 && mv2 && mv1.date === CT.todayISO() && mv2.date === CT.todayISO(),
    JSON.stringify([mv1 && mv1.date, mv2 && mv2.date, CT.todayISO()]));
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
  check('elegir Provincial (saldo 0) avisa «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'Provincial (VES) no tiene saldo (' + fmtMoney(0, 'VES') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  setChecked('pago-cuotas-toggle', true);
  check('cuenta VES en cuotas: «Monto de la cuota» se prellena en bolívares (5.522,00)',
    el('pago-monto').value === numInput(5.02 * tasaVes, 2), JSON.stringify(el('pago-monto').value));
  el('pago-monto').value = '5522';
  click('pago-anadir');
  check('cuota VES de 5.522 Bs sobre Provincial (saldo 0) avisa «Saldo insuficiente» y la añade igual',
    esAviso('Saldo insuficiente', 'Provincial (VES) tiene ' + fmtMoney(0, 'VES') +
      ' y esta cuota es ' + fmtMoney(5522, 'VES') +
      ': tras el pago la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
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
  check('cuota VES única: nota «Pago a CuotasVes (cuota 1/1)» y fecha de hoy',
    mvVes && mvVes.note === 'Pago a CuotasVes (cuota 1/1)' && mvVes.date === CT.todayISO(),
    JSON.stringify([mvVes && mvVes.note, mvVes && mvVes.date]));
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
  check('Luis: deuda 30 en «Deuda pendiente» y «Monto a pagar» congelado en 30,00',
    el('pago-deuda').textContent === fmtUsd(30) && el('pago-objetivo-valor').textContent === fmtUsd(30),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo-valor').textContent);
  check('Luis: en modo simple el resumen de deuda sigue oculto y vacío',
    el('pago-resumen-deuda').hidden === true && el('pago-resumen-deuda').textContent === '',
    JSON.stringify([el('pago-resumen-deuda').hidden, el('pago-resumen-deuda').textContent]));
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
  check('reabrir reprellena «Monto a pagar» congelado con la deuda intacta (US$ 30,0000)',
    el('pago-objetivo-valor').textContent === fmtUsd(30), JSON.stringify(el('pago-objetivo-valor').textContent));
  click('pago-cancel');

  /* ============ [8] Pago parcial con 1 cuota ============ */
  console.log('\n[8] Pago parcial: 1 cuota de 2,00 sobre deuda 5,02 deja Pendiente 3,02');
  abrirDesdeLista('Marta');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('Marta: «Monto a pagar» congelado en la deuda (5,02)',
    el('pago-objetivo-valor').textContent === fmtUsd(5.02), el('pago-objetivo-valor').textContent);
  setChecked('pago-cuotas-toggle', true);
  el('pago-monto').value = '2';
  click('pago-anadir');
  check('1 cuota parcial de 2: aviso exacto «Se pagará US$ 2,00; quedarán US$ 3,02 pendientes.»',
    el('pago-msg').textContent === 'Se pagará US$ 2,00; quedarán US$ 3,02 pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  const antesParcial = st.movements.length;
  click('pago-ok');
  const mvParcial = st.movements[st.movements.length - 1];
  check('el pago parcial registra UN movimiento', st.movements.length === antesParcial + 1,
    antesParcial + ' → ' + st.movements.length);
  check('con nota «Pago a Marta (cuota 1/1)» y fecha de hoy',
    mvParcial && mvParcial.note === 'Pago a Marta (cuota 1/1)' && mvParcial.date === CT.todayISO(),
    JSON.stringify([mvParcial && mvParcial.note, mvParcial && mvParcial.date]));
  const libroMarta = engine.personLedger(st, CT.S.fx)['Marta'];
  check('personLedger: paid 2, balance (Pendiente) 3,02',
    libroMarta && libroMarta.paid === 2 && libroMarta.balance === 3.02,
    JSON.stringify(libroMarta && { paid: libroMarta.paid, balance: libroMarta.balance }));
  check('la deuda restante se vuelve a ofrecer al reabrir el modal (3,02)',
    (function () {
      abrirDesdeLista('Marta');
      const ok = el('pago-deuda').textContent === fmtUsd(3.02) &&
        el('pago-objetivo-valor').textContent === fmtUsd(3.02);
      click('pago-cancel');
      return ok;
    })(),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo-valor').textContent);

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
  check('elegir México (saldo 0) avisa «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'México (MXN) no tiene saldo (' + fmtMoney(0, 'MXN') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cuenta MXN sin tasa en modo simple: mensaje exacto',
    el('pago-msg').textContent === 'Sin tasa publicada para MXN: el pago no se puede registrar desde esa cuenta.',
    JSON.stringify(el('pago-msg').textContent));
  check('cuenta MXN sin tasa en modo simple: «Confirmar pago» deshabilitado', el('pago-ok').disabled === true);
  check('el «Monto a pagar» congelado sigue mostrando la deuda (20,00)',
    el('pago-objetivo-valor').textContent === fmtUsd(20), el('pago-objetivo-valor').textContent);
  const antesSinTasa = st.movements.length;
  click('pago-ok');
  check('ni invocando el handler se graba el pago ni se cierra el modal',
    st.movements.length === antesSinTasa && el('dialog-pago-persona').hidden === false,
    antesSinTasa + ' → ' + st.movements.length);
  check('confirmar con cuenta sin tasa: aviso de la app con el motivo exacto',
    esAviso('No se pudo confirmar el pago',
      'Sin tasa publicada para MXN: el pago no se puede registrar desde esa cuenta.'),
    detalleAviso());
  click('dialog-confirm-ok');
  check('confirmar con cuenta sin tasa: tras cerrar el aviso, el pago sigue abierto con overlay',
    st.movements.length === antesSinTasa && pagoConOverlay(), detalleAvisoYCierre());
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
  const saldoProvincial = engine.accountBalance(st, 'provincial').native;
  check('Provincial ya está en negativo (' + saldoProvincial + ' VES): elegirla avisa «Cuenta sin saldo»',
    saldoProvincial < 0 && esAviso('Cuenta sin saldo', 'Provincial (VES) no tiene saldo (' +
      fmtMoney(saldoProvincial, 'VES') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cuenta VES con tasa: «Monto a pagar» congelado en la deuda (5,02) y confirmar habilitado',
    el('pago-objetivo-valor').textContent === fmtUsd(5.02) && el('pago-ok').disabled === false,
    JSON.stringify([el('pago-objetivo-valor').textContent, el('pago-ok').disabled]));
  const antesRedondeo = st.movements.length;
  click('pago-ok');
  const msgSimpleProvincial = 'Provincial (VES) tiene ' + fmtMoney(saldoProvincial, 'VES') +
    ' y el pago es ' + fmtMoney(5522, 'VES') +
    ': la cuenta quedará en negativo. ¿Registrar el pago igualmente?';
  check('modo simple con Provincial sin saldo: confirmación «Saldo insuficiente» con «Sí, pagar» en danger y «Cancelar» visible',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'Saldo insuficiente' &&
    el('dialog-confirm-message').textContent === msgSimpleProvincial &&
    el('dialog-confirm-ok').textContent === 'Sí, pagar' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === false, detalleAviso());
  check('con la confirmación abierta aún no se registró nada',
    st.movements.length === antesRedondeo, antesRedondeo + ' → ' + st.movements.length);
  click('dialog-confirm-ok');
  const mvRedondeo = st.movements[st.movements.length - 1];
  check('registra UN withdrawal desde Provincial en VES con rateAt',
    st.movements.length === antesRedondeo + 1 && mvRedondeo &&
    mvRedondeo.type === 'withdrawal' && mvRedondeo.out.account === 'provincial' &&
    mvRedondeo.out.currency === 'VES' && mvRedondeo.out.rateAt === tasaVes,
    JSON.stringify(mvRedondeo && mvRedondeo.out));
  check('amount nativo = 5,02 × 1.100 = 5522 exacto (sin 5521.999… ni 5522.000…1)',
    mvRedondeo && mvRedondeo.out.amount === 5522, mvRedondeo && String(mvRedondeo.out.amount));
  check('el movimiento simple lleva la fecha de hoy (todayISO)',
    mvRedondeo && mvRedondeo.date === CT.todayISO(), mvRedondeo && mvRedondeo.date);
  check('la deuda de Redondeo queda en 0', balanceDe('Redondeo') === 0, String(balanceDe('Redondeo')));

  /* ============ [12] Desmarcar «Pagar en cuotas» limpia las cuotas ============ */
  console.log('\n[12] Desmarcar «Pagar en cuotas» limpia la lista, oculta el resumen y deja «Monto a pagar» congelado');
  deuda('Toggle', 50);
  abrirDesdeLista('Toggle');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('en cuotas: «Monto a pagar» oculto', el('pago-objetivo-wrap').hidden === true);
  check('en cuotas: el resumen de deuda visible arranca con Σ = 0 (Deuda 50 · Pagas 0 · Queda 50)',
    el('pago-resumen-deuda').hidden === false &&
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(50) + ' · Pagas ahora: ' + fmtUsd(0) + ' · Queda: ' + fmtUsd(50),
    el('pago-resumen-deuda').textContent);
  el('pago-monto').value = '20';
  click('pago-anadir');
  check('con una cuota cargada, la lista la muestra',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML), el('pago-cuotas').innerHTML.slice(0, 120));
  check('con una cuota de 20 el resumen muestra Pagas 20,0000 · Queda 30,0000',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(50) + ' · Pagas ahora: ' + fmtUsd(20) + ' · Queda: ' + fmtUsd(30),
    el('pago-resumen-deuda').textContent);
  setChecked('pago-cuotas-toggle', false);
  check('al desmarcar: «Monto a pagar» vuelve a ser visible', el('pago-objetivo-wrap').hidden === false);
  check('al desmarcar: sección oculta y lista limpia (sin estado oculto)',
    el('pago-cuotas-seccion').hidden === true &&
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    !/data-quitar-cuota/.test(el('pago-cuotas').innerHTML),
    JSON.stringify([el('pago-cuotas-seccion').hidden, el('pago-cuotas').innerHTML]));
  check('al desmarcar: el resumen de deuda se oculta y se vacía',
    el('pago-resumen-deuda').hidden === true && el('pago-resumen-deuda').textContent === '',
    JSON.stringify([el('pago-resumen-deuda').hidden, el('pago-resumen-deuda').textContent]));
  check('al desmarcar: «Monto a pagar» congelado muestra la deuda (US$ 50,0000)',
    el('pago-objetivo-valor').textContent === fmtUsd(50), JSON.stringify(el('pago-objetivo-valor').textContent));
  check('al desmarcar: línea de deuda restante vacía', el('pago-restante').textContent === '',
    JSON.stringify(el('pago-restante').textContent));
  check('al desmarcar: modo simple deja confirmar habilitado y avisa deuda completa',
    el('pago-ok').disabled === false &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  setChecked('pago-cuotas-toggle', true);
  check('al volver a marcar: lista vacía y restante vuelve a la deuda completa (50,00)',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(50),
    el('pago-restante').textContent);
  check('al volver a marcar: el resumen vuelve con Σ = 0 (Pagas 0 · Queda 50)',
    el('pago-resumen-deuda').hidden === false &&
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(50) + ' · Pagas ahora: ' + fmtUsd(0) + ' · Queda: ' + fmtUsd(50),
    el('pago-resumen-deuda').textContent);
  click('pago-cancel');

  /* ============ [13] Huecos: deuda 0 (simple y cuotas) y nombre con HTML ============ */
  console.log('\n[13] Huecos: deuda 0 bloquea confirmar (simple y cuotas) y nombre con HTML');
  check('Chiqui quedó con deuda 0 tras su pago', balanceDe('Chiqui') === 0, String(balanceDe('Chiqui')));
  abrirDesdeLista('Chiqui');
  check('abrir con deuda 0: «Deuda pendiente» y «Monto a pagar» congelado en US$ 0',
    el('pago-deuda').textContent === fmtUsd(0) && el('pago-objetivo-valor').textContent === fmtUsd(0),
    el('pago-deuda').textContent + ' / ' + el('pago-objetivo-valor').textContent);
  check('abrir con deuda 0: «Confirmar pago» deshabilitado con «No hay deuda pendiente para esta persona.»',
    el('pago-ok').disabled === true &&
    el('pago-msg').textContent === 'No hay deuda pendiente para esta persona.',
    JSON.stringify([el('pago-ok').disabled, el('pago-msg').textContent]));
  const antesDeudaCeroSimple = st.movements.length;
  click('pago-ok');
  check('deuda 0 en modo simple: el handler no registra nada ni cierra el modal',
    st.movements.length === antesDeudaCeroSimple && el('dialog-pago-persona').hidden === false &&
    el('pago-msg').textContent === 'No hay deuda pendiente para esta persona.',
    JSON.stringify([antesDeudaCeroSimple, st.movements.length, el('dialog-pago-persona').hidden]));
  check('deuda 0 en modo simple: el mensaje es informativo y NO abre el aviso de la app',
    el('dialog-confirm').hidden === true, detalleAviso());
  /* Deuda 0 en cuotas: no hay deuda que descontar, ninguna cuota entra y no se confirma. */
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('deuda 0 en cuotas: «Deuda restante después del pago: US$ 0,00» y confirmar deshabilitado',
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(0) &&
    el('pago-ok').disabled === true,
    JSON.stringify([el('pago-restante').textContent, el('pago-ok').disabled]));
  check('deuda 0 en cuotas: resumen en cero (Deuda 0 · Pagas ahora 0 · Queda 0)',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(0) + ' · Pagas ahora: ' + fmtUsd(0) + ' · Queda: ' + fmtUsd(0),
    el('pago-resumen-deuda').textContent);
  el('pago-monto').value = '1';
  click('pago-anadir');
  check('deuda 0 en cuotas: añadir 1 USD se rechaza con el mensaje exacto',
    el('pago-msg').textContent === 'La cuota (' + fmtUsd(1) + ') supera la deuda pendiente (' + fmtUsd(0) + ').',
    JSON.stringify(el('pago-msg').textContent));
  check('deuda 0 en cuotas: añadir 1 USD abre el aviso de la app con el motivo exacto',
    esAviso('Cuota inválida', 'La cuota (' + fmtUsd(1) + ') supera la deuda pendiente (' + fmtUsd(0) + ').'),
    detalleAviso());
  click('dialog-confirm-ok');
  const antesDeudaCero = st.movements.length;
  click('pago-ok');
  check('deuda 0 en cuotas: ni confirmando se registra nada',
    st.movements.length === antesDeudaCero && el('dialog-pago-persona').hidden === false,
    antesDeudaCero + ' → ' + st.movements.length);
  check('deuda 0 en cuotas: confirmar sin cuotas abre el aviso con el motivo',
    esAviso('No se pudo confirmar el pago', 'Añadí al menos una cuota antes de confirmar.'), detalleAviso());
  click('dialog-confirm-ok');
  check('deuda 0 en cuotas: tras cerrar el aviso, el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());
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
  check('el modal muestra el nombre tal cual (textContent) y su deuda congelada',
    el('pago-persona-nombre').textContent === NOMBRE_HTML &&
    el('pago-deuda').textContent === fmtUsd(15) &&
    el('pago-objetivo-valor').textContent === fmtUsd(15) && el('pago-ok').disabled === false,
    JSON.stringify([el('pago-persona-nombre').textContent, el('pago-deuda').textContent]));
  click('pago-cancel');

  /* ============ [14] Errores de validación en el aviso de la app ============ */
  console.log('\n[14] Errores de validación en el aviso de la app (#dialog-confirm) y reintento válido');
  deuda('Avisos', 8);
  abrirDesdeLista('Avisos');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);
  check('Avisos: sin cuotas la lista arranca en «Sin cuotas todavía.» y sin aviso abierto',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) && el('dialog-confirm').hidden === true,
    detalleAviso());

  /* Monto vacío: aviso con el motivo exacto y «Entendido» en danger. */
  el('pago-monto').value = '';
  click('pago-anadir');
  check('monto vacío: #dialog-confirm visible con título «Cuota inválida» y el motivo exacto',
    esAviso('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.'), detalleAviso());
  check('monto vacío: botón único «Entendido» en danger y «Cancelar» oculto',
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    el('dialog-confirm-cancel').hidden === true, detalleAviso());
  click('dialog-confirm-ok');
  check('al pulsar «Entendido» se cierra el aviso y el pago sigue visible con overlay activo y body.modal-open',
    el('dialog-confirm').hidden === true && pagoConOverlay(), detalleAvisoYCierre());
  check('monto vacío: la lista sigue «Sin cuotas todavía.» y el resumen no cambió',
    /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML) &&
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(8) + ' · Pagas ahora: ' + fmtUsd(0) + ' · Queda: ' + fmtUsd(8),
    el('pago-resumen-deuda').textContent);
  check('monto vacío: «Confirmar pago» sigue deshabilitado (sin cuotas cargadas)',
    el('pago-ok').disabled === true, String(el('pago-ok').disabled));

  /* Monto no numérico («abc»). */
  el('pago-monto').value = 'abc';
  click('pago-anadir');
  check('monto «abc»: aviso con «El monto de la cuota debe ser mayor que 0.»',
    esAviso('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.'), detalleAviso());
  click('dialog-confirm-ok');
  check('monto «abc»: al cerrar el aviso la lista sigue «Sin cuotas todavía.»',
    pagoConOverlay() && /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML), detalleAvisoYCierre());

  /* Cuota que supera la deuda pendiente (8). */
  el('pago-monto').value = '9';
  click('pago-anadir');
  check('cuota 9 > deuda 8: aviso con «La cuota (US$ 9,0000) supera la deuda pendiente (US$ 8,0000).»',
    esAviso('Cuota inválida',
      'La cuota (' + fmtUsd(9) + ') supera la deuda pendiente (' + fmtUsd(8) + ').'), detalleAviso());
  click('dialog-confirm-ok');
  check('cuota rechazada: tras cerrar el aviso el pago sigue abierto con overlay y lista vacía',
    pagoConOverlay() && /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML), detalleAvisoYCierre());

  /* Sin cuenta elegida. */
  el('pago-cuenta').value = '';
  el('pago-monto').value = '1';
  click('pago-anadir');
  check('sin cuenta: aviso con «Elegí la cuenta de la que sale el pago.»',
    esAviso('Cuota inválida', 'Elegí la cuenta de la que sale el pago.'), detalleAviso());
  click('dialog-confirm-ok');

  /* Cuenta cuya moneda no tiene tasa publicada. */
  const fxAvisos = CT.S.fx;
  const ratesSinMxnAvisos = JSON.parse(JSON.stringify(CT.S.rates));
  delete ratesSinMxnAvisos.pairs.MXN;
  CT.S.fx = engine.buildFx(ratesSinMxnAvisos);
  el('pago-cuenta').value = 'mexico';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir México (saldo 0) avisa «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'México (MXN) no tiene saldo (' + fmtMoney(0, 'MXN') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  el('pago-monto').value = '100';
  click('pago-anadir');
  check('moneda sin tasa: aviso con «Sin tasa publicada para MXN: la cuota no se puede sumar al pago.»',
    esAviso('Cuota inválida', 'Sin tasa publicada para MXN: la cuota no se puede sumar al pago.'),
    detalleAviso());
  click('dialog-confirm-ok');
  CT.S.fx = fxAvisos;
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });

  /* Tras cerrar los avisos, una cuota válida funciona igual: fila, resumen y confirmar. */
  el('pago-monto').value = '3';
  click('pago-anadir');
  check('tras los avisos: la cuota válida de 3 USD entra en la lista como «1. Zelle»',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /3,00/.test(el('pago-cuotas').innerHTML) &&
    el('dialog-confirm').hidden === true,
    el('pago-cuotas').innerHTML.slice(0, 160));
  check('tras los avisos: el resumen queda «Deuda 8 · Pagas 3 · Queda 5»',
    el('pago-resumen-deuda').textContent === 'Deuda: ' + fmtUsd(8) + ' · Pagas ahora: ' + fmtUsd(3) + ' · Queda: ' + fmtUsd(5),
    el('pago-resumen-deuda').textContent);
  check('tras los avisos: aviso informativo «Se pagará US$ 3,00; quedarán US$ 5,00 pendientes.»',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(3) + '; quedarán ' + fmtUsd(5) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  clearToast();
  const antesAvisos = st.movements.length;
  click('pago-ok');
  const mvAvisos = st.movements[st.movements.length - 1];
  check('tras los avisos: confirmar registra la cuota de 3 USD y cierra el modal',
    st.movements.length === antesAvisos + 1 && mvAvisos &&
    mvAvisos.out.account === 'zelle' && mvAvisos.out.amount === 3 &&
    mvAvisos.note === 'Pago a Avisos (cuota 1/1)' &&
    el('dialog-pago-persona').hidden === true && el('dialog-confirm').hidden === true,
    JSON.stringify(mvAvisos && mvAvisos.out));
  check('tras los avisos: la deuda de Avisos queda en 5', balanceDe('Avisos') === 5, String(balanceDe('Avisos')));

  /* Fallo del motor al registrar: el motivo también va al aviso y el modal no se cierra. */
  deuda('FalloMotor', 4);
  abrirDesdeLista('FalloMotor');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  const movsFallo = st.movements.length;
  const saveOriginal = engine.save;
  engine.save = function () { throw new Error('disco lleno'); };
  try {
    click('pago-ok');
  } finally {
    engine.save = saveOriginal;
  }
  check('fallo al registrar: aviso «No se pudo registrar» con «No se pudo registrar el pago: disco lleno»',
    esAviso('No se pudo registrar', 'No se pudo registrar el pago: disco lleno'), detalleAviso());
  check('fallo al registrar: #pago-msg conserva el motivo',
    el('pago-msg').textContent === 'No se pudo registrar el pago: disco lleno',
    JSON.stringify(el('pago-msg').textContent));
  click('dialog-confirm-ok');
  check('fallo al registrar: tras cerrar el aviso, el pago sigue abierto con overlay y body.modal-open',
    pagoConOverlay(), detalleAvisoYCierre());
  /* El asiento quedó anexado en memoria antes de fallar el guardado: se descarta para
   * devolver el libro al estado previo (la persona vuelve a deber 4). */
  st.movements.length = movsFallo;
  check('fallo al registrar: descartado el asiento no persistido, la deuda sigue en 4',
    balanceDe('FalloMotor') === 4, String(balanceDe('FalloMotor')));
  click('pago-cancel');
  check('cancelar tras el aviso cierra el modal y limpia overlay y body.modal-open',
    el('dialog-pago-persona').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'), detalleAvisoYCierre());

  /* ============ [15] Editar «Monto de la cuota» limpia el error de validación ============ */
  console.log('\n[15] Editar «Monto de la cuota» tras un rechazo limpia el error de #pago-msg sin tocar lo tecleado');
  deuda('Corrige', 8);
  abrirDesdeLista('Corrige');
  el('pago-cuenta').value = 'zelle';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  setChecked('pago-cuotas-toggle', true);

  /* «abc» → aviso modal + #pago-msg con el motivo; al cerrar el aviso el texto viejo
   * sigue en #pago-msg hasta que el usuario corrige el campo. */
  el('pago-monto').value = 'abc';
  click('pago-anadir');
  check('«abc»: aviso «Cuota inválida» y #pago-msg con el motivo',
    esAviso('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.') &&
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.',
    JSON.stringify(el('pago-msg').textContent));
  click('dialog-confirm-ok');
  check('«abc»: tras cerrar el aviso el error viejo sigue en #pago-msg',
    el('pago-msg').textContent === 'El monto de la cuota debe ser mayor que 0.',
    JSON.stringify(el('pago-msg').textContent));

  /* Escribir 0.20 (evento input) limpia el error, conserva lo tecleado y no abre avisos. */
  el('pago-monto').value = '0.20';
  fire('pago-monto', 'input', { target: el('pago-monto') });
  check('al teclear 0.20: #pago-msg ya no contiene el error viejo',
    !/El monto de la cuota debe ser mayor que 0\./.test(el('pago-msg').textContent),
    JSON.stringify(el('pago-msg').textContent));
  check('al teclear 0.20: se conserva el valor tecleado y no se abre ningún aviso',
    el('pago-monto').value === '0.20' && el('dialog-confirm').hidden === true &&
    el('pago-cuotas-seccion').hidden === false,
    JSON.stringify([el('pago-monto').value, el('dialog-confirm').hidden]));
  check('al teclear 0.20: «Confirmar pago» sigue deshabilitado (sin cuotas) y la lista vacía',
    el('pago-ok').disabled === true && /Sin cuotas todavía\./.test(el('pago-cuotas').innerHTML),
    JSON.stringify([el('pago-ok').disabled, el('pago-cuotas').innerHTML.slice(0, 80)]));

  /* Cuota > deuda: mismo ciclo; tras corregir a 0.20, «+ Añadir cuota» la carga. */
  el('pago-monto').value = '9';
  click('pago-anadir');
  check('cuota 9 > deuda 8: aviso y #pago-msg con «La cuota (US$ 9,0000) supera la deuda pendiente (US$ 8,0000).»',
    esAviso('Cuota inválida',
      'La cuota (' + fmtUsd(9) + ') supera la deuda pendiente (' + fmtUsd(8) + ').') &&
    el('pago-msg').textContent ===
      'La cuota (' + fmtUsd(9) + ') supera la deuda pendiente (' + fmtUsd(8) + ').',
    JSON.stringify(el('pago-msg').textContent));
  click('dialog-confirm-ok');
  el('pago-monto').value = '0.20';
  fire('pago-monto', 'input', { target: el('pago-monto') });
  check('tras corregir a 0.20: #pago-msg ya no contiene el error de tope',
    !/supera la deuda pendiente/.test(el('pago-msg').textContent),
    JSON.stringify(el('pago-msg').textContent));
  click('pago-anadir');
  check('tras corregir a 0.20: «+ Añadir cuota» carga la cuota «1. Zelle» de 0,20',
    /1\. Zelle/.test(el('pago-cuotas').innerHTML) && /0,20/.test(el('pago-cuotas').innerHTML) &&
    el('dialog-confirm').hidden === true,
    el('pago-cuotas').innerHTML.slice(0, 200));
  check('tras corregir a 0.20: resumen «Deuda 8 · Pagas 0,20 · Queda 7,80»',
    el('pago-resumen-deuda').textContent ===
      'Deuda: ' + fmtUsd(8) + ' · Pagas ahora: ' + fmtUsd(0.2) + ' · Queda: ' + fmtUsd(7.8),
    el('pago-resumen-deuda').textContent);
  check('tras añadir 0.20: #pago-msg muestra el estado informativo vigente',
    el('pago-msg').textContent ===
      'Se pagará ' + fmtUsd(0.2) + '; quedarán ' + fmtUsd(7.8) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));

  /* Teclear con un estado informativo vigente no lo borra (se recalcula igual). */
  el('pago-monto').value = '1';
  fire('pago-monto', 'input', { target: el('pago-monto') });
  check('teclear con estado informativo vigente conserva el mensaje y el valor tecleado',
    el('pago-msg').textContent ===
      'Se pagará ' + fmtUsd(0.2) + '; quedarán ' + fmtUsd(7.8) + ' pendientes.' &&
    el('pago-monto').value === '1',
    JSON.stringify([el('pago-monto').value, el('pago-msg').textContent]));
  click('pago-cancel');

  /* ============ [16] Avisos de saldo en cuotas: elegir Zinli (0) y añadir cuota ============ */
  console.log('\n[16] Avisos de saldo en cuotas: «Cuenta sin saldo» al elegir Zinli y «Saldo insuficiente» al añadir cuota');
  deuda('ZinliPago', 3);
  abrirDesdeLista('ZinliPago');
  check('Zinli arranca con saldo nativo 0', engine.accountBalance(st, 'zinli').native === 0,
    String(engine.accountBalance(st, 'zinli').native));
  el('pago-cuenta').value = 'zinli';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  const msgCuentaSinSaldoZinli = 'Zinli (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
    '). Si pagas desde ella, la cuenta quedará en negativo.';
  check('elegir Zinli (saldo 0) abre el modal «Cuenta sin saldo» con el mensaje exacto y Entendido en danger',
    esAviso('Cuenta sin saldo', msgCuentaSinSaldoZinli), detalleAviso());
  check('el aviso de saldo no pisa el estado informativo de #pago-msg',
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify(el('pago-msg').textContent));
  click('dialog-confirm-ok');
  check('«Entendido» cierra el aviso y el modal de pago sigue abierto con overlay y body.modal-open',
    el('dialog-confirm').hidden === true && pagoConOverlay(), detalleAvisoYCierre());
  check('tras el aviso, el modal sigue utilizable (Confirmar pago habilitado)',
    el('pago-ok').disabled === false);

  setChecked('pago-cuotas-toggle', true);
  el('pago-monto').value = '1';
  click('pago-anadir');
  const msgSaldoInsuficienteZinli = 'Zinli (USD) tiene ' + fmtMoney(0, 'USD') +
    ' y esta cuota es ' + fmtMoney(1, 'USD') + ': tras el pago la cuenta quedará en negativo.';
  check('añadir cuota de 1 USD en Zinli (saldo 0) abre «Saldo insuficiente» con el mensaje exacto',
    esAviso('Saldo insuficiente', msgSaldoInsuficienteZinli), detalleAviso());
  check('la cuota de 1 USD SÍ queda añadida pese al aviso (1. Zinli, restante 2,00)',
    /1\. Zinli/.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(2) &&
    el('pago-ok').disabled === false,
    JSON.stringify([el('pago-cuotas').innerHTML.slice(0, 160), el('pago-restante').textContent]));
  click('dialog-confirm-ok');
  check('cerrado el aviso de cuota, el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());

  clearToast();
  const antesZinli = st.movements.length;
  click('pago-ok');
  const mvZinli = st.movements[st.movements.length - 1];
  check('confirmar registra UN solo withdrawal desde Zinli por 1 USD',
    st.movements.length === antesZinli + 1 && mvZinli &&
    mvZinli.type === 'withdrawal' && mvZinli.out.account === 'zinli' &&
    mvZinli.out.amount === 1 && mvZinli.out.currency === 'USD',
    JSON.stringify(mvZinli && mvZinli.out));
  check('con nota «Pago a ZinliPago (cuota 1/1)», meta.person y fecha de hoy',
    mvZinli && mvZinli.note === 'Pago a ZinliPago (cuota 1/1)' &&
    mvZinli.meta && mvZinli.meta.person === 'ZinliPago' && mvZinli.date === CT.todayISO(),
    JSON.stringify([mvZinli && mvZinli.note, mvZinli && mvZinli.meta]));
  check('tras el pago, Zinli queda en negativo (−1 USD)',
    Math.round(engine.accountBalance(st, 'zinli').native * 100) / 100 === -1,
    String(engine.accountBalance(st, 'zinli').native));
  check('el pago baja la deuda de ZinliPago a 2 y cierra el modal',
    balanceDe('ZinliPago') === 2 && el('dialog-pago-persona').hidden === true &&
    el('dialog-confirm').hidden === true,
    JSON.stringify([balanceDe('ZinliPago'), el('dialog-pago-persona').hidden, el('dialog-confirm').hidden]));
  check('toast: «Pago de US$ 1,0000 a ZinliPago registrado en 1 cuota.»',
    toastText() === 'Pago de ' + fmtUsd(1) + ' a ZinliPago registrado en 1 cuota.', JSON.stringify(toastText()));

  /* ============ [17] Cuota que supera el saldo vs. cuota que no lo supera ============ */
  console.log('\n[17] Cuota que supera el saldo (0,50 / 1,00) avisa y se añade; cuota que no lo supera no avisa');
  st.accounts.push({ id: 'medio', name: 'Medio', currency: 'USD', country: null, kind: 'wallet', primary: false, opening: 0 });
  engine.appendMovement(st, {
    date: '2026-01-11', type: 'opening',
    in: { account: 'medio', currency: 'USD', amount: 0.5 },
    note: 'Apertura Medio'
  });
  check('cuenta Medio arranca con saldo 0,50 USD', engine.accountBalance(st, 'medio').native === 0.5,
    String(engine.accountBalance(st, 'medio').native));
  deuda('MedioPago', 5);
  abrirDesdeLista('MedioPago');
  el('pago-cuenta').value = 'medio';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Medio (saldo 0,50 > 0) NO abre aviso de saldo',
    el('dialog-confirm').hidden === true, detalleAviso());
  setChecked('pago-cuotas-toggle', true);

  /* Cuota 0,40 < saldo 0,50: no avisa. */
  el('pago-monto').value = '0.4';
  click('pago-anadir');
  check('cuota de 0,40 con saldo 0,50 NO abre aviso y queda añadida',
    el('dialog-confirm').hidden === true && /1\. Medio/.test(el('pago-cuotas').innerHTML) &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(4.6),
    JSON.stringify([el('dialog-confirm').hidden, el('pago-cuotas').innerHTML.slice(0, 160)]));

  /* Cuota 0,50 = saldo exactamente igual: tampoco avisa. */
  el('pago-monto').value = '0.5';
  click('pago-anadir');
  check('cuota de 0,50 con saldo 0,50 (igual al saldo) NO abre aviso y queda añadida',
    el('dialog-confirm').hidden === true &&
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 2,
    JSON.stringify([el('dialog-confirm').hidden, el('pago-cuotas').innerHTML.slice(0, 200)]));

  /* Cuota 1,00 > saldo 0,50: avisa y la cuota queda añadida. */
  el('pago-monto').value = '1';
  click('pago-anadir');
  const msgSaldoMedio = 'Medio (USD) tiene ' + fmtMoney(0.5, 'USD') +
    ' y esta cuota es ' + fmtMoney(1, 'USD') + ': tras el pago la cuenta quedará en negativo.';
  check('cuota de 1,00 con saldo 0,50 abre «Saldo insuficiente» con importes exactos',
    esAviso('Saldo insuficiente', msgSaldoMedio), detalleAviso());
  check('la cuota de 1,00 SÍ queda añadida (3 cuotas) y «Confirmar pago» sigue habilitado',
    (el('pago-cuotas').innerHTML.match(/data-quitar-cuota="/g) || []).length === 3 &&
    el('pago-restante').textContent === 'Deuda restante después del pago: ' + fmtUsd(3.1) &&
    el('pago-ok').disabled === false,
    JSON.stringify([el('pago-cuotas').innerHTML.slice(0, 240), el('pago-restante').textContent]));
  check('tras el aviso, #pago-msg conserva el estado informativo vigente',
    el('pago-msg').textContent === 'Se pagará ' + fmtUsd(1.9) + '; quedarán ' + fmtUsd(3.1) + ' pendientes.',
    JSON.stringify(el('pago-msg').textContent));
  click('dialog-confirm-ok');
  check('cerrado el aviso, el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());

  clearToast();
  const antesMedio = st.movements.length;
  click('pago-ok');
  const movsMedio = st.movements.slice(antesMedio);
  check('confirmar registra exactamente 3 withdrawals (sin duplicar por los avisos)',
    st.movements.length === antesMedio + 3, antesMedio + ' → ' + st.movements.length);
  check('los 3 withdrawals salen de Medio con importes 0,40 · 0,50 · 1,00 y notas cuota i/3',
    movsMedio.length === 3 &&
    movsMedio[0].out.account === 'medio' && movsMedio[0].out.amount === 0.4 &&
    movsMedio[0].note === 'Pago a MedioPago (cuota 1/3)' &&
    movsMedio[1].out.account === 'medio' && movsMedio[1].out.amount === 0.5 &&
    movsMedio[1].note === 'Pago a MedioPago (cuota 2/3)' &&
    movsMedio[2].out.account === 'medio' && movsMedio[2].out.amount === 1 &&
    movsMedio[2].note === 'Pago a MedioPago (cuota 3/3)',
    JSON.stringify(movsMedio.map(m => ({ out: m.out, note: m.note }))));
  check('tras el pago, Medio queda en negativo (0,50 − 1,90 = −1,40)',
    Math.round(engine.accountBalance(st, 'medio').native * 100) / 100 === -1.4,
    String(engine.accountBalance(st, 'medio').native));
  check('el modal se cierra y la deuda de MedioPago baja a 3,10',
    el('dialog-pago-persona').hidden === true && el('dialog-confirm').hidden === true &&
    Math.round(balanceDe('MedioPago') * 100) / 100 === 3.1,
    JSON.stringify([el('dialog-pago-persona').hidden, balanceDe('MedioPago')]));
  check('toast: «Pago de US$ 1,9000 a MedioPago registrado en 3 cuotas.»',
    toastText() === 'Pago de ' + fmtUsd(1.9) + ' a MedioPago registrado en 3 cuotas.', JSON.stringify(toastText()));

  /* ============ [18] Modo simple con cuenta sin saldo: «Sí, pagar» / «Cancelar» ============ */
  console.log('\n[18] Modo simple con cuenta sin saldo: confirmación «Sí, pagar» / «Cancelar»');
  st.accounts.push({ id: 'cero', name: 'Cero', currency: 'USD', country: null, kind: 'wallet', primary: false, opening: 0 });
  st.accounts.push({ id: 'exacto', name: 'Exacto', currency: 'USD', country: null, kind: 'wallet', primary: false, opening: 0 });
  engine.appendMovement(st, {
    date: '2026-01-11', type: 'opening',
    in: { account: 'exacto', currency: 'USD', amount: 4 },
    note: 'Apertura Exacto'
  });
  check('la confirmación usa el botón «Cancelar» de #dialog-confirm-cancel',
    /id="dialog-confirm-cancel"[^>]*>Cancelar</.test(indexSrc));
  deuda('SimpleCero', 4);
  abrirDesdeLista('SimpleCero');
  el('pago-cuenta').value = 'cero';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Cero (saldo 0) avisa «Cuenta sin saldo»',
    esAviso('Cuenta sin saldo', 'Cero (USD) no tiene saldo (' + fmtMoney(0, 'USD') +
      '). Si pagas desde ella, la cuenta quedará en negativo.'), detalleAviso());
  click('dialog-confirm-ok');
  check('cerrado el aviso, el pago sigue abierto con overlay',
    pagoConOverlay(), detalleAvisoYCierre());

  const antesCero = st.movements.length;
  const msgSimpleCero = 'Cero (USD) tiene ' + fmtMoney(0, 'USD') +
    ' y el pago es ' + fmtMoney(4, 'USD') +
    ': la cuenta quedará en negativo. ¿Registrar el pago igualmente?';
  click('pago-ok');
  check('Confirmar pago con saldo insuficiente abre confirmación «Saldo insuficiente» con «Sí, pagar» en danger y «Cancelar» visible',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'Saldo insuficiente' &&
    el('dialog-confirm-message').textContent === msgSimpleCero &&
    el('dialog-confirm-ok').textContent === 'Sí, pagar' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === false, detalleAviso());
  check('con la confirmación abierta todavía no se registró ningún movimiento',
    st.movements.length === antesCero, antesCero + ' → ' + st.movements.length);
  click('pago-ok');
  check('pulsar Confirmar pago otra vez con la confirmación abierta no registra ni duplica',
    st.movements.length === antesCero && el('dialog-confirm').hidden === false &&
    el('dialog-confirm-message').textContent === msgSimpleCero,
    JSON.stringify([st.movements.length, detalleAviso()]));

  click('dialog-confirm-cancel');
  check('«Cancelar» cierra la confirmación sin registrar y deja el pago abierto con overlay',
    st.movements.length === antesCero && el('dialog-confirm').hidden === true &&
    pagoConOverlay(), detalleAvisoYCierre());
  check('tras «Cancelar» el modal sigue utilizable (Confirmar pago habilitado y deuda intacta)',
    el('pago-ok').disabled === false && balanceDe('SimpleCero') === 4 &&
    el('pago-msg').textContent === 'Deuda completa: pulse Confirmar pago.',
    JSON.stringify([el('pago-ok').disabled, balanceDe('SimpleCero'), el('pago-msg').textContent]));

  clearToast();
  click('pago-ok');
  check('reintentar abre de nuevo la confirmación «Saldo insuficiente»',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-message').textContent === msgSimpleCero, detalleAviso());
  click('dialog-confirm-ok');
  click('dialog-confirm-ok'); // doble clic en «Sí, pagar»: no debe duplicar
  const mvCero = st.movements[st.movements.length - 1];
  check('«Sí, pagar» registra UN solo withdrawal desde Cero por 4 USD',
    st.movements.length === antesCero + 1 && mvCero &&
    mvCero.type === 'withdrawal' && mvCero.out.account === 'cero' &&
    mvCero.out.amount === 4 && mvCero.out.currency === 'USD',
    JSON.stringify(mvCero && mvCero.out));
  check('nota «Pago a SimpleCero», meta.person y fecha de hoy',
    mvCero && mvCero.note === 'Pago a SimpleCero' &&
    mvCero.meta && mvCero.meta.person === 'SimpleCero' && mvCero.date === CT.todayISO(),
    JSON.stringify([mvCero && mvCero.note, mvCero && mvCero.meta]));
  check('tras el pago, Cero queda en negativo (−4 USD) y la deuda de SimpleCero en 0',
    engine.accountBalance(st, 'cero').native === -4 && balanceDe('SimpleCero') === 0,
    JSON.stringify([engine.accountBalance(st, 'cero').native, balanceDe('SimpleCero')]));
  check('el modal se cierra, el aviso queda oculto y se limpian overlay y body.modal-open',
    el('dialog-pago-persona').hidden === true && el('dialog-confirm').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'), detalleAvisoYCierre());
  check('toast: «Pago de US$ 4,0000 a SimpleCero registrado.»',
    toastText() === 'Pago de ' + fmtUsd(4) + ' a SimpleCero registrado.', JSON.stringify(toastText()));

  /* Saldo exactamente igual al importe del pago: no pide confirmación. */
  deuda('ExactoSimple', 4);
  abrirDesdeLista('ExactoSimple');
  el('pago-cuenta').value = 'exacto';
  fire('pago-cuenta', 'change', { target: el('pago-cuenta') });
  check('elegir Exacto (saldo 4 > 0) NO abre aviso de saldo',
    el('dialog-confirm').hidden === true, detalleAviso());
  const antesExacto = st.movements.length;
  click('pago-ok');
  const mvExacto = st.movements[st.movements.length - 1];
  check('simple con saldo exactamente igual al pago (4 = 4): NO pide confirmación y registra directo',
    el('dialog-confirm').hidden === true && el('dialog-pago-persona').hidden === true &&
    st.movements.length === antesExacto + 1 && mvExacto &&
    mvExacto.type === 'withdrawal' && mvExacto.out.account === 'exacto' && mvExacto.out.amount === 4,
    JSON.stringify([el('dialog-confirm').hidden, st.movements.length, mvExacto && mvExacto.out]));
  check('tras el pago exacto, Exacto queda en 0 y la deuda de ExactoSimple en 0',
    engine.accountBalance(st, 'exacto').native === 0 && balanceDe('ExactoSimple') === 0,
    JSON.stringify([engine.accountBalance(st, 'exacto').native, balanceDe('ExactoSimple')]));

  console.log('\n===== PAGOS-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  clearTimeout(guard);
  process.exit(failures > 0 ? 1 : 0);
})();
