/* Pruebas del CORTE MENSUAL — `node test/test-corte.js`.
 *
 * `corteMensual(state, fx, 'YYYY-MM', snapshots)` responde «cómo fue el mes» reutilizando lo
 * que ya existe: el resultado sale de los `meta.case` de las operaciones del mes y la
 * variación de tesorería sale por DIFERENCIA entre `treasury` del libro truncado al INICIO
 * del mes y al CIERRE (`movements` filtrados por fecha; `settings`, `accounts` y `periods` se
 * comparten y el libro original no se muta). Ninguna fórmula se recalcula: `treasury` y
 * `personLedger` se usan tal cual. El cuarto parámetro (`snapshots`, como lo guarda la app en
 * `ct_fx_snap`) valora cada extremo con la tasa de cierre de SU mes; sin él los dos extremos
 * usan `fx` y la variación no realizada de un mes pasado no mide el movimiento de la moneda.
 *
 * Fixture FICTICIO (fixture:true, no es mercado): CLP 900/1.130, VES 1.000/1.100,
 * PEN 3,5/3,7, COP 4.000/4.200, MXN 19/20 y eurRef 0,9. Las cifras esperadas están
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
/* Igualdad hasta el ruido de coma flotante: los importes cuadran, no los bits. */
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

/* Operación con el caso ya calculado (el motor no recalcula el 25 %): es lo que la app
 * deja en `meta.case` al registrar un trade. */
function postOperacion(state, opts) {
  const o = opts || {};
  const base = o.base != null ? o.base : 100;
  const tercero = o.tercero != null ? o.tercero : 25;
  const diezmo = o.diezmo != null ? o.diezmo : 7.5;
  const neto = o.neto != null ? o.neto : 67.5;
  const caseMeta = {
    pair: o.pair || ['USD', 'VES'],
    grossUsd: o.grossUsd != null ? o.grossUsd : 1000,
    base: base, tercero: tercero, diezmo: diezmo, neto: neto
  };
  if (o.terceroNombre) caseMeta.terceroNombre = o.terceroNombre;
  return engine.appendMovement(state, {
    date: o.date || '2026-12-10',
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 1000 },
    out: { account: null, currency: 'VES', amount: 28000 },
    note: 'Caso USD→VES',
    meta: { case: caseMeta }
  });
}

function postPago(state, nombre, monto, date) {
  return engine.appendMovement(state, {
    date: date || '2026-12-20',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: monto },
    note: 'Pago a ' + nombre,
    meta: { person: nombre }
  });
}

function entrada(state, cuenta, currency, amount, rateAt, date) {
  return engine.appendMovement(state, {
    date: date || '2026-11-05',
    type: 'contribution',
    in: { account: cuenta, currency: currency, amount: amount, rateAt: rateAt }
  });
}

function salida(state, cuenta, currency, amount, rateAt, date) {
  return engine.appendMovement(state, {
    date: date || '2026-12-05',
    type: 'withdrawal',
    out: { account: cuenta, currency: currency, amount: amount, rateAt: rateAt }
  });
}

console.log('\n=== Corte mensual: resultado del mes, tesorería por diferencia y pendientes ===');

// [1] Libro vacío: ceros en todo y ninguna persona, sin lanzar.
test('libro vacío → ceros en las operaciones, tesorería en 0 y personas vacío', function () {
  const state = engine.createInitialState();
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.periodo, '2026-12', 'periodo');
  assertEq(corte.trades, 0, 'trades');
  assertEq(corte.volumenUsd, 0, 'volumenUsd');
  assertEq(corte.baseUsd, 0, 'baseUsd');
  assertEq(corte.terceroUsd, 0, 'terceroUsd');
  assertEq(corte.diezmoUsd, 0, 'diezmoUsd');
  assertEq(corte.netoUsd, 0, 'netoUsd');
  assertEq(corte.tesoreria.inicio.marketUsd, 0, 'marketUsd al inicio');
  assertEq(corte.tesoreria.cierre.marketUsd, 0, 'marketUsd al cierre');
  assertEq(corte.tesoreria.variacionNoRealizada, 0, 'variación no realizada');
  assertEq(corte.tesoreria.variacionRealizada, 0, 'variación realizada');
  assertEq(corte.tesoreria.variacionTotal, 0, 'variación total');
  assertEq(Object.keys(corte.personas).length, 0, 'personas');
  assertEq(corte.diezmoPendiente, 0, 'diezmoPendiente');
  assertEq(corte.terceroPendiente, 0, 'terceroPendiente');
  assert(Array.isArray(corte.warnings), 'warnings es un array');
});

// [2] El corte solo cuenta las operaciones DE SU MES (dos en diciembre, una en noviembre).
test('dos operaciones en dic-2026 y una en nov-2026 → el corte de diciembre cuenta 2 trades; el de noviembre, 1', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-11-15', grossUsd: 500 });
  postOperacion(state, { date: '2026-12-03', grossUsd: 1000 });
  postOperacion(state, { date: '2026-12-20', grossUsd: 2000 });
  assertEq(engine.corteMensual(state, FX, '2026-12').trades, 2, 'trades de diciembre');
  assertEq(engine.corteMensual(state, FX, '2026-11').trades, 1, 'trades de noviembre');
});

// [3] Volumen = suma de grossUsd del mes; base/tercero/diezmo/neto = suma de meta.case.
test('diciembre: volumenUsd = 3.000 (1.000 + 2.000) y base/tercero/diezmo/neto suman el caso', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-03', grossUsd: 1000, base: 40, tercero: 10, diezmo: 3, neto: 27 });
  postOperacion(state, { date: '2026-12-20', grossUsd: 2000, base: 60, tercero: 15, diezmo: 4.5, neto: 40.5 });
  const corte = engine.corteMensual(state, FX, '2026-12');
  // volumen = 1.000 + 2.000 = 3.000 · base = 40 + 60 = 100 · tercero = 10 + 15 = 25
  // diezmo = 3 + 4,5 = 7,5 · neto = 27 + 40,5 = 67,5
  assertEq(corte.volumenUsd, 3000, 'volumenUsd');
  assertEq(corte.baseUsd, 100, 'baseUsd');
  assertEq(corte.terceroUsd, 25, 'terceroUsd');
  assertEq(corte.diezmoUsd, 7.5, 'diezmoUsd');
  assertEq(corte.netoUsd, 67.5, 'netoUsd');
  assertEq(corte.trades, 2, 'trades');
});

// [4] Variación NO realizada del mes = cambio de la NO REALIZADA (marketUsd − costUsd),
//     no del valor de mercado: 1.000 USD de coste en CLP (985.000 unidades a rateAt 985)
//     con el CLP a 1.130 en `fx` → marketUsd 871,681, no realizada −128,319.
//     Diciembre, sin movimientos, compara el mismo libro consigo mismo y da 0.
test('entrada de 985.000 CLP a rateAt 985 con CLP a 1.130 → variación no realizada −128,319 en noviembre y 0 en diciembre', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const nov = engine.corteMensual(state, FX, '2026-11');
  // costUsd = 985.000 / 985 = 1.000 USD; marketUsd = 985.000 / 1.130 = 871,6814…
  // no realizada = 871,6814159… − 1.000 = −128,3185840… → −128,319
  assertEq(nov.tesoreria.inicio.marketUsd, 0, 'valor al inicio de noviembre');
  assertNear(nov.tesoreria.cierre.marketUsd, 871.681, 1e-9, 'valor al cierre de noviembre');
  assertNear(nov.tesoreria.variacionNoRealizada, -128.319, 1e-9, 'variación no realizada de noviembre');
  const dic = engine.corteMensual(state, FX, '2026-12');
  // Sin movimientos en diciembre, inicio y cierre son la misma valoración: diferencia 0.
  assertEq(dic.tesoreria.variacionNoRealizada, 0, 'variación no realizada de diciembre');
});

// [5] Variación REALIZADA: vender en diciembre por debajo del coste realiza la pérdida.
test('venta en diciembre que realiza pérdida → variación realizada de diciembre ≠ 0 y la de noviembre 0', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  salida(state, 'chile', 'CLP', 500000, 1130, '2026-12-05');
  // realized = 500.000/1.130 − 500.000/985 = 442,4778761… − 507,6142131… = −65,1363370…
  const dic = engine.corteMensual(state, FX, '2026-12');
  assertNear(dic.tesoreria.variacionRealizada, -65.136, 1e-9, 'variación realizada de diciembre');
  const nov = engine.corteMensual(state, FX, '2026-11');
  assertEq(nov.tesoreria.variacionRealizada, 0, 'variación realizada de noviembre');
});

// [6] Personas al cierre del mes: quien cobra en diciembre NO está en el corte de
//     noviembre y SÍ en el de diciembre.
test('una persona que cobra en diciembre no aparece en el corte de noviembre y sí en el de diciembre', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-10', terceroNombre: 'Chiqui', base: 100, tercero: 25, diezmo: 7.5 });
  const nov = engine.corteMensual(state, FX, '2026-11');
  assertEq(Object.keys(nov.personas).length, 0, 'personas al cierre de noviembre');
  assertEq(nov.terceroPendiente, 0, 'terceroPendiente de noviembre');
  const dic = engine.corteMensual(state, FX, '2026-12');
  assert(dic.personas.Chiqui, 'falta Chiqui al cierre de diciembre');
  assertEq(dic.personas.Chiqui.owed25, 25, 'owed25 de Chiqui');
  assertEq(dic.personas.Chiqui.balance, 25, 'balance de Chiqui');
  assertEq(dic.personas.Chiqui.paid, 0, 'paid de Chiqui');
  assertEq(dic.personas.Chiqui.owedDiezmo, 0, 'owedDiezmo de Chiqui (el diezmo es de la iglesia)');
});

test('personas con saldo 0 al cierre no aparecen en el corte', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-10', terceroNombre: 'Chiqui', tercero: 25, diezmo: 0 });
  postPago(state, 'Chiqui', 25, '2026-12-20');
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(Object.keys(corte.personas).length, 0, 'personas (Chiqui quedó a 0)');
  assertEq(corte.terceroPendiente, 0, 'terceroPendiente');
});

// [7] Reparto del pendiente: el saldo de 'Iglesia' es diezmo, el resto es tercero.
test("'Iglesia' va a diezmoPendiente (7,5) y Chiqui a terceroPendiente (25)", function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-10', terceroNombre: 'Chiqui', base: 100, tercero: 25, diezmo: 7.5 });
  postOperacion(state, { date: '2026-12-11', terceroNombre: 'Ana', base: 40, tercero: 10, diezmo: 3 });
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.personas.Iglesia.owedDiezmo, 10.5, 'owedDiezmo de Iglesia (7,5 + 3)');
  assertEq(corte.diezmoPendiente, 10.5, 'diezmoPendiente = saldo de Iglesia');
  assertEq(corte.terceroPendiente, 35, 'terceroPendiente = Chiqui 25 + Ana 10');
});

test('un saldo negativo NO resta el pendiente (solo suman los saldos positivos)', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-10', terceroNombre: 'Chiqui', tercero: 25, diezmo: 0 });
  postOperacion(state, { date: '2026-12-11', terceroNombre: 'Ana', tercero: 10, diezmo: 0 });
  postPago(state, 'Chiqui', 40, '2026-12-20'); // Chiqui queda en −15 (él debe)
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.personas.Chiqui.balance, -15, 'balance de Chiqui');
  assertEq(corte.terceroPendiente, 10, 'terceroPendiente = solo Ana');
});

// [8] Mes sin movimientos (pero con libro anterior): ceros, sin lanzar. El pendiente
//     NO es del mes: se informa al cierre y acumula lo anterior (por eso aquí no se mira).
test('mes sin movimientos → ceros en el resultado y variación total 0', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-10-10' });
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.trades, 0, 'trades');
  assertEq(corte.volumenUsd, 0, 'volumenUsd');
  assertEq(corte.tesoreria.variacionNoRealizada, 0, 'variación no realizada');
  assertEq(corte.tesoreria.variacionRealizada, 0, 'variación realizada');
  assertEq(corte.tesoreria.variacionTotal, 0, 'variación total');
});

// [9] Fecha inválida: no pertenece a ningún mes y no rompe el corte.
test('un movimiento con fecha inválida se ignora y el corte del mes sigue funcionando', function () {
  const state = engine.createInitialState();
  postOperacion(state, { date: '2026-12-03', grossUsd: 1000 });
  // appendMovement rechaza fechas imposibles: se inyecta a mano (libro manipulado).
  state.movements.push({
    seq: state.movements.length + 1, date: '2026-12-32', type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 999 }, out: null,
    note: 'fecha imposible', meta: { case: { grossUsd: 999, base: 9, tercero: 2, diezmo: 1, neto: 6 } }
  });
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.trades, 1, 'trades (la fecha inválida no cuenta)');
  assertEq(corte.volumenUsd, 1000, 'volumenUsd (sin los 999 de la fecha inválida)');
  assertEq(corte.baseUsd, 100, 'baseUsd');
  // El valor de mercado al cierre solo trae la entrada válida (1.000 USD), no los 999.
  assertEq(corte.tesoreria.cierre.marketUsd, 1000, 'marketUsd al cierre');
});

test('fecha null (legado v1) tampoco rompe el corte', function () {
  const state = engine.createInitialState();
  state.movements.push({
    seq: 1, date: null, type: 'legacy',
    in: { account: 'zelle', currency: 'USD', amount: 50 }, out: null,
    note: 'legado sin fecha', meta: {}
  });
  const corte = engine.corteMensual(state, FX, '2026-12');
  assertEq(corte.trades, 0, 'trades');
  assertEq(corte.tesoreria.variacionTotal, 0, 'variación total');
});

// [10] La variación total es exactamente la suma de las dos variaciones.
test('variacionTotal == variacionNoRealizada + variacionRealizada (1e-9)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  salida(state, 'chile', 'CLP', 500000, 1130, '2026-12-05');
  const dic = engine.corteMensual(state, FX, '2026-12');
  assertNear(dic.tesoreria.variacionTotal,
    dic.tesoreria.variacionNoRealizada + dic.tesoreria.variacionRealizada, 1e-9, 'diciembre');
  const nov = engine.corteMensual(state, FX, '2026-11');
  assertNear(nov.tesoreria.variacionTotal,
    nov.tesoreria.variacionNoRealizada + nov.tesoreria.variacionRealizada, 1e-9, 'noviembre');
});

// [11] Comprar moneda con USD DENTRO del mes sube el valor de mercado por el importe
//      comprado, pero eso es CAPITAL APORTADO, no resultado: la variación del mes es
//      −128,319 (cambio de la no realizada) y NO +871,681 (cambio del valor de mercado).
test('comprar CLP con USD dentro del mes no suma el importe comprado a la variación: −128,319, no +871,681', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const nov = engine.corteMensual(state, FX, '2026-11').tesoreria;
  const cambioDeMercado = nov.cierre.marketUsd - nov.inicio.marketUsd;
  assertNear(cambioDeMercado, 871.681, 1e-9, 'el valor de mercado SÍ sube lo comprado');
  assertNear(nov.variacionNoRealizada, -128.319, 1e-9, 'la variación del mes es la de la no realizada');
  assert(nov.variacionNoRealizada !== cambioDeMercado, 'la variación no puede ser el cambio de mercado');
  // Los dos extremos se exponen completos para que el panel se explique solo.
  assertEq(nov.inicio.costUsd, 0, 'costUsd al inicio');
  assertEq(nov.cierre.costUsd, 1000, 'costUsd al cierre (1.000 USD comprados)');
  assertNear(nov.cierre.unrealized, -128.319, 1e-9, 'unrealized al cierre');
  assertNear(nov.cierre.total, -128.319, 1e-9, 'total al cierre = no realizada + realizada');
  assertNear(nov.variacionTotal, nov.cierre.total - nov.inicio.total, 1e-9, 'variación total = cierre.total − inicio.total');
});

// [12] Un mes en el que solo ENTRA capital (sin movimiento de tasas) no tiene resultado:
//      el aporte no se cuenta como ganancia.
test('mes en el que solo entra capital → variación no realizada 0 y realizada 0', function () {
  const state = engine.createInitialState();
  // 1.000 USD entran a la cuenta Zelle a tasa 1 (ni el coste ni el mercado se mueven por tasa).
  entrada(state, 'zelle', 'USD', 1000, 1, '2026-12-10');
  const dic = engine.corteMensual(state, FX, '2026-12').tesoreria;
  assertEq(dic.cierre.marketUsd, 1000, 'el valor al cierre sube lo aportado');
  assertEq(dic.variacionNoRealizada, 0, 'variación no realizada');
  assertEq(dic.variacionRealizada, 0, 'variación realizada');
  assertEq(dic.variacionTotal, 0, 'variación total');
});

// [13] El libro original NO se muta y una moneda sin tasa deja aviso.
test('el corte no muta el libro (los movimientos siguen todos)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  salida(state, 'chile', 'CLP', 500000, 1130, '2026-12-05');
  const antes = state.movements.length;
  engine.corteMensual(state, FX, '2026-11');
  assertEq(state.movements.length, antes, 'movimientos del libro');
});

test('sin tasa para una moneda del libro → aviso «sin tasa para XXX: moneda no valorada»', function () {
  const state = engine.createInitialState();
  const fxSinClp = engine.buildFx({
    fixture: true,
    generatedAt: FIXTURE.generatedAt,
    pairs: { VES: FIXTURE.pairs.VES, PEN: FIXTURE.pairs.PEN, COP: FIXTURE.pairs.COP, MXN: FIXTURE.pairs.MXN }
  });
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const corte = engine.corteMensual(state, fxSinClp, '2026-11');
  assert(corte.warnings.indexOf('sin tasa para CLP: moneda no valorada') >= 0,
    'falta el aviso de CLP en ' + JSON.stringify(corte.warnings));
});

// ==================== TASAS DE CIERRE POR MES (snapshots) ====================

/* Snapshot de tasas por mes tal como lo guarda la app en `ct_fx_snap`: el mapa
 * `unitsPerUsd` ya resuelto (misma dirección que `fx.unitsPerUsd`) y el `asOf` del
 * snapshot de tasas del que salió. Las monedas que no se sobreescriben van con la
 * tasa del fixture. */
function snapshotsDe(meses) {
  const base = Object.assign({}, FX.unitsPerUsd);
  const res = {};
  Object.keys(meses).forEach(function (mes) {
    res[mes] = {
      asOf: meses[mes].asOf,
      unitsPerUsd: Object.assign({}, base, meses[mes].unitsPerUsd),
      capturedAt: meses[mes].asOf
    };
  });
  return res;
}

// [14] CON snapshots de los dos meses, cada extremo se valora con la tasa de CIERRE de
//      su mes: la variación no realizada de diciembre mide el movimiento del CLP.
test('con snapshots de nov (CLP 1.008) y dic (CLP 1.012,83) → variación no realizada de diciembre −4,66', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const snaps = snapshotsDe({
    '2026-11': { asOf: '2026-11-30T12:00:00Z', unitsPerUsd: { CLP: 1008 } },
    '2026-12': { asOf: '2026-12-31T12:00:00Z', unitsPerUsd: { CLP: 1012.83 } }
  });
  // coste = 985.000 / 985 = 1.000 USD (no cambia dentro de diciembre)
  // inicio de dic (tasa de nov) = 985.000 / 1.008     = 977,1825396… → no realizada −22,8174603…
  // cierre de dic (tasa de dic) = 985.000 / 1.012,83  = 972,5225375… → no realizada −27,4774624…
  // variación no realizada = −27,4774624 − (−22,8174603) = −4,660002… → −4,66
  const dic = engine.corteMensual(state, FX, '2026-12', snaps);
  assertNear(dic.tesoreria.variacionNoRealizada, -4.66, 0.02, 'variación no realizada de diciembre');
  assertNear(dic.tesoreria.inicio.marketUsd, 977.183, 1e-3, 'valor al inicio de diciembre (tasa de noviembre)');
  assertNear(dic.tesoreria.cierre.marketUsd, 972.523, 1e-3, 'valor al cierre de diciembre (tasa de diciembre)');
  assertEq(dic.warnings.filter(function (w) { return w.indexOf('sin tasa de cierre') === 0; }).length, 0,
    'con los dos snapshots no queda ningún aviso de tasa de cierre: ' + JSON.stringify(dic.warnings));
});

// [15] SIN snapshots el corte mantiene su comportamiento actual: los dos extremos con la
//      tasa de hoy, variación 0 y los DOS avisos de «se usa la tasa actual».
test('sin snapshots → variación no realizada 0 y los dos avisos «sin tasa de cierre»', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const dic = engine.corteMensual(state, FX, '2026-12');
  // Los dos extremos se valoran con el mismo `fx` (CLP 1.130): no realizada al inicio
  // = al cierre = −128,319, así que la diferencia del mes es 0.
  assertEq(dic.tesoreria.variacionNoRealizada, 0, 'variación no realizada de diciembre');
  assert(dic.warnings.indexOf('sin tasa de cierre para 2026-11: se usa la tasa actual') >= 0,
    'falta el aviso del mes anterior en ' + JSON.stringify(dic.warnings));
  assert(dic.warnings.indexOf('sin tasa de cierre para 2026-12: se usa la tasa actual') >= 0,
    'falta el aviso del mes del corte en ' + JSON.stringify(dic.warnings));
});

// [16] El resultado dice de qué fecha es la tasa de cada extremo: el `asOf` del snapshot
//      cuando existe y `null` cuando se usó la tasa actual.
test('fx.inicioAsOf / fx.cierreAsOf = asOf del snapshot, o null con la tasa actual', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  const snaps = snapshotsDe({
    '2026-11': { asOf: '2026-11-30T12:00:00Z', unitsPerUsd: { CLP: 1008 } },
    '2026-12': { asOf: '2026-12-31T12:00:00Z', unitsPerUsd: { CLP: 1012.83 } }
  });
  const con = engine.corteMensual(state, FX, '2026-12', snaps);
  assertEq(con.fx.inicioAsOf, '2026-11-30T12:00:00Z', 'inicioAsOf con snapshot de noviembre');
  assertEq(con.fx.cierreAsOf, '2026-12-31T12:00:00Z', 'cierreAsOf con snapshot de diciembre');
  // Solo el mes anterior: el cierre cae en la tasa actual y lo dice.
  const soloNov = engine.corteMensual(state, FX, '2026-12', snapshotsDe({
    '2026-11': { asOf: '2026-11-30T12:00:00Z', unitsPerUsd: { CLP: 1008 } }
  }));
  assertEq(soloNov.fx.inicioAsOf, '2026-11-30T12:00:00Z', 'inicioAsOf con el snapshot de noviembre');
  assertEq(soloNov.fx.cierreAsOf, null, 'cierreAsOf sin snapshot de diciembre');
  const sin = engine.corteMensual(state, FX, '2026-12');
  assertEq(sin.fx.inicioAsOf, null, 'inicioAsOf sin snapshots');
  assertEq(sin.fx.cierreAsOf, null, 'cierreAsOf sin snapshots');
});

// [17] Con snapshots de los dos meses la variación total sigue siendo la suma de las dos
//      variaciones (y no el cambio del valor de mercado).
test('con snapshots de los dos meses, variacionTotal == variacionNoRealizada + variacionRealizada (1e-9)', function () {
  const state = engine.createInitialState();
  entrada(state, 'chile', 'CLP', 985000, 985, '2026-11-10');
  salida(state, 'chile', 'CLP', 500000, 1130, '2026-12-05');
  const snaps = snapshotsDe({
    '2026-11': { asOf: '2026-11-30T12:00:00Z', unitsPerUsd: { CLP: 1008 } },
    '2026-12': { asOf: '2026-12-31T12:00:00Z', unitsPerUsd: { CLP: 1012.83 } }
  });
  const dic = engine.corteMensual(state, FX, '2026-12', snaps);
  // realizada = 500.000/1.130 − 500.000/985 = 442,4778761… − 507,6142131… = −65,1363370… → −65,136
  assertNear(dic.tesoreria.variacionRealizada, -65.136, 1e-9, 'variación realizada de diciembre');
  assertNear(dic.tesoreria.variacionTotal,
    dic.tesoreria.variacionNoRealizada + dic.tesoreria.variacionRealizada, 1e-9, 'diciembre');
  assertNear(dic.tesoreria.variacionTotal, dic.tesoreria.cierre.total - dic.tesoreria.inicio.total, 1e-3,
    'la variación total sigue siendo el resultado del mes');
});

console.log('');
console.log('===== CORTE MENSUAL: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
