/* Pruebas de ÁMBITO (negocio / personal) — `node test/test-ambito.js`.
 *
 * La marca vive en CADA MOVIMIENTO (`meta.ambito` = 'negocio' | 'personal') y el
 * reparto de cada cuenta se DERIVA: `ambitoPorCuenta(state, fx)` recorre los
 * movimientos en orden de `seq` y, por cada pata de la cuenta:
 *   entrada: units += amount y amount al cubo de su marca;
 *   salida:  units −= amount y amount al cubo de su marca (resta).
 * Una pata sin marca (o con una marca desconocida) va a `sinMarca`: NO se reparte
 * por defecto, así lo no clasificado queda a la vista. `totals` solo existe con `fx`
 * y valora cada cubo a USD (unidades / unidades-por-USD). Nada se guarda en la cuenta
 * y ninguna fórmula del libro cambia: `accountBalance` sigue dando el mismo saldo.
 *
 * Fixture FICTICIO (fixture:true, no es mercado): VES 1000/1100, PEN 3,5/3,7,
 * COP 4000/4200, CLP 900/1130, MXN 19/20 y eurRef 0,9. Las cifras esperadas están
 * calculadas a mano en el comentario de cada check.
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
function assertNear(got, want, eps, msg) {
  if (typeof got !== 'number' || !isFinite(got)) throw new Error((msg || '') + ': no numérico (' + got + ')');
  if (Math.abs(got - want) > eps) throw new Error((msg || '') + ': esperado ' + want + ' ±' + eps + ', obtenido ' + got);
}

// ==================== FIXTURE / AYUDAS ====================
const FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-15T12:00:00Z',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
    PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
    COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
    CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 1130 },
    MXN: { code: 'MXN', status: 'ok', compra: 19, venta: 20 }
  },
  eurRef: { fixture: true, source: 'fixture', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 }
};
const FX = engine.buildFx(FIXTURE);

/* Entrada con marca opcional: `ambito` null = movimiento SIN marca. */
function entrada(state, cuenta, currency, amount, ambito, date) {
  const mv = {
    date: date || '2026-02-01',
    type: 'contribution',
    in: { account: cuenta, currency: currency, amount: amount }
  };
  if (ambito) mv.meta = { ambito: ambito };
  return engine.appendMovement(state, mv);
}
function salida(state, cuenta, currency, amount, ambito, date) {
  const mv = {
    date: date || '2026-02-02',
    type: 'withdrawal',
    out: { account: cuenta, currency: currency, amount: amount }
  };
  if (ambito) mv.meta = { ambito: ambito };
  return engine.appendMovement(state, mv);
}
/* Suma de las columnas de las cuentas (sin `totals`). */
function sumaCuentas(res, campo) {
  return Object.keys(res).filter(function (k) { return k !== 'totals'; }).reduce(function (n, id) {
    return n + res[id][campo];
  }, 0);
}

// ============================================================
// 1) Estado inicial: todo en cero
// ============================================================
test('estado inicial sin movimientos: todas las cuentas con units 0 y sinMarca 0', function () {
  const res = engine.ambitoPorCuenta(engine.createInitialState());
  const ids = Object.keys(res).filter(function (k) { return k !== 'totals'; });
  assertEq(ids.length, 16, 'las 16 cuentas iniciales');
  ids.forEach(function (id) {
    const a = res[id];
    assertEq(a.units, 0, id + ' units');
    assertEq(a.negocio, 0, id + ' negocio');
    assertEq(a.personal, 0, id + ' personal');
    assertEq(a.sinMarca, 0, id + ' sinMarca');
    assert(typeof a.currency === 'string' && a.currency.length > 0, id + ' currency');
  });
  assertEq(res.totals, null, 'sin fx no hay totals');
});

// ============================================================
// 2) Apertura marcada negocio
// ============================================================
test('opening de 100 USD con ambito negocio: negocio 100, personal 0, sinMarca 0', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, 'negocio');
  const z = engine.ambitoPorCuenta(st).zelle;
  assertEq(z.units, 100, 'units');
  assertEq(z.negocio, 100, 'negocio');
  assertEq(z.personal, 0, 'personal');
  assertEq(z.sinMarca, 0, 'sinMarca');
  // El saldo del libro no cambia: el reparto es DERIVADO, no un segundo saldo.
  assertEq(engine.accountBalance(st, 'zelle').native, 100, 'accountBalance intacto');
});

// ============================================================
// 3) Apertura marcada personal
// ============================================================
test('opening de 100 USD con ambito personal: personal 100', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, 'personal');
  const z = engine.ambitoPorCuenta(st).zelle;
  assertEq(z.units, 100, 'units');
  assertEq(z.negocio, 0, 'negocio');
  assertEq(z.personal, 100, 'personal');
  assertEq(z.sinMarca, 0, 'sinMarca');
});

// ============================================================
// 4) Movimiento sin marca: no se reparte por defecto
// ============================================================
test('movimiento de 100 SIN marca: sinMarca 100 (negocio y personal en 0)', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, null);
  const z = engine.ambitoPorCuenta(st).zelle;
  assertEq(z.units, 100, 'units');
  assertEq(z.negocio, 0, 'negocio');
  assertEq(z.personal, 0, 'personal');
  assertEq(z.sinMarca, 100, 'sinMarca');
});

// ============================================================
// 5) Los dos ámbitos en la misma cuenta se suman
// ============================================================
test('negocio 100 + personal 50 en zelle: units 150, negocio 100, personal 50', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, 'negocio');
  entrada(st, 'zelle', 'USD', 50, 'personal', '2026-02-02');
  const z = engine.ambitoPorCuenta(st).zelle;
  assertEq(z.units, 150, 'units');
  assertEq(z.negocio, 100, 'negocio');
  assertEq(z.personal, 50, 'personal');
  assertEq(z.sinMarca, 0, 'sinMarca');
  assertEq(z.negocio + z.personal + z.sinMarca, z.units, 'los cubos parten el saldo');
});

// ============================================================
// 6) Salida marcada: resta del MISMO cubo
// ============================================================
test('salida de 40 marcada negocio: negocio 60, units 110', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, 'negocio');
  entrada(st, 'zelle', 'USD', 50, 'personal', '2026-02-02');
  salida(st, 'zelle', 'USD', 40, 'negocio', '2026-02-03');
  const z = engine.ambitoPorCuenta(st).zelle;
  assertEq(z.units, 110, 'units');
  assertEq(z.negocio, 60, 'negocio');
  assertEq(z.personal, 50, 'personal');
  assertEq(z.sinMarca, 0, 'sinMarca');
});

// ============================================================
// 7) Un trade es siempre del negocio
// ============================================================
test('trade (operation con meta.case) cuenta como negocio: zelle +320, panama −305', function () {
  const st = engine.createInitialState();
  const exec = engine.executeCase(st, FX, {
    pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305,
    date: '2026-02-04', depositAccount: 'zelle', deliverAccount: 'panama'
  });
  assert(exec.ok === true, 'el caso se ejecutó');
  assertEq(exec.movement.meta.ambito, 'negocio', 'executeCase marca el movimiento como negocio');
  const res = engine.ambitoPorCuenta(st);
  // Zelle recibe los 320 del cliente; Panamá entrega 305: las dos patas son del negocio.
  assertEq(res.zelle.negocio, 320, 'zelle negocio');
  assertEq(res.zelle.sinMarca, 0, 'zelle sinMarca');
  assertEq(res.panama.negocio, -305, 'panama negocio (entrega)');
  assertEq(res.panama.units, -305, 'panama units');
  assertEq(sumaCuentas(res, 'sinMarca'), 0, 'ningún trade queda sin clasificar');
});

// ============================================================
// 8) totals con fx: valoración USD de cada cubo
// ============================================================
test('totals con fx: negocio/personal en USD y suma == suma de units valorados', function () {
  const st = engine.createInitialState();
  entrada(st, 'zelle', 'USD', 100, 'negocio');       // 100 USD
  entrada(st, 'zelle', 'USD', 50, 'personal', '2026-02-02'); // 50 USD
  entrada(st, 'peru', 'PEN', 370, 'negocio', '2026-02-03');  // 370 / 3,7 = 100 USD
  entrada(st, 'chile', 'CLP', 1130, 'personal', '2026-02-04'); // 1.130 / 1.130 = 1 USD
  entrada(st, 'mexico', 'MXN', 20, 'negocio', '2026-02-05'); // 20 / 20 = 1 USD
  const res = engine.ambitoPorCuenta(st, FX);
  // negocio = 100 (zelle) + 100 (perú) + 1 (méxico); personal = 50 + 1
  assertEq(res.totals.negocio, 201, 'totals.negocio');
  assertEq(res.totals.personal, 51, 'totals.personal');
  assertEq(res.totals.sinMarca, 0, 'totals.sinMarca');
  // Cuadre: la suma de los cubos es la suma de `units` de todas las cuentas valoradas.
  const unidadesUsd = Object.keys(res)
    .filter(function (k) { return k !== 'totals'; })
    .reduce(function (n, id) {
      const rate = FX.unitsPerUsd[res[id].currency];
      return rate == null ? n : n + res[id].units / rate;
    }, 0);
  assertNear(res.totals.negocio + res.totals.personal + res.totals.sinMarca, unidadesUsd, 0.001,
    'suma de cubos vs suma de units valorados');
});

// ============================================================
// 9) Sin fx no hay totals (no se inventa una valoración)
// ============================================================
test('sin fx: totals === null y las cifras nativas siguen calculadas', function () {
  const st = engine.createInitialState();
  entrada(st, 'peru', 'PEN', 370, 'negocio');
  const res = engine.ambitoPorCuenta(st);
  assertEq(res.totals, null, 'totals');
  assertEq(res.peru.negocio, 370, 'negocio nativo en PEN');
  assertEq(engine.ambitoPorCuenta(st, null).totals, null, 'fx null también da totals null');
});

// ============================================================
// 10) El orden del array no cambia el resultado (se recorre por `seq`)
// ============================================================
test('movimientos desordenados dan el mismo reparto que ordenados', function () {
  const ordenado = engine.createInitialState();
  const desordenado = engine.createInitialState();
  [ordenado, desordenado].forEach(function (st) {
    entrada(st, 'zelle', 'USD', 100, 'negocio');
    entrada(st, 'zelle', 'USD', 50, 'personal', '2026-02-02');
    salida(st, 'zelle', 'USD', 40, 'negocio', '2026-02-03');
    entrada(st, 'peru', 'PEN', 370, null, '2026-02-04');
    salida(st, 'peru', 'PEN', 120, 'personal', '2026-02-05');
  });
  // Mismo estado con el array de movimientos en orden inverso (los `seq` no cambian).
  desordenado.movements = desordenado.movements.slice().reverse();
  const a = JSON.stringify(engine.ambitoPorCuenta(ordenado, FX));
  const b = JSON.stringify(engine.ambitoPorCuenta(desordenado, FX));
  assertEq(b, a, 'mismo reparto con el array desordenado');
  assertEq(engine.ambitoPorCuenta(desordenado, FX).peru.sinMarca, 370, 'perú sinMarca 370');
});

// ============================================================
console.log('');
console.log('===== AMBITO: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
