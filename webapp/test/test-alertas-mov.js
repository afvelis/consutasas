/* Pruebas de ALERTAS DE INTEGRIDAD DE MOVIMIENTOS — `node test/test-alertas-mov.js`.
 *
 * El modelo promete cuatro alertas y solo existían dos (cuenta negativa y avisos del
 * mes anterior). Estas son las otras dos, con UNA sola regla:
 *   - por tipo, `MOVEMENT_TYPES` se parte en tipos de UNA pata legítimos
 *     (`contribution`, `withdrawal`, `opening`) y tipos de DOS patas
 *     (`operation`, `transfer`, `exchange`), que deben traer entrada y salida;
 *   - en cualquier tipo, una pata con `account` nulo/vacío es «operación sin cuenta».
 * `legacy` es de dos patas pero NO se reclama por contrapartida: el legado v1 se migró
 * con una sola pata y `account: null` por diseño; sí se informa una pata suya sin cuenta.
 * Los movimientos se inyectan directos (no por `appendMovement`, que rechaza estas
 * formas): se prueba el libro YA guardado con una pata rota.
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

/** Pata de un movimiento (cuenta, moneda y monto). */
function pata(account, currency, amount) {
  return { account: account, currency: currency, amount: amount };
}

/** Libro nuevo con los movimientos crudos dados; `seq` = orden de inserción si falta. */
function libro(movs) {
  const state = engine.createInitialState();
  (movs || []).forEach(function (m, i) {
    state.movements.push(Object.assign({ seq: i + 1, date: '2026-11-10', note: '', meta: {} }, m));
  });
  return state;
}

// [1] Libro limpio: no hay nada que alertar.
test('libro limpio -> sinContrapartida [], sinCuenta [], total 0', function () {
  const r = engine.alertasMovimientos(libro([]));
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
  assertEq(r.sinCuenta.length, 0, 'sinCuenta');
  assertEq(r.total, 0, 'total');
});

// [2] Un aporte solo entra (viene del dueño): una pata es legítima.
test('contribution con solo `in` no alerta por contrapartida', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'contribution', in: pata('zelle', 'USD', 500), out: null }
  ]));
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
  assertEq(r.total, 0, 'total');
});

// [3] Un retiro solo sale: una pata es legítima.
test('withdrawal con solo `out` no alerta por contrapartida', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'withdrawal', in: null, out: pata('efectivo-usd', 'USD', 120) }
  ]));
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
  assertEq(r.total, 0, 'total');
});

// [4] Un asiento de apertura solo entra: una pata es legítima.
test('opening con solo `in` no alerta por contrapartida', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'opening', in: pata('peru', 'PEN', 800), out: null }
  ]));
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
  assertEq(r.total, 0, 'total');
});

// [5] Un cambio de moneda necesita las dos patas: falta la salida.
test('exchange con solo `in` alerta con motivo «falta la salida»', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'exchange', in: pata('peru', 'PEN', 300), out: null }
  ]));
  assertEq(r.sinContrapartida.length, 1, 'sinContrapartida');
  assertEq(r.sinContrapartida[0].motivo, 'falta la salida', 'motivo');
  assertEq(r.sinContrapartida[0].seq, 1, 'seq');
  assertEq(r.sinContrapartida[0].type, 'exchange', 'type');
});

// [6] Una operación necesita las dos patas: falta la entrada.
test('operation con solo `out` alerta con motivo «falta la entrada»', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'operation', in: null, out: pata('zelle', 'USD', 200) }
  ]));
  assertEq(r.sinContrapartida.length, 1, 'sinContrapartida');
  assertEq(r.sinContrapartida[0].motivo, 'falta la entrada', 'motivo');
  assertEq(r.total, 1, 'total');
});

// [7] Pata existente con `account: null`: ese dinero no salió de ninguna cuenta.
test('operation con `in.account` null y `out` correcto -> sinCuenta lado «entrada»', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'operation', in: pata(null, 'USD', 150), out: pata('zelle', 'USD', 150) }
  ]));
  assertEq(r.sinCuenta.length, 1, 'sinCuenta');
  assertEq(r.sinCuenta[0].lado, 'entrada', 'lado');
  assertEq(r.sinCuenta[0].seq, 1, 'seq');
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida (las dos patas existen)');
});

// [8] Las dos patas sin cuenta: UN solo aviso, no dos.
test('operation con las DOS patas sin cuenta -> una entrada en sinCuenta con lado «ambas»', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'operation', in: pata(null, 'USD', 90), out: pata(null, 'USD', 90) }
  ]));
  assertEq(r.sinCuenta.length, 1, 'sinCuenta');
  assertEq(r.sinCuenta[0].lado, 'ambas', 'lado');
  assertEq(r.total, 1, 'total');
});

// [9] El legado v1 se migró con una sola pata a propósito: no se reclama.
test('legacy con una sola pata NO aparece en sinContrapartida', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'legacy', in: pata('zelle', 'USD', 70), out: null, date: null }
  ]));
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
  assertEq(r.total, 0, 'total');
});

// [10] Pero una pata de legado sin cuenta sí es información útil.
test('legacy con `account: null` SÍ aparece en sinCuenta', function () {
  const r = engine.alertasMovimientos(libro([
    { type: 'legacy', in: pata(null, 'USD', 70), out: pata(null, 'USD', 70), date: null }
  ]));
  assertEq(r.sinCuenta.length, 1, 'sinCuenta');
  assertEq(r.sinCuenta[0].lado, 'ambas', 'lado');
  assertEq(r.sinCuenta[0].type, 'legacy', 'type');
  assertEq(r.sinContrapartida.length, 0, 'sinContrapartida');
});

// [11] `total` suma los dos arrays y el recorrido es por `seq`, no por orden de carga.
test('total = sinContrapartida + sinCuenta y el orden es por `seq`', function () {
  // Insertados desordenados a propósito: seq 3 (transfer cojo) y seq 1 (pata sin cuenta).
  const r = engine.alertasMovimientos(libro([
    { seq: 3, type: 'transfer', in: null, out: pata('zelle', 'USD', 40) },
    { seq: 1, type: 'operation', in: pata('', 'USD', 25), out: pata('zelle', 'USD', 25) },
    { seq: 2, type: 'operation', in: pata('zelle', 'USD', 10), out: pata('peru', 'PEN', 37) }
  ]));
  assertEq(r.sinContrapartida.length, 1, 'sinContrapartida');
  assertEq(r.sinCuenta.length, 1, 'sinCuenta');
  assertEq(r.total, r.sinContrapartida.length + r.sinCuenta.length, 'total');
  assertEq(r.sinContrapartida[0].seq, 3, 'seq de la contrapartida faltante');
  assertEq(r.sinCuenta[0].seq, 1, 'seq de la pata sin cuenta (cuenta vacía)');
});

// Resumen de la suite.
console.log('');
console.log('===== ALERTAS DE MOVIMIENTOS: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
