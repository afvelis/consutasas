/* Pruebas de TESORERÍA — `node test/test-tesoreria.js`.
 *
 * `treasury(state, fx)` valora cada cuenta REAL con el MÉTODO DEL COSTE PROMEDIO
 * PONDERADO, recorriendo los movimientos en orden de `seq`:
 *   entrada: units += amount;                       costUsd += amount / tasa
 *   salida (largo): realizada += amount/tasa − amount · (costUsd/units)
 *   salida (sin existencias): abre un CORTO (units y costUsd negativos, sin realizada)
 *   cubrir corto (entrada): realizada += cubierto · (costUsd/units) − cubierto/tasa
 * `marketUsd` = units / fx.unitsPerUsd; `unrealized` = marketUsd − costUsd;
 * `total` = unrealized + realized. La tasa de cada pata es su `rateAt` (tasa del día)
 * y solo si falta se usa la tasa actual de `fx` (con aviso si tampoco hay).
 *
 * Fixture FICTICIO (fixture:true, no es mercado): CLP 900/1130, PEN 3,5/3,7,
 * VES 1000/1100, MXN 19/20, COP 4000/4200 y eurRef 0,9. Todas las cifras esperadas
 * están calculadas a mano en el comentario de cada check.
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
function assertNull(got, msg) { if (got !== null) throw new Error((msg || '') + ': esperado null, obtenido ' + got); }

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

function entrada(state, cuenta, currency, amount, rateAt, date) {
  return engine.appendMovement(state, {
    date: date || '2026-02-01',
    type: 'contribution',
    in: { account: cuenta, currency: currency, amount: amount, rateAt: rateAt }
  });
}
function salida(state, cuenta, currency, amount, rateAt, date) {
  return engine.appendMovement(state, {
    date: date || '2026-02-02',
    type: 'withdrawal',
    out: { account: cuenta, currency: currency, amount: amount, rateAt: rateAt }
  });
}
/* Suma de las filas de cuenta de una moneda (cifras ya redondeadas de `treasury`). */
function sumaCuentas(res, currency, campo) {
  return Object.keys(res.accounts).reduce(function (n, id) {
    var a = res.accounts[id];
    if (currency && a.currency !== currency) return n;
    if (a[campo] == null) return n;
    return n + a[campo];
  }, 0);
}

// ============================================================
// Coste promedio en largo
// ============================================================

// [1] Una sola entrada: el coste de origen es la tasa del día (rateAt).
test('entrada de 1.000 CLP a rateAt 985: units 1000, costUsd 1,015, avgRate 985', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1000, 985);
  const a = engine.treasury(state, FX).accounts.chile;
  assertEq(a.units, 1000, 'units');
  // costUsd = 1000 / 985 = 1,0152284… → 1,015 (USD que costaron las 1.000 CLP)
  assertEq(a.costUsd, 1.015, 'costUsd');
  // avgRate = units / costUsd = 1000 / 1,0152284… = 985
  assertEq(a.avgRate, 985, 'avgRate');
  // marketUsd = 1000 / 1130 (venta CLP del fixture) = 0,8849557… → 0,885
  assertEq(a.marketUsd, 0.885, 'marketUsd');
  // unrealized = 0,8849557… − 1,0152284… = −0,1302727… → −0,13
  assertEq(a.unrealized, -0.13, 'unrealized');
  assertEq(a.realized, 0, 'realized');
  assertEq(a.short, false, 'no es corto');
});

// [2] Variación NO realizada: mismo coste, tasas de mercado distintas.
test('985.000 CLP a 985 (=1.000 USD) con CLP a 1.130: marketUsd 871,681 y unrealized −128,319', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985);
  const res = engine.treasury(state, FX);
  const a = res.accounts.chile;
  // costUsd = 985.000 / 985 = 1.000 USD exactos
  assertEq(a.costUsd, 1000, 'costUsd');
  // marketUsd = 985.000 / 1.130 = 871,6814159… → 871,681
  assertEq(a.marketUsd, 871.681, 'marketUsd');
  // unrealized = 871,6814159… − 1.000 = −128,3185840… → −128,319
  assertEq(a.unrealized, -128.319, 'unrealized');
  assertEq(a.realized, 0, 'realized');
  assertEq(a.total, -128.319, 'total = unrealized + realized');
  assertEq(res.totals.unrealized, -128.319, 'totals.unrealized');
});

// [3] Variación realizada al vender al coste promedio.
test('salida de 500.000 CLP a rateAt 1.130: realized −65,136, units 485.000, costUsd 492,386', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985);
  salida(state, 'chile', 'CLP', 500000, 1130);
  const a = engine.treasury(state, FX).accounts.chile;
  // costOut = 500.000 · (1.000/985.000) = 500.000/985 = 507,6142131…
  // valueOut = 500.000 / 1.130 = 442,4778761…
  // realized = 442,4778761… − 507,6142131… = −65,1363370… → −65,136
  assertEq(a.realized, -65.136, 'realized');
  assertEq(a.units, 485000, 'units = 985.000 − 500.000');
  // costUsd = 1.000 − 507,6142131… = 492,3857868… → 492,386
  assertEq(a.costUsd, 492.386, 'costUsd');
  // avgRate = 485.000 / 492,3857868… = 985: vender al promedio no cambia el promedio
  assertEq(a.avgRate, 985, 'avgRate');
});

// [4] Promedio PONDERADO por unidades, no media simple de tasas.
test('dos entradas a tasas distintas: avgRate es el promedio ponderado (947,368421 ≠ 950)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1000, 900, '2026-02-01');
  entrada(state, 'chile', 'CLP', 1000, 1000, '2026-02-02');
  const a = engine.treasury(state, FX).accounts.chile;
  // units = 1.000 + 1.000 = 2.000
  assertEq(a.units, 2000, 'units');
  // costUsd = 1.000/900 + 1.000/1.000 = 1,1111111… + 1 = 2,1111111… → 2,111
  assertEq(a.costUsd, 2.111, 'costUsd');
  // avgRate = 2.000 / 2,1111111… = 947,3684210… → 947,368421 (la media simple daría 950)
  assertEq(a.avgRate, 947.368421, 'avgRate ponderado');
  assert(947.368421 !== 950, 'no es la media simple de 900 y 1000');
});

// [5] Cuenta vaciada del todo: sin residuos de coma flotante.
test('cuenta vaciada: units 0 y costUsd 0 exactos (residuo −1,8e−15 fijado)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 79420, 9446, '2026-02-01');
  entrada(state, 'chile', 'CLP', 21534, 4153, '2026-02-02');
  salida(state, 'chile', 'CLP', 100954, 9446, '2026-02-03');
  const a = engine.treasury(state, FX).accounts.chile;
  // costUsd antes de la salida = 79.420/9.446 + 21.534/4.153 = 8,4077916… + 5,1851673… = 13,5929590…
  // costOut = 100.954 · (13,5929590…/100.954) = 13,5929590… y el resto queda en −1,8e−15
  // → la regla units <= 1e−9 fija los DOS en 0 exacto.
  assertEq(a.units, 0, 'units');
  assertEq(a.costUsd, 0, 'costUsd sin residuo');
  assertEq(a.short, false, 'plana, no corta');
  // realized = 100.954/9.446 − 13,5929590… = 10,6874867… − 13,5929590… = −2,9054733… → −2,905
  assertEq(a.realized, -2.905, 'realized');
  assertEq(a.marketUsd, 0, 'marketUsd 0');
  assertEq(a.avgRate, null, 'sin unidades no hay tasa de coste');
});

// [6] `acc.opening` heredado: entrada a la tasa ACTUAL y aviso explícito.
test('acc.opening = 100 heredado: cuenta como entrada a la tasa actual y deja warning', function () {
  const state = engine.createInitialState();
  engine.accountById(state, 'chile').opening = 100;
  const res = engine.treasury(state, FX);
  const a = res.accounts.chile;
  assertEq(a.units, 100, 'units = 100 (apertura heredada)');
  // costUsd = 100 / 1.130 (venta CLP actual) = 0,0884955… → 0,088
  assertEq(a.costUsd, 0.088, 'costUsd a la tasa actual');
  assertEq(a.avgRate, 1130, 'avgRate = 100 / 0,0884955… = 1.130');
  assert(res.warnings.indexOf('opening sin tasa historica: chile') >= 0, 'warning esperado, warnings=' + JSON.stringify(res.warnings));
});

// [7] Cuenta sin movimientos: ceros y no lanza.
test('cuenta sin movimientos: units 0, costUsd 0, unrealized 0 y no lanza', function () {
  const state = engine.createInitialState();
  const res = engine.treasury(state, FX);
  const a = res.accounts.mexico;
  assertEq(a.units, 0, 'units');
  assertEq(a.costUsd, 0, 'costUsd');
  assertEq(a.marketUsd, 0, 'marketUsd');
  assertEq(a.unrealized, 0, 'unrealized');
  assertEq(a.realized, 0, 'realized');
  assertEq(a.total, 0, 'total');
  assertEq(a.avgRate, null, 'avgRate');
  // Sin `fx` tampoco lanza: la valoración queda en null + aviso (no se cuenta como 0).
  const sinFx = engine.treasury(state);
  assertEq(sinFx.accounts.mexico.units, 0, 'units sin fx');
  assertEq(sinFx.accounts.mexico.marketUsd, null, 'marketUsd null sin fx');
  assert(sinFx.warnings.length > 0, 'sin fx debe avisar');
  // Estado vacío / nulo: ceros, sin lanzar.
  assertEq(engine.treasury(null, FX).totals.costUsd, 0, 'estado nulo no lanza');
});

// [8] Agregados por moneda y totales = suma de las cuentas (tolerancia 1e−6).
test('byCurrency y totals suman igual que las cuentas de esa moneda', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1000000, 900);      // 1.111,111… USD de coste
  entrada(state, 'chile', 'CLP', 250000, 1130);      // + 221,2389… USD
  salida(state, 'chile', 'CLP', 600000, 1100);       // realizada parcial
  entrada(state, 'provincial', 'VES', 500000, 1000); // 500 USD
  salida(state, 'provincial', 'VES', 120000, 1100);  // realizada parcial
  entrada(state, 'peru', 'PEN', 400, 3.5);           // 114,2857… USD
  const res = engine.treasury(state, FX);
  ['CLP', 'VES', 'PEN', 'USD'].forEach(function (code) {
    ['units', 'costUsd', 'marketUsd', 'unrealized', 'realized', 'total'].forEach(function (campo) {
      assertNear(res.byCurrency[code][campo], sumaCuentas(res, code, campo), 1e-6,
        'byCurrency.' + code + '.' + campo + ' vs suma de cuentas');
    });
  });
  ['units', 'costUsd', 'marketUsd', 'unrealized', 'realized', 'total'].forEach(function (campo) {
    assertNear(res.totals[campo], sumaCuentas(res, null, campo), 1e-6, 'totals.' + campo);
  });
  assert(res.totals.costUsd > 0, 'hay coste acumulado');
  assert(res.totals.marketUsd > 0, 'hay valoración de mercado');
});

// [9] Trade completo VES→PEN por `executeCase`: no rompe y los totales cuadran.
test('trade VES→PEN completo: las dos patas se valoran y los totals cuadran', function () {
  const state = engine.createInitialState();
  // Cierre de 2026-02-01 en Perú (500 PEN a 3,5 = 142,8571428… USD) para que la
  // entrega del trade salga de existencias y no abra un corto.
  entrada(state, 'peru', 'PEN', 500, 3.5, '2026-02-01');
  const exec = engine.executeCase(state, FX, {
    pair: ['VES', 'PEN'], direction: 'AB', deposit: 100000,
    date: '2026-02-05', depositAccount: 'provincial', deliverAccount: 'peru'
  });
  assert(exec.ok, 'executeCase ok: ' + JSON.stringify(exec.error));
  const res = engine.treasury(state, FX);
  const ves = res.accounts.provincial;
  const pen = res.accounts.peru;
  // Depósito 100.000 VES con compra VES 1.000 → costUsd = 100.000/1.000 = 100 USD
  assertEq(ves.units, 100000, 'VES units');
  assertEq(ves.costUsd, 100, 'VES costUsd');
  assertEq(ves.realized, 0, 'VES sin realizada (solo entra)');
  // Entrega = round2(100.000/1.000 · 3,7 · (1 − 0,07)) = round2(344,10) = 344,1 PEN a rateAt 3,7
  assertEq(pen.units, 155.9, 'PEN units = 500 − 344,1');
  // costOut = 344,1 · (142,8571428…/500) = 344,1 · 0,2857142… = 98,3142857…
  // costUsd = 142,8571428… − 98,3142857… = 44,5428571… → 44,543
  assertEq(pen.costUsd, 44.543, 'PEN costUsd');
  // realized = 344,1/3,7 − 98,3142857… = 93 − 98,3142857… = −5,3142857… → −5,314
  assertEq(pen.realized, -5.314, 'PEN realizada');
  // totals = 100 + 44,543 = 144,543; y coincide con la suma de las dos cuentas.
  assertEq(res.totals.costUsd, 144.543, 'totals.costUsd');
  assertNear(res.totals.costUsd, ves.costUsd + pen.costUsd, 1e-6, 'totals vs suma de cuentas');
  assertNear(res.totals.realized, ves.realized + pen.realized, 1e-6, 'realizada total');
  assertEq(res.byCurrency.VES.units, 100000, 'byCurrency.VES.units');
  assertEq(res.byCurrency.PEN.units, 155.9, 'byCurrency.PEN.units');
  assertEq(res.warnings.indexOf('descubierto: peru'), -1, 'sin descubierto: la entrega salió de existencias');
});

// [10] Redondeo de salida: importes monetarios con 3 decimales como máximo.
test('los importes devueltos no tienen más de 3 decimales (units/avgRate 6)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1234567, 917);
  salida(state, 'chile', 'CLP', 234567, 1101);
  entrada(state, 'provincial', 'VES', 987654, 1013);
  entrada(state, 'peru', 'PEN', 777, 3.61);
  const res = engine.treasury(state, FX);
  const tresDecimales = function (v, etiqueta) {
    assert(typeof v === 'number' && isFinite(v), etiqueta + ' no numérico (' + v + ')');
    assert(Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, etiqueta + ' con más de 3 decimales: ' + v);
  };
  const seisDecimales = function (v, etiqueta) {
    assert(typeof v === 'number' && isFinite(v), etiqueta + ' no numérico (' + v + ')');
    assert(Math.abs(v * 1e6 - Math.round(v * 1e6)) < 1e-6, etiqueta + ' con más de 6 decimales: ' + v);
  };
  const money = ['costUsd', 'marketUsd', 'unrealized', 'realized', 'total'];
  Object.keys(res.accounts).forEach(function (id) {
    money.forEach(function (campo) { tresDecimales(res.accounts[id][campo], id + '.' + campo); });
    seisDecimales(res.accounts[id].units, id + '.units');
    if (res.accounts[id].avgRate != null) seisDecimales(res.accounts[id].avgRate, id + '.avgRate');
  });
  Object.keys(res.byCurrency).forEach(function (code) {
    money.forEach(function (campo) { tresDecimales(res.byCurrency[code][campo], code + '.' + campo); });
    seisDecimales(res.byCurrency[code].units, code + '.units');
  });
  money.forEach(function (campo) { tresDecimales(res.totals[campo], 'totals.' + campo); });
});

// ============================================================
// Descubierto (corto): entregar lo que no se tiene es DEUDA, no ganancia
// ============================================================

// [11] Corto completo y su cobertura: misma fórmula, signo correcto.
test('corto: salida 100 a 2 y entrada 100 a 4 → realized +25, units 0, costUsd 0', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  const corto = engine.treasury(state, FX).accounts.peru;
  // units = −100; costUsd = −100/2 = −50 (cobrados por el corto); realized 0
  assertEq(corto.units, -100, 'units cortas');
  assertEq(corto.costUsd, -50, 'costUsd negativo (deuda)');
  assertEq(corto.realized, 0, 'abrir corto no realiza nada');
  assertEq(corto.short, true, 'short');
  assertEq(corto.avgRate, null, 'avgRate solo en largo');
  entrada(state, 'peru', 'PEN', 100, 4, '2026-02-02');
  const a = engine.treasury(state, FX).accounts.peru;
  // sellPrice = −50/−100 = 0,5 USD por unidad; realized = 100·0,5 − 100/4 = 50 − 25 = +25
  assertEq(a.realized, 25, 'realized al cubrir');
  assertEq(a.units, 0, 'units');
  assertEq(a.costUsd, 0, 'costUsd');
  assertEq(a.short, false, 'plano tras cubrir');
});

// [12] Cobertura parcial: queda deuda y se realiza solo la parte cubierta.
test('cubrir parcialmente: salida 100 a 2 y entrada 40 a 2,5 → realized +4 y quedan −60', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  entrada(state, 'peru', 'PEN', 40, 2.5, '2026-02-02');
  const a = engine.treasury(state, FX).accounts.peru;
  // cubierto = 40; sellPrice = 0,5; realized = 40·0,5 − 40/2,5 = 20 − 16 = +4
  assertEq(a.realized, 4, 'realized de lo cubierto');
  // costUsd = −50 + 40·0,5 = −30; units = −100 + 40 = −60
  assertEq(a.costUsd, -30, 'costUsd');
  assertEq(a.units, -60, 'units');
  assertEq(a.short, true, 'sigue corta');
});

// [13] Cruzar de corto a largo con una entrada mayor que la deuda.
test('cortar a largo pasando por cero: corto 100 a 2 y entrada 160 a 4 → +25 realizado y 60 de largo a 4', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  entrada(state, 'peru', 'PEN', 160, 4, '2026-02-02');
  const a = engine.treasury(state, FX).accounts.peru;
  // cubierto = 100 → realized = 100·0,5 − 100/4 = 50 − 25 = +25; resto = 60
  assertEq(a.realized, 25, 'realized');
  assertEq(a.units, 60, 'units largas');
  // costUsd = 60/4 = 15 → avgRate = 60/15 = 4
  assertEq(a.costUsd, 15, 'costUsd');
  assertEq(a.avgRate, 4, 'avgRate del tramo largo');
  assertEq(a.short, false, 'ya no está corta');
});

// [14] Salida en largo mayor que las existencias: cierra al promedio y abre corto.
test('salida de 150 con solo 100 en largo: realized −25 y el resto abre corto con aviso', function () {
  const state = engine.createInitialState();
  entrada(state, 'peru', 'PEN', 100, 2, '2026-02-01');   // costUsd 50, unitCost 0,5
  salida(state, 'peru', 'PEN', 150, 4, '2026-02-02');
  const res = engine.treasury(state, FX);
  const a = res.accounts.peru;
  // cerrado = 100: realized = 100/4 − 100·0,5 = 25 − 50 = −25
  assertEq(a.realized, -25, 'realized de lo que había');
  // resto = 50 abre corto: units = −50; costUsd = −50/4 = −12,5
  assertEq(a.units, -50, 'units cortas por el excedente');
  assertEq(a.costUsd, -12.5, 'costUsd de la deuda');
  assertEq(a.short, true, 'short');
  assert(res.warnings.indexOf('descubierto: peru') >= 0, 'warning de descubierto, warnings=' + JSON.stringify(res.warnings));
});

// ============================================================
// Robustez: orden de `seq`, avisos de tasa y opening negativo
// ============================================================

// [15] Movimientos DESORDENADOS en el array: mismo resultado que ordenados.
test('movimientos desordenados (seq 3,1,2) dan el MISMO resultado que ordenados', function () {
  const ordenado = engine.createInitialState();
  const m1 = entrada(ordenado, 'chile', 'CLP', 1000, 900, '2026-02-01');
  const m2 = salida(ordenado, 'chile', 'CLP', 400, 1100, '2026-02-02');
  const m3 = entrada(ordenado, 'chile', 'CLP', 600, 1000, '2026-02-03');
  const a = engine.treasury(ordenado, FX).accounts.chile;

  const desordenado = engine.createInitialState();
  desordenado.movements = [m3, m1, m2]; // seq 3, 1, 2: el array no va en orden cronológico
  assertEq(desordenado.movements[0].seq, 3, 'el array de prueba va desordenado (seq 3 primero)');
  const b = engine.treasury(desordenado, FX).accounts.chile;

  ['units', 'costUsd', 'avgRate', 'marketUsd', 'unrealized', 'realized', 'total'].forEach(function (campo) {
    assertNear(b[campo], a[campo], 1e-9, 'desordenado vs ordenado: ' + campo);
  });
  // Comprobación de que el orden importa de verdad: con seq 1,2,3 el promedio es 947,368421.
  assertEq(a.avgRate, 947.368421, 'avgRate del caso ordenado');
});

// [16] Pata sin `rateAt` con moneda presente en fx: se avisa de la tasa actual.
test('pata sin rateAt con CLP en fx: warning "sin rateAt" (valorada a la tasa actual)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1000, undefined);
  const res = engine.treasury(state, FX);
  const hit = res.warnings.filter(function (w) { return w.indexOf('sin rateAt') >= 0; });
  assert(hit.length === 1, 'un warning "sin rateAt", warnings=' + JSON.stringify(res.warnings));
  assert(hit[0].indexOf('chile') >= 0 && hit[0].indexOf('CLP') >= 0, 'el aviso nombra cuenta y moneda: ' + hit[0]);
  // El valor usado NO cambia: sigue siendo la tasa actual (venta CLP 1.130).
  assertEq(res.accounts.chile.costUsd, 0.885, 'costUsd = 1.000 / 1.130');
  assertEq(res.accounts.chile.avgRate, 1130, 'avgRate a la tasa actual');
});

// [17] `acc.opening` negativo: descubierto inicial, no se descarta en silencio.
test('acc.opening = −50: units negativas y warning "opening negativo"', function () {
  const state = engine.createInitialState();
  engine.accountById(state, 'chile').opening = -50;
  const res = engine.treasury(state, FX);
  const a = res.accounts.chile;
  assertEq(a.units, -50, 'units negativas (descubierto inicial)');
  // costUsd = −50 / 1.130 (venta CLP actual) = −0,0442477… → −0,044
  assertEq(a.costUsd, -0.044, 'costUsd de la deuda a la tasa actual');
  assertEq(a.short, true, 'short');
  assertEq(a.avgRate, null, 'en corto no hay tasa de coste');
  assert(res.warnings.indexOf('opening negativo tratado como descubierto: chile') >= 0,
    'warning de opening negativo, warnings=' + JSON.stringify(res.warnings));
  assert(res.warnings.indexOf('opening sin tasa historica: chile') >= 0, 'se mantiene el aviso de opening sin tasa');
});

// [18] Pata sin `rateAt` y sin fx: el fallback a 1 USD/unidad deja constancia en `warnings`.
test('pata sin rateAt y sin fx: el warning "1 USD/unidad" llega a warnings de treasury', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 1000, undefined);
  const res = engine.treasury(state); // sin fx: no hay tasa de mercado ni actual
  const hit = res.warnings.filter(function (w) { return w.indexOf('1 USD/unidad') >= 0; });
  assert(hit.length === 1, 'el aviso del fallback está en warnings, warnings=' + JSON.stringify(res.warnings));
  assert(hit[0].indexOf('CLP') >= 0 && hit[0].indexOf('chile') >= 0, 'nombra moneda y cuenta: ' + hit[0]);
  // Valor usado: 1 USD por unidad ⇒ costUsd = 1.000 / 1 = 1.000
  assertEq(res.accounts.chile.costUsd, 1000, 'costUsd con el fallback a 1');
  assertNull(res.accounts.chile.marketUsd, 'marketUsd null sin fx');
});

// ============================================================
// Aviso `descubierto`: refleja el estado en que la cuenta TERMINA la pasada
// ============================================================

// [19] Corto abierto y cubierto por completo: al terminar plano NO queda aviso.
test('corto cerrado: salida 100 a 2 + entrada 100 a 4 → units 0 y sin aviso de descubierto', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  entrada(state, 'peru', 'PEN', 100, 4, '2026-02-02');
  const res = engine.treasury(state, FX);
  // El aviso se emite al final de la pasada: si la deuda se cubrió, no hay nada que avisar.
  assertEq(res.accounts.peru.units, 0, 'la cuenta termina plana');
  assertEq(res.accounts.peru.short, false, 'short false al terminar plana');
  assertEq(res.warnings.indexOf('descubierto: peru'), -1,
    'sin aviso de descubierto si el corto se cerró, warnings=' + JSON.stringify(res.warnings));
});

// [20] Corto que sigue ABIERTO al terminar: el aviso sí está.
test('corto abierto: salida 100 a 2 sin cubrir → aviso "descubierto: peru"', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  const res = engine.treasury(state, FX);
  assertEq(res.accounts.peru.units, -100, 'sigue corta');
  assert(res.warnings.indexOf('descubierto: peru') >= 0,
    'aviso de descubierto con la deuda abierta, warnings=' + JSON.stringify(res.warnings));
});

// [21] Corto parcialmente cubierto: queda deuda, el aviso se mantiene.
test('corto parcialmente cubierto: salida 100 a 2 + entrada 40 a 2,5 → queda −60 y aviso', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  entrada(state, 'peru', 'PEN', 40, 2.5, '2026-02-02');
  const res = engine.treasury(state, FX);
  assertEq(res.accounts.peru.units, -60, 'queda deuda de 60');
  assert(res.warnings.indexOf('descubierto: peru') >= 0,
    'aviso de descubierto con deuda pendiente, warnings=' + JSON.stringify(res.warnings));
});

// [22] Corto cerrado + otra cuenta sana: no hay nada que avisar en toda la pasada.
test('corto cerrado + cuenta sana: warnings vacío', function () {
  const state = engine.createInitialState();
  salida(state, 'peru', 'PEN', 100, 2, '2026-02-01');
  entrada(state, 'peru', 'PEN', 100, 4, '2026-02-02');
  entrada(state, 'provincial', 'VES', 100000, 1000, '2026-02-02');
  const res = engine.treasury(state, FX);
  assertEq(res.accounts.peru.units, 0, 'peru termina plana');
  assertEq(res.accounts.provincial.units, 100000, 'provincial en largo');
  assertEq(res.warnings.length, 0, 'sin avisos, warnings=' + JSON.stringify(res.warnings));
});

// ============================================================
console.log('');
console.log('===== TESORERIA: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
