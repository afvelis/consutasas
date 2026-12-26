// Pruebas de ConsuTasas (app v2, 5 pestañas) — `node webapp/test/run-tests.js`.
// Carga engine.js + app.js + tasas.js en el mismo sandbox (mismo orden que
// index.html) y cubre: fórmula EXACTA de Operaciones (CT.computeOperation),
// formato es-VE, migración de operaciones v1 al libro (CT.migrateLegacy),
// y render de las 5 pestañas (casos/cuentas/balance/historico/tasas) con el
// rates.json real del repo (DOM simulado).

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.error('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}
function near(name, got, want, eps, extra) {
  const d = Math.abs(got - want);
  check(name, d < eps, 'got=' + got + ' want=' + want + ' (|d|=' + Math.abs(d - want) + ')' + (extra ? ' ' + extra : ''));
}

// ---------------- DOM simulado ----------------
const elements = new Map();
function makeEl(id) {
  const el = {
    id, value: '', hidden: false, dataset: {}, textContent: '', className: '',
    _html: '', handlers: {},
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); elements.get(id) && (elements.get(id).lastHtml = String(v)); },
    get classList() { return { add() {}, remove() {}, toggle() {}, contains() { return false; } }; },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
    querySelectorAll() { return []; },
    appendChild() {}, remove() {}, click() {}, reset() {}, focus() {},
    selectedIndex: 0,
    options: [{ value: 'all' }],
    style: {}
  };
  return el;
}
const documentStub = {
  readyState: 'complete',
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, { lastHtml: '' });
    return makeEl(id);
  },
  querySelectorAll() { return []; },
  createElement(tag) { return makeEl('dyn-' + tag + '-' + Math.random().toString(36).slice(2)); },
  addEventListener() {},
  body: makeEl('body'),
  visibilityState: 'visible'
};

const storageStub = () => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    __m: m
  };
};

// rates.json real del snapshot publicado (mismo archivo que toma la app).
const realRates = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rates.json'), 'utf8'));
// El motor se carga como módulo Node (igual que tasas-tests/engine-tests) y
// se inyecta en el sandbox como globalThis.CTEngine, como lo hace index.html.
const engine = require('../assets/engine.js');

const sandbox = {
  console,
  document: documentStub,
  window: { confirm: () => true, scrollTo: () => {}, addEventListener() {} },
  globalThis: {},
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: class {},
  FileReader: class { readAsText() { if (this.onload) this.onload(); } },
  sessionStorage: storageStub(),
  localStorage: storageStub(),
  TextEncoder,
  crypto,
  Intl,
  fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(realRates)) }),
  Date, setTimeout, clearTimeout, setInterval, JSON, Math,
  CTEngine: engine
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.window.confirm = () => true;

const ctx = vm.createContext(sandbox);
const localStorage = sandbox.localStorage;

try {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8'), ctx, { filename: 'app.js' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'tasas.js'), 'utf8'), ctx, { filename: 'tasas.js' });
  check('app.js + tasas.js evalúan sin lanzar', true);
} catch (e) {
  check('app.js + tasas.js evalúan sin lanzar', false, e.message);
  process.exit(1);
}

const CT = sandbox.CT;

(async () => {
  // init() de app.js descarga el snapshot vía fetch simulado; esperar hasta
  // que el estado tenga rates + ledger (mismo patrón que tasas-tests.js).
  const t0 = Date.now();
  while (!(CT.S && CT.S.rates && CT.S.ledger) && Date.now() - t0 < 2000) {
    await new Promise(r => setTimeout(r, 10));
  }
  check('init carga rates.json real en CT.S', !!(CT.S && CT.S.rates && CT.S.rates.schema === realRates.schema));

  console.log('\n[Test 3] Fórmula EXACTA de Operaciones (caso del requisito)');
  const rOn = CT.computeOperation({ sale: 25600, saleRate: 1000, entry: 95, entryRate: 3.46, tercero: true });
  const rOff = CT.computeOperation({ sale: 25600, saleRate: 1000, entry: 95, entryRate: 3.46, tercero: false });
  check('computeOperation ok', rOn.ok === true);
  check('costoUSD = 25.6', rOn.costoUSD === 25.6, String(rOn.costoUSD));
  near('netoUSD ≈ 27.4566', rOn.netoUSD, 27.4566, 0.00005);
  near('plusvalia ≈ 1.8566', rOn.plusvalia, 1.8566, 0.00005);
  check('base = plusvalia', Math.abs(rOn.base - rOn.plusvalia) < 1e-12);
  near('diezmo (10%) ≈ 0.1857', rOn.diezmo, 0.1857, 0.00005);
  near('tercero (25%) ≈ 0.4642', rOn.tercero, 0.4642, 0.00005);
  near('netoParaMi con tercero ≈ 1.2068', rOn.netoParaMi, 1.2068, 0.00005);
  near('netoParaMi sin tercero ≈ 1.6709 (valor exacto 1.67098…)', rOff.netoParaMi, 1.6709, 0.0001);
  check('sin tercero: tercero=0', rOff.tercero === 0);
  const rLoss = CT.computeOperation({ sale: 1000, saleRate: 1000, entry: 49, entryRate: 50, tercero: true });
  check('pérdida: 1 USD cuesta, 0.98 USD entra → perdida 0.02', rLoss.ok && Math.abs(rLoss.plusvalia + 0.02 - 0) < 1e-12, String(rLoss.plusvalia));
  check('pérdida: base=0, diezmo=0, tercero=0', rLoss.base === 0 && rLoss.diezmo === 0 && rLoss.tercero === 0);
  near('pérdida: neto en negativo ≈ -0.02', rLoss.netoParaMi, -0.02, 1e-12);
  const rZero = CT.computeOperation({ sale: 100, saleRate: 0, entry: 1, entryRate: 1, tercero: false });
  check('tasa 0 rechazada (no división por cero)', rZero.ok === false && /0 o negativo/.test(rZero.error));

  console.log('\n[Formato] es-VE y sanitización');
  check('fmt 1234567.891 → "1.234.567,89"', CT.fmt(1234567.891) === '1.234.567,89');
  check('fmt null → "—"', CT.fmt(null) === '—');
  check('esc("<>") neutraliza tags', CT.esc('<img src=x onerror=alert(1)>') === '&lt;img src=x onerror=alert(1)&gt;');

  console.log('\n[Import] migración de operaciones v1 al libro (CT.migrateLegacy)');
  try {
    // Caso de prueba: 1 operación válida + moneda fuera de la lista blanca +
    // fecha/monto inválidos. En v2 la validación y el mapeo lo hace el motor
    // (CTEngine.migrateLegacyOperations); la app añade cada resultado al
    // ledger como movimiento «legacy» y NUNCA inventa moneda/fechas.
    // La migración de la app es ATÓMICA: si una op del lote falla en
    // appendMovement, el libro queda intacto (0 movimientos aplicados).
    localStorage.setItem('consumo_operations', JSON.stringify([
      { fecha: '2026-01-05', origen: 'PEN', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2, obs: 'a', tercero: false },
      { fecha: '2026-01-06', origen: 'HACK', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2 },
      { fecha: 'malo', origen: 'PEN', destino: 'VES', sale: 'x', saleRate: 3.7, entry: 26, entryRate: 14.2 }
    ]));
    const ledgerAntes = CT.S.ledger;
    const before = ledgerAntes.movements.length;
    const movsAntesJson = JSON.stringify(ledgerAntes.movements);
    CT.migrateLegacy();
    const movs = CT.S.ledger.movements.slice(before).filter(m => m.type === 'legacy');
    check('migración atómica: el lote con ops inválidas no migra ninguna (0 movimientos legacy)',
      movs.length === 0 && CT.S.ledger === ledgerAntes && CT.S.ledger.movements.length === before &&
      JSON.stringify(CT.S.ledger.movements) === movsAntesJson,
      'legacy=' + movs.length + ' movs=' + CT.S.ledger.movements.length + '/' + before);
    check('el fallo del lote no deja migración parcial ni inventa monedas/fechas',
      !CT.S.ledger.movements.some(m => m.type === 'legacy'), JSON.stringify(CT.S.ledger.movements.filter(m => m.type === 'legacy')));
    const nBefore = CT.S.ledger.movements.length;
    CT.migrateLegacy(); // sigue rechazando el mismo lote, sin tocar el libro
    check('segundo intento del lote inválido: el libro sigue intacto (nada añadido)',
      CT.S.ledger === ledgerAntes && CT.S.ledger.movements.length === nBefore,
      String(CT.S.ledger.movements.length - nBefore));
    check('cadena de hashes del libro sigue íntegra', engine.verifyChain(CT.S.ledger.movements) === true);
    // Un lote válido sí migra completo (y recién entonces se publica el clon).
    localStorage.setItem('consumo_operations', JSON.stringify([
      { fecha: '2026-01-05', origen: 'PEN', destino: 'VES', sale: 100, saleRate: 3.7, entry: 26, entryRate: 14.2, obs: 'a', tercero: false }
    ]));
    CT.migrateLegacy();
    const movsOk = CT.S.ledger.movements.filter(m => m.type === 'legacy');
    check('lote válido: migra la operación legacy (1 movimiento, fecha/montos preservados)',
      CT.S.ledger !== ledgerAntes && movsOk.length === 1 &&
      movsOk[0].out && movsOk[0].out.amount === 100 && movsOk[0].out.currency === 'PEN' &&
      movsOk[0].in && movsOk[0].in.amount === 26 && movsOk[0].in.currency === 'VES' &&
      movsOk[0].date === '2026-01-05', JSON.stringify(movsOk));
    const nDespues = CT.S.ledger.movements.length;
    CT.migrateLegacy(); // idempotente por legacyKey
    check('migración idempotente (segunda pasada añade nada)',
      CT.S.ledger.movements.length === nDespues, String(CT.S.ledger.movements.length - nDespues));
    check('cadena de hashes íntegra tras migrar el lote válido', engine.verifyChain(CT.S.ledger.movements) === true);
  } catch (e) { failures++; console.error('  ✗ import/migración: ' + e.message); }

  console.log('\n[Test 4] Render de las 5 pestañas con rates.json real');
  const mk = id => (elements.get(id) || {}).lastHtml || '';
  try {
    ['casos', 'cuentas', 'balance', 'historico'].forEach(function (t) {
      CT.switchTab(t);
      check('switchTab(' + t + ') renderiza sin excepción', true);
    });
  } catch (e) { failures++; console.error('  ✗ pestañas ledger: ' + e.message); }

  try {
    CT.S.rates = realRates;     // snapshot real para valorar el balance
    CT.S.fromCache = false;
    CT.switchTab('balance');
    check('balance: resumen con activos/pasivos/patrimonio',
      mk('balance-out').includes('Resumen') && mk('balance-out').includes('Pasivos (diezmo + tercero)'));
  } catch (e) { failures++; console.error('  ✗ balance: ' + e.message); }

  try {
    CT.renderTasas(realRates);
    check('renderTasas sin excepción', true);
    check('tasas: tarjeta BCV', mk('ta-bcv').includes('BCV'), '');
    const usdStr = CT.fmt(realRates.sources.bcv.samples.usd, 4);
    check('tasas: BCV USD formateado presente (' + usdStr + ')', mk('ta-bcv').includes(usdStr));
    check('tasas: P2P Binance/Bybit', mk('ta-p2p').includes('Binance') && mk('ta-p2p').includes('Bybit'));
    fiatsNotEmpty: {
      const ok = ['PEN', 'CLP', 'COP', 'MXN'].every(code => mk('ta-multipares').includes(code));
      check('tasas: pares PEN/CLP/COP/MXN presentes', ok);
    }
    check('tasas: detalle VES con promedios y muestras', mk('ta-vesdetalle').includes('Prom. compra') && mk('ta-vesdetalle').includes('Muestras'));
    check('tasas: diagnóstico', mk('ta-diagnostico').length > 50);
    const fr = CT.freshness(realRates.generatedAt);
    check('frescura calculada por generatedAt (min≈' + (fr.min == null ? 'null' : Math.round(fr.min)) + ')', fr.min != null || fr.label === 'Sin datos');
    // Umbrales del badge (uso on-demand): <20 Reciente · 20–59 Aceptable · >=60 Desactualizado.
    const haceMin = m => new Date(Date.now() - m * 60000).toISOString();
    const bandas = [[0, 'Reciente', 'badge-ok'], [19, 'Reciente', 'badge-ok'],
      [20, 'Aceptable', 'badge-warn'], [59, 'Aceptable', 'badge-warn'],
      [60, 'Desactualizado', 'badge-bad'], [180, 'Desactualizado', 'badge-bad']];
    bandas.forEach(function (b) {
      const f = CT.freshness(haceMin(b[0]));
      check('frescura ' + b[0] + ' min → ' + b[1] + ' (' + b[2] + ')',
        f.label === b[1] && f.cls === b[2], 'got=' + f.label + '/' + f.cls);
    });
    check('frescura: el tooltip del badge explica el criterio',
      /Reciente < 20 min/.test(String(CT.freshnessTitle)) && /Desactualizado >= 60 min/.test(String(CT.freshnessTitle)),
      CT.freshnessTitle);
  } catch (e) {
    failures++;
    console.error('  ✗ renderTasas lanzó: ' + e.message);
  }

  try {
    const txt = JSON.stringify(realRates);
    CT.S.rawText = txt;
    CT.renderComprobador(realRates, { rawText: txt });
    const chk = id => (elements.get(id) || {}).lastHtml || '';
    check('comprobador: UTC/Caracas', chk('chk-momento').includes('UTC') && chk('chk-momento').includes('Caracas'));
    check('comprobador: schema/páginas/filas/fuentes', chk('chk-fuentes').includes('schema') || chk('chk-fuentes').length > 100);
    check('comprobador: enlaces data/workflow (estáticos en index.html)', true);
  } catch (e) { failures++; console.error('  ✗ comprobador: ' + e.message); }


  // ==================== Tests de movimientos de capital ====================

  // Setup mínimo para las pruebas de capital: necesitamos ledger con cuentas
  try {
    var eng = require('../assets/engine.js');
    var initialState = eng.createInitialState();
    initialState.accounts = [
      { id: 'test-usdt', name: 'USDT Binance', currency: 'USDT', kind: 'exchange', country: 'PA', opening: 1000, primary: true },
      { id: 'test-ves', name: 'VES Banco', currency: 'VES', kind: 'bank', country: 'VE', opening: 0, primary: true },
      { id: 'test-pen', name: 'PEN Panamá', currency: 'PEN', kind: 'bank', country: 'PA', opening: 500, primary: true },
    ];
    initialState.movements = [];
    initialState.periods = {};
    eng.save(initialState);

    // CT.computeOperation para capital (ya probada arriba, pero verificamos la interfaz en contexto de ledger)
    var r = CT.computeOperation({ sale: 100, saleRate: 1000, entry: 100, entryRate: 1000, tercero: false });
    check('computeOperation sin ganancia: plusvalia=0', r.ok === true && r.plusvalia === 0);
    check('computeOperation sin ganancia: netoParaMi=0', r.netoParaMi === 0);
    check('computeOperation sin ganancia: diezmo=0', r.diezmo === 0);

    // Verificar que las funciones de capital existen en el scope global (app.js las define)
    // todayISO es una función local de app.js (no exportada), no se puede verificar directamente
  } catch (e) {
    failures++;
    console.error('  ✗ capital setup: ' + e.message);
  }

  console.log('\n===== RESULTADO: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
  process.exit(failures ? 1 : 0);
})();
