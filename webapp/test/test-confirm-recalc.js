/**
 * Test de confirmación de operación — recálculo y validación visual
 *
 * Ejecutar: node test/test-confirm-recalc.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log(`  ✓ ${name}`); passed++; } catch (e) { console.log(`  ✗ ${name}: ${e.message}`); failed++; } }
function assert(c, m) { if (!c) throw new Error(m || 'fail'); }
function assertClose(a, b, eps, msg) { if (Math.abs(a-b) > eps) throw new Error(`${msg}: expected ~${b}, got ${a}`); }

// --------------- Mock ---------------
const elems = new Map();
function mkEl(id) {
  const el = { id, value: '', hidden: false, dataset: {}, textContent: '', className: '', _html: '', handlers: {},
    selectedIndex: 0, options: [] };
  Object.defineProperty(el, 'innerHTML', { get: () => el._html, set: v => { el._html = String(v); } });
  el.addEventListener = function(t, f) { (el.handlers[t] = el.handlers[t] || []).push(f); };
  el.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  el.style = {}; el.setAttribute = el.getAttribute = el.click = el.focus = el.remove = el.reset = () => {};
  el.scrollIntoView = el.appendChild = () => {};
  el.querySelectorAll = () => [];
  return el;
}
const docStub = {
  readyState: 'complete',
  getElementById(id) { if (!elems.has(id)) elems.set(id, mkEl(id)); return elems.get(id); },
  querySelector(s) { const id = s.replace('#', ''); return elems.has(id) ? elems.get(id) : null; },
  querySelectorAll() { return []; },
  createElement(t) { return mkEl('dyn-' + t); },
  addEventListener() {}, body: mkEl('body'), visibilityState: 'visible'
};
const stor = () => { const m = new Map(); return {
  getItem: k => m.has(k) ? m.get(k) : null,
  setItem: (k, v) => m.set(k, String(v)),
  removeItem: k => m.delete(k), __m: m
}; };

const rates = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rates.json'), 'utf8'));
const engine = require('../assets/engine.js');
const sandbox = {
  console, document: docStub, window: { confirm: () => true, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
  globalThis: {}, URL: { createObjectURL: () => 'b' }, URLSearchParams, Blob: class {},
  FileReader: class { readAsText() { if (this.onload) this.onload(); } },
  sessionStorage: stor(), localStorage: stor(), TextEncoder, crypto, Intl,
  fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(rates)) }),
  Date, setTimeout, clearTimeout, JSON, Math, CTEngine: engine,
  setInterval: function () { return 0; } // sin auto-refresh de 60 s en el test (no mantiene vivo el event loop)
};
sandbox.globalThis = sandbox; sandbox.self = sandbox;

const ctx = vm.createContext(sandbox);
try {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8'), ctx, { filename: 'app.js' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'tasas.js'), 'utf8'), ctx, { filename: 'tasas.js' });
  console.log('  ✓ app.js + tasas.js loaded');
} catch (e) { console.log(`  ✗ load: ${e.message}`); process.exit(1); }

const CT = sandbox.CT;
const caseQuoteScenario = engine.caseQuoteScenario;

(async () => {
  // Esperar a que init() complete y CT.S.fx esté disponible
  const t0 = Date.now();
  while (!(CT.S && CT.S.rates && CT.S.ledger && CT.S.fx && CT.S.fx.unitsPerUsdCompra)) {
    if (Date.now() - t0 > 5000) { console.log('  ✗ timeout: FX no cargado'); process.exit(1); }
    await new Promise(r => setTimeout(r, 50));
  }

  const pairKey = 'VES/PEN';
  const pair = pairKey.split('/');
  const fxData = CT.S.fx;
  const settings = CT.S.ledger.settings;

  console.log('\n[Test] Cotización base (VES/PEN)');
  CT.S.pairKey = pairKey;
  CT.S.modo = { id: 'ba-fwd', dir: 'BA', _fwd: true, enabled: true };
  CT.S.scOriginMode = 'best';
  CT.S.scDestMode = 'best';

  function buildReq(deposit) {
    return { pair: pair.slice(), direction: 'BA', originMode: 'best', destMode: 'best', commissionPct: 0 };
  }

  let baseQuote;
  try {
    const req = buildReq(50); req.deposit = 50;
    baseQuote = caseQuoteScenario(settings, fxData, req);
  } catch (e) { baseQuote = { ok: false, error: e.message }; }

  console.log(`  base: ok=${baseQuote?.ok}, deposit=${baseQuote?.deposit}, delivered=${baseQuote?.delivered}, profit=${baseQuote?.profitUsd}`);

  function recalcDeposit(val) {
    const req = buildReq(val); req.deposit = val;
    try { return caseQuoteScenario(settings, fxData, req); }
    catch (e) { return { ok: false, error: e.message }; }
  }

  function recalcDelivered(val) {
    const req = buildReq(); req.target = val; req.reversed = true;
    try { return caseQuoteScenario(settings, fxData, req); }
    catch (e) { return { ok: false, error: e.message }; }
  }

  console.log('\n[Test] Cotización base');
  test('Cotización base es válida', () => {
    assert(baseQuote && baseQuote.ok, `Quote base no ok: ${baseQuote?.error || 'undefined'}`);
    assert(baseQuote.deposit > 0, `deposit=${baseQuote.deposit} debe > 0`);
    assert(baseQuote.delivered > 0, `delivered=${baseQuote.delivered} debe > 0`);
  });

  console.log('\n[Test] Recálculo al cambiar deposit');
  test('Cambiar deposit 50 → delivered > 0', () => {
    const rq = recalcDeposit(50);
    assert(rq && rq.ok, `deposit=50 no ok: ${rq?.error || 'null'}`);
    assertClose(rq.deposit, 50, 0.01, 'deposit');
    assert(rq.delivered > 0, `delivered=${rq.delivered} debe > 0`);
  });

  test('Cambiar deposit 100 → delivered ~doble', () => {
    const r50 = recalcDeposit(50);
    const r100 = recalcDeposit(100);
    assert(r50 && r50.ok && r100 && r100.ok, 'Ambos deben ok');
    const ratio = r100.delivered / r50.delivered;
    assertClose(ratio, 2.0, 0.05, `ratio ~2 (got ${ratio})`);
  });

  test('Cambiar deposit 25 → delivered ~mitad', () => {
    const r25 = recalcDeposit(25);
    const r50 = recalcDeposit(50);
    assert(r25 && r25.ok && r50 && r50.ok, 'Ambos deben ok');
    assertClose(r25.delivered, r50.delivered / 2, 0.5, '~mitad');
  });

  test('Deposit 0 → usa default (engine referencia amount)', () => {
    const rq = recalcDeposit(0);
    assert(rq && rq.ok, `deposit=0 usa default, ok=${rq.ok}`);
    assertClose(rq.deposit, 10, 0.5, 'deposit=0 usa referenceAmountUsd default=10');
  });

  test('Deposit negativo → usa default', () => {
    const rq = recalcDeposit(-10);
    assert(rq && rq.ok, `deposit=-10 usa default, ok=${rq.ok}`);
    assertClose(rq.deposit, 10, 0.5, 'deposit=-10 usa referenceAmountUsd default=10');
  });

  console.log('\n[Test] Recálculo al cambiar delivered');
  test('Cambiar delivered 14300 → deposit > 0', () => {
    const rq = recalcDelivered(14300);
    assert(rq && rq.ok, `delivered=14300 no ok: ${rq?.error || 'null'}`);
    assertClose(rq.delivered, 14300, 0.5, 'delivered');
    assert(rq.deposit > 0, `deposit=${rq.deposit} debe > 0`);
  });

  test('Cambiar delivered doble → deposit ~doble', () => {
    const r7150 = recalcDelivered(7150);
    const r14300 = recalcDelivered(14300);
    assert(r7150 && r7150.ok && r14300 && r14300.ok, 'Ambos deben ok');
    const ratio = r14300.deposit / r7150.deposit;
    assertClose(ratio, 2.0, 0.05, `ratio ~2 (got ${ratio})`);
  });

  test('Delivered 0 → usa default, deposit se recalcula', () => {
    const rq = recalcDelivered(0);
    assert(rq && rq.ok, `delivered=0 usa default, ok=${rq.ok}`);
    assert(rq.deposit > 0, `deposit=${rq.deposit} debe > 0`);
    assert(rq.delivered > 0, `delivered=${rq.delivered} debe > 0`);
  });

  test('Delivered negativo → usa default, deposit se recalcula', () => {
    const rq = recalcDelivered(-10);
    assert(rq && rq.ok, `delivered=-10 usa default, ok=${rq.ok}`);
    assert(rq.deposit > 0, `deposit=${rq.deposit} debe > 0`);
    assert(rq.delivered > 0, `delivered=${rq.delivered} debe > 0`);
  });

  console.log('\n[Test] Recálculo cruzado');
  test('deposit→delivered→deposit se ajusta', () => {
    const r1 = recalcDeposit(50);
    assert(r1 && r1.ok);
    const d1 = r1.delivered;
    const r2 = recalcDelivered(d1 + 1000);
    assert(r2 && r2.ok, `r2 ok: ${r2?.error}`);
    assertClose(r2.delivered, d1 + 1000, 0.5, 'delivered');
    assert(r2.deposit > 50, `deposit > 50, got ${r2.deposit}`);
  });

  test('delivered→deposit→delivered se ajusta', () => {
    const r1 = recalcDelivered(14300);
    assert(r1 && r1.ok);
    const d1 = r1.deposit;
    const r2 = recalcDeposit(d1 + 10);
    assert(r2 && r2.ok, `r2 ok: ${r2?.error}`);
    assertClose(r2.deposit, d1 + 10, 0.5, 'deposit');
    assert(r2.delivered > 14300, `delivered > 14300, got ${r2.delivered}`);
  });

  console.log('\n[Test] Propiedades financieras');
  test('ProfitUsd es finito', () => { assert(Number.isFinite(baseQuote.profitUsd), `profitUsd=${baseQuote.profitUsd}`); });
  test('Neto es finito', () => { assert(Number.isFinite(baseQuote.neto), `neto=${baseQuote.neto}`); });
  test('Diezmo >= 0', () => { assert(baseQuote.diezmo >= 0, `diezmo=${baseQuote.diezmo}`); });
  test('Tercero >= 0', () => { assert(baseQuote.tercero >= 0, `tercero=${baseQuote.tercero}`); });
  test('GrossUsd > 0', () => { assert(baseQuote.grossUsd > 0, `grossUsd=${baseQuote.grossUsd}`); });

  console.log('\n[Test] Color visual (simulado)');
  function rowClass(p, n) { return { pc: p >= 0 ? 'pos' : 'neg', nc: n >= 0 ? 'pos' : 'neg' }; }
  test('Profit pos → clase "pos"', () => { assert(rowClass(10,5).pc === 'pos'); });
  test('Profit neg → clase "neg"', () => { assert(rowClass(-5,-3).pc === 'neg'); });
  test('Neto pos → clase "pos"', () => { assert(rowClass(10,5).nc === 'pos'); });
  test('Neto neg → clase "neg"', () => { assert(rowClass(-5,-3).nc === 'neg'); });
  test('Profit 0 → clase "pos"', () => { assert(rowClass(0,0).pc === 'pos'); });

  console.log('\n[Test] Escenario de pérdida (CT.computeOperation)');
  test('Pérdida: plusvalía <= 0, neto < 0', () => {
    const loss = CT.computeOperation({
      sale: 30000, saleRate: 300,
      entry: 29000, entryRate: 300,
      tercero: true
    });
    assert(loss.ok, 'debe ok');
    assert(loss.plusvalia <= 0, `plusvalía=${loss.plusvalia} <= 0`);
    assert(loss.netoParaMi < 0, `netoParaMi=${loss.netoParaMi} < 0`);
  });

  console.log(`\n===== RESULTADO: ${passed}/${passed + failed} OK, ${failed} fallidas =====`);
  process.exit(failed ? 1 : 0);
})();
