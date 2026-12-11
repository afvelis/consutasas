/* Pruebas de la APERTURA como ASIENTO encadenado — `node test/test-apertura.js`.
 *
 * El saldo inicial de una cuenta deja de ser un número editable (`acc.opening`) y
 * pasa a ser un movimiento de tipo `opening`: fechado, con hash y prevHash como
 * cualquier otro movimiento. `acc.opening` solo se lee por compatibilidad (datos
 * antiguos y respaldos importados); si existe, se SUMA al de los asientos.
 *
 * Cubre: saldo por asiento de apertura, validaciones (solo entrada, fecha real),
 * cuadre del balance con aperturas en varias monedas, cadena de hashes y el
 * cálculo de hash sin ramas especiales para `opening`.
 */
'use strict';

const path = require('path');
const engine = require(path.join(__dirname, '../assets/engine.js'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + e.message); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'fail'); }
function assertEq(got, want, msg) {
  if (!(got === want)) throw new Error((msg || '') + ': esperado ' + want + ', obtenido ' + got);
}
function testThrows(name, fn, re) {
  test(name, function () {
    try { fn(); } catch (e) {
      assert(re.test(e.message || String(e)), 'mensaje inesperado: ' + e.message);
      return;
    }
    throw new Error('no lanzó');
  });
}

/* Fixture congelado (fixture:true): datos FICTIONALES de prueba, no de mercado. */
const FIXTURE_RATES = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-15T12:00:00Z',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 300, venta: 280 },
    PEN: { code: 'PEN', status: 'ok', compra: 4, venta: 3.5 },
    COP: { code: 'COP', status: 'ok', compra: 4200, venta: 4000 },
    MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 17 },
    USD: { code: 'USD', status: 'ok', compra: 1, venta: 1 }
  },
  eurRef: { usd: 1.08, fixture: true, source: 'fixture', date: '2026-01-01' }
};
const FX = engine.buildFx(FIXTURE_RATES);

/* Postea un asiento de apertura en la moneda de la cuenta. */
function postOpening(state, accountId, amount, date, rateAt) {
  const acc = engine.accountById(state, accountId);
  const mv = {
    date: date || '2026-02-07', type: 'opening',
    in: { account: accountId, currency: acc.currency, amount: amount },
    note: 'Saldo inicial'
  };
  if (rateAt != null) mv.in.rateAt = rateAt;
  return engine.appendMovement(state, mv);
}

console.log('\n=== Apertura como asiento (type opening) ===');

// [1] Un asiento 'opening' de 593 USD en zelle es el saldo inicial.
test('opening 593 USD en zelle → native 593, opening 593, credits 0', function () {
  const state = engine.createInitialState();
  postOpening(state, 'zelle', 593);
  const b = engine.accountBalance(state, 'zelle');
  assertEq(b.native, 593, 'native');
  assertEq(b.opening, 593, 'opening');
  assertEq(b.credits, 0, 'credits (la apertura no se cuenta como crédito)');
  assertEq(b.debits, 0, 'debits');
});

// [2] 'opening' solo tiene entrada.
testThrows('opening con `out` lanza error', function () {
  const state = engine.createInitialState();
  engine.appendMovement(state, {
    date: '2026-02-07', type: 'opening',
    out: { account: 'zelle', currency: 'USD', amount: 10 }
  });
}, /solo tiene entrada/);

test('el rechazo no deja rastro en el libro', function () {
  const state = engine.createInitialState();
  try {
    engine.appendMovement(state, {
      date: '2026-02-07', type: 'opening',
      out: { account: 'zelle', currency: 'USD', amount: 10 }
    });
  } catch (e) { /* esperado */ }
  assertEq(state.movements.length, 0, 'movimientos');
});

// [3] Fecha real obligatoria (misma regla que el resto de movimientos).
testThrows('opening sin fecha lanza error', function () {
  const state = engine.createInitialState();
  engine.appendMovement(state, {
    date: '07/02/2026', type: 'opening',
    in: { account: 'zelle', currency: 'USD', amount: 100 }
  });
}, /Fecha inválida/);

testThrows('opening con fecha inexistente (2026-02-30) lanza error', function () {
  const state = engine.createInitialState();
  engine.appendMovement(state, {
    date: '2026-02-30', type: 'opening',
    in: { account: 'zelle', currency: 'USD', amount: 100 }
  });
}, /Fecha inválida/);

// [4] Cuadre: aperturas en monedas distintas no descuadran el balance.
test('balance().cuadre === true con aperturas en monedas distintas', function () {
  const state = engine.createInitialState();
  postOpening(state, 'zelle', 593, '2026-02-01', FX.unitsPerUsd.USD);
  postOpening(state, 'peru', 1200, '2026-02-01', FX.unitsPerUsd.PEN);
  postOpening(state, 'mexico', 3000, '2026-02-01'); // sin rateAt: solo afecta a fxDiff, no al cuadre
  postOpening(state, 'zelle', 7.5, '2026-02-05', FX.unitsPerUsd.USD);
  const res = engine.balance(state, FX);
  assertEq(res.cuadre, true, 'res.cuadre');
  assertEq(res.currencies.USD.cuadre, true, 'cuadre USD');
  assertEq(res.currencies.PEN.cuadre, true, 'cuadre PEN');
  assertEq(res.currencies.MXN.cuadre, true, 'cuadre MXN');
  assertEq(res.currencies.USD.native, 600.5, 'native USD (593 + 7,5)');
  assertEq(res.currencies.PEN.native, 1200, 'native PEN');
  assertEq(res.currencies.MXN.native, 3000, 'native MXN');
});

// [5] La cadena sigue siendo válida y la cabeza cambia al postear.
test('verifyChain sigue OK y chainHead cambia tras postear un opening', function () {
  const state = engine.createInitialState();
  const head0 = engine.chainHead(state.movements);
  const mv = postOpening(state, 'zelle', 593);
  const head1 = engine.chainHead(state.movements);
  assert(head0 === null, 'cabeza inicial debe ser null, fue ' + head0);
  assert(head1 === mv.hash, 'chainHead debe ser el hash del asiento de apertura');
  assertEq(engine.verifyChain(state.movements), true, 'verifyChain');
});

// [6] acc.opening NO se usa: el saldo viene solo del asiento.
test('acc.opening = 0 y el saldo viene solo del asiento', function () {
  const state = engine.createInitialState();
  engine.accountById(state, 'zelle').opening = 0;
  postOpening(state, 'zelle', 250);
  const b = engine.accountBalance(state, 'zelle');
  assertEq(b.opening, 250, 'opening');
  assertEq(b.native, 250, 'native');
});

// [7] Compatibilidad: acc.opening heredado + asiento de apertura se suman.
test('acc.opening heredado (100) + asiento opening (50) → native 150', function () {
  const state = engine.createInitialState();
  engine.accountById(state, 'zelle').opening = 100;
  postOpening(state, 'zelle', 50);
  const b = engine.accountBalance(state, 'zelle');
  assertEq(b.opening, 150, 'opening');
  assertEq(b.native, 150, 'native');
  assertEq(b.credits, 0, 'credits');
  assertEq(engine.balance(state, FX).currencies.USD.native, 150, 'native USD del balance');
});

// [8] El hash del asiento 'opening' es el mismo cálculo que los demás.
test('el hash del opening se calcula igual (sin rama especial) y encadena', function () {
  const state = engine.createInitialState();
  const mv1 = postOpening(state, 'zelle', 593, '2026-02-01');
  const mv2 = postOpening(state, 'peru', 1200, '2026-02-02');
  assertEq(mv1.prevHash, engine.GENESIS, 'prevHash del primero');
  assertEq(mv2.prevHash, mv1.hash, 'prevHash del segundo apunta al hash del anterior');
  [mv1, mv2].forEach(function (m) {
    const clean = {
      seq: m.seq, date: m.date, type: m.type, in: m.in, out: m.out,
      note: m.note || '', meta: m.meta || {}, prevHash: m.prevHash
    };
    assertEq(m.hash, engine.sha256Hex(engine.canonicalJson(clean)), 'hash recalculado del movimiento ' + m.seq);
  });
  assertEq(engine.verifyChain(state.movements), true, 'verifyChain');
});

// ============================================================
// Reporte
// ============================================================

console.log('');
console.log('===== APERTURA: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
