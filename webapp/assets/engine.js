/* ConsuTasas v2 — motor contable (ledger) y de casos, sin dependencias.
 *
 * IIFE/UMD: expone `globalThis.CTEngine` y `module.exports`. No usa DOM:
 * testeable en Node (`node webapp/test/engine-tests.js`).
 *
 * Responsabilidades:
 *  - settings / cuentas / movimientos / periodos con persistencia (`ct_*` localStorage
 *    o adaptador inyectado) y migración de `consumo_operations` (app v1) sin pérdida.
 *  - FX desde rates.json real: `unitsPerUsd` (venta media por fiat), libro de anuncios
 *    (`walkBook`), EUR referencial (`eurRef` de Frankfurter). Nunca inventa tasas:
 *    si falta un dato es `null` + aviso.
 *  - Casos: pares A↔B en ambas direcciones (forward/reverse), USD/USD (Zelle) con
 *    margen 7% por defecto u override del monto entregado. Comisión 7% por defecto,
 *    8% si el cliente deposita COP. Diezmo 10%, tercero 25%, base = plusvalía.
 *  - Libro mayor: movimientos append-only con cadena SHA-256 (prevHash="GENESIS",
 *    JSON canónico sin campos hash), periodos mensuales con cierre/bloqueo,
 *    balance nativo por moneda, valoración USD, pasivos, capital, fxDiff
 *    ("revalorización FX"), export/import JSON/CSV y manifiesto.
 */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory();
  } else {
    root.CTEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '2.0.0';

  var CURRENCIES = ['USD', 'VES', 'PEN', 'COP', 'CLP', 'MXN', 'EUR'];
  var FIATS = ['VES', 'PEN', 'COP', 'CLP', 'MXN']; // pares con P2P (rates.json)

  // Pares predeterminados (no dirigidos; cada caso se ejecuta en ambas direcciones).
  var DEFAULT_PAIRS = [
    ['VES', 'PEN'], ['VES', 'COP'], ['VES', 'CLP'], ['VES', 'MXN'],
    ['PEN', 'COP'], ['PEN', 'CLP'], ['COP', 'CLP']
  ];

  var MOVEMENT_TYPES = ['operation', 'transfer', 'withdrawal', 'contribution', 'exchange', 'legacy', 'opening'];

  // 16 cuentas iniciales; exactamente una `primary` por moneda.
  var INITIAL_ACCOUNTS = [
    { id: 'zelle',         name: 'Zelle',       currency: 'USD', country: 'US', kind: 'bank',     primary: true },
    { id: 'panama',        name: 'Panamá',      currency: 'USD', country: 'PA', kind: 'bank' },
    { id: 'binance',       name: 'Binance',     currency: 'USD', country: null, kind: 'exchange' },
    { id: 'efectivo-usd',  name: 'Efectivo USD', currency: 'USD', country: null, kind: 'cash' },
    { id: 'efectivo-ves',  name: 'Efectivo VES', currency: 'VES', country: 'VE', kind: 'cash', primary: false, archived: true },
    { id: 'peru',          name: 'Perú',        currency: 'PEN', country: 'PE', kind: 'bank',     primary: true },
    { id: 'colombia',      name: 'Colombia',    currency: 'COP', country: 'CO', kind: 'bank',     primary: true },
    { id: 'chile',         name: 'Chile',       currency: 'CLP', country: 'CL', kind: 'bank',     primary: true },
    { id: 'mexico',        name: 'México',      currency: 'MXN', country: 'MX', kind: 'bank',     primary: true },
    { id: 'eur',           name: 'EUR',         currency: 'EUR', country: 'EU', kind: 'bank',     primary: true },
    { id: 'zinli',         name: 'Zinli',       currency: 'USD', country: null, kind: 'wallet',   primary: false },
    { id: 'provincial',    name: 'Provincial',  currency: 'VES', country: 'VE', kind: 'bank',     primary: true },
    { id: 'mercantil',     name: 'Mercantil',   currency: 'VES', country: 'VE', kind: 'bank',     primary: false },
    { id: 'banesco',       name: 'Banesco',     currency: 'VES', country: 'VE', kind: 'bank',     primary: false },
    { id: 'activo',        name: 'Activo',      currency: 'VES', country: 'VE', kind: 'bank',     primary: false },
    { id: 'venezuela',     name: 'Venezuela',   currency: 'VES', country: 'VE', kind: 'bank',     primary: false }
  ];

  var STORAGE_KEYS = {
    settings: 'ct_settings',
    accounts: 'ct_accounts',
    movements: 'ct_movements',
    periods: 'ct_periods',
    legacyOperations: 'consumo_operations' // app v1 (lectura para migrar)
  };

  var GENESIS = 'GENESIS';

  // ==================== SHA-256 (pure JS, síncrono) ====================

  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    // Respaldo sin TextEncoder (navegadores viejos).
    var out = [], i, c;
    for (i = 0; i < str.length; i++) {
      c = str.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  var _rotr = function (x, n) { return (x >>> n) | (x << (32 - n)); };

  function sha256Hex(text) {
    var bytes = utf8Bytes(String(text));
    var l = bytes.length;
    var total = Math.ceil((l + 9) / 64) * 64;
    var buf = new Uint8Array(total);
    buf.set(bytes);
    buf[l] = 0x80;
    var dv = new DataView(buf.buffer);
    var bitLen = l * 8;
    dv.setUint32(total - 8, Math.floor(bitLen / 4294967296));
    dv.setUint32(total - 4, bitLen >>> 0);

    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Int32Array(64), i, t1, t2;

    for (var off = 0; off < total; off += 64) {
      for (i = 0; i < 16; i++) w[i] = dv.getInt32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var s0 = _rotr(w[i - 15], 7) ^ _rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = _rotr(w[i - 2], 17) ^ _rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h0, b = h1, c2 = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
      for (i = 0; i < 64; i++) {
        var S1 = _rotr(e, 6) ^ _rotr(e, 11) ^ _rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        t1 = (hh + S1 + ch + SHA_K[i] + w[i]) | 0;
        var S0 = _rotr(a, 2) ^ _rotr(a, 13) ^ _rotr(a, 22);
        var maj = (a & b) ^ (a & c2) ^ (b & c2);
        t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0;
        d = c2; c2 = b; b = a; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c2) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + hh) | 0;
    }
    var out = '';
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach(function (x) {
      out += ('00000000' + (x >>> 0).toString(16)).slice(-8);
    });
    return out;
  }

  // ==================== JSON canónico ====================

  function canonicalJson(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) === false && value instanceof Date) {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
    var keys = Object.keys(value).filter(function (k) { return value[k] !== undefined; }).sort();
    return '{' + keys.map(function (k) {
      return JSON.stringify(k) + ':' + canonicalJson(value[k]);
    }).join(',') + '}';
  }

  // ==================== Settings / estado ====================

  function defaultSettings() {
    return {
      version: VERSION,
      commissionDefault: 0.07,  // 7% por defecto
      commissionCop: 0.08,      // 8% si el cliente deposita COP
      zelleMargin: 0.07,        // margen USD/USD (Zelle) por defecto
      diezmo: 0.10,
      tercero: 0.25,
      pairs: DEFAULT_PAIRS.map(function (p) { return p.slice(); }), // pares dirigibles A↔B
      customPairs: []            // pares que agrega el usuario
    };
  }

  function createInitialState() {
    return {
      settings: defaultSettings(),
      accounts: JSON.parse(JSON.stringify(INITIAL_ACCOUNTS)),
      movements: [],
      periods: {}
    };
  }

  function accountById(stateOrAccounts, id) {
    var accounts = Array.isArray(stateOrAccounts) ? stateOrAccounts : stateOrAccounts.accounts;
    for (var i = 0; i < accounts.length; i++) if (accounts[i].id === id) return accounts[i];
    return null;
  }

  // ==================== Persistencia (ct_*) ====================

  function defaultStorage() {
    // localStorage en navegador; sin persistencia fuera de él.
    var ls = (typeof localStorage !== 'undefined') ? localStorage : null;
    if (!ls) return { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} };
    return {
      getItem: function (k) { return ls.getItem(k); },
      setItem: function (k, v) { ls.setItem(k, v); },
      removeItem: function (k) { ls.removeItem(k); }
    };
  }

  function _readJson(storage, key) {
    var raw = storage.getItem(key);
    if (raw == null) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  // Resultado de la última `migrarCuentas` (ver `ultimaMigracion()`).
  var _ultimaMigracion = { cambios: [], avisos: [] };

  function load(storage) {
    storage = storage || defaultStorage();
    var settings = _readJson(storage, STORAGE_KEYS.settings);
    var accounts = _readJson(storage, STORAGE_KEYS.accounts);
    var movements = _readJson(storage, STORAGE_KEYS.movements);
    var periods = _readJson(storage, STORAGE_KEYS.periods);
    var state = createInitialState();
    state.settings = mergeSettings(settings); // merge con defaults: claves ausentes no quedan undefined
    if (Array.isArray(accounts)) state.accounts = accounts;
    if (Array.isArray(movements)) state.movements = movements;
    if (periods && typeof periods === 'object') state.periods = periods;
    /* Un libro guardado con una definición anterior de cuentas (producción real:
     * las 10 viejas) se migra aquí y se persiste una sola vez: sin esto, el libro
     * del usuario nunca ve zinli/provincial/mercantil/banesco/activo/venezuela. */
    var migracion = migrarCuentas(state);
    if (migracion.cambios.length) save(state, storage);
    return state;
  }

  /* Migración de `accounts` de libros guardados con una definición anterior.
   * Muta `state.accounts` y devuelve `{ cambios, avisos }`; NO toca `movements`,
   * `periods`, `settings` ni `acc.opening` (la apertura heredada sigue valiendo).
   * Idempotente: una segunda pasada devuelve `cambios: []`.
   *
   * Reglas, en este orden:
   *  1. añade una COPIA de cada definición de `INITIAL_ACCOUNTS` cuyo id falte;
   *  2. nunca quita cuentas: una cuenta propia (id ajeno a las definiciones) se
   *     conserva intacta;
   *  3. ANTES de archivar: cualquier cuenta `archived: true` con saldo nativo distinto
   *     de 0 (±0.01) se DESARCHIVA (sin volverla primaria) y avisa — archivar un saldo
   *     lo escondería de todos los selectores. Una archivada a cero sigue archivada;
   *  4. `efectivo-ves` con saldo nativo 0 (±0.01) queda `archived: true`; si tiene
   *     saldo NO se archiva (sería dinero invisible): solo pierde `primary` y avisa,
   *     porque ese saldo tiene que estar en otra cuenta;
   *  5. deja EXACTAMENTE una `primary` por moneda y no archivada: conserva la única
   *     que ya lo sea; si hay varias o ninguna, prefiere la primaria declarada en
   *     `INITIAL_ACCOUNTS` para esa moneda (p.ej. `provincial` en VES) y, si no hay
   *     declarada, la primera no archivada. Solo escribe el flag si cambia de valor.
   * El resultado de la última pasada queda en `_ultimaMigracion` (ver
   * `ultimaMigracion()`), que es lo que la UI usa para avisar al usuario. */
  function migrarCuentas(state) {
    var cambios = [], avisos = [];
    if (!Array.isArray(state.accounts)) state.accounts = [];
    var accounts = state.accounts;
    // Primarias ANTES de añadir definiciones: con ellas se reporta el cambio NETO
    // por moneda (p.ej. VES deja de estar en efectivo-ves y pasa a provincial).
    var primariasAntes = {};
    accounts.forEach(function (acc) {
      if (!acc || acc.primary !== true) return;
      (primariasAntes[acc.currency] = primariasAntes[acc.currency] || []).push(acc.id);
    });

    INITIAL_ACCOUNTS.forEach(function (def) {
      if (accountById(accounts, def.id)) return;
      accounts.push(JSON.parse(JSON.stringify(def)));
      cambios.push('añadida: ' + def.id);
    });

    /* (3) Una cuenta archivada que TIENE saldo es dinero invisible: no aparece en
     * ningún selector. Se reactiva (solo el flag `archived`; la primaria la decide
     * el paso 5). Idempotente: una archivada a cero no se toca. */
    accounts.forEach(function (acc) {
      if (!acc || acc.archived !== true) return;
      var saldo = accountBalance(state, acc.id);
      var nativo = saldo ? saldo.native : 0;
      if (Math.abs(nativo) <= 0.01) return;
      acc.archived = false;
      avisos.push('cuenta archivada con saldo ' + nativo + ' ' + acc.currency + ': se reactivo (' + acc.id + ')');
    });

    var efectivoVes = accountById(accounts, 'efectivo-ves');
    if (efectivoVes) {
      var saldo = accountBalance(state, 'efectivo-ves');
      var nativo = saldo ? saldo.native : 0;
      if (Math.abs(nativo) <= 0.01) {
        if (efectivoVes.archived !== true || efectivoVes.primary === true) {
          efectivoVes.archived = true;
          efectivoVes.primary = false;
          cambios.push('archivada: efectivo-ves');
        }
      } else {
        if (efectivoVes.primary === true) efectivoVes.primary = false;
        avisos.push('efectivo-ves tiene saldo ' + nativo + ': no se archivo, revisa si ese dinero existe');
      }
    }

    var monedas = [];
    accounts.forEach(function (acc) {
      if (acc && acc.currency && monedas.indexOf(acc.currency) < 0) monedas.push(acc.currency);
    });
    monedas.forEach(function (moneda) {
      var vivas = accounts.filter(function (acc) {
        return acc.currency === moneda && acc.archived !== true;
      });
      if (!vivas.length) return; // toda la moneda archivada: no hay primaria posible
      var actuales = vivas.filter(function (acc) { return acc.primary === true; });
      var elegida;
      if (actuales.length === 1) {
        elegida = actuales[0];
      } else {
        elegida = null;
        for (var i = 0; i < INITIAL_ACCOUNTS.length && !elegida; i++) {
          var def = INITIAL_ACCOUNTS[i];
          if (def.currency === moneda && def.primary === true) elegida = accountById(vivas, def.id);
        }
        if (!elegida) elegida = vivas[0];
      }
      var antes = primariasAntes[moneda] || [];
      accounts.forEach(function (acc) {
        if (acc.currency !== moneda) return;
        var debe = (acc === elegida);
        if ((acc.primary === true) !== debe) acc.primary = debe;
      });
      if (antes.length !== 1 || antes[0] !== elegida.id) {
        cambios.push('primary: ' + moneda + ' -> ' + elegida.id);
      }
    });

    _ultimaMigracion = { cambios: cambios.slice(), avisos: avisos.slice() };
    return { cambios: cambios, avisos: avisos };
  }

  /* Resultado de la ÚLTIMA pasada de `migrarCuentas` (la que hizo `load()`): la UI
   * lo usa para contar una sola vez que el libro se completó/reactivó al cargar. */
  function ultimaMigracion() {
    return { cambios: _ultimaMigracion.cambios.slice(), avisos: _ultimaMigracion.avisos.slice() };
  }

  /* Fusiona el settings guardado con los defaults: si falta una clave (build
   * anterior o edición manual), comisiones/márgenes no quedan undefined/NaN. */
  function mergeSettings(saved) {
    var base = defaultSettings();
    if (!saved || typeof saved !== 'object') return base;
    var merged = Object.assign({}, base);
    Object.keys(base).forEach(function (k) {
      var v = saved[k];
      if (k === 'pairs' || k === 'customPairs') {
        if (Array.isArray(v)) {
          var clean = v.filter(function (p) { return Array.isArray(p) && p.length === 2 && p[0] !== p[1]; });
          if (k === 'pairs' && clean.length) merged.pairs = clean;
          if (k === 'customPairs') merged.customPairs = clean;
        }
        return;
      }
      if (typeof v === 'number' && isFinite(v) && v >= 0) merged[k] = v;
    });
    return merged;
  }

  function save(state, storage) {
    storage = storage || defaultStorage();
    storage.setItem(STORAGE_KEYS.settings, JSON.stringify(state.settings));
    storage.setItem(STORAGE_KEYS.accounts, JSON.stringify(state.accounts));
    storage.setItem(STORAGE_KEYS.movements, JSON.stringify(state.movements));
    storage.setItem(STORAGE_KEYS.periods, JSON.stringify(state.periods));
    return state;
  }

  function wipe(storage) {
    storage = storage || defaultStorage();
    Object.keys(STORAGE_KEYS).forEach(function (k) { storage.removeItem(STORAGE_KEYS[k]); });
  }

  // ==================== Migración de `consumo_operations` (v1) ====================

  /* Cada operación v1: {fecha, origen, destino, sale, saleRate, entry, entryRate, obs, tercero}.
   * Dirección correcta: lo que SALE es `sale` en `origen` (out) y lo que ENTRA es
   * `entry` en `destino` (in). Se migra 1:1 como
   * un movimiento `legacy` con in/out sin cuentas (null = externo) y el objeto
   * original íntegro en `meta.original` — sin pérdida de datos. */
  function migrateLegacyOperations(ops, existingMovements) {
    var list = Array.isArray(ops) ? ops : [];
    var existing = existingMovements || [];
    var migratedIds = {};
    existing.forEach(function (m) {
      if (m.type === 'legacy' && m.meta && m.meta.legacyKey != null) migratedIds[m.meta.legacyKey] = true;
    });
    var out = [];
    list.forEach(function (op, idx) {
      if (!op || typeof op !== 'object') return;
      var key = (op.fecha || '') + '|' + (op.origen || '') + '|' + (op.sale == null ? '' : String(op.sale)) + '|' + idx;
      if (migratedIds[key]) return; // idempotente
      var date = /^\d{4}-\d{2}-\d{2}$/.test(op.fecha || '') ? op.fecha : null;
      out.push({
        id: null, seq: null, date: date, type: 'legacy',
        out: num(op.sale) > 0 ? { account: null, currency: CURRENCIES.indexOf(op.origen) >= 0 ? op.origen : null, amount: num(op.sale) } : null,
        in: num(op.entry) > 0 ? { account: null, currency: CURRENCIES.indexOf(op.destino) >= 0 ? op.destino : null, amount: num(op.entry) } : null,
        note: op.obs || '',
        meta: { legacyKey: key, original: JSON.parse(JSON.stringify(op)) }
      });
    });
    return out;
  }

  function loadAndMigrate(storage) {
    var state = load(storage);
    storage = storage || defaultStorage();
    var legacy = _readJson(storage, STORAGE_KEYS.legacyOperations);
    if (Array.isArray(legacy) && legacy.length) {
      migrateLegacyOperations(legacy, state.movements).forEach(function (mv) {
        appendMovement(state, mv);
      });
      save(state, storage);
    }
    return state;
  }

  // ==================== FX desde rates.json (nunca inventar) ====================

  /* rates: snapshot real (`pairs[F].compra/venta`, opcionalmente `eurRef`).
   * Convención de la especificación: el ORIGEN se cotiza con la media COMPRA
   * (cuántos fiat cuestan comprar 1 USD en esa moneda: grossUsd = monto/compra)
   * y el DESTINO con la media VENTA (lo que se paga por un USDT al entregar).
   * Se exponen ambos lados: `unitsPerUsdCompra[F]` y `unitsPerUsdVenta[F]`;
   * `unitsPerUsd` queda como alias de venta por compatibilidad. Lo ausente
   * = null + aviso; nunca se inventan tasas. */
  function buildFx(rates) {
    var fx = { unitsPerUsd: {}, unitsPerUsdCompra: {}, unitsPerUsdVenta: {}, best: {}, eurRef: null, asOf: null, warnings: [] };
    if (!rates || typeof rates !== 'object') {
      fx.warnings.push('Snapshot de tasas no disponible: sin tasas de referencia.');
      return fx;
    }
    fx.asOf = rates.generatedAt || null;
    var pairs = (rates && rates.pairs) || {};
    FIATS.forEach(function (code) {
      var p = pairs[code] || {};
      fx.unitsPerUsdCompra[code] = finitePositive(p.compra);
      fx.unitsPerUsdVenta[code] = finitePositive(p.venta);
      fx.unitsPerUsd[code] = fx.unitsPerUsdVenta[code];
      fx.best[code] = { compra: finitePositive(p.compra), venta: finitePositive(p.venta) };
      if (fx.unitsPerUsdCompra[code] == null) {
        fx.warnings.push('Sin tasa de compra para ' + code + ' en el snapshot: no se inventan datos.');
      }
      if (fx.unitsPerUsdVenta[code] == null) {
        fx.warnings.push('Sin tasa de venta para ' + code + ' en el snapshot: no se inventan datos.');
      }
    });
    fx.unitsPerUsd.USD = fx.unitsPerUsdCompra.USD = fx.unitsPerUsdVenta.USD = 1;
    // El bot publica `eurRef.usd` = 1 EUR en USD (EUR→USD, p.ej. 1.0935); se mantiene
    // compatibilidad con la forma antigua eurRef.usdToEur/eurToUsd, que gana si existe.
    if (rates.eurRef && typeof rates.eurRef === 'object') {
      var eurToUsd = finitePositive(rates.eurRef.eurToUsd);
      if (eurToUsd == null) eurToUsd = finitePositive(rates.eurRef.usd); // bot: EUR→USD
      var usdToEur = finitePositive(rates.eurRef.usdToEur);
      if (usdToEur == null && eurToUsd != null) usdToEur = 1 / eurToUsd; // sin redondeo
      fx.eurRef = {
        usdToEur: usdToEur,
        eurToUsd: eurToUsd,
        source: rates.eurRef.source || null,
        date: rates.eurRef.date || null,
        fixture: rates.eurRef.fixture === true
      };
      fx.unitsPerUsd.EUR = fx.unitsPerUsdCompra.EUR = fx.unitsPerUsdVenta.EUR =
        usdToEur != null ? usdToEur : null;
      if (fx.unitsPerUsd.EUR == null) {
        fx.warnings.push('eurRef presente pero sin tasa EUR/USD utilizable: EUR referencial no disponible.');
      }
    } else {
      fx.unitsPerUsd.EUR = fx.unitsPerUsdCompra.EUR = fx.unitsPerUsdVenta.EUR = null;
      fx.warnings.push('Tasa EUR referencial (Frankfurter/ECB) no disponible en el snapshot: casos EUR deshabilitados.');
    }
    return fx;
  }

  function finitePositive(v) {
    return (typeof v === 'number' && isFinite(v) && v > 0) ? v : null;
  }

  function num(v) {
    return (typeof v === 'number' && isFinite(v)) ? v : null;
  }

  function _isPlainObject(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
  }

  function fxWarnings(fx) { return (fx && fx.warnings) ? fx.warnings.slice() : []; }

  /* Libro de anuncios: los ads del bot (`pairs[F].ads.compra` asc / `ads.venta` desc,
   * {rate, min, max, available}). Consume el objetivo en bloques: primero 10 USD,
   * si ningún anuncio puede absorber el bloque escala una vez a 20 USD. Nunca
   * rellena más allá del disponible. Tasa efectiva = media ponderada por monto. */
  function walkBook(ads, targetUsd) {
    var res = { ok: false, filled: 0, rate: null, steps: [], warnings: [] };
    var target = num(targetUsd);
    if (!Array.isArray(ads) || !ads.length) { res.warnings.push('Libro de anuncios vacío o no disponible.'); return res; }
    if (target == null || target <= 0) { res.warnings.push('Monto objetivo inválido.'); return res; }
    var remaining = target, chunk = 10, escalated = false;
    var totalCost = 0;
    var guardMax = Math.ceil(target / 5) + 64; // dinámico: ya no techo objetivo grandes (antes: 200 pasos fijos)
    var guard = 0;
    var capacity = ads.map(function (ad) { return num(ad.available); });
    while (remaining > 1e-9) {
      if (guard++ >= guardMax) {
        res.warnings.push('Límite interno de pasos alcanzado (guard agotado, no el libro): faltan ' + remaining.toFixed(2) + ' USD.');
        break;
      }
      var placed = null;
      for (var i = 0; i < ads.length && !placed; i++) {
        var ad = ads[i];
        var rate = finitePositive(ad.rate), min = num(ad.min), max = num(ad.max);
        var avail = capacity[i];
        if (rate == null || avail == null || avail <= 1e-9) continue;
        var want = Math.min(remaining, chunk);
        var take = Math.min(want, avail, max != null ? max : want);
        if (take <= 1e-9) continue;
        // Con el respaldo (10→20 USD) se ignora el mínimo del anuncio para no bloquear montos pequeños.
        if (!escalated && min != null && take < min) continue;
        placed = { idx: i, take: take, rate: rate };
      }
      if (!placed) {
        if (!escalated && chunk < 20) { chunk = 20; escalated = true; continue; } // respaldo 10→20 USD
        res.warnings.push('Libro de anuncios agotado: no hay anuncios suficientes para cubrir el objetivo (faltan ' + remaining.toFixed(2) + ' USD).');
        break;
      }
      capacity[placed.idx] -= placed.take;
      totalCost += placed.take * placed.rate;
      remaining -= placed.take;
      res.filled += placed.take;
      res.steps.push({ rate: placed.rate, amount: placed.take });
    }
    if (res.filled > 0) res.rate = totalCost / res.filled;
    res.ok = res.filled > 1e-9;
    if (res.ok && remaining > 1e-9) res.warnings.push('Libro consumido sin cubrir el objetivo completo.');
    return res;
  }

  // ==================== Motor de escenarios de tasa (panel) ====================

  // ==================== Motor de escenarios de tasa (panel) ====================

  /* Escalera de referencias en USD equivalentes de BEST (P2, decisión
   * supervisada): min/price ≤ ref ≤ max/price y available ≥ ref. Cada lado
   * recorre la escalera por su cuenta y se queda con el primer tramo que tenga
   * al menos un anuncio ejecutable a ese monto, así que la tasa queda estable e
   * independiente del monto del caso (igual para el panel y la matriz). Si
   * ningún tramo tiene anuncios ejecutables el lado se queda sin tasa (null). */
  var BEST_REF_LADDER = [40, 80, 160, 320, 640, 1280];

  /* Primer tramo de la escalera con al menos un anuncio ejecutable a ese monto.
   * `side` ('compra'|'venta') no interviene en el filtro —min ≤ ref·price ≤ max
   * y available ≥ ref valen igual en ambos lados— y se recibe para coherencia
   * con adRateAt, que es quien elige el precio dentro del tramo (compra = MAYOR
   * ejecutable, venta = MENOR ejecutable).
   * Devuelve { refUsd, adsArr } o null si ningún tramo tiene anuncios. */
  function bestRefFor(ads, side) {
    var list = Array.isArray(ads) ? ads : [];
    for (var i = 0; i < BEST_REF_LADDER.length; i++) {
      var refUsd = BEST_REF_LADDER[i];
      var adsArr = adsExecutable(list, refUsd);
      if (adsArr.length) return { refUsd: refUsd, adsArr: adsArr };
    }
    return null;
  }

  /* Anuncios ejecutables para un monto USD dado: min ≤ amt·price ≤ max y
   * available ≥ amt. En 3g solo BEST usa este filtro: MAX/MIN/AVG toman TODOS
   * los anuncios del lado, sin filtro. */
  function adsExecutable(origAds, amtUsd) {
    var out = [];
    for (var i = 0; i < origAds.length; i++) {
      var a = origAds[i];
      var price = num(a.price);
      var avail = finitePositive(a.available);
      var min = num(a.min);
      var max = num(a.max);
      if (price == null || avail == null) continue;
      var cost = amtUsd * price;
      if (min != null && cost < min) continue;
      if (max != null && cost > max) continue;
      if (avail < amtUsd) continue;
      out.push(a);
    }
    return out;
  }

  /* Busca la tasa de un anuncio para fiat/side dado un amountUsd.
 * 3g — semántica MAX/MIN/AVG sobre TODOS los anuncios del lado (sin filtro):
 *   mode='best' → precio EJECUTABLE conservador en el primer tramo de
 *   BEST_REF_LADDER con anuncios (bestRefFor): min ≤ ref·price ≤ max y
 *   available ≥ ref. Criterio
 *   conservador (decisión del usuario tras 3g): compra = MAYOR price
 *   ejecutable (se asume pagar más); venta = MENOR price ejecutable (se
 *   asume recibir menos); el monto del caso no afecta (decisión 3e).
 *   mode='average' → media aritmética del price de TODOS los anuncios del lado
 *   (sin filtro min/max/available); garante de MAX ≥ AVG ≥ MIN. ad=null,
 *   adsCount = nº de anuncios promediados.
 *   mode='min' → MENOR price de todos los anuncios del lado (sin filtro).
 *   mode='max' → MAYOR price de todos los anuncios del lado (sin filtro): el
 *   MAX de la lista es el mayor, como en el Excel/Python del usuario (antes, 3e
 *   usaba el tercer anuncio por plataforma, definición rechazada).
 * Libro vacío → media FX de unitsPerUsdCompra/Venta del fiat (fallback con
 * source 'media(...)'); libro con prices no utilizables o sin ningún tramo de
 * la escalera ejecutable → null (el panel cae a la media con aviso).
 * Devuelve {rate, ad, source, mode, adsCount?, refUsd?} o null; `refUsd` es el
 * tramo de la escalera usado y solo lo trae BEST (el source no cambia:
 * 'ad_best_<side>').
 * `rate` es en unitsPerUsd (compra) o (venta).
 * `ads` = array de {price, min, max, available, platform} o null (usa media FX).
 * Sin agrupado por plataforma ni avisos: MAX ≥ AVG ≥ MIN por construcción. */
  function adRateAt(fx, fiat, side, amountUsd, mode, ads) {
    if (!fiat || !side || !amountUsd || !mode) return null;
    var origAds = Array.isArray(ads) ? ads : [];
    if (finitePositive(num(amountUsd)) == null) return null;

    // Fallback a la media FX del snapshot (solo con libro vacío; con libro sin
    // prices utilizables el resultado es null y caseQuoteScenario cae a la
    // media con aviso).
    function mediaFx() {
      var buyR = fx && fx.unitsPerUsdCompra && fx.unitsPerUsdCompra[fiat];
      var sellR = fx && fx.unitsPerUsdVenta && fx.unitsPerUsdVenta[fiat];
      var r = finitePositive(side === 'compra' ? buyR : sellR);
      if (r == null) return null;
      return { rate: r, ad: null, source: 'media(' + fiat + '/' + side + ')', mode: mode, adsCount: 0 };
    }

    // best: ÚNICO modo con filtro de ejecutabilidad; la referencia es el primer
    // tramo de la escalera del lado con anuncios (bestRefFor), no el monto del
    // caso. Sin ningún tramo ejecutable el lado no tiene tasa.
    if (mode === 'best') {
      var refInfo = bestRefFor(origAds, side);
      if (refInfo) {
        var bestAd = null, bestRate = null;
        for (var i = 0; i < refInfo.adsArr.length; i++) {
          var p = finitePositive(refInfo.adsArr[i] && refInfo.adsArr[i].price);
          if (p == null) continue;
          var better = bestAd == null || (side === 'compra' ? p > bestRate : p < bestRate);
          if (better) { bestAd = refInfo.adsArr[i]; bestRate = p; }
        }
        if (bestAd != null) {
          return { rate: bestRate, ad: bestAd, source: 'ad_best_' + side, mode: mode, refUsd: refInfo.refUsd };
        }
      }
      if (origAds.length === 0) return mediaFx();
      return null;
    }

    if (mode === 'min') {
      // Mínimo (3g): el MENOR price de TODOS los anuncios del lado, sin filtro.
      if (origAds.length === 0) return mediaFx();
      var minAd = null, minRate = null;
      for (var j = 0; j < origAds.length; j++) {
        var pMin = finitePositive(origAds[j] && origAds[j].price);
        if (pMin == null) continue;
        if (minAd == null || pMin < minRate) { minAd = origAds[j]; minRate = pMin; }
      }
      if (minAd != null) return { rate: minRate, ad: minAd, source: 'ad_min_' + side, mode: mode };
      return null;
    }

    if (mode === 'max') {
      // Máximo (3g): el MAYOR price de TODOS los anuncios del lado, sin filtro
      // (antes, 3e: tercer anuncio por plataforma — definición retirada).
      if (origAds.length === 0) return mediaFx();
      var maxAd = null, maxRate = null;
      for (var k = 0; k < origAds.length; k++) {
        var pMax = finitePositive(origAds[k] && origAds[k].price);
        if (pMax == null) continue;
        if (maxAd == null || pMax > maxRate) { maxAd = origAds[k]; maxRate = pMax; }
      }
      if (maxAd != null) return { rate: maxRate, ad: maxAd, source: 'ad_max_' + side, mode: mode };
      return null;
    }

    // average (3g): media aritmética de TODOS los anuncios del lado (no solo
    // los ejecutables): garantiza MAX ≥ AVG ≥ MIN. El promedio no es un anuncio
    // único → ad=null y adsCount = nº de anuncios promediados.
    if (mode === 'average') {
      if (origAds.length === 0) return mediaFx();
      var sumA = 0, cntA = 0;
      for (var m = 0; m < origAds.length; m++) {
        var pAvg = finitePositive(origAds[m] && origAds[m].price);
        if (pAvg == null) continue;
        sumA += pAvg;
        cntA++;
      }
      if (cntA > 0) {
        return { rate: sumA / cntA, ad: null, source: 'ad_average_' + side, mode: 'average', adsCount: cntA };
      }
      return null;
    }

    return null;
  }

  /* Calcula los cuatro escenarios (max/best/average/min) para origen y destino.
   * Devuelve { best: { originRate, destRate, originAd, destAd }, average: {...},
   * min: {...}, max: {...} } — 3g: max/average/min sobre TODOS los anuncios
   * del lado (max = mayor price, min = menor, average = media de todos, sin
   * filtro ni avisos); best se mantiene ejecutable al primer tramo de la
   * escalera del lado (BEST_REF_LADDER: 40…1280 US$) con criterio
   * conservador (compra = mayor ejecutable, venta = menor ejecutable) y queda
   * SIEMPRE entre Mínimo y Máximo en ambos lados.
   * Cada modo se materializa POR LADO: si un lado no tiene tasa, el otro
   * conserva la suya (el lado sin tasa queda sin originRate/destRate y quien
   * cotiza decide el fallback de ESE lado).
   * Los cuatro modos propagan originSource/destSource ('ad_<mode>_<side>' o
   * 'media(<fiat>/<side>)'); `average` además propaga originAdsCount/
   * destAdsCount y su originAd/destAd es null (el promedio no es un anuncio
   * único). `best` propaga además el tramo de la escalera usado por lado
   * (originRefUsd/destRefUsd, tomados del resultado de adRateAt); el lado que se
   * queda sin tasa no lleva el campo.
   * `pair` = ['A','B'], `direction` = 'AB' | 'BA'.
   * `rateMode` indica qué side usar (compra/venta).
   * El 2% VES ya no existe (3e): sin safety por modo en ningún lado.
   */
  function rateScenarios(settings, fx, pair, direction, amount, rateMode, adsPair) {
    if (!pair || !direction || !rateMode) return { best: {}, average: {}, min: {}, max: {} };
    var dir = direction === 'BA' ? 'BA' : 'AB';
    var curA = dir === 'AB' ? pair[0] : pair[1];
    var curB = dir === 'AB' ? pair[1] : pair[0];
    // El origen siempre usa compra (se compra USD con la moneda origen),
    // el destino siempre usa venta (se vende USD por la moneda destino).
    // `rateMode` se pasa solo para coherencia de API pero siempre es 'compra'.
    var originSide = 'compra';
    var destSide = 'venta';
    var scenarios = { best: {}, average: {}, min: {}, max: {} };

    // Obtener ads desde fx.pairs si están disponibles
    var adsA, adsB;
    if (fx && fx.pairs && fx.pairs[curA] && fx.pairs[curA].ads) {
      adsA = fx.pairs[curA].ads;
      adsB = (fx.pairs[curB] && fx.pairs[curB].ads) || [];
    } else if (fx && fx.pairs) {
      adsA = (fx.pairs[curA] && fx.pairs[curA].ads) || [];
      adsB = (fx.pairs[curB] && fx.pairs[curB].ads) || [];
    } else if (adsPair && adsPair[curA] && adsPair[curB]) {
      // ads explícitos: { currency: { side: [ads] } } o { currency: [flatAds] } side=originSide
      var aSideObj = adsPair[curA];
      if (Array.isArray(aSideObj)) {
        adsA = aSideObj;
      } else if (aSideObj && aSideObj[originSide]) {
        adsA = aSideObj[originSide];
      } else {
        adsA = [];
      }
      var bSideObj = adsPair[curB];
      if (Array.isArray(bSideObj)) {
        adsB = bSideObj;
      } else if (bSideObj && bSideObj[destSide]) {
        adsB = bSideObj[destSide];
      } else {
        adsB = [];
      }
    } else {
      // fx no tiene pairs (buildFx estándar) → fallback media
      adsA = adsB = [];
    }

    // best (primer tramo de la escalera con anuncios, POR LADO: el origen puede
    // quedar en 40 US$ y el destino en 320). El tramo viaja en el resultado de
    // adRateAt (refUsd) y solo existe cuando el lado tiene tasa.
    var aBestO = adRateAt(fx, curA, originSide, amount, 'best', adsA);
    var aBestD = adRateAt(fx, curB, destSide, amount, 'best', adsB);
    if (aBestO) {
      scenarios.best.originRate = aBestO.rate;
      scenarios.best.originAd = aBestO;
      scenarios.best.originSource = aBestO.source;
      scenarios.best.originRefUsd = aBestO.refUsd;
    }
    if (aBestD) {
      scenarios.best.destRate = aBestD.rate;
      scenarios.best.destAd = aBestD;
      scenarios.best.destSource = aBestD.source;
      scenarios.best.destRefUsd = aBestD.refUsd;
    }
    // average (media de TODOS los anuncios del lado)
    var aAvgO = adRateAt(fx, curA, originSide, amount, 'average', adsA);
    var aAvgD = adRateAt(fx, curB, destSide, amount, 'average', adsB);
    if (aAvgO) {
      scenarios.average.originRate = aAvgO.rate;
      scenarios.average.originAd = aAvgO.ad; // null: el promedio no es un anuncio único
      scenarios.average.originSource = aAvgO.source;
      scenarios.average.originAdsCount = aAvgO.adsCount;
    }
    if (aAvgD) {
      scenarios.average.destRate = aAvgD.rate;
      scenarios.average.destAd = aAvgD.ad; // null: el promedio no es un anuncio único
      scenarios.average.destSource = aAvgD.source;
      scenarios.average.destAdsCount = aAvgD.adsCount;
    }
    // min (menor price de todos los anuncios del lado, sin filtro — 3g)
    var aMinO = adRateAt(fx, curA, originSide, amount, 'min', adsA);
    var aMinD = adRateAt(fx, curB, destSide, amount, 'min', adsB);
    if (aMinO) {
      scenarios.min.originRate = aMinO.rate;
      scenarios.min.originAd = aMinO;
      scenarios.min.originSource = aMinO.source;
    }
    if (aMinD) {
      scenarios.min.destRate = aMinD.rate;
      scenarios.min.destAd = aMinD;
      scenarios.min.destSource = aMinD.source;
    }
    // max (mayor price de todos los anuncios del lado, sin filtro — 3g)
    var aMaxO = adRateAt(fx, curA, originSide, amount, 'max', adsA);
    var aMaxD = adRateAt(fx, curB, destSide, amount, 'max', adsB);
    if (aMaxO) {
      scenarios.max.originRate = aMaxO.rate;
      scenarios.max.originAd = aMaxO;
      scenarios.max.originSource = aMaxO.source;
    }
    if (aMaxD) {
      scenarios.max.destRate = aMaxD.rate;
      scenarios.max.destAd = aMaxD;
      scenarios.max.destSource = aMaxD.source;
    }
    return scenarios;
  }

  /* Fuente de tasa del escenario usado (rateInfo.originSource/destSource):
   * `average` la expone directa (originSource/destSource → 'ad_average_<side>'
   * o 'media(<fiat>/<side>)' del fallback); los demás modos la exponen en el
   * resultado de adRateAt guardado en originAd/destAd. */
  function scenarioSource(scn, side) {
    if (!scn) return null;
    var explicit = scn[side + 'Source'];
    if (explicit != null) return explicit;
    var usedAd = scn[side === 'origin' ? 'originAd' : 'destAd'];
    return (usedAd && usedAd.source) || null;
  }

  function scenarioAdsCount(scn, side) {
    return scn && scn[side + 'AdsCount'] != null ? scn[side + 'AdsCount'] : null;
  }

  /* Cotización basada en escenarios del panel (motor de escenarios).
   * Nuevos parámetros en `req`:
   *   originMode   – 'max'|'best'|'average'|'min' (default: 'best')
   *   destMode     – igual (default: 'best')
   *   originManualRate – tasa manual origen; si llega (>0), esa es la base del lado.
   *   destManualRate   – tasa manual destino; si llega (>0), esa es la base del lado.
   *   commissionPct – reemplaza settings.commissionDefault/COP (default: undefined).
   *   terceroOn    – true/false (default: settings.tercero > 0).
   *   deliveredFixed – VARIABLE fijada (§9, ancla = depósito): si llega > 0, la
   *                    entrega se toma tal cual y el depósito NO se recotiza.
   *
   * Fórmulas (3e): SIN 2% VES — el safety por modo desapareció; la seguridad
   * ahora es la tasa manual. Tasa base = escenario del sistema por modo;
   * si hay tasa manual, esa manda y se calcula el factor de seguridad:
   *   securityFactor = (sistema − manual) / sistema × 100  (por lado)
   * Manual < sistema → factor positivo (descuento); manual > sistema → negativo
   * (recargo visible). rateInfo guarda manual/factor/source por lado, y
   * executeCase los lleva al movimiento (auditoría).
   *
   *   PEN→VES:  USDT = PEN / compra_PEN;  net = USDT·(1-5%);
   *             delivered = net·venta_VES (manual si hay, si no sistema).
   */
  function caseQuoteScenario(settings, fx, req) {
    var pair = req && req.pair;
    if (!Array.isArray(pair) || pair.length !== 2) return { ok: false, error: 'Par inválido.' };
    if (pair[0] === pair[1]) return { ok: false, error: 'Origen y destino iguales.' };

    var dir = req.direction === 'BA' ? 'BA' : 'AB';
    var origin = dir === 'AB' ? pair[0] : pair[1];
    var dest = dir === 'AB' ? pair[1] : pair[0];

    // Parámetros con defaults
    var originMode = req.originMode || 'best';
    var destMode = req.destMode || 'best';
    var originManual = finitePositive(req.originManualRate);
    var destManual = finitePositive(req.destManualRate);
    var refAmount = req.referenceAmountUsd != null ? num(req.referenceAmountUsd) : 10;
    var useActual = !!req.useActualAmount;
    // Si deposit > 0, usar el monto real; si no, usar referenceAmountUsd (default 10)
    var depositVal = (num(req.deposit) || 0) > 0 ? num(req.deposit) : refAmount;
    if (useActual) depositVal = (req.deposit != null && num(req.deposit) != null) ? num(req.deposit) : depositVal;
    if (depositVal <= 0) return { ok: false, error: 'Monto inválido.' };
    var commissionPct = req.commissionPct != null ? num(req.commissionPct) : null;
    var terceroOn = req.terceroOn != null ? req.terceroOn : (settings.tercero > 0);

    // Bootstrap con media FX (sin filtro de ads) para derivar rates y amountUsd.
    // La segunda pasada en [reversed/forward] refinará con ads reales.
    var rateOriginMedia = fx && fx.unitsPerUsdCompra && fx.unitsPerUsdCompra[origin] != null
      ? fx.unitsPerUsdCompra[origin] : null;
    var rateDestMedia = fx && fx.unitsPerUsdVenta && fx.unitsPerUsdVenta[dest] != null
      ? fx.unitsPerUsdVenta[dest] : null;
    if (!rateOriginMedia || !rateDestMedia) {
      return { ok: false, error: 'Sin tasas FX para las monedas del par.' };
    }

    // Tasa efectiva por lado: sistema (modo) o manual si el usuario la activó;
    // factor de seguridad = (sistema − manual)/sistema × 100 (positivo = descuento).
    var rateOrigin, rateDest, sysOrigin, sysDest, factorOrigin, factorDest;
    function applyRates(sO, sD) {
      sysOrigin = sO.originRate;
      sysDest = sD.destRate;
      rateOrigin = (originManual != null && sysOrigin > 0) ? originManual : sysOrigin;
      rateDest = (destManual != null && sysDest > 0) ? destManual : sysDest;
      factorOrigin = (originManual != null && sysOrigin > 0 && rateOrigin !== sysOrigin)
        ? (sysOrigin - rateOrigin) / sysOrigin * 100 : 0;
      factorDest = (destManual != null && sysDest > 0 && rateDest !== sysDest)
        ? (sysDest - rateDest) / sysDest * 100 : 0;
    }
    function srcOf(scn, side, manual) {
      return (manual != null) ? 'manual' : scenarioSource(scn, side);
    }

    // amountUsd: USD equivalente para rateScenarios (si depositVal es fiat origen, derivar USD).
    var amountUsd = depositVal / rateOriginMedia;

    // Obtener escenario de tasa con amountUsd (USD) — fallback a media cuando ads están filtrados.
    var scenarios = rateScenarios(settings, fx, pair, dir, amountUsd, 'compra');
    var om = originMode || 'best';
    var dm = destMode || 'best';
    var sOrig = scenarios[om] || scenarios['best'] || {};
    var sDest = scenarios[dm] || scenarios['best'] || {};

    // Fallback a la media FX POR LADO: solo el lado sin tasa cae a la media del
    // snapshot; el lado con anuncio ejecutable conserva la tasa del libro (antes
    // se sobrescribían los dos y se perdía, p. ej., el Máximo del origen). La
    // fuente explícita por lado la usan la etiqueta y el aviso del panel para
    // señalar la moneda y el lado que realmente cayeron a la media.
    if (!sOrig.originRate) {
      sOrig.originRate = rateOriginMedia;
      sOrig.originAd = null;
      sOrig.originSource = 'media(' + origin + '/compra)';
    }
    if (!sDest.destRate) {
      sDest.destRate = rateDestMedia;
      sDest.destAd = null;
      sDest.destSource = 'media(' + dest + '/venta)';
    }
    // Guardar el escenario elegido (materializa el modo si no existía)
    scenarios[om] = sOrig;
    scenarios[dm] = sDest;
    applyRates(sOrig, sDest);

    var commPct = (commissionPct != null && (typeof commissionPct === 'number') && commissionPct >= 0) ? commissionPct : commissionFor(settings, origin);
    var reversed = !!req.reversed;
    var target = reversed ? num(req.target) : null;

    function rateInfo(collect) {
      var info = {
        originScenarios: scenarios,
        destScenarios: scenarios,
        adUsed: originManual != null ? null : sOrig.originAd,
        originSource: srcOf(sOrig, 'origin', originManual != null ? originManual : null),
        destSource: srcOf(sDest, 'dest', destManual != null ? destManual : null),
        originAdsCount: originManual != null ? null : scenarioAdsCount(sOrig, 'origin'),
        destAdsCount: destManual != null ? null : scenarioAdsCount(sDest, 'dest'),
        originSystemRate: sysOrigin, destSystemRate: sysDest,
        originManualRate: originManual, destManualRate: destManual,
        originSecurityFactor: originManual != null ? factorOrigin : null,
        destSecurityFactor: destManual != null ? factorDest : null,
        // Sin avisos del motor por modo (3g): el Máximo ya no es el tercer
        // anuncio por plataforma, así que la lista de warnings queda vacía.
        warnings: [],
        originRate: rateOrigin, destRate: rateDest,
        quotedRate: collect.quotedRate,
        effectiveRate: collect.effectiveRate,
        marketRate: collect.marketRate,
        profitCommission: collect.profit,
        profitSafety: collect.profitSafety
      };
      // Tramo de la escalera de BEST por lado (P2): solo viaja cuando el lado lo
      // usó de verdad (mismo patrón defensivo que adUsed: con tasa manual el
      // lado no lo expone). Los demás modos no lo llevan.
      if (originManual == null && sOrig.originAd && sOrig.originAd.refUsd != null) {
        info.originRefUsd = sOrig.originAd.refUsd;
      }
      if (destManual == null && sDest.destAd && sDest.destAd.refUsd != null) {
        info.destRefUsd = sDest.destAd.refUsd;
      }
      return info;
    }

    // marketRate: cross (dest/origen) del mejor escenario (siempre sistema)
    var mBest = scenarios.best;
    var marketRate = (mBest && mBest.destRate && mBest.originRate)
      ? mBest.destRate / mBest.originRate : rateDest;

    // §9 ancla + variable: el depósito es el ancla y la ENTREGA viene fijada por
    // el usuario. Se usan los dos importes tal cual (sin recotizar el ancla) y
    // los rates vigentes del escenario/manual; req.target no interviene.
    var deliveredFixed = finitePositive(num(req.deliveredFixed));
    if (deliveredFixed != null) {
      var grossUsdFix = depositVal / rateOrigin;
      var netUsdFix = deliveredFixed / rateDest;
      var profitFix = round2(grossUsdFix - netUsdFix);
      var baseFix = Math.max(profitFix, 0);
      var terceroFix = terceroOn ? round2(baseFix * settings.tercero) : 0;
      var diezmoFix = round3((baseFix - terceroFix) * settings.diezmo);
      var quotedRateFix = rateDest / rateOrigin;
      var effectiveRateFix = deliveredFixed / depositVal;
      var commissionUsdFix = grossUsdFix * commPct; // crudo, sin redondear
      var retainedUsdFix = profitFix - commissionUsdFix; // crudo

      return {
        ok: true, kind: 'scenario', pair: pair.slice(), direction: dir,
        currencyIn: origin, currencyOut: dest,
        deposit: depositVal, delivered: deliveredFixed, grossUsd: grossUsdFix,
        commission: commPct, commissionPct: round2(commPct * 100),
        overridden: false, reversed: false, referencial: (origin === 'EUR' || dest === 'EUR'),
        fixedAmounts: true, commissionUsd: commissionUsdFix, retainedUsd: retainedUsdFix,
        grossProfit: profitFix, profitUsd: profitFix, base: baseFix, diezmo: diezmoFix, tercero: terceroFix,
        neto: round3(profitFix - diezmoFix - terceroFix),
        scenario: {
          originMode: originMode, destMode: destMode,
          originManualRate: originManual, destManualRate: destManual,
          ancla: req.reversed ? 'delivered' : 'deposit', variableEditada: true
        },
        rateInfo: rateInfo({
          quotedRate: quotedRateFix,
          effectiveRate: effectiveRateFix,
          marketRate: marketRate,
          profit: profitFix,
          profitSafety: round2(depositVal * (marketRate - quotedRateFix))
        })
      };
    }

    if (reversed && target != null && target > 0) {
      // INVERSO: target fijado — primera pasada (con depositVal = referenceAmountUsd)
      var netUsd = target / rateDest;
      var grossUsd0 = netUsd / (1 - commPct);
      var deposit0 = round2(grossUsd0 * rateOrigin);
      var amountUsd2 = deposit0 / rateOrigin;
      // Segunda pasada con el depósito calculado
      var sc2 = rateScenarios(settings, fx, pair, dir, amountUsd2, 'compra');
      var sO2 = sc2[om] || sc2['best'] || {}, sD2 = sc2[dm] || sc2['best'] || {};
      if (sO2.originRate && sD2.destRate) {
        scenarios = sc2;
        sOrig = sO2; sDest = sD2;
        applyRates(sOrig, sDest);
      }
      var grossUsd = (target / rateDest) / (1 - commPct);
      var deposit = round2(grossUsd * rateOrigin);
      var delivered = round2(target);
      var netUsd2 = target / rateDest;
      var profit = round2(grossUsd - netUsd2);
      var base = Math.max(profit, 0);
      var tercero = terceroOn ? round2(base * settings.tercero) : 0;
      var diezmo = round3((base - tercero) * settings.diezmo);
      var quotedRateRev = rateDest / rateOrigin;

      return {
        ok: true, kind: 'scenario', pair: pair.slice(), direction: dir,
        currencyIn: origin, currencyOut: dest,
        deposit: deposit, delivered: delivered, grossUsd: grossUsd,
        commission: commPct, commissionPct: round2(commPct * 100),
        overridden: false, reversed: true, referencial: (origin === 'EUR' || dest === 'EUR'),
        grossProfit: profit, profitUsd: profit, base: base, diezmo: diezmo, tercero: tercero,
        neto: round3(profit - diezmo - tercero),
        scenario: {
          originMode: originMode, destMode: destMode,
          originManualRate: originManual, destManualRate: destManual
        },
        rateInfo: rateInfo({
          quotedRate: quotedRateRev,
          effectiveRate: delivered / deposit,
          marketRate: marketRate,
          profit: profit,
          profitSafety: round2(deposit * (marketRate - quotedRateRev))
        })
      };
    }

    // FORWARD: deposit dado — segunda pasada con monto en USD (amountUsd)
    if (!depositVal || depositVal <= 0) return { ok: false, error: 'Monto inválido.' };
    var amountUsd3 = depositVal / rateOrigin;
    var sc3 = rateScenarios(settings, fx, pair, dir, amountUsd3, 'compra');
    var sO3 = sc3[om] || sc3['best'] || {}, sD3 = sc3[dm] || sc3['best'] || {};
    if (sO3.originRate && sD3.destRate) {
      scenarios = sc3;
      sOrig = sO3; sDest = sD3;
      applyRates(sOrig, sDest);
    }
    var grossUsdF = depositVal / rateOrigin;
    var netUsdF = grossUsdF * (1 - commPct);
    var deliveredF = round2(netUsdF * rateDest);
    if (!(deliveredF > 0)) return { ok: false, error: 'Monto demasiado bajo.' };
    var profitF = round2(grossUsdF - netUsdF);
    var baseF = Math.max(profitF, 0);
    var terceroF = terceroOn ? round2(baseF * settings.tercero) : 0;
    var diezmoF = round3((baseF - terceroF) * settings.diezmo);
    var quotedRateF = rateDest / rateOrigin;

    return {
      ok: true, kind: 'scenario', pair: pair.slice(), direction: dir,
      currencyIn: origin, currencyOut: dest,
      deposit: depositVal, delivered: deliveredF, grossUsd: grossUsdF,
      commission: commPct, commissionPct: round2(commPct * 100),
      overridden: false, reversed: false, referencial: (origin === 'EUR' || dest === 'EUR'),
      grossProfit: profitF, profitUsd: profitF, base: baseF, diezmo: diezmoF, tercero: terceroF,
      neto: round3(profitF - diezmoF - terceroF),
      scenario: {
        originMode: originMode, destMode: destMode,
        originManualRate: originManual, destManualRate: destManual,
        referenceAmountUsd: refAmount, useActualAmount: useActual
      },
      rateInfo: rateInfo({
        quotedRate: quotedRateF,
        effectiveRate: deliveredF / depositVal,
        marketRate: marketRate,
        profit: profitF,
        profitSafety: round2(depositVal * (marketRate - quotedRateF))
      })
    };
  }

  // ==================== Casos (comisión 7%/8%, USD/USD, EUR referencial) ====================

  function commissionFor(settings, currencyIn) {
    var v = currencyIn === 'COP' ? settings.commissionCop : settings.commissionDefault;
    return (typeof v === 'number' && isFinite(v) && v > 0 && v < 1) ? v : (currencyIn === 'COP' ? 0.08 : 0.07); // nunca undefined/NaN
  }

  function round2(x) { return Math.round(x * 100) / 100; }
  function round3(x) { return Math.round(x * 1000) / 1000; }
  function round6(x) { return Math.round(x * 1000000) / 1000000; }

  /* El par debe estar en settings.pairs o settings.customPairs (no dirigido:
   * sirve en ambas direcciones). Los pares con EUR son casos referenciales
   * (EUR↔USD, EUR↔VES) y se aceptan siempre que la tasa exista. */
  function pairRegistered(settings, pair) {
    if (pair[0] === 'EUR' || pair[1] === 'EUR') return true;
    var all = (settings.pairs || []).concat(settings.customPairs || []);
    for (var i = 0; i < all.length; i++) {
      if (all[i][0] === pair[0] && all[i][1] === pair[1]) return true;
      if (all[i][0] === pair[1] && all[i][1] === pair[0]) return true;
    }
    return false;
  }

  /* req: { pair: ['VES','PEN'], direction: 'AB'|'BA', deposit }
   *      | { pair: ['VES','PEN'], direction: 'AB'|'BA', target }   (inverso)
   *      | { pair: ['USD','USD'], deposit, deliveredOverride }     (Zelle forward)
   *      | { pair: ['USD','USD'], target }                          (Zelle inverso)
   * Modo inverso: la ENTREGA (target) queda fijada y el depósito se deduce:
   *   usdtCost  = target / unitsPerUsdVenta(destino)
   *   usdtGross = usdtCost / (1 - comisión)
   *   deposit   = usdtGross × unitsPerUsdCompra(origen)
   * USD/USD inverso: deposit = delivered / (1 - margen). En inverso el
   * deliveredOverride no aplica (la entrega la fija target): si llega distinto,
   * se rechaza en lugar de ignorarse.
   * terceroOn: false desactiva el 25 % (tercero 0 y el diezmo en cascada sobre
   * la base); ausente/undefined mantiene el comportamiento histórico (activo).
   * Devuelve cotización completa con desglose fiscal. Sin tasa -> ok:false. */
  function caseQuote(settings, fx, req) {
    var pair = req && req.pair;
    if (!Array.isArray(pair) || pair.length !== 2) return { ok: false, error: 'Par inválido.' };
    // Compatibilidad hacia atrás: sin `terceroOn` el motor sigue aplicando el 25 %.
    var terceroOnQ = (req.terceroOn != null) ? !!req.terceroOn : true;
    var target = num(req.target); // presente => modo inverso
    var reverse = target != null;
    var deposit = reverse ? null : num(req.deposit);
    if (!reverse && (deposit == null || deposit <= 0)) return { ok: false, error: 'Monto a depositar inválido.' };
    if (reverse && target <= 0) return { ok: false, error: 'Monto objetivo (a entregar) inválido.' };
    var usd1, usd2, currencyIn, currencyOut, referencial = false;

    if (pair[0] === 'USD' && pair[1] === 'USD') {
      currencyIn = currencyOut = 'USD';
      usd1 = usd2 = 1;
      var override = num(req.deliveredOverride);
      var margin = settings.zelleMargin != null ? settings.zelleMargin : 0.07;
      var delivered, overridden;
      if (reverse) {
        delivered = round2(target);
        if (override != null && override !== delivered) {
          return { ok: false, error: 'En modo inverso la entrega la fija target; deliveredOverride no aplica.' };
        }
        deposit = round2(delivered / (1 - margin));
        if (!(deposit > 0)) return { ok: false, error: 'Monto demasiado bajo: el depósito redondea a 0.' };
        overridden = false;
      } else {
        delivered = override != null
          ? override
          : round2(deposit * (1 - margin));
        if (override != null && (override <= 0 || override > deposit)) {
          return { ok: false, error: 'Override de entrega inválido (0 < entrega ≤ depósito).' };
        }
        overridden = override != null;
      }
      var profit = round2(deposit - delivered);
      var base = Math.max(profit, 0);
      var tercero = terceroOnQ ? round2(base * settings.tercero) : 0;
      var diezmo = round3((base - tercero) * settings.diezmo);
      var rawProfit = deposit - delivered;
      var rawBase = Math.max(rawProfit, 0);
      var rawTercero = terceroOnQ ? rawBase * settings.tercero : 0;
      return {
        ok: true, kind: 'usd-usd', pair: ['USD', 'USD'], direction: 'AB',
        currencyIn: 'USD', currencyOut: 'USD',
        deposit: deposit, delivered: delivered, grossUsd: deposit,
        commission: 0, commissionPct: 0, marginPct: deposit > 0 ? round2(profit / deposit * 100) : null,
        overridden: overridden, reversed: reverse, referencial: false,
        grossProfit: profit, profitUsd: profit, base: base, diezmo: diezmo, tercero: tercero,
        neto: round3(profit - diezmo - tercero),
        raw: { profit: rawProfit, tercero: rawTercero, diezmo: (rawBase - rawTercero) * settings.diezmo },
        rateInfo: { source: 'override/margen Zelle' }
      };
    }

    if (pair[0] === pair[1]) return { ok: false, error: 'Origen y destino iguales.' };
    if (!pairRegistered(settings, pair)) {
      return { ok: false, error: 'Par no registrado: agrégalo en pares personalizados.', unregistered: pair.slice() };
    }

    var dir = req.direction === 'BA' ? 'BA' : 'AB';
    currencyIn = dir === 'AB' ? pair[0] : pair[1];
    currencyOut = dir === 'AB' ? pair[1] : pair[0];
    if (currencyIn === 'EUR' || currencyOut === 'EUR') referencial = true;
    // SPEC: ORIGEN con compra(A) (cuántos fiat por USD al comprar) y DESTINO con venta(B).
    usd1 = unitPerUsdOf(fx, currencyIn, 'compra');
    usd2 = unitPerUsdOf(fx, currencyOut, 'venta');
    if (usd1 == null) return { ok: false, error: 'Sin tasa de compra para ' + currencyIn + ': no se inventan datos.', missing: currencyIn, referencial: referencial };
    if (usd2 == null) return { ok: false, error: 'Sin tasa de venta para ' + currencyOut + ': no se inventan datos.', missing: currencyOut, referencial: referencial };

    var commission = commissionFor(settings, currencyIn);
    var delivered, grossUsd, usdtCost, profitUnrounded, baseRaw;
    if (reverse) {
      delivered = round2(target);
      usdtCost = delivered / usd2;                        // USDT que cuesta cubrir el target (lado venta del destino)
      grossUsd = usdtCost / (1 - commission);             // USDT bruto a vender
      deposit = round2(grossUsd * usd1);                  // depósito del cliente (lado compra del origen)
      if (!(deposit > 0)) {
        return { ok: false, error: 'Monto demasiado bajo: el depósito redondea a 0.' };
      }
    } else {
      grossUsd = deposit / usd1;                          // valor del depósito en USD (lado compra del origen)
      delivered = round2(grossUsd * usd2 * (1 - commission));
      if (delivered == null || !(delivered > 0)) {
        return { ok: false, error: 'Monto demasiado bajo: la entrega redondea a 0.' };
      }
      usdtCost = delivered / usd2;
    }
    var usdOut = usdtCost;
    profitUnrounded = grossUsd - usdOut;                 // ≈ grossUsd × comisión (valor crudo)
    baseRaw = Math.max(profitUnrounded, 0);
    var profit = round2(profitUnrounded);
    var base = Math.max(profit, 0);
    var tercero = terceroOnQ ? round2(base * settings.tercero) : 0;
    var diezmo = round3((base - tercero) * settings.diezmo);
    var rawTerceroPair = terceroOnQ ? baseRaw * settings.tercero : 0;
    return {
      ok: true, kind: 'pair', pair: pair.slice(), direction: dir,
      currencyIn: currencyIn, currencyOut: currencyOut,
      deposit: deposit, delivered: delivered, grossUsd: grossUsd,
      commission: commission, commissionPct: round2(commission * 100),
      overridden: false, reversed: reverse, referencial: referencial,
      grossProfit: profit, profitUsd: profit, base: base, diezmo: diezmo, tercero: tercero,
      neto: round3(profit - diezmo - tercero),
      raw: { profit: profitUnrounded, tercero: rawTerceroPair, diezmo: (baseRaw - rawTerceroPair) * settings.diezmo },
      rateInfo: {
        unitsPerUsdIn: usd1, unitsPerUsdOut: usd2,
        rateInPerOut: usd2 / usd1
      }
    };
  }

  function unitPerUsdOf(fx, code, side) {
    if (code === 'USD') return 1;
    var bag = fx && (side === 'compra' ? fx.unitsPerUsdCompra : fx.unitsPerUsdVenta);
    return bag ? finitePositive(bag[code]) : null;
  }

  /* Ejecuta un caso: registra el movimiento en el libro ("auto-registering").
   * depositAccount = cuenta donde entra el depósito del cliente;
   * deliverAccount = cuenta desde la que sale lo entregado (null = externo).
   * Si `req` trae originMode/destMode (panel de escenarios), la cotización se
   * delega en caseQuoteScenario: UNA sola cotización para desglose y registro
   * (comisión por req.commissionPct; depósito/entrega/effectiveRate/commissionPct/
   * modos/rateInfo del escenario quedan en el movimiento). */
  function executeCase(state, fx, req) {
    var scenario = !!(req && (req.originMode != null || req.destMode != null));
    var q = scenario ? caseQuoteScenario(state.settings, fx, req) : caseQuote(state.settings, fx, req);
    if (!q.ok) return q;
    var rateIn = scenario
      ? q.rateInfo.originRate
      : (q.rateInfo.unitsPerUsdIn != null ? q.rateInfo.unitsPerUsdIn : 1);
    var rateOut = scenario
      ? q.rateInfo.destRate
      : (q.rateInfo.unitsPerUsdOut != null ? q.rateInfo.unitsPerUsdOut : 1);
    var caseMeta = {
      kind: q.kind, pair: q.pair, direction: q.direction,
      commission: q.commission, commissionPct: q.commissionPct,
      marginPct: q.marginPct || null, overridden: q.overridden, reversed: q.reversed === true, referencial: q.referencial,
      grossUsd: q.grossUsd, profitUsd: q.profitUsd,
      base: q.base, diezmo: q.diezmo, tercero: q.tercero, neto: q.neto,
      raw: q.raw,
      rateAtIn: rateIn, rateAtOut: rateOut
    };
    // Nombre de quien manda el trade con tercero (lo aporta la UI; el motor no
    // lo calcula ni lo usa: solo se conserva en el movimiento registrado).
    if (req.terceroNombre) caseMeta.terceroNombre = req.terceroNombre;
    if (scenario) {
      // Registro guiado por el quote del panel: modos elegidos, tasa efectiva y
      // rateInfo del escenario quedan en el movimiento (deposit/delivered son
      // los montos in/out; nunca se re-cotiza con caseQuote).
      caseMeta.originMode = q.scenario.originMode;
      caseMeta.destMode = q.scenario.destMode;
      // 3e: la seguridad es la tasa manual (factor de seguridad por lado);
      // el 2% por modo ya no existe. rateInfo guarda manual/factor/source.
      caseMeta.originManualRate = q.scenario.originManualRate;
      caseMeta.destManualRate = q.scenario.destManualRate;
      // §9: ancla + variable y descomposición de la plusvalía (solo si vienen).
      if (q.scenario.ancla != null) caseMeta.ancla = q.scenario.ancla;
      if (q.scenario.variableEditada != null) caseMeta.variableEditada = q.scenario.variableEditada;
      if (q.commissionUsd != null) caseMeta.commissionUsd = q.commissionUsd;
      if (q.retainedUsd != null) caseMeta.retainedUsd = q.retainedUsd;
      caseMeta.effectiveRate = q.rateInfo.effectiveRate;
      caseMeta.rateInfo = {
        originRate: q.rateInfo.originRate, destRate: q.rateInfo.destRate,
        quotedRate: q.rateInfo.quotedRate, effectiveRate: q.rateInfo.effectiveRate,
        marketRate: q.rateInfo.marketRate,
        originSource: q.rateInfo.originSource, destSource: q.rateInfo.destSource,
        originSystemRate: q.rateInfo.originSystemRate, destSystemRate: q.rateInfo.destSystemRate,
        originManualRate: q.rateInfo.originManualRate, destManualRate: q.rateInfo.destManualRate,
        originSecurityFactor: q.rateInfo.originSecurityFactor, destSecurityFactor: q.rateInfo.destSecurityFactor,
        adUsed: q.rateInfo.adUsed
      };
      // Tramo de la escalera de BEST (P2): al movimiento solo si existió.
      if (q.rateInfo.originRefUsd != null) caseMeta.rateInfo.originRefUsd = q.rateInfo.originRefUsd;
      if (q.rateInfo.destRefUsd != null) caseMeta.rateInfo.destRefUsd = q.rateInfo.destRefUsd;
    }
    var mv = {
      date: req.date, type: 'operation',
      in: { account: req.depositAccount || null, currency: q.currencyIn, amount: q.deposit, rateAt: rateIn },
      // Sin cuenta de entrega (undefined/null) la salida es EXTERNA: nunca se hereda
      // la cuenta del depósito.
      out: { account: req.deliverAccount != null ? req.deliverAccount : null, currency: q.currencyOut, amount: q.delivered, rateAt: rateOut },
      note: req.note || ('Caso ' + q.currencyIn + '→' + q.currencyOut + (q.referencial ? ' (referencial)' : '')),
      // Los trades son SIEMPRE del negocio: la marca va en el movimiento (al mismo
      // nivel que `case`), que es lo que lee `ambitoPorCuenta`.
      meta: { case: caseMeta, ambito: 'negocio' }
    };
    var saved = appendMovement(state, mv);
    return { ok: true, quote: q, movement: saved };
  }

  // ==================== Libro mayor (ledger) con cadena de hashes ====================

  function periodOfDate(date) {
    return /^\d{4}-\d{2}/.test(date || '') ? date.slice(0, 7) : null;
  }

  /* Fecha YYYY-MM-DD real (regex anclada + calendario válido): evita que una
   * fecha malformada eluda el bloqueo de periodo (periodId = null). */
  function isValidDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    var t = Date.parse(s + 'T00:00:00Z');
    if (!isFinite(t)) return false;
    var d = new Date(t);
    return d.getUTCFullYear() === +s.slice(0, 4) && d.getUTCMonth() === +s.slice(5, 7) - 1 && d.getUTCDate() === +s.slice(8, 10);
  }

  function _assertEntry(mv, field, state) {
    var e = mv[field];
    if (e == null) return null;
    if (typeof e !== 'object') throw new Error('Entrada ' + field + ' inválida.');
    var amount = num(e.amount);
    if (amount == null || amount <= 0) throw new Error('Monto de ' + field + ' debe ser > 0.');
    if (CURRENCIES.indexOf(e.currency) < 0) throw new Error('Moneda inválida en ' + field + ': ' + e.currency);
    if (e.account != null && !accountById(state, e.account)) throw new Error('Cuenta desconocida en ' + field + ': ' + e.account);
    if (e.account != null && accountById(state, e.account).currency !== e.currency) {
      throw new Error('La cuenta ' + e.account + ' no opera ' + e.currency + '.');
    }
    return { account: e.account || null, currency: e.currency, amount: amount, rateAt: num(e.rateAt) };
  }

  /* Movimiento: {id, seq, date, type, in, out, note, meta:{}, prevHash, hash}.
   * Append-only: nunca se edita ni borra; el hash se calcula sobre el JSON canónico
   * SIN los campos hash (prevHash incluido vía encadenamiento explícito). */
  function appendMovement(state, mv) {
    if (!mv || typeof mv !== 'object') throw new Error('Movimiento inválido.');
    if (MOVEMENT_TYPES.indexOf(mv.type) < 0) throw new Error('Tipo de movimiento inválido: ' + mv.type);
    if (mv.type === 'legacy' && mv.date == null) {
      // El legado v1 puede traer fechas inválidas: se acepta date=null en legacy sin perder el dato.
    } else if (!isValidDate(mv.date)) {
      throw new Error('Fecha inválida (YYYY-MM-DD real): ' + mv.date);
    }
    var periodId = periodOfDate(mv.date);
    if (state.periods[periodId] && state.periods[periodId].closedAt) {
      throw new Error('El periodo ' + periodId + ' está cerrado; no se aceptan movimientos de ' + mv.date + '.');
    }
    var entry = _assertEntry(mv, 'in', state);
    var exit = _assertEntry(mv, 'out', state);
    if (!entry && !exit) throw new Error('El movimiento no tiene ni entrada ni salida.');
    if (mv.type === 'withdrawal' && entry) throw new Error('Un retiro solo tiene salida.');
    if (mv.type === 'contribution' && exit) throw new Error('Un aporte solo tiene entrada.');
    if (mv.type === 'opening' && exit) throw new Error('Un asiento de apertura solo tiene entrada.');
    if (mv.type === 'opening' && !entry) throw new Error('Un asiento de apertura necesita una entrada (in).');

    var prev = state.movements[state.movements.length - 1];
    var seq = state.movements.length + 1;
    var clean = {
      seq: seq, date: mv.date, type: mv.type,
      in: entry, out: exit,
      note: mv.note || '',
      meta: mv.meta && typeof mv.meta === 'object' ? mv.meta : {},
      prevHash: prev ? prev.hash : GENESIS
    };
    clean.hash = sha256Hex(canonicalJson(clean));
    clean.id = 'mv-' + seq;
    state.movements.push(clean);
    return clean;
  }

  function verifyChain(movements) {
    if (!Array.isArray(movements)) return false;
    for (var i = 0; i < movements.length; i++) {
      var m = movements[i];
      var clean = {
        seq: m.seq, date: m.date, type: m.type, in: m.in, out: m.out,
        note: m.note || '', meta: m.meta || {},
        prevHash: i === 0 ? GENESIS : movements[i - 1].hash
      };
      if (m.prevHash !== clean.prevHash) return false;
      if (m.hash !== sha256Hex(canonicalJson(clean))) return false;
    }
    return true;
  }

  function chainHead(movements) {
    return movements && movements.length ? movements[movements.length - 1].hash : null;
  }

  // ==================== Saldos por cuenta ====================

  function accountBalance(state, accountId) {
    var acc = accountById(state, accountId);
    if (!acc) return null;
    /* `acc.opening` es legado (datos antiguos/respaldos): la apertura vigente son
     * los movimientos tipo 'opening', que sí van fechados y encadenados. */
    var opening = num(acc.opening) || 0, credits = 0, debits = 0;
    state.movements.forEach(function (m) {
      if (m.in && m.in.account === accountId) {
        if (m.type === 'opening') opening += m.in.amount;
        else credits += m.in.amount;
      }
      if (m.out && m.out.account === accountId) debits += m.out.amount;
    });
    return { account: accountId, currency: acc.currency, opening: opening, credits: credits, debits: debits, native: opening + credits - debits };
  }

  // ==================== Balance general ====================

  /* Balance nativo por moneda (apertura + créditos − débitos, exacto), valoración en
   * USD con unitsPerUsd actual, pasivos (diezmo/tercero acumulados de operaciones:
   * ya están expresados en USD, se suman crudos sin dividir por tasa), por cobrar =
   * pendiente de los préstamos vivos (`receivablesUsd`), capital = activos + por
   * cobrar − pasivos y fxDiff = "revalorización FX" (valor actual menos el valor a
   * la tasa de cada movimiento). Los pagos registrados (`meta.person` con concepto
   * 'pago' o sin concepto, NUNCA un 'prestamo'/'cobro') BAJAN el pasivo por su valor
   * USD: a 'Iglesia' el diezmo, a cualquier otra persona el tercero; el resto negativo
   * de redondeo (< 1 céntimo) se fija en 0. Reglas:
   * (1) una moneda con flujos SIN `rateAt`
   * queda sin fxDiff (null + aviso): aportes/retiros sin valor histórico no se
   * presentan como revalorización; (2) `cuadre` compara la suma de saldos por cuenta
   * contra una agregación independiente en una pasada sobre los movimientos
   * (aperturas + créditos − débitos por moneda); (3) la valoración USD de una moneda
   * sin tasa se excluye con aviso (el saldo nativo se conserva; no se cuenta como 0);
   * (4) el `acc.opening` heredado (apertura sin tasa histórica) se valora a la tasa
   * ACTUAL en `usdAtMovs`, igual que en `treasury()`: aporta 0 al fxDiff, porque un
   * saldo sin tasa de origen no puede generar revalorización. */
  function balance(state, fx) {
    var res = { currencies: {}, assetsUsd: 0, receivablesUsd: 0, liabilities: { diezmo: 0, tercero: 0, total: 0, byCurrency: {} }, equityUsd: 0, fxDiffUsd: 0, cuadre: true, warnings: [], fxNote: 'El cuadre exacto es el nativo por moneda; el total USD es valoración a tasas actuales (FX).' };
    var byCurrency = {};
    var openings = {}, credits = {}, debits = {}, openingLegado = {};
    state.accounts.forEach(function (acc) {
      var b = accountBalance(state, acc.id);
      var slot = byCurrency[acc.currency] = byCurrency[acc.currency] || { native: 0, usdNow: null, usdAtMovs: 0, fxDiff: null, cuadre: true, accounts: [] };
      slot.native += b.native;
      slot.accounts.push({ id: acc.id, name: acc.name, native: b.native });
      openings[acc.currency] = (openings[acc.currency] || 0) + (num(acc.opening) || 0);
      // Apertura heredada aparte: suma al nativo pero no tiene tasa histórica.
      openingLegado[acc.currency] = (openingLegado[acc.currency] || 0) + (num(acc.opening) || 0);
    });
    // Agregación independiente (cuadre) + valoración histórica por movimiento (fxDiff).
    var atMovs = {}, unvalued = {};
    state.movements.forEach(function (m) {
      [['in', +1], ['out', -1]].forEach(function (lado) {
        var leg = m[lado[0]];
        if (!leg) return;
        if (leg.account != null) {
          if (m.type === 'opening' && lado[0] === 'in') {
            // Simétrico con accountBalance: la apertura suma en `openings`, no en `credits`.
            var accOpening = accountById(state, leg.account);
            var codeOpening = accOpening ? accOpening.currency : leg.currency;
            openings[codeOpening] = (openings[codeOpening] || 0) + leg.amount;
          } else {
            var bucket = lado[0] === 'in' ? credits : debits;
            bucket[leg.currency] = (bucket[leg.currency] || 0) + leg.amount;
          }
        }
        var rateAt = finitePositive(leg.rateAt);
        var slotA = atMovs[leg.currency] = atMovs[leg.currency] || { sum: 0 };
        if (rateAt == null) { unvalued[leg.currency] = (unvalued[leg.currency] || 0) + 1; return; }
        slotA.sum += lado[1] * (leg.amount / rateAt);
      });
      if (m.type === 'operation' && m.meta && m.meta.case) {
        // El diezmo/tercero del caso se acumulan EN USD: se suman los valores crudos
        // (meta.case.raw cuando existe), nunca divididos por la tasa del movimiento.
        var c = m.meta.case;
        var raw = c.raw || { diezmo: c.diezmo, tercero: c.tercero };
        var slotL = res.liabilities.byCurrency.USD = res.liabilities.byCurrency.USD || { diezmo: 0, tercero: 0, usd: 0 };
        slotL.diezmo += raw.diezmo || 0;
        slotL.tercero += raw.tercero || 0;
        res.liabilities.diezmo += raw.diezmo || 0;
        res.liabilities.tercero += raw.tercero || 0;
      }
      // Solo un pago ('pago' o sin concepto) baja el pasivo: 'prestamo' y 'cobro' no lo tocan.
      var concepto = (m.meta && m.meta.concepto) || 'pago';
      if (m.meta && m.meta.person && m.out && concepto === 'pago') {
        // Un pago ya hecho baja el pasivo: la deuda se acumula en USD, así que se
        // descuenta el valor USD de la salida con el mismo criterio que una pata
        // (USD = amount / rateAt). Sin `rateAt` se toma 1: se registró sin tasa.
        var pUsd = num(m.out.amount) || 0;
        var pRate = finitePositive(m.out.rateAt);
        if (pRate != null) pUsd = pUsd / pRate;
        if (m.meta.person === IGLESIA) res.liabilities.diezmo -= pUsd;
        else res.liabilities.tercero -= pUsd;
      }
    });
    Object.keys(byCurrency).forEach(function (code) {
      var rate = unitPerUsdOf(fx, code);
      var slot = byCurrency[code];
      slot.usdNow = rate != null ? slot.native / rate : null;
      // Valoración histórica: los movimientos a su propia tasa y la apertura heredada
      // (sin tasa de origen) a la tasa ACTUAL, así su aporte al fxDiff es exactamente 0.
      slot.usdAtMovs = atMovs[code] ? atMovs[code].sum : 0;
      if (rate != null) slot.usdAtMovs += (openingLegado[code] || 0) / rate;
      var recomputed = (openings[code] || 0) + (credits[code] || 0) - (debits[code] || 0);
      slot.cuadre = Math.abs(recomputed - slot.native) <= 1e-9;
      if (!slot.cuadre) res.cuadre = false;
      if (unvalued[code]) {
        slot.fxDiff = null;
        res.warnings.push('fxDiff no disponible para ' + code + ': hay ' + unvalued[code] + ' flujo(s) sin valoración histórica (rateAt).');
      } else if (rate != null) {
        slot.fxDiff = (slot.native / rate) - slot.usdAtMovs;
      }
      if (slot.usdNow != null) res.assetsUsd += slot.usdNow;
      else if (slot.native !== 0) res.warnings.push('Balance USD incompleto: sin tasa para ' + code + ' (saldo nativo ' + slot.native + ' excluido de la valoración, no contado como 0).');
      if (slot.fxDiff != null) res.fxDiffUsd += slot.fxDiff;
      res.currencies[code] = slot;
    });
    // Los pasivos quedan en USD; los pagos los descuentan y el ruido de coma flotante
    // no debe dejar un pasivo en −0,00x: solo se fija en 0 si falta menos de un céntimo.
    ['diezmo', 'tercero'].forEach(function (k) {
      var v = res.liabilities[k];
      if (v <= 0 && v > -0.01) res.liabilities[k] = 0;
    });
    res.liabilities.total = res.liabilities.diezmo + res.liabilities.tercero; // USD crudos, sin conversión
    res.liabilities.byCurrency.USD = res.liabilities.byCurrency.USD || { diezmo: 0, tercero: 0, usd: 0 };
    res.liabilities.byCurrency.USD.diezmo = res.liabilities.diezmo;
    res.liabilities.byCurrency.USD.tercero = res.liabilities.tercero;
    res.liabilities.byCurrency.USD.usd = res.liabilities.total;
    // Por cobrar: lo que aún te deben los préstamos vivos. NO es un activo físico (no
    // entra en `assetsUsd`): se suma aparte al patrimonio, porque prestar convierte
    // efectivo en un derecho de cobro y el patrimonio no debe caer por prestar.
    var sinTasa = [];
    prestamos(state, fx).prestamos.forEach(function (p) {
      if (p.estado !== 'pendiente') return; // lo cobrado ya no se debe
      if (p.pendienteUsd == null) { sinTasa.push(p.id || '?'); return; } // sin tasa: no se cuenta como 0
      res.receivablesUsd += p.pendienteUsd;
    });
    if (sinTasa.length) {
      res.warnings.push('Por cobrar incompleto: préstamo(s) sin tasa de cambio ' + sinTasa.join(', ') + ' excluido(s) del patrimonio.');
    }
    res.equityUsd = res.assetsUsd + res.receivablesUsd - res.liabilities.total;
    return res;
  }

  // ==================== Personas (25 % por persona + diezmo) ====================

  /* El diezmo es una sola deuda con la iglesia: no lleva nombre en el movimiento,
   * así que se atribuye a esta persona fija. El tercero de un trade sin nombre no
   * tiene a quién cobrarse: va a SIN_ASIGNAR para que el total nunca lo pierda. */
  var IGLESIA = 'Iglesia';
  var SIN_ASIGNAR = 'Sin asignar';

  /* Movimientos 'operation' que le corresponden a una persona: los que llevan su
   * `meta.case.terceroNombre`; para 'Iglesia', todos (el diezmo sale de cada base);
   * para 'Sin asignar', los que tienen tercero > 0 y ningún nombre. */
  /* Una reversa es un movimiento `operation` con `meta.case.reversalOf` (el seq del
   * original) o, si el original no tenía `meta.case`, `meta.reversalOf`: sus importes
   * del caso vienen NEGADOS y resta en todos los agregados. Se detecta por la
   * PRESENCIA de la clave para reconocer también reversas con reversalOf null. */
  function _esReversa(m) {
    var meta = (m && m.meta && typeof m.meta === 'object') ? m.meta : null;
    var c = (meta && meta.case && typeof meta.case === 'object') ? meta.case : null;
    return !!((c && Object.prototype.hasOwnProperty.call(c, 'reversalOf')) ||
      (meta && Object.prototype.hasOwnProperty.call(meta, 'reversalOf')));
  }

  function personTrades(state, name) {
    var movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    return movs.filter(function (m) {
      if (m.type !== 'operation') return false;
      if (name === IGLESIA) return true;
      var c = m.meta && m.meta.case;
      if (!c) return false;
      if (name === SIN_ASIGNAR) {
        var raw = c.raw || { diezmo: c.diezmo, tercero: c.tercero };
        return !c.terceroNombre && Math.abs(num(raw.tercero) || 0) > 1e-12;
      }
      return c.terceroNombre === name;
    });
  }

  /* Valor en USD de un préstamo (`meta.prestamo`):
   *   origen = lo prestado valuado el día del préstamo (A: `monto`; B: `monto / tasaOrigen`)
   *   hoy    = valor de mercado (A: `monto`, importe FIJO en USD; B: `monto / fx.unitsPerUsd`)
   * Sin `fx` el tipo B no se puede revaluar: `hoy` queda null (el llamador decide qué
   * hacer, nunca se cuenta como 0). Sin `monto`/`tasaOrigen` usables `origen` queda null:
   * falta el dato, no es un préstamo de 0. */
  function _prestamoUsd(p, fx) {
    var monto = num(p && p.monto);
    if (monto == null) return { origen: null, hoy: null };
    if ((p.tipo || 'A') !== 'B') return { origen: monto, hoy: monto };
    var tasaOrigen = finitePositive(p.tasaOrigen);
    var rate = (p.moneda === 'USD') ? 1 : finitePositive(fx && fx.unitsPerUsd ? fx.unitsPerUsd[p.moneda] : null);
    return { origen: tasaOrigen != null ? monto / tasaOrigen : null, hoy: rate != null ? monto / rate : null };
  }

  /* Saldo por persona DERIVADO del libro (no se guarda estado nuevo):
   * owed25 = 25 % de los trades que manda esa persona; owedDiezmo = diezmo de todos
   * los trades (deuda con 'Iglesia'); paid = pagos ya registrados a esa persona
   * (`meta.person` con concepto 'pago' o sin concepto) valorados en USD; balance > 0 =
   * se le debe, < 0 = él debe.
   * Préstamos (`meta.concepto`): `prestamos` = USD prestado todavía vigente (el tipo A es
   * fijo; el tipo B se revalúa con `fx`) y `cobros` = USD ya devuelto; ambos RESTAN y
   * SUMAN al saldo porque un préstamo es deuda a favor de quien prestó.
   *   balance = owed25 + owedDiezmo − paid − prestamos + cobros
   * Se acumula el valor EXACTO (`meta.case.raw`, igual que `balance` y `manifest`) y
   * se redondea solo al devolver: owed25/owedDiezmo/paid = round3, así la suma de
   * personas cuadra con los pasivos del balance (el detalle del informe va en round2).
   * `fx` es OPCIONAL: sin tasas el tipo B se valora a su tasa de origen (aviso en
   * `warnings`, colgado como propiedad NO enumerable para que quien recorre
   * `Object.keys(ledger)` siga viendo solo personas). */
  function personLedger(state, fx) {
    var acc = {};
    var warnings = [];
    function slot(name) {
      if (!acc[name]) acc[name] = { name: name, owed25: 0, owedDiezmo: 0, paid: 0, prestamos: 0, cobros: 0 };
      return acc[name];
    }
    var movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    movs.forEach(function (m) {
      var meta = m.meta || {};
      var c = meta.case;
      if (m.type === 'operation' && c) {
        var raw = c.raw || { diezmo: c.diezmo, tercero: c.tercero };
        var tercero = num(raw.tercero) || 0;
        var diezmo = num(raw.diezmo) || 0;
        // El raw de una reversa viene NEGADO: el guard es por distinto de 0 (no > 0)
        // para que la reversa reste de verdad.
        if (c.terceroNombre) slot(c.terceroNombre).owed25 += tercero;
        else if (Math.abs(tercero) > 1e-12) slot(SIN_ASIGNAR).owed25 += tercero; // deuda sin dueño: no desaparece
        if (Math.abs(diezmo) > 1e-12) slot(IGLESIA).owedDiezmo += diezmo; // 'Iglesia' existe solo si hay diezmo
      }
      // Sin `concepto` (o 'pago') el movimiento es un pago: comportamiento de siempre.
      var concepto = meta.concepto || 'pago';
      if (meta.person && m.out && concepto === 'pago') {
        // La deuda está en USD y el pago sale en la moneda de la cuenta: mismo criterio
        // que `balance` (USD = amount / rateAt, unitsPerUsd). Sin `rateAt` en una moneda
        // que no es USD no hay tasa registrada: se asume 1 (queda a la vista en el saldo).
        var amt = num(m.out.amount) || 0;
        var rate = finitePositive(m.out.rateAt);
        slot(meta.person).paid += (rate != null) ? amt / rate : amt;
      }
      // Préstamo hecho a la persona: suma deuda a su cargo (resta en el saldo).
      if (meta.person && concepto === 'prestamo') {
        var v = _prestamoUsd(meta.prestamo, fx);
        var vigente = v.hoy;
        if (vigente == null) {
          vigente = v.origen;
          if (vigente != null) warnings.push('prestamos tipo B sin fx: valorados a su tasa de origen');
        }
        if (vigente != null) slot(meta.person).prestamos += vigente;
      }
      // Cobro (devolución) del préstamo: dinero que ENTRA, valorado a la tasa de ese día.
      if (meta.person && concepto === 'cobro' && m.in) {
        var devuelto = num(m.in.amount) || 0;
        var rateIn = finitePositive(m.in.rateAt);
        slot(meta.person).cobros += (rateIn != null) ? devuelto / rateIn : devuelto;
      }
    });
    var res = {};
    Object.keys(acc).forEach(function (name) {
      var s = acc[name];
      var owed25 = round3(s.owed25);
      var owedDiezmo = round3(s.owedDiezmo);
      var paid = round3(s.paid);
      var prestamosUsd = round3(s.prestamos);
      var cobrosUsd = round3(s.cobros);
      res[name] = {
        name: name,
        owed25: owed25,
        owedDiezmo: owedDiezmo,
        paid: paid,
        prestamos: prestamosUsd,
        cobros: cobrosUsd,
        balancePrestamos: round3(cobrosUsd - prestamosUsd),
        balance: round3(owed25 + owedDiezmo - paid - prestamosUsd + cobrosUsd),
        // Conteo con signo: +1 normal, −1 reversa (case.reversalOf).
        trades: personTrades(state, name).reduce(function (n, m) {
          return n + (_esReversa(m) ? -1 : 1);
        }, 0)
      };
    });
    Object.defineProperty(res, 'warnings', { value: warnings, enumerable: false });
    return res;
  }

  /* Detalle para el informe de una persona: sus trades (fecha, par, base, 25 %,
   * diezmo, más los dos lados del movimiento en su moneda nativa) y sus pagos,
   * ambos ordenados por fecha y luego por seq. Los agregados salen de personLedger,
   * así el informe y la lista nunca muestran cifras distintas; una persona
   * inexistente devuelve ceros con los arrays vacíos. `fx` es OPCIONAL y solo sirve
   * para revaluar los préstamos tipo B: sin él se valoran a su tasa de origen. */
  function personReport(state, name, fx) {
    var nombre = (name == null) ? '' : String(name);
    // Las reversas no duplican filas del detalle: los totales salen de personLedger
    // (que sí las resta). El histórico conserva el original y su reversa.
    var trades = personTrades(state, nombre).filter(function (m) { return !_esReversa(m); }).map(function (m) {
      var c = (m.meta && m.meta.case) || {};
      var ladoIn = m.in || {}, ladoOut = m.out || {};
      return {
        seq: m.seq, date: m.date, pair: c.pair || null,
        base: round2(num(c.base) || 0),
        tercero: round2(num(c.tercero) || 0),
        diezmo: round3(num(c.diezmo) || 0),
        // Lados del movimiento tal cual quedaron en el libro (importe nativo + moneda).
        currencyIn: ladoIn.currency || null,
        amountIn: num(ladoIn.amount),
        currencyOut: ladoOut.currency || null,
        amountOut: num(ladoOut.amount)
      };
    });
    var payments = [];
    var movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    movs.forEach(function (m) {
      if (m.meta && m.meta.person === nombre && m.out) {
        payments.push({ seq: m.seq, date: m.date, amount: round2(num(m.out.amount) || 0), account: m.out.account || null });
      }
    });
    var byDateSeq = function (a, b) {
      if ((a.date || '') !== (b.date || '')) return (a.date || '') < (b.date || '') ? -1 : 1;
      return a.seq - b.seq;
    };
    trades.sort(byDateSeq);
    payments.sort(byDateSeq);
    var agg = personLedger(state, fx)[nombre] || { owed25: 0, owedDiezmo: 0, paid: 0, balance: 0 };
    return {
      name: nombre,
      trades: trades,
      owed25: agg.owed25,
      owedDiezmo: agg.owedDiezmo,
      paid: agg.paid,
      balance: agg.balance,
      payments: payments
    };
  }

  /* Préstamos a personas: un movimiento por préstamo (`meta.concepto = 'prestamo'` con
   * `meta.prestamo = { tipo, moneda, monto, tasaOrigen }`) y sus devoluciones
   * (`meta.concepto = 'cobro'` con el mismo `meta.prestamoId`; puede haber varios cobros
   * parciales). Se recorre en orden de `seq`, así el orden del array de movimientos no
   * altera las cifras. Por préstamo:
   *   usdOrigen  = lo prestado el día del préstamo (A: `monto`; B: `monto / tasaOrigen`)
   *   usdHoy     = lo que vale hoy (A: `monto`, FIJO; B: `monto / fx.unitsPerUsd[moneda]`)
   *   cobradoUsd = lo devuelto, cada cobro con su `in.rateAt` (amount / rateAt)
   *   pendienteUsd = usdHoy − cobradoUsd (en el tipo B se revalúa lo que falta)
   *   resultadoUsd = cobradoUsd − usdOrigen (ganancia/pérdida por el cambio)
   * `estado` = 'cobrado' cuando no queda pendiente (≤ 0,01 USD de ruido de coma flotante).
   * Lo que no se puede valorar queda null + aviso (nunca 0); los totales suman las
   * cifras YA redondeadas de cada préstamo y quedan null si algún préstamo no se pudo
   * valorar, para no dar por buena una suma incompleta. */
  function prestamos(state, fx) {
    var res = { prestamos: [], totals: { usdOrigen: 0, cobradoUsd: 0, pendienteUsd: 0, resultadoUsd: 0 }, warnings: [] };
    var warn = function (msg) { if (res.warnings.indexOf(msg) < 0) res.warnings.push(msg); };
    var movs = ((state && Array.isArray(state.movements)) ? state.movements : [])
      .slice().sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    // Los cobros se indexan antes de recorrer los préstamos: en el libro pueden ir después.
    var cobradoPorId = {};
    movs.forEach(function (m) {
      var meta = m.meta || {};
      if (meta.concepto !== 'cobro' || !meta.prestamoId || !m.in) return;
      var amt = num(m.in.amount) || 0;
      var rate = finitePositive(m.in.rateAt);
      cobradoPorId[meta.prestamoId] = (cobradoPorId[meta.prestamoId] || 0) + ((rate != null) ? amt / rate : amt);
    });
    var items = [];
    movs.forEach(function (m) {
      var meta = m.meta || {};
      if (meta.concepto !== 'prestamo') return;
      var p = meta.prestamo || {};
      var v = _prestamoUsd(p, fx);
      if (v.origen == null) {
        warn('prestamo ' + (meta.prestamoId || '?') + ' sin monto/tasaOrigen utilizable: no se valora');
        return;
      }
      var tipo = (p.tipo || 'A');
      if (tipo === 'B' && v.hoy == null) {
        warn('prestamo ' + (meta.prestamoId || '?') + ' tipo B sin tasa para ' + (p.moneda || '?') + ': usdHoy no disponible');
      }
      var usdOrigen = round3(v.origen);
      var usdHoy = v.hoy != null ? round3(v.hoy) : null;
      var cobradoUsd = round3(cobradoPorId[meta.prestamoId] || 0);
      var pendienteUsd = usdHoy != null ? round3(usdHoy - cobradoUsd) : null;
      items.push({
        id: meta.prestamoId || null,
        persona: meta.person || null,
        tipo: tipo,
        moneda: p.moneda || null,
        monto: num(p.monto),
        tasaOrigen: finitePositive(p.tasaOrigen),
        date: m.date || null,
        seq: m.seq || 0,
        usdOrigen: usdOrigen,
        usdHoy: usdHoy,
        cobradoUsd: cobradoUsd,
        pendienteUsd: pendienteUsd,
        resultadoUsd: round3(cobradoUsd - usdOrigen),
        estado: (pendienteUsd != null && pendienteUsd <= 0.01) ? 'cobrado' : 'pendiente'
      });
    });
    items.sort(function (a, b) {
      if ((a.date || '') !== (b.date || '')) return (a.date || '') < (b.date || '') ? -1 : 1;
      return a.seq - b.seq;
    });
    var suma = { usdOrigen: 0, cobradoUsd: 0, pendienteUsd: 0, resultadoUsd: 0 };
    var pendienteIncompleto = false;
    items.forEach(function (it) {
      suma.usdOrigen += it.usdOrigen;
      suma.cobradoUsd += it.cobradoUsd;
      suma.resultadoUsd += it.resultadoUsd;
      if (it.pendienteUsd == null) pendienteIncompleto = true;
      else suma.pendienteUsd += it.pendienteUsd;
    });
    // `seq` solo sirve para ordenar: no forma parte del contrato del listado.
    res.prestamos = items.map(function (it) {
      return {
        id: it.id, persona: it.persona, tipo: it.tipo, moneda: it.moneda,
        monto: it.monto, tasaOrigen: it.tasaOrigen, date: it.date,
        usdOrigen: it.usdOrigen, usdHoy: it.usdHoy, cobradoUsd: it.cobradoUsd,
        pendienteUsd: it.pendienteUsd, resultadoUsd: it.resultadoUsd, estado: it.estado
      };
    });
    res.totals = {
      usdOrigen: round3(suma.usdOrigen),
      cobradoUsd: round3(suma.cobradoUsd),
      pendienteUsd: pendienteIncompleto ? null : round3(suma.pendienteUsd),
      resultadoUsd: round3(suma.resultadoUsd)
    };
    return res;
  }

  // ==================== Tesorería: coste promedio y variación ====================

  /* Una cuenta puede quedar DESCUBIERTA: se entrega moneda que aún no se tiene y se
   * compensa después (negocio real, sobre todo en VES). Por eso `units` y `costUsd`
   * llevan signo y `unitCost = costUsd / units` sigue siendo el precio medio, positivo
   * en las dos direcciones: de COMPRA en largo, de VENTA en corto. Entregar lo que no
   * se tiene NO es una ganancia: abre deuda y la variación se realiza al cubrirla.
   * Cada pata mueve la cuenta por separado, así una transferencia entre dos cuentas
   * (o un trade con las dos patas en cuentas) se valora en cada lado con su propio coste. */

  /* ENTRADA (amount > 0). Si la cuenta está en largo o plana, suma al coste. Si está
   * en corto, cubre: la variación realizada es lo cobrado por el corto menos lo pagado
   * por recomprarlo (`covered * (costUsd/units) - covered / rate`); cubrir reduce
   * `units` y `costUsd` hacia 0. El sobrante abre un largo normal. */
  function _treasuryEntry(slot, amount, rate) {
    if (!(amount > 0) || !(rate > 0)) return;
    var rest = amount;
    if (slot.units < 0) {
      var covered = Math.min(rest, -slot.units);
      var sellPrice = slot.costUsd / slot.units; // > 0: precio medio al que se vendió el corto
      slot.realized += covered * sellPrice - covered / rate;
      slot.costUsd += covered * sellPrice;
      slot.units += covered;
      rest -= covered;
      if (Math.abs(slot.units) <= 1e-9) { slot.units = 0; slot.costUsd = 0; }
    }
    if (rest > 0) { slot.units += rest; slot.costUsd += rest / rate; }
  }

  /* SALIDA (amount > 0). En largo cierra al coste promedio: realizada = valor de
   * entrega (amount/rate) − coste de lo entregado. Si la salida agota el saldo, el
   * residuo de coma flotante se fija en 0 y, si entrega más de lo que hay, el excedente
   * abre un corto (deuda); el aviso `descubierto: <cuenta>` NO se emite aquí sino al
   * final de `treasury()`, sobre el estado con el que la cuenta TERMINA la pasada.
   * En corto (units <= 0) amplía la deuda: entra el valor de la entrega como coste
   * negativo y NO se toca la realizada (todavía no hay variación que realizar). */
  function _treasuryExit(slot, amount, rate) {
    if (!(amount > 0) || !(rate > 0)) return;
    var rest = amount;
    if (slot.units > 0) {
      var closed = Math.min(rest, slot.units);
      var costOut = closed * (slot.costUsd / slot.units); // coste promedio de lo que sale
      slot.realized += closed / rate - costOut;
      slot.costUsd -= costOut;
      slot.units -= closed;
      rest -= closed;
      if (slot.units <= 1e-9) { slot.units = 0; slot.costUsd = 0; }
    }
    if (rest > 0) {
      slot.units -= rest;
      slot.costUsd -= rest / rate;
    }
  }

  /* Tesorería por cuenta (método del COSTE PROMEDIO PONDERADO), recorriendo los
   * movimientos en orden de `seq`. Por cuenta:
   *   entrada: units += amount; costUsd += amount / tasActual   (tasa = rateAt del día)
   *   salida (largo): realizada += amount/tasa − amount·unitCost
   *   salida (corto): units −= amount; costUsd −= amount/tasa   (abre deuda, sin realizada)
   * `avgRate` = units / costUsd (tasa nativa por USD del coste, solo en largo: con
   * `costUsd <= 0` o `units <= 0` no hay tasa de coste que mostrar y queda null).
   * `marketUsd` = units / fx.unitsPerUsd (con units negativas es deuda, también en USD);
   * si falta la tasa queda null + aviso (no se cuenta como 0). `unrealized` = marketUsd
   * − costUsd; `total` = unrealized + realized.
   * Los agregados (`byCurrency`, `totals`) suman las cifras YA redondeadas de cada
   * cuenta: el panel cuadra al milésimo con la suma de sus filas. Redondeo solo a la
   * salida: money round3, `units` y `avgRate` round6.
   * `avgRate` es `null` cuando `units <= 0`: en un corto el coste medio no es un precio
   * de compra. El campo `short` indica que la cuenta está descubierta.
   * Los importes monetarios se redondean a 3 decimales SOLO en la salida; el cálculo
   * interno es exacto. */
  function treasury(state, fx) {
    var res = { accounts: {}, byCurrency: {}, totals: null, warnings: [] };
    var warn = function (msg) { if (res.warnings.indexOf(msg) < 0) res.warnings.push(msg); };
    var accounts = (state && Array.isArray(state.accounts)) ? state.accounts : [];
    var movements = (state && Array.isArray(state.movements)) ? state.movements : [];
    // Se recorre en orden de `seq`: el coste promedio depende del orden cronológico y un
    // array desordenado (estado a mano, localStorage tocado) daría una cifra falsa sin avisar.
    var movs = movements.slice().sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    // Tasa vigente (venta media por fiat, USD = 1), tal como la publica buildFx.
    var rateNow = function (code) {
      if (code === 'USD') return 1;
      return finitePositive(fx && fx.unitsPerUsd ? fx.unitsPerUsd[code] : null);
    };
    var slotAgg = function () { return { units: 0, costUsd: 0, marketUsd: 0, unrealized: 0, realized: 0, total: 0, missingMarket: false }; };
    var finalize = function (b) {
      return {
        units: round6(b.units),
        costUsd: round3(b.costUsd),
        marketUsd: b.missingMarket ? null : round3(b.marketUsd),
        unrealized: b.missingMarket ? null : round3(b.unrealized),
        realized: round3(b.realized),
        total: b.missingMarket ? null : round3(b.total)
      };
    };
    var byCurrency = {};
    var all = slotAgg();

    accounts.forEach(function (acc) {
      var slot = { units: 0, costUsd: 0, realized: 0 };
      var code = acc.currency;
      // Tasa de una pata: `rateAt` del día y, si falta, la tasa actual (con aviso si no hay ni eso).
      // El valor usado no cambia (tasa actual); el aviso deja constancia de la aproximación.
      var rateOfLeg = function (leg) {
        var r = finitePositive(leg.rateAt);
        if (r != null) return r;
        var now = rateNow(code);
        if (now != null) {
          warn('sin rateAt en ' + acc.id + ' (' + code + '): valorada a la tasa actual');
          return now;
        }
        warn('sin tasa para ' + code + ' en ' + acc.id + ': pata sin rateAt valorada a 1 USD/unidad');
        return 1;
      };

      // `acc.opening` es legado (número suelto, sin tasa): cuenta como entrada valorada
      // a la tasa ACTUAL. No se ignora en silencio: siempre deja aviso. Si es negativo,
      // es un descubierto inicial y entra por la rama de salida para que no se pierda.
      var opening = num(acc.opening) || 0;
      if (opening !== 0) {
        warn('opening sin tasa historica: ' + acc.id);
        var rOpening = rateNow(code);
        if (opening > 0) _treasuryEntry(slot, opening, rOpening != null ? rOpening : 1);
        else {
          warn('opening negativo tratado como descubierto: ' + acc.id);
          _treasuryExit(slot, -opening, rOpening != null ? rOpening : 1);
        }
      }

      movs.forEach(function (m) {
        // Los asientos `opening` entran por la misma rama: su rateAt es el coste de origen.
        if (m.in && m.in.account === acc.id) _treasuryEntry(slot, num(m.in.amount), rateOfLeg(m.in));
        if (m.out && m.out.account === acc.id) _treasuryExit(slot, num(m.out.amount), rateOfLeg(m.out));
      });

      var rateMarket = rateNow(code);
      if (rateMarket == null) warn('sin tasa FX para ' + code + ': marketUsd no disponible (' + acc.id + ')');
      var market = rateMarket == null ? null : slot.units / rateMarket;
      var row = {
        id: acc.id,
        name: acc.name,
        currency: code,
        country: acc.country == null ? null : acc.country,
        units: round6(slot.units),
        costUsd: round3(slot.costUsd),
        avgRate: (slot.costUsd > 0 && slot.units > 0) ? round6(slot.units / slot.costUsd) : null,
        marketUsd: market == null ? null : round3(market),
        unrealized: market == null ? null : round3(market - slot.costUsd),
        realized: round3(slot.realized),
        total: market == null ? null : round3((market - slot.costUsd) + slot.realized),
        short: slot.units < -1e-9 // el panel pinta distinto la deuda
      };
      res.accounts[acc.id] = row;

      var cur = byCurrency[code] = byCurrency[code] || slotAgg();
      [cur, all].forEach(function (b) {
        b.units += row.units;
        b.costUsd += row.costUsd;
        b.realized += row.realized;
        if (row.marketUsd == null) b.missingMarket = true;
        else { b.marketUsd += row.marketUsd; b.unrealized += row.unrealized; b.total += row.total; }
      });
    });

    // El aviso `descubierto` describe el estado ACTUAL, no el histórico: se emite una vez
    // recorridas todas las patas, solo para las cuentas que TERMINAN la pasada en corto.
    // Así un corto que se abre y se cubre en la misma pasada no deja un aviso falso.
    accounts.forEach(function (acc) {
      if (res.accounts[acc.id].units < -1e-9) warn('descubierto: ' + acc.id);
    });

    Object.keys(byCurrency).forEach(function (codeKey) { res.byCurrency[codeKey] = finalize(byCurrency[codeKey]); });
    res.totals = finalize(all);
    return res;
  }

  // ==================== Ámbito: negocio vs personal, por cuenta ====================

  /* Reparto DERIVADO de cada cuenta entre lo del NEGOCIO y lo PERSONAL. La marca vive
   * en CADA MOVIMIENTO (`meta.ambito` = 'negocio' | 'personal') y aquí solo se suma:
   * no se guarda nada en la cuenta ni se toca ninguna fórmula del libro.
   * Recorriendo los movimientos en orden de `seq` (mismo criterio que `treasury`), por
   * cada pata de la cuenta:
   *   entrada: units += amount y amount al cubo de su marca;
   *   salida:  units −= amount y amount al cubo de su marca (resta).
   * Una pata SIN marca (o con una marca desconocida) va a `sinMarca`: no se reparte por
   * defecto, así lo no clasificado queda a la vista en vez de inventar un dueño.
   * `totals` solo existe si se pasa `fx` y valora cada cubo a USD con `fx.unitsPerUsd`
   * (misma dirección que `balance`: unidades / unidades-por-USD); una moneda sin tasa
   * queda fuera de la valoración. Los agregados suman las cifras YA redondeadas de
   * cada cuenta, como en `treasury`. Redondeo: campos nativos round6, USD round3. */
  function ambitoPorCuenta(state, fx) {
    var res = {};
    var accounts = (state && Array.isArray(state.accounts)) ? state.accounts : [];
    var movements = (state && Array.isArray(state.movements)) ? state.movements : [];
    // Un array desordenado (estado a mano, localStorage tocado) da otra cifra: se ordena por `seq`.
    var movs = movements.slice().sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    var bucketOf = function (m) {
      var marca = (m && m.meta) ? m.meta.ambito : null;
      if (marca === 'negocio') return 'negocio';
      if (marca === 'personal') return 'personal';
      return 'sinMarca';
    };
    var all = { negocio: 0, personal: 0, sinMarca: 0 };

    accounts.forEach(function (acc) {
      var slot = { units: 0, negocio: 0, personal: 0, sinMarca: 0 };
      movs.forEach(function (m) {
        var cubo = bucketOf(m);
        if (m.in && m.in.account === acc.id) {
          var entra = num(m.in.amount) || 0;
          slot.units += entra;
          slot[cubo] += entra;
        }
        if (m.out && m.out.account === acc.id) {
          var sale = num(m.out.amount) || 0;
          slot.units -= sale;
          slot[cubo] -= sale;
        }
      });
      var row = {
        currency: acc.currency,
        units: round6(slot.units),
        negocio: round6(slot.negocio),
        personal: round6(slot.personal),
        sinMarca: round6(slot.sinMarca)
      };
      res[acc.id] = row;
      if (fx) {
        var rate = unitPerUsdOf(fx, acc.currency);
        // Una moneda sin tasa queda fuera de la valoración (no se cuenta como 0 por la cara).
        if (rate != null) {
          all.negocio += row.negocio / rate;
          all.personal += row.personal / rate;
          all.sinMarca += row.sinMarca / rate;
        }
      }
    });

    res.totals = fx ? { negocio: round3(all.negocio), personal: round3(all.personal), sinMarca: round3(all.sinMarca) } : null;
    return res;
  }

  // ==================== Corte mensual (resultado + tesorería del mes) ====================

  /* Último día REAL del mes de `periodoId` ('YYYY-MM'): '2026-02' → '2026-02-28'.
   * `Date.UTC(año, mes, 0)` es el día 0 del mes siguiente, o sea el último del mes. */
  function ultimoDiaDelMes(periodoId) {
    var dia = new Date(Date.UTC(Number(periodoId.slice(0, 4)), Number(periodoId.slice(5, 7)), 0)).getUTCDate();
    return periodoId + '-' + (dia < 10 ? '0' : '') + dia;
  }

  /* Mes anterior a un periodo 'YYYY-MM': '2026-01' → '2025-12'. */
  function mesAnterior(periodoId) {
    var anio = Number(periodoId.slice(0, 4));
    var mes = Number(periodoId.slice(5, 7)) - 1;
    if (mes < 1) { mes = 12; anio -= 1; }
    return String(anio) + '-' + (mes < 10 ? '0' : '') + mes;
  }

  /* `fx` equivalente al de `buildFx` a partir de un mapa YA resuelto de unidades por
   * USD (la forma que guarda el snapshot mensual de tasas de la app). No hay snapshot de
   * anuncios detrás, así que compra y venta valen lo mismo: es una tasa de cierre, no un
   * libro. `asOf` viaja tal cual para que el corte pueda decir de qué fecha es. */
  function fxDesdeUnitsPerUsd(unitsPerUsd, asOf) {
    var fx = {
      unitsPerUsd: {}, unitsPerUsdCompra: {}, unitsPerUsdVenta: {}, best: {},
      eurRef: null, asOf: asOf == null ? null : asOf, warnings: []
    };
    var mapa = (unitsPerUsd && typeof unitsPerUsd === 'object') ? unitsPerUsd : {};
    Object.keys(mapa).forEach(function (code) {
      var rate = finitePositive(mapa[code]);
      fx.unitsPerUsd[code] = fx.unitsPerUsdCompra[code] = fx.unitsPerUsdVenta[code] = rate;
    });
    fx.unitsPerUsd.USD = fx.unitsPerUsdCompra.USD = fx.unitsPerUsdVenta.USD = 1;
    return fx;
  }

  /* Corte de un mes (`periodo` = 'YYYY-MM'): el resultado de las operaciones del mes y la
   * variación de tesorería del mes. No recalcula ninguna fórmula: la variación sale por
   * DIFERENCIA entre dos valoraciones del libro, una al INICIO del mes y otra al CIERRE.
   *
   * Los dos estados se truncan a partir de `state` clonándolo SUPERFICIALMENTE y
   * sustituyendo solo `movements` (`settings`, `accounts` y `periods` se comparten; el
   * libro original no se muta):
   *   alInicio = movimientos con m.date < 'YYYY-MM-01'
   *   alCierre = movimientos con m.date <= último día del mes
   * Un movimiento con fecha inválida (o `null`, como el legado v1) no pertenece a ningún
   * mes: se ignora en los dos cortes en vez de romper la cifra.
   *
   * VARIACIÓN DEL MES: se resta la NO REALIZADA (`marketUsd − costUsd`), NUNCA el valor de
   * mercado. Si se compra moneda con USD dentro del mes, el valor de mercado sube por el
   * importe comprado, pero eso es CAPITAL APORTADO, no una ganancia del mes; contar esa
   * subida como resultado es confundir aporte con rentabilidad. La no realizada solo se
   * mueve con la tasa, así que su diferencia es la revalorización del mes:
   *   variacionNoRealizada = (cierre.marketUsd − cierre.costUsd) − (inicio.marketUsd − inicio.costUsd)
   *   variacionRealizada   = cierre.realized − inicio.realized
   *   variacionTotal       = variacionNoRealizada + variacionRealizada
   * (equivale a `cierre.total − inicio.total`, el resultado del mes según `treasury`).
   *
   * Los seis campos de operaciones recorren SOLO los movimientos del mes con
   * `type === 'operation'` y `meta.case`: `grossUsd` es el volumen y `base`, `tercero`,
   * `diezmo` y `neto` se toman tal cual del caso ya registrado (redondeo a 3 decimales).
   *
   * `personas` es `personLedger` valorado AL CIERRE, sin las personas de saldo 0.
   * CONVENCIÓN del pendiente al cierre: el motor no guarda a qué concepto se imputó cada
   * pago (`meta.person` no distingue 25 % de diezmo), así que el saldo positivo de
   * 'Iglesia' —la persona fija que acumula el diezmo— cuenta como `diezmoPendiente` y el
   * de cualquier otra persona como `terceroPendiente`. Solo suman los saldos POSITIVOS
   * (lo que se les debe): un saldo negativo es deuda de la persona y no reduce el pendiente.
   *
   * TASAS DE CIERRE: el cuarto parámetro `snapshots` ({ 'YYYY-MM': { asOf, unitsPerUsd } },
   * lo que guarda la app en `ct_fx_snap`) permite valorar cada extremo con la tasa VIGENTE
   * en ese mes en vez de con la de hoy: el inicio con la del mes ANTERIOR y el cierre con
   * la del propio mes. Sin ellas los dos extremos usan `fx` y la variación no realizada de
   * un mes pasado sale 0 aunque la moneda se haya movido, así que cada extremo sin
   * snapshot deja su aviso `sin tasa de cierre para <YYYY-MM>: se usa la tasa actual`.
   * El resultado dice qué tasa se usó en cada extremo en `fx.inicioAsOf` / `fx.cierreAsOf`
   * (`null` = tasa actual).
   *
   * `warnings` avisa de cada moneda del libro sin tasa en `fx`: no se valora como 0.
   * Si falta la valoración de mercado, las variaciones de tesorería quedan `null`.
   */
  function corteMensual(state, fx, periodo, snapshots) {
    var periodoId = (periodo == null) ? '' : String(periodo);
    var mes = Number(periodoId.slice(5, 7));
    if (!/^\d{4}-\d{2}$/.test(periodoId) || !(mes >= 1 && mes <= 12)) {
      throw new Error('Periodo inválido (YYYY-MM): ' + periodo);
    }
    var primero = periodoId + '-01';
    var ultimo = ultimoDiaDelMes(periodoId);
    var libro = state || {};
    var movs = Array.isArray(libro.movements) ? libro.movements : [];
    var fecha = function (m) { return (m && isValidDate(m.date)) ? m.date : null; };
    var truncado = function (hasta, inclusive) {
      return {
        settings: libro.settings,
        accounts: Array.isArray(libro.accounts) ? libro.accounts : [],
        periods: libro.periods || {},
        movements: movs.filter(function (m) {
          var d = fecha(m);
          if (d == null) return false;
          return inclusive ? d <= hasta : d < hasta;
        })
      };
    };
    var alInicio = truncado(primero, false);
    var alCierre = truncado(ultimo, true);

    // Tasa de cierre de cada extremo: el snapshot del mes si existe (con sus
    // `unitsPerUsd`), si no la actual. `asOf` = generatedAt del snapshot de tasas.
    var snaps = (snapshots && typeof snapshots === 'object') ? snapshots : null;
    var fxDeMes = function (mesId) {
      var snap = snaps ? snaps[mesId] : null;
      if (!snap || !snap.unitsPerUsd || typeof snap.unitsPerUsd !== 'object') return null;
      return fxDesdeUnitsPerUsd(snap.unitsPerUsd, snap.asOf != null ? snap.asOf : null);
    };
    var mesPrevio = mesAnterior(periodoId);
    var fxInicioSnap = fxDeMes(mesPrevio);
    var fxCierreSnap = fxDeMes(periodoId);
    var fxInicio = fxInicioSnap || fx;
    var fxCierre = fxCierreSnap || fx;

    var tInicio = treasury(alInicio, fxInicio).totals;
    var tCierre = treasury(alCierre, fxCierre).totals;
    // Extremo del corte: el valor de mercado y el coste (para poder enseñar que la
    // variación del mes es la de la NO REALIZADA, no la del valor de mercado).
    var extremo = function (t) {
      return {
        marketUsd: t.marketUsd,
        costUsd: t.costUsd,
        unrealized: t.unrealized,
        realized: t.realized,
        total: t.total
      };
    };
    // Sin valoración de mercado (falta la tasa de alguna moneda) la variación no se
    // inventa: queda null y el aviso de la moneda explica por qué.
    var sinMercado = (tInicio.unrealized == null || tCierre.unrealized == null);
    var noRealizada = sinMercado ? null : round3(tCierre.unrealized - tInicio.unrealized);
    var realizada = round3(tCierre.realized - tInicio.realized);
    var total = sinMercado ? null : round3(noRealizada + realizada);

    var ops = { trades: 0, volumenUsd: 0, base: 0, tercero: 0, diezmo: 0, neto: 0 };
    var monedas = [];
    var verMoneda = function (code) {
      if (CURRENCIES.indexOf(code) < 0) return;
      if (monedas.indexOf(code) < 0) monedas.push(code);
    };
    alCierre.accounts.forEach(function (acc) { verMoneda(acc.currency); });
    movs.forEach(function (m) {
      var d = fecha(m);
      if (d == null || d > ultimo) return;
      [m.in, m.out].forEach(function (leg) { if (leg) verMoneda(leg.currency); });
      if (d < primero || m.type !== 'operation') return;
      var c = m.meta && m.meta.case;
      if (!c) return;
      // Trades con signo: una reversa resta (sus importes del caso vienen negados).
      ops.trades += _esReversa(m) ? -1 : 1;
      ops.volumenUsd += num(c.grossUsd) || 0;
      ops.base += num(c.base) || 0;
      ops.tercero += num(c.tercero) || 0;
      ops.diezmo += num(c.diezmo) || 0;
      ops.neto += num(c.neto) || 0;
    });

    var ledgerCierre = personLedger(alCierre);
    var personas = {};
    var diezmoPendiente = 0, terceroPendiente = 0;
    Object.keys(ledgerCierre).forEach(function (name) {
      var p = ledgerCierre[name];
      if (p.balance === 0) return;
      personas[name] = { owed25: p.owed25, owedDiezmo: p.owedDiezmo, paid: p.paid, balance: p.balance };
      if (p.balance > 0) {
        if (name === IGLESIA) diezmoPendiente += p.balance;
        else terceroPendiente += p.balance;
      }
    });

    var warnings = [];
    monedas.forEach(function (code) {
      if (unitPerUsdOf(fx, code) != null) return;
      var aviso = 'sin tasa para ' + code + ': moneda no valorada';
      if (warnings.indexOf(aviso) < 0) warnings.push(aviso);
    });
    if (!fxInicioSnap) warnings.push('sin tasa de cierre para ' + mesPrevio + ': se usa la tasa actual');
    if (!fxCierreSnap) warnings.push('sin tasa de cierre para ' + periodoId + ': se usa la tasa actual');

    return {
      periodo: periodoId,
      trades: ops.trades,
      volumenUsd: round3(ops.volumenUsd),
      baseUsd: round3(ops.base),
      terceroUsd: round3(ops.tercero),
      diezmoUsd: round3(ops.diezmo),
      netoUsd: round3(ops.neto),
      tesoreria: {
        inicio: extremo(tInicio),
        cierre: extremo(tCierre),
        variacionNoRealizada: noRealizada,
        variacionRealizada: realizada,
        variacionTotal: total
      },
      personas: personas,
      diezmoPendiente: round3(diezmoPendiente),
      terceroPendiente: round3(terceroPendiente),
      // `asOf` del snapshot usado en cada extremo; null = se usó la tasa actual.
      fx: {
        inicioAsOf: fxInicioSnap ? fxInicioSnap.asOf : null,
        cierreAsOf: fxCierreSnap ? fxCierreSnap.asOf : null
      },
      warnings: warnings
    };
  }

  // ==================== Periodos mensuales (cierre / bloqueo) ====================

  function closePeriod(state, periodId, fx) {
    if (!/^\d{4}-\d{2}$/.test(periodId || '')) throw new Error('Periodo inválido (YYYY-MM): ' + periodId);
    var p = state.periods[periodId];
    if (p && p.closedAt) throw new Error('El periodo ' + periodId + ' ya está cerrado.');
    var balances = {};
    var perCurrency = {};
    state.accounts.forEach(function (acc) {
      var b = accountBalance(state, acc.id);
      perCurrency[acc.currency] = (perCurrency[acc.currency] || 0) + b.native;
      balances[acc.id] = b.native;
    });
    var missingRates = [], warnings = fx ? fxWarnings(fx) : [];
    var usd = null;
    if (fx) {
      usd = 0;
      Object.keys(perCurrency).forEach(function (code) {
        var rate = unitPerUsdOf(fx, code);
        if (rate == null) {
          if (perCurrency[code] !== 0) missingRates.push(code); // sin tasa: no se cuenta como 0 silencioso
          return;
        }
        usd += perCurrency[code] / rate;
      });
      if (missingRates.length) {
        warnings.push('Valoración USD del cierre incompleta: sin tasa para ' + missingRates.join(', ') + ' (saldos nativos conservados; faltantes excluidos de la valoración).');
      }
    }
    var snapshot = { periodId: periodId, closedAt: new Date().toISOString(), balances: balances, byCurrency: perCurrency, usdValuation: usd, usdComplete: fx ? missingRates.length === 0 : null, missingRates: missingRates, warnings: warnings, chainHead: chainHead(state.movements) };
    state.periods[periodId] = Object.assign({}, p || {}, snapshot);
    return state.periods[periodId];
  }

  function isPeriodClosed(state, periodId) {
    return !!(state.periods[periodId] && state.periods[periodId].closedAt);
  }

  // ==================== Alertas de integridad de movimientos ====================

  /* Regla única: `MOVEMENT_TYPES` se parte en tipos de UNA pata —legítimos, no se
   * alerta— (`contribution` solo entra: viene del dueño; `withdrawal` solo sale;
   * `opening` solo entra: arranque de la cuenta) y tipos de DOS patas
   * (`operation`, `transfer`, `exchange`), que deben traer `in` y `out`.
   * `legacy` también es de dos patas, pero queda FUERA de la alerta de contrapartida
   * a propósito: el legado v1 se migró con una sola pata y `account: null` por diseño
   * (`migrateLegacyOperations`), así que reclamarlo sería ruido sobre un dato conocido;
   * sí se informa una pata suya sin cuenta, que ahí sí es información útil. */
  var UNA_PATA_TYPES = ['contribution', 'withdrawal', 'opening'];
  // Dos patas alertables = `MOVEMENT_TYPES` menos las de una pata y menos `legacy`.
  var DOS_PATAS_TYPES = MOVEMENT_TYPES.filter(function (t) {
    return UNA_PATA_TYPES.indexOf(t) < 0 && t !== 'legacy';
  });

  function _pataConCuenta(entry) {
    return !!(entry && entry.account != null && String(entry.account).trim() !== '');
  }

  /* Recorre el libro en orden de `seq` y devuelve las dos alertas de integridad:
   *  - `sinContrapartida`: movimiento de dos patas al que le falta una;
   *  - `sinCuenta`: pata existente con `account` nulo/vacío (cualquier tipo).
   * Una pata existe cuando el objeto está y su `amount` es > 0. */
  function alertasMovimientos(state) {
    var sinContrapartida = [], sinCuenta = [];
    var movs = (state && Array.isArray(state.movements) ? state.movements : []).slice()
      .sort(function (a, b) { return (num(a.seq) || 0) - (num(b.seq) || 0); });
    movs.forEach(function (m) {
      var tieneIn = !!(m.in && num(m.in.amount) > 0);
      var tieneOut = !!(m.out && num(m.out.amount) > 0);
      var inSinCuenta = tieneIn && !_pataConCuenta(m.in);
      var outSinCuenta = tieneOut && !_pataConCuenta(m.out);
      if (inSinCuenta || outSinCuenta) {
        sinCuenta.push({
          seq: m.seq, date: m.date, type: m.type, note: m.note || '',
          lado: inSinCuenta && outSinCuenta ? 'ambas' : (inSinCuenta ? 'entrada' : 'salida')
        });
      }
      if (DOS_PATAS_TYPES.indexOf(m.type) >= 0 && (!tieneIn || !tieneOut)) {
        sinContrapartida.push({
          seq: m.seq, date: m.date, type: m.type, note: m.note || '',
          motivo: !tieneIn ? 'falta la entrada' : 'falta la salida'
        });
      }
    });
    return {
      sinContrapartida: sinContrapartida,
      sinCuenta: sinCuenta,
      total: sinContrapartida.length + sinCuenta.length
    };
  }

  // ==================== Export / import (JSON/CSV) + manifiesto ====================

  function manifest(state) {
    var liab = { diezmo: 0, tercero: 0 };
    state.movements.forEach(function (m) {
      if (m.type === 'operation' && m.meta && m.meta.case) {
        var c = m.meta.case;
        // La reversa trae el raw NEGADO: la suma resta sin guards > 0.
        var raw = c.raw || { diezmo: c.diezmo, tercero: c.tercero }; // totales desde valores crudos
        liab.diezmo += raw.diezmo || 0;
        liab.tercero += raw.tercero || 0;
      }
    });
    var closed = Object.keys(state.periods).filter(function (k) { return state.periods[k].closedAt; });
    return {
      engine: 'consutasas/engine', version: VERSION, generatedAt: new Date().toISOString(),
      counts: { accounts: state.accounts.length, movements: state.movements.length, periods: closed.length },
      chainOk: verifyChain(state.movements),
      chainHead: chainHead(state.movements),
      periodsClosed: closed,
      liabilitiesAccrued: liab
    };
  }

  /* Integridad del respaldo: SHA-256 del JSON canónico (claves ordenadas
   * recursivamente) de los cuatro campos que importState acepta. Va aparte de la
   * cadena de hashes (que solo cubre `movements`): detecta también la alteración de
   * settings/accounts/periods. Un respaldo antiguo SIN `integrity` sigue entrando si
   * pasa las validaciones de forma y la cadena. */
  function exportState(state) {
    var settings = JSON.parse(JSON.stringify(state.settings));
    var accounts = JSON.parse(JSON.stringify(state.accounts));
    var movements = JSON.parse(JSON.stringify(state.movements));
    var periods = JSON.parse(JSON.stringify(state.periods || {}));
    return {
      format: 'consutasas/v2', version: VERSION, exportedAt: new Date().toISOString(),
      settings: settings,
      accounts: accounts,
      movements: movements,
      periods: periods,
      integrity: {
        algo: 'sha256',
        value: sha256Hex(canonicalJson({ settings: settings, accounts: accounts, movements: movements, periods: periods }))
      },
      manifest: manifest(state)
    };
  }

  function exportCsv(state) {
    var esc2 = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var head = ['seq', 'date', 'type', 'inAccount', 'inCurrency', 'inAmount', 'outAccount', 'outCurrency', 'outAmount', 'note', 'hash'];
    var nameOf = function (stateInner, id) { var a = id && accountById(stateInner, id); return a ? a.name : (id || ''); };
    var lines = [head.join(',')];
    state.movements.forEach(function (m) {
      lines.push([
        m.seq, m.date, m.type,
        esc2(nameOf(state, m.in && m.in.account)), esc2(m.in ? m.in.currency : ''),
        m.in ? m.in.amount : '', esc2(nameOf(state, m.out && m.out.account)), esc2(m.out ? m.out.currency : ''),
        m.out ? m.out.amount : '', esc2(m.note || ''), m.hash
      ].join(','));
    });
    return lines.join('\n') + '\n';
  }

  function importState(payload) {
    if (!payload || payload.format !== 'consutasas/v2' || !Array.isArray(payload.movements)) {
      throw new Error('Respaldo inválido: se espera `consutasas/v2` con movimientos.');
    }
    // La cadena y la numeración mandan: manipular un movimiento da el error de
    // cadena exacto antes que cualquier otro.
    if (!verifyChain(payload.movements)) throw new Error('Cadena de hashes inválida: el respaldo fue alterado.');
    if (payload.movements.some(function (m, i) { return m.seq !== i + 1; })) {
      throw new Error('Numeración de movimientos inconsistente en el respaldo.');
    }

    // settings: ausente/null -> defaults; si viene, objeto plano mezclado con defaults
    // (mismo merge que load: claves ausentes no quedan undefined/NaN).
    var settings;
    if (payload.settings == null) settings = defaultSettings();
    else {
      if (!_isPlainObject(payload.settings)) throw new Error('Respaldo inválido: settings inválidos.');
      settings = mergeSettings(payload.settings);
    }

    // accounts: ausente/null -> copia profunda de las iniciales; si viene, lista no
    // vacía de cuentas con id único, nombre y moneda válidos.
    var accounts;
    if (payload.accounts == null) accounts = JSON.parse(JSON.stringify(INITIAL_ACCOUNTS));
    else {
      if (!Array.isArray(payload.accounts) || payload.accounts.length === 0) {
        throw new Error('Cuentas inválidas en el respaldo.');
      }
      var vistos = Object.create(null);
      for (var i = 0; i < payload.accounts.length; i++) {
        var a = payload.accounts[i];
        if (!_isPlainObject(a) ||
            typeof a.id !== 'string' || a.id.trim() === '' ||
            vistos[a.id] ||
            typeof a.name !== 'string' || a.name.trim() === '' ||
            CURRENCIES.indexOf(a.currency) < 0) {
          throw new Error('Cuentas inválidas en el respaldo.');
        }
        vistos[a.id] = true;
      }
      accounts = payload.accounts;
    }

    // periods: ausente/null -> {}; si viene, objeto plano con claves YYYY-MM (mes 01-12)
    // y valor objeto plano.
    var periods;
    if (payload.periods == null) periods = {};
    else {
      if (!_isPlainObject(payload.periods)) throw new Error('Periodos inválidos en el respaldo.');
      Object.keys(payload.periods).forEach(function (k) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(k) || !_isPlainObject(payload.periods[k])) {
          throw new Error('Periodos inválidos en el respaldo.');
        }
      });
      periods = payload.periods;
    }

    // integrity (si está presente): objeto {algo:'sha256', value:string}; se recalcula
    // sobre los campos originales que se van a aceptar (los defaults si faltan).
    // Textos exactos: mal formada -> 'Respaldo inválido: integridad mal formada.';
    // no coincide -> 'Integridad del respaldo inválida: el respaldo fue alterado.'.
    if (payload.integrity !== undefined) {
      var integ = payload.integrity;
      if (!_isPlainObject(integ) || integ.algo !== 'sha256' || typeof integ.value !== 'string') {
        throw new Error('Respaldo inválido: integridad mal formada.');
      }
      var base = {
        settings: payload.settings == null ? defaultSettings() : payload.settings,
        accounts: payload.accounts == null ? INITIAL_ACCOUNTS : payload.accounts,
        movements: payload.movements,
        periods: payload.periods == null ? {} : payload.periods
      };
      if (sha256Hex(canonicalJson(base)) !== integ.value) {
        throw new Error('Integridad del respaldo inválida: el respaldo fue alterado.');
      }
    }
    return { settings: settings, accounts: accounts, movements: payload.movements, periods: periods };
  }

  // ==================== API pública ====================

  return {
    VERSION: VERSION,
    CURRENCIES: CURRENCIES,
    FIATS: FIATS,
    DEFAULT_PAIRS: DEFAULT_PAIRS,
    INITIAL_ACCOUNTS: INITIAL_ACCOUNTS,
    MOVEMENT_TYPES: MOVEMENT_TYPES,
    STORAGE_KEYS: STORAGE_KEYS,
    GENESIS: GENESIS,
    sha256Hex: sha256Hex,
    canonicalJson: canonicalJson,
    defaultSettings: defaultSettings,
    createInitialState: createInitialState,
    accountById: accountById,
    load: load,
    save: save,
    wipe: wipe,
    migrarCuentas: migrarCuentas,
    ultimaMigracion: ultimaMigracion,
    alertasMovimientos: alertasMovimientos,
    migrateLegacyOperations: migrateLegacyOperations,
    loadAndMigrate: loadAndMigrate,
    buildFx: buildFx,
    fxWarnings: fxWarnings,
    walkBook: walkBook,
    BEST_REF_LADDER: BEST_REF_LADDER,
    bestRefFor: bestRefFor,
    adRateAt: adRateAt,
    rateScenarios: rateScenarios,
    caseQuoteScenario: caseQuoteScenario,
    commissionFor: commissionFor,
    caseQuote: caseQuote,
    executeCase: executeCase,
    appendMovement: appendMovement,
    verifyChain: verifyChain,
    chainHead: chainHead,
    accountBalance: accountBalance,
    unitPerUsdOf: unitPerUsdOf,
    balance: balance,
    personLedger: personLedger,
    personReport: personReport,
    prestamos: prestamos,
    treasury: treasury,
    ambitoPorCuenta: ambitoPorCuenta,
    corteMensual: corteMensual,
    closePeriod: closePeriod,
    isPeriodClosed: isPeriodClosed,
    manifest: manifest,
    exportState: exportState,
    importState: importState,
    exportCsv: exportCsv
  };
});
