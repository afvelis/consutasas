/* Pruebas del motor ConsuTasas v2 — Node puro, sin DOM ni red: `node test/engine-tests.js`.
 * Cubre la especificación: fórmulas (7% / 8% COP, USD/USD 320→305, EUR referencial),
 * casos PEN→VES / VES→COP con fixture explícito (fixture:true), ledger Zelle
 * 320→305 (plusvalía 15, tercero 3.75, diezmo 1.125, neto 10.125 —cascada A2:
 * diezmo sobre base − tercero; B1.1: diezmo/neto a 3 decimales—), transferencia,
 * retiro, aporte, exchange, cadena de hashes con detección de alteración,
 * balance, import/export y cierre de periodo. Las aserciones de números EXACTOS
 * corren contra webapp/test/fixtures/rates-frozen.json (snapshot congelado);
 * el JSON vivo data/rates.json solo se usa como smoke ESTRUCTURAL en [12]. */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('../assets/engine.js');

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.error('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}
function near(name, got, want, eps) {
  check(name, got != null && Math.abs(got - want) < eps, 'got=' + got + ' want=' + want);
}
function throws(fn, re, name) {
  try { fn(); check(name, false, 'no lanzó'); }
  catch (e) { check(name, re.test(e.message || String(e)), 'mensaje: ' + e.message); }
}

/* ==================== fixture explícito del test (fixture:true) ====================
 * Datos FICTIONALES de prueba, no de mercado: el motor jamás los confunde con
 * rates.json real (ese se carga aparte como smoke). Marca fixture:true en eurRef
 * y en el objeto raíz. */
const FIXTURE_RATES = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-15T12:00:00Z',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
    PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
    COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
    CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 950 },
    MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 20 }
  },
  eurRef: { fixture: true, source: 'frankfurter', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 }
};

const FX = engine.buildFx(FIXTURE_RATES);

console.log('\n[1] SHA-256 y JSON canónico');
check('sha256("abc") coincide con el estándar',
  engine.sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
const longText = 'ConsuTasas v2 — libro mayor con ñ, acentos y {"claves":"ordenadas"}';
check('sha256 coincide con crypto de Node (UTF-8, texto largo)',
  engine.sha256Hex(longText) === crypto.createHash('sha256').update(longText, 'utf8').digest('hex'));
const obj = { b: 1, a: [2, { z: null, y: 1 }], c: undefined };
check('canonicalJson ordena claves y omite undefined',
  engine.canonicalJson(obj) === engine.canonicalJson({ a: [2, { y: 1, z: null }], b: 1 }));

console.log('\n[2] FX desde el fixture (nunca inventar tasas)');
// SPEC: DOS lados por moneda — compra (cotiza el ORIGEN) y venta (cotiza el DESTINO).
near('unitsPerUsdCompra.VES = compra 1000 (lado origen)', FX.unitsPerUsdCompra.VES, 1000, 1e-12);
near('unitsPerUsdVenta.VES = venta 1100 (lado destino)', FX.unitsPerUsdVenta.VES, 1100, 1e-12);
near('unitsPerUsdCompra.PEN = compra 3.5', FX.unitsPerUsdCompra.PEN, 3.5, 1e-12);
near('unitsPerUsdVenta.PEN = venta 3.7', FX.unitsPerUsdVenta.PEN, 3.7, 1e-12);
near('unitsPerUsdCompra.EUR = eurRef 0.9', FX.unitsPerUsdCompra.EUR, 0.9, 1e-12);
near('unitsPerUsdVenta.EUR = eurRef 0.9', FX.unitsPerUsdVenta.EUR, 0.9, 1e-12);
near('unitsPerUsd.PEN sigue como alias de venta (compat)', FX.unitsPerUsd.PEN, 3.7, 1e-12);
check('mejor compra PEN disponible (3.5)', FX.best.PEN.compra === 3.5);
check('fixture sin warnings', engine.fxWarnings(FX).length === 0, JSON.stringify(engine.fxWarnings(FX)));

// Snapshot sin eurRef (como el fixture real actual): EUR → null + aviso.
const FXnoEur = engine.buildFx({ fixture: true, schema: 'consutasas/rates.v1', pairs: FIXTURE_RATES.pairs });
check('sin eurRef: unitsPerUsd.EUR = null', FXnoEur.unitsPerUsd.EUR === null);
check('sin eurRef: aviso EUR referencial', engine.fxWarnings(FXnoEur).some(w => /EUR referencial/.test(w)));
const qEurMissing = engine.caseQuote(engine.defaultSettings(), FXnoEur, { pair: ['EUR', 'USD'], deposit: 100 });
check('caso EUR sin tasa: ok=false, aviso explícito', qEurMissing.ok === false && /Sin tasa de compra para EUR/.test(qEurMissing.error));
const qFiatMissing = engine.caseQuote(engine.defaultSettings(), engine.buildFx({ fixture: true, pairs: {} }), { pair: ['VES', 'PEN'], deposit: 100 });
check('fiat sin tasa: ok=false (no se inventa)', qFiatMissing.ok === false);

console.log('\n[3] Fórmulas de casos (SPEC: origen con compra, destino con venta): 7% / 8% COP, USD/USD, EUR');
const S = engine.defaultSettings();
// PEN → VES, 3700 PEN @7%: SPEC grossUsd = 3700/compra(3.5) = 1057.1428… ;
// entrega = round2(gross × venta(VES)=1100 × 0.93) = 1.081.457,14.
const qA = engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 3700 });
check('direction BA: entra PEN, sale VES', qA.currencyIn === 'PEN' && qA.currencyOut === 'VES');
near('grossUsd = 3700/compra(PEN)=3.5 ≈ 1057.1429 (NO venta)', qA.grossUsd, 3700 / 3.5, 1e-9);
near('delivered VES = 1.081.457,14', qA.delivered, 1081457.14, 1e-9);
near('plusvalía = 7% de grossUsd = 74', qA.profitUsd, 74, 1e-9);
near('diezmo 10% del remanente tras tercero = 5.55', qA.diezmo, 5.55, 1e-9);
near('tercero 25% = 18.5', qA.tercero, 18.5, 1e-9);
check('diezmo = round3((base − tercero) × 0,10), NO 10 % de la base (A1)',
  qA.diezmo === Math.round((qA.base - qA.tercero) * 0.1 * 1000) / 1000 &&
  qA.diezmo !== Math.round(qA.base * 0.1 * 1000) / 1000);
near('neto = 74 − 5.55 − 18.5 = 49.95', qA.neto, 49.95, 1e-9);
check('B1.1 PEN→VES: neto === round3(profit − diezmo − tercero) exacto (rama par fiat)',
  qA.neto === Math.round((qA.profitUsd - qA.diezmo - qA.tercero) * 1000) / 1000);
/* B1.1: VES/COP 100.000 COP con compra 3.500 / venta 1.070 manuales y comisión
 * 8 % (rama forward de caseQuoteScenario). Plusvalía 2,29 (2 dec, A4) → tercero
 * 0,57 (2 dec) → diezmo round3(1,72 × 0,10) = 0,172 y neto 1,548 (3 dec). */
const qCopPrec = engine.caseQuoteScenario(S, FX, {
  pair: ['VES', 'COP'], direction: 'BA', deposit: 100000,
  originMode: 'best', destMode: 'best', originManualRate: 3500, destManualRate: 1070, commissionPct: 0.08
});
check('B1.1 COP→VES 100.000 @3.500/1.070/8 %: profitUsd 2.29 y base 2.29',
  qCopPrec.profitUsd === 2.29 && qCopPrec.base === 2.29, String(qCopPrec.profitUsd));
check('B1.1 COP→VES: tercero 0.57 se queda en 2 decimales', qCopPrec.tercero === 0.57, String(qCopPrec.tercero));
check('B1.1 COP→VES: diezmo 0.172 (3 decimales, no 0.17)', qCopPrec.diezmo === 0.172, String(qCopPrec.diezmo));
check('B1.1 COP→VES: neto 1.548 (3 decimales)', qCopPrec.neto === 1.548, String(qCopPrec.neto));
check('B1.1 COP→VES: neto === round3(profit − diezmo − tercero) exacto (rama escenario forward)',
  qCopPrec.neto === Math.round((qCopPrec.profitUsd - qCopPrec.diezmo - qCopPrec.tercero) * 1000) / 1000);
check('rateInfo.rateInPerOut con compra(A): venta(B)/compra(A) = 1100/3.5', Math.abs(qA.rateInfo.rateInPerOut - 1100 / 3.5) < 1e-12);
check('rateInfo.unitsPerUsdIn = compra(PEN)', qA.rateInfo.unitsPerUsdIn === 3.5 && qA.rateInfo.unitsPerUsdOut === 1100);
// VES → COP (AB) con depósito COP: comisión 8%. (AB de [COP,CLP] = cliente deposita COP)
const qCOPin = engine.caseQuote(S, FX, { pair: ['COP', 'CLP'], direction: 'AB', deposit: 4200 });
check('AB de COP/CLP: entra COP', qCOPin.currencyIn === 'COP');
check('comisión 8% si el cliente deposita COP', qCOPin.commission === 0.08 && qCOPin.commissionPct === 8);
const qCOPout = engine.caseQuote(S, FX, { pair: ['CLP', 'COP'], direction: 'AB', deposit: 9500 });
check('CLP→COP (sale COP): comisión 7%, no 8%', qCOPout.commission === 0.07);

// USD/USD (Zelle): 320→305 vía override → plusvalía 15/1.5/3.75/9.75.
const qZ = engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305 });
check('Zelle override 320→305', qZ.ok && qZ.delivered === 305 && qZ.overridden === true);
check('Zelle: plusvalía 15', qZ.profitUsd === 15 && qZ.base === 15);
check('Zelle: tercero 3.75, diezmo 1.125 (round3 de 10 % de 11,25) y neto 10.125', qZ.tercero === 3.75 && qZ.diezmo === 1.125 && qZ.neto === 10.125);
// A2: la cascada de A1 también manda en Zelle. El crudo de la cascada es
// 15 → T 3,75 → D 1,125 → 10,125; B1.1: diezmo y neto van a 3 dec (no 1,13 / 10,12).
check('Zelle A2: diezmo = round3((base − tercero) × 0,10) y raw crudo 1,125',
  qZ.diezmo === Math.round((qZ.base - qZ.tercero) * 0.1 * 1000) / 1000 &&
  qZ.diezmo !== Math.round((qZ.base - qZ.tercero) * 0.1 * 100) / 100 &&
  Math.abs(qZ.raw.tercero - 3.75) < 1e-9 && Math.abs(qZ.raw.diezmo - 1.125) < 1e-9,
  JSON.stringify(qZ.raw));
check('B1.1 Zelle: neto === round3(profit − diezmo − tercero) exacto (rama USD/USD)',
  qZ.neto === Math.round((qZ.profitUsd - qZ.diezmo - qZ.tercero) * 1000) / 1000);
const qZd = engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 1000 });
check('Zelle margen 7% por defecto: 1000→930', qZd.delivered === 930 && qZd.profitUsd === 70);
check('Zelle override > depósito rechazado', engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 100, deliveredOverride: 101 }).ok === false);
// EUR referencial marcado como tal.
const qEur = engine.caseQuote(S, FX, { pair: ['EUR', 'USD'], deposit: 90 });
check('EUR referencial: marcado referencial', qEur.ok === true && qEur.referencial === true);
near('EUR 90 = 100 USD → entrega 93 USD tras 7%', qEur.delivered, 93, 1e-9);

// Validaciones de par/monto (independiente de la implementación).
check('A===B rechazado (no Zelle)', engine.caseQuote(S, FX, { pair: ['PEN', 'PEN'], deposit: 100 }).ok === false);
check('par no registrado rechazado', engine.caseQuote(S, FX, { pair: ['MXN', 'CLP'], deposit: 100 }).ok === false);
check('monto <= 0 rechazado', engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], deposit: 0 }).ok === false);
check('monto micro: entrega redondea a 0 → ok:false (no throw)', engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], deposit: 0.0000001 }).ok === false);

console.log('\n[3b] Números EXACTOS de la especificación contra el fixture CONGELADO (rates-frozen.json)');
/* Snapshot congelado del sitio (commit 29cf6d7: PEN compra 3.5845, VES compra 1098.2057 / venta 1087.9581,
 * COP compra 3522.9472 / venta 3379.0956). Los literales exactos de abajo solo valen para ESTE snapshot;
 * el propio bot regenera webapp/data/rates.json a diario, así que nunca debe cargarse el JSON vivo aquí.
 */
const localRatesEarly = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'rates-frozen.json'), 'utf8'));
check('rates-frozen.json es el snapshot esperado (PEN 3.5845, VES 1098.2057/1087.9581, COP 3522.9472/3379.0956)',
  localRatesEarly.schema === 'consutasas/rates.v1' &&
  localRatesEarly.pairs.PEN.compra === 3.5845 &&
  localRatesEarly.pairs.VES.compra === 1098.2057 && localRatesEarly.pairs.VES.venta === 1087.9581 &&
  localRatesEarly.pairs.COP.compra === 3522.9472 && localRatesEarly.pairs.COP.venta === 3379.0956);
const FXreal = engine.buildFx(localRatesEarly);
// PEN→VES, 100 PEN @7% → 28.227,12 VES (compra PEN 3.5845, venta VES 1087.9581)
const spec1 = engine.caseQuote(S, FXreal, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 100 });
check('PEN→VES 100 PEN @7% → 28227.12 VES', spec1.ok && spec1.delivered === 28227.12, String(spec1.delivered));
// COP→VES, 100.000 COP @8% → 28.411,48 VES (compra COP 3522.9472, venta VES 1087.9581)
const spec2 = engine.caseQuote(S, FXreal, { pair: ['VES', 'COP'], direction: 'BA', deposit: 100000 });
check('COP→VES 100.000 COP @8% → 28411.48 VES', spec2.ok && spec2.delivered === 28411.48 && spec2.commission === 0.08, String(spec2.delivered));
// VES→COP, 25.000 Bs @7% → 71.538,49 COP (compra VES 1098.2057, venta COP 3379.0956)
const spec3 = engine.caseQuote(S, FXreal, { pair: ['VES', 'COP'], direction: 'AB', deposit: 25000 });
check('VES→COP 25.000 Bs @7% → 71538.49 COP', spec3.ok && spec3.delivered === 71538.49 && spec3.commission === 0.07, String(spec3.delivered));
check('USD/USD 320→305 se mantiene con 15/3.75/1.125/10.125 (cascada A2 + B1.1)', (() => {
  const q = engine.caseQuote(S, FXreal, { pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305 });
  return q.delivered === 305 && q.profitUsd === 15 && q.tercero === 3.75 && q.diezmo === 1.125 && q.neto === 10.125;
})());

console.log('\n[3c] Modo INVERSO: target fijado, depósito deducido (fixture congelado)');
// PEN→VES inverso: target 28.227,12 VES @7% → depósito ≈ 100,00 PEN (compra PEN 3.5845, venta VES 1087.9581).
const revPEN = engine.caseQuote(S, FXreal, { pair: ['VES', 'PEN'], direction: 'BA', target: 28227.12 });
check('PEN→VES inverso: ok, kind pair, reversed', revPEN.ok && revPEN.kind === 'pair' && revPEN.reversed === true);
near('PEN→VES inverso: depósito 100,00 PEN (±0,01)', revPEN.deposit, 100, 0.01);
check('PEN→VES inverso: delivered = 28227.12', revPEN.delivered === 28227.12);
near('PEN→VES inverso: plusvalía ≈ 7% de grossUsd', revPEN.profitUsd, revPEN.grossUsd * 0.07, 0.01);
check('PEN→VES inverso: comisión 7% (deposita PEN)', revPEN.commission === 0.07);
// COP→VES inverso: target 28.411,48 VES @8% → depósito ≈ 100.000 COP.
const revCOP = engine.caseQuote(S, FXreal, { pair: ['VES', 'COP'], direction: 'BA', target: 28411.48 });
near('COP→VES inverso: depósito 100.000,00 COP (±0,01)', revCOP.deposit, 100000, 0.01);
check('COP→VES inverso: comisión 8% (deposita COP)', revCOP.ok && revCOP.commission === 0.08);
// VES→COP inverso: target 71.538,49 COP @7% → depósito ≈ 25.000 Bs.
const revVES = engine.caseQuote(S, FXreal, { pair: ['VES', 'COP'], direction: 'AB', target: 71538.49 });
near('VES→COP inverso: depósito 25.000,00 Bs (±0,01)', revVES.deposit, 25000, 0.01);
check('VES→COP inverso: comisión 7%', revVES.ok && revVES.commission === 0.07);
// Zelle inverso: entregar 305 USD @margen 7% → recibir 327,96 USD, plus ≈ 22,96.
const revZ = engine.caseQuote(S, FXreal, { pair: ['USD', 'USD'], target: 305 });
check('Zelle inverso: ok, usd-usd, reversed', revZ.ok && revZ.kind === 'usd-usd' && revZ.reversed === true);
near('Zelle inverso: depósito 327,96 USD (±0,01)', revZ.deposit, 327.96, 0.01);
near('Zelle inverso: plusvalía ≈ 22,96', revZ.profitUsd, 22.96, 0.01);
near('Zelle inverso: diezmo = 10 % del remanente (22,96 − 5,74)', revZ.diezmo, 1.72, 0.01);
near('Zelle inverso: tercero 25% de 22,96', revZ.tercero, 5.74, 0.01);
near('Zelle inverso: neto', revZ.neto, 22.96 - 1.72 - 5.74, 0.01);
// Validaciones del modo inverso.
check('inverso: target 0 rechazado', engine.caseQuote(S, FXreal, { pair: ['VES', 'PEN'], target: 0 }).ok === false);
check('inverso: target negativo rechazado', engine.caseQuote(S, FXreal, { pair: ['VES', 'PEN'], target: -5 }).ok === false);
check('inverso micro: depósito redondea a 0 → ok:false', engine.caseQuote(S, FXreal, { pair: ['VES', 'PEN'], target: 0.0000001 }).ok === false);
check('Zelle inverso + deliveredOverride distinto → rechazo (no ignora)', engine.caseQuote(S, FXreal, { pair: ['USD', 'USD'], target: 305, deliveredOverride: 300 }).ok === false);
check('inverso respeta override si coincide', engine.caseQuote(S, FXreal, { pair: ['USD', 'USD'], target: 305, deliveredOverride: 305 }).ok === true);
// Inverso contra el fixture ficticio (mismo marco que [3]).
const revFx = engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], direction: 'BA', target: 1081457.14 });
near('inverso fixture: target 1.081.457,14 VES → 3700 PEN', revFx.deposit, 3700, 0.01);

console.log('\n[3d] executeCase en modo inverso registra el movimiento con los montos calculados');
const stRev = engine.createInitialState();
const execRev = engine.executeCase(stRev, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', target: 28227.12,
  date: '2026-02-06', depositAccount: 'peru', deliverAccount: 'efectivo-ves'
});
check('executeCase inverso: ok y movimiento operation', execRev.ok && execRev.movement.type === 'operation');
check('executeCase inverso: in PEN 100 en cuenta del depósito, out VES 28227.12 en cuenta de entrega',
  execRev.movement.in.currency === 'PEN' && Math.abs(execRev.movement.in.amount - 100) < 0.01 &&
  execRev.movement.out.currency === 'VES' && Math.abs(execRev.movement.out.amount - 28227.12) < 0.01 &&
  execRev.movement.in.account === 'peru' && execRev.movement.out.account === 'efectivo-ves');
check('executeCase inverso: meta.case.reversed y desglose fiscal',
  execRev.movement.meta.case.reversed === true && execRev.movement.meta.case.base > 0);
near('saldo Perú tras inverso: +100 PEN', engine.accountBalance(stRev, 'peru').native, 100, 0.01);
near('saldo efectivo-ves tras inverso: −28227.12', engine.accountBalance(stRev, 'efectivo-ves').native, -28227.12, 0.01);
check('cadena válida tras executeCase inverso', engine.verifyChain(stRev.movements));

console.log('\n[4] Libro de anuncios (walkBook) con fixture de ads (fixture:true)');
const adsCompra = [ // asc, como los entrega el bot
  { fixture: true, rate: 3.18, min: 10, max: 5000, available: 20 },
  { fixture: true, rate: 3.30, min: 10, max: 9000, available: 100 },
  { fixture: true, rate: 3.45, min: 15, max: 20000, available: 500 }
];
const wb = engine.walkBook(adsCompra, 50);
check('compra 50 USD: llena 50', wb.ok && Math.abs(wb.filled - 50) < 1e-9);
near('tasa efectiva = (20·3.18 + 30·3.30)/50', wb.rate, (20 * 3.18 + 30 * 3.30) / 50, 1e-9);
const wbSmall = engine.walkBook(adsCompra, 10);
near('10 USD sale del mejor anuncio (3.18)', wbSmall.rate, 3.18, 1e-9);
const adsThickMin = [{ rate: 3.18, min: 25, max: 5000, available: 1000 }];
const wbFb = engine.walkBook(adsThickMin, 10);
check('respaldo 10→20 USD cuando el mínimo del anuncio es mayor: llena el objetivo 10', wbFb.ok && Math.abs(wbFb.filled - 10) < 1e-9, JSON.stringify(wbFb));
near('respaldo usa la tasa del anuncio disponible (3.18)', wbFb.rate, 3.18, 1e-9);
check('objeto mayor que el libro: aviso y llenado parcial (nunca inventa)', (() => {
  const r = engine.walkBook([{ rate: 3.3, min: 10, max: 100, available: 5 }], 10);
  return r.ok === true && Math.abs(r.filled - 5) < 1e-9 && r.warnings.some(w => /sin cubrir|No hay anuncios/i.test(w));
})());
// Guard dinámico: objetivo grande con libro sano debe completarse sin techo oculto.
const adsBig = [{ fixture: true, rate: 3520, min: 10, max: 20000, available: 20000 }];
const wbBig = engine.walkBook(adsBig, 5000);
check('objetivo 5.000 USD: se completa (guard dinámico, sin techo de 2.000)', wbBig.ok && Math.abs(wbBig.filled - 5000) < 1e-9 && wbBig.warnings.length === 0, JSON.stringify(wbBig.warnings));
near('tasa efectiva del gran objetivo = 3520', wbBig.rate, 3520, 1e-9);
check('ads vacíos: ok=false + aviso, nunca tasa inventada', engine.walkBook(null, 10).ok === false && engine.walkBook(null, 10).rate === null);
check('monto 0 rechazado', engine.walkBook(adsCompra, 0).ok === false);

console.log('\n[5] Ledger: Zelle 320→305 registrado en el libro + cadena de hashes');
const state = engine.createInitialState();
check('16 cuentas iniciales, una primary por moneda', state.accounts.length === 16);
const primaries = {};
state.accounts.forEach(a => { if (a.primary) primaries[a.currency] = (primaries[a.currency] || 0) + 1; });
check('primary única en USD/VES/PEN/COP/CLP/MXN/EUR',
  Object.keys(primaries).length === 7 && Object.values(primaries).every(n => n === 1));

const zelle = engine.executeCase(state, FX, {
  pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305,
  date: '2026-01-20', depositAccount: 'zelle', deliverAccount: 'zelle'
});
check('caso Zelle ejecutado y registrado', zelle.ok === true && zelle.movement.type === 'operation');
const zBalance = engine.accountBalance(state, 'zelle');
check('saldo Zelle: 320 entra, 305 sale → +15', zBalance.native === 15 && zBalance.credits === 320 && zBalance.debits === 305);

const mv0 = state.movements[0];
check('primer movimiento: prevHash = GENESIS', mv0.prevHash === engine.GENESIS);
check('hash de 64 hex determinista', /^[0-9a-f]{64}$/.test(mv0.hash) && mv0.hash === engine.sha256Hex(engine.canonicalJson({ seq: 1, date: mv0.date, type: 'operation', in: mv0.in, out: mv0.out, note: mv0.note, meta: mv0.meta, prevHash: engine.GENESIS })));
check('verifyChain ok al inicio', engine.verifyChain(state.movements) === true);
check('chainHead = hash del último', engine.chainHead(state.movements) === mv0.hash);

console.log('\n[6] Transferencia, retiro, aporte, exchange');
engine.appendMovement(state, { date: '2026-01-21', type: 'transfer', in: { account: 'panama', currency: 'USD', amount: 100, rateAt: 1 }, out: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 }, note: 'mover a Panamá' });
check('transferencia: zelle −100, panamá +100',
  engine.accountBalance(state, 'zelle').native === -85 && engine.accountBalance(state, 'panama').native === 100);
engine.appendMovement(state, { date: '2026-01-22', type: 'withdrawal', out: { account: 'binance', currency: 'USD', amount: 40, rateAt: 1 }, note: 'retiro a banco' });
check('retiro: cuenta solo sale', engine.accountBalance(state, 'binance').native === -40);
engine.appendMovement(state, { date: '2026-01-23', type: 'contribution', in: { account: 'efectivo-ves', currency: 'VES', amount: 5000, rateAt: 1100 }, note: 'aporte inicial' });
check('aporte: cuenta solo entra', engine.accountBalance(state, 'efectivo-ves').native === 5000);
engine.appendMovement(state, { date: '2026-01-24', type: 'exchange', in: { account: 'zelle', currency: 'USD', amount: 1, rateAt: 1 }, out: { account: 'efectivo-ves', currency: 'VES', amount: 1100, rateAt: 1100 }, note: 'VES→USD interno' });
check('exchange intercuéntas', engine.accountBalance(state, 'efectivo-ves').native === 3900 && engine.accountBalance(state, 'zelle').native === -84);
throws(() => engine.appendMovement(state, { date: '2026-01-25', type: 'withdrawal', in: { account: 'zelle', currency: 'USD', amount: 5 }, out: { account: 'zelle', currency: 'USD', amount: 5 } }), /solo tiene salida/, 'retiro con entrada rechazado');
throws(() => engine.appendMovement(state, { date: '2026-01-25', type: 'transfer', in: { account: 'zelle', currency: 'VES', amount: 5 }, out: { account: 'zelle', currency: 'USD', amount: 1 } }), /no opera VES/, 'moneda ajena a la cuenta rechazada');
check('cadena sigue válida tras operaciones', engine.verifyChain(state.movements));

console.log('\n[7] Detección de alteración (tamper) de la cadena');
const copy = JSON.parse(JSON.stringify(state.movements));
copy[1].in.amount = 999999; // monto de la transferencia alterado
check('monto alterado → verifyChain = false', engine.verifyChain(copy) === false);
const copy2 = JSON.parse(JSON.stringify(state.movements));
copy2[1].prevHash = 'TAMPER';
check('prevHash alterado → verifyChain = false', engine.verifyChain(copy2) === false);

console.log('\n[8] Balance: nativo exacto, valoración USD, pasivos EN USD, capital, fxDiff');
const bal = engine.balance(state, FX);
// Cuadre real: suma de saldos por cuenta vs agregación independiente (aperturas + créditos − débitos por moneda).
check('cuadre nativo por agregación independiente', bal.cuadre === true && bal.currencies.USD.cuadre === true && bal.currencies.VES.cuadre === true);
check('USD: activos totales = zelle −84 + panamá 100 + binance −40 = −24 usd', Math.abs(bal.currencies.USD.usdNow - (-24)) < 1e-9);
near('VES nativo 3900 → 3900/1100 usd', bal.currencies.VES.usdNow, 3900 / 1100, 1e-9);
// Pasivos EN USD: se suman crudos (raw), nunca divididos por la tasa del movimiento.
near('pasivo diezmo acumulado = 1.125 (USD crudo de la cascada A2)', bal.liabilities.diezmo, 1.125, 1e-9);
near('pasivo tercero acumulado = 3.75 (USD crudo)', bal.liabilities.tercero, 3.75, 1e-9);
check('byCurrency de pasivos bajo USD (no bajo la moneda del movimiento)', bal.liabilities.byCurrency.USD != null && bal.liabilities.byCurrency.USD.usd === bal.liabilities.total);
near('capital = activos − pasivos', bal.equityUsd, bal.assetsUsd - bal.liabilities.total, 1e-9);
// PASIVOS con operación no-USD (spec: ≈0.68 USD, no ~0.0006): PEN→VES 100 PEN @7%.
const stPen = engine.createInitialState();
engine.executeCase(stPen, FXreal, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 100, date: '2026-02-05', depositAccount: 'peru', deliverAccount: 'efectivo-ves' });
const balPen = engine.balance(stPen, FXreal);
const liabPen = balPen.liabilities.diezmo + balPen.liabilities.tercero;
near('pasivos PEN→VES ≈ 0.6347 USD (32,5 % crudo de la plusvalía, no divididos por 1087)', liabPen, 0.6347, 0.01);
check('pasivos PEN→VES no colapsados por la tasa del movimiento', liabPen > 0.1 && liabPen < 1);
// fxDiff: SOLO monedas con todos sus flujos valorados (rateAt).
const FXmoved = JSON.parse(JSON.stringify(FX)); FXmoved.unitsPerUsd.VES = 1000; FXmoved.unitsPerUsdVenta.VES = 1000; FXmoved.unitsPerUsdCompra.VES = 1000;
const balMoved = engine.balance(state, FXmoved);
check('revalorización FX ≠ 0 tras mover la tasa (todos los flujos valorados)', balMoved.currencies.VES.fxDiff !== 0);
// fxDiff VES = native/1000 − Σ(flujos/rateAt) = 3900/1000 − (5000/1100 − 1100/1100).
near('fxDiff VES = 3.9 − 3.5454… = 0.35454…', balMoved.currencies.VES.fxDiff, 3900 / 1000 - (5000 / 1100 - 1), 1e-9);
near('usdAtMovs VES = 5000/1100 − 1100/1100', balMoved.currencies.VES.usdAtMovs, 5000 / 1100 - 1, 1e-9);
near('fxDiff USD = 0 (todos los flujos valorados, tasa sin cambios)', balMoved.currencies.USD.fxDiff, 0, 1e-9);
// Aporte SIN rateAt: esa moneda queda sin fxDiff (null + aviso); nunca como "revalorización" falsa.
engine.appendMovement(state, { date: '2026-01-25', type: 'contribution', in: { account: 'chile', currency: 'CLP', amount: 1000 }, note: 'aporte sin valoración histórica' });
const balUnrated = engine.balance(state, FX);
check('CLP con flujo sin rateAt: fxDiff = null (no número)', balUnrated.currencies.CLP.fxDiff === null);
check('aviso fxDiff excluido para CLP', balUnrated.warnings.some(w => /fxDiff no disponible para CLP/.test(w)));

console.log('\n[9] Cierre de periodo (locking)');
check('periodo abierto inicialmente', engine.isPeriodClosed(state, '2026-01') === false);
const snapshot = engine.closePeriod(state, '2026-01', FX);
check('snapshot guarda saldos por cuenta', snapshot.balances.zelle === -84 && snapshot.balances['efectivo-ves'] === 3900 && snapshot.balances.chile === 1000);
near('valoración USD del cierre', snapshot.usdValuation, -24 + 3900 / 1100 + 1000 / 950, 1e-9);
check('snapshot conservó avisos del fx', Array.isArray(snapshot.warnings) && snapshot.usdComplete === true);
check('periodo cerrado', engine.isPeriodClosed(state, '2026-01') === true);
throws(() => engine.appendMovement(state, { date: '2026-01-31', type: 'transfer', in: { account: 'zelle', currency: 'USD', amount: 1 }, out: { account: 'panama', currency: 'USD', amount: 1 } }), /cerrado/, 'movimiento en periodo cerrado rechazado');
check('movimiento de febrero sí se acepta', (() => {
  try {
    engine.appendMovement(state, { date: '2026-02-01', type: 'contribution', in: { account: 'chile', currency: 'CLP', amount: 1000 } });
    return true;
  } catch (e) { return false; }
})());
throws(() => engine.closePeriod(state, '2026-01'), /ya está cerrado/, 'doble cierre rechazado');

console.log('\n[9b] Cierre con tasa faltante: aviso conservado, saldo nativo no contado como 0 silencioso');
// Fecha anclada + válida: una fecha malformada ya no eluda el bloqueo de periodo.
const stLock = engine.createInitialState();
engine.closePeriod(stLock, '2026-01', FX);
throws(() => engine.appendMovement(stLock, { date: 'xx2026-01-02', type: 'withdrawal', out: { account: 'zelle', currency: 'USD', amount: 1, rateAt: 1 } }), /Fecha inválida/, 'fecha malformada “xx2026-01-02” no eluda el cierre');
throws(() => engine.appendMovement(stLock, { date: '2026-13-99', type: 'withdrawal', out: { account: 'zelle', currency: 'USD', amount: 1, rateAt: 1 } }), /Fecha inválida/, '“2026-13-99” rechazada (calendario real)');
check(' Settings merge: falta de clave no produce NaN en comisión', (() => {
  const st2 = engine.load({ getItem: () => JSON.stringify({ commissionDefault: 0.07 }), setItem: () => {}, removeItem: () => {} });
  const q = engine.caseQuote(st2.settings, FX, { pair: ['COP', 'CLP'], direction: 'AB', deposit: 4200 });
  return st2.settings.commissionCop === 0.08 && q.ok === true && q.delivered > 0;
})());
const stEur = engine.createInitialState();
engine.appendMovement(stEur, { date: '2026-02-10', type: 'contribution', in: { account: 'eur', currency: 'EUR', amount: 50 } });
const snapEur = engine.closePeriod(stEur, '2026-02', FXnoEur);
check('cierre sin tasa EUR: aviso conservado en el snapshot', snapEur.warnings.some(w => /sin tasa para EUR/.test(w)), JSON.stringify(snapEur.warnings));
check('missingRates registra EUR y usdComplete=false', snapEur.missingRates.indexOf('EUR') >= 0 && snapEur.usdComplete === false);
near('usdValuation excluye lo sin tasa (no lo cuenta como 0 silencioso)', snapEur.usdValuation, 0, 1e-9);
check('balance() también avisa por moneda sin tasa', engine.balance(stEur, FXnoEur).warnings.some(w => /sin tasa para EUR/.test(w)));

console.log('\n[10] Export/import JSON/CSV + manifiesto');
const dump = engine.exportState(state);
check('manifiesto: cadena ok y conteos', dump.manifest.chainOk === true && dump.manifest.counts.movements === state.movements.length && dump.manifest.counts.accounts === 16);
check('manifiesto lista el periodo cerrado', dump.manifest.periodsClosed.indexOf('2026-01') >= 0);
const restored = engine.importState(dump);
check('import restaura saldo y cadena', engine.accountBalance(restored, 'zelle').native === -84 && engine.verifyChain(restored.movements));
const tamperedDump = JSON.parse(JSON.stringify(dump)); tamperedDump.movements[0].amountHack = true; tamperedDump.movements[0].out.amount = 1;
throws(() => engine.importState(tamperedDump), /alterado|inválida/i, 'import rechaza respaldo alterado');
const badFormat = { format: 'otro' };
throws(() => engine.importState(badFormat), /consutasas\/v2/, 'import rechaza formato ajeno');
const csv = engine.exportCsv(state);
check('CSV: cabecera + una fila por movimiento', csv.startsWith('seq,date,type,') && csv.trim().split('\n').length === state.movements.length + 1);
check('CSV escapa comillas', engine.exportCsv({ movements: [{ seq: 1, date: '2026-01-01', type: 'transfer', in: { account: 'a', currency: 'USD', amount: 1 }, out: { account: 'b', currency: 'USD', amount: 1 }, note: 'di "hola"', hash: 'x' }], accounts: [{ id: 'a', name: 'X', currency: 'USD' }, { id: 'b', name: 'Y', currency: 'USD' }] }).includes('"di ""hola"""'));
const reImportedButCsvNo = true; // CSV solo exportación (gap documentado)

console.log('\n[11] Migración de `consumo_operations` (v1) sin pérdida de datos');
const legacyOps = [
  { fecha: '2025-12-05', origen: 'PEN', destino: 'VES', sale: 100, saleRate: 3.7, entry: 360, entryRate: 1080, obs: 'yape', tercero: true },
  { fecha: 'malo', origen: 'PEN', destino: 'VES', sale: 50, entry: 180 },
  { fecha: '2025-12-06', origen: 'USD', destino: 'VES', sale: 20, entry: 21000 }
];
const store = (() => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  };
})();
store.setItem('consumo_operations', JSON.stringify(legacyOps));
const migratedState = engine.loadAndMigrate(store);
const legacyMv = migratedState.movements.filter(mm => mm.type === 'legacy');
check('3 operaciones legacy migradas (sin cuentas, null = externo)', legacyMv.length === 3);
check('DIRECCIÓN correcta: sale 100 PEN (out), entra 360 VES (in)',
  legacyMv[0].out && legacyMv[0].out.currency === 'PEN' && legacyMv[0].out.amount === 100 &&
  legacyMv[0].in && legacyMv[0].in.currency === 'VES' && legacyMv[0].in.amount === 360,
  JSON.stringify(legacyMv[0]));
check('objeto original íntegro en meta.original', legacyMv[0].meta.original.sale === 100 && legacyMv[0].meta.original.tercero === true);
check('fecha inválida se preserva como null sin romper', legacyMv[1].date === null);
check('cadena válida tras migración', engine.verifyChain(migratedState.movements));
check('migración idempotente (no duplica)', engine.loadAndMigrate(store).movements.filter(mm => mm.type === 'legacy').length === 3);
check('migrada persiste en ct_movements', JSON.parse(store.getItem(engine.STORAGE_KEYS.movements)).length === 3);

console.log('\n[12] Smoke ESTRUCTURAL de webapp/data/rates.json vivo (sin asertar tasas exactas)');
/* El bot regenera este archivo a diario: aquí solo se valida la ESTRUCTURA del snapshot,
 * nunca literales de tasas (esas se asertan en [3b]/[3c]/[3d] contra el fixture congelado). */
const localRates = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rates.json'), 'utf8'));
check('rates.json vivo parsea con schema v1', localRates.schema === 'consutasas/rates.v1');
const siteFiats = ['VES', 'PEN', 'COP', 'CLP', 'MXN'];
check('todas las fiat del sitio registran pares', siteFiats.every(f => localRates.pairs && localRates.pairs[f] != null));
const adsProblem = (() => {
  for (const f of siteFiats) {
    const ads = localRates.pairs[f].ads || {};
    const cmp = ads.compra || [], vta = ads.venta || [];
    if (cmp.length !== 20 || vta.length !== 20) return f + ': compra=' + cmp.length + ' venta=' + vta.length;
    const okFields = a => a.price > 0 && a.min > 0 && a.max >= a.min && a.available > 0 &&
      typeof a.platform === 'string' && a.platform.length > 0 && Number.isFinite(a.page);
    for (const a of cmp.concat(vta)) { if (!okFields(a)) return f + ': ' + JSON.stringify(a); }
    for (let i = 1; i < cmp.length; i++) { if (cmp[i - 1].price > cmp[i].price) return f + ': compra no ascendente'; }
    for (let i = 1; i < vta.length; i++) { if (vta[i - 1].price < vta[i].price) return f + ': venta no descendente'; }
  }
  return null;
})();
check('cada fiat trae ads compra/venta 20/20 con orden asc/desc y campos completos', adsProblem === null, adsProblem || '');
check('eurRef con usd finito y status', localRates.eurRef != null &&
  Number.isFinite(localRates.eurRef.usd) && typeof localRates.eurRef.status === 'string' && localRates.eurRef.status.length > 0);

console.log('\n[12b] eurRef: compat forma del BOT (usd = EUR→USD) y forma antigua');
// Caso A — forma real del bot: solo `usd` (1 EUR en USD). Se deriva usdToEur = 1/usd sin redondeo.
var fxBot = engine.buildFx({
  fixture: true,
  pairs: { VES: { compra: 1000, venta: 1100 } },
  eurRef: { fixture: true, source: 'frankfurter', status: 'ok', usd: 1.0935 }
});
near('eurRef forma bot: unitsPerUsd.EUR = 1/1.0935 (unidades EUR por 1 USD, sin redondeo)',
  fxBot.unitsPerUsd.EUR, 1 / 1.0935, 1e-9);
near('eurRef forma bot: fx.eurRef.eurToUsd expone el usd del bot (1.0935)',
  fxBot.eurRef.eurToUsd, 1.0935, 1e-12);
near('eurRef forma bot: fx.eurRef.usdToEur derivado = 1/1.0935',
  fxBot.eurRef.usdToEur, 1 / 1.0935, 1e-9);
check('eurRef forma bot: sin avisos de EUR/USD utilizable ni EUR referencial no disponible',
  fxBot.warnings.every(function (w) {
    return w.indexOf('EUR/USD utilizable') === -1 && w.indexOf('EUR referencial no disponible') === -1;
  }), JSON.stringify(fxBot.warnings));
// Caso B — forma antigua (usdToEur/eurToUsd explícitos): comportamiento intacto.
var fxOld = engine.buildFx({ fixture: true, eurRef: { fixture: true, usdToEur: 0.9, eurToUsd: 1.1111 } });
check('eurRef forma antigua: unitsPerUsd.EUR = 0.9 sin cambios', fxOld.unitsPerUsd.EUR === 0.9);
// Caso C — claves contradictorias: ganan las explícitas antiguas (usdToEur/eurToUsd), no el usd del bot.
var fxConflict = engine.buildFx({
  fixture: true,
  eurRef: { fixture: true, usd: 2, usdToEur: 0.5, eurToUsd: 3 }
});
check('eurRef conflicto: las claves explícitas antiguas ganan (unitsPerUsd.EUR = usdToEur 0.5, no 1/2)',
  fxConflict.unitsPerUsd.EUR === 0.5);
check('eurRef conflicto: fx.eurRef.eurToUsd = eurToUsd explícito (3), no usd del bot (2)',
  fxConflict.eurRef.eurToUsd === 3);
// Caso D — eurRef inservible (vacío / usd inválido): null + aviso, nunca inventar.
var fxEmpty = engine.buildFx({ fixture: true, eurRef: {} });
var fxZero = engine.buildFx({ fixture: true, eurRef: { usd: 0 } });
var fxStr = engine.buildFx({ fixture: true, eurRef: { usd: 'x' } });
[fxEmpty, fxZero, fxStr].forEach(function (fx, i) {
  check('eurRef inservible (caso ' + ['{}', '{usd:0}', "{usd:'x'}"][i] + '): unitsPerUsd.EUR null y aviso presente (no inventa)',
    fx.unitsPerUsd.EUR == null &&
    fx.warnings.some(function (w) { return w.indexOf('sin tasa EUR/USD utilizable') !== -1; }),
    JSON.stringify(fx.warnings));
});

console.log('\n[13] Pares del usuario y cotización de pares personalizados');
const s2 = engine.defaultSettings();
s2.customPairs = [['VES', 'EUR']];
check('par personalizado agregado al settings', s2.customPairs.length === 1);
const qCustom = engine.caseQuote(s2, FX, { pair: ['VES', 'EUR'], direction: 'BA', deposit: 9 }); // 9 EUR → 10 USD → 11000 VES×0.93
check('par personalizado VES/EUR cotiza (referencial)', qCustom.ok && qCustom.referencial === true && Math.abs(qCustom.delivered - 11000 * 0.93) < 1e-6);

/* ==================== TAREA 3a: Motor de escenarios de tasa (panel) ==================== */

console.log('\n[14] adRateAt — max/best/average/min (3e) con ads inline');
// Fixture de ads para pruebas: compra asc, venta desc, con plataforma (Binance/Bybit)
var adsCompraInline = [
  { price: 3.50, min: 5, max: 500, available: 50, platform: 'binance' },
  { price: 3.60, min: 10, max: 2000, available: 200, platform: 'binance' },
  { price: 3.75, min: 15, max: 5000, available: 500, platform: 'binance' },
  { price: 3.52, min: 8, max: 8000, available: 800, platform: 'bybit' },
  { price: 3.55, min: 8, max: 8000, available: 800, platform: 'bybit' },
  { price: 3.65, min: 8, max: 8000, available: 800, platform: 'bybit' }
];
var adsVentaInline = [
  { price: 3.90, min: 10, max: 3000, available: 300, platform: 'binance' },
  { price: 3.80, min: 5, max: 2000, available: 200, platform: 'binance' },
  { price: 3.70, min: 8, max: 5000, available: 500, platform: 'binance' },
  { price: 3.88, min: 8, max: 8000, available: 800, platform: 'bybit' },
  { price: 3.86, min: 8, max: 8000, available: 800, platform: 'bybit' },
  { price: 3.84, min: 8, max: 8000, available: 800, platform: 'bybit' }
];

// best (criterio conservador): precio ejecutable en el primer tramo de la
// escalera de referencias (aquí 40 USD eq, el primero con anuncios) —
// compra = MAYOR price ejecutable (pagar más, conservador); venta = MENOR (recibir menos)
var arB = engine.adRateAt(FX, 'PEN', 'compra', 10, 'best', adsCompraInline);
check('adRateAt best compra: rate = 3.75 (MAYOR price ejecutable, criterio conservador; = MAX aquí)', arB.rate === 3.75);
check('adRateAt best compra: source ad_best_compra', arB.source === 'ad_best_compra');
check('adRateAt best compra: ad price 3.75', arB.ad && arB.ad.price === 3.75);
check('adRateAt best compra: refUsd = 40 (primer tramo de la escalera con ejecutables)', arB.refUsd === 40);
var arV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'best', adsVentaInline);
check('adRateAt best venta: rate = 3.70 (MENOR price ejecutable, criterio conservador; = MIN aquí)', arV.rate === 3.70);
check('adRateAt best venta: source ad_best_venta', arV.source === 'ad_best_venta');
// BEST ≠ extremo cuando el ad extremo no es ejecutable en el tramo 40 US$ eq:
// compra con top 3.80 de min 200 (40×3.80 = 152 < 200) → best = 3.75, sin filtro MAX = 3.80.
var arBNear = engine.adRateAt(FX, 'PEN', 'compra', 10, 'best', adsCompraInline.concat([
  { price: 3.80, min: 200, max: 999999, available: 999999, platform: 'bybit' }
]));
check('adRateAt best compra cerca de MAX (no igual): top no ejecutable → best 3.75 < MAX sin filtro 3.80',
  arBNear.rate === 3.75 && engine.adRateAt(FX, 'PEN', 'compra', 10, 'max', adsCompraInline.concat([{ price: 3.80, min: 200, max: 999999, available: 999999, platform: 'bybit' }])).rate === 3.80);

// 3e + P2: BEST evalúa la ESCALERA de referencias (40, 80, 160, 320, 640, 1.280
// US$ eq): se toma el primer tramo con algún anuncio ejecutable.
var arB40 = engine.adRateAt(FX, 'PEN', 'compra', 10, 'best', [{ price: 3.60, min: 100, max: 500000, available: 5000 }]);
check('adRateAt best: monto del primer tramo 40 US$ eq → min 100 es ejecutable (rate 3.60, refUsd 40)',
  arB40 != null && arB40.rate === 3.60 && arB40.refUsd === 40);
var arB80 = engine.adRateAt(FX, 'PEN', 'compra', 10, 'best', [{ price: 3.60, min: 200, max: 500000, available: 5000 }]);
check('adRateAt best: min 200 no entra a 40 US$ (144 < 200) pero sí al tramo 80 (288 ≥ 200) → rate 3.60, refUsd 80',
  arB80 != null && arB80.rate === 3.60 && arB80.refUsd === 80, JSON.stringify(arB80));

// average (3g): media aritmética de TODOS los anuncios del lado (ya NO media FX)
var arA = engine.adRateAt(FX, 'PEN', 'compra', 10, 'average', adsCompraInline);
check('adRateAt average: rate = media de los prices de TODOS los anuncios (3.595 con 6 anuncios)',
  typeof arA.rate === 'number' && Math.abs(arA.rate - (3.50 + 3.60 + 3.75 + 3.52 + 3.55 + 3.65) / 6) < 1e-9);
check('adRateAt average: source ad_average_compra', arA.source === 'ad_average_compra');
check('adRateAt average: ad null (no es un anuncio único) y adsCount 6', arA.ad === null && arA.adsCount === 6);
check('adRateAt average: NO es la media FX 3.5', arA.rate !== 3.5);

// min (3g): el menor price de TODOS los anuncios del lado (los 4 son ejecutables aquí)
var arMin = engine.adRateAt(FX, 'PEN', 'compra', 10, 'min', adsCompraInline);
check('adRateAt min compra: rate = 3.50 (menor price)', arMin.rate === 3.50);
check('adRateAt min compra: source ad_min_compra', arMin.source === 'ad_min_compra');
var arMinV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'min', adsVentaInline);
check('adRateAt min venta: rate = 3.70 (menor price de la lista desc)', arMinV.rate === 3.70);
check('adRateAt min venta: source ad_min_venta y ad price 3.70', arMinV.source === 'ad_min_venta' && arMinV.ad && arMinV.ad.price === 3.70);

// max (3g): el MAYOR price de TODOS los anuncios del lado, sin filtro
var arMaxC = engine.adRateAt(FX, 'PEN', 'compra', 10, 'max', adsCompraInline);
check('adRateAt max compra: mayor price de todos = 3.75', arMaxC.rate === 3.75);
check('adRateAt max compra: source ad_max_compra y ad.price 3.75', arMaxC.source === 'ad_max_compra' && arMaxC.ad && arMaxC.ad.price === 3.75 && arMaxC.mode === 'max');
var arMaxV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'max', adsVentaInline);
check('adRateAt max venta: mayor price de todos = 3.90 (antes 3e: tercer anuncio 3.84)', arMaxV.rate === 3.90);
check('adRateAt max venta: source ad_max_venta', arMaxV.source === 'ad_max_venta');
check('adRateAt max: sin avisos de plataforma (3g: la lógica del tercer anuncio existe YA NO)',
  arMaxC.warnings === undefined && arMaxV.warnings === undefined);
var arMax2 = engine.adRateAt(FX, 'PEN', 'compra', 10, 'max', [
  { price: 3.55, min: 5, max: 5000, available: 500, platform: 'binance' },
  { price: 3.90, min: 5, max: 100000, available: 500, platform: 'binance' },
  { price: 3.52, min: 8, max: 8000, available: 800, platform: 'bybit' },
  { price: 3.55, min: 8, max: 8000, available: 800, platform: 'bybit' }
]);
check('adRateAt max compra: SIN agrupado por plataforma — el mayor de todos (3.90) aunque su ad sea poco disponible',
  arMax2.rate === 3.90 && arMax2.ad && arMax2.ad.price === 3.90);
check('adRateAt max compra: sin warnings aunque ninguna plataforma tenga 3 anuncios',
  arMax2.warnings === undefined, JSON.stringify(arMax2));

// 3g — INVARIANTE fundamental: MAX ≥ AVG ≥ MIN en ambos lados, y BEST queda
// entre Mínimo y Máximo (BEST compra = MAYOR ejecutable del tramo; BEST
// venta = MENOR ejecutable del tramo — aquí el tramo es 40 US$ eq).
var minC = engine.adRateAt(FX, 'PEN', 'compra', 10, 'min', adsCompraInline).rate;
var avgC = engine.adRateAt(FX, 'PEN', 'compra', 10, 'average', adsCompraInline).rate;
var maxC = engine.adRateAt(FX, 'PEN', 'compra', 10, 'max', adsCompraInline).rate;
var bestC = engine.adRateAt(FX, 'PEN', 'compra', 10, 'best', adsCompraInline).rate;
var minV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'min', adsVentaInline).rate;
var avgV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'average', adsVentaInline).rate;
var maxV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'max', adsVentaInline).rate;
var bestV = engine.adRateAt(FX, 'PEN', 'venta', 10, 'best', adsVentaInline).rate;
check('3g compra: MAX ≥ AVG ≥ MIN (3.75 ≥ 3.595 ≥ 3.50)', maxC >= avgC && avgC >= minC && maxC === 3.75 && Math.abs(avgC - 3.595) < 1e-9 && minC === 3.50);
check('3g venta: MAX ≥ AVG ≥ MIN (3.90 ≥ 3.83 ≥ 3.70)', maxV >= avgV && avgV >= minV && maxV === 3.90 && Math.abs(avgV - 3.83) < 1e-9 && minV === 3.70);
check('3g: BEST entre MIN y MAX en compra (3.50 ≤ 3.75 ≤ 3.75) y en venta (3.70 ≤ 3.70 ≤ 3.90; BEST = MIN venta aquí)',
  minC <= bestC && bestC <= maxC && bestC === 3.75 && minV <= bestV && bestV <= maxV && bestV === 3.70);

// 3g: min/max/average SIN filtro de ejecutabilidad (antes filtraban por
// min/max/available con el monto real; ahora toman todos los anuncios del lado).
check('adRateAt min: SIN filtro — incluye el ad aunque cost < min (antes: null)',
  engine.adRateAt(FX, 'PEN', 'compra', 10, 'min', [{ price: 3.60, min: 50, max: 500, available: 100 }]).rate === 3.60);
check('adRateAt min: SIN filtro — incluye el ad aunque cost > max',
  engine.adRateAt(FX, 'PEN', 'compra', 10, 'min', [{ price: 3.60, min: 1, max: 30, available: 100 }]).rate === 3.60);
check('adRateAt min: SIN filtro — incluye el ad aunque available < amount',
  engine.adRateAt(FX, 'PEN', 'compra', 100, 'min', [{ price: 3.60, min: 1, max: 500, available: 10 }]).rate === 3.60);
check('adRateAt average: media de TODOS los anuncios aunque ninguno sea ejecutable (3.60, antes: fallback media FX 3.5)',
  Math.abs(engine.adRateAt(FX, 'PEN', 'compra', 10, 'average', [{ price: 3.60, min: 50, max: 500, available: 100 }]).rate - 3.6) < 1e-9);
check('adRateAt average: admite montos de ad fuera de rango (no filtra disponible)',
  engine.adRateAt(FX, 'PEN', 'compra', 100, 'average', [{ price: 3.60, min: 1, max: 500, available: 10 }]).rate === 3.60);

// ads variadas: la media incluye TODOS los ads del lado (el no ejecutable con
// min 60, cost 33 < 60, no filtra: antes caía a media FX).
var adsThick = [{ price: 3.30, min: 25, max: 5000, available: 100 }];
var arF = engine.adRateAt(FX, 'PEN', 'compra', 10, 'average', adsThick);
check('adRateAt average: media de TODOS los anuncios del lado (3.30), no media FX', arF != null && arF.rate === 3.30 && arF.source === 'ad_average_compra' && arF.adsCount === 1);
var arFb = engine.adRateAt(FX, 'PEN', 'compra', 10, 'average', [{ price: 3.30, min: 60, max: 5000, available: 100 }]);
check('adRateAt average: incluye el ad NO ejecutable (3.30 con min 60; antes: fallback media FX 3.5, media(PEN/compra))',
  arFb != null && arFb.rate === 3.30 && arFb.source === 'ad_average_compra' && arFb.adsCount === 1);
// ads vacías → fallback a media FX (en los cuatro modos)
check('adRateAt average ads vacías: fallback media FX compra (1000)', engine.adRateAt(FX, 'VES', 'compra', 10, 'average', []).rate === 1000);
check('adRateAt best ads vacías: fallback media FX compra', engine.adRateAt(FX, 'VES', 'compra', 10, 'best', []).rate === 1000);
check('adRateAt min ads vacías: fallback media FX venta', engine.adRateAt(FX, 'VES', 'venta', 10, 'min', []).rate === 1100);
check('adRateAt max ads vacías: fallback media FX compra', engine.adRateAt(FX, 'VES', 'compra', 10, 'max', []).rate === 1000);
// Fiat no existente → null
check('adRateAt fiat sin tasa: null', engine.adRateAt(FX, 'XXX', 'compra', 10, 'best', []) === null);

console.log('\n[14b] rateScenarios — devuelve los 4 por lado (max/best/average/min, 3e)');
var scenarios = engine.rateScenarios(S, FX, ['VES', 'PEN'], 'BA', 10, 'compra');
check('rateScenarios: best existe', scenarios.best && scenarios.best.originRate && scenarios.best.destRate);
check('rateScenarios: average existe', scenarios.average && scenarios.average.originRate && scenarios.average.destRate);
check('rateScenarios: min existe', scenarios.min && scenarios.min.originRate && scenarios.min.destRate);
check('rateScenarios: max existe', scenarios.max && scenarios.max.originRate && scenarios.max.destRate);
check('rateScenarios: el escenario 2% (conservative) ya no existe (3e)', scenarios.conservative === undefined);
check('rateScenarios sin ads: best = average = min = max = media FX',
  scenarios.best.originRate === scenarios.average.originRate && scenarios.average.originRate === scenarios.min.originRate &&
  scenarios.min.originRate === scenarios.max.originRate && scenarios.best.destRate === scenarios.max.destRate);
// con ads inline
var fxAds = engine.buildFx({
  fixture: true,
  pairs: { VES: { compra: 1000, venta: 1100 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
// ads explícitos para rateScenarios: { currency: { side: [ads] } } — side = compra/venta
var scAds = engine.rateScenarios(S, fxAds, ['VES', 'PEN'], 'BA', 10, 'compra', {
  PEN: { compra: adsCompraInline, venta: adsVentaInline },  // origin usa compra, dest usa venta
  VES: { compra: [], venta: [] }                            // sin ads → media FX
});
// Para BA: origin = PEN (compra), dest = VES (venta)
check('rateScenarios con ads: best originRate (PEN compra, MAYOR ejecutable) = 3.75', scAds.best.originRate === 3.75);
check('rateScenarios con ads: best destRate (VES sin ads) = media 1100', scAds.best.destRate === 1100);
check('rateScenarios con ads: max originRate (mayor price de todos) = 3.75',
  scAds.max.originRate === 3.75);
check('rateScenarios con ads: max destRate (VES sin ads) = media 1100', scAds.max.destRate === 1100);
// average usa la media de los anuncios y propaga source/adsCount (adUsed null)
check('rateScenarios con ads: average originRate = media de los 6 anuncios (3.595), no media FX 3.5',
  Math.abs(scAds.average.originRate - (3.50 + 3.60 + 3.75 + 3.52 + 3.55 + 3.65) / 6) < 1e-9 && scAds.average.originRate !== 3.5);
check('rateScenarios con ads: average destRate (VES sin ads) = media FX 1100', scAds.average.destRate === 1100);
check('rateScenarios con ads: average propaga originSource/destSource, adsCount y originAd/destAd null',
  scAds.average.originSource === 'ad_average_compra' && scAds.average.destSource === 'media(VES/venta)' &&
  scAds.average.originAdsCount === 6 && scAds.average.destAdsCount === 0 &&
  scAds.average.originAd == null && scAds.average.destAd == null);
check('rateScenarios con ads: MIN ≤ BEST ≤ MAX en compra (3.50 ≤ 3.75 ≤ 3.75) y en venta',
  scAds.min.originRate === 3.50 && scAds.min.originRate <= scAds.best.originRate && scAds.best.originRate <= scAds.max.originRate);
check('rateScenarios con ads: MAX ≥ AVG ≥ MIN en venta (dest side, invariante 3g)',
  scAds.max.destRate >= scAds.average.destRate && scAds.average.destRate >= scAds.min.destRate);
check('rateScenarios 3g: sin warnings/originWarn/destWarn en ningún escenario',
  scAds.max.warnings === undefined && scAds.max.originWarn === undefined && scAds.max.destWarn === undefined,
  JSON.stringify(scAds.max));

console.log('\n[14c] Máximo/mínimo/promedio sobre TODOS los anuncios (3g) — sin lógica de tercer anuncio');
var scAdsMax2 = engine.rateScenarios(S, fxAds, ['VES', 'PEN'], 'BA', 10, 'compra', {
  PEN: {
    compra: [
      { price: 3.90, min: 5, max: 5000, available: 500, platform: 'binance' },
      { price: 3.55, min: 5, max: 5000, available: 500, platform: 'binance' },
      { price: 3.52, min: 8, max: 8000, available: 800, platform: 'bybit' },
      { price: 3.55, min: 8, max: 8000, available: 800, platform: 'bybit' }
    ], venta: []
  }, VES: { compra: [], venta: [] }
});
check('rateScenarios max: SIN agrupado por plataforma — el mayor de todos (3.90), sin avisos',
  scAdsMax2.max.originRate === 3.90 && scAdsMax2.max.warnings === undefined &&
  scAdsMax2.max.originWarn === undefined, JSON.stringify(scAdsMax2.max));
var minAll = engine.adRateAt(fxAds, 'PEN', 'compra', 10, 'min', [
  { price: 3.90, min: 5, max: 5000, available: 500, platform: 'binance' },
  { price: 3.55, min: 350000, max: 500000, available: 500, platform: 'binance' }, // NO ejecutable: cost 355000 > max
  { price: 3.40, min: 8, max: 8000, available: 800, platform: 'bybit' }
]);
check('rateScenarios sources 3g: min incluye TODOS los ads (3.40 aunque el de 3.55 no sea ejecutable)',
  minAll != null && minAll.rate === 3.40 && minAll.source === 'ad_min_compra');

console.log('\n[14d] caseQuoteScenario PEN→COP (3e): matriz max/best/average/min sin 2%');
var fxCopAds = engine.buildFx({
  fixture: true,
  pairs: { PEN: { compra: 3.5, venta: 3.7 }, COP: { compra: 4000, venta: 4200 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
fxCopAds.pairs = {
  PEN: { ads: adsCompraInline }, // compra: best = MAYOR ejecutable (3.75) … min 3.50
  COP: { ads: [                  // venta: best = MENOR ejecutable 4190 … max 4250
    { price: 4250, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4245, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4240, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4200, min: 5, max: 999999, available: 999999, platform: 'binance' },
    { price: 4195, min: 5, max: 999999, available: 999999, platform: 'binance' },
    { price: 4190, min: 5, max: 999999, available: 999999, platform: 'binance' }
  ] }
};
var qMaxCop = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'max',
  commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario Máximo PEN→COP: ok', qMaxCop.ok === true);
check('caseQuoteScenario PEN→COP máx compra: originRate = 3.75 (mayor price de todos)',
  Math.abs(qMaxCop.rateInfo.originRate - 3.75) < 1e-9);
check('caseQuoteScenario PEN→COP máx venta: destRate = 4250 (mayor price de todos, antes tercer anuncio 4240)',
  Math.abs(qMaxCop.rateInfo.destRate - 4250) < 1e-9);
check('caseQuoteScenario PEN→COP Máximo: sin 2% y sin safetyPct (3e lo elimina)',
  qMaxCop.rateInfo.safetyPct === undefined && qMaxCop.scenario.vesSafetyPct === undefined);
check('caseQuoteScenario PEN→COP Máximo: adUsed = ad del mayor price (3.75)',
  qMaxCop.rateInfo.adUsed != null && qMaxCop.rateInfo.adUsed.ad.price === 3.75 && qMaxCop.rateInfo.adUsed.mode === 'max');
check('caseQuoteScenario PEN→COP Máximo: rateInfo coherente (efectiva = delivered/deposit sin redondear, pactada cruda, mercado, profitSafety)',
  qMaxCop.rateInfo.effectiveRate != null && Math.abs(qMaxCop.rateInfo.effectiveRate - qMaxCop.delivered / qMaxCop.deposit) < 1e-9 &&
  Math.abs(qMaxCop.rateInfo.quotedRate - 4250 / 3.75) < 1e-9 &&
  typeof qMaxCop.rateInfo.marketRate === 'number' && typeof qMaxCop.rateInfo.profitSafety === 'number');
var destMax = qMaxCop.rateInfo.destScenarios.max;
check('caseQuoteScenario PEN→COP Máximo: destScenarios.max.destRate = 4250 y destAd.price = 4250',
  destMax && Math.abs(destMax.destRate - 4250) < 1e-9 && destMax.destAd && destMax.destAd.rate === 4250);

// A3: la tasa efectiva se entrega CRUDA (sin round2) para poder mostrarla con
// 8 decimales; con round2 todo el rango 0,275–0,28499 colapsaba en «0,28».
var qEffPen = engine.caseQuoteScenario(S, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 3700, originMode: 'best', destMode: 'best'
});
near('A3: effectiveRate PEN→VES 3700 = 1.081.457,14 / 3.700 = 292,2857135135135 (sin round2)',
  qEffPen.rateInfo.effectiveRate, 292.2857135135135, 1e-9);
check('A3: effectiveRate PEN→VES NO está redondeada a 2 dec (292,29)',
  Math.abs(qEffPen.rateInfo.effectiveRate - Math.round(qEffPen.rateInfo.effectiveRate * 100) / 100) > 1e-6,
  String(qEffPen.rateInfo.effectiveRate));
var qEffCop = engine.caseQuoteScenario(S, FX, {
  pair: ['VES', 'COP'], direction: 'BA', deposit: 3500,
  originMode: 'best', destMode: 'best', originManualRate: 3500, destManualRate: 1070, commissionPct: 0.08
});
near('A3: effectiveRate COP 3.500 @manual 3.500/1.070 = 984,40 / 3.500 = 0,28125714285714287 (sin round2)',
  qEffCop.rateInfo.effectiveRate, 0.28125714285714287, 1e-9);
check('A3: effectiveRate COP NO está redondeada a 2 dec (0,28)',
  Math.abs(qEffCop.rateInfo.effectiveRate - 0.28) > 1e-6, String(qEffCop.rateInfo.effectiveRate));
check('A3: la tasa mostrada se distingue dentro del rango que antes colapsaba (0,275–0,28499)',
  qEffCop.rateInfo.effectiveRate > 0.275 && qEffCop.rateInfo.effectiveRate < 0.28499 &&
  Math.round(qEffCop.rateInfo.effectiveRate * 100) / 100 === 0.28);
check('caseQuoteScenario PEN→COP Máximo: delivered = 107.666,67 (5%, máximo/máximo con venta 4250)',
  qMaxCop.delivered === 107666.67, String(qMaxCop.delivered));

// Best/Best: criterio conservador en el primer tramo de la escalera (40 USD eq
// aquí, todos los mins son 5) — compra = MAYOR ejecutable (3.75), venta = MENOR
// ejecutable (4190): BEST queda cerca de MAX (compra) y cerca de MIN (venta).
var qBestCop = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario Mejor PEN→COP: originRate 3.75 (mayor compra ejecutable) y destRate 4190 (menor venta ejecutable)',
  Math.abs(qBestCop.rateInfo.originRate - 3.75) < 1e-9 && Math.abs(qBestCop.rateInfo.destRate - 4190) < 1e-9);
check('caseQuoteScenario Mejor PEN→COP: delivered = 106.146,67', qBestCop.delivered === 106146.67, String(qBestCop.delivered));
check('caseQuoteScenario Mejor PEN→COP: adUsed = ad del mayor compra ejecutable (3.75) y destAd 4190',
  qBestCop.rateInfo.adUsed != null && qBestCop.rateInfo.adUsed.ad.price === 3.75 &&
  qBestCop.rateInfo.originScenarios.best.destAd && qBestCop.rateInfo.originScenarios.best.destAd.ad.price === 4190);

// average/average: media de ejecutables (monto real)
var qAvgCop = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'average', destMode: 'average', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario average PEN→COP: ok y adUsed null', qAvgCop.ok === true && qAvgCop.rateInfo.adUsed == null);
check('caseQuoteScenario average PEN→COP: originRate (3.595) ≠ media FX 3.5 y destRate 4220 (media de 6)',
  Math.abs(qAvgCop.rateInfo.originRate - 3.595) < 1e-9 && Math.abs(qAvgCop.rateInfo.destRate - 4220) < 1e-9);
check('caseQuoteScenario average PEN→COP: source ad_average_* y adsCount 6',
  qAvgCop.rateInfo.originSource === 'ad_average_compra' && qAvgCop.rateInfo.destSource === 'ad_average_venta' &&
  qAvgCop.rateInfo.originAdsCount === 6 && qAvgCop.rateInfo.destAdsCount === 6);
check('caseQuoteScenario average PEN→COP: delivered = 111.515,99', qAvgCop.delivered === 111515.99, String(qAvgCop.delivered));

// min/min: menor price ejecutable (monto real)
var qMinCop = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'min', destMode: 'min', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario min PEN→COP: originRate 3.50 y destRate 4190 (menor price venta)',
  Math.abs(qMinCop.rateInfo.originRate - 3.5) < 1e-9 && Math.abs(qMinCop.rateInfo.destRate - 4190) < 1e-9);
check('caseQuoteScenario min PEN→COP: delivered = 113.728,57', qMinCop.delivered === 113728.57, String(qMinCop.delivered));
check('caseQuoteScenario matriz: MIN ≤ AVG ≤ MAX y BEST entre MIN y MAX en ambos lados (criterio conservador)',
  qMinCop.rateInfo.originRate <= qAvgCop.rateInfo.originRate && qAvgCop.rateInfo.originRate <= qMaxCop.rateInfo.originRate &&
  qMinCop.rateInfo.originRate <= qBestCop.rateInfo.originRate && qBestCop.rateInfo.originRate <= qMaxCop.rateInfo.originRate &&
  qMinCop.rateInfo.destRate <= qAvgCop.rateInfo.destRate && qAvgCop.rateInfo.destRate <= qMaxCop.rateInfo.destRate &&
  qMinCop.rateInfo.destRate <= qBestCop.rateInfo.destRate && qBestCop.rateInfo.destRate <= qMaxCop.rateInfo.destRate);
check('caseQuoteScenario: BEST compra cerca de MAX (3.75 = MAX) y BEST venta cerca de MIN (4190 = MIN)',
  qBestCop.rateInfo.originRate === qMaxCop.rateInfo.originRate && qBestCop.rateInfo.destRate === qMinCop.rateInfo.destRate);

console.log('\n[14e] caseQuoteScenario: sin avisos de plataforma (3g; el Máximo es el mayor price)');
// Binance PEN/compra con 2 anuncios (<3): y con 3g eso ya NO genera avisos.
var fxWarnQ = engine.buildFx({
  fixture: true,
  pairs: { PEN: { compra: 3.5, venta: 3.7 }, COP: { compra: 4000, venta: 4200 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
fxWarnQ.pairs = {
  PEN: { ads: [
    { price: 3.50, min: 5, max: 500, available: 50, platform: 'binance' },
    { price: 3.60, min: 10, max: 2000, available: 200, platform: 'binance' },
    { price: 3.52, min: 8, max: 8000, available: 800, platform: 'bybit' },
    { price: 3.55, min: 8, max: 8000, available: 800, platform: 'bybit' },
    { price: 3.65, min: 8, max: 8000, available: 800, platform: 'bybit' }
  ] },
  COP: { ads: [
    { price: 4250, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4245, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4240, min: 5, max: 999999, available: 999999, platform: 'bybit' },
    { price: 4200, min: 5, max: 999999, available: 999999, platform: 'binance' },
    { price: 4195, min: 5, max: 999999, available: 999999, platform: 'binance' },
    { price: 4190, min: 5, max: 999999, available: 999999, platform: 'binance' }
  ] }
};
var qBestWarn = engine.caseQuoteScenario(S, fxWarnQ, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario best PEN→COP (binance <3): ok', qBestWarn.ok === true, JSON.stringify(qBestWarn.error || qBestWarn.delivered));
check('caseQuoteScenario best: rateInfo.warnings = [] (3g: sin avisos por modo)',
  Array.isArray(qBestWarn.rateInfo.warnings) && qBestWarn.rateInfo.warnings.length === 0,
  JSON.stringify(qBestWarn.rateInfo.warnings));
check('caseQuoteScenario best: scenarios.max SIN warnings (3g retiró la lógica del tercer anuncio)',
  qBestWarn.rateInfo.originScenarios.max.warnings === undefined,
  JSON.stringify(qBestWarn.rateInfo.originScenarios.max));
var qMaxWarn = engine.caseQuoteScenario(S, fxWarnQ, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'max', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario max: rateInfo.warnings = [] aunque ninguna plataforma tenga 3 anuncios',
  Array.isArray(qMaxWarn.rateInfo.warnings) && qMaxWarn.rateInfo.warnings.length === 0,
  JSON.stringify(qMaxWarn.rateInfo.warnings));
check('caseQuoteScenario max PEN→COP (compra): originRate = mayor price de todos = 3.65',
  Math.abs(qMaxWarn.rateInfo.originRate - 3.65) < 1e-9);

console.log('\n[14f] T4/T5 — escenarios POR LADO (H3/H4): un lado con anuncio ejecutable y el otro sin ninguno');
/* Fixture asimétrico VES/COP (reproduce la captura de H3/H4): COP compra con
 * libro (15 anuncios a 3.498 ejecutables a 40 US$ eq + 5 a 3.520 que no lo son)
 * y VES venta con 20 anuncios cuyo min (1.500.000 Bs) queda por encima del
 * tramo superior de la escalera de «Mejor» (1.280 × 1.089 ≈ 1.393.920 Bs) →
 * adRateAt best del destino = null. Medias FX del snapshot: compra COP
 * 3.568,6246 y venta VES 1.070. */
var fxAsim = engine.buildFx({
  fixture: true,
  pairs: { COP: { compra: 3568.6246, venta: 3620 }, VES: { compra: 43000, venta: 1070 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
var adsCopAsim = [], adsVesAsim = [];
for (var ai = 0; ai < 20; ai++) {
  adsCopAsim.push(ai < 15
    ? { price: 3498, min: 5, max: 9000000, available: 5000, platform: 'binance' }
    : { price: 3520, min: 900000, max: 9000000, available: 5000, platform: 'bybit' }); // min 900.000 > 40×3.520 → no ejecutable
  adsVesAsim.push({ price: 1070 + ai, min: 1500000, max: 900000000, available: 100000, platform: ai % 2 ? 'binance' : 'bybit' });
}
fxAsim.pairs = { COP: { ads: adsCopAsim }, VES: { ads: adsVesAsim } };
var scAsim = engine.rateScenarios(S, fxAsim, ['VES', 'COP'], 'BA', 10, 'compra');
check('T4: best materializa el lado CON anuncio ejecutable (3.498) aunque el otro no tenga',
  scAsim.best.originRate === 3498, JSON.stringify(scAsim.best));
check('T4: best deja SIN tasa el lado sin anuncio ejecutable (destRate undefined, no se inventa)',
  scAsim.best.destRate === undefined, JSON.stringify(scAsim.best));
check('T4: best propaga originSource por lado y nada en el lado ausente',
  scAsim.best.originSource === 'ad_best_compra' && scAsim.best.destSource === undefined,
  JSON.stringify(scAsim.best));
check('T4: max por lado — el origen conserva el mayor del libro (3.520) y el destino el suyo (1.089)',
  scAsim.max.originRate === 3520 && scAsim.max.destRate === 1089, JSON.stringify(scAsim.max));
check('T4: min por lado — origen 3.498 y destino 1.070',
  scAsim.min.originRate === 3498 && scAsim.min.destRate === 1070, JSON.stringify(scAsim.min));
check('T4: average por lado — origen 3.503,5 (media de 20) y destino 1.079,5',
  Math.abs(scAsim.average.originRate - 3503.5) < 1e-9 && Math.abs(scAsim.average.destRate - 1079.5) < 1e-9 &&
  scAsim.average.originSource === 'ad_average_compra' && scAsim.average.destSource === 'ad_average_venta');

var qAsimBest = engine.caseQuoteScenario(S, fxAsim, {
  pair: ['VES', 'COP'], direction: 'BA', deposit: 100000,
  originMode: 'best', destMode: 'best', commissionPct: 0.08, terceroOn: false
});
check('T5: best/best → la compra usa la tasa del LIBRO (3.498), no la media FX (3.568,6246)',
  qAsimBest.rateInfo.originRate === 3498 && qAsimBest.rateInfo.originSource === 'ad_best_compra',
  String(qAsimBest.rateInfo.originRate) + ' · ' + qAsimBest.rateInfo.originSource);
check('T5: best/best → solo el lado caído usa la media: destSource media(VES/venta) y destRate 1.070',
  qAsimBest.rateInfo.destSource === 'media(VES/venta)' && qAsimBest.rateInfo.destRate === 1070,
  String(qAsimBest.rateInfo.destRate) + ' · ' + qAsimBest.rateInfo.destSource);
check('T5: applyRates usa la tasa buena del libro en el lado que sí existe (originSystemRate 3.498)',
  qAsimBest.rateInfo.originSystemRate === 3498, String(qAsimBest.rateInfo.originSystemRate));
check('T5: entrega VES 28.141,80 (compra 3.498 × venta 1.070, 8 %)',
  qAsimBest.delivered === 28141.8, String(qAsimBest.delivered));
var qAsimMax = engine.caseQuoteScenario(S, fxAsim, {
  pair: ['VES', 'COP'], direction: 'BA', deposit: 100000,
  originMode: 'max', destMode: 'best', commissionPct: 0.08, terceroOn: false
});
check('T5: originMode=max + destMode=best → NO se pierde el Máximo del origen (3.520)',
  qAsimMax.rateInfo.originRate === 3520 && qAsimMax.rateInfo.originSource === 'ad_max_compra',
  String(qAsimMax.rateInfo.originRate) + ' · ' + qAsimMax.rateInfo.originSource);
check('T5: max/best → el fallback a media es solo del destino (destSource media(VES/venta), destRate 1.070)',
  qAsimMax.rateInfo.destSource === 'media(VES/venta)' && qAsimMax.rateInfo.destRate === 1070);
check('T5: max/best entrega VES 27.965,91 (3.520 × 1.070, 8 %)',
  qAsimMax.delivered === 27965.91, String(qAsimMax.delivered));

// Espejo: el lado VÁLIDO es el destino (venta COP) y el que cae a la media es el origen.
var fxAsimEspejo = engine.buildFx({
  fixture: true,
  pairs: { VES: { compra: 43000, venta: 1070 }, COP: { compra: 3568.6246, venta: 3620 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
fxAsimEspejo.pairs = {
  VES: { ads: [{ price: 43000, min: 60000000, max: 900000000, available: 100000 }] }, // 1.280 × 43.000 = 55.040.000 < min → ningún tramo ejecuta
  COP: { ads: [
    { price: 3620, min: 5, max: 9000000, available: 5000 },
    { price: 3590, min: 5, max: 9000000, available: 5000 }
  ] }
};
var qAsimEspejo = engine.caseQuoteScenario(S, fxAsimEspejo, {
  pair: ['VES', 'COP'], direction: 'AB', deposit: 100000,
  originMode: 'best', destMode: 'best', commissionPct: 0.08, terceroOn: false
});
check('T5 espejo: origen sin anuncio → media(VES/compra) y el destino conserva el libro (best venta 3.590)',
  qAsimEspejo.rateInfo.originSource === 'media(VES/compra)' && qAsimEspejo.rateInfo.originRate === 43000 &&
  qAsimEspejo.rateInfo.destSource === 'ad_best_venta' && qAsimEspejo.rateInfo.destRate === 3590,
  JSON.stringify([qAsimEspejo.rateInfo.originSource, qAsimEspejo.rateInfo.destSource]));
check('T5 espejo: entrega COP 7.680,93 con la venta del libro (3.590), no la media',
  qAsimEspejo.delivered === 7680.93, String(qAsimEspejo.delivered));

console.log('\n[14g] B5 — «Mejor» evaluado con la escalera de referencias (P2), por lado');
check('B5: BEST_REF_LADDER = [40, 80, 160, 320, 640, 1280] US$',
  JSON.stringify(engine.BEST_REF_LADDER) === JSON.stringify([40, 80, 160, 320, 640, 1280]),
  JSON.stringify(engine.BEST_REF_LADDER));

// Libro tipo VES venta (precios ~1.090 Bs/US$, mins ≥ 105.000 Bs): ningún tramo
// por debajo de 320 tiene ejecutables —160 × 1.095 = 175.200 < min de todos— y a
// 320 entran los tres (320 × 1.085 = 347.200 ≥ 340.000 es el más ajustado).
var adsVesVenta320 = [
  { price: 1090, min: 330000, max: 4000000, available: 1000, platform: 'binance' },
  { price: 1085, min: 340000, max: 4000000, available: 900, platform: 'binance' },
  { price: 1095, min: 345000, max: 4000000, available: 1200, platform: 'bybit' }
];
var arVes320 = engine.adRateAt(FX, 'VES', 'venta', 100, 'best', adsVesVenta320);
check('B5 VES venta: best existe con refUsd = 320 (el primer tramo con anuncios ejecutables)',
  arVes320 != null && arVes320.refUsd === 320, JSON.stringify(arVes320));
check('B5 VES venta: tasa = MENOR precio ejecutable a 320 (1.085) y dentro de [1.085, 1.095] del lado',
  arVes320.rate === 1085 && arVes320.rate >= 1085 && arVes320.rate <= 1095, String(arVes320.rate));
check('B5 VES venta: source sigue siendo ad_best_venta y mode best (el tramo va en refUsd)',
  arVes320.source === 'ad_best_venta' && arVes320.mode === 'best' && arVes320.ad && arVes320.ad.price === 1085);

// Libro tipo COP compra con tickets desde 33.600 COP: el primer tramo (40) ya
// tiene ejecutables (40 × 4.000 = 160.000 ≥ 33.600) → best compra = MAYOR (4.010).
var adsCopCompra40 = [
  { price: 4000, min: 33600, max: 336000, available: 500, platform: 'binance' },
  { price: 4010, min: 33600, max: 336000, available: 500, platform: 'binance' }
];
var arCop40 = engine.adRateAt(FX, 'COP', 'compra', 100, 'best', adsCopCompra40);
check('B5 COP compra: refUsd = 40 (primer tramo con ejecutables) y mayor precio ejecutable 4.010',
  arCop40 != null && arCop40.refUsd === 40 && arCop40.rate === 4010, JSON.stringify(arCop40));

// Ningún tramo sirve: el min del libro supera el tramo superior (1.280 × 1.090 =
// 1.395.200 < 1.500.000) → best null (sin tasa: no se inventa una media aquí).
var adsSinTramo = [{ price: 1090, min: 1500000, max: 900000000, available: 100000, platform: 'binance' }];
check('B5 sin tramo: best = null cuando todos los min quedan por encima de 1.280 US$ eq',
  engine.adRateAt(FX, 'VES', 'venta', 100, 'best', adsSinTramo) === null);
check('B5 sin tramo: max/min/average NO cambian (siguen sin filtro de ticket)',
  engine.adRateAt(FX, 'VES', 'venta', 100, 'max', adsSinTramo).rate === 1090 &&
  engine.adRateAt(FX, 'VES', 'venta', 100, 'min', adsSinTramo).rate === 1090 &&
  engine.adRateAt(FX, 'VES', 'venta', 100, 'average', adsSinTramo).rate === 1090);
check('B5 sin tramo: libro vacío sigue cayendo a la media FX (no es el caso anterior)',
  engine.adRateAt(FX, 'VES', 'venta', 100, 'best', []).source === 'media(VES/venta)');

// Escalera POR LADO en la MISMA cotización: origen con libro fácil (ref 40) y
// destino difícil (venta COP desde 1.300.000 COP: 160 × 4.190 = 670.400 no
// alcanza, 320 × 4.190 = 1.340.800 sí) → ref 40 / ref 320.
var fxEscalera = engine.buildFx({
  fixture: true,
  pairs: { PEN: { compra: 3.5, venta: 3.7 }, COP: { compra: 4000, venta: 4200 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
fxEscalera.pairs = {
  PEN: { ads: adsCompraInline },
  COP: { ads: [{ price: 4190, min: 1300000, max: 90000000, available: 5000, platform: 'binance' }] }
};
var scEscalera = engine.rateScenarios(S, fxEscalera, ['PEN', 'COP'], 'AB', 100, 'compra');
check('B5 escalera por lado: originRefUsd 40 y destRefUsd 320 en la misma cotización',
  scEscalera.best.originRefUsd === 40 && scEscalera.best.destRefUsd === 320,
  JSON.stringify([scEscalera.best.originRefUsd, scEscalera.best.destRefUsd]));
check('B5 escalera por lado: compra 3.75 (mayor ejecutable a 40) y venta 4.190 (menor a 320)',
  scEscalera.best.originRate === 3.75 && scEscalera.best.destRate === 4190, JSON.stringify(scEscalera.best));
check('B5: max/min/average no llevan refUsd (solo BEST usa la escalera)',
  scEscalera.max.originRefUsd === undefined && scEscalera.min.destRefUsd === undefined &&
  scEscalera.average.originRefUsd === undefined && scEscalera.average.destRefUsd === undefined);

var qEscalera = engine.caseQuoteScenario(S, fxEscalera, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('B5 caseQuoteScenario: rateInfo.originRefUsd 40 y destRefUsd 320 (escalera por lado)',
  qEscalera.rateInfo.originRefUsd === 40 && qEscalera.rateInfo.destRefUsd === 320,
  JSON.stringify([qEscalera.rateInfo.originRefUsd, qEscalera.rateInfo.destRefUsd]));
check('B5 caseQuoteScenario: la forma actual del rateInfo no se rompe (source/adUsed/modos intactos)',
  qEscalera.rateInfo.originSource === 'ad_best_compra' && qEscalera.rateInfo.destSource === 'ad_best_venta' &&
  qEscalera.rateInfo.adUsed && qEscalera.rateInfo.adUsed.refUsd === 40 &&
  qEscalera.rateInfo.originRate === 3.75 && qEscalera.rateInfo.destRate === 4190, JSON.stringify(qEscalera.rateInfo.adUsed));
var qEscaleraMax = engine.caseQuoteScenario(S, fxEscalera, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'min', commissionPct: 0.05, terceroOn: false
});
check('B5 caseQuoteScenario: con max/min el rateInfo no expone refUsd',
  qEscaleraMax.rateInfo.originRefUsd === undefined && qEscaleraMax.rateInfo.destRefUsd === undefined);

// El tramo llega al movimiento registrado (auditoría del caso).
var stEscalera = engine.createInitialState();
var execEscalera = engine.executeCase(stEscalera, fxEscalera, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false,
  date: '2026-02-09', depositAccount: 'peru', deliverAccount: 'colombia'
});
check('B5 executeCase: meta.case.rateInfo lleva originRefUsd 40 y destRefUsd 320 del quote',
  execEscalera.ok === true &&
  execEscalera.movement.meta.case.rateInfo.originRefUsd === 40 &&
  execEscalera.movement.meta.case.rateInfo.destRefUsd === 320,
  JSON.stringify(execEscalera.movement && execEscalera.movement.meta.case.rateInfo));
var execEscaleraMax = engine.executeCase(engine.createInitialState(), fxEscalera, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'max', commissionPct: 0.05, terceroOn: false,
  date: '2026-02-09', depositAccount: 'peru', deliverAccount: 'colombia'
});
check('B5 executeCase: sin escalera el movimiento no inventa originRefUsd/destRefUsd',
  execEscaleraMax.movement.meta.case.rateInfo.originRefUsd === undefined &&
  execEscaleraMax.movement.meta.case.rateInfo.destRefUsd === undefined);

console.log('\n[15] caseQuoteScenario — tasas manuales (3e): factor de seguridad por lado');
// Manual origen 3.60 vs sistema (Máximo) 3.75 → factor = (3.75 − 3.60)/3.75 × 100 = 4 % (descuento)
var qMan = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'max', originManualRate: 3.6,
  commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario manual origen: ok', qMan.ok === true);
check('caseQuoteScenario manual origen: originRate = manual 3.60 (la manual manda)',
  Math.abs(qMan.rateInfo.originRate - 3.6) < 1e-9);
check('caseQuoteScenario manual origen: originSystemRate = 3.75 (tasa del sistema)',
  Math.abs(qMan.rateInfo.originSystemRate - 3.75) < 1e-9);
check('caseQuoteScenario manual origen: originSecurityFactor = 4 % ((sistema − manual)/sistema × 100)',
  Math.abs(qMan.rateInfo.originSecurityFactor - 4) < 1e-6);
check('caseQuoteScenario manual origen: originSource = manual y adUsed null',
  qMan.rateInfo.originSource === 'manual' && qMan.rateInfo.adUsed == null);
check('caseQuoteScenario manual origen: delivered = 112.152,78 (base manual 3.60 con sistema max/max 3.75/4250)',
  qMan.delivered === 112152.78, String(qMan.delivered));
check('caseQuoteScenario manual origen: destino sin manual → destManualRate null y factor null',
  qMan.rateInfo.destManualRate == null && qMan.rateInfo.destSecurityFactor == null && qMan.rateInfo.destSource === 'ad_max_venta');
// Manual destino mayor que el sistema (4250) → factor NEGATIVO (recargo), se muestra tal cual
var qManNeg = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', deposit: 100,
  originMode: 'max', destMode: 'max', destManualRate: 4260,
  commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario manual destino: destRate = 4260 (manual manda aunque recargue)',
  Math.abs(qManNeg.rateInfo.destRate - 4260) < 1e-9);
check('caseQuoteScenario manual destino: destSecurityFactor NEGATIVO ≈ −0.23529 % (recargo vs sistema 4250)',
  Math.abs(qManNeg.rateInfo.destSecurityFactor - ((4250 - 4260) / 4250 * 100)) < 1e-9, String(qManNeg.rateInfo.destSecurityFactor));
check('caseQuoteScenario manual destino: destSource = manual y delivered = 107.920,00',
  qManNeg.rateInfo.destSource === 'manual' && qManNeg.delivered === 107920, String(qManNeg.delivered));
// Manual en modo inverso también manda
var qManRev = engine.caseQuoteScenario(S, fxCopAds, {
  pair: ['PEN', 'COP'], direction: 'AB', originMode: 'max', destMode: 'max',
  originManualRate: 3.6, target: 100000, reversed: true,
  commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario manual inverso: ok y originRate = 3.60 (manual)',
  qManRev.ok === true && Math.abs(qManRev.rateInfo.originRate - 3.6) < 1e-9);
check('caseQuoteScenario manual inverso: revSecurityFactor = 4 %',
  Math.abs(qManRev.rateInfo.originSecurityFactor - 4) < 1e-6);

console.log('\n[15b] caseQuoteScenario con fixture congelado sin 2% (3e): los 2% ya no existen');
var Spen = engine.defaultSettings();
// PEN→VES 160 PEN, 5% com: SIN 2% → destRate = venta_VES 1087.9581 (antes ×0.98)
var qPenVes = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'best', destMode: 'best',
  commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario PEN→VES: ok', qPenVes.ok === true);
check('caseQuoteScenario PEN→VES: currencyIn PEN / currencyOut VES', qPenVes.currencyIn === 'PEN' && qPenVes.currencyOut === 'VES');
check('caseQuoteScenario PEN→VES: deposit 160 PEN', qPenVes.deposit === 160);
check('caseQuoteScenario PEN→VES: commission 5%, tercero 0 (off)', qPenVes.commission === 0.05 && qPenVes.commissionPct === 5 && qPenVes.tercero === 0);
check('caseQuoteScenario PEN→VES: originRate = 3.5845 (compra_PEN, sin 2%)',
  Math.abs(qPenVes.rateInfo.originRate - 3.5845) < 0.001);
check('caseQuoteScenario PEN→VES: destRate = 1087.9581 (venta_VES, SIN ×0,98)',
  Math.abs(qPenVes.rateInfo.destRate - 1087.9581) < 0.001);
check('caseQuoteScenario PEN→VES: grossUsd ≈ 44.6366', Math.abs(qPenVes.grossUsd - 160 / 3.5845) < 0.001);
check('caseQuoteScenario PEN→VES: delivered = 46.134,64', qPenVes.delivered === 46134.64, String(qPenVes.delivered));
check('caseQuoteScenario PEN→VES: profit ≈ 2.23', Math.abs(qPenVes.profitUsd - 2.23) < 0.01);
check('caseQuoteScenario PEN→VES: rateInfo.originScenarios/destScenarios con best',
  qPenVes.rateInfo.originScenarios && qPenVes.rateInfo.originScenarios.best && qPenVes.rateInfo.destScenarios && qPenVes.rateInfo.destScenarios.best);
check('caseQuoteScenario PEN→VES: rateInfo.effectiveRate/quotedRate/marketRate numéricos y desacoplados',
  typeof qPenVes.rateInfo.effectiveRate === 'number' && typeof qPenVes.rateInfo.quotedRate === 'number' &&
  Math.abs(qPenVes.rateInfo.effectiveRate - qPenVes.rateInfo.quotedRate) > 0.01 &&
  Math.abs(qPenVes.rateInfo.marketRate - 303.52) < 0.01);
check('caseQuoteScenario PEN→VES: sin 2% → sin safetyPct y sin цены de safety en scenario',
  qPenVes.rateInfo.safetyPct === undefined && qPenVes.scenario.vesSafetyPct === undefined);
check('caseQuoteScenario PEN→VES: sin manual → manual/factor null y source media(...)',
  qPenVes.rateInfo.originManualRate == null && qPenVes.rateInfo.originSecurityFactor == null &&
  qPenVes.rateInfo.destSource === 'media(VES/venta)');
// VES→PEN 10000: originRate = compra_VES 1098.2057 (sin ×1,02), destRate = venta_PEN 3.4462
var qVesPen = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'AB', deposit: 10000,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario VES→PEN: originRate = 1098.2057 (sin 2%)', Math.abs(qVesPen.rateInfo.originRate - 1098.2057) < 0.001);
check('caseQuoteScenario VES→PEN: destRate = 3.4462 (sin 2%)', Math.abs(qVesPen.rateInfo.destRate - 3.4462) < 0.001);
check('caseQuoteScenario VES→PEN: delivered = 29,81', qVesPen.delivered === 29.81, String(qVesPen.delivered));
// VES→COP 10000: destRate = venta_COP 3379.0956 sin 2%
var qVesCop = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'COP'], direction: 'AB', deposit: 10000,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario VES→COP: originRate = 1098.2057 y destRate = 3379.0956 (sin 2%, ambos lados)',
  Math.abs(qVesCop.rateInfo.originRate - 1098.2057) < 0.001 && Math.abs(qVesCop.rateInfo.destRate - 3379.0956) < 0.001);
check('caseQuoteScenario VES→COP: delivered = 29.230,78', qVesCop.delivered === 29230.78, String(qVesCop.delivered));
// COP→PEN (BA): 100.000 COP
var qNoVesBA = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['PEN', 'COP'], direction: 'BA', deposit: 100000,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario COP→PEN: originRate = 3522.9472 y destRate = 3.4462 (sin 2%)',
  Math.abs(qNoVesBA.rateInfo.originRate - 3522.9472) < 0.001 && Math.abs(qNoVesBA.rateInfo.destRate - 3.4462) < 0.001);

console.log('\n[15d] Reverse simétrico (PEN→VES inverso) sin 2%');
var qRev = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', target: 47771.43,
  originMode: 'best', destMode: 'best',
  commissionPct: 0.05, terceroOn: false, reversed: true
});
check('caseQuoteScenario reverse: ok/reversed/monedas', qRev.ok === true && qRev.reversed === true && qRev.currencyIn === 'PEN' && qRev.currencyOut === 'VES');
check('caseQuoteScenario reverse: delivered = target 47771.43', qRev.delivered === 47771.43);
var revGrossUsd = 47771.43 / 1087.9581 / 0.95;
var revDeposit = Math.round(revGrossUsd * 3.5845 * 100) / 100;
check('caseQuoteScenario reverse: deposit ≈ ' + revDeposit + ' PEN (destRate sin 2%)', Math.abs(qRev.deposit - revDeposit) < 0.5, String(qRev.deposit));
check('caseQuoteScenario reverse: profit > 0', qRev.profitUsd > 0);
check('caseQuoteScenario reverse: rateInfo.originScenarios', qRev.rateInfo.originScenarios && qRev.rateInfo.originScenarios.best);
check('caseQuoteScenario reverse: marketRate cross ≈ 303.52 (raw best scenario)', Math.abs(qRev.rateInfo.marketRate - 303.52) < 0.01);
check('caseQuoteScenario reverse: profitSafety = deposit × (marketRate − quotedRate)',
  Math.abs(qRev.rateInfo.profitSafety - (qRev.deposit * (qRev.rateInfo.marketRate - qRev.rateInfo.quotedRate))) < 0.01);
check('caseQuoteScenario reverse: effectiveRate = delivered / deposit calculado',
  Math.abs(qRev.rateInfo.effectiveRate - (qRev.delivered / qRev.deposit)) < 0.01);
// reverse+ads: bootstrap media FX → primera/segunda pasada; BEST en el tramo 40 US$ eq hace
// ejecutable el ad (40×3.5845 = 143.38 ≥ min 100) incluso en la primera pasada.
var fxAd = engine.buildFx({
  fixture: true,
  pairs: { VES: { compra: 1098.2057, venta: 1087.9581 }, PEN: { compra: 3.5845, venta: 3.4462 } },
  eurRef: { fixture: true, source: 'frankfurter', usdToEur: 0.9 }
});
fxAd.pairs = { PEN: { ads: [{ price: 3.5845, min: 100, max: 5000, available: 100 }] }, VES: { ads: [] } };
var qRevAd = engine.caseQuoteScenario(Spen, fxAd, {
  pair: ['VES', 'PEN'], direction: 'BA',
  originMode: 'best', destMode: 'best',
  commissionPct: 0.05, terceroOn: false, reversed: true,
  target: 47771.43
});
check('caseQuoteScenario reverse+ads: ok === true', qRevAd.ok === true);
check('caseQuoteScenario reverse+ads: rateInfo.adUsed.ad.price === 3.5845 (BEST con el tramo 40 US$ eq, refUsd 40)',
  qRevAd.rateInfo.adUsed != null && qRevAd.rateInfo.adUsed.ad.price === 3.5845);
check('caseQuoteScenario reverse+ads: deposit ≈ 165,68 PEN', Math.abs(qRevAd.deposit - 165.68) < 0.5, String(qRevAd.deposit));
check('caseQuoteScenario reverse+ads: effectiveRate = delivered/deposit',
  Math.abs(qRevAd.rateInfo.effectiveRate - (qRevAd.delivered / qRevAd.deposit)) < 0.01);

console.log('\n[15e] Tercero on (25%)');
var qTerc = engine.caseQuoteScenario(Spen, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: true
});
check('caseQuoteScenario terceroOn: tercero > 0', qTerc.tercero > 0);
check('caseQuoteScenario terceroOn: neto = profit − diezmo − tercero',
  Math.abs(qTerc.neto - (qTerc.profitUsd - qTerc.diezmo - qTerc.tercero)) < 0.01);
check('caseQuoteScenario terceroOn: profitSafety = deposit × (market − quoted)',
  Math.abs(qTerc.rateInfo.profitSafety - (160 * (qTerc.rateInfo.marketRate - qTerc.rateInfo.quotedRate))) < 0.01);

console.log('\n[15f] B4: terceroOn false/true en las 3 ramas de caseQuoteScenario y en caseQuote');
/* PEN→VES 3.700 PEN @7% best/best: base 74. Con la casilla marcada
 * tercero = round2(74 × 0,25) = 18,5 → diezmo round3(55,5 × 0,1) = 5,55 →
 * neto 49,95; con la casilla desmarcada tercero 0 → diezmo round3(7,4) y
 * neto 66,6 (el 25 % desaparece, la cascada NO se inventa). */
var b4Base = { pair: ['VES', 'PEN'], direction: 'BA', originMode: 'best', destMode: 'best', commissionPct: 0.07 };
var b4FwdOn = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { deposit: 3700, terceroOn: true }));
var b4FwdOff = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { deposit: 3700, terceroOn: false }));
check('B4 forward terceroOn:true → tercero 18,5 / diezmo 5,55 / neto 49,95 (base 74)',
  b4FwdOn.base === 74 && b4FwdOn.tercero === 18.5 && b4FwdOn.diezmo === 5.55 && b4FwdOn.neto === 49.95,
  JSON.stringify({ base: b4FwdOn.base, tercero: b4FwdOn.tercero, diezmo: b4FwdOn.diezmo, neto: b4FwdOn.neto }));
check('B4 forward terceroOn:false → tercero 0 / diezmo 7,4 / neto 66,6 (base 74)',
  b4FwdOff.base === 74 && b4FwdOff.tercero === 0 && b4FwdOff.diezmo === 7.4 && b4FwdOff.neto === 66.6,
  JSON.stringify({ base: b4FwdOff.base, tercero: b4FwdOff.tercero, diezmo: b4FwdOff.diezmo, neto: b4FwdOff.neto }));
check('B4 forward off: diezmo = round3(base × 0,10) y neto = round3(profit − diezmo) exactos',
  b4FwdOff.diezmo === Math.round(b4FwdOff.base * 0.1 * 1000) / 1000 &&
  b4FwdOff.neto === Math.round((b4FwdOff.profitUsd - b4FwdOff.diezmo) * 1000) / 1000);
var b4RevOn = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { target: 1081457.14, reversed: true, terceroOn: true }));
var b4RevOff = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { target: 1081457.14, reversed: true, terceroOn: false }));
check('B4 inverso terceroOn:true → tercero 18,5 / diezmo 5,55 / neto 49,95',
  b4RevOn.base === 74 && b4RevOn.tercero === 18.5 && b4RevOn.diezmo === 5.55 && b4RevOn.neto === 49.95,
  JSON.stringify({ base: b4RevOn.base, tercero: b4RevOn.tercero, diezmo: b4RevOn.diezmo, neto: b4RevOn.neto }));
check('B4 inverso terceroOn:false → tercero 0 / diezmo 7,4 / neto 66,6',
  b4RevOff.base === 74 && b4RevOff.tercero === 0 && b4RevOff.diezmo === 7.4 && b4RevOff.neto === 66.6,
  JSON.stringify({ base: b4RevOff.base, tercero: b4RevOff.tercero, diezmo: b4RevOff.diezmo, neto: b4RevOff.neto }));
var b4FijoOn = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { deposit: 3700, deliveredFixed: 1080000, terceroOn: true }));
var b4FijoOff = engine.caseQuoteScenario(S, FX, Object.assign({}, b4Base, { deposit: 3700, deliveredFixed: 1080000, terceroOn: false }));
check('B4 deliveredFixed terceroOn:true → base 75,32, tercero 18,83, diezmo 5,649, neto 50,841',
  b4FijoOn.base === 75.32 && b4FijoOn.tercero === 18.83 && b4FijoOn.diezmo === 5.649 && b4FijoOn.neto === 50.841,
  JSON.stringify({ base: b4FijoOn.base, tercero: b4FijoOn.tercero, diezmo: b4FijoOn.diezmo, neto: b4FijoOn.neto }));
check('B4 deliveredFixed terceroOn:false → tercero 0, diezmo 7,532, neto 67,788',
  b4FijoOff.base === 75.32 && b4FijoOff.tercero === 0 && b4FijoOff.diezmo === 7.532 && b4FijoOff.neto === 67.788,
  JSON.stringify({ base: b4FijoOff.base, tercero: b4FijoOff.tercero, diezmo: b4FijoOff.diezmo, neto: b4FijoOff.neto }));
check('B4 deliveredFixed: los importes fijados no cambian con la casilla (3.700 / 1.080.000)',
  b4FijoOn.deposit === 3700 && b4FijoOff.deposit === 3700 &&
  b4FijoOn.delivered === 1080000 && b4FijoOff.delivered === 1080000);
// caseQuote (Zelle USD/USD 320→305, base 15 y raw crudo 15).
var b4ZOn = engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305, terceroOn: true });
var b4ZOff = engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305, terceroOn: false });
check('B4 Zelle terceroOn:true → tercero 3,75 / diezmo 1,125 / neto 10,125 y raw 3,75 / 1,125',
  b4ZOn.tercero === 3.75 && b4ZOn.diezmo === 1.125 && b4ZOn.neto === 10.125 &&
  Math.abs(b4ZOn.raw.tercero - 3.75) < 1e-9 && Math.abs(b4ZOn.raw.diezmo - 1.125) < 1e-9,
  JSON.stringify({ tercero: b4ZOn.tercero, diezmo: b4ZOn.diezmo, neto: b4ZOn.neto, raw: b4ZOn.raw }));
check('B4 Zelle terceroOn:false → tercero 0 / diezmo 1,5 / neto 13,5 y raw.tercero 0 / raw.diezmo 1,5',
  b4ZOff.tercero === 0 && b4ZOff.diezmo === 1.5 && b4ZOff.neto === 13.5 &&
  b4ZOff.raw.tercero === 0 && Math.abs(b4ZOff.raw.diezmo - 1.5) < 1e-9,
  JSON.stringify({ tercero: b4ZOff.tercero, diezmo: b4ZOff.diezmo, neto: b4ZOff.neto, raw: b4ZOff.raw }));
// caseQuote (par fiat PEN→VES 3.700).
var b4POn = engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 3700, terceroOn: true });
var b4POff = engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 3700, terceroOn: false });
check('B4 par fiat terceroOn:true → tercero 18,5 / diezmo 5,55 / neto 49,95 y raw.tercero ≈ 18,5',
  b4POn.base === 74 && b4POn.tercero === 18.5 && b4POn.diezmo === 5.55 && b4POn.neto === 49.95 &&
  Math.abs(b4POn.raw.tercero - 18.5) < 0.01,
  JSON.stringify({ base: b4POn.base, tercero: b4POn.tercero, diezmo: b4POn.diezmo, neto: b4POn.neto, raw: b4POn.raw }));
check('B4 par fiat terceroOn:false → tercero 0 / diezmo 7,4 / neto 66,6 y raw.tercero 0 (raw.diezmo sí se calcula)',
  b4POff.base === 74 && b4POff.tercero === 0 && b4POff.diezmo === 7.4 && b4POff.neto === 66.6 &&
  b4POff.raw.tercero === 0 && b4POff.raw.diezmo > 0,
  JSON.stringify({ base: b4POff.base, tercero: b4POff.tercero, diezmo: b4POff.diezmo, neto: b4POff.neto, raw: b4POff.raw }));
// Compatibilidad hacia atrás: sin `terceroOn` el motor sigue aplicando el 25 %.
var b4ZDefault = engine.caseQuote(S, FX, { pair: ['USD', 'USD'], deposit: 320, deliveredOverride: 305 });
var b4PDefault = engine.caseQuote(S, FX, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 3700 });
check('B4 compat: caseQuote sin terceroOn = tercero activo (Zelle y par fiat)',
  b4ZDefault.tercero === 3.75 && b4ZDefault.neto === 10.125 &&
  b4PDefault.tercero === 18.5 && b4PDefault.neto === 49.95,
  JSON.stringify({ zelle: [b4ZDefault.tercero, b4ZDefault.neto], par: [b4PDefault.tercero, b4PDefault.neto] }));

console.log('\n[16] caseQuoteScenario con modo average/min/max');
var qAvg = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'average', destMode: 'average', commissionPct: 0.05, terceroOn: false
});
check('caseQuoteScenario average: ok y originMode = average', qAvg.ok === true && qAvg.scenario.originMode === 'average');
var qBest = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'best', destMode: 'best', commissionPct: 0.05, terceroOn: false
});
var qMax = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'max', destMode: 'max', commissionPct: 0.05, terceroOn: false
});
// Sin ads, best ≈ average ≈ min ≈ max (todas media FX)
check('caseQuoteScenario: sin ads, best ≈ average ≈ max',
  Math.abs(qBest.delivered - qAvg.delivered) < 0.01 && Math.abs(qAvg.delivered - qMax.delivered) < 0.01);
check('caseQuoteScenario average sin ads: rateInfo source media(...) y adsCount 0',
  qAvg.rateInfo.originSource === 'media(PEN/compra)' && qAvg.rateInfo.destSource === 'media(VES/venta)' &&
  qAvg.rateInfo.originAdsCount === 0 && qAvg.rateInfo.destAdsCount === 0 && qAvg.rateInfo.adUsed == null);

console.log('\n[16b] caseQuoteScenario: error cases');
check('caseQuoteScenario: par inválido', engine.caseQuoteScenario(Spen, FX, { pair: null }).ok === false);
check('caseQuoteScenario: origen === destino', engine.caseQuoteScenario(Spen, FX, { pair: ['VES', 'VES'], deposit: 100 }).ok === false);
check('caseQuoteScenario: monto 0 rechazado', engine.caseQuoteScenario(Spen, FX, { pair: ['VES', 'PEN'], deposit: 0, useActualAmount: true, direction: 'AB' }).ok === false);
// P2-1: commissionPct=0 debe resultar commission=0
var qZeroComm = engine.caseQuoteScenario(Spen, FXreal, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 160,
  originMode: 'best', destMode: 'best', commissionPct: 0, terceroOn: false
});
check('caseQuoteScenario: commissionPct=0 -> commission=0', qZeroComm.ok === true && qZeroComm.commission === 0 && qZeroComm.commissionPct === 0);
check('caseQuoteScenario: commissionPct=0 -> delivered = round2(grossUsd * rateDest)',
  qZeroComm.delivered === Math.round(qZeroComm.grossUsd * qZeroComm.rateInfo.destRate * 100) / 100);

console.log('\n[17] executeCase: registra el MISMO quote del escenario (modos/iliteral/manual en meta)');
var stSc = engine.createInitialState();
var execSc = engine.executeCase(stSc, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  originMode: 'best', destMode: 'best', commissionPct: 0.07,
  date: '2026-02-07', depositAccount: 'peru', deliverAccount: 'efectivo-ves'
});
check('executeCase escenario: ok y movimiento operation', execSc.ok === true && execSc.movement.type === 'operation');
check('executeCase escenario: quote.kind scenario con mismo desglose que caseQuoteScenario',
  execSc.quote.kind === 'scenario' && execSc.quote.commission === 0.07 && execSc.quote.scenario.destMode === 'best');
check('executeCase escenario: in PEN 100, out VES = delivered del quote en cuentas',
  execSc.movement.in.currency === 'PEN' && execSc.movement.in.amount === 100 &&
  execSc.movement.out.currency === 'VES' && execSc.movement.out.amount === execSc.quote.delivered &&
  execSc.movement.in.account === 'peru' && execSc.movement.out.account === 'efectivo-ves');
check('executeCase escenario: rateAt = tasas del escenario (compra origen 3.5 / venta destino 1100 sin 2%)',
  Math.abs(execSc.movement.in.rateAt - FX.unitsPerUsdCompra.PEN) < 1e-9 &&
  Math.abs(execSc.movement.out.rateAt - FX.unitsPerUsdVenta.VES) < 1e-9);
var scMeta = execSc.movement.meta.case;
check('executeCase escenario: meta guarda commissionPct/modos/effectiveRate',
  scMeta.commissionPct === 7 && scMeta.originMode === 'best' && scMeta.destMode === 'best' &&
  scMeta.effectiveRate === execSc.quote.rateInfo.effectiveRate, JSON.stringify(scMeta));
check('executeCase escenario: meta guarda rateInfo (originRate 3.5 / destRate 1100, quoted/market, source media(...))',
  scMeta.rateInfo && Math.abs(scMeta.rateInfo.originRate - 3.5) < 1e-9 &&
  Math.abs(scMeta.rateInfo.destRate - 1100) < 1e-9 &&
  scMeta.rateInfo.quotedRate != null && scMeta.rateInfo.marketRate != null &&
  scMeta.rateInfo.destSource === 'media(VES/venta)');
check('executeCase escenario: desglose fiscal en meta', scMeta.base > 0 && scMeta.diezmo === Math.round((scMeta.base - scMeta.tercero) * 0.1 * 100) / 100);
near('saldo Perú tras escenario: +100 PEN', engine.accountBalance(stSc, 'peru').native, 100, 0.01);
check('cadena válida tras executeCase escenario', engine.verifyChain(stSc.movements));
check('executeCase sin originMode/destMode sigue con caseQuote legacy (kind pair)',
  engine.executeCase(engine.createInitialState(), FX, { pair: ['VES', 'PEN'], direction: 'BA', deposit: 100, date: '2026-02-07', depositAccount: 'peru', deliverAccount: 'efectivo-ves' }).quote.kind === 'pair');

// 3e: executeCase con tasa manual → meta guarda manual/factor/source y rateAt = manual
var stScM = engine.createInitialState();
var execM = engine.executeCase(stScM, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  originMode: 'best', destMode: 'best', destManualRate: 1075, commissionPct: 0.07,
  date: '2026-02-08', depositAccount: 'peru', deliverAccount: 'efectivo-ves'
});
check('executeCase manual: out = 28.564,29 (base manual 1075)', Math.abs(execM.movement.out.amount - 28564.29) < 0.005, String(execM.movement.out.amount));
check('executeCase manual: rateAt out = 1075 (la manual manda en la valoración)',
  Math.abs(execM.movement.out.rateAt - 1075) < 1e-9);
check('executeCase manual: meta guarda destManualRate 1075, destSecurityFactor ≈ 2.2727 % y destSource manual',
  execM.movement.meta.case.destManualRate === 1075 &&
  Math.abs(execM.movement.meta.case.rateInfo.destSecurityFactor - ((1100 - 1075) / 1100 * 100)) < 1e-9 &&
  execM.movement.meta.case.rateInfo.destSource === 'manual', JSON.stringify(execM.movement.meta.case.rateInfo));
check('executeCase manual: meta guarda originManualRate null y originSecurityFactor null',
  execM.movement.meta.case.originManualRate == null && execM.movement.meta.case.rateInfo.originSecurityFactor == null);
check('executeCase manual: sistema preservado (destSystemRate 1100) para auditoría',
  Math.abs(execM.movement.meta.case.rateInfo.destSystemRate - 1100) < 1e-9);

// P1 comisión default 7 % / 8 % COP (vals del fixture, sin 2%).
var qComm7 = engine.caseQuoteScenario(engine.defaultSettings(), FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  originMode: 'best', destMode: 'best'
});
check('caseQuoteScenario sin commissionPct: comisión default 7 % (PEN)', qComm7.commission === 0.07 && qComm7.commissionPct === 7);
check('P1 sin 2%: best PEN→VES venta 1100 → 29.228,57', Math.abs(qComm7.rateInfo.destRate - 1100) < 1e-9 && qComm7.delivered === 29228.57, String(qComm7.delivered));
var qComm8 = engine.caseQuoteScenario(engine.defaultSettings(), FX, {
  pair: ['VES', 'COP'], direction: 'BA', deposit: 100,
  originMode: 'best', destMode: 'best'
});
check('caseQuoteScenario sin commissionPct: comisión default 8 % (COP)', qComm8.commission === 0.08 && qComm8.commissionPct === 8);
var execDef = engine.executeCase(engine.createInitialState(), FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  originMode: 'best', destMode: 'best',
  date: '2026-02-07', depositAccount: 'peru', deliverAccount: 'efectivo-ves'
});
check('executeCase escenario sin commissionPct: comisión default 7 % en el movimiento',
  execDef.ok && execDef.movement.meta.case.commissionPct === 7);


console.log('\n[18] executeCase: deliverAccount omitido/null = externo (nunca hereda la cuenta del depósito)');
const stNoDeliver = engine.createInitialState();
const execNoDeliver = engine.executeCase(stNoDeliver, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  date: '2026-02-09', depositAccount: 'peru'
});
check('executeCase sin deliverAccount: ok y out.account === null (externo)',
  execNoDeliver.ok === true && execNoDeliver.movement.out.account === null,
  JSON.stringify(execNoDeliver.movement && execNoDeliver.movement.out));
check('executeCase sin deliverAccount: la entrada sigue en la cuenta del depósito (peru)',
  execNoDeliver.movement.in.account === 'peru');
const alertasNoDeliver = engine.alertasMovimientos(stNoDeliver);
check('sin deliverAccount: alertasMovimientos reporta sinCuenta lado salida',
  alertasNoDeliver.sinCuenta.length === 1 && alertasNoDeliver.sinCuenta[0].seq === 1 &&
  alertasNoDeliver.sinCuenta[0].lado === 'salida',
  JSON.stringify(alertasNoDeliver.sinCuenta));
const stNullDeliver = engine.createInitialState();
const execNullDeliver = engine.executeCase(stNullDeliver, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  date: '2026-02-09', depositAccount: 'peru', deliverAccount: null
});
check('executeCase con deliverAccount null: out.account === null', execNullDeliver.ok === true && execNullDeliver.movement.out.account === null);
const stExplicitDeliver = engine.createInitialState();
const execExplicitDeliver = engine.executeCase(stExplicitDeliver, FX, {
  pair: ['VES', 'PEN'], direction: 'BA', deposit: 100,
  date: '2026-02-09', depositAccount: 'peru', deliverAccount: 'efectivo-ves'
});
check('executeCase con deliverAccount explícito: out.account = efectivo-ves y sin alertas sinCuenta',
  execExplicitDeliver.ok === true && execExplicitDeliver.movement.out.account === 'efectivo-ves' &&
  engine.alertasMovimientos(stExplicitDeliver).sinCuenta.length === 0);

console.log('\n[19] Import/export: integridad estricta (integrity sha256) y validación de forma');
const stImp = engine.createInitialState();
engine.appendMovement(stImp, {
  date: '2026-02-03', type: 'contribution',
  in: { account: 'zelle', currency: 'USD', amount: 100, rateAt: 1 }, note: 'aporte'
});
engine.closePeriod(stImp, '2026-01', FX);
const dumpImp = engine.exportState(stImp);
const cloneDump = function () { return JSON.parse(JSON.stringify(dumpImp)); };
check('exportState incluye integrity {algo:sha256, value:64 hex}',
  dumpImp.integrity && dumpImp.integrity.algo === 'sha256' &&
  /^[0-9a-f]{64}$/.test(dumpImp.integrity.value), JSON.stringify(dumpImp.integrity));
check('integrity.value = sha256(canonicalJson({settings, accounts, movements, periods}))',
  dumpImp.integrity.value === engine.sha256Hex(engine.canonicalJson({
    settings: dumpImp.settings, accounts: dumpImp.accounts,
    movements: dumpImp.movements, periods: dumpImp.periods
  })));
const impOk = engine.importState(cloneDump());
check('import de un export nuevo (con integrity) OK',
  impOk.movements.length === 1 && impOk.accounts.length === 16 &&
  !!(impOk.periods['2026-01'] && impOk.periods['2026-01'].closedAt) &&
  impOk.settings.commissionDefault === 0.07);

// Manipular un movimiento: primero la cadena, con el mensaje exacto de siempre.
const tMov = cloneDump();
tMov.movements[0].in.amount = 999999;
throws(() => engine.importState(tMov),
  /^Cadena de hashes inválida: el respaldo fue alterado\.$/,
  'tamper de amount de movimiento → error exacto de cadena (antes que integridad)');

// Manipular con forma válida los campos que cubre integrity: rechazo por integridad.
const tAcc = cloneDump();
tAcc.accounts[0].name = 'Zelle Alterada';
throws(() => engine.importState(tAcc),
  /^Integridad del respaldo inválida: el respaldo fue alterado\.$/,
  'tamper de accounts (name válido) → rechazo por integridad');
const tSet = cloneDump();
tSet.settings.commissionDefault = 0.09;
throws(() => engine.importState(tSet),
  /^Integridad del respaldo inválida: el respaldo fue alterado\.$/,
  'tamper de settings (commissionDefault válido) → rechazo por integridad');
const tPer = cloneDump();
tPer.periods['2026-01'].closedAt = '2026-02-01T00:00:00.000Z';
throws(() => engine.importState(tPer),
  /^Integridad del respaldo inválida: el respaldo fue alterado\.$/,
  'tamper de periods (closedAt válido) → rechazo por integridad');

// Forma inválida: error de forma (aunque el respaldo traiga integrity).
const tPerKey = cloneDump();
tPerKey.periods['2026-13'] = {};
throws(() => engine.importState(tPerKey),
  /^Periodos inválidos en el respaldo\.$/,
  'periods con clave inválida (2026-13) → Periodos inválidos');
const tPerArr = cloneDump();
tPerArr.periods = [];
throws(() => engine.importState(tPerArr),
  /^Periodos inválidos en el respaldo\.$/,
  'periods array → Periodos inválidos');
const tAccEmpty = cloneDump();
tAccEmpty.accounts = [];
throws(() => engine.importState(tAccEmpty),
  /^Cuentas inválidas en el respaldo\.$/,
  'accounts vacío → Cuentas inválidas');
const tAccDup = cloneDump();
tAccDup.accounts.push(JSON.parse(JSON.stringify(tAccDup.accounts[0])));
throws(() => engine.importState(tAccDup),
  /^Cuentas inválidas en el respaldo\.$/,
  'accounts con id duplicado → Cuentas inválidas');
const tAccCur = cloneDump();
tAccCur.accounts[0].currency = 'XXX';
throws(() => engine.importState(tAccCur),
  /^Cuentas inválidas en el respaldo\.$/,
  'accounts con moneda inválida → Cuentas inválidas');
const tSetArr = cloneDump();
tSetArr.settings = [];
throws(() => engine.importState(tSetArr),
  /^Respaldo inválido: settings inválidos\.$/,
  'settings array → settings inválidos');
const tIntBad = cloneDump();
tIntBad.integrity = { algo: 'md5', value: dumpImp.integrity.value };
throws(() => engine.importState(tIntBad),
  /^Respaldo inválido: integridad mal formada\.$/,
  'integrity con algo distinto de sha256 → integridad mal formada');
const tIntSinValue = cloneDump();
tIntSinValue.integrity = { algo: 'sha256' };
throws(() => engine.importState(tIntSinValue),
  /^Respaldo inválido: integridad mal formada\.$/,
  'integrity sin value string → integridad mal formada');

// Compatibilidad: respaldo antiguo SIN integrity sigue entrando si pasa forma y cadena.
const oldDump = cloneDump();
delete oldDump.integrity;
const impOld = engine.importState(oldDump);
check('respaldo antiguo sin integrity válido → OK (compatibilidad)',
  impOld.movements.length === 1 && !!(impOld.periods['2026-01'] && impOld.periods['2026-01'].closedAt));

// settings parciales: merge con defaults (como load), nunca claves undefined.
const oldSet = cloneDump();
delete oldSet.integrity;
oldSet.settings = { commissionDefault: 0.09 };
const impOldSet = engine.importState(oldSet);
check('settings parciales sin integrity: merge con defaults (commissionCop 0.08, diezmo 0.10, tercero 0.25, pairs)',
  impOldSet.settings.commissionDefault === 0.09 && impOldSet.settings.commissionCop === 0.08 &&
  impOldSet.settings.diezmo === 0.10 && impOldSet.settings.tercero === 0.25 &&
  Array.isArray(impOldSet.settings.pairs) && impOldSet.settings.pairs.length > 0 &&
  Array.isArray(impOldSet.settings.customPairs));
const oldNoSet = cloneDump();
delete oldNoSet.integrity;
oldNoSet.settings = null;
const impNoSet = engine.importState(oldNoSet);
check('settings null: defaultSettings()', impNoSet.settings.commissionDefault === 0.07 && impNoSet.settings.zelleMargin === 0.07);
const oldNoAcc = cloneDump();
delete oldNoAcc.integrity;
oldNoAcc.accounts = null;
const impNoAcc = engine.importState(oldNoAcc);
check('accounts null: copia profunda de INITIAL_ACCOUNTS (16 cuentas)',
  impNoAcc.accounts.length === 16 && impNoAcc.accounts[0].id === 'zelle');
impNoAcc.accounts[0].name = 'Mutada';
check('accounts null: la copia no comparte referencias con INITIAL_ACCOUNTS',
  engine.INITIAL_ACCOUNTS[0].name === 'Zelle');
const oldManifest = cloneDump();
delete oldManifest.integrity;
oldManifest.manifest = { basura: true };
const impManifest = engine.importState(oldManifest);
check('payload.manifest se ignora (no viaja al estado importado)',
  impManifest.manifest === undefined && Object.keys(impManifest).sort().join(',') === 'accounts,movements,periods,settings');

console.log('\n===== ENGINE: ' + (checks - failures) + '/' + checks + ' pruebas OK, ' + failures + ' fallidas =====');
process.exit(failures ? 1 : 0);
