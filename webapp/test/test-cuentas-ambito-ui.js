/* Pruebas de UI de la tarjeta de cuenta y el reparto de ÁMBITO (negocio / personal /
 * sin clasificar) — `node webapp/test/test-cuentas-ambito-ui.js`.
 *
 * `renderCuentas` pinta la línea «Sin clasificar» cuando el cubo `sinMarca` de la
 * cuenta es distinto de cero, con el SIGNO visible: un `sinMarca` negativo (salida sin
 * marca) también se muestra, en rojo (clase `neg`), igual que un ámbito negativo.
 * Antes solo se pintaba si `sinMarca > 0`, así que una salida sin marca desaparecía de
 * la tarjeta aunque el saldo de la cuenta la reflejara.
 *
 * Se cubre, con DOM simulado y el motor real:
 *   1. premisa del fixture: 50 USD marcados negocio + salida de 50 USD SIN marca →
 *      units 0, negocio 50, personal 0, sinMarca −50 (el saldo nativo queda en 0);
 *   2. la tarjeta pinta «Sin clasificar» con el importe negativo y la clase `neg`;
 *   3. con `sinMarca` positivo (+50) la línea se pinta como antes, sin `neg` ni signo;
 *   4. sin movimientos (sinMarca 0) la línea «Sin clasificar» no aparece.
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
async function until(fn, ms) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > (ms || 5000)) return false;
    await new Promise(r => setTimeout(r, 10));
  }
  return true;
}

/* Fixture FICTICIO (fixture:true) con tasas publicadas para todas las monedas. */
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

/* ---------- DOM simulado ---------- */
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
  console.error('\n===== CUENTAS-AMBITO-UI: 0/1 OK, 1 fallida =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;

(async () => {
  check('CT queda expuesto', !!CT && typeof CT.renderCuentas === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  /* ============ [1] sinMarca negativo visible y en rojo ============ */
  console.log('\n[1] Tarjeta de cuenta con sinMarca negativo (−50): línea visible con clase neg');
  const stNeg = engine.createInitialState();
  engine.appendMovement(stNeg, {
    date: '2026-01-10', type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 50, rateAt: 1 },
    meta: { ambito: 'negocio' }
  });
  engine.appendMovement(stNeg, {
    date: '2026-01-11', type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: 50, rateAt: 1 },
    meta: {}
  });
  const ambNeg = engine.ambitoPorCuenta(stNeg).zelle;
  check('premisa: units 0, negocio 50, personal 0 y sinMarca −50',
    ambNeg.units === 0 && ambNeg.negocio === 50 && ambNeg.personal === 0 && ambNeg.sinMarca === -50,
    JSON.stringify(ambNeg));
  check('premisa: el saldo nativo de Zelle queda en 0 (50 entra, 50 sale)',
    engine.accountBalance(stNeg, 'zelle').native === 0, String(engine.accountBalance(stNeg, 'zelle').native));

  CT.S.ledger = stNeg;
  CT.renderCuentas();
  const htmlNeg = el('cuentas-lista').innerHTML;
  const lineaNeg = '<div class="rowline"><span class="name muted">Sin clasificar</span>' +
    '<span class="val num neg">' + CT.esc(CT.fmtMoney(-50, 'USD')) + '</span></div>';
  check('la tarjeta pinta «Sin clasificar» con el importe negativo en clase neg',
    htmlNeg.indexOf(lineaNeg) >= 0,
    'esperado=' + JSON.stringify(lineaNeg) + ' html=' + htmlNeg.slice(0, 500));
  check('el importe negativo conserva el signo (fmtMoney −50 USD)',
    CT.fmtMoney(-50, 'USD').indexOf('-') >= 0, CT.fmtMoney(-50, 'USD'));

  /* ============ [2] sinMarca positivo: igual que antes, sin neg ============ */
  console.log('\n[2] Tarjeta de cuenta con sinMarca positivo (+50): línea sin clase neg');
  const stPos = engine.createInitialState();
  engine.appendMovement(stPos, {
    date: '2026-01-10', type: 'contribution',
    in: { account: 'zelle', currency: 'USD', amount: 50, rateAt: 1 },
    meta: {}
  });
  const ambPos = engine.ambitoPorCuenta(stPos).zelle;
  check('premisa positiva: units 50 y sinMarca +50', ambPos.units === 50 && ambPos.sinMarca === 50,
    JSON.stringify(ambPos));

  CT.S.ledger = stPos;
  CT.renderCuentas();
  const htmlPos = el('cuentas-lista').innerHTML;
  const lineaPos = '<div class="rowline"><span class="name muted">Sin clasificar</span>' +
    '<span class="val num">' + CT.esc(CT.fmtMoney(50, 'USD')) + '</span></div>';
  check('con sinMarca positivo la línea se pinta como antes (val num sin neg)',
    htmlPos.indexOf(lineaPos) >= 0 &&
    htmlPos.indexOf('Sin clasificar</span><span class="val num neg">') < 0,
    htmlPos.slice(0, 500));

  /* ============ [3] sinMarca 0: no aparece la línea ============ */
  console.log('\n[3] Cuenta sin movimientos (sinMarca 0): no se pinta «Sin clasificar»');
  CT.S.ledger = engine.createInitialState();
  CT.renderCuentas();
  const htmlCero = el('cuentas-lista').innerHTML;
  check('sin movimientos: la tarjeta no muestra la línea «Sin clasificar»',
    htmlCero.indexOf('Sin clasificar') < 0, htmlCero.slice(0, 300));

  console.log('\n===== CUENTAS-AMBITO-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('error no esperado:', e);
  process.exit(1);
});
