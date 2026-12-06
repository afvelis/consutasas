/**
 * Test de cálculos de Casos con valores esperados fijos.
 * 
 * Ejecutar: node webapp/test/test-casos-calculos.js
 * 
 * Fixture: VES(300/280), PEN(4/3.5), USD(1/1), COP(4200/4000), EUR(1.08/1.05)
 * Settings: commissionDefault=0.07, diezmo=0.1, tercero=0.25, zelleMargin=0.07
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const engine = require(path.join(__dirname, '../assets/engine.js'));

var passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + e.message); failed++; }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ==================== FIXTURE DE RATES ====================
var FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: new Date().toISOString(),
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 300, venta: 280 },
    PEN: { code: 'PEN', status: 'ok', compra: 4, venta: 3.5 },
    USD: { code: 'USD', status: 'ok', compra: 1, venta: 1 },
    COP: { code: 'COP', status: 'ok', compra: 4200, venta: 4000 },
    EUR: { code: 'EUR', status: 'ok', compra: 1.08, venta: 1.05 }
  },
  eurRef: { usd: 1, ves: 300, fixture: true, source: 'fixture', date: '2026-01-01' }
};

var fx = engine.buildFx(FIXTURE);
var settings = { version: '2.0.0', commissionDefault: 0.07, diezmo: 0.1, tercero: 0.25, zelleMargin: 0.07 };

// ==================== DOM simulado para app.js ====================
function makeEl(id) {
  var el = {
    id: id, value: '', hidden: false, dataset: {}, textContent: '', className: '',
    _html: '', handlers: {}, selectedIndex: 0, options: [], files: []
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function() { return this._html; },
    set: function(v) { this._html = String(v); }
  });
  el.addEventListener = function(t, f) { (el.handlers[t] = el.handlers[t] || []).push(f); };
  el.classList = { add: function() {}, remove: function() {}, toggle: function() {}, contains: function() { return false; } };
  el.style = {};
  el.setAttribute = el.getAttribute = el.click = el.focus = el.remove = el.reset = function() {};
  el.scrollIntoView = el.appendChild = el.querySelectorAll = function() { return []; };
  return el;
}

var docStub = {
  readyState: 'complete',
  getElementById: function(id) { return makeEl(id); },
  querySelector: function(s) { return null; },
  querySelectorAll: function() { return []; },
  createElement: function(t) { return makeEl('dyn-' + t); },
  addEventListener: function() {},
  body: makeEl('body'),
  visibilityState: 'visible'
};

var storageStub = function() {
  var m = new Map();
  return {
    getItem: function(k) { return m.has(k) ? m.get(k) : null; },
    setItem: function(k, v) { m.set(k, String(v)); },
    removeItem: function(k) { m.delete(k); },
    __m: m
  };
};

// ==================== Cargar app.js con sandbox ====================
var sandbox = {
  console: console,
  document: docStub,
  window: { confirm: function() { return true; }, scrollTo: function() {}, addEventListener: function() {}, removeEventListener: function() {} },
  globalThis: {},
  URL: { createObjectURL: function() { return 'b'; } },
  URLSearchParams: URLSearchParams,
  Blob: class {},
  FileReader: class { readAsText() { if (this.onload) this.onload(); } },
  sessionStorage: storageStub(),
  localStorage: storageStub(),
  TextEncoder: TextEncoder,
  crypto: crypto,
  Intl: Intl,
  fetch: function() { return Promise.resolve({ ok: true, status: 200, text: function() { return Promise.resolve(JSON.stringify(FIXTURE)); } }); },
  Date: Date,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  setInterval: function () { return 0; },
  JSON: JSON,
  Math: Math,
  CTEngine: engine
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

var ctx = vm.createContext(sandbox);

console.log('');
console.log('='.repeat(70));
console.log('  TEST: Cálculos de Casos con valores esperados fijos');
console.log('='.repeat(70));
console.log('');
console.log('[Fixture rates]: VES(300/280) PEN(4/3.5) USD(1/1) COP(4200/4000) EUR(1.08/1.05)');
console.log('[Fixture eurRef]: usd=1 ves=300');
console.log('');

try {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8'), ctx, { filename: 'app.js' });
  console.log('  ✓ app.js loaded');
} catch (e) {
  console.log('  ✗ app.js no carga: ' + e.message);
  process.exit(1);
}

// Esperar a que init() complete
async function waitForInit() {
  var t0 = Date.now();
  while (!sandbox.CT.S || !sandbox.CT.S.fx) {
    if (Date.now() - t0 > 5000) { console.log('  ✗ timeout: FX no cargado'); process.exit(1); }
    await new Promise(function(r) { setTimeout(r, 50); });
  }
}

// Salvaguarda: nunca colgar el CI
setTimeout(function () {
  console.log('\n✗ TIMEOUT global: el test no terminó en 20s');
  process.exit(1);
}, 20000).unref();

waitForInit().then(function() {
  var CT = sandbox.CT;
  var fxData = CT.S.fx;
  var ledgerSettings = CT.S.ledger.settings;

  console.log('[CT.S.fx] loaded, pairs: ' + Object.keys(fxData.unitsPerUsdCompra || {}).join(', '));
  
  // ============================================================
  // Test A: VES/PEN Forward — 1000 VES → X PEN
  // ============================================================

  console.log('');
  console.log('[Test A] VES/PEN — Forward (deposit=1000, delivered calculado)');

  var reqA = {
    pair: ['VES', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    deposit: 1000,
    commissionPct: 0
  };

  var qA = engine.caseQuoteScenario(ledgerSettings, fxData, reqA);

  if (qA && qA.ok) {
    console.log('  deposit=1000 VES → delivered=' + qA.delivered.toFixed(4) + ' PEN');
    console.log('  effectiveRate=' + qA.rateInfo?.effectiveRate + ' | grossUsd=' + qA.grossUsd);
    console.log('  profitUsd=' + qA.profitUsd + ' | neto=' + qA.neto);
    
    test('VES/PEN fwd: ok', function() { assert(qA.ok, 'not ok'); });
    test('VES/PEN fwd: deposit=1000', function() { assert(qA.deposit === 1000, 'deposit=' + qA.deposit); });
    test('VES/PEN fwd: delivered > 0', function() { assert(qA.delivered > 0, 'delivered=' + qA.delivered); });
    test('VES/PEN fwd: delivered es ~11.67 PEN', function() { assertClose(qA.delivered, 11.67, 0.01); });
    test('VES/PEN fwd: grossUsd=1000/300≈3.3333', function() { assertClose(qA.grossUsd, 1000/300, 0.001); });
  } else {
    console.log('  ✗ Quote no ok: ' + (qA?.error || 'error'));
    test('VES/PEN fwd: ok', false, qA?.error);
  }

  // ============================================================
  // Test B: VES/PEN Reversed — target=100 PEN → X VES
  // ============================================================

  console.log('');
  console.log('[Test B] VES/PEN — Reversed (target=100 PEN, deposit calculado)');

  var reqB = {
    pair: ['VES', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    target: 100,
    reversed: true,
    commissionPct: 0
  };

  var qB = engine.caseQuoteScenario(ledgerSettings, fxData, reqB);

  if (qB && qB.ok) {
    console.log('  target=100 PEN → deposit=' + qB.deposit.toFixed(2) + ' VES');
    console.log('  delivered=' + qB.delivered + ' PEN');
    
    test('VES/PEN rev: ok', function() { assert(qB.ok, 'not ok'); });
    test('VES/PEN rev: delivered=100', function() { assert(qB.delivered === 100, 'delivered=' + qB.delivered); });
    test('VES/PEN rev: deposit > 0', function() { assert(qB.deposit > 0, 'deposit=' + qB.deposit); });
    test('VES/PEN rev: deposit ~8571.43', function() { assertClose(qB.deposit, 8571.43, 0.5); });
  } else {
    test('VES/PEN rev: ok', false, qB?.error);
  }

  // ============================================================
  // Test C: USD/COP — Commission 7%
  // ============================================================

  console.log('');
  console.log('[Test C] USD/COP — con commission 7%');

  var reqC = {
    pair: ['USD', 'COP'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    deposit: 500,
    commissionPct: 0.07
  };

  var qC = engine.caseQuoteScenario(ledgerSettings, fxData, reqC);

  if (qC && qC.ok) {
    console.log('  deposit=500 USD → delivered=' + qC.delivered + ' COP');
    console.log('  commission=0.07 | grossUsd=500 | neto=' + qC.neto);
    
    test('USD/COP com: ok', function() { assert(qC.ok, 'not ok'); });
    test('USD/COP com: deposit=500', function() { assert(qC.deposit === 500, 'deposit=' + qC.deposit); });
    test('USD/COP com: commission=0.07', function() { assert(qC.commission === 0.07, 'commission=' + qC.commission); });
    test('USD/COP com: delivered > 0', function() { assert(qC.delivered > 0, 'delivered=' + qC.delivered); });
    // Verificar: COP venta=4000 → 500*4000 = 2,000,000 → -7% = 1,860,000
    test('USD/COP com: delivered=1,860,000 (aprox)', function() { assertClose(qC.delivered, 1860000, 100); });
  } else {
    test('USD/COP com: ok', false, qC?.error);
  }

  // ============================================================
  // Test D: VES/PEN — Comisión 0 vs 5%
  // ============================================================

  console.log('');
  console.log('[Test D] VES/PEN — Comisión afecta delivered');

  if (qA && qA.ok) {
    var reqD = {
      pair: ['VES', 'PEN'],
      direction: 'AB',
      originMode: 'best',
      destMode: 'best',
      deposit: 1000,
      commissionPct: 0.05  // 5%
    };

    var qD = engine.caseQuoteScenario(ledgerSettings, fxData, reqD);
    if (qD && qD.ok) {
      console.log('  sin com: ' + qA.delivered.toFixed(4) + ' PEN');
      console.log('  com 5%:  ' + qD.delivered.toFixed(4) + ' PEN');
      
      test('VES/PEN 5% com: ok', function() { assert(qD.ok, 'not ok'); });
      test('VES/PEN 5% com: delivered > 0', function() { assert(qD.delivered > 0, 'delivered=' + qD.delivered); });
      test('VES/PEN 5%: delivered sin com > delivered con com', function() { assert(qA.delivered > qD.delivered, qA.delivered + ' > ' + qD.delivered); });
    } else {
      test('VES/PEN 5% com: ok', false, qD?.error);
    }
  }

  // ============================================================
  // Test E: Modos (max/best/average/min)
  // ============================================================

  console.log('');
  console.log('[Test E] Modos de cotización (max/best/average/min)');

  var modes = ['max', 'best', 'average', 'min'];
  var deliveredByMode = {};

  modes.forEach(function(mode) {
    var reqE = {
      pair: ['VES', 'PEN'],
      direction: 'AB',
      originMode: mode,
      destMode: mode,
      deposit: 1000,
      commissionPct: 0
    };
    
    var qE = engine.caseQuoteScenario(ledgerSettings, fxData, reqE);
    if (qE && qE.ok) {
      console.log('  ' + mode + ': delivered=' + qE.delivered.toFixed(4) + ' PEN');
      test('VES/PEN ' + mode + ': ok', function() { assert(qE.ok, 'not ok'); });
      deliveredByMode[mode] = qE.delivered;
    } else {
      test('VES/PEN ' + mode + ': ok', false, qE?.error);
    }
  });

  // Verificar orden de modos: best >= average
  if (deliveredByMode.best !== undefined && deliveredByMode.average !== undefined) {
    test('VES/PEN best >= average', function() {
      assert(deliveredByMode.best >= deliveredByMode.average, 
        'best=' + deliveredByMode.best + ' < average=' + deliveredByMode.average);
    });
  }

  // ============================================================
  // Test F: Tasa manual por lado (origen=250, destino=5)
  // ============================================================

  console.log('');
  console.log('[Test F] Tasa manual origen=250, manual destino=5');

  var reqF = {
    pair: ['VES', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    originManualRate: 250,  // manual override para origen (VES)
    destManualRate: 5,      // manual override para destino (PEN)
    deposit: 1000,
    commissionPct: 0
  };

  var qF = engine.caseQuoteScenario(ledgerSettings, fxData, reqF);

  if (qF && qF.ok) {
    console.log('  deposit=1000 VES → delivered=' + qF.delivered.toFixed(4) + ' PEN');
    console.log('  originManualRate=' + qF.rateInfo?.originManualRate);
    console.log('  destManualRate=' + qF.rateInfo?.destManualRate);
    
    test('VES/PEN manual: ok', function() { assert(qF.ok, 'not ok'); });
    test('VES/PEN manual: delivered=20 (1000/250*5=20)', function() { assert(qF.delivered === 20, 'delivered=' + qF.delivered); });
    test('VES/PEN manual: rateInfo.originManualRate=250', function() { assert(qF.rateInfo?.originManualRate === 250, 'got ' + qF.rateInfo?.originManualRate); });
    test('VES/PEN manual: rateInfo.destManualRate=5', function() { assert(qF.rateInfo?.destManualRate === 5, 'got ' + qF.rateInfo?.destManualRate); });
  } else {
    test('VES/PEN manual: ok', false, qF?.error);
  }

  // ============================================================
  // Test G: Propiedades del quote (profit, diezmo, tercero)
  // ============================================================

  console.log('');
  console.log('[Test G] Propiedades del quote');

  if (qA && qA.ok) {
    console.log('  grossUsd=' + qA.grossUsd + ' | profitUsd=' + qA.profitUsd + ' | neto=' + qA.neto);
    console.log('  diezmo=' + qA.diezmo + ' | tercero=' + qA.tercero);
    
    test('grossUsd > 0', function() { assert(qA.grossUsd > 0, 'grossUsd=' + qA.grossUsd); });
    test('profitUsd es número', function() { assert(typeof qA.profitUsd === 'number', 'not a number'); });
    test('neto es número', function() { assert(typeof qA.neto === 'number', 'not a number'); });
    test('diezmo >= 0', function() { assert(qA.diezmo >= 0, 'diezmo=' + qA.diezmo); });
    test('tercero >= 0', function() { assert(qA.tercero >= 0, 'tercero=' + qA.tercero); });
  }

  // ============================================================
  // Test H: Escenario de pérdida (computeOperation)
  // ============================================================

  console.log('');
  console.log('[Test H] Escenario de pérdida (computeOperation)');

  if (CT && CT.computeOperation) {
    var loss = CT.computeOperation({
      sale: 300,      // entregué 300 VES
      saleRate: 300,  // tasa de venta = 300 → 300/300 = 1 USD costo
      entry: 250,     // recibo 250 VES  
      entryRate: 280, // tasa de compra = 280 → 250/280 = 0.8929 USD neto
      tercero: true
    });

    console.log('  plusvalia=' + loss.plusvalia.toFixed(6) + ' | netoParaMi=' + loss.netoParaMi.toFixed(6));
    console.log('  costoUSD=' + loss.costoUSD.toFixed(4) + ' | netoUSD=' + loss.netoUSD.toFixed(4));

    test('pérdida: plusvalía < 0', function() {
      assert(loss.plusvalia < 0, 'plusvalía=' + loss.plusvalia + ' debe < 0');
    });

    test('pérdida: neto para mí < 0', function() {
      assert(loss.netoParaMi < 0, 'netoParaMi=' + loss.netoParaMi + ' debe < 0');
    });

    test('pérdida: costoUSD > netoUSD', function() {
      assert(loss.costoUSD > loss.netoUSD, 'costo=' + loss.costoUSD + ' neto=' + loss.netoUSD);
    });

    test('pérdida: plusvalía ~ -0.1071', function() {
      assertClose(loss.plusvalia, -0.1071428571428571, 0.001);
    });
  } else {
    console.log('  ✗ computeOperation no disponible');
    test('computeOperation disponible', false, 'no se pudo cargar');
  }

  // ============================================================
  // Test I: Validación de inputs (0, negativo)
  // ============================================================

  console.log('');
  console.log('[Test I] Validación de inputs (0, negativo)');

  var reqI1 = {
    pair: ['VES', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    deposit: 0,
    commissionPct: 0
  };

  var qI1 = engine.caseQuoteScenario(ledgerSettings, fxData, reqI1);
  if (qI1 && qI1.ok) {
    console.log('  deposit=0 → deposit=' + qI1.deposit + ' (usa default=10)');
    test('deposit=0: usa default 10', function() { assertClose(qI1.deposit, 10, 0.5, 'got ' + qI1.deposit); });
  } else {
    test('deposit=0: ok', qI1?.ok, qI1?.error);
  }

  var reqI2 = {
    pair: ['VES', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    deposit: -100,
    commissionPct: 0
  };

  var qI2 = engine.caseQuoteScenario(ledgerSettings, fxData, reqI2);
  if (qI2 && qI2.ok) {
    console.log('  deposit=-100 → deposit=' + qI2.deposit + ' (usa default=10)');
    test('deposit=-100: usa default 10', function() { assertClose(qI2.deposit, 10, 0.5, 'got ' + qI2.deposit); });
  } else {
    test('deposit=-100: ok', qI2?.ok, qI2?.error);
  }

  // ============================================================
  // Test J: EUR/PEN — Referencial (EUR → PEN, con eurRef=300)
  // ============================================================

  console.log('');
  console.log('[Test J] EUR/PEN — Referencial (EUR/USD=1, USD/PEN=0.25)');

  var reqJ = {
    pair: ['EUR', 'PEN'],
    direction: 'AB',
    originMode: 'best',
    destMode: 'best',
    deposit: 100,
    commissionPct: 0
  };

  var qJ = engine.caseQuoteScenario(ledgerSettings, fxData, reqJ);

  if (qJ && qJ.ok) {
    console.log('  deposit=100 EUR → delivered=' + qJ.delivered.toFixed(4) + ' PEN');
    console.log('  referencial=' + qJ.referencial);
    console.log('  effectiveRate=' + qJ.rateInfo?.effectiveRate);
    
    test('EUR/PEN: ok', function() { assert(qJ.ok, 'not ok'); });
    test('EUR/PEN: deposit=100', function() { assert(qJ.deposit === 100, 'deposit=' + qJ.deposit); });
    test('EUR/PEN: delivered > 0', function() { assert(qJ.delivered > 0, 'delivered=' + qJ.delivered); });
    test('EUR/PEN: referencial=true', function() { assert(qJ.referencial === true, 'referencial=' + qJ.referencial); });
  } else {
    test('EUR/PEN: ok', false, qJ?.error);
  }

  // ============================================================
  // Reporte
  // ============================================================

  console.log('');
  console.log('===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
  if (failed > 0) {
    console.log('');
    console.log('⚠️  Tests fallidos. Revisar arriba.');
  }
  process.exit(failed > 0 ? 1 : 0);

  function assertClose(a, b, eps, msg) {
    if (Math.abs(a - b) > eps) throw new Error((msg || '') + ': expected ~' + b + ', got ' + a);
  }

}).catch(function(e) {
  console.log('  ✗ Error async: ' + e.message);
  process.exit(1);
});
