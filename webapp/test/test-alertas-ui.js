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
/* En index.html el modal de alertas nace oculto; el stub no parsea atributos. */
documentStub.getElementById('dialog-alertas').hidden = true;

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
  confirm: () => true,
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
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;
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

  console.log('\n===== ALERTAS-UI: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
