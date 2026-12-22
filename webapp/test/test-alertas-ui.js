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
  check('toast confirma la reversa', /Reversa de #1 registrada/.test(toastText()), toastText());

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

  CT.executeConversionSuggestion(sug);
  click('dialog-confirm-ok');
  check('Confirmar ejecuta la acción de la conversión y cierra el modal',
    el('dialog-confirm').hidden === true &&
    /Conversión registrada|No se pudo registrar la conversión/.test(toastText()), toastText());
  check('el confirm() nativo nunca se llamó en toda la suite', confirmCalls === 0);

  console.log('\n===== ALERTAS-UI: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
