/* Pruebas de UI de la BANDA/MODAL DE ALERTAS tras mutar el libro —
 * `node webapp/test/test-alertas-ui.js`.
 *
 * Dos caminos del Histórico que antes dejaban la banda de alertas congelada:
 *   1. «Cerrar mes» (#hist-cerrar): tras closePeriod + save + renderHistorico()
 *      el aviso «<mes> no está cerrado» seguía visible hasta cambiar de pestaña o
 *      recargar. Ahora se repinta `renderAlertasCuentas()` en el mismo handler.
 *   2. «Corregir» (data-correct-seq → reversa): la reversa puede añadir/cambiar
 *      alertas de integridad (pata sin cuenta). El handler llama a
 *      `afterLedgerMutation()` (mismo refresco global que cualquier otra mutación).
 *
 * Los tres usos de `window.confirm` de la app pasan por el modal propio
 * `#dialog-confirm` (`CT.showConfirmAction`): «Cerrar mes», «Corregir» y la conversión
 * sugerida (#0 y #3). Aquí se verifica que el modal abre con el mensaje exacto, que
 * Confirmar ejecuta la acción y que Cancelar cierra sin tocar el libro.
 *
 * El reloj se fija al 15-ene-2026 (hora local) para que el «mes anterior» sea
 * 2025-12 y el test no dependa de la fecha real. El snapshot de tasas es el fixture
 * de siempre; como `guardarSnapshotTasas()` solo sella el mes en curso, 2025-12
 * queda SIN tasa de cierre y conserva su aviso correspondiente.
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

/* ---------- reloj fijo: hoy = 2026-01-15 (local), mes anterior = 2025-12 ---------- */
const RealDate = Date;
const FIXED_NOW = new RealDate(2026, 0, 15, 12, 0, 0);
function FixedDate(...args) {
  if (!(this instanceof FixedDate)) return new RealDate(...args).toString();
  if (args.length === 0) return new RealDate(FIXED_NOW.getTime());
  return new RealDate(...args);
}
FixedDate.now = function () { return FIXED_NOW.getTime(); };
FixedDate.parse = RealDate.parse;
FixedDate.UTC = RealDate.UTC;
FixedDate.prototype = RealDate.prototype;

const FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: FIXED_NOW.toISOString(),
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
documentStub.getElementById('dialog-alertas').hidden = true;
documentStub.getElementById('dialog-confirm').hidden = true;
documentStub.getElementById('dialog-capital-wrap').hidden = true;
/* closeConfirmAction() preserva overlay si #dialog-confirm-op o #dialog-pago-persona
 * (que abren el aviso encima) siguen visibles: el stub debe reflejar que nacen ocultos. */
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

/* Contador de llamadas al confirm() nativo del navegador: debe quedar en 0. */
let confirmCalls = 0;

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
  console, Date: FixedDate, Intl, Math, JSON, Number, String, Array, Object, Promise,
  parseFloat, parseInt, isNaN, isFinite,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  FileReader: function () {},
  /* La app ya NO usa el confirm() nativo del navegador: si alguien lo vuelve a
   * llamar, el contador lo delata (y el flujo seguiría como si aceptara). */
  confirm: function () { confirmCalls++; return true; },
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
  console.error('\n===== ALERTAS-UI: 0/1 OK, 1 fallida =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const toastText = () => {
  const t = dynEls.filter(e => e.id === 'toast')[0];
  return t ? t.textContent : '';
};
const panelHtml = () => el('alertas-panel').innerHTML;
const resumenText = () => el('alertas-resumen').textContent;
const correctButtons = () => el('hist-lista').querySelectorAll('[data-correct-seq]');
function click(id) {
  const handlers = (el(id).__listeners || {})['click'] || [];
  handlers.forEach(fn => fn({ target: el(id) }));
}

async function until(fn, ms) {
  const t0 = RealDate.now();
  while (!fn()) {
    if (RealDate.now() - t0 > (ms || 5000)) return false;
    await new Promise(r => setTimeout(r, 10));
  }
  return true;
}

(async () => {
  check('CT queda expuesto', !!CT && typeof CT.afterLedgerMutation === 'function');
  check('CT.showConfirmAction/closeConfirmAction expuestos para las acciones con confirmación',
    typeof CT.showConfirmAction === 'function' && typeof CT.closeConfirmAction === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;

  /* ============ [0] Modal de confirmación reutilizable ============ */
  console.log('\n[0] #dialog-confirm: modal propio en vez del confirm() nativo');
  check('app.js ya no llama al confirm() nativo del navegador',
    !/window\.confirm\s*\(/.test(appSrc) && !/globalThis\.confirm\s*\(/.test(appSrc));
  check('index.html: #dialog-confirm vive fuera de <main> (body.modal-open no lo atenúa) y nace oculto',
    indexSrc.indexOf('<div class="card dialog-confirm" id="dialog-confirm" hidden') > indexSrc.indexOf('</main>'));
  check('index.html: modal con título, mensaje y botones Confirmar/Cancelar (OK sin disabled)',
    /<h2 id="dialog-confirm-title">Confirmar<\/h2>\s*<p id="dialog-confirm-message"><\/p>\s*<div class="dialog-confirm-acciones">\s*<button type="button" id="dialog-confirm-ok" class="btn btn-primary">Confirmar<\/button>\s*<button type="button" id="dialog-confirm-cancel" class="btn">Cancelar<\/button>/.test(indexSrc));
  check('styles.css: .dialog-confirm centrado sobre el overlay (z-index 10050), [hidden] !important y acciones en fila',
    /\.dialog-confirm\s*\{[\s\S]*?position: fixed;[\s\S]*?top: 50%;[\s\S]*?left: 50%;[\s\S]*?transform: translate\(-50%, -50%\);[\s\S]*?z-index: 10050;[\s\S]*?width: min\(440px, 94vw\);[\s\S]*?max-height: 85vh;[\s\S]*?overflow: auto;\s*\}/.test(stylesSrc) &&
    /\.dialog-confirm\[hidden\]\s*\{\s*display: none !important;\s*\}/.test(stylesSrc) &&
    /\.dialog-confirm-acciones\s*\{\s*display: flex;\s*gap: 8px;\s*flex-wrap: wrap;\s*\}/.test(stylesSrc));
  check('#dialog-confirm nace oculto en el stub (no se abre solo)', el('dialog-confirm').hidden === true);

  /* El botón OK alterna btn-danger/btn-primary según `danger`, y Cancelar no ejecuta. */
  let ejecutada = 0;
  CT.showConfirmAction({ title: 'T', message: 'm', okLabel: 'Hacer', danger: true }, function () { ejecutada++; });
  check('showConfirmAction(danger): abre el modal, pinta título/mensaje/rótulo y deja OK en btn-danger (sin btn-primary)',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'T' &&
    el('dialog-confirm-message').textContent === 'm' &&
    el('dialog-confirm-ok').textContent === 'Hacer' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('modal-overlay').classList.contains('active') &&
    documentStub.body.classList.contains('modal-open') &&
    el('dialog-confirm-ok').disabled === false,
    el('dialog-confirm-ok').className);
  CT.showConfirmAction({ message: 'm2' }, function () { ejecutada++; });
  check('showConfirmAction sin danger vuelve a btn-primary (sin btn-danger) y usa los rótulos por defecto',
    el('dialog-confirm-ok').classList.contains('btn-primary') &&
    !el('dialog-confirm-ok').classList.contains('btn-danger') &&
    el('dialog-confirm-ok').textContent === 'Confirmar' &&
    el('dialog-confirm-title').textContent === 'Confirmar');
  click('dialog-confirm-cancel');
  check('Cancelar cierra el modal (overlay y body.modal-open incluidos) sin ejecutar la acción',
    el('dialog-confirm').hidden === true && ejecutada === 0 &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));
  CT.showConfirmAction({ message: 'm3' }, function () { ejecutada++; });
  click('dialog-confirm-ok');
  check('Confirmar cierra el modal y ejecuta la acción una sola vez',
    el('dialog-confirm').hidden === true && ejecutada === 1 &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));
  CT.showConfirmAction({ message: 'm4' }, function () { throw new Error('boom'); });
  click('dialog-confirm-ok');
  check('si la acción confirmada lanza, el modal queda cerrado y el error sale como toast',
    el('dialog-confirm').hidden === true && /No se pudo completar: boom/.test(toastText()), toastText());
  check('el reloj fijo deja todayISO en 2026-01-15', CT.todayISO() === '2026-01-15', CT.todayISO());

  /* Semilla: una operación de 2025-12 con pata externa (out.account = null). */
  const mov = engine.appendMovement(st, {
    date: '2025-12-10',
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100 },
    out: { account: null, currency: 'VES', amount: 28000 },
    note: 'Operación con pata externa',
    meta: {}
  });
  check('semilla: movimiento #1 con pata externa', mov && mov.seq === 1 && mov.out.account === null);

  CT.afterLedgerMutation(); // pinta la banda con el estado previo al cierre

  /* ============ [1] Cerrar mes ============ */
  console.log('\n[1] Cerrar 2025-12 refresca la banda/modal de alertas');
  check('banda visible antes de cerrar', el('alertas-wrap').hidden === false);
  check('aviso «no está cerrado» visible antes de cerrar', /no está cerrado/.test(panelHtml()), panelHtml());
  check('aviso de tasa de cierre visible antes de cerrar', /no tiene tasa de cierre guardada/.test(panelHtml()), panelHtml());
  check('alerta de movimiento sin cuenta visible antes de cerrar',
    /Movimiento #1/.test(panelHtml()) && /la salida no tiene cuenta/.test(panelHtml()), panelHtml());
  check('resumen inicial: 1 movimiento sin cuenta y 2 avisos del mes anterior',
    /1 movimiento sin cuenta/.test(resumenText()) && /2 avisos del mes anterior/.test(resumenText()), resumenText());

  el('hist-cierre-mes').value = '2025-12';
  el('dialog-alertas').hidden = true; // si estaba cerrado, el cierre no debe abrirlo
  click('hist-cerrar');

  check('«Cerrar mes» abre el modal #dialog-confirm en vez del confirm() nativo',
    el('dialog-confirm').hidden === false && confirmCalls === 0);
  check('el modal trae el mensaje exacto, título y rótulo de la acción',
    el('dialog-confirm-message').textContent === '¿Cerrar 2025 · diciembre? No se aceptarán más movimientos de ese mes.' &&
    el('dialog-confirm-title').textContent === 'Cerrar mes' &&
    el('dialog-confirm-ok').textContent === 'Cerrar mes',
    JSON.stringify(el('dialog-confirm-message').textContent));
  check('«Cerrar mes» es destructivo: el OK va en btn-danger',
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary'));
  check('el mes NO está cerrado todavía (falta confirmar)',
    !(st.periods['2025-12'] && st.periods['2025-12'].closedAt));

  /* Cancelar: el modal se cierra y el libro queda intacto. */
  click('dialog-confirm-cancel');
  check('Cancelar cierra el modal sin cerrar el mes',
    el('dialog-confirm').hidden === true &&
    !(st.periods['2025-12'] && st.periods['2025-12'].closedAt) &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));

  click('hist-cerrar');
  check('segundo intento: el modal se reabre para el mismo mes',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-message').textContent === '¿Cerrar 2025 · diciembre? No se aceptarán más movimientos de ese mes.');
  click('dialog-confirm-ok');
  check('Confirmar cierra el modal y ejecuta el cierre', el('dialog-confirm').hidden === true);

  check('closePeriod dejó 2025-12 cerrado', !!(st.periods['2025-12'] && st.periods['2025-12'].closedAt));
  check('tras cerrar: el aviso «no está cerrado» desaparece de la banda sin recargar',
    !/no está cerrado/.test(panelHtml()), panelHtml());
  check('tras cerrar: se conserva el aviso de tasa de cierre ausente',
    /no tiene tasa de cierre guardada/.test(panelHtml()), panelHtml());
  check('tras cerrar: resumen queda con 1 aviso del mes anterior (no 2)',
    /1 aviso del mes anterior/.test(resumenText()) && !/2 avisos/.test(resumenText()), resumenText());
  check('tras cerrar: la alerta de movimiento sin cuenta sigue presente',
    /Movimiento #1/.test(panelHtml()) && /la salida no tiene cuenta/.test(panelHtml()), panelHtml());
  check('tras cerrar: la banda sigue visible y el modal de alertas no se abrió solo',
    el('alertas-wrap').hidden === false && el('dialog-alertas').hidden === true);

  /* Abrir «Ver» inmediatamente después: el modal muestra el contenido ya actualizado. */
  click('alertas-ver');
  check('«Ver» abre el modal con el contenido actualizado (sin «no está cerrado»)',
    el('dialog-alertas').hidden === false && /no tiene tasa de cierre guardada/.test(panelHtml()) &&
    !/no está cerrado/.test(panelHtml()), panelHtml());
  click('alertas-cerrar');

  /* ============ [2] «Corregir» (reversa) con pata externa ============ */
  console.log('\n[2] «Corregir» una operación con pata externa refresca la alerta sin cuenta');
  const antes = engine.alertasMovimientos(st);
  check('antes de corregir: engine reporta 1 movimiento sin cuenta (#1, salida)',
    antes.sinCuenta.length === 1 && antes.sinCuenta[0].seq === 1 && antes.sinCuenta[0].lado === 'salida',
    JSON.stringify(antes.sinCuenta));
  check('antes de corregir: la banda solo muestra el #1', !/Movimiento #2/.test(panelHtml()), panelHtml());

  const btn1 = correctButtons().filter(b => b.dataset.correctSeq === '1')[0];
  check('el botón «Corregir» del #1 está bindeado en la lista', !!(btn1 && btn1.__listeners.click && btn1.__listeners.click.length));
  el('dialog-alertas').hidden = true;
  btn1.__listeners.click.forEach(fn => fn({ target: btn1 }));

  check('«Corregir» abre el modal #dialog-confirm en vez del confirm() nativo',
    el('dialog-confirm').hidden === false && confirmCalls === 0);
  check('el modal trae el mensaje exacto de la reversa, título y rótulo de la acción',
    el('dialog-confirm-message').textContent === '¿Crear reversa de movimiento #1 (operation)? Esto no borra el original: se agrega una reversa al final del libro.' &&
    el('dialog-confirm-title').textContent === 'Corregir operación' &&
    el('dialog-confirm-ok').textContent === 'Corregir',
    JSON.stringify(el('dialog-confirm-message').textContent));
  check('«Corregir» es destructiva: el OK va en btn-danger',
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary'));
  check('la reversa NO se creó todavía (falta confirmar)', st.movements.length === 1);

  /* Cancelar: no se anexa nada y el modal se cierra. */
  click('dialog-confirm-cancel');
  check('Cancelar no crea la reversa y cierra el modal',
    st.movements.length === 1 && el('dialog-confirm').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));

  btn1.__listeners.click.forEach(fn => fn({ target: btn1 }));
  check('segundo intento: el modal se reabre para la misma operación',
    el('dialog-confirm').hidden === false && st.movements.length === 1);
  click('dialog-confirm-ok');
  check('Confirmar cierra el modal y anexa la reversa',
    el('dialog-confirm').hidden === true && st.movements.length === 2);

  check('la reversa se anexó como movimiento #2',
    st.movements.length === 2 && st.movements[1].seq === 2 && st.movements[1].note.indexOf('REVERSA #1') === 0,
    JSON.stringify(st.movements[1] && { seq: st.movements[1].seq, note: st.movements[1].note }));
  check('la reversa invierte las patas: in sin cuenta (externa) y out en zelle',
    st.movements[1].in && st.movements[1].in.account === null &&
    st.movements[1].out && st.movements[1].out.account === 'zelle',
    JSON.stringify({ in: st.movements[1].in, out: st.movements[1].out }));
  check('la reversa usa la fecha fija de hoy (2026-01-15)', st.movements[1].date === '2026-01-15', st.movements[1].date);
  check('el toast de la reversa dice el movimiento nuevo devuelto por appendMovement',
    toastText() === 'Reversa de #1 registrada (movimiento #2).', JSON.stringify(toastText()));
  check('el toast de la reversa no contiene undefined', !/undefined/.test(toastText()), JSON.stringify(toastText()));

  const despues = engine.alertasMovimientos(st);
  check('engine reporta 2 movimientos sin cuenta (original #1 y reversa #2)',
    despues.sinCuenta.length === 2 && despues.total === 2, JSON.stringify(despues.sinCuenta));
  const panel = panelHtml();
  check('la banda refleja de inmediato cada alerta con la cuenta correcta según engine.alertasMovimientos',
    despues.sinCuenta.every(a =>
      panel.indexOf('Movimiento #' + a.seq) >= 0 &&
      panel.indexOf('la ' + a.lado + ' no tiene cuenta') >= 0),
    panel);
  check('la reversa aparece como «la entrada no tiene cuenta» (lado calculado por el motor)',
    /Movimiento #2[^<]*la entrada no tiene cuenta/.test(panel), panel);
  check('el resumen sube a 2 movimientos sin cuenta sin recargar',
    /2 movimientos sin cuenta/.test(resumenText()), resumenText());
  check('la lista del histórico ya incluye «Corregir» para el #2 (repintado global)',
    /data-correct-seq="2"/.test(el('hist-lista').innerHTML));
  check('la banda sigue visible, el modal no se abrió solo y el periodo sigue cerrado',
    el('alertas-wrap').hidden === false && el('dialog-alertas').hidden === true &&
    !/no está cerrado/.test(panelHtml()) && /no tiene tasa de cierre guardada/.test(panelHtml()));

  /* ============ [3] «Usar esta conversión» (conversión sugerida) ============ */
  console.log('\n[3] La conversión sugerida también confirma con el modal propio');
  /* Fondeo Zelle: la reversa de [2] dejó la cuenta en 0 USD. */
  engine.appendMovement(st, {
    date: '2026-01-15', type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    note: 'fondeo prueba conversion'
  });
  const sug = {
    fromAccId: 'zelle', fromAccName: 'Zelle', fromCurrency: 'USD',
    toCurrency: 'VES', amountFrom: 10, amountDelivered: 28000, rate: 2800, coversDeficit: true
  };
  const msgConv = 'Convertir ' + CT.fmtMoney(sug.amountFrom, sug.fromCurrency) + ' de ' + sug.fromAccName +
    ' a ' + CT.fmtMoney(sug.amountDelivered, sug.toCurrency) + ' a tasa ' + CT.fmt(sug.rate, 4) + '?';
  const movsAntes = st.movements.length;
  CT.executeConversionSuggestion(sug);
  check('la sugerencia de conversión abre el modal con el mensaje exacto (sin confirm() nativo)',
    el('dialog-confirm').hidden === false && confirmCalls === 0 &&
    el('dialog-confirm-message').textContent === msgConv &&
    el('dialog-confirm-title').textContent === 'Convertir' &&
    el('dialog-confirm-ok').textContent === 'Convertir',
    JSON.stringify({ msg: el('dialog-confirm-message').textContent, esperado: msgConv }));
  check('la conversión es acción normal (no destructiva): el OK va en btn-primary',
    el('dialog-confirm-ok').classList.contains('btn-primary') &&
    !el('dialog-confirm-ok').classList.contains('btn-danger'));
  click('dialog-confirm-cancel');
  check('Cancelar no registra la conversión y cierra el modal',
    st.movements.length === movsAntes && el('dialog-confirm').hidden === true);

  const saldoZelleConv = engine.accountBalance(st, 'zelle').native;
  const saldoProvConv = engine.accountBalance(st, 'provincial').native;
  CT.executeConversionSuggestion(sug);
  click('dialog-confirm-ok');
  const mvConv = st.movements[st.movements.length - 1];
  check('Confirmar registra UN movimiento exchange con las patas y montos de la sugerencia',
    st.movements.length === movsAntes + 1 && el('dialog-confirm').hidden === true &&
    mvConv && mvConv.type === 'exchange' &&
    mvConv.out && mvConv.out.account === 'zelle' && mvConv.out.currency === 'USD' && mvConv.out.amount === 10 &&
    mvConv.in && mvConv.in.account === 'provincial' && mvConv.in.currency === 'VES' && mvConv.in.amount === 28000,
    JSON.stringify(mvConv && { type: mvConv.type, in: mvConv.in, out: mvConv.out }));
  check('saldos tras la conversión: Zelle −10 USD y Provincial +28.000 VES (destino fallback primaria VES)',
    engine.accountBalance(st, 'zelle').native === saldoZelleConv - 10 &&
    engine.accountBalance(st, 'provincial').native === saldoProvConv + 28000,
    JSON.stringify([engine.accountBalance(st, 'zelle').native, engine.accountBalance(st, 'provincial').native]));
  check('toast único de éxito «Conversión de … a … registrada.» (sin doble toast)',
    toastText() === 'Conversión de ' + CT.fmtMoney(sug.amountFrom, sug.fromCurrency) +
      ' a ' + CT.fmtMoney(sug.amountDelivered, sug.toCurrency) + ' registrada.', JSON.stringify(toastText()));

  /* Con `toAccId` explícito (sugerencias nuevas) el destino es esa cuenta. */
  const sug2 = Object.assign({}, sug, { toAccId: 'mercantil', amountFrom: 5, amountDelivered: 14000 });
  const movsAntes2 = st.movements.length;
  const saldoMercAntes = engine.accountBalance(st, 'mercantil').native;
  CT.executeConversionSuggestion(sug2);
  click('dialog-confirm-ok');
  const mvConv2 = st.movements[st.movements.length - 1];
  check('sugerencia con toAccId: registra UN exchange con destino mercantil (5 USD → 14.000 VES)',
    st.movements.length === movsAntes2 + 1 && mvConv2 && mvConv2.type === 'exchange' &&
    mvConv2.out && mvConv2.out.account === 'zelle' && mvConv2.out.amount === 5 &&
    mvConv2.in && mvConv2.in.account === 'mercantil' && mvConv2.in.amount === 14000 &&
    engine.accountBalance(st, 'mercantil').native === saldoMercAntes + 14000,
    JSON.stringify(mvConv2 && { type: mvConv2.type, in: mvConv2.in, out: mvConv2.out }));

  /* Error de la conversión (saldo insuficiente): toast + modal de alerta de la app. */
  const movsAntesErrConv = st.movements.length;
  const sugErr = Object.assign({}, sug, { amountFrom: 999999, amountDelivered: 999999 * 2800 });
  CT.executeConversionSuggestion(sugErr);
  click('dialog-confirm-ok'); // confirma la conversión; falla createExchange
  check('conversión con saldo insuficiente: aviso modal «No se pudo registrar la conversión» con el motivo y toast',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'No se pudo registrar la conversión' &&
    /Saldo insuficiente/.test(el('dialog-confirm-message').textContent) &&
    /Saldo insuficiente/.test(toastText()) &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-cancel').hidden === true &&
    st.movements.length === movsAntesErrConv,
    JSON.stringify([el('dialog-confirm-title').textContent, el('dialog-confirm-message').textContent, toastText()]));
  click('dialog-confirm-ok');
  check('cerrar el aviso de conversión fallida limpia overlay y body.modal-open',
    el('dialog-confirm').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));

  /* Sin ninguna cuenta de la moneda destino: error visible antes de confirmar. */
  const stSinVes = engine.createInitialState();
  stSinVes.accounts = stSinVes.accounts.filter(a => a.currency !== 'VES');
  CT.S.ledger = stSinVes;
  CT.executeConversionSuggestion(sug);
  check('sin cuenta destino de la moneda: aviso modal «No se pudo registrar la conversión» y nada registrado',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'No se pudo registrar la conversión' &&
    /No hay una cuenta VES/.test(el('dialog-confirm-message').textContent) &&
    /No hay una cuenta VES/.test(toastText()) &&
    stSinVes.movements.length === 0 &&
    el('dialog-confirm-cancel').hidden === true,
    JSON.stringify([el('dialog-confirm-title').textContent, el('dialog-confirm-message').textContent, stSinVes.movements.length]));
  click('dialog-confirm-ok');
  check('cerrar el aviso sin cuenta destino limpia overlay y body.modal-open',
    el('dialog-confirm').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open'));
  CT.S.ledger = st;
  check('el confirm() nativo nunca se llamó en toda la suite', confirmCalls === 0);


  /* ============ [4] Reversa de operation con tercero (A1) ============ */
  console.log('\n[4] Reversa de operation con tercero: createReversal, agregados, corte, estadísticas y ámbito');
  const revFx = engine.buildFx(FIXTURE);

  /* (a) createReversal aislado: copia solo ambito/case, niega importes, no toca tasas. */
  const casoOrig = {
    kind: 'pair', pair: ['VES', 'PEN'], direction: 'AB',
    commission: 0.07, commissionPct: 7, marginPct: 4.5,
    overridden: false, reversed: false, referencial: false,
    grossUsd: 100, profitUsd: 7, base: 7, diezmo: 0.525, tercero: 1.75, neto: 4.725,
    raw: { profit: 7.0001, tercero: 1.750025, diezmo: 0.5250075, profitUsd: 7.0001, grossUsd: 100, base: 7.0001, neto: 4.7250675 },
    rateAtIn: 3.5, rateAtOut: 1100, effectiveRate: 314.2857,
    rateInfo: { originRate: 3.5, destRate: 1100, effectiveRate: 314.2857 },
    terceroNombre: 'Chiqui', ancla: 'deposit', commissionUsd: 7, retainedUsd: 0.1
  };
  const origSint = {
    seq: 42, date: '2026-01-10', type: 'operation',
    in: { account: 'peru', currency: 'PEN', amount: 350, rateAt: 3.5 },
    out: { account: 'efectivo-ves', currency: 'VES', amount: 385000, rateAt: 1100 },
    meta: { case: casoOrig, ambito: 'personal', person: 'Chiqui', concepto: 'pago', prestamoId: 'P1' }
  };
  const revSint = CT.createReversal(origSint);
  check('createReversal: type operation, invierte patas y nota REVERSA #42',
    revSint && revSint.type === 'operation' &&
    revSint.in.account === 'efectivo-ves' && revSint.in.amount === 385000 &&
    revSint.out.account === 'peru' && revSint.out.amount === 350 &&
    revSint.note.indexOf('REVERSA #42: ') === 0, JSON.stringify(revSint && { type: revSint.type, in: revSint.in, out: revSint.out, note: revSint.note }));
  check('createReversal copia rateAt cruzado de las patas (in ← out 1100, out ← in 3.5)',
    revSint.in.rateAt === 1100 && revSint.out.rateAt === 3.5,
    JSON.stringify({ in: revSint.in, out: revSint.out }));
  check('meta de la reversa: solo ambito + case (+reversalOf), nunca person/concepto/prestamoId',
    revSint.meta.ambito === 'personal' && revSint.meta.reversalOf === 42 &&
    revSint.meta.person === undefined && revSint.meta.concepto === undefined &&
    revSint.meta.prestamoId === undefined &&
    Object.keys(revSint.meta).sort().join(',') === 'ambito,case,reversalOf',
    JSON.stringify(Object.keys(revSint.meta)));
  const cRev = revSint.meta.case;
  check('case.reversalOf = seq original y direction se invierte AB→BA',
    cRev.reversalOf === 42 && cRev.direction === 'BA');
  check('importes monetarios del caso negados (grossUsd/profitUsd/base/diezmo/tercero/neto/commissionUsd/retainedUsd)',
    cRev.grossUsd === -100 && cRev.profitUsd === -7 && cRev.base === -7 &&
    cRev.diezmo === -0.525 && cRev.tercero === -1.75 && cRev.neto === -4.725 &&
    cRev.commissionUsd === -7 && cRev.retainedUsd === -0.1,
    JSON.stringify({ g: cRev.grossUsd, p: cRev.profitUsd, b: cRev.base, d: cRev.diezmo, t: cRev.tercero, n: cRev.neto }));
  check('raw: importes equivalentes negados',
    cRev.raw.profit === -7.0001 && cRev.raw.tercero === -1.750025 && cRev.raw.diezmo === -0.5250075 &&
    cRev.raw.profitUsd === -7.0001 && cRev.raw.grossUsd === -100 &&
    cRev.raw.base === -7.0001 && cRev.raw.neto === -4.7250675);
  check('tasas y porcentajes intactos (rateAtIn/rateAtOut/effectiveRate/commission/commissionPct/marginPct/rateInfo)',
    cRev.rateAtIn === 3.5 && cRev.rateAtOut === 1100 && cRev.effectiveRate === 314.2857 &&
    cRev.commission === 0.07 && cRev.commissionPct === 7 && cRev.marginPct === 4.5 &&
    cRev.rateInfo.originRate === 3.5 && cRev.rateInfo.destRate === 1100 && cRev.rateInfo.effectiveRate === 314.2857);
  check('clon profundo: el caso original no se muta',
    casoOrig.profitUsd === 7 && casoOrig.raw.profit === 7.0001 &&
    casoOrig.direction === 'AB' && casoOrig.reversalOf === undefined);
  const revSinCaso = CT.createReversal({
    seq: 5, type: 'operation',
    in: { account: null, currency: 'USD', amount: 10 },
    out: { account: 'zelle', currency: 'USD', amount: 10 },
    meta: { person: 'X' }
  });
  check('sin meta.ambito ni case: meta solo reversalOf (5), nunca person; patas conservan rateAt ausente',
    Object.keys(revSinCaso.meta).sort().join(',') === 'reversalOf' &&
    revSinCaso.meta.reversalOf === 5 && revSinCaso.meta.person === undefined &&
    revSinCaso.in.rateAt === undefined && revSinCaso.out.rateAt === undefined,
    JSON.stringify({ meta: revSinCaso.meta, in: revSinCaso.in, out: revSinCaso.out }));

  const revAporte = CT.createReversal({
    seq: 1, type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 }, meta: {}
  });
  const revRetiro = CT.createReversal({
    seq: 2, type: 'withdrawal',
    out: { account: 'efectivo-ves', currency: 'VES', amount: 28000, rateAt: 1100 }, meta: {}
  });
  const revApertura = CT.createReversal({
    seq: 3, type: 'opening',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 }, meta: {}
  });
  const revTransfer = CT.createReversal({
    seq: 4, type: 'transfer',
    in: { account: 'peru', currency: 'PEN', amount: 350, rateAt: 3.5 },
    out: { account: 'efectivo-ves', currency: 'VES', amount: 385000, rateAt: 1100 }, meta: {}
  });
  check('ramas contribution/withdrawal/opening/transfer conservan rateAt de la pata original',
    revAporte.type === 'withdrawal' && revAporte.out.rateAt === 1 &&
    revRetiro.type === 'contribution' && revRetiro.in.rateAt === 1100 &&
    revApertura.type === 'withdrawal' && revApertura.out.rateAt === 1 &&
    revTransfer.type === 'transfer' && revTransfer.in.rateAt === 1100 && revTransfer.out.rateAt === 3.5,
    JSON.stringify({ a: revAporte, r: revRetiro, o: revApertura, t: revTransfer }));

  const revSinSeq = CT.createReversal({
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 10 },
    out: { account: 'panama', currency: 'USD', amount: 10 },
    meta: { case: { pair: ['USD', 'USD'], direction: 'AB', grossUsd: 10, profitUsd: 1, base: 1, diezmo: 0.075, tercero: 0.25, neto: 0.675 } }
  });
  check('original sin seq: meta.reversalOf y case.reversalOf se fijan igualmente (null)',
    Object.prototype.hasOwnProperty.call(revSinSeq.meta, 'reversalOf') && revSinSeq.meta.reversalOf === null &&
    Object.prototype.hasOwnProperty.call(revSinSeq.meta.case, 'reversalOf') && revSinSeq.meta.case.reversalOf === null,
    JSON.stringify({ meta: revSinSeq.meta.reversalOf, caseRev: revSinSeq.meta.case.reversalOf }));
  const revSeqExplicito = CT.createReversal({
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 10 },
    out: { account: 'panama', currency: 'USD', amount: 10 },
    meta: { case: { pair: ['USD', 'USD'], direction: 'AB', grossUsd: 10, profitUsd: 10, base: 10, diezmo: 0.75, tercero: 2.5, neto: 6.75 } }
  }, 7);
  check('createReversal(original, seq): meta.reversalOf y case.reversalOf = seq explícito (7)',
    revSeqExplicito.meta.reversalOf === 7 && revSeqExplicito.meta.case.reversalOf === 7);

  /* P2: reversa de una operation sin meta.case → meta.reversalOf siempre y no cuenta trade extra. */
  const stSinCaso = engine.createInitialState();
  engine.executeCase(stSinCaso, revFx, {
    pair: ['USD', 'USD'], deposit: 100, deliveredOverride: 95, terceroOn: true, terceroNombre: 'Chiqui',
    date: '2026-01-10', depositAccount: 'zelle', deliverAccount: 'panama'
  });
  const iglesiaAntes = engine.personLedger(stSinCaso).Iglesia.trades;
  const origSinCaso = engine.appendMovement(stSinCaso, {
    date: '2026-01-11', type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 10, rateAt: 1 },
    out: { account: 'panama', currency: 'USD', amount: 10, rateAt: 1 },
    meta: {}
  });
  const revSinCasoMov = CT.createReversal(origSinCaso);
  engine.appendMovement(stSinCaso, revSinCasoMov);
  const ledSinCaso = engine.personLedger(stSinCaso);
  const repSinCaso = engine.personReport(stSinCaso, 'Iglesia');
  const corteSinCaso = engine.corteMensual(stSinCaso, revFx, '2026-01');
  const estSinCaso = CT.calcularEstadisticas(stSinCaso, 'mes').filter(g => g.periodo === '2026-01')[0];
  check('reversa de operation sin meta.case: meta.reversalOf = 2 (no copia person), sin meta.case',
    revSinCasoMov.meta.reversalOf === origSinCaso.seq && revSinCasoMov.meta.reversalOf === 2 &&
    revSinCasoMov.meta.case === undefined && revSinCasoMov.meta.person === undefined &&
    Object.keys(revSinCasoMov.meta).sort().join(',') === 'reversalOf',
    JSON.stringify(revSinCasoMov.meta));
  check('reversa sin meta.case no suma trade extra: Iglesia.trades sigue 1, personReport no la lista, corte/estadísticas 1 trade (solo #1)',
    iglesiaAntes === 1 && ledSinCaso.Iglesia.trades === 1 &&
    repSinCaso.trades.every(t => t.seq !== revSinCasoMov.seq) && repSinCaso.trades.length === 2 &&
    corteSinCaso.trades === 1 && estSinCaso && estSinCaso.trades === 1,
    JSON.stringify({ antes: iglesiaAntes, iglesia: ledSinCaso.Iglesia.trades, rep: repSinCaso.trades.map(t => t.seq), corte: corteSinCaso.trades, est: estSinCaso && estSinCaso.trades }));

  /* (b) Flujo real: trade Zelle con tercero Chiqui → «Corregir» (reversa) → todo vuelve. */
  const stRev = engine.createInitialState();
  CT.S.ledger = stRev;
  CT.S.fx = revFx;
  const tradeChiqui = engine.executeCase(stRev, revFx, {
    pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305, terceroOn: true,
    terceroNombre: 'Chiqui', date: '2026-01-10', depositAccount: 'zelle', deliverAccount: 'panama'
  });
  check('trade base con tercero: zelle +320, panama −305; Chiqui owed25 3.75 e Iglesia owedDiezmo 1.125',
    tradeChiqui.ok === true &&
    engine.accountBalance(stRev, 'zelle').native === 320 &&
    engine.accountBalance(stRev, 'panama').native === -305 &&
    engine.personLedger(stRev).Chiqui.owed25 === 3.75 &&
    engine.personLedger(stRev).Iglesia.owedDiezmo === 1.125);
  CT.renderHistorico();
  const btnRev = correctButtons().filter(b => b.dataset.correctSeq === '1')[0];
  check('el botón «Corregir» del trade #1 está bindeado en la lista', !!(btnRev && btnRev.__listeners.click && btnRev.__listeners.click.length));
  btnRev.__listeners.click.forEach(fn => fn({ target: btnRev }));
  click('dialog-confirm-ok');
  check('reversa anexada como #2 operation con ambito negocio, case.reversalOf = 1 y meta.reversalOf = 1',
    stRev.movements.length === 2 && stRev.movements[1].seq === 2 &&
    stRev.movements[1].type === 'operation' &&
    stRev.movements[1].meta.ambito === 'negocio' &&
    stRev.movements[1].meta.case.reversalOf === 1 &&
    stRev.movements[1].meta.reversalOf === 1,
    JSON.stringify(stRev.movements[1] && { type: stRev.movements[1].type, meta: stRev.movements[1].meta }));
  check('reversa invierte patas del trade: in panama 305 y out zelle 320',
    stRev.movements[1].in.account === 'panama' && stRev.movements[1].in.amount === 305 &&
    stRev.movements[1].out.account === 'zelle' && stRev.movements[1].out.amount === 320);
  check('reversa conserva rateAt cruzado de las patas originales (in ← out, out ← in)',
    Number.isFinite(stRev.movements[1].in.rateAt) && Number.isFinite(stRev.movements[1].out.rateAt) &&
    stRev.movements[1].in.rateAt === stRev.movements[0].out.rateAt &&
    stRev.movements[1].out.rateAt === stRev.movements[0].in.rateAt,
    JSON.stringify({ m1: { in: stRev.movements[1].in.rateAt, out: stRev.movements[1].out.rateAt }, m0: { in: stRev.movements[0].in.rateAt, out: stRev.movements[0].out.rateAt } }));
  const c1 = stRev.movements[0].meta.case;
  const c2 = stRev.movements[1].meta.case;
  check('case de la reversa: importes negados y direction invertida',
    c2.direction === (c1.direction === 'AB' ? 'BA' : 'AB') &&
    c2.grossUsd === -c1.grossUsd && c2.profitUsd === -c1.profitUsd &&
    c2.base === -c1.base && c2.diezmo === -c1.diezmo &&
    c2.tercero === -c1.tercero && c2.neto === -c1.neto &&
    c2.raw.profit === -c1.raw.profit && c2.raw.tercero === -c1.raw.tercero && c2.raw.diezmo === -c1.raw.diezmo);
  check('saldos de cuentas vuelven a 0 (zelle 0, panama 0)',
    engine.accountBalance(stRev, 'zelle').native === 0 &&
    engine.accountBalance(stRev, 'panama').native === 0);
  const balRev = engine.balance(stRev, revFx);
  check('pasivos y patrimonio vuelven: liabilities 0, assets 0, equity 0',
    balRev.liabilities.diezmo === 0 && balRev.liabilities.tercero === 0 && balRev.liabilities.total === 0 &&
    balRev.assetsUsd === 0 && balRev.equityUsd === 0,
    JSON.stringify({ l: balRev.liabilities, a: balRev.assetsUsd, e: balRev.equityUsd }));
  check('balance tras la reversa: USD fxDiff 0 (no null) y sin warning de flujos sin valorar',
    balRev.currencies.USD && balRev.currencies.USD.fxDiff === 0 &&
    balRev.fxDiffUsd === 0 &&
    balRev.warnings.filter(w => /fxDiff no disponible|sin valoración histórica/.test(w)).length === 0,
    JSON.stringify({ usd: balRev.currencies.USD, w: balRev.warnings }));
  const tesRev = engine.treasury(stRev, revFx);
  check('tesorería tras la reversa: sin warnings «sin rateAt» por las patas de la reversa',
    tesRev.warnings.filter(w => /sin rateAt/.test(w)).length === 0,
    JSON.stringify(tesRev.warnings));
  const ledRev = engine.personLedger(stRev);
  check('Chiqui: owed25 0, balance 0, trades netos 0',
    ledRev.Chiqui && ledRev.Chiqui.owed25 === 0 && ledRev.Chiqui.balance === 0 && ledRev.Chiqui.trades === 0,
    JSON.stringify(ledRev.Chiqui));
  check('Iglesia: owedDiezmo 0 y trades netos 0',
    ledRev.Iglesia && ledRev.Iglesia.owedDiezmo === 0 && ledRev.Iglesia.trades === 0,
    JSON.stringify(ledRev.Iglesia));
  const repRev = engine.personReport(stRev, 'Chiqui');
  check('personReport excluye reversas del detalle: 1 fila (original) y totales 0',
    repRev.trades.length === 1 && repRev.trades[0].seq === 1 &&
    repRev.owed25 === 0 && repRev.balance === 0,
    JSON.stringify({ trades: repRev.trades.map(t => t.seq), owed25: repRev.owed25, balance: repRev.balance }));
  const manRev = engine.manifest(stRev);
  check('manifest: liabilitiesAccrued 0 y cadena íntegra',
    manRev.liabilitiesAccrued.diezmo === 0 && manRev.liabilitiesAccrued.tercero === 0 &&
    manRev.chainOk === true && manRev.counts.movements === 2,
    JSON.stringify(manRev.liabilitiesAccrued));
  const corteRev = engine.corteMensual(stRev, revFx, '2026-01');
  check('corte del mes: trades 0 y volumen/base/tercero/diezmo/neto 0',
    corteRev.trades === 0 && corteRev.volumenUsd === 0 && corteRev.baseUsd === 0 &&
    corteRev.terceroUsd === 0 && corteRev.diezmoUsd === 0 && corteRev.netoUsd === 0,
    JSON.stringify({ t: corteRev.trades, v: corteRev.volumenUsd, b: corteRev.baseUsd, te: corteRev.terceroUsd, d: corteRev.diezmoUsd, n: corteRev.netoUsd }));
  check('corte del mes: sin warning de sin rateAt / moneda sin valorar por las patas de la reversa',
    corteRev.warnings.filter(w => /sin rateAt|sin tasa para /.test(w)).length === 0,
    JSON.stringify(corteRev.warnings));
  check('corte del mes: sin personas con saldo pendiente', Object.keys(corteRev.personas).length === 0);
  const estRev = CT.calcularEstadisticas(stRev, 'mes');
  const eneRev = estRev.filter(g => g.periodo === '2026-01')[0];
  check('Estadísticas: trades 0 y volumen/base/tercero/diezmo/neto 0',
    eneRev && eneRev.trades === 0 && eneRev.volumenUsd === 0 && eneRev.base === 0 &&
    eneRev.tercero === 0 && eneRev.diezmo === 0 && eneRev.neto === 0,
    JSON.stringify(eneRev));
  check('Estadísticas: el Set de personas conserva solo el original (la reversa no añade)',
    eneRev.personas.size === 1 && eneRev.personas.has('Chiqui'));
  const statsHtml = el('hist-estadisticas').innerHTML;
  check('histStats: Operaciones netas 0 y base/diezmo/tercero/neto 0',
    statsHtml.indexOf('<span class="k">Operaciones</span><span class="v num">' + CT.fmt(0, 0) + '</span>') >= 0 &&
    statsHtml.indexOf('<span class="k">Base (plusvalía)</span><span class="v num">' + CT.fmtUsd(0) + '</span>') >= 0 &&
    statsHtml.indexOf('<span class="k">Diezmo (10 %)</span><span class="v num">' + CT.fmtUsd(0) + '</span>') >= 0 &&
    statsHtml.indexOf('<span class="k">Tercero (25 %)</span><span class="v num">' + CT.fmtUsd(0) + '</span>') >= 0 &&
    statsHtml.indexOf('<span class="k">Neto para mí</span><span class="v num">' + CT.fmtUsd(0) + '</span>') >= 0,
    statsHtml.slice(0, 900));
  const listaRev = el('hist-lista').innerHTML;
  check('lista: la reversa se rotula «reversa de #1» y muestra la plusvalía negativa tal cual',
    /reversa de #1/.test(listaRev) && /-15,00/.test(listaRev), listaRev.slice(0, 900));
  check('cadena de hashes íntegra tras la reversa', engine.verifyChain(stRev.movements) === true);
  const ambRev = engine.ambitoPorCuenta(stRev, revFx);
  check('ámbito negocio: reversa hereda negocio, negocio neto 0 y sinMarca 0 en todas las cuentas',
    ambRev.zelle.negocio === 0 && ambRev.panama.negocio === 0 &&
    ambRev.zelle.personal === 0 && ambRev.panama.personal === 0 &&
    Object.keys(ambRev).filter(k => k !== 'totals').every(id => ambRev[id].sinMarca === 0) &&
    ambRev.totals.negocio === 0 && ambRev.totals.personal === 0 && ambRev.totals.sinMarca === 0,
    JSON.stringify({ z: ambRev.zelle, p: ambRev.panama, t: ambRev.totals }));

  /* (c) Ámbito personal: reversa personal, sinMarca 0. */
  const stPers = engine.createInitialState();
  const origPers = engine.appendMovement(stPers, {
    date: '2026-01-11', type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    out: { account: 'panama', currency: 'USD', amount: 90, rateAt: 1 },
    note: 'trade personal',
    meta: {
      ambito: 'personal', person: 'Chiqui',
      case: {
        pair: ['USD', 'USD'], direction: 'AB', grossUsd: 100, profitUsd: 10, base: 10,
        diezmo: 0.75, tercero: 2.5, neto: 6.75,
        raw: { profit: 10, tercero: 2.5, diezmo: 0.75 },
        rateAtIn: 1, rateAtOut: 1, commission: 0, commissionPct: 0, marginPct: 10,
        effectiveRate: 1, rateInfo: { originRate: 1, destRate: 1 }
      }
    }
  });
  const revPers = CT.createReversal(origPers);
  engine.appendMovement(stPers, revPers);
  const ambPers = engine.ambitoPorCuenta(stPers, revFx);
  check('ámbito personal: la reversa hereda personal (no copia meta.person) y sinMarca 0',
    revPers.meta.ambito === 'personal' && revPers.meta.person === undefined &&
    ambPers.zelle.personal === 0 && ambPers.panama.personal === 0 &&
    ambPers.zelle.negocio === 0 && ambPers.panama.negocio === 0 &&
    Object.keys(ambPers).filter(k => k !== 'totals').every(id => ambPers[id].sinMarca === 0),
    JSON.stringify({ meta: revPers.meta, z: ambPers.zelle, p: ambPers.panama }));

  /* (d) Estadísticas: una reversa en un mes sin el original no añade la persona al Set. */
  const stSet = engine.createInitialState();
  const origSet = engine.appendMovement(stSet, {
    date: '2025-12-10', type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    out: { account: 'panama', currency: 'USD', amount: 90, rateAt: 1 },
    meta: {
      ambito: 'negocio',
      case: {
        pair: ['USD', 'USD'], direction: 'AB', grossUsd: 100, profitUsd: 10, base: 10,
        diezmo: 0.75, tercero: 2.5, neto: 6.75,
        raw: { profit: 10, tercero: 2.5, diezmo: 0.75 }, terceroNombre: 'Chiqui'
      }
    }
  });
  const revSet = CT.createReversal(origSet);
  engine.appendMovement(stSet, revSet);
  const estSet = CT.calcularEstadisticas(stSet, 'mes');
  const dicSet = estSet.filter(g => g.periodo === '2025-12')[0];
  const eneSet = estSet.filter(g => g.periodo === '2026-01')[0];
  check('Estadísticas: mes del original con 1 trade y persona; mes de la reversa con −1 trade y sin persona',
    dicSet && dicSet.trades === 1 && dicSet.personas.size === 1 && dicSet.personas.has('Chiqui') &&
    eneSet && eneSet.trades === -1 && eneSet.base === -10 && eneSet.tercero === -2.5 &&
    eneSet.diezmo === -0.75 && eneSet.neto === -6.75 && eneSet.personas.size === 0,
    JSON.stringify({ dic: dicSet && { t: dicSet.trades, p: Array.from(dicSet.personas) }, ene: eneSet && { t: eneSet.trades, b: eneSet.base, p: Array.from(eneSet.personas) } }));

  /* ============ [5] Reversa repetida: el segundo «Corregir» del mismo movimiento se bloquea ============ */
  console.log('\n[5] Corregir dos veces #1: modal de alerta «Reversa ya existente»');
  const stDup = engine.createInitialState();
  CT.S.ledger = stDup;
  CT.S.fx = revFx;
  const tradeDup = engine.executeCase(stDup, revFx, {
    pair: ['USD', 'USD'], deposit: 100, deliveredOverride: 95, terceroOn: true, terceroNombre: 'Chiqui',
    date: '2026-01-10', depositAccount: 'zelle', deliverAccount: 'panama'
  });
  check('trade #1 base registrado para el test de reversa repetida', tradeDup.ok === true && stDup.movements.length === 1);
  CT.renderHistorico();
  const btnDup1 = correctButtons().filter(b => b.dataset.correctSeq === '1')[0];
  btnDup1.__listeners.click.forEach(fn => fn({ target: btnDup1 }));
  click('dialog-confirm-ok');
  check('primer Corregir+Confirmar crea la reversa #2 (reversalOf 1)',
    stDup.movements.length === 2 && stDup.movements[1].seq === 2 &&
    stDup.movements[1].meta.reversalOf === 1 && stDup.movements[1].meta.case.reversalOf === 1);
  CT.renderHistorico();
  const btnDup1b = correctButtons().filter(b => b.dataset.correctSeq === '1')[0];
  check('el botón «Corregir» de #1 sigue en la lista tras la reversa', !!(btnDup1b && btnDup1b.__listeners.click && btnDup1b.__listeners.click.length));
  btnDup1b.__listeners.click.forEach(fn => fn({ target: btnDup1b }));
  check('segundo intento sobre #1: modal de alerta «Reversa ya existente» con #2, sin confirmación y sin crear nada',
    el('dialog-confirm').hidden === false &&
    el('dialog-confirm-title').textContent === 'Reversa ya existente' &&
    el('dialog-confirm-message').textContent === 'El movimiento #1 ya tiene una reversa registrada (#2).' &&
    el('dialog-confirm-ok').textContent === 'Entendido' &&
    el('dialog-confirm-ok').classList.contains('btn-danger') &&
    !el('dialog-confirm-ok').classList.contains('btn-primary') &&
    el('dialog-confirm-cancel').hidden === true &&
    stDup.movements.length === 2,
    JSON.stringify({ title: el('dialog-confirm-title').textContent, msg: el('dialog-confirm-message').textContent, ok: el('dialog-confirm-ok').textContent, n: stDup.movements.length }));
  click('dialog-confirm-ok');
  check('el modal de alerta se cierra con «Entendido» y deja overlay/body.modal-open limpios',
    el('dialog-confirm').hidden === true &&
    !el('modal-overlay').classList.contains('active') &&
    !documentStub.body.classList.contains('modal-open') &&
    stDup.movements.length === 2);

  console.log('\n===== ALERTAS-UI: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
