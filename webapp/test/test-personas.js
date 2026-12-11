/* Pruebas de PERSONAS — `node test/test-personas.js`.
 *
 * Cada trade guarda en `meta.case` el 25 % (`tercero`), el diezmo (`diezmo`) y, desde
 * el pase anterior, el nombre de quien lo manda (`terceroNombre`). Las cuentas de
 * persona NO son cuentas reales: `personLedger` y `personReport` las DERIVAN del libro
 * (no se guarda estado nuevo) y los pagos se restan porque llevan `meta.person`.
 *
 * Cubre: libro vacío, 25 % por persona, la deuda única del diezmo ('Iglesia'), suma de
 * varios trades, pago que baja el saldo, informe ordenado (trades + pagos), importes sin
 * basura decimal y el informe de una persona inexistente (ceros, sin lanzar). Del pase 2:
 * valor EXACTO del 25 % (`meta.case.raw`) que cuadra con `balance().liabilities`, deuda
 * con tercero pero SIN nombre ('Sin asignar'), pagos desde cuentas que no son USD
 * (nativo / `rateAt`) y el pasivo global que baja al pagar.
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
  if (!(Math.abs(got - want) <= eps)) throw new Error((msg || '') + ': esperado ' + want + ' ±' + eps + ', obtenido ' + got);
}

/* Sumas de los agregados de personLedger: contra estas cifras se comprueba que el
 * reparto por personas cuadre con el pasivo global de `balance()`. */
function sumaDe(libro, campo) {
  return Object.keys(libro).reduce(function (n, name) { return n + libro[name][campo]; }, 0);
}

/* Postea una operación con el caso ya calculado (el motor no recalcula el 25 %). */
function postOperation(state, opts) {
  const caseMeta = {
    pair: opts.pair || ['USD', 'VES'],
    base: opts.base != null ? opts.base : 100,
    tercero: opts.tercero != null ? opts.tercero : 25,
    diezmo: opts.diezmo != null ? opts.diezmo : 7.5
  };
  if (opts.terceroNombre) caseMeta.terceroNombre = opts.terceroNombre;
  // `raw` es el valor sin redondear del caso (lo que el motor real guarda en meta.case).
  if (opts.raw) caseMeta.raw = { tercero: opts.raw.tercero, diezmo: opts.raw.diezmo != null ? opts.raw.diezmo : caseMeta.diezmo };
  return engine.appendMovement(state, {
    date: opts.date || '2026-02-10',
    type: 'operation',
    in: { account: 'zelle', currency: 'USD', amount: 100 },
    out: { account: null, currency: 'VES', amount: 28000 },
    note: 'Caso USD→VES',
    meta: { case: caseMeta }
  });
}

/* Pago a una persona: retiro de la cuenta con `meta.person`. */
function postPago(state, nombre, monto, date) {
  return engine.appendMovement(state, {
    date: date || '2026-02-20',
    type: 'withdrawal',
    out: { account: 'zelle', currency: 'USD', amount: monto },
    note: 'Pago a ' + nombre,
    meta: { person: nombre }
  });
}

/* Pago desde una cuenta que NO es USD: el monto va en la moneda de la cuenta y
 * `rateAt` registra la tasa (unitsPerUsd) del día, igual que hace la app. */
function postPagoNativo(state, nombre, monto, opts) {
  const o = opts || {};
  const out = { account: o.cuenta || 'provincial', currency: o.currency || 'VES', amount: monto };
  if (o.rateAt != null) out.rateAt = o.rateAt;
  return engine.appendMovement(state, {
    date: o.date || '2026-02-20',
    type: 'withdrawal',
    out: out,
    note: 'Pago a ' + nombre,
    meta: { person: nombre }
  });
}

/* Basura de coma flotante: nada más allá de los decimales con los que se redondea. */
function decimals(v) {
  const s = String(v);
  if (s.indexOf('.') < 0) return 0;
  return s.split('.')[1].length;
}
function limpio(v, dec) {
  return decimals(v) <= dec && Math.abs(v - Math.round(v * Math.pow(10, dec)) / Math.pow(10, dec)) < 1e-9;
}

console.log('\n=== Personas: 25 % por persona, diezmo y pagos (derivados del libro) ===');

// [1] Libro vacío: no hay personas.
test('sin movimientos personLedger devuelve un objeto sin personas', function () {
  const state = engine.createInitialState();
  const libro = engine.personLedger(state);
  assert(libro && typeof libro === 'object', 'personLedger debe devolver un objeto');
  assertEq(Object.keys(libro).length, 0, 'personas');
});

// [2] Una operación con terceroNombre: el 25 % es de esa persona.
test("operación con tercero 25 y terceroNombre 'Chiqui' → owed25 25, balance 25", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25 });
  const libro = engine.personLedger(state);
  assert(libro.Chiqui, 'falta Chiqui');
  assertEq(libro.Chiqui.name, 'Chiqui', 'name');
  assertEq(libro.Chiqui.owed25, 25, 'owed25');
  assertEq(libro.Chiqui.balance, 25, 'balance');
  assertEq(libro.Chiqui.paid, 0, 'paid');
  assertEq(libro.Chiqui.trades, 1, 'trades');
  assertEq(libro.Chiqui.owedDiezmo, 0, 'owedDiezmo de la persona (el diezmo es de la iglesia)');
});

// [3] El diezmo es una sola deuda: 'Iglesia' aparece sin terceroNombre.
test("operación con diezmo 7.5 → 'Iglesia' con owedDiezmo 7.5", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5 });
  const libro = engine.personLedger(state);
  assert(libro.Iglesia, "falta 'Iglesia' con owedDiezmo > 0");
  assertEq(libro.Iglesia.owedDiezmo, 7.5, 'owedDiezmo');
  assertEq(libro.Iglesia.balance, 7.5, 'balance de la iglesia');
  assertEq(libro.Iglesia.owed25, 0, 'owed25 de la iglesia');
});

test("sin diezmo no aparece 'Iglesia'", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 0 });
  const libro = engine.personLedger(state);
  assert(!libro.Iglesia, "'Iglesia' no debe existir sin diezmo");
});

// [4] Varias operaciones de la misma persona se suman.
test('dos operaciones de Chiqui (25 y 10) → owed25 35 y trades 2', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, date: '2026-02-10' });
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 10, date: '2026-02-11' });
  postOperation(state, { terceroNombre: 'Ana', tercero: 5, date: '2026-02-12' });
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.owed25, 35, 'owed25 de Chiqui');
  assertEq(libro.Chiqui.trades, 2, 'trades de Chiqui');
  assertEq(libro.Ana.owed25, 5, 'owed25 de Ana (no se mezcla)');
  assertEq(libro.Ana.trades, 1, 'trades de Ana');
});

// [5] Un pago baja el saldo: paid 20 sobre 35 → balance 15.
test('pago de 20 con meta.person Chiqui → paid 20, balance 15', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 0, date: '2026-02-10' });
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 10, diezmo: 0, date: '2026-02-11' });
  postPago(state, 'Chiqui', 20);
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.paid, 20, 'paid');
  assertEq(libro.Chiqui.owed25, 35, 'owed25 (el pago no borra el 25 % acumulado)');
  assertEq(libro.Chiqui.balance, 15, 'balance');
});

test('pago mayor que la deuda → balance negativo (te debe)', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 10, diezmo: 0 });
  postPago(state, 'Chiqui', 15);
  assertEq(engine.personLedger(state).Chiqui.balance, -5, 'balance');
});

// [6] Informe: trades y pagos ordenados por fecha y luego por seq.
test('personReport devuelve trades y payments ordenados por fecha y seq', function () {
  const state = engine.createInitialState();
  const mv3 = postOperation(state, { terceroNombre: 'Chiqui', tercero: 10, diezmo: 2, date: '2026-03-01' });
  const mv1 = postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 5, date: '2026-02-01' });
  const mv2 = postOperation(state, { terceroNombre: 'Chiqui', tercero: 5, diezmo: 1, date: '2026-02-01' });
  const pago2 = postPago(state, 'Chiqui', 4, '2026-03-05');
  const pago1 = postPago(state, 'Chiqui', 6, '2026-02-25');
  postOperation(state, { terceroNombre: 'Ana', tercero: 99, diezmo: 0, date: '2026-02-01' });
  const rep = engine.personReport(state, 'Chiqui');
  assertEq(rep.name, 'Chiqui', 'name');
  assertEq(rep.trades.length, 3, 'trades (solo los de Chiqui)');
  assertEq(rep.trades[0].seq, mv1.seq, 'trade 0 = el de fecha más antigua');
  assertEq(rep.trades[1].seq, mv2.seq, 'trade 1 = mismo día, seq mayor');
  assertEq(rep.trades[2].seq, mv3.seq, 'trade 2 = el más reciente');
  // `pair` se copia tal cual del libro (array [origen, destino]).
  assert(Array.isArray(rep.trades[0].pair), 'pair del trade debe ser el array del libro');
  assertEq(rep.trades[0].pair.join('/'), 'USD/VES', 'pair del trade');
  assertEq(rep.trades[0].base, 100, 'base del trade');
  assertEq(rep.trades[0].tercero, 25, 'tercero del trade');
  assertEq(rep.trades[0].diezmo, 5, 'diezmo del trade');
  assertEq(rep.owed25, 40, 'owed25');
  assertEq(rep.owedDiezmo, 0, 'owedDiezmo de la persona');
  assertEq(rep.paid, 10, 'paid');
  assertEq(rep.balance, 30, 'balance');
  assertEq(rep.payments.length, 2, 'payments');
  assertEq(rep.payments[0].seq, pago1.seq, 'payment 0 = el más antiguo');
  assertEq(rep.payments[1].seq, pago2.seq, 'payment 1 = el más reciente');
  assertEq(rep.payments[0].amount, 6, 'monto del pago');
  assertEq(rep.payments[0].account, 'zelle', 'cuenta del pago');
  // El informe y la lista no pueden mostrar cifras distintas.
  const libro = engine.personLedger(state);
  assertEq(rep.owed25, libro.Chiqui.owed25, 'owed25 igual al de personLedger');
  assertEq(rep.balance, libro.Chiqui.balance, 'balance igual al de personLedger');
  assertEq(rep.trades.length, libro.Chiqui.trades, 'trades igual al de personLedger');
});

test("personReport('Iglesia') detalla el diezmo de todos los trades", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5, date: '2026-02-01' });
  postOperation(state, { terceroNombre: 'Ana', tercero: 10, diezmo: 2.5, date: '2026-02-02' });
  const rep = engine.personReport(state, 'Iglesia');
  assertEq(rep.trades.length, 2, 'trades de la iglesia (todos)');
  assertEq(rep.owedDiezmo, 10, 'owedDiezmo');
  assertEq(rep.balance, 10, 'balance');
  assertEq(rep.owed25, 0, 'owed25 de la iglesia');
});

// [7] Importes redondeados: nada de 25.000000000000004.
test('importes sin basura decimal (tercero round2, diezmo round3)', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 0.1, diezmo: 0.1 });
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 0.2, diezmo: 0.2 });
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 0.3, diezmo: 0.4 });
  postPago(state, 'Chiqui', 0.1);
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.owed25, 0.6, 'owed25 redondeado');
  assertEq(libro.Iglesia.owedDiezmo, 0.7, 'owedDiezmo redondeado');
  assertEq(libro.Chiqui.paid, 0.1, 'paid redondeado');
  assertEq(libro.Chiqui.balance, 0.5, 'balance redondeado');
  ['Chiqui', 'Iglesia'].forEach(function (nombre) {
    const p = libro[nombre];
    assert(limpio(p.owed25, 2), nombre + '.owed25 con decimales sucios: ' + p.owed25);
    assert(limpio(p.owedDiezmo, 3), nombre + '.owedDiezmo con decimales sucios: ' + p.owedDiezmo);
    assert(limpio(p.paid, 2), nombre + '.paid con decimales sucios: ' + p.paid);
    assert(limpio(p.balance, 3), nombre + '.balance con decimales sucios: ' + p.balance);
  });
  const rep = engine.personReport(state, 'Chiqui');
  rep.trades.forEach(function (t) {
    assert(limpio(t.base, 2), 'base sucia: ' + t.base);
    assert(limpio(t.tercero, 2), 'tercero sucio: ' + t.tercero);
    assert(limpio(t.diezmo, 3), 'diezmo sucio: ' + t.diezmo);
  });
  assertEq(rep.owed25, 0.6, 'owed25 del informe');
});

// [8] Persona inexistente: ceros y arrays vacíos, sin lanzar.
test('personReport de una persona inexistente no lanza y devuelve ceros', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5 });
  const rep = engine.personReport(state, 'Nadie');
  assertEq(rep.name, 'Nadie', 'name');
  assertEq(rep.trades.length, 0, 'trades');
  assertEq(rep.payments.length, 0, 'payments');
  assertEq(rep.owed25, 0, 'owed25');
  assertEq(rep.owedDiezmo, 0, 'owedDiezmo');
  assertEq(rep.paid, 0, 'paid');
  assertEq(rep.balance, 0, 'balance');
});

test('personLedger y personReport están en el API público del motor', function () {
  assertEq(typeof engine.personLedger, 'function', 'personLedger');
  assertEq(typeof engine.personReport, 'function', 'personReport');
});

// ============================================================
// Pase 2: valor exacto, deuda sin dueño y pagos valorados en USD
// ============================================================

// [9] Se acumula `meta.case.raw` (exacto, igual que balance()): el 25 % con decimales
// no se pierde en el camino y la suma de las personas es el pasivo del balance.
test('tercero 25.004 (raw exacto): owed25 exacto y la suma == balance().liabilities', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5, raw: { tercero: 25.004, diezmo: 7.5 }, date: '2026-02-10' });
  postOperation(state, { terceroNombre: 'Ana', tercero: 10, diezmo: 2.5, raw: { tercero: 10.5, diezmo: 2.5 }, date: '2026-02-11' });
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.owed25, 25.004, 'owed25 exacto de Chiqui (no el 25 redondeado)');
  assertEq(libro.Ana.owed25, 10.5, 'owed25 de Ana');
  const bal = engine.balance(state);
  assertNear(sumaDe(libro, 'owed25'), bal.liabilities.tercero, 1e-9, 'suma de owed25 == liabilities.tercero');
  assertNear(sumaDe(libro, 'owedDiezmo'), bal.liabilities.diezmo, 1e-9, 'suma de owedDiezmo == liabilities.diezmo');
  // El detalle del informe sigue legible (2 decimales) aunque el total sea exacto.
  const rep = engine.personReport(state, 'Chiqui');
  assertEq(rep.trades[0].tercero, 25, 'detalle del trade redondeado a 2 decimales');
  assertEq(rep.owed25, 25.004, 'total del informe desde el valor exacto');
});

// [10] Un tercero sin nombre no puede desaparecer: cae en 'Sin asignar' y el total cuadra.
test("trade con tercero > 0 y sin terceroNombre → 'Sin asignar' con ese importe", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5, date: '2026-02-10' });
  postOperation(state, { tercero: 12.5, diezmo: 2.5, date: '2026-02-11' }); // movimiento viejo, sin nombre
  const libro = engine.personLedger(state);
  assert(libro['Sin asignar'], "falta 'Sin asignar' (deuda sin dueño)");
  assertEq(libro['Sin asignar'].owed25, 12.5, 'owed25 sin asignar');
  assertEq(libro['Sin asignar'].trades, 1, 'trades sin asignar');
  assertEq(libro['Sin asignar'].owedDiezmo, 0, "'Sin asignar' no cobra diezmo");
  assertEq(libro.Iglesia.owedDiezmo, 10, 'Iglesia sigue cobrando todo el diezmo');
  assertEq(libro.Chiqui.owed25 + libro['Sin asignar'].owed25, 37.5, 'Chiqui + Sin asignar = 25 % de los trades');
  const bal = engine.balance(state);
  assertNear(sumaDe(libro, 'owed25'), bal.liabilities.tercero, 1e-9, 'la suma con Sin asignar == liabilities.tercero');
  assertEq(engine.personReport(state, 'Sin asignar').owed25, 12.5, "el informe de 'Sin asignar' muestra su deuda");
});

test("un trade con tercero 0 y sin nombre no crea 'Sin asignar'", function () {
  const state = engine.createInitialState();
  postOperation(state, { tercero: 0, diezmo: 2.5 });
  assert(!engine.personLedger(state)['Sin asignar'], "sin tercero no hay 'Sin asignar'");
});

// [11] El pago viene en la moneda de la cuenta y la deuda en USD: se convierte (nativo / tasa).
test('pago desde cuenta VES con rateAt → paid en USD (nativo / tasa)', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 0, date: '2026-02-10' });
  postPagoNativo(state, 'Chiqui', 27500, { cuenta: 'provincial', currency: 'VES', rateAt: 1100 }); // 25 USD
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.paid, 25, 'paid en USD (27.500 VES / 1.100 VES/USD)');
  assertEq(libro.Chiqui.balance, 0, 'la deuda se salda en USD, no en bolívares');
  assertEq(engine.balance(state).liabilities.tercero, 0, 'el pasivo global baja los mismos 25 USD');
});

// [12] Al pagar, el pasivo global baja (no se queda con el 100 % de la deuda).
test('tras pagar 25 de una deuda de 25, liabilities.tercero baja 25 y queda en 0', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 0, date: '2026-02-10' });
  const antes = engine.balance(state);
  assertEq(antes.liabilities.tercero, 25, 'pasivo tercero antes del pago');
  postPago(state, 'Chiqui', 25);
  const despues = engine.balance(state);
  assertEq(despues.liabilities.tercero, 0, 'pasivo tercero tras pagar los 25');
  assertEq(despues.liabilities.total, 0, 'total recalculado tras el pago');
  assertEq(despues.equityUsd, despues.assetsUsd, 'patrimonio = activos − pasivos (sin pasivo)');
  const libro = engine.personLedger(state);
  assertEq(libro.Chiqui.balance, 0, 'la persona queda al día');
  assertNear(sumaDe(libro, 'owed25') - libro.Chiqui.paid, despues.liabilities.tercero, 1e-9, 'neto de personas == pasivo');
});

test('pago con céntimos de más: el pasivo no queda negativo (−0,00x → 0)', function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 0, date: '2026-02-10' });
  postPago(state, 'Chiqui', 25.004);
  const bal = engine.balance(state);
  assertEq(bal.liabilities.tercero, 0, 'resto de redondeo fijado en 0');
  assertEq(bal.liabilities.total, 0, 'total sin negativo');
});

// [13] El pago a la iglesia baja el diezmo, no el tercero.
test("pago a 'Iglesia' baja liabilities.diezmo y no toca el tercero", function () {
  const state = engine.createInitialState();
  postOperation(state, { terceroNombre: 'Chiqui', tercero: 25, diezmo: 7.5, date: '2026-02-10' });
  assertEq(engine.balance(state).liabilities.diezmo, 7.5, 'diezmo antes del pago');
  postPago(state, 'Iglesia', 7.5);
  const bal = engine.balance(state);
  assertEq(bal.liabilities.diezmo, 0, 'diezmo tras el pago');
  assertEq(bal.liabilities.tercero, 25, 'el pago a la iglesia no toca el tercero');
  const libro = engine.personLedger(state);
  assertEq(libro.Iglesia.paid, 7.5, 'paid de Iglesia');
  assertEq(libro.Iglesia.balance, 0, 'Iglesia queda al día');
});

// ============================================================
// Reporte
// ============================================================

console.log('');
console.log('===== PERSONAS: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
