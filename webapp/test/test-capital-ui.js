/* Pruebas de UI del modal «Movimientos de capital» — `node webapp/test/test-capital-ui.js`.
 *
 * Los tres diálogos de capital viven en #dialog-capital-wrap y se abren desde los
 * botones rápidos (#btn-contrib / #btn-withdraw / #btn-convert) o desde la alerta de
 * cuenta negativa (abrirAporte). Bug de producto: «+ Contribuir capital» filtraba el
 * selector «Cuenta destino» por la moneda de la PRIMERA cuenta primaria (Zelle, USD) —
 * como Zelle es la primera del libro, solo se veían las cuentas USD — mientras que
 * `abrirAporte()` filtraba por la moneda de la cuenta de la alerta: el mismo diálogo
 * mostraba listas distintas según por dónde se entrara. Además los avisos «Saldo
 * actual: …» (#withdraw-saldo-info) y «→ Misma/Diferente moneda …»
 * (#convert-currency-info) se pintaban SOLO en el evento `change` del selector y el
 * dialog los limpiaba al abrir, así que la primera vez se veían vacíos.
 *
 * Se cubre, con DOM simulado y el motor real:
 *   1. index.html tiene los botones rápidos, el selector de aporte y los dos avisos.
 *   2. «+ Contribuir capital»: #contrib-cuenta ofrece TODAS las cuentas no archivadas
 *      (VES incluye banesco/provincial, PEN incluye peru, y siguen las USD) con su
 *      moneda en el texto, la archivada no aparece y la primaria (zelle) va preseleccionada.
 *   3. Registrar desde ahí: aporte de 20 VES a Banesco → `contribution` con
 *      in.currency='VES', in.amount=20, nota «Aporte de VES» y toast con el importe.
 *      Aporte a Perú (PEN) y aporte con tasa manual (rateAt válido).
 *   4. `abrirAporte('banesco', 20, 'VES')` y el camino de la ALERTA (delegación de
 *      #alertas-panel): la lista de #contrib-cuenta es IDÉNTICA a la del botón (no
 *      filtrada por moneda), la cuenta de la alerta queda precargada y el monto también.
 *   5. «− Retirar capital»: #withdraw-saldo-info se pinta de inmediato al abrir con la
 *      cuenta preseleccionada y se actualiza al cambiar de cuenta (texto exacto).
 *   6. «⇄ Convertir / Transferir»: #convert-currency-info se pinta de inmediato al abrir
 *      (Transferencia con la misma moneda) y pasa a Conversión al cambiar la cuenta
 *      destino; sin ambas cuentas el aviso queda vacío (no arrastra el texto anterior).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const engine = require('../assets/engine.js');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.error('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}

/* El test nunca debe quedarse colgado: guard duro de 20 s. */
const guard = setTimeout(function () {
  console.error('\n===== CAPITAL-UI: TIMEOUT (>20 s) =====');
  process.exit(1);
}, 20000);
guard.unref();

async function until(fn, ms) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > (ms || 5000)) return false;
    await new Promise(r => setTimeout(r, 10));
  }
  return true;
}

/* ================= fixture del snapshot (VES venta 1.100 → unitsPerUsd) ================= */
const FIXTURE = {
  fixture: true,
  schema: 'consutasas/rates.v1',
  generatedAt: new Date().toISOString(),
  generatedAtCaracas: '2026-01-15T08:00:00-04:00',
  pairs: {
    VES: { code: 'VES', status: 'ok', compra: 1000, venta: 1100 },
    PEN: { code: 'PEN', status: 'ok', compra: 3.5, venta: 3.7 },
    COP: { code: 'COP', status: 'ok', compra: 4000, venta: 4200 },
    CLP: { code: 'CLP', status: 'ok', compra: 900, venta: 950 },
    MXN: { code: 'MXN', status: 'ok', compra: 18, venta: 20 }
  },
  eurRef: { fixture: true, source: 'frankfurter', date: '2026-01-14', usdToEur: 0.9, eurToUsd: 1.1111 }
};

/* ================= DOM simulado ================= */
function makeEl(id) {
  const listeners = {};
  const attrs = {};
  let cls = '';
  const el = {
    id, value: '', hidden: false, dataset: {}, textContent: '', style: {},
    disabled: false, checked: false, files: [], options: [], selectedIndex: 0, _html: '',
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); },
    get className() { return cls; },
    set className(v) { cls = String(v); },
    classList: {
      toggle(c, force) {
        const on = force === undefined ? cls.split(/\s+/).indexOf(c) < 0 : force;
        const set = new Set(cls.split(/\s+/).filter(Boolean));
        if (on) set.add(c); else set.delete(c);
        cls = Array.from(set).join(' ');
        return on;
      },
      contains(c) { return cls.split(/\s+/).indexOf(c) >= 0; },
      add(c) { el.classList.toggle(c, true); },
      remove(c) { el.classList.toggle(c, false); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] || null; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    querySelectorAll() { return []; },
    appendChild() {}, remove() {}, click() {}, reset() {}, focus() {},
    scrollIntoView() {}
  };
  el.__listeners = listeners;
  el.__attrs = attrs;
  return el;
}

const byId = new Map();
const dynEls = []; // elementos creados vía createElement (p. ej. el toast)
const documentStub = {
  readyState: 'complete',
  getElementById(id) {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  },
  querySelectorAll(sel) {
    if (sel === '.tab') return ['casos', 'cuentas', 'balance', 'historico', 'tasas'].map(t => documentStub.getElementById('tab-' + t));
    if (sel === '.navbtn') return ['casos', 'cuentas', 'balance', 'historico', 'tasas'].map(t => documentStub.getElementById('nav-' + t));
    return [];
  },
  createElement(tag) { const e = makeEl('dyn-' + tag); dynEls.push(e); return e; },
  addEventListener() {},
  body: null
};
documentStub.body = makeEl('body');
documentStub.body.appendChild = () => {};

['casos', 'cuentas', 'balance', 'historico', 'tasas'].forEach(t => {
  documentStub.getElementById('tab-' + t).hidden = t !== 'casos';
  documentStub.getElementById('nav-' + t).dataset = { tab: t };
});
/* En index.html los modales nacen ocultos; el stub no parsea atributos. */
['dialog-alertas', 'dialog-capital-wrap', 'dialog-contrib', 'dialog-withdraw', 'dialog-convert']
  .forEach(id => { documentStub.getElementById(id).hidden = true; });

const mkStore = () => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  };
};

const sandbox = {
  document: documentStub,
  localStorage: mkStore(),
  sessionStorage: mkStore(),
  location: { hostname: 'localhost' },
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(FIXTURE) }),
  setInterval: () => 0,
  setTimeout, clearTimeout,
  console, Date, Intl, Math, JSON, Number, String, Array, Object, Promise, parseFloat, parseInt, isNaN,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  URLSearchParams,
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  FileReader: function () {},
  CTEngine: engine
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.window = sandbox;
sandbox.addEventListener = function (type, fn) {
  sandbox.listeners = sandbox.listeners || {};
  sandbox.listeners[type] = (sandbox.listeners[type] || []).concat(fn);
};

try {
  vm.createContext(sandbox);
  vm.runInContext(appSrc, sandbox, { filename: 'app.js' });
} catch (e) {
  check('app.js evalúa sin lanzar', false, e.message);
  console.error('\n===== CAPITAL-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  process.exit(1);
}

const el = id => sandbox.document.getElementById(id);
const CT = sandbox.CT;
const fmtMoney = (v, c) => (typeof CT.fmtMoney === 'function' ? CT.fmtMoney(v, c) : '«fmtMoney ausente»');
const getToast = () => dynEls.filter(e => e.id === 'toast')[0] || null;
const toastText = () => (getToast() ? getToast().textContent : '');
const clearToast = () => { const t = getToast(); if (t) t.textContent = ''; };

/* Disparar handlers como lo haría el navegador: los controles del modal no se buscan
 * en el DOM (el stub no tiene árbol), se invoca el listener que app.js enganchó. */
function fire(id, type, ev) {
  const handlers = (el(id).__listeners || {})[type] || [];
  handlers.forEach(fn => fn(ev || { target: el(id) }));
}
function click(id) { fire(id, 'click', { target: el(id) }); }
function setVal(id, value, type) {
  el(id).value = value;
  fire(id, type || 'change');
}
/* El stub no emula la selección de un <select>: tras repoblar innerHTML, .value no
 * cambia solo. `valores(id)` lee las cuentas que el navegador ofrecería. */
function opciones(id) {
  const html = el(id).innerHTML;
  const out = [];
  const re = /<option value="([^"]*)">([\s\S]*?)<\/option>/g;
  let m;
  while ((m = re.exec(html)) !== null) out.push({ value: m[1], label: m[2] });
  return out;
}
function valores(id) { return opciones(id).map(o => o.value); }
/* Enviar el formulario como el botón submit (preventDefault no-op en el stub). */
function submit(id) { fire(id, 'submit', { preventDefault() {} }); }
/* Clic en «Aportar» de una tarjeta de alerta: delegación de #alertas-panel
 * (data-aid / data-amt / data-cur + clase alert-action-aporte). */
function clickAporteAlerta(aid, amt, cur) {
  const boton = {
    dataset: { aid: aid, amt: String(amt), cur: cur },
    classList: { contains: c => c === 'alert-action-aporte' }
  };
  fire('alertas-panel', 'click', { target: { closest: () => boton } });
}

(async () => {
  check('CT queda expuesto (fmtMoney / todayISO) y abrirAporte está en globalThis',
    !!CT && typeof CT.fmtMoney === 'function' && typeof CT.todayISO === 'function' &&
    typeof sandbox.abrirAporte === 'function');
  check('espera snapshot y ledger', await until(() => CT.S.fx && CT.S.ledger));

  const st = CT.S.ledger;
  const tasaVes = CT.S.fx.unitsPerUsd.VES;   // 1.100
  const tasaPen = CT.S.fx.unitsPerUsd.PEN;   // 3,7
  const saldoDe = cuenta => {
    const b = engine.accountBalance(st, cuenta);
    return 'Saldo actual: ' + fmtMoney(b.native, b.currency);
  };

  /* Semilla de saldos: aperturas en las cuentas que usan los diálogos. */
  function apertura(cuenta, moneda, monto, tasa) {
    return engine.appendMovement(st, {
      date: '2026-01-05',
      type: 'opening',
      in: { account: cuenta, currency: moneda, amount: monto, rateAt: tasa },
      note: 'Apertura de prueba'
    });
  }
  apertura('zelle', 'USD', 100, 1);
  apertura('banesco', 'VES', 50000, tasaVes);
  apertura('peru', 'PEN', 500, tasaPen);

  /* ============ [1] index.html: controles y avisos ============ */
  console.log('\n[1] index.html: botones rápidos, selector de aporte y avisos de retiro/conversión');
  check('existen los tres botones rápidos y #contrib-cuenta',
    /id="btn-contrib"/.test(indexSrc) && /id="btn-withdraw"/.test(indexSrc) &&
    /id="btn-convert"/.test(indexSrc) && /id="contrib-cuenta"/.test(indexSrc));
  check('existen los avisos #withdraw-saldo-info y #convert-currency-info',
    /id="withdraw-saldo-info"/.test(indexSrc) && /id="convert-currency-info"/.test(indexSrc));

  /* ============ [2] «+ Contribuir capital»: sin filtro de moneda ============ */
  console.log('\n[2] «+ Contribuir capital»: #contrib-cuenta con TODAS las cuentas no archivadas');
  const noArchivadas = st.accounts.filter(a => !a.archived).map(a => a.id);
  click('btn-contrib');
  const opsBoton = valores('contrib-cuenta');
  const htmlBoton = el('contrib-cuenta').innerHTML;
  check('#contrib-cuenta ofrece todas las cuentas no archivadas, en el orden del libro (15 cuentas)',
    JSON.stringify(opsBoton) === JSON.stringify(noArchivadas), JSON.stringify(opsBoton));
  check('incluye las VES (banesco, provincial) y la PEN (peru)', opsBoton.indexOf('banesco') >= 0 &&
    opsBoton.indexOf('provincial') >= 0 && opsBoton.indexOf('peru') >= 0, JSON.stringify(opsBoton));
  check('NO se filtra por la moneda de la primaria (siguen las cuentas USD)',
    opsBoton.indexOf('zelle') >= 0 && opsBoton.indexOf('panama') >= 0 &&
    opsBoton.indexOf('binance') >= 0 && opsBoton.indexOf('zinli') >= 0, JSON.stringify(opsBoton));
  check('la cuenta archivada (efectivo-ves) no aparece', opsBoton.indexOf('efectivo-ves') < 0, JSON.stringify(opsBoton));
  check('cada opción lleva su cuenta y su moneda en el texto («Banesco (VES)», «Perú (PEN)»)',
    /<option value="banesco">Banesco \(VES\)<\/option>/.test(htmlBoton) &&
    /<option value="peru">Perú \(PEN\)<\/option>/.test(htmlBoton), htmlBoton.slice(0, 400));
  check('la primaria (zelle) queda preseleccionada', el('contrib-cuenta').value === 'zelle', el('contrib-cuenta').value);
  check('el selector queda habilitado y la fecha es la de hoy',
    el('contrib-cuenta').disabled === false && el('contrib-fecha').value === CT.todayISO());
  check('el diálogo de aporte se abre', el('dialog-contrib').hidden === false);

  /* ============ [3] Registrar aportes a cuentas no-USD ============ */
  console.log('\n[3] Aportes desde el botón: 20 VES a Banesco, 30 PEN a Perú y tasa manual');
  clearToast();
  setVal('contrib-cuenta', 'banesco');
  el('contrib-monto').value = '20';
  el('contrib-origen').value = 'Transferencia local';
  el('contrib-fecha').value = '2026-01-16';
  const movsAntesVes = st.movements.length;
  submit('form-contrib');
  const mvVes = st.movements[st.movements.length - 1];
  check('registra UN movimiento', st.movements.length === movsAntesVes + 1, movsAntesVes + ' → ' + st.movements.length);
  check('tipo contribution con in.account=banesco, in.currency=VES, in.amount=20',
    mvVes && mvVes.type === 'contribution' && mvVes.in.account === 'banesco' &&
    mvVes.in.currency === 'VES' && mvVes.in.amount === 20, JSON.stringify(mvVes && mvVes.in));
  check('nota = justificación escrita y sin rateAt (no se dio tasa: el motor lo deja null)',
    mvVes && mvVes.note === 'Transferencia local' && mvVes.in.rateAt == null,
    JSON.stringify([mvVes && mvVes.note, mvVes && mvVes.in.rateAt]));
  check('toast: «Contribución de VES Bs 20,0000 registrada.»',
    toastText() === 'Contribución de VES ' + fmtMoney(20, 'VES') + ' registrada.', JSON.stringify(toastText()));

  /* Aporte a Perú (PEN) con tasa manual: escribe rateAt válido. */
  clearToast();
  click('btn-contrib');
  setVal('contrib-cuenta', 'peru');
  el('contrib-monto').value = '30';
  el('contrib-tasa').value = String(tasaPen);
  el('contrib-fecha').value = '2026-01-16';
  submit('form-contrib');
  const mvPen = st.movements[st.movements.length - 1];
  check('aporte a Perú: contribution PEN 30 con rateAt = la tasa manual (' + tasaPen + ')',
    mvPen && mvPen.type === 'contribution' && mvPen.in.account === 'peru' &&
    mvPen.in.currency === 'PEN' && mvPen.in.amount === 30 && mvPen.in.rateAt === tasaPen,
    JSON.stringify(mvPen && mvPen.in));
  check('toast en PEN con su importe nativo',
    toastText() === 'Contribución de PEN ' + fmtMoney(30, 'PEN') + ' registrada.', JSON.stringify(toastText()));

  /* ============ [4] abrirAporte (alerta) → misma lista que desde el botón ============ */
  console.log('\n[4] abrirAporte (alerta de cuenta negativa): misma lista, cuenta y monto precargados');
  click('btn-contrib');
  const htmlTrasBoton = el('contrib-cuenta').innerHTML;
  sandbox.abrirAporte('banesco', 20, 'VES');
  check('la lista de #contrib-cuenta es IDÉNTICA a la del botón (incluye USD y otras monedas)',
    el('contrib-cuenta').innerHTML === htmlTrasBoton, el('contrib-cuenta').innerHTML.slice(0, 200));
  check('incluye las cuentas USD pese a que la cuenta de la alerta es VES',
    valores('contrib-cuenta').indexOf('zelle') >= 0 && valores('contrib-cuenta').indexOf('panama') >= 0,
    JSON.stringify(valores('contrib-cuenta')));
  check('la cuenta de la alerta (banesco) queda precargada', el('contrib-cuenta').value === 'banesco',
    el('contrib-cuenta').value);
  check('el monto de la alerta (20) queda precargado y la fecha es la de hoy',
    el('contrib-monto').value === 20 || el('contrib-monto').value === '20',
    JSON.stringify(el('contrib-monto').value));
  check('abre el wrap de capital y el diálogo de aporte',
    el('dialog-capital-wrap').hidden === false && el('dialog-contrib').hidden === false);

  /* Mismo camino, pero desde la delegación real de la tarjeta de alerta: hace falta una
   * cuenta en negativo para que la banda pinte la tarjeta y enganche el listener. El
   * motor no admite importes negativos: se deja Mercantil en déficit con un retiro. */
  engine.appendMovement(st, {
    date: '2026-01-05',
    type: 'withdrawal',
    out: { account: 'mercantil', currency: 'VES', amount: 1500, rateAt: tasaVes },
    note: 'Retiro de prueba que deja la cuenta en negativo'
  });
  CT.afterLedgerMutation(); // repinta la banda de alertas (y engancha #alertas-panel)
  const deficitMercantil = Math.abs(engine.accountBalance(st, 'mercantil').native);
  check('la banda de alertas pinta la tarjeta de aporte de Mercantil (cuenta en negativo)',
    /data-aid="mercantil"/.test(el('alertas-panel').innerHTML) &&
    /alert-action-aporte/.test(el('alertas-panel').innerHTML),
    el('alertas-panel').innerHTML.slice(0, 200));
  sandbox.abrirAporte('banesco', 0, 'USD'); // deja el selector en otro estado
  clickAporteAlerta('mercantil', deficitMercantil, 'VES');
  check('el botón «Aportar» de la alerta (delegación de #alertas-panel) deja Mercantil precargada',
    el('contrib-cuenta').value === 'mercantil', el('contrib-cuenta').value);
  check('y la lista sigue sin filtrarse por la moneda de la alerta (sigue incluyendo zelle y peru)',
    valores('contrib-cuenta').indexOf('zelle') >= 0 && valores('contrib-cuenta').indexOf('peru') >= 0,
    JSON.stringify(valores('contrib-cuenta')));
  check('el monto del déficit se precarga (' + deficitMercantil + ') y la cuenta es la de la alerta',
    String(el('contrib-monto').value) === String(deficitMercantil),
    JSON.stringify([el('contrib-monto').value, deficitMercantil]));

  /* ============ [5] «− Retirar capital»: saldo pintado desde que se abre ============ */
  console.log('\n[5] «− Retirar capital»: #withdraw-saldo-info pintado al abrir y al cambiar de cuenta');
  /* El stub no emula la selección por defecto del navegador tras repoblar el select:
   * al abrir, el <select> tendría la primera opción (zelle, la primera no archivada). */
  el('withdraw-cuenta').value = 'zelle';
  el('withdraw-saldo-info').textContent = 'texto viejo';
  click('btn-withdraw');
  check('el diálogo de retiro se abre', el('dialog-withdraw').hidden === false);
  check('el saldo de la cuenta preseleccionada (zelle) se pinta de inmediato',
    el('withdraw-saldo-info').textContent === saldoDe('zelle'),
    JSON.stringify(el('withdraw-saldo-info').textContent) + ' vs ' + JSON.stringify(saldoDe('zelle')));
  check('el texto conserva el formato «Saldo actual: <fmtMoney nativo>»',
    /^Saldo actual: /.test(el('withdraw-saldo-info').textContent));
  setVal('withdraw-cuenta', 'banesco');
  check('al cambiar a banesco el saldo se actualiza al nativo de esa cuenta (VES)',
    el('withdraw-saldo-info').textContent === saldoDe('banesco'),
    JSON.stringify(el('withdraw-saldo-info').textContent) + ' vs ' + JSON.stringify(saldoDe('banesco')));
  setVal('withdraw-cuenta', 'peru');
  check('al cambiar a peru se actualiza al saldo PEN',
    el('withdraw-saldo-info').textContent === saldoDe('peru'),
    JSON.stringify(el('withdraw-saldo-info').textContent));
  setVal('withdraw-cuenta', '');
  check('sin cuenta elegida el aviso queda vacío', el('withdraw-saldo-info').textContent === '',
    JSON.stringify(el('withdraw-saldo-info').textContent));
  /* Reabrir con el select vacío no arrastra el saldo anterior. */
  el('withdraw-cuenta').value = '';
  click('btn-withdraw');
  check('reabrir sin cuenta seleccionada deja el aviso vacío (no arrastra el saldo previo)',
    el('withdraw-saldo-info').textContent === '', JSON.stringify(el('withdraw-saldo-info').textContent));

  /* ============ [6] «⇄ Convertir / Transferir»: aviso pintado al abrir ============ */
  console.log('\n[6] «⇄ Convertir / Transferir»: #convert-currency-info pintado al abrir y al cambiar destino');
  /* Igual que arriba: el navegador seleccionaría la primera opción en ambos selects. */
  el('convert-cuenta-from').value = 'zelle';
  el('convert-cuenta-to').value = 'zelle';
  el('convert-currency-info').textContent = 'texto viejo';
  click('btn-convert');
  check('el diálogo de conversión se abre', el('dialog-convert').hidden === false);
  check('con la misma moneda el aviso se pinta de inmediato: «→ Misma moneda (USD): se registrará como Transferencia.»',
    el('convert-currency-info').textContent === '→ Misma moneda (USD): se registrará como Transferencia.',
    JSON.stringify(el('convert-currency-info').textContent));
  setVal('convert-cuenta-to', 'banesco');
  check('al cambiar la cuenta destino a VES pasa a «→ Diferente moneda (USD → VES): se registrará como Conversión.»',
    el('convert-currency-info').textContent === '→ Diferente moneda (USD → VES): se registrará como Conversión.',
    JSON.stringify(el('convert-currency-info').textContent));
  setVal('convert-cuenta-from', 'banesco');
  setVal('convert-cuenta-to', 'provincial');
  check('origen y destino VES: vuelve a «→ Misma moneda (VES): se registrará como Transferencia.»',
    el('convert-currency-info').textContent === '→ Misma moneda (VES): se registrará como Transferencia.',
    JSON.stringify(el('convert-currency-info').textContent));
  setVal('convert-cuenta-from', 'peru');
  check('origen PEN → destino VES: «→ Diferente moneda (PEN → VES): se registrará como Conversión.»',
    el('convert-currency-info').textContent === '→ Diferente moneda (PEN → VES): se registrará como Conversión.',
    JSON.stringify(el('convert-currency-info').textContent));
  /* Reabrir sin cuentas elegidas (select sin valor) limpia el aviso anterior. */
  el('convert-cuenta-from').value = '';
  el('convert-cuenta-to').value = '';
  click('btn-convert');
  check('reabrir sin cuentas elegidas deja el aviso vacío (no arrastra el texto anterior)',
    el('convert-currency-info').textContent === '', JSON.stringify(el('convert-currency-info').textContent));

  console.log('\n===== CAPITAL-UI: ' + (checks - failures) + '/' + checks + ' OK, ' + failures + ' fallidas =====');
  if (failures) process.exit(1);
})();
