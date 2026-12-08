/**
 * Test del MOTOR de «importes fijos» (§9: ancla + variable editada).
 *
 * Ejecutar: node webapp/test/test-casos-importes-fijos.js
 *
 * Regla: el usuario fija la VARIABLE (la entrega en forward) y el sistema
 * calcula la plusvalía con los DOS importes tal cual, sin recotizar el ancla:
 *   USDT_BRUTO    = DEPÓSITO / Rin
 *   USDT_NETO     = ENTREGA  / Rout
 *   PLUSVALÍA     = round2(USDT_BRUTO − USDT_NETO)
 *   BASE          = max(PLUSVALÍA, 0)
 *   TERCERO       = terceroOn ? round2(BASE × 0,25) : 0
 *   DIEZMO        = round3((BASE − TERCERO) × 0,10)
 *   NETO          = round3(PLUSVALÍA − DIEZMO − TERCERO)
 *   TASA_EFECTIVA = ENTREGA / DEPÓSITO          (sin redondear)
 *   COMISIÓN_USD  = USDT_BRUTO × c              (crudo)
 *   RETENIDO_USD  = PLUSVALÍA − COMISIÓN_USD    (crudo)
 *
 * Fixture: VES(1070/1070), COP(3500/3500), USD(1/1), eurRef.usd = 1.1.
 * Caso de control: VES→COP (dirección BA), depósito 100.000 COP, Rin 3500,
 * Rout 1070, comisión 8%.
 */
'use strict';

const path = require('path');
const engine = require(path.join(__dirname, '../assets/engine.js'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + e.message); failed++; }
}
function assert(c, m) { if (!c) throw new Error(m || 'fail'); }
function assertClose(a, b, eps, msg) {
  if (typeof a !== 'number' || !isFinite(a)) throw new Error(msg + ': no numérico (' + a + ')');
  if (Math.abs(a - b) > eps) throw new Error(msg + ': esperado ~' + b + ', obtenido ' + a);
}

// ==================== FIXTURE ====================
const FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-01T00:00:00Z',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1070, venta: 1070 },
    COP: { code: 'COP', status: 'ok', compra: 3500, venta: 3500 },
    USD: { code: 'USD', status: 'ok', compra: 1, venta: 1 }
  },
  eurRef: { usd: 1.1, fixture: true, source: 'fixture', date: '2026-01-01' }
};

const fx = engine.buildFx(FIXTURE);
const settings = engine.defaultSettings();

// Rin = compra del origen (COP), Rout = venta del destino (VES).
const RIN = 3500, ROUT = 1070, COMM = 0.08, DEPOSIT = 100000;

function round2(x) { return Math.round(x * 100) / 100; }
function round3(x) { return Math.round(x * 1000) / 1000; }

/* Valores esperados calculados con la fórmula del encabezado (independiente del
 * motor): si el motor difiere, el assert falla y se reporta la discrepancia. */
function expectedByFormula(deposit, delivered, rin, rout, comm, terceroOn) {
  const grossUsd = deposit / rin;
  const netUsd = delivered / rout;
  const profit = round2(grossUsd - netUsd);
  const base = Math.max(profit, 0);
  const tercero = terceroOn ? round2(base * 0.25) : 0;
  const diezmo = round3((base - tercero) * 0.10);
  const commissionUsd = grossUsd * comm;
  return {
    grossUsd: grossUsd, profit: profit, base: base, tercero: tercero, diezmo: diezmo,
    neto: round3(profit - diezmo - tercero),
    effectiveRate: delivered / deposit,
    commissionUsd: commissionUsd,
    retainedUsd: profit - commissionUsd
  };
}

function baseReq(deliveredFixed) {
  const req = {
    pair: ['VES', 'COP'], direction: 'BA', deposit: DEPOSIT,
    originMode: 'best', destMode: 'best',
    originManualRate: RIN, destManualRate: ROUT,
    commissionPct: COMM
  };
  if (deliveredFixed !== undefined) req.deliveredFixed = deliveredFixed;
  return req;
}

// ==================== [1-5] Camino nuevo: entrega fijada ====================
console.log('');
console.log('='.repeat(70));
console.log('  TEST: MOTOR importes fijos (§9 ancla + variable)');
console.log('='.repeat(70));
console.log('[Fixture] VES(1070/1070) COP(3500/3500) USD(1/1) eurRef.usd=1.1');
console.log('[Caso] VES→COP (BA): depósito 100.000 COP, Rin 3500, Rout 1070, comisión 8%');
console.log('');

console.log('[1] Entrega editada 28.000: depósito intacto, plusvalía 2,4');

const q1 = engine.caseQuoteScenario(settings, fx, baseReq(28000));
const e1 = expectedByFormula(DEPOSIT, 28000, RIN, ROUT, COMM, true);

test('ok y kind scenario', () => assert(q1.ok === true && q1.kind === 'scenario', 'quote inválido: ' + q1.error));
test('depósito NO se recotiza (100000)', () => assert(q1.deposit === 100000, 'deposit=' + q1.deposit));
test('entrega tal cual (28000, sin round2)', () => assert(q1.delivered === 28000, 'delivered=' + q1.delivered));
test('fixedAmounts = true', () => assert(q1.fixedAmounts === true, 'fixedAmounts=' + q1.fixedAmounts));
test('profitUsd 2.4', () => assert(q1.profitUsd === 2.4, 'profitUsd=' + q1.profitUsd));
test('base 2.4', () => assert(q1.base === 2.4, 'base=' + q1.base));
test('tercero 0.6', () => assert(q1.tercero === 0.6, 'tercero=' + q1.tercero));
test('diezmo 0.18', () => assert(q1.diezmo === 0.18, 'diezmo=' + q1.diezmo));
test('neto 1.62', () => assert(q1.neto === 1.62, 'neto=' + q1.neto));
test('effectiveRate 0.28', () => assertClose(q1.rateInfo.effectiveRate, 0.28, 1e-12, 'effectiveRate'));
test('quotedRate 1070/3500 sin redondear', () => assertClose(q1.rateInfo.quotedRate, 1070 / 3500, 1e-12, 'quotedRate'));
test('commissionUsd ≈ 2.285714 (crudo)', () => assertClose(q1.commissionUsd, 2.2857142857142856, 1e-9, 'commissionUsd'));
test('retainedUsd ≈ 0.114286 (crudo)', () => assertClose(q1.retainedUsd, 0.11428571428571432, 1e-9, 'retainedUsd'));
test('scenario: ancla deposit + variableEditada', () =>
  assert(q1.scenario.ancla === 'deposit' && q1.scenario.variableEditada === true,
    'scenario=' + JSON.stringify(q1.scenario)));
test('coincide con la fórmula del encabezado', () => {
  assert(q1.profitUsd === e1.profit, 'profit ' + q1.profitUsd + ' ≠ ' + e1.profit);
  assert(q1.base === e1.base, 'base ' + q1.base + ' ≠ ' + e1.base);
  assert(q1.tercero === e1.tercero, 'tercero ' + q1.tercero + ' ≠ ' + e1.tercero);
  assert(q1.diezmo === e1.diezmo, 'diezmo ' + q1.diezmo + ' ≠ ' + e1.diezmo);
  assert(q1.neto === e1.neto, 'neto ' + q1.neto + ' ≠ ' + e1.neto);
  assertClose(q1.rateInfo.effectiveRate, e1.effectiveRate, 1e-12, 'tasa efectiva');
  assertClose(q1.commissionUsd, e1.commissionUsd, 1e-9, 'comisión USD');
  assertClose(q1.retainedUsd, e1.retainedUsd, 1e-9, 'retenido USD');
});

console.log('\n[2] Entrega = la cotizada (28.125,71): plusvalía 2,29 y retenido ≈ 0');

const q2 = engine.caseQuoteScenario(settings, fx, baseReq(28125.71));
const e2 = expectedByFormula(DEPOSIT, 28125.71, RIN, ROUT, COMM, true);

test('depósito sigue intacto (100000)', () => assert(q2.deposit === 100000, 'deposit=' + q2.deposit));
test('delivered 28125.71', () => assert(q2.delivered === 28125.71, 'delivered=' + q2.delivered));
test('profitUsd 2.29', () => assert(q2.profitUsd === 2.29, 'profitUsd=' + q2.profitUsd));
test('diezmo 0.172', () => assert(q2.diezmo === 0.172, 'diezmo=' + q2.diezmo));
test('neto 1.548', () => assert(q2.neto === 1.548, 'neto=' + q2.neto));
test('retainedUsd ≈ 0', () => assertClose(q2.retainedUsd, 0, 0.01, 'retainedUsd'));
test('coincide con la fórmula del encabezado', () => {
  assert(q2.profitUsd === e2.profit, 'profit ' + q2.profitUsd + ' ≠ ' + e2.profit);
  assert(q2.tercero === e2.tercero, 'tercero ' + q2.tercero + ' ≠ ' + e2.tercero);
  assert(q2.diezmo === e2.diezmo, 'diezmo ' + q2.diezmo + ' ≠ ' + e2.diezmo);
  assert(q2.neto === e2.neto, 'neto ' + q2.neto + ' ≠ ' + e2.neto);
  assertClose(q2.retainedUsd, e2.retainedUsd, 1e-9, 'retenido USD');
});

console.log('\n[3] Entrega 28.300: plusvalía 2,12');

const q3 = engine.caseQuoteScenario(settings, fx, baseReq(28300));
const e3 = expectedByFormula(DEPOSIT, 28300, RIN, ROUT, COMM, true);

test('profitUsd 2.12', () => assert(q3.profitUsd === 2.12, 'profitUsd=' + q3.profitUsd));
test('tercero 0.53', () => assert(q3.tercero === 0.53, 'tercero=' + q3.tercero));
test('diezmo 0.159', () => assert(q3.diezmo === 0.159, 'diezmo=' + q3.diezmo));
test('neto 1.431', () => assert(q3.neto === 1.431, 'neto=' + q3.neto));
test('coincide con la fórmula del encabezado', () => {
  assert(q3.profitUsd === e3.profit, 'profit ' + q3.profitUsd + ' ≠ ' + e3.profit);
  assert(q3.base === e3.base, 'base ' + q3.base + ' ≠ ' + e3.base);
  assert(q3.tercero === e3.tercero, 'tercero ' + q3.tercero + ' ≠ ' + e3.tercero);
  assert(q3.diezmo === e3.diezmo, 'diezmo ' + q3.diezmo + ' ≠ ' + e3.diezmo);
  assert(q3.neto === e3.neto, 'neto ' + q3.neto + ' ≠ ' + e3.neto);
});

console.log('\n[4] Entrega 30.571,43 (plusvalía anulada): base/tercero/diezmo/neto 0');

const q4 = engine.caseQuoteScenario(settings, fx, baseReq(30571.43));

test('base 0', () => assert(q4.base === 0, 'base=' + q4.base));
test('tercero 0', () => assert(q4.tercero === 0, 'tercero=' + q4.tercero));
test('diezmo 0', () => assert(q4.diezmo === 0, 'diezmo=' + q4.diezmo));
test('neto 0 (±0,01)', () => assertClose(q4.neto, 0, 0.01, 'neto'));
test('profitUsd ≈ 0 (±0,01)', () => assertClose(q4.profitUsd, 0, 0.01, 'profitUsd'));

console.log('\n[5] Entrega 32.000 (por encima): plusvalía negativa, neto = plusvalía');

const q5 = engine.caseQuoteScenario(settings, fx, baseReq(32000));

test('profitUsd < 0', () => assert(q5.profitUsd < 0, 'profitUsd=' + q5.profitUsd));
test('base 0', () => assert(q5.base === 0, 'base=' + q5.base));
test('tercero 0', () => assert(q5.tercero === 0, 'tercero=' + q5.tercero));
test('diezmo 0', () => assert(q5.diezmo === 0, 'diezmo=' + q5.diezmo));
test('neto === profitUsd (negativo)', () => assert(q5.neto === q5.profitUsd, 'neto=' + q5.neto + ' vs profit ' + q5.profitUsd));

console.log('\n[6] Regresión: sin deliveredFixed el cálculo es el de siempre');

const q6 = engine.caseQuoteScenario(settings, fx, baseReq());
const e6 = expectedByFormula(DEPOSIT, 28125.71, RIN, ROUT, COMM, true);

test('delivered 28125.71 (cotizado)', () => assert(q6.delivered === 28125.71, 'delivered=' + q6.delivered));
test('neto 1.548', () => assert(q6.neto === 1.548, 'neto=' + q6.neto));
test('profitUsd 2.29 / diezmo 0.172 / tercero 0.57', () =>
  assert(q6.profitUsd === 2.29 && q6.diezmo === 0.172 && q6.tercero === 0.57,
    `profit=${q6.profitUsd} diezmo=${q6.diezmo} tercero=${q6.tercero}`));
test('sin marca de importes fijos', () =>
  assert(q6.fixedAmounts === undefined && q6.commissionUsd === undefined && q6.retainedUsd === undefined,
    'el camino normal no debe traer campos de importes fijos'));
test('scenario sin ancla/variableEditada', () =>
  assert(q6.scenario.ancla === undefined && q6.scenario.variableEditada === undefined,
    'scenario=' + JSON.stringify(q6.scenario)));
test('coincide con la fórmula del encabezado', () => {
  assert(q6.profitUsd === e6.profit, 'profit ' + q6.profitUsd + ' ≠ ' + e6.profit);
  assert(q6.neto === e6.neto, 'neto ' + q6.neto + ' ≠ ' + e6.neto);
});

console.log('\n[7] executeCase con entrega fijada: registra los dos importes tal cual');

const stFix = engine.createInitialState();
const exec = engine.executeCase(stFix, fx, Object.assign(baseReq(28000), {
  date: '2026-02-10', depositAccount: 'colombia', deliverAccount: 'efectivo-ves'
}));

test('ok y movimiento operation', () =>
  assert(exec.ok === true && exec.movement.type === 'operation', 'executeCase: ' + exec.error));
test('in.amount 100000 (ancla intacta)', () => assert(exec.movement.in.amount === 100000, 'in.amount=' + exec.movement.in.amount));
test('out.amount 28000 (entrega fijada, sin round2)', () => assert(exec.movement.out.amount === 28000, 'out.amount=' + exec.movement.out.amount));
test('in.rateAt 3500 / out.rateAt 1070', () =>
  assert(exec.movement.in.rateAt === 3500 && exec.movement.out.rateAt === 1070,
    `rateAt ${exec.movement.in.rateAt}/${exec.movement.out.rateAt}`));
test('monedas COP → VES', () =>
  assert(exec.movement.in.currency === 'COP' && exec.movement.out.currency === 'VES',
    exec.movement.in.currency + '→' + exec.movement.out.currency));
test('meta.case.ancla === deposit', () => assert(exec.movement.meta.case.ancla === 'deposit', 'ancla=' + exec.movement.meta.case.ancla));
test('meta.case.variableEditada === true', () => assert(exec.movement.meta.case.variableEditada === true, 'variableEditada=' + exec.movement.meta.case.variableEditada));
test('meta.case.diezmo 0.18 / neto 1.62', () =>
  assert(exec.movement.meta.case.diezmo === 0.18 && exec.movement.meta.case.neto === 1.62,
    `diezmo=${exec.movement.meta.case.diezmo} neto=${exec.movement.meta.case.neto}`));
test('meta.case.commissionUsd/retainedUsd crudos', () => {
  assertClose(exec.movement.meta.case.commissionUsd, 2.2857142857142856, 1e-9, 'commissionUsd');
  assertClose(exec.movement.meta.case.retainedUsd, 0.11428571428571432, 1e-9, 'retainedUsd');
});
test('cadena de hashes válida', () => assert(engine.verifyChain(stFix.movements) === true, 'cadena inválida'));

console.log('\n[8] executeCase sin deliveredFixed: meta.case limpio (sin ancla)');

const stPlain = engine.createInitialState();
const execPlain = engine.executeCase(stPlain, fx, Object.assign(baseReq(), {
  date: '2026-02-10', depositAccount: 'colombia', deliverAccount: 'efectivo-ves'
}));

test('movimiento registrado', () => assert(execPlain.ok === true, 'executeCase: ' + execPlain.error));
test('sin ancla / variableEditada / commissionUsd / retainedUsd', () =>
  assert(execPlain.movement.meta.case.ancla === undefined &&
    execPlain.movement.meta.case.variableEditada === undefined &&
    execPlain.movement.meta.case.commissionUsd === undefined &&
    execPlain.movement.meta.case.retainedUsd === undefined,
    'meta.case=' + JSON.stringify(Object.keys(execPlain.movement.meta.case))));
test('out.amount 28125.71 (cotizado)', () =>
  assert(execPlain.movement.out.amount === 28125.71, 'out.amount=' + execPlain.movement.out.amount));

console.log('\n===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed ? 1 : 0);
