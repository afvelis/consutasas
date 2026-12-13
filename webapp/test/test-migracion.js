/* Pruebas de MIGRACIÓN DE CUENTAS de libros guardados — `node test/test-migracion.js`.
 *
 * Producción real: el libro del usuario tiene las 10 cuentas antiguas y `load()`
 * hacía `state.accounts = accounts` descartando `INITIAL_ACCOUNTS`, así que las 6
 * cuentas nuevas (zinli, provincial, mercantil, banesco, activo, venezuela) no
 * existían para el usuario. `migrarCuentas(state)` muta `state.accounts`:
 *   - añade una copia de cada definición que falte y NUNCA quita cuentas propias;
 *   - archiva `efectivo-ves` solo si su saldo nativo es 0 (±0.01); con saldo solo
 *     pierde `primary` y avisa (archivarla escondería ese dinero);
 *   - deja EXACTAMENTE una `primary` por moneda, no archivada.
 * No toca `movements`, `periods`, `settings` ni `acc.opening`, y es idempotente.
 * `load()` la aplica y persiste el estado solo cuando hubo cambios.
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

/* Libro de PRODUCCIÓN: las 10 cuentas antiguas, tal como las tenía el usuario
 * (sin `archived` y con `efectivo-ves` como primaria de VES). Fixture congelado. */
const OLD_ACCOUNTS = [
  { id: 'zelle',        name: 'Zelle',        currency: 'USD', country: 'US',   kind: 'bank',     primary: true },
  { id: 'panama',       name: 'Panamá',       currency: 'USD', country: 'PA',   kind: 'bank' },
  { id: 'binance',      name: 'Binance',      currency: 'USD', country: null,   kind: 'exchange' },
  { id: 'efectivo-usd', name: 'Efectivo USD', currency: 'USD', country: null,   kind: 'cash' },
  { id: 'efectivo-ves', name: 'Efectivo VES', currency: 'VES', country: 'VE',   kind: 'cash',     primary: true },
  { id: 'peru',         name: 'Perú',         currency: 'PEN', country: 'PE',   kind: 'bank',     primary: true },
  { id: 'colombia',     name: 'Colombia',     currency: 'COP', country: 'CO',   kind: 'bank',     primary: true },
  { id: 'chile',        name: 'Chile',        currency: 'CLP', country: 'CL',   kind: 'bank',     primary: true },
  { id: 'mexico',       name: 'México',       currency: 'MXN', country: 'MX',   kind: 'bank',     primary: true },
  { id: 'eur',          name: 'EUR',          currency: 'EUR', country: 'EU',   kind: 'bank',     primary: true }
];

const NUEVAS = ['zinli', 'provincial', 'mercantil', 'banesco', 'activo', 'venezuela'];
const copia = function (v) { return JSON.parse(JSON.stringify(v)); };

/* Estado guardado del usuario: settings/movements/periods por defecto + 10 cuentas viejas. */
function libroAntiguo() {
  const state = engine.createInitialState();
  state.accounts = copia(OLD_ACCOUNTS);
  return state;
}
function porId(state, id) { return engine.accountById(state, id); }

// ============================================================
// [1] Libro con solo las 10 antiguas -> 16 con las 6 nuevas
// ============================================================
console.log('[1] Libro con las 10 cuentas antiguas: se añaden las 6 nuevas');

test('tras migrar hay 16 cuentas', function () {
  const state = libroAntiguo();
  const r = engine.migrarCuentas(state);
  assertEq(state.accounts.length, 16, 'total de cuentas');
  assertEq(r.cambios.filter(function (c) { return /^añadida: /.test(c); }).length, 6, 'cambios «añadida»');
});

test('las 6 nuevas existen con la forma de INITIAL_ACCOUNTS (copia, no referencia)', function () {
  const state = libroAntiguo();
  engine.migrarCuentas(state);
  NUEVAS.forEach(function (id) {
    const def = engine.INITIAL_ACCOUNTS.filter(function (a) { return a.id === id; })[0];
    const acc = porId(state, id);
    assert(acc, 'falta la cuenta ' + id);
    assertEq(JSON.stringify(acc), JSON.stringify(def), 'forma de ' + id);
    assert(acc !== def, id + ' debe ser una copia, no la definición compartida');
  });
  assertEq(porId(state, 'provincial').currency, 'VES', 'moneda de provincial');
  assertEq(porId(state, 'zinli').kind, 'wallet', 'tipo de zinli');
});

test('cada añadida queda registrada en `cambios`', function () {
  const state = libroAntiguo();
  const r = engine.migrarCuentas(state);
  NUEVAS.forEach(function (id) {
    assert(r.cambios.indexOf('añadida: ' + id) >= 0, 'cambios sin «añadida: ' + id + '»');
  });
});

// ============================================================
// [2] efectivo-ves con saldo 0 -> archivada
// ============================================================
console.log('[2] efectivo-ves sin saldo: se archiva');

test('efectivo-ves con saldo 0 queda archived y sin primary', function () {
  const state = libroAntiguo();
  const r = engine.migrarCuentas(state);
  const acc = porId(state, 'efectivo-ves');
  assertEq(acc.archived, true, 'archived');
  assertEq(acc.primary, false, 'primary');
  assert(r.cambios.indexOf('archivada: efectivo-ves') >= 0, 'cambios sin «archivada: efectivo-ves»: ' + JSON.stringify(r.cambios));
  assertEq(engine.accountBalance(state, 'efectivo-ves').native, 0, 'saldo nativo');
});

// ============================================================
// [3] efectivo-ves con saldo 50 -> NO se archiva, avisa
// ============================================================
console.log('[3] efectivo-ves con saldo: NO se archiva y avisa');

test('efectivo-ves con saldo 50: no archivada, primary quitada y aviso', function () {
  const state = libroAntiguo();
  engine.appendMovement(state, { date: '2026-01-02', type: 'contribution', in: { account: 'efectivo-ves', currency: 'VES', amount: 50 } });
  const r = engine.migrarCuentas(state);
  const acc = porId(state, 'efectivo-ves');
  assert(acc.archived !== true, 'no debe quedar archivada (tiene dinero)');
  assertEq(acc.primary, false, 'primary');
  assert(r.cambios.indexOf('archivada: efectivo-ves') < 0, 'no debe registrar «archivada»');
  assert(r.avisos.some(function (a) { return /no se archivo/.test(a); }), 'falta el aviso: ' + JSON.stringify(r.avisos));
  assert(r.avisos.some(function (a) { return /saldo 50/.test(a); }), 'el aviso debe decir el saldo: ' + JSON.stringify(r.avisos));
  assertEq(engine.accountBalance(state, 'efectivo-ves').native, 50, 'el saldo sigue visible en la cuenta');
});

// ============================================================
// [4] Exactamente una primaria por moneda, no archivada
// ============================================================
console.log('[4] Exactamente una primaria por moneda (no archivada)');

test('una sola primaria por moneda y ninguna archivada', function () {
  const state = libroAntiguo();
  engine.migrarCuentas(state);
  const monedas = [];
  state.accounts.forEach(function (a) { if (monedas.indexOf(a.currency) < 0) monedas.push(a.currency); });
  assertEq(monedas.length, 7, 'monedas presentes');
  monedas.forEach(function (moneda) {
    const primarias = state.accounts.filter(function (a) { return a.currency === moneda && a.primary === true; });
    assertEq(primarias.length, 1, 'primarias de ' + moneda);
    assert(primarias[0].archived !== true, 'la primaria de ' + moneda + ' no debe estar archivada');
  });
  assertEq(porId(state, 'provincial').primary, true, 'VES debe quedar en provincial');
  assertEq(porId(state, 'zelle').primary, true, 'USD sigue en zelle');
});

// ============================================================
// [5] Idempotencia
// ============================================================
console.log('[5] Idempotencia: la segunda pasada no cambia nada');

test('segunda pasada devuelve cambios: [] y no altera accounts', function () {
  const state = libroAntiguo();
  engine.migrarCuentas(state);
  const antes = JSON.stringify(state.accounts);
  const r = engine.migrarCuentas(state);
  assertEq(r.cambios.length, 0, 'cambios de la segunda pasada');
  assertEq(JSON.stringify(state.accounts), antes, 'accounts cambió en la segunda pasada');
});

// ============================================================
// [6] Los movimientos no se tocan
// ============================================================
console.log('[6] Los movimientos no se tocan (cadena intacta)');

test('movements.length, chainHead y verifyChain idénticos antes y después', function () {
  const state = libroAntiguo();
  engine.appendMovement(state, { date: '2026-01-03', type: 'contribution', in: { account: 'peru', currency: 'PEN', amount: 100 } });
  engine.appendMovement(state, { date: '2026-01-04', type: 'transfer', in: { account: 'zelle', currency: 'USD', amount: 10 }, out: { account: 'binance', currency: 'USD', amount: 10 } });
  const movsAntes = JSON.stringify(state.movements);
  const lenAntes = state.movements.length;
  const headAntes = engine.chainHead(state.movements);
  engine.migrarCuentas(state);
  assertEq(state.movements.length, lenAntes, 'movements.length');
  assertEq(engine.chainHead(state.movements), headAntes, 'chainHead');
  assertEq(JSON.stringify(state.movements), movsAntes, 'contenido de movements');
  assertEq(engine.verifyChain(state.movements), true, 'verifyChain');
});

// ============================================================
// [7] Libro que ya tiene las 16
// ============================================================
console.log('[7] Libro que ya tiene las 16 cuentas: no cambia nada');

test('libro con las 16 definiciones intactas: cambios: [] y accounts igual', function () {
  const state = engine.createInitialState();
  const antes = JSON.stringify(state.accounts);
  const r = engine.migrarCuentas(state);
  assertEq(r.cambios.length, 0, 'cambios: ' + JSON.stringify(r.cambios));
  assertEq(r.avisos.length, 0, 'avisos: ' + JSON.stringify(r.avisos));
  assertEq(JSON.stringify(state.accounts), antes, 'accounts cambió con el libro ya migrado');
  assertEq(state.accounts.length, 16, 'total de cuentas');
});

// ============================================================
// [8] Cuenta propia del usuario
// ============================================================
console.log('[8] Cuenta propia (id ajeno): se conserva intacta');

test('mi-cuenta se conserva tal cual y se añaden las que falten', function () {
  const state = libroAntiguo();
  const propia = { id: 'mi-cuenta', name: 'Mi cuenta', currency: 'USD', country: null, kind: 'bank' };
  state.accounts.push(copia(propia));
  const r = engine.migrarCuentas(state);
  assertEq(JSON.stringify(porId(state, 'mi-cuenta')), JSON.stringify(propia), 'la cuenta propia cambió');
  NUEVAS.forEach(function (id) { assert(porId(state, id), 'falta la cuenta nueva ' + id); });
  assertEq(state.accounts.length, 17, 'total de cuentas');
  assertEq(r.cambios.length, 8, 'cambios (6 añadidas + archivada + primary de VES): ' + JSON.stringify(r.cambios));
});

// ============================================================
// [9] acc.opening heredado se conserva
// ============================================================
console.log('[9] acc.opening heredado: mismo saldo antes y después');

test('accountBalance idéntico antes y después de migrar', function () {
  const state = libroAntiguo();
  porId(state, 'zelle').opening = 1200;   // apertura heredada (libro viejo)
  porId(state, 'efectivo-ves').opening = 0;
  const antesZelle = engine.accountBalance(state, 'zelle').native;
  const antesVes = engine.accountBalance(state, 'efectivo-ves').native;
  engine.migrarCuentas(state);
  assertEq(porId(state, 'zelle').opening, 1200, 'acc.opening de zelle');
  assertEq(engine.accountBalance(state, 'zelle').native, antesZelle, 'saldo de zelle');
  assertEq(engine.accountBalance(state, 'efectivo-ves').native, antesVes, 'saldo de efectivo-ves');
  assertEq(antesZelle, 1200, 'la apertura cuenta como saldo');
});

// ============================================================
// [10] Libro vacío
// ============================================================
console.log('[10] Libro vacío (sin accounts): no lanza y devuelve las 16');

test('state sin accounts: no lanza y queda con las 16 cuentas', function () {
  const state = { settings: engine.defaultSettings(), movements: [], periods: {} };
  const r = engine.migrarCuentas(state);
  assertEq(state.accounts.length, 16, 'total de cuentas');
  assertEq(r.cambios.length, 23, 'cambios (16 añadidas + 7 primarias nuevas): ' + JSON.stringify(r.cambios));
  NUEVAS.forEach(function (id) { assert(porId(state, id), 'falta la cuenta nueva ' + id); });
});

// ============================================================
// [11] load() aplica la migración y la persiste una sola vez
// ============================================================
console.log('[11] load(): migra y persiste; sin cambios no reescribe');

function storageCon(accounts, movs) {
  const datos = {};
  if (accounts) datos[engine.STORAGE_KEYS.accounts] = JSON.stringify(accounts);
  if (movs) datos[engine.STORAGE_KEYS.movements] = JSON.stringify(movs);
  let escrituras = 0;
  return {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(datos, k) ? datos[k] : null; },
    setItem: function (k, v) { escrituras++; datos[k] = String(v); },
    removeItem: function (k) { delete datos[k]; },
    _datos: datos,
    escrituras: function () { return escrituras; }
  };
}

test('load() con 10 cuentas devuelve 16 y deja el libro guardado migrado', function () {
  const store = storageCon(copia(OLD_ACCOUNTS));
  const state = engine.load(store);
  assertEq(state.accounts.length, 16, 'cuentas cargadas');
  assertEq(JSON.parse(store.getItem(engine.STORAGE_KEYS.accounts)).length, 16, 'cuentas persistidas');
  assert(store.escrituras() > 0, 'load() debe persistir cuando hay cambios');
  assertEq(porId(state, 'provincial').primary, true, 'VES en provincial');
  assertEq(porId(state, 'efectivo-ves').archived, true, 'efectivo-ves archivada');
});

test('load() sin cambios no reescribe el almacenamiento', function () {
  const store = storageCon(copia(engine.INITIAL_ACCOUNTS));
  const state = engine.load(store);
  assertEq(state.accounts.length, 16, 'cuentas cargadas');
  assertEq(store.escrituras(), 0, 'escrituras con el libro ya migrado');
});

// ============================================================
// [12] acc.opening heredado: no inventa revalorización FX
// ============================================================
console.log('[12] acc.opening heredado: aporta 0 al fxDiff (no es ganancia FX)');

const FX_PEN = engine.buildFx({ fixture: true, pairs: {
  PEN: { code: 'PEN', compra: 3.4, venta: 3.4197 },
  VES: { code: 'VES', compra: 1000, venta: 1100 }
} });

test('peru.opening = 5000 PEN (sin tasa histórica): fxDiff PEN = 0, nunca ~1462', function () {
  const state = libroAntiguo();
  porId(state, 'peru').opening = 5000; // apertura heredada del libro viejo
  const bal = engine.balance(state, FX_PEN);
  assertEq(engine.accountBalance(state, 'peru').native, 5000, 'el saldo nativo no cambia');
  assertEq(bal.currencies.PEN.native, 5000, 'nativo PEN');
  assert(Math.abs(bal.currencies.PEN.fxDiff) < 1e-9,
    'fxDiff PEN debe ser 0, fue ' + bal.currencies.PEN.fxDiff);
  assert(Math.abs(bal.currencies.PEN.usdAtMovs - 5000 / 3.4197) < 1e-9,
    'usdAtMovs a la tasa ACTUAL: ' + bal.currencies.PEN.usdAtMovs);
  assert(Math.abs(bal.currencies.PEN.usdNow - 5000 / 3.4197) < 1e-9,
    'valoración USD intacta: ' + bal.currencies.PEN.usdNow);
});

test('con movimientos valorados, el fxDiff solo mide los movimientos (no la apertura)', function () {
  const state = libroAntiguo();
  porId(state, 'peru').opening = 5000;
  engine.appendMovement(state, { date: '2026-01-05', type: 'contribution', in: { account: 'peru', currency: 'PEN', amount: 100, rateAt: 3.0 } });
  const bal = engine.balance(state, FX_PEN);
  const esperado = (5100 / 3.4197) - (5000 / 3.4197 + 100 / 3.0);
  assertEq(bal.currencies.PEN.native, 5100, 'nativo PEN');
  assert(Math.abs(bal.currencies.PEN.fxDiff - esperado) < 1e-9,
    'fxDiff = solo el movimiento: ' + bal.currencies.PEN.fxDiff + ' vs ' + esperado);
  assert(Math.abs(bal.currencies.PEN.fxDiff) < 5,
    'la apertura nunca entra como revalorización: ' + bal.currencies.PEN.fxDiff);
});

// ============================================================
// [13] Cuenta archivada CON saldo: se reactiva (no esconde dinero)
// ============================================================
console.log('[13] Cuenta archivada con saldo: se reactiva y avisa');

/* Escenario medido: `efectivo-ves` se archivó con saldo 0 y DESPUÉS entraron
 * movimientos que le dieron saldo: sin reactivarla, ese dinero no aparece en
 * ningún selector. */
function cuentaArchivadaConSaldo(saldo) {
  const state = engine.createInitialState();
  if (saldo) {
    engine.appendMovement(state, { date: '2026-01-06', type: 'contribution', in: { account: 'efectivo-ves', currency: 'VES', amount: saldo } });
  }
  assertEq(porId(state, 'efectivo-ves').archived, true, 'la cuenta arranca archivada');
  return state;
}

test('archivada con saldo 0: sigue archivada y no avisa', function () {
  const state = cuentaArchivadaConSaldo(0);
  const r = engine.migrarCuentas(state);
  assertEq(porId(state, 'efectivo-ves').archived, true, 'archived');
  assert(!r.avisos.some(function (a) { return /se reactivo/.test(a); }),
    'no debe avisar de reactivación: ' + JSON.stringify(r.avisos));
});

test('archivada con saldo 1000: se reactiva, avisa y no la marca primaria', function () {
  const state = cuentaArchivadaConSaldo(1000);
  const r = engine.migrarCuentas(state);
  const acc = porId(state, 'efectivo-ves');
  assertEq(acc.archived, false, 'archived');
  assertEq(engine.accountBalance(state, 'efectivo-ves').native, 1000, 'el saldo sigue ahí');
  assert(r.avisos.some(function (a) { return a === 'cuenta archivada con saldo 1000 VES: se reactivo (efectivo-ves)'; }),
    'falta el aviso exacto: ' + JSON.stringify(r.avisos));
  assert(r.cambios.indexOf('archivada: efectivo-ves') < 0, 'no debe re-archivarla');
  assertEq(porId(state, 'provincial').primary, true, 'la primaria de VES sigue siendo provincial');
});

test('segunda pasada: no reactiva de nuevo ni cambia accounts', function () {
  const state = cuentaArchivadaConSaldo(1000);
  engine.migrarCuentas(state);
  const antes = JSON.stringify(state.accounts);
  const r = engine.migrarCuentas(state);
  assertEq(r.cambios.length, 0, 'cambios de la segunda pasada: ' + JSON.stringify(r.cambios));
  assert(!r.avisos.some(function (a) { return /se reactivo/.test(a); }),
    'no debe volver a avisar: ' + JSON.stringify(r.avisos));
  assertEq(JSON.stringify(state.accounts), antes, 'accounts cambió en la segunda pasada');
  assertEq(porId(state, 'efectivo-ves').archived, false, 'sigue reactivada');
});

// ============================================================
// [14] ultimaMigracion(): la UI puede avisar de lo que pasó al cargar
// ============================================================
console.log('[14] ultimaMigracion(): expone el resultado de la última pasada');

test('load() de un libro viejo deja cambios en ultimaMigracion()', function () {
  const store = storageCon(copia(OLD_ACCOUNTS));
  const state = engine.load(store);
  const ult = engine.ultimaMigracion();
  const r = engine.migrarCuentas(state);
  assertEq(r.cambios.length, 0, 'la segunda pasada no cambia nada');
  assertEq(ult.cambios.length, 8, 'cambios de la migración de load(): ' + JSON.stringify(ult.cambios));
  assert(ult.cambios.indexOf('añadida: provincial') >= 0, 'falta «añadida: provincial»');
  assert(ult.cambios.indexOf('primary: VES -> provincial') >= 0, 'falta el cambio de primaria de VES');
});

test('ultimaMigracion() es una copia (no expone el array interno)', function () {
  const state = libroAntiguo();
  engine.migrarCuentas(state);
  const ult = engine.ultimaMigracion();
  ult.cambios.push('basura');
  assert(engine.ultimaMigracion().cambios.indexOf('basura') < 0, 'el array interno quedó expuesto');
});

test('load() sin cambios deja ultimaMigracion() vacía', function () {
  const store = storageCon(copia(engine.INITIAL_ACCOUNTS));
  engine.load(store);
  const ult = engine.ultimaMigracion();
  assertEq(ult.cambios.length, 0, 'cambios: ' + JSON.stringify(ult.cambios));
  assertEq(ult.avisos.length, 0, 'avisos: ' + JSON.stringify(ult.avisos));
});

// ============================================================
// Reporte
// ============================================================

console.log('');
console.log('===== MIGRACIÓN DE CUENTAS: ' + passed + '/' + (passed + failed) + ' OK, ' + failed + ' fallidas =====');
process.exit(failed > 0 ? 1 : 0);
