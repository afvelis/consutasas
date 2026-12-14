/* Pruebas de PRÉSTAMOS A PERSONAS — `node test/test-prestamos.js`.
 *
 * Un préstamo es un movimiento con `meta.concepto = 'prestamo'`, `meta.person` y
 * `meta.prestamo = { tipo, moneda, monto, tasaOrigen }`; su devolución es otro
 * movimiento con `meta.concepto = 'cobro'` y el mismo `meta.prestamoId` (puede haber
 * varios cobros parciales). El concepto SIN `meta.concepto` (o con 'pago') sigue siendo
 * «le pagué» y no cambia.
 *
 *   Tipo A: `monto` está en USD y la deuda es FIJA en ese importe.
 *   Tipo B: `monto` está en la moneda nativa; vale `monto / tasa` y por tanto se REVALÚA
 *           (usdHoy = monto / fx.unitsPerUsd[moneda]).
 *
 * `prestamos(state, fx)` devuelve el listado con usdOrigen / usdHoy / cobradoUsd /
 * pendienteUsd / resultadoUsd / estado. En `personLedger`:
 *   balance = owed25 + owedDiezmo − paid − prestamos + cobros
 * En `balance`, un préstamo NO baja `liabilities` (solo baja un pago) y lo pendiente
 * de cobro sale en `receivablesUsd`: equityUsd = assetsUsd + receivablesUsd − pasivos.
 * Todas las cifras esperadas están calculadas a mano en el comentario de cada check.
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
/* Igualdad hasta el ruido de coma flotante y el round3 de las cifras monetarias. */
function assertNear(got, want, eps, msg) {
  if (typeof got !== 'number' || !isFinite(got)) throw new Error((msg || '') + ': no numérico (' + got + ')');
  if (Math.abs(got - want) > eps) throw new Error((msg || '') + ': esperado ' + want + ' ±' + eps + ', obtenido ' + got);
}

/* `fx` con una sola tasa: VES a `rate` unidades por USD (compra = venta, como un cierre). */
function fxVes(rate) {
  return engine.buildFx({ pairs: { VES: { compra: rate, venta: rate } } });
}

/* Trade que deja `tercero` USD de deuda (el 25 % del caso) a nombre de `nombre`. */
function postTrade(state, nombre, tercero, date) {
  return engine.appendMovement(state, {
    date: date || '2026-02-01',
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100 },
    out: { account: null, currency: 'VES', amount: 28000 },
    note: 'Caso USD→VES',
    meta: { case: { pair: ['USD', 'VES'], base: tercero * 4, tercero: tercero, diezmo: 0, terceroNombre: nombre } }
  });
}

/* Trade de base 100 USD: tercero 25 (25 % de la base) y diezmo 7,5 (7,5 % de la base). */
function postTradeBase100(state, nombre) {
  return engine.appendMovement(state, {
    date: '2026-02-01',
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 },
    out: { account: 'provincial', currency: 'VES', amount: 120000, rateAt: 1200 },
    note: 'Caso base 100',
    meta: { case: { pair: ['USD', 'VES'], base: 100, tercero: 25, diezmo: 7.5, terceroNombre: nombre } }
  });
}

/* Pago a una persona (`meta.concepto = 'pago'`): dinero que sale y baja su deuda. */
function postPago(state, opts) {
  const o = opts || {};
  return engine.appendMovement(state, {
    date: o.date || '2026-02-05',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: o.monto, rateAt: 1 },
    note: 'Pago a ' + (o.persona || 'Chiqui'),
    meta: { person: o.persona || 'Chiqui', concepto: 'pago' }
  });
}

/* Tipo A: 25 USD desde zelle. `monto` está en USD: la deuda NO se revalúa. */
function postPrestamoA(state, opts) {
  const o = opts || {};
  const monto = o.monto != null ? o.monto : 25;
  return engine.appendMovement(state, {
    date: o.date || '2026-02-10',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: monto, rateAt: 1 },
    note: 'Préstamo a ' + (o.persona || 'Chiqui'),
    meta: {
      person: o.persona || 'Chiqui',
      concepto: 'prestamo',
      prestamoId: o.id || 'pr-1',
      prestamo: { tipo: 'A', moneda: 'USD', monto: monto, tasaOrigen: 1 }
    }
  });
}

/* Tipo B: `monto` en VES desde una cuenta VES; `tasaOrigen` es la tasa del día del préstamo. */
function postPrestamoB(state, opts) {
  const o = opts || {};
  return engine.appendMovement(state, {
    date: o.date || '2026-02-10',
    type: 'withdrawal',
    out: { account: 'provincial', currency: 'VES', amount: o.monto, rateAt: o.tasaOrigen },
    note: 'Préstamo a ' + (o.persona || 'Ana'),
    meta: {
      person: o.persona || 'Ana',
      concepto: 'prestamo',
      prestamoId: o.id || 'pr-1',
      prestamo: { tipo: 'B', moneda: 'VES', monto: o.monto, tasaOrigen: o.tasaOrigen }
    }
  });
}

/* Cobro: el dinero VUELVE (entrada) y se valora con la tasa de ese día (`in.rateAt`). */
function postCobro(state, opts) {
  const o = opts || {};
  const entrada = { account: o.cuenta || 'zelle', currency: o.currency || 'USD', amount: o.monto };
  if (o.rateAt != null) entrada.rateAt = o.rateAt;
  return engine.appendMovement(state, {
    date: o.date || '2026-02-20',
    type: 'contribution',
    in: entrada,
    note: 'Cobro de ' + (o.persona || 'Chiqui'),
    meta: { person: o.persona || 'Chiqui', concepto: 'cobro', prestamoId: o.id || 'pr-1' }
  });
}

console.log('\n=== Préstamos: tipo A (fijo) y tipo B (revaluado), cobros y saldo por persona ===');

// [1] Libro vacío: no hay préstamos y los totales están a 0 (y la función es pública).
test('sin préstamos prestamos() devuelve lista vacía y totales a 0', function () {
  const state = engine.createInitialState();
  const res = engine.prestamos(state, fxVes(1200));
  assert(Array.isArray(res.prestamos), 'prestamos debe ser un array');
  assertEq(res.prestamos.length, 0, 'préstamos');
  assertEq(res.totals.usdOrigen, 0, 'totals.usdOrigen');
  assertEq(res.totals.cobradoUsd, 0, 'totals.cobradoUsd');
  assertEq(res.totals.pendienteUsd, 0, 'totals.pendienteUsd');
  assertEq(res.totals.resultadoUsd, 0, 'totals.resultadoUsd');
  assertEq(res.warnings.length, 0, 'sin avisos');
  assertEq(typeof engine.prestamos, 'function', 'prestamos en el API público');
});

// [2] Tipo A: 25 USD prestados con `monto` en USD. Todo en 25 salvo el resultado (0 cobrado − 25).
test('tipo A de 25 USD → usdOrigen 25, usdHoy 25, pendienteUsd 25, estado pendiente', function () {
  const state = engine.createInitialState();
  postPrestamoA(state, { monto: 25 });
  const res = engine.prestamos(state, fxVes(1200)); // la tasa no cambia nada en tipo A
  assertEq(res.prestamos.length, 1, 'préstamos');
  const p = res.prestamos[0];
  assertEq(p.id, 'pr-1', 'id');
  assertEq(p.persona, 'Chiqui', 'persona');
  assertEq(p.tipo, 'A', 'tipo');
  assertEq(p.moneda, 'USD', 'moneda');
  assertEq(p.monto, 25, 'monto');
  assertEq(p.tasaOrigen, 1, 'tasaOrigen');
  assertEq(p.date, '2026-02-10', 'date');
  assertEq(p.usdOrigen, 25, 'usdOrigen = monto');
  assertEq(p.usdHoy, 25, 'usdHoy = monto (fijo)');
  assertEq(p.cobradoUsd, 0, 'cobradoUsd');
  assertEq(p.pendienteUsd, 25, 'pendienteUsd');
  assertEq(p.estado, 'pendiente', 'estado');
});

// [3] Cobro parcial de 10: queda pendiente 15 y el resultado de lo cobrado es 10 − 25 = −15.
test('cobro parcial de 10 → cobradoUsd 10, pendienteUsd 15, resultadoUsd -15', function () {
  const state = engine.createInitialState();
  postPrestamoA(state, { monto: 25 });
  postCobro(state, { monto: 10, rateAt: 1 });
  const res = engine.prestamos(state, fxVes(1200));
  const p = res.prestamos[0];
  assertEq(p.cobradoUsd, 10, 'cobradoUsd');
  assertEq(p.pendienteUsd, 15, 'pendienteUsd = 25 − 10');
  assertEq(p.resultadoUsd, -15, 'resultadoUsd = 10 − 25');
  assertEq(p.estado, 'pendiente', 'estado');
  assertEq(res.totals.cobradoUsd, 10, 'totals.cobradoUsd');
  assertEq(res.totals.pendienteUsd, 15, 'totals.pendienteUsd');
});

// [4] Cobro total de 25: no queda pendiente (≤ 0,01), el préstamo se da por cobrado y el
// resultado es 0 (devolvió exactamente lo que se le prestó).
test('cobro total de 25 → pendienteUsd 0, estado cobrado, resultadoUsd 0', function () {
  const state = engine.createInitialState();
  postPrestamoA(state, { monto: 25 });
  postCobro(state, { monto: 25, rateAt: 1 });
  const res = engine.prestamos(state, fxVes(1200));
  const p = res.prestamos[0];
  assertEq(p.cobradoUsd, 25, 'cobradoUsd');
  assertEq(p.pendienteUsd, 0, 'pendienteUsd');
  assertEq(p.estado, 'cobrado', 'estado');
  assertEq(p.resultadoUsd, 0, 'resultadoUsd = 25 − 25');
  assertEq(res.totals.pendienteUsd, 0, 'totals.pendienteUsd');
  assertEq(res.totals.resultadoUsd, 0, 'totals.resultadoUsd');
});

// [5] Tipo B en contra: 100.000 VES prestados a tasa 1.000 (= 100 USD) y cobrados a 1.200.
//   usdHoy    = 100.000 / 1.200                      = 83,3333 USD
//   cobrado   = 100.000 / 1.200 (cobro a tasa 1.200) = 83,3333 USD
//   resultado = 83,3333 − 100                        = −16,6667 USD (pérdida por el cambio)
test('tipo B que se cobra más caro: usdHoy 83,33 y resultado -16,67', function () {
  const state = engine.createInitialState();
  postPrestamoB(state, { monto: 100000, tasaOrigen: 1000 }); // 100 USD el día del préstamo
  const sinCobro = engine.prestamos(state, fxVes(1200)).prestamos[0];
  assertEq(sinCobro.usdOrigen, 100, 'usdOrigen = 100.000 / 1.000');
  assertNear(sinCobro.usdHoy, 83.333, 1e-3, 'usdHoy = 100.000 / 1.200');
  assertNear(sinCobro.pendienteUsd, 83.333, 1e-3, 'pendienteUsd = usdHoy (sin cobros)');
  assertEq(sinCobro.resultadoUsd, -100, 'resultadoUsd sin cobros = 0 − 100');
  assertEq(sinCobro.estado, 'pendiente', 'estado');
  postCobro(state, { persona: 'Ana', cuenta: 'provincial', currency: 'VES', monto: 100000, rateAt: 1200 });
  const p = engine.prestamos(state, fxVes(1200)).prestamos[0];
  assertNear(p.cobradoUsd, 83.333, 1e-3, 'cobradoUsd = 100.000 / 1.200');
  assertEq(p.pendienteUsd, 0, 'pendienteUsd = 83,333 − 83,333');
  assertNear(p.resultadoUsd, -16.667, 1e-3, 'resultadoUsd = 83,333 − 100');
  assertEq(p.estado, 'cobrado', 'estado');
});

// [6] Tipo B a favor: misma deuda de 100 USD (100.000 VES a 1.000) cobrada a tasa 800.
//   cobrado   = 100.000 / 800 = 125 USD
//   resultado = 125 − 100     = +25 USD (ganancia por el cambio)
test('tipo B que se cobra más barato: resultado +25', function () {
  const state = engine.createInitialState();
  postPrestamoB(state, { monto: 100000, tasaOrigen: 1000 });
  postCobro(state, { persona: 'Ana', cuenta: 'provincial', currency: 'VES', monto: 100000, rateAt: 800 });
  const p = engine.prestamos(state, fxVes(1200)).prestamos[0];
  assertEq(p.cobradoUsd, 125, 'cobradoUsd = 100.000 / 800');
  assertEq(p.resultadoUsd, 25, 'resultadoUsd = 125 − 100');
  assertNear(p.pendienteUsd, -41.667, 1e-3, 'pendienteUsd = 83,333 − 125 (te devolvió de más)');
  assertEq(p.estado, 'cobrado', 'estado');
});

// [7] El préstamo entra en el saldo de la persona con signo contrario a la deuda por trades:
//   balance previo = +30 (25 % de un trade) y préstamo de 100 → 30 − 100 = −70.
test('personLedger con préstamo de 100 y balance +30 → balance -70, prestamos 100', function () {
  const state = engine.createInitialState();
  postTrade(state, 'Chiqui', 30, '2026-02-01');
  assertEq(engine.personLedger(state, fxVes(1200)).Chiqui.balance, 30, 'balance previo');
  postPrestamoA(state, { monto: 100, date: '2026-02-10' });
  const p = engine.personLedger(state, fxVes(1200)).Chiqui;
  assertEq(p.prestamos, 100, 'prestamos');
  assertEq(p.cobros, 0, 'cobros');
  assertEq(p.balancePrestamos, -100, 'balancePrestamos = 0 − 100');
  assertEq(p.balance, -70, 'balance = 30 − 100');
  assertEq(p.paid, 0, 'el préstamo NO es un pago');
});

// [8] Y al cobrarlo vuelve a +30: 30 − 100 + 100 = 30.
test('tras cobrar los 100, balance = -70 + 100 = +30', function () {
  const state = engine.createInitialState();
  postTrade(state, 'Chiqui', 30, '2026-02-01');
  postPrestamoA(state, { monto: 100, date: '2026-02-10' });
  postCobro(state, { monto: 100, rateAt: 1, date: '2026-02-20' });
  const p = engine.personLedger(state, fxVes(1200)).Chiqui;
  assertEq(p.cobros, 100, 'cobros');
  assertEq(p.balancePrestamos, 0, 'balancePrestamos = 100 − 100');
  assertEq(p.balance, 30, 'balance = 30 − 100 + 100');
});

// [9] Compatibilidad: lo de antes sigue igual. Un movimiento con `meta.concepto='pago'`
// (y el que no lleva concepto) descuenta `paid`; no se confunde con un préstamo.
test("meta.concepto='pago' sigue contando como paid", function () {
  const state = engine.createInitialState();
  postTrade(state, 'Chiqui', 25, '2026-02-01');
  engine.appendMovement(state, {
    date: '2026-02-20',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: 25, rateAt: 1 },
    note: 'Pago a Chiqui',
    meta: { person: 'Chiqui', concepto: 'pago' }
  });
  const p = engine.personLedger(state, fxVes(1200)).Chiqui;
  assertEq(p.paid, 25, 'paid');
  assertEq(p.prestamos, 0, 'un pago no es un préstamo');
  assertEq(p.balance, 0, 'balance = 25 − 25');
  // Y sin `concepto` (movimientos viejos) se comporta igual.
  const viejo = engine.createInitialState();
  postTrade(viejo, 'Chiqui', 25, '2026-02-01');
  engine.appendMovement(viejo, {
    date: '2026-02-20',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: 25 },
    meta: { person: 'Chiqui' }
  });
  assertEq(engine.personLedger(viejo, fxVes(1200)).Chiqui.paid, 25, 'paid sin concepto');
});

// [10] Sin `fx` no se puede revaluar el tipo B: se valora a su tasa de origen, se avisa
// y NO se lanza. Con `fx` (1.200) se revalúa: 100.000 / 1.200 = 83,333.
test('personLedger sin fx y préstamo tipo B: aviso y no lanza', function () {
  const state = engine.createInitialState();
  postPrestamoB(state, { monto: 100000, tasaOrigen: 1000 });
  const sinFx = engine.personLedger(state); // sin fx: firma antigua, no debe romperse
  assertEq(sinFx.Ana.prestamos, 100, 'prestamos a tasa de origen = 100.000 / 1.000');
  assertEq(sinFx.Ana.balance, -100, 'balance con el valor de origen');
  assertEq(sinFx.warnings.length, 1, 'aviso');
  assertEq(sinFx.warnings[0], 'prestamos tipo B sin fx: valorados a su tasa de origen', 'texto del aviso');
  assertEq(Object.keys(sinFx).indexOf('warnings'), -1, 'warnings NO aparece al recorrer las personas');
  const conFx = engine.personLedger(state, fxVes(1200));
  assertNear(conFx.Ana.prestamos, 83.333, 1e-3, 'prestamos revaluados = 100.000 / 1.200');
  assertNear(conFx.Ana.balance, -83.333, 1e-3, 'balance revaluado');
  assertEq(conFx.warnings.length, 0, 'con fx no hay aviso');
});

// [11] `balance()`: el préstamo NO es un pago. Base 100 → tercero 25 y diezmo 7,5;
// pagar 5 a Chiqui deja tercero 20 (25 − 5) y diezmo 7,5 → total 27,5. Prestarle
// además 50 no toca el pasivo: lo pendiente sale en `receivablesUsd`.
test('balance: prestar 50 no baja el pasivo (el pago de 5 sí) y suma 50 a receivablesUsd', function () {
  const state = engine.createInitialState();
  const fx = fxVes(1200);
  postTradeBase100(state, 'Chiqui');
  postPago(state, { monto: 5 });
  const antes = engine.balance(state, fx);
  assertNear(antes.liabilities.tercero, 20, 1e-9, 'tercero = 25 − 5 pagados');
  assertNear(antes.liabilities.diezmo, 7.5, 1e-9, 'el pago a Chiqui no toca el diezmo');
  assertNear(antes.liabilities.total, 27.5, 1e-9, 'total = 20 + 7,5');
  assertEq(antes.receivablesUsd, 0, 'sin préstamos no hay nada por cobrar');
  postPrestamoA(state, { monto: 50, date: '2026-02-10' });
  const despues = engine.balance(state, fx);
  assertNear(despues.liabilities.tercero, 20, 1e-9, 'el préstamo NO baja el tercero');
  assertNear(despues.liabilities.diezmo, 7.5, 1e-9, 'ni el diezmo');
  assertNear(despues.liabilities.total, 27.5, 1e-9, 'pasivo total intacto tras prestar 50');
  assertNear(despues.receivablesUsd, 50, 1e-9, 'por cobrar = lo prestado pendiente');
});

// [12] Cobrar 20 de los 50: lo pendiente baja a 30 y el pasivo (20 + 7,5) no cambia,
// porque un cobro devuelve dinero, no paga la deuda del 25 %/diezmo.
test('balance: tras cobrar 20 quedan 30 por cobrar y el pasivo no cambia', function () {
  const state = engine.createInitialState();
  const fx = fxVes(1200);
  postTradeBase100(state, 'Chiqui');
  postPago(state, { monto: 5 });
  postPrestamoA(state, { monto: 50, date: '2026-02-10' });
  postCobro(state, { monto: 20, rateAt: 1, date: '2026-02-20' });
  const b = engine.balance(state, fx);
  assertNear(b.receivablesUsd, 30, 1e-9, 'por cobrar = 50 − 20 cobrados');
  assertNear(b.liabilities.tercero, 20, 1e-9, 'tercero sigue en 20');
  assertNear(b.liabilities.diezmo, 7.5, 1e-9, 'diezmo sigue en 7,5');
  assertNear(b.liabilities.total, 27.5, 1e-9, 'total sigue en 27,5');
});

// [13] El patrimonio usa el «por cobrar» como término propio: prestar convierte
// efectivo en un derecho de cobro, así que sale de `assetsUsd` y entra aquí.
test('equityUsd = assetsUsd + receivablesUsd − liabilities.total', function () {
  const state = engine.createInitialState();
  const fx = fxVes(1200);
  postTradeBase100(state, 'Chiqui');
  postPago(state, { monto: 5 });
  postPrestamoA(state, { monto: 50, date: '2026-02-10' });
  postCobro(state, { monto: 20, rateAt: 1, date: '2026-02-20' });
  const b = engine.balance(state, fx);
  assertNear(b.equityUsd, b.assetsUsd + b.receivablesUsd - b.liabilities.total, 1e-6, 'identidad del patrimonio');
  assert(b.receivablesUsd > 0, 'el libro tiene préstamo vivo: receivablesUsd > 0');
});

// [14] Sin préstamos el campo existe y vale 0, y el patrimonio vuelve a ser
// activos − pasivos (no hay derecho de cobro que compensar).
test('sin préstamos: receivablesUsd 0 y equityUsd = assetsUsd − liabilities.total', function () {
  const vacio = engine.balance(engine.createInitialState(), fxVes(1200));
  assertEq(vacio.receivablesUsd, 0, 'libro vacío: receivablesUsd 0');
  const state = engine.createInitialState();
  postTradeBase100(state, 'Chiqui');
  postPago(state, { monto: 5 });
  const b = engine.balance(state, fxVes(1200));
  assertEq(b.receivablesUsd, 0, 'sin préstamos: receivablesUsd 0');
  assertNear(b.equityUsd, b.assetsUsd - b.liabilities.total, 1e-6, 'patrimonio = activos − pasivos');
});

// [15] Identidad global del libro. En `personLedger` cada persona acumula lo que se le
// debe (25 % + diezmo), lo ya pagado y sus préstamos cobrados/pendientes:
//   Σ balance = Σ owed25 + Σ owedDiezmo − Σ paid − Σ(prestamos − cobros)
// Σ owed25 es el tercero del balance, Σ owedDiezmo el diezmo y Σ paid lo que resta el
// pasivo, así que los tres primeros términos son `liabilities.tercero + diezmo`.
// Σ(prestamos − cobros) es exactamente lo que queda por cobrar de los préstamos, salvo
// el ruido de los ya cobrados (±0,01 USD por préstamo, de ahí la tolerancia de 0,02).
// Por eso restar `receivablesUsd` cierra la identidad: la misma deuda vista persona a
// persona y vista como pasivo + derecho de cobro del negocio.
test('identidad global: Σ personLedger().balance = tercero + diezmo − receivablesUsd', function () {
  const state = engine.createInitialState();
  const fx = fxVes(1200);
  postTradeBase100(state, 'Chiqui');
  postTrade(state, 'Ana', 30, '2026-02-02');
  postPago(state, { monto: 5 });
  postPrestamoA(state, { monto: 50, date: '2026-02-10' });
  postCobro(state, { monto: 20, rateAt: 1, date: '2026-02-20' });
  const b = engine.balance(state, fx);
  const libro = engine.personLedger(state, fx);
  const suma = Object.keys(libro).reduce(function (acc, nombre) { return acc + libro[nombre].balance; }, 0);
  assert(Object.keys(libro).length >= 3, 'el libro tiene Chiqui, Ana e Iglesia');
  assertNear(suma, b.liabilities.tercero + b.liabilities.diezmo - b.receivablesUsd, 0.02, 'Σ saldos de personas');
});

console.log('');
console.log('===== PRÉSTAMOS: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');process.exit(failed > 0 ? 1 : 0);
