/* ConsuTasas v2 — núcleo de UI: pestañas, fetch/caché de rates.json, casos,
 * cuentas, balance e histórico con init. Sin dependencias: todo sobre CTEngine
 * (engine.js, commit 29cf6d7) y el snapshot rates.json del bot.
 *
 * Regras del snapshot: localhost/127.0.0.1 → ./data/rates.json; con el override
 * ?local=1 el mismo origen se fuerza aunque el host sea remoto (túnel);
 * producción → Worker (/rates.json, proxy a la API de GitHub) con
 * raw.githubusercontent.com (rama data) como respaldo. Caché `ct_rates` con TTL 5 min; si la
 * red falla se muestra la copia guardada indicando su antigüedad — nunca se
 * presenta caché como dato en vivo y nunca se inventa una tasa (null + aviso).
 */
(function () {
  'use strict';

  const CT = globalThis.CT = globalThis.CT || {};
  CT.parts = {}; // registro de render por pestaña (render lazy)

  // Respaldo de lectura: solo se usa si la lectura por defecto (el Worker) falla.
  const RATE_URL = 'https://raw.githubusercontent.com/afvelis/consutasas/data/rates.json';
  const LS_RATES = 'ct_rates';      // { data, fetchedAt }
  const LS_RATES_PREV = 'ct_rates_prev'; // { data, fetchedAt }
  // Tasas de cierre por mes: { 'YYYY-MM': { asOf, unitsPerUsd, capturedAt } }. Es lo que
  // permite que el corte de un mes pasado mida la variación real de la moneda.
  const LS_FX_SNAP = 'ct_fx_snap';
  const FX_SNAP_MAX_MESES = 24;
  const RATES_TTL_MS = 5 * 60 * 1000;
  // Cota intencional: aunque el caché local se acabe de escribir, un snapshot con
  // más de 15 min de antigüedad se vuelve a pedir. Sin ella, un `fetchedAt` reciente
  // sobre datos viejos (CDN atrasado, caché envenenado) bloquearía la red y la
  // webapp se quedaría clavada en el snapshot viejo.
  const RATES_MAX_AGE_MS = 15 * 60 * 1000;
  const BOT_STATUS_URL = 'https://api.github.com/repos/afvelis/consutasas/actions/workflows/rates.yml/runs?per_page=1';
  const BOT_STATUS_TTL_MS = 5 * 60 * 1000; // ≥ 5 min para no saturar el rate limit de GitHub (60/h sin token)
  const LS_BOT_STATUS = 'ct_bot_status'; // { data, fetchedAt }
  // Fuente de lectura en producción y disparo del bot. El Worker hace de proxy a
  // api.github.com (`/rates.json`, con `Cache-Control: no-store`): raw queda como
  // respaldo porque su CDN puede servir hasta 5 min de bytes atrasados y el
  // navegador no puede saltárselo. El `POST /refresh` también pasa por aquí, con el
  // secret GH_TOKEN, así el navegador nunca ve credenciales.
  const WORKER_URL = 'https://consutasas-rates-test.secrfinanzas.workers.dev';
  // Solo se dispara con el snapshot mostrado a 15 min o más: un run por minuto
  // saturaría las fuentes (y el mismo umbral de RATES_MAX_AGE_MS).
  const BOT_TRIGGER_MIN_AGE_MS = 15 * 60 * 1000;
  const BOT_POLL_INTERVAL_MS = 5000;
  // 180 s: el ciclo medido del workflow son 37-51 s y el sondeo arranca en cuanto
  // el dispatch se acepta; 90 s quedaba justo en el borde y expiraba con runs lentos.
  const BOT_POLL_TIMEOUT_MS = 180000;
  const BOT_TRIGGER_TIMEOUT_MS = 12000; // POST /refresh: un Worker colgado no retiene el sondeo

  const CURRENCY_LABEL = {
    USD: { name: 'Dólar', symbol: 'US$' },
    VES: { name: 'Bolívar', symbol: 'Bs' },
    PEN: { name: 'Sol', symbol: 'S/' },
    COP: { name: 'Peso colombiano', symbol: '$' },
    CLP: { name: 'Peso chileno', symbol: '$' },
    MXN: { name: 'Peso mexicano', symbol: '$' },
    EUR: { name: 'Euro', symbol: '€' }
  };

  // Estado de la app (snapshot de tasas + libro del motor + caso en curso).
  const S = {
    tab: null,
    rates: null,        // snapshot rates.json crudo
    fx: null,           // CTEngine.buildFx(rates) (+ EUR manual si aplica)
    fetchedAt: null,    // cuándo se descargó el snapshot (ISO)
    fromCache: false,   // lo que se muestra viene de la copia guardada
    rawText: null,      // texto crudo descargado (para el hash SHA-256 del Comprobador)
    ledger: null,       // estado del libro mayor (CTEngine.load)
    pairKey: null,      // par activo, ej. 'VES/PEN' o 'USD/USD'
    modo: null,         // modo activo del par
    scOriginMode: 'best',         // panel 3e: matriz origen × MAX/BEST/AVG/MIN; default Mejor
    scDestMode: 'best',           // panel 3e: matriz destino × MAX/BEST/AVG/MIN; default Mejor
    scOriginManual: null,         // tasa manual origen (3e); si está, manda sobre la del sistema
    scDestManual: null,           // tasa manual destino (3e)
    updateSource: null, // 'manual'|'auto'|'bot'|'cache'|'local'|'raw-fallback'
    botStatus: null,    // { status, conclusion, updated_at, html_url } del último run
    botPolling: false,  // hay un polling del bot en curso (ver refreshWithBot)
    botAutoTriggered: false // el auto-disparo de arranque ya corrió en esta carga (ver autoRefreshIfStale)
  };
  CT.S = S;

  // ==================== Utilidades ====================

  function el(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  CT.esc = esc;

  /* Copia profunda de los datos JSON del libro: las operaciones atómicas (migrar,
   * importar) trabajan sobre el clon y recién lo publican en S.ledger si todo va bien. */
  function deepClone(v) { return JSON.parse(JSON.stringify(v)); }

  const nf = (min, max) => new Intl.NumberFormat('es-VE', { minimumFractionDigits: min, maximumFractionDigits: max });
  const NF0 = nf(0, 0), NF2 = nf(2, 2), NF4 = nf(2, 4), NF8 = nf(8, 8);
  const nfEN = (min, max) => new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
  const NF0_EN = nfEN(0, 0), NF2_EN = nfEN(2, 2), NF4_EN = nfEN(2, 4);

  // fmt(v, dec): es-VE; null/NaN/Infinity → '—'. Nunca inventa datos.
  function fmt(v, dec) {
    if (v == null || typeof v !== 'number' || !Number.isFinite(v)) return '—';
    if (dec === 0) return NF0.format(v);
    if (dec === 4) return NF4.format(v);
    if (dec === 8) return NF8.format(v);
    return NF2.format(v);
  }
  // fmtEN: mismo que fmt pero con separador de MILES en-US ("26,784.00"). NO sirve
  // para poblar un <input type="number"> (el navegador lo rechaza y deja el campo
  // vacío): para eso está numInput().
  function fmtEN(v, dec) {
    if (v == null || typeof v !== 'number' || !Number.isFinite(v)) return '—';
    if (dec === 0) return NF0_EN.format(v);
    if (dec === 4) return NF4_EN.format(v);
    return NF2_EN.format(v);
  }
  /**
   * Valor para poblar un <input type="number">: punto decimal, sin separador de
   * miles (fmtEN produce "26,784.00", que el navegador rechaza y deja el campo vacío).
   * @param {number} n
   * @param {number} [dec=2]
   * @returns {string}
   */
  function numInput(n, dec = 2) {
    return Number.isFinite(n) ? Number(n).toFixed(dec) : '';
  }

  /**
   * Parsea el valor de un input numérico tolerando separadores de miles y coma
   * decimal (es-VE o en-US). Devuelve NaN si no hay número utilizable.
   * @param {string} raw
   * @returns {number}
   */
  function parseNumInput(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return NaN;
    let t = s.replace(/\s|%/g, '');
    const tieneComa = t.includes(',');
    const tienePunto = t.includes('.');
    if (tieneComa && tienePunto) {
      // el último separador es el decimal
      t = t.lastIndexOf(',') > t.lastIndexOf('.')
        ? t.replace(/\./g, '').replace(',', '.')
        : t.replace(/,/g, '');
    } else if (tieneComa) {
      t = t.replace(',', '.');
    }
    return Number(t);
  }

  CT.fmt = fmt;
  CT.numInput = numInput;
  CT.parseNumInput = parseNumInput;

  // ==================== Fórmula EXACTA de Operaciones ====================
  // Modelo exacto (corrige bugs del TotalizadorRemesasV5):
  //   costoUSD   = sale   / saleRate
  //   netoUSD    = entry  / entryRate
  //   plusvalia  = netoUSD − costoUSD
  //   si plusvalia > 0: base=plusvalia; diezmo=plusvalia*0.10;
  //                     tercero=tercero? plusvalia*0.25:0;
  //                     netoParaMi = plusvalia − diezmo − tercero
  //   si plusvalia <= 0: perdida=|plusvalia|; base=diezmo=tercero=0;
  //                     netoParaMi=plusvalia (negativo)
  // Mismos porcentajes que el engine (diezmo 10 %, tercero 25 %; la comisión
  // de plataforma 7 %/8 % COP queda en CTEngine.caseQuote, no aplica aquí).
  // Los totales del listado se calculan SIEMPRE desde los valores crudos.
  function computeOperation(o) {
    const out = { ok: false };
    const sale = Number(o.sale), saleRate = Number(o.saleRate);
    const entry = Number(o.entry), entryRate = Number(o.entryRate);
    if (!Number.isFinite(sale) || !Number.isFinite(saleRate) || !Number.isFinite(entry) || !Number.isFinite(entryRate)) { out.error = 'Todos los montos y tasas deben ser números.'; return out; }
    if (!(sale > 0) || !(saleRate > 0) || !(entry > 0) || !(entryRate > 0)) { out.error = 'Ningún monto o tasa puede ser 0 o negativo (evita divisiones por cero).'; return out; }
    const costoUSD = sale / saleRate;
    const netoUSD = entry / entryRate;
    const plusvalia = netoUSD - costoUSD;
    let base, diezmo, tercero, netoParaMi, perdida;
    if (plusvalia > 0) {
      base = plusvalia;
      diezmo = plusvalia * 0.10;
      tercero = o.tercero ? plusvalia * 0.25 : 0;
      netoParaMi = plusvalia - diezmo - tercero;
      perdida = 0;
    } else {
      base = 0; diezmo = 0; tercero = 0;
      perdida = Math.abs(plusvalia);
      netoParaMi = plusvalia; // pérdida en negativo
    }
    Object.assign(out, { ok: true, costoUSD, netoUSD, plusvalia, base, diezmo, tercero, netoParaMi, perdida });
    return out;
  }
  CT.computeOperation = computeOperation;

  function codeSymbol(code) {
    const m = CURRENCY_LABEL[code];
    return m ? m.symbol : String(code || '—');
  }

  function fmtMoney(v, code) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return codeSymbol(code) + ' ' + fmt(n, Math.abs(n) >= 1000 ? 2 : 4);
  }
  CT.fmtMoney = fmtMoney;

  function fmtUsd(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return 'US$ ' + nf(2, Math.abs(n) < 1000 ? 4 : 2).format(n);
  }
  CT.fmtUsd = fmtUsd;

  function fmtDate(iso, withTime) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('es-VE', Object.assign({
      day: '2-digit', month: '2-digit', year: 'numeric'
    }, withTime ? { hour: '2-digit', minute: '2-digit' } : {}));
  }
  CT.fmtDate = fmtDate;

  // Fecha local de hoy en YYYY-MM-DD (para registrar operaciones).
  function todayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  CT.todayISO = todayISO;

  function ageMin(iso) {
    const t = new Date(iso).getTime();
    if (isNaN(t)) return null;
    return Math.max(0, (Date.now() - t) / 60000);
  }

  // Antigüedad relativa del último run: «hace 3 min», «hace 2 h», «hace <1 min».
  // El estado se cachea (`BOT_STATUS_TTL_MS`) y una hora absoluta vieja parece un
  // fallo; la hora UTC exacta se conserva en el tooltip del badge.
  function relAgeLabel(iso) {
    const min = ageMin(iso);
    if (min == null) return null;
    if (min < 1) return 'hace <1 min';
    if (min < 60) return 'hace ' + Math.floor(min) + ' min';
    return 'hace ' + Math.floor(min / 60) + ' h';
  }

  function hhmmFromIso(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  CT.hhmmFromIso = hhmmFromIso;

  function isNewerThan(prevIso, currIso) {
    if (!prevIso || !currIso) return true;
    return new Date(currIso).getTime() > new Date(prevIso).getTime();
  }

  // Bot status: último run del workflow rates.yml
  function readCachedBotStatus() {
    try {
      const raw = localStorage.getItem(LS_BOT_STATUS);
      if (!raw) return null;
      const rec = JSON.parse(raw);
      return (rec && rec.data) ? rec : null;
    } catch (e) { return null; }
  }
  CT.readCachedBotStatus = readCachedBotStatus;

  async function refreshBotStatus() {
    const cached = readCachedBotStatus();
    if (cached && (Date.now() - new Date(cached.fetchedAt).getTime()) < BOT_STATUS_TTL_MS) {
      S.botStatus = cached.data;
      try { localStorage.setItem(LS_BOT_STATUS, JSON.stringify(cached)); } catch (e) {}
      return S.botStatus;
    }
    try {
      const res = await fetch(BOT_STATUS_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      if (j.total_count && j.workflow_runs && j.workflow_runs.length) {
        const run = j.workflow_runs[0];
        const data = {
          status: run.status,
          conclusion: run.conclusion,
          updated_at: run.updated_at,
          html_url: run.html_url
        };
        S.botStatus = data;
        try { localStorage.setItem(LS_BOT_STATUS, JSON.stringify({ data: data, fetchedAt: new Date().toISOString() })); } catch (e) {}
        return data;
      }
    } catch (err) { /* 403/error → limpiar y ocultar */
      S.botStatus = null;
      try { localStorage.removeItem(LS_BOT_STATUS); } catch (e) {}
    }
    return null;
  }
  CT.refreshBotStatus = refreshBotStatus;

  function renderBotStatus() {
    const cont = el('bot-status-container');
    if (!cont) return;
    if (!S.botStatus) {
      cont.hidden = true;
      return;
    }
    cont.hidden = false;
    const bs = S.botStatus;
    const statusCls = (bs.conclusion === 'success') ? 'badge-ok' : (bs.conclusion === 'failure' ? 'badge-bad' : 'badge-warn');
    const statusLabel = (bs.conclusion === 'success') ? 'Éxito' : (bs.conclusion === 'failure' ? 'Fallo' : (bs.status || bs.conclusion || '—'));
    const utc = bs.updated_at ? hhmmFromIso(bs.updated_at) : null;
    const title = bs.updated_at ? ' title="Último run: ' + esc(bs.updated_at) + ' (UTC)"' : '';
    // Run terminado → antigüedad relativa. Run en curso → se mantiene el texto
    // actual con la hora absoluta (no hay «updated_at» final que envejecer).
    const rel = (bs.conclusion && bs.updated_at) ? relAgeLabel(bs.updated_at) : null;
    cont.innerHTML = '<span class="badge ' + statusCls + '"' + title + '>Bot: ' + esc(statusLabel) + '</span>' +
      (rel ? ' · ' + esc(rel) : (utc ? ' · ' + esc(utc) + ' UTC' : '')) +
      (bs.html_url ? ' · <a href="' + esc(bs.html_url) + '" target="_blank" rel="noopener">ver</a>' : '');
  }
  CT.renderBotStatus = renderBotStatus;
  CT.botStatusContainer = 'bot-status-container';

  // freshness(): verde <20 min, amarillo 20–59, rojo >=60 (sobre generatedAt del bot).
  // El uso es on-demand: el snapshot envejece entre visitas aunque el bot funcione,
  // así que «Desactualizado» se reserva para un dato que ya no sirve para operar.
  function freshness(generatedAt) {
    const a = ageMin(generatedAt);
    if (a == null) return { cls: 'badge-wait', label: 'Sin datos', min: null };
    if (a < 20) return { cls: 'badge-ok', label: 'Reciente', min: a };
    if (a < 60) return { cls: 'badge-warn', label: 'Aceptable', min: a };
    return { cls: 'badge-bad', label: 'Desactualizado', min: a };
  }
  CT.freshness = freshness;

  // Criterio del badge en el tooltip: el label solo no dice dónde está el corte.
  const FRESHNESS_TITLE = 'Frescura del snapshot (generatedAt): Reciente < 20 min · ' +
    'Aceptable 20–59 min · Desactualizado >= 60 min';
  CT.freshnessTitle = FRESHNESS_TITLE;

  function banner(kind, msg) {
    const b = el('banner');
    if (!b) return;
    if (!msg) { b.hidden = true; b.innerHTML = ''; b.textContent = ''; return; }
    b.hidden = false;
    b.className = 'banner banner-' + (kind || 'warn');
    b.textContent = msg;
  }
  CT.banner = banner;

  // Aviso flotante corto (crea su nodo; sin inline en el HTML).
  // P2: bottom depende del modo (24px web; 84px phone, sobre la barra fija).
  let toastEl = null, toastTimer = null;
  function toastBottomPx() {
    return document.body && document.body.classList.contains('phone-mode') ? 84 : 24;
  }
  function placeToast() {
    if (toastEl) toastEl.style.bottom = toastBottomPx() + 'px';
  }
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'toast';
      toastEl.setAttribute('role', 'status');
      toastEl.style.cssText = 'position:fixed;left:50%;bottom:' + toastBottomPx() + 'px;transform:translateX(-50%);' +
        'background:#1d2333;color:#e8ecf8;border:1px solid #3a4358;border-radius:10px;' +
        'padding:10px 14px;font-size:14px;max-width:88vw;z-index:99;box-shadow:0 4px 16px rgba(0,0,0,.5)';
      (document.body || document.documentElement).appendChild(toastEl);
    }
    placeToast();
    toastEl.textContent = msg;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3200);
  }
  CT.toast = toast;

  function kvCard(title, kvs, bigKey) {
    return '<div class="card"><h2>' + esc(title) + '</h2>' +
      (kvs.map(function (kv) {
        return '<div class="kv"><span class="k">' + esc(kv[0]) + '</span>' +
          '<span class="v' + (kv[0] === bigKey ? ' big' : '') + (kv[2] ? ' ' + esc(kv[2]) : '') + '">' + kv[1] + '</span></div>';
      }).join('') || '<p class="muted hint">—</p>') + '</div>';
  }
  CT.kvCard = kvCard;

  // ==================== Pestañas ====================

  function switchTab(name) {
    if (!el('tab-' + name)) return;
    document.querySelectorAll('.tab').forEach(function (sec) {
      const on = sec.id === 'tab-' + name;
      sec.hidden = !on;
      sec.classList.toggle('active', on);
    });
    document.querySelectorAll('.navbtn').forEach(function (b) {
      const on = b.dataset.tab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    S.tab = name;
    try { sessionStorage.setItem('ct_tab', name); } catch (e) { /* almacenamiento no disponible */ }
    try { window.scrollTo(0, 0); } catch (e) { /* sin scroll en tests */ }
    renderTab(name);
  }
  CT.switchTab = switchTab;

  function renderTab(name) {
    const fn = CT.parts[name];
    if (typeof fn === 'function') { try { fn(); } catch (e) { banner('bad', 'Error al renderizar ' + name + ': ' + e.message); } }
  }
  CT.renderTab = renderTab;

  function bindTabs() {
    document.querySelectorAll('.navbtn').forEach(function (b) {
      if (b.dataset.bound) return;
      b.dataset.bound = '1';
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });
  }

  // ==================== Modo UI (web-first con botón "Modo Phone") ====================
  // La base visual es web (main 1280, nav superior estática, inputs anchos, sin
  // barra inferior); body.phone-mode reactiva el layout telefónico histórico
  // (nav fija abajo, main 760, inputs 220, padding de barra). Persistido en
  // `ct_ui_mode` ('web' | 'phone'); default **web**. Restaurado al init; el
  // botón sin inline (CSP script-src 'self').
  const LS_UI_MODE = 'ct_ui_mode';

  function readUiMode() {
    try { return localStorage.getItem(LS_UI_MODE) === 'phone' ? 'phone' : 'web'; }
    catch (e) { return 'web'; }
  }
  CT.readUiMode = readUiMode;

  function applyUiMode(mode) {
    const phone = mode === 'phone';
    document.body.classList.toggle('phone-mode', phone);
    const btn = el('btn-ui-mode');
    if (btn) {
      btn.textContent = phone ? 'Modo Web' : 'Modo Phone';
      btn.setAttribute('aria-pressed', phone ? 'true' : 'false');
      // P2: el nombre accesible declara la ACCIÓN (a qué modo se salta),
      // coherente con lo que ocurre al pulsar; aria-pressed indica el estado.
      btn.setAttribute('aria-label', phone ? 'Cambiar a modo Web' : 'Cambiar a modo Phone');
    }
    placeToast();
  }
  CT.applyUiMode = applyUiMode;

  function bindUiMode() {
    const btn = el('btn-ui-mode');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      const next = readUiMode() === 'phone' ? 'web' : 'phone';
      try { localStorage.setItem(LS_UI_MODE, next); } catch (e) { /* sin persistencia */ }
      applyUiMode(next);
    });
  }
  CT.bindUiMode = bindUiMode;

  // Hook para el módulo Tasas/Comprobador (otro worker en assets/tasas.js):
  // si tasas.js define CT.renderTasas / CT.renderComprobador, se usan tal cual;
  // mientras falte, se muestra un placeholder honesto en la pestaña Tasas.
  CT.renderTasas = CT.renderTasas || function () {
    ['ta-bcv', 'ta-p2p', 'ta-variaciones', 'ta-multipares', 'ta-vesdetalle', 'ta-diagnostico'].forEach(function (id) {
      const e = el(id);
      if (e && !e.innerHTML) e.innerHTML = '<div class="card"><p class="muted hint">Panel de tasas pendiente: lo carga <code>assets/tasas.js</code>.</p></div>';
    });
  };
  CT.renderComprobador = CT.renderComprobador || function () {
    const e = el('chk-fuegonacional');
    if (e && !e.innerHTML) e.innerHTML = '<p class="muted hint">Comprobador pendiente: lo carga <code>assets/tasas.js</code>.</p>';
  };

  CT.parts.tasas = function () { CT.renderTasas(); CT.renderComprobador(); };

  // ==================== Botón Actualizar + frescura ====================

  function updateBadge() {
    const badge = el('badge-frescura');
    if (!badge) return;
    if (S.fromCache) {
      const mins = Math.floor(ageMin(S.fetchedAt) || 0);
      badge.className = 'badge badge-warn';
      badge.textContent = 'Caché · ' + (mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + mins % 60 + ' min');
      badge.title = 'Sin red: snapshot guardado en este dispositivo hace ' +
        (mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + mins % 60 + ' min');
    } else {
      const fr = freshness(S.rates && S.rates.generatedAt);
      badge.className = 'badge ' + fr.cls;
      const srcLabel = S.updateSource ? ' · ' + esc(S.updateSource) : '';
      badge.textContent = fr.label + (fr.min != null ? ' · ' + Math.round(fr.min) + ' min' : '') + srcLabel;
      badge.title = FRESHNESS_TITLE;
    }
    const hora = el('hora-caracas');
    if (hora) {
      hora.textContent = S.rates && S.rates.generatedAtCaracas
        ? 'Caracas: ' + String(S.rates.generatedAtCaracas).replace('T', ' ').slice(0, 16)
        : 'Caracas: —';
    }
  }
  CT.updateBadge = updateBadge;

  function bindRefresh() {
    const btn = el('btn-refresh');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', function () { onRefreshClick(); });
    }
  }

  // ==================== EUR manual (permite eurManualUsd / eurManualVes) ====================
  // El fixture actual del bot no publica eurRef: si falta, EUR queda deshabilitado
  // con aviso. El usuario puede llenar el hueco manualmente (nunca se inventa: si
  // el campo está vacío no hay tasa). Persistido en `ct_eur_manual`.

  const LS_EUR = 'ct_eur_manual';
  const LS_CASO = 'ct_caso';        // { pairKey, modoId } selección del caso en curso

  // Modo por defecto al elegir un par sin selección guardada: el cliente deposita
  // la segunda moneda del chip (ba-fwd; zelle-fwd en USD/USD).
  function defaultModoIdOf(pair) {
    if (pair && pair[0] === 'USD' && pair[1] === 'USD') return 'zelle-fwd';
    return 'ba-fwd';
  }

  // ==================== Panel de escenarios (3b/3e) ====================
  // Cada lado (Compra = origen con tasa de compra, Venta = destino con tasa de
  // venta) elige un modo de la misma matriz MAX/BEST/AVG/MIN:
  //  - Máximo (max): 3g — el MAYOR price de TODOS los anuncios del lado, sin
  //    filtro (ya no el tercer anuncio por plataforma).
  //  - Mínimo (min): 3g — el MENOR price de TODOS los anuncios del lado.
  //  - Promedio (average): 3g — media aritmética de TODOS los anuncios del lado
  //    (MAX ≥ AVG ≥ MIN por construcción).
  //  - Mejor (best): precio EJECUTABLE conservador del libro en el primer tramo
  //    de la escalera 40…1.280 US$ que tenga anuncios (mayor en compra / menor
  //    en venta); queda entre Mínimo y Máximo (cerca de MAX en compra, cerca de
  //    MIN en venta).
  // 2% VES eliminado (3e): sin descuento de seguridad por modo. La seguridad
  // ahora es la tasa manual: si el usuario la activa, manda y se muestra el
  // factor de seguridad = (sistema − manual)/sistema × 100.

  function saveCasoSel() {
    const rec = {
      pairKey: S.pairKey || null,
      modoId: S.modo ? S.modo.id : null,
      // 3e: modos de la matriz y tasas manuales del panel viven en el mismo
      // registro (sin clave nueva de storage).
      scOriginMode: S.scOriginMode || null,
      scDestMode: S.scDestMode || null,
      scOriginManual: S.scOriginManual,
      scDestManual: S.scDestManual
    };
    try { localStorage.setItem(LS_CASO, JSON.stringify(rec)); } catch (e) { /* sin persistencia */ }
    try { sessionStorage.setItem(LS_CASO, JSON.stringify(rec)); } catch (e) { /* sin persistencia */ }
  }

  // Selección guardada válida { pairKey, modoId, sc* } o null (par/modo desconocidos → descarta).
  function readCasoSel() {
    let raw = null;
    try { raw = localStorage.getItem(LS_CASO) || sessionStorage.getItem(LS_CASO); } catch (e) { return null; }
    if (!raw) return null;
    try {
      const rec = JSON.parse(String(raw));
      if (!rec || typeof rec !== 'object') return null;
      const pairKey = String(rec.pairKey || '');
      const pair = pairOfKey(pairKey);
      if (!pair) return null;
      const modoId = String(rec.modoId || '');
      const modos = modosFor(pair).filter(function (m) { return m.enabled && m.id === modoId; });
      // 3e: modos de la matriz + tasas manuales persisten en el mismo registro
      // ct_caso; se validan contra los modos existentes.
      const modes = scModesFor(pair);
      const om = modes.some(function (m) { return m.id === rec.scOriginMode; }) ? rec.scOriginMode : null;
      const dm = modes.some(function (m) { return m.id === rec.scDestMode; }) ? rec.scDestMode : null;
      const omNum = Number(rec.scOriginManual);
      const dmNum = Number(rec.scDestManual);
      return {
        pairKey: pairKey,
        modoId: modos[0] ? modos[0].id : null,
        scOriginMode: om,
        scDestMode: dm,
        scOriginManual: Number.isFinite(omNum) && omNum > 0 ? omNum : null,
        scDestManual: Number.isFinite(dmNum) && dmNum > 0 ? dmNum : null
      };
    } catch (e) { return null; }
  }

  function readManualEur() {
    try {
      const raw = localStorage.getItem(LS_EUR);
      const m = raw ? JSON.parse(raw) : null;
      if (!m || typeof m !== 'object') return { eurUsd: null, eurVes: null };
      const eurUsd = Number(m.eurUsd);
      const eurVes = Number(m.eurVes);
      return {
        eurUsd: Number.isFinite(eurUsd) && eurUsd > 0 ? eurUsd : null,
        eurVes: Number.isFinite(eurVes) && eurVes > 0 ? eurVes : null
      };
    } catch (e) { return { eurUsd: null, eurVes: null }; }
  }
  CT.readManualEur = readManualEur;

  function saveManualEur(eurUsd, eurVes) {
    try {
      localStorage.setItem(LS_EUR, JSON.stringify({ eurUsd: eurUsd || null, eurVes: eurVes || null }));
    } catch (e) { /* sin persistencia */ }
    applyEurManual();
    renderTab('tasas');
    renderTab('casos');
  }
  CT.saveManualEur = saveManualEur;

  // Si el snapshot no trae eurRef, llena unitsPerUsd.EUR con la tasa manual
  // (misma convención que buildFx: 1 EUR = eurUsd USD). Informativa eurVes.
  function applyEurManual() {
    if (!S.fx || !globalThis.CTEngine) return;
    const m = readManualEur();
    S.fx.eurManual = null;
    if (S.fx.unitsPerUsd.EUR == null && m.eurUsd != null) {
      S.fx.unitsPerUsd.EUR = S.fx.unitsPerUsdCompra.EUR = S.fx.unitsPerUsdVenta.EUR = m.eurUsd;
      S.fx.eurManual = { eurUsd: m.eurUsd, eurVes: m.eurVes };
      S.fx.warnings.push('EUR usa tasa manual ingresada por el usuario (' + m.eurUsd + ' USD por 1 EUR): no proviene del snapshot.');
    }
  }

  // ==================== Fetch / caché del snapshot ====================

  // Override manual ?local=1: fuerza el snapshot local ./data/rates.json (mismo
  // origen) aunque el host sea remoto; útil cuando la app se sirve por túnel con
  // ./data montado en el servidor del túnel. Sin flag, nada cambia.
  function wantsLocalSnapshot() {
    const search = (globalThis.location && globalThis.location.search) || '';
    if (!search) return false;
    try {
      if (typeof URLSearchParams === 'function') {
        return new URLSearchParams(search).get('local') === '1';
      }
    } catch (e) { /* navegador sin URLSearchParams */ }
    return /(^|[?&])local=1(&|$)/.test(search);
  }

  function ratesUrl() {
    // Worker siempre en producción (proxy a api.github.com). ?local=1 fuerza ./data/ como fallback dev (etiquetado "local (no publicado)").
    const host = (globalThis.location && globalThis.location.hostname) || '';
    if (host === 'localhost' || host === '127.0.0.1' || wantsLocalSnapshot()) {
      return './data/rates.json?t=' + Date.now();
    }
    return WORKER_URL + '/rates.json?t=' + Date.now();
  }
  CT.ratesUrl = ratesUrl;

  function readCachedRates() {
    try {
      const raw = localStorage.getItem(LS_RATES);
      if (!raw) return null;
      const rec = JSON.parse(raw);
      return (rec && rec.data) ? rec : null;
    } catch (e) { return null; }
  }
  CT.readCachedRates = readCachedRates;

  function readCachedRatesPrev() {
    try {
      const raw = localStorage.getItem(LS_RATES_PREV);
      if (!raw) return null;
      const rec = JSON.parse(raw);
      return (rec && rec.data) ? rec : null;
    } catch (e) { return null; }
  }
  CT.readCachedRatesPrev = readCachedRatesPrev;

  function applyRates(rec, source) {
    // Guardar snapshot anterior solo si el generatedAt es distinto (evita autodestrucción del prev)
    if (S.rates && S.rates.generatedAt !== rec.data.generatedAt) {
      try { localStorage.setItem(LS_RATES_PREV, JSON.stringify({ data: S.rates, fetchedAt: S.fetchedAt })); } catch (e) { /* sin almacenamiento */ }
    }
    S.rates = rec.data;
    S.fetchedAt = rec.fetchedAt;
    S.rawText = typeof rec.rawText === 'string' ? rec.rawText : null;
    S.updateSource = source || (S.fromCache ? 'cache' : null);
    S.fx = globalThis.CTEngine ? CTEngineBuild(rec.data) : null;
    if (S.fx) {
      applyEurManual();
      // Después de `S.fx` (y del EUR manual, que también se usa para valorar) queda
      // sellada la tasa de cierre del mes en curso.
      guardarSnapshotTasas();
    }
    updateBadge();
  }

  /* Tasas de cierre por mes: se guarda/actualiza SOLO la clave del mes en curso con el
   * `unitsPerUsd` con el que la app valora (`asOf` = generatedAt del snapshot de tasas).
   * Mientras el mes corre se reescribe en cada aplicación de tasas, así que al terminar
   * queda la última tasa vigente: el corte de ese mes la usa como cierre y la del mes
   * anterior como inicio. Se conservan los `FX_SNAP_MAX_MESES` meses más recientes. */
  function guardarSnapshotTasas() {
    if (!S.fx || !S.fx.unitsPerUsd) return;
    const snaps = leerSnapshotsTasas();
    snaps[todayISO().slice(0, 7)] = {
      asOf: S.fx.asOf || (S.rates && S.rates.generatedAt) || null,
      unitsPerUsd: Object.assign({}, S.fx.unitsPerUsd),
      capturedAt: new Date().toISOString()
    };
    Object.keys(snaps).sort().slice(0, -FX_SNAP_MAX_MESES).forEach(function (mesViejo) {
      delete snaps[mesViejo];
    });
    try { localStorage.setItem(LS_FX_SNAP, JSON.stringify(snaps)); } catch (e) { /* sin almacenamiento */ }
  }

  /* Snapshots de tasas por mes ya guardados (`{}` si no hay nada o el JSON está roto). */
  function leerSnapshotsTasas() {
    try {
      const raw = localStorage.getItem(LS_FX_SNAP);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) { return {}; }
  }
  CT.leerSnapshotsTasas = leerSnapshotsTasas;

  function CTEngineBuild(rates) {
    if (!globalThis.CTEngine) return null;
    return globalThis.CTEngine.buildFx(rates);
  }

  /**
   * Persiste el snapshot solo si aporta algo: nunca sobrescribe el caché con un
   * `generatedAt` más viejo (el CDN de raw puede servir bytes atrasados).
   * @returns {boolean} true si se escribió
   */
  function persistRates(rec) {
    try {
      const actual = readCachedRates();
      const genNuevo = rec && rec.data && rec.data.generatedAt;
      const genActual = actual && actual.data && actual.data.generatedAt;
      // Un `generatedAt` guardado que no se puede parsear o que está en el futuro
      // (reloj adelantado) se trata como ausente: si se comparara, `isNewerThan`
      // daría false para siempre y el caché quedaría congelado sin reescribirse.
      const genActualMs = genActual ? Date.parse(genActual) : NaN;
      const genActualUsable = Number.isFinite(genActualMs) && genActualMs <= Date.now() + 60 * 1000;
      if (genActualUsable && (!genNuevo || !isNewerThan(genActual, genNuevo))) return false;
      localStorage.setItem(LS_RATES, JSON.stringify(rec));
      return true;
    } catch (e) { return false; }
  }

  // El CDN de raw.githubusercontent.com (y cualquier proxy intermedio) puede cachear
  // respuestas aunque el archivo cambió: forzar no-cache con header + query param.
  function withAntiCache(url, isLocal) {
    if (isLocal) return url;
    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    return url + sep + '_=' + Math.random() + '&nocc=' + Date.now();
  }

  // Una lectura completa del snapshot: red + cuerpo + parseo. Cualquier fallo
  // (red, HTTP no-ok, JSON inválido) lanza y lo resuelve el llamador.
  async function fetchSnapshot(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    return { data: JSON.parse(text), fetchedAt: new Date().toISOString(), rawText: text };
  }

  // getRates(opts): TTL 5 min en `ct_rates`. Con red caída usa la copia guardada y
  // lo dice en el banner y en el badge (nunca caché presentada como en vivo).
  async function getRates(opts) {
    const force = !!(opts && opts.force);
    const source = opts && opts.source ? opts.source : null;
    const cached = readCachedRates();
    // Cortocircuito de caché: exige TTL local Y datos recientes. Si el `generatedAt`
    // tiene más de RATES_MAX_AGE_MS se refetchea aunque el caché local sea reciente;
    // como el auto-refresh es de 60 s, una publicación nueva del bot se detecta en
    // menos de un minuto. Con `fetchedAt` en el futuro (reloj adelantado) nada es
    // fresco: antes ese caso quedaba servido desde caché para siempre.
    if (!force && cached && cached.data) {
      const edadFetch = Date.now() - new Date(cached.fetchedAt).getTime();
      const gen = cached.data.generatedAt ? new Date(cached.data.generatedAt).getTime() : NaN;
      const edadDato = Number.isFinite(gen) ? Date.now() - gen : Infinity;
      // edadFetch < 0 ⇒ reloj adelantado: no se considera fresco (antes quedaba clavado para siempre)
      const ttlOk = edadFetch >= 0 && edadFetch < RATES_TTL_MS;
      const datoOk = edadDato >= 0 && edadDato < RATES_MAX_AGE_MS;
      if (ttlOk && datoOk) {
        // No re-aplicar si ya tenemos este mismo snapshot (evita ciclos de 60 s)
        if (S.rates && S.rates.generatedAt === cached.data.generatedAt) {
          return S.rates;
        }
        S.updateSource = source || 'cache';
        S.fromCache = false;
        applyRates(cached, source || 'cache');
        return S.rates;
      }
    }
    try {
      const url = ratesUrl();
      const isLocal = url.indexOf('./data/rates.json') >= 0;
      let rec;
      let desdeRaw = false;
      try {
        rec = await fetchSnapshot(withAntiCache(url, isLocal));
        // Un 200 sin generatedAt (p.ej. stub del Worker) no es un snapshot válido:
        // sin este guard `isNewerThan(prev, null)` daría true, el cuerpo se adoptaría
        // y un visitante sin caché lo persistiría en localStorage. Lanza ANTES de
        // comparar con `prev`, de `persistRates` y de `applyRates`, y cae en el
        // reintento a raw.
        if (!rec || !rec.data || !rec.data.generatedAt) {
          throw new Error('snapshot sin generatedAt');
        }
      } catch (errFuente) {
        // La lectura por defecto es el Worker; si falla se reintenta UNA vez contra
        // raw (rama data) antes de dar la lectura por perdida. El snapshot local no
        // tiene respaldo remoto: su fallo se propaga tal cual.
        if (isLocal) throw errFuente;
        rec = await fetchSnapshot(withAntiCache(RATE_URL, false));
        // Mismo guard en el reintento: si raw tampoco trae snapshot válido, el throw
        // sale al catch externo, que sirve el caché con el banner honesto.
        if (!rec || !rec.data || !rec.data.generatedAt) {
          throw new Error('snapshot sin generatedAt');
        }
        desdeRaw = true;
      }
      // `raw-fallback` manda sobre la etiqueta genérica: el badge debe decir de
      // dónde salió el snapshot que se está mostrando.
      const origen = desdeRaw ? 'raw-fallback' : null;
      const prevGen = S.rates && S.rates.generatedAt;
      // Mismo criterio que persistRates: un `generatedAt` en memoria ilegible o en el
      // futuro (reloj adelantado) se trata como ausente. Si se comparara, `isNewerThan`
      // daría false siempre, este return cortaría antes de `persistRates` y el snapshot
      // nuevo nunca se adoptaría: el caché quedaría congelado para siempre.
      const prevGenMs = prevGen ? Date.parse(prevGen) : NaN;
      const prevGenUsable = Number.isFinite(prevGenMs) && prevGenMs <= Date.now() + 60 * 1000;
      if (prevGenUsable && !isNewerThan(prevGen, rec.data.generatedAt)) {
        // Snapshot atrasado (CDN): no se adopta ni se persiste — re-sellar fetchedAt
        // dejaría el caché envenenado con datos viejos.
        // Solo banner "Sin cambios" con force y fuera del sondeo del bot: durante
        // el polling el snapshot que aún no cambió es lo normal y esperado, y
        // avisar en cada iteración (5 s, hasta 180 s) tapa el aviso del disparo.
        if (force && !S.botPolling) banner('warn', 'Sin cambios (último ' + hhmmFromIso(rec.data.generatedAt) + ' UTC).');
        S.fromCache = false;
        S.updateSource = origen || source || (isLocal ? 'local' : 'bot');
        updateBadge();
        return S.rates;
      }
      S.fromCache = false;
      const src = origen || source || (isLocal ? 'local' : 'bot');
      persistRates(rec);
      applyRates(rec, src);
      banner();
    } catch (err) {
      if (cached) {
        applyRates(cached, 'cache');
        S.fromCache = true;
        const mins = Math.floor(ageMin(cached.fetchedAt) || 0);
        banner('bad', 'Sin conexión con la fuente de tasas. Mostrando datos guardados hace ' +
          (mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + mins % 60 + ' min') + '.');
      } else {
        S.rates = null;
        S.fx = null;
        S.updateSource = null;
        S.fromCache = false;
        banner('bad', 'No se pudo descargar rates.json y no hay copia guardada en este dispositivo. Pulsa Actualizar.');
      }
    }
    return S.rates;
  }
  CT.getRates = getRates;

  async function refreshRates(force, source) {
    await getRates({ force: force, source: source });
    renderTab(S.tab);
  }
  CT.refreshRates = refreshRates;

  /**
   * Dispara el workflow rates.yml a través del Worker. Solo acepta `res.ok` y
   * `body.ok === true`; cualquier otro caso se resume en un mensaje legible
   * (los detalles internos del Worker nunca se propagan).
   * @returns {Promise<boolean>} true si el dispatch fue aceptado
   */
  async function triggerBot() {
    // Sin este corte un Worker colgado retendría `botPollRun`/`S.botPolling` más
    // allá del presupuesto de sondeo, y los clics siguientes reutilizarían la
    // promesa colgada. El abort se traduce a un mensaje propio: un timeout no es
    // «sin red» y nunca se propagan internals ni el token.
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, BOT_TRIGGER_TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch(WORKER_URL + '/refresh', Object.assign({
        method: 'POST', cache: 'no-store'
      }, controller ? { signal: controller.signal } : {}));
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('Worker sin respuesta');
      throw new Error('sin red');
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res) throw new Error('Worker —');
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!res.ok) {
      // El Worker responde 502 con `error:'token_expired'` cuando el PAT de
      // GitHub venció: se propaga con código para abrir el modal guiado.
      if (body && body.error === 'token_expired') {
        const err = new Error(body.message || 'El token de tasas necesita renovarse.');
        err.code = 'token_expired';
        throw err;
      }
      throw new Error('Worker ' + res.status);
    }
    if (!body || body.ok !== true) throw new Error('dispatch rechazado');
    return true;
  }
  CT.triggerBot = triggerBot;

  // Un solo polling en vuelo: si el usuario vuelve a pulsar mientras corre, la
  // segunda llamada reutiliza esta promesa (no se abren dos pollings en paralelo).
  let botPollRun = null;

  function botWait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * Refresco con disparo del bot: si el snapshot mostrado tiene
   * `BOT_TRIGGER_MIN_AGE_MS` o más (o se fuerza), dispara el Worker y sondea
   * rates.json hasta ver un `generatedAt` distinto o agotar el timeout. Todo lo
   * que se muestra sale de getRates(): aquí no se inventa ningún dato.
   * @param {{forceTrigger?: boolean, source?: string, pollIntervalMs?: number,
   *          pollTimeoutMs?: number}} [opts] los dos últimos existen para los tests
   * @returns {Promise<object|null>} el snapshot vigente al terminar
   */
  async function refreshWithBot(opts) {
    opts = opts || {};
    if (botPollRun) return botPollRun;
    const source = opts.source || 'manual';
    const pollMs = Number.isFinite(opts.pollIntervalMs) ? opts.pollIntervalMs : BOT_POLL_INTERVAL_MS;
    const timeoutMs = Number.isFinite(opts.pollTimeoutMs) ? opts.pollTimeoutMs : BOT_POLL_TIMEOUT_MS;
    const genAntes = S.rates && S.rates.generatedAt;
    // `generatedAt` ilegible → NaN → se trata como snapshot viejo (dispara el bot).
    const edad = genAntes ? Date.now() - Date.parse(genAntes) : Infinity;

    // Ruta rápida: el snapshot está fresco, se relee sin gastar un run del bot.
    if (!opts.forceTrigger && edad < BOT_TRIGGER_MIN_AGE_MS) {
      await getRates({ force: true, source: source });
      renderTab(S.tab);
      return S.rates;
    }

    botPollRun = (async function () {
      S.botPolling = true;
      try {
        try {
          await triggerBot();
        } catch (err) {
          if (err && err.code === 'token_expired') {
            _tokenTasasFallo = true;
            abrirModalTokenTasas();
          } else {
            banner('warn', 'No se pudo disparar el bot (' + (err && err.message ? err.message : 'error') +
              '). Reintentando solo la lectura…');
          }
          await getRates({ force: true, source: source });
          renderTab(S.tab);
          return S.rates;
        }
        const limite = Date.now() + timeoutMs;
        while (Date.now() < limite) {
          await botWait(pollMs);
          await getRates({ force: true, source: source });
          renderTab(S.tab);
          const gen = S.rates && S.rates.generatedAt;
          if (gen && gen !== genAntes) return S.rates; // el bot ya publicó
        }
        banner('warn', 'El bot está tardando más de lo esperado. Seguirá actualizándose en segundo plano…');
        return S.rates;
      } finally {
        S.botPolling = false;
      }
    })();

    try { return await botPollRun; }
    finally { botPollRun = null; }
  }
  CT.refreshWithBot = refreshWithBot;

  /**
   * Sondeo en curso, o no: la UI lo consulta antes de arrancar un refresco para
   * no presentar como propio un sondeo que ya venía corriendo (auto-disparo o
   * clic previo). `botPollRun` está asignado solo mientras dura ese sondeo y se
   * resetea en su `finally` (éxito, error y timeout).
   * @returns {boolean} true si hay un sondeo del bot en curso (propio o auto).
   */
  function botPollInFlight() { return !!botPollRun; }
  CT.botPollInFlight = botPollInFlight;

  /**
   * Auto-disparo on-demand: si al abrir la app el snapshot ya tiene >= 15 min
   * (`BOT_TRIGGER_MIN_AGE_MS`), se lanza el bot en segundo plano (una sola vez
   * por carga) para que el usuario vea tasas frescas sin pulsar nada. No bloquea
   * el primer render.
   *
   * Solo se dispara con el dato a 15 min o más: si el snapshot ya está fresco no
   * se gasta un run del bot. Sin snapshot no hace nada (lo resuelve el flujo
   * normal de getRates). Si ya hay un polling en curso no se abre otro:
   * refreshWithBot reutiliza la promesa en vuelo.
   * @returns {void}
   */
  function autoRefreshIfStale() {
    if (S.botAutoTriggered) return;
    const gen = S.rates && S.rates.generatedAt;
    if (!gen) return;                       // sin snapshot: que lo resuelva el flujo normal
    const edadMs = Date.now() - Date.parse(gen);
    if (!Number.isFinite(edadMs) || edadMs < BOT_TRIGGER_MIN_AGE_MS) return; // aún fresco
    S.botAutoTriggered = true;
    // Sin spinner de botones (no hay clic): feedback discreto por banner.
    banner('info', 'Tasas de hace ' + Math.round(edadMs / 60000) + ' min. Actualizando en segundo plano…');
    Promise.resolve()
      .then(function () { return refreshWithBot({ forceTrigger: true, source: 'auto' }); })
      .then(function () { if (typeof renderTab === 'function' && S.tab) renderTab(S.tab); })
      .catch(function () { /* ya se avisó por banner/toast dentro de refreshWithBot */ });
  }
  CT.autoRefreshIfStale = autoRefreshIfStale;

  // Hook del botón Actualizar: si el módulo Tasas (assets/tasas.js) define
  // CT.onRefreshClick, el click se le delega (spinner + feedback); mientras
  // falte, se usa el refresco simple (manual).
  function onRefreshClick() {
    if (typeof CT.onRefreshClick === 'function') CT.onRefreshClick();
    else {
      refreshRates(true, 'manual');
    }
  }

  // ==================== CASOS ====================

  function pairCodigos(pair) { return pair[0] + '/' + pair[1]; }

  function todasLasPares() {
    const st = S.ledger.settings;
    return (st.pairs || []).concat(st.customPairs || []);
  }
  CT.todasLasPares = todasLasPares;

  // Cotiza con CTEngine.caseQuoteScenario y comisión editable con el default de
  // la config (7 %; 8 % si el cliente deposita COP). Es la ÚNICA fuente de
  // cotización: desglose y registro consumen este quote. Nunca inventa tasas:
  // sin ads el motor usa la media y el panel lo avisa (estilo warnline).
  // Matriz origen/destino × MAX/BEST/AVG/MIN (3e): la MISMA fila de 4 modos por
  // lado en cualquier par (el 2% ya no existe).
  function scModesFor(pair) {
    return [
      { id: 'max', label: 'Máximo' },
      { id: 'best', label: 'Mejor' },
      { id: 'average', label: 'Promedio' },
      { id: 'min', label: 'Mínimo' }
    ];
  }
  // Default por lado: Mejor (precio conservador de la escalera de referencias).
  // Máximo/Promedio/Mínimo elegibles.
  function scDefaultMode(pair) {
    return 'best';
  }
  CT.scModesFor = scModesFor;
  CT.scDefaultMode = scDefaultMode;

  // Chips de pares: settings.pairs + customPairs + el caso USD/USD (Zelle).
  function renderChips() {
    const cont = el('casos-chips');
    if (!cont) return;
    const chips = [];
    todasLasPares().forEach(function (p) {
      const on = pairKey(p) === S.pairKey;
      chips.push('<button type="button" class="btn btn-small' + (on ? ' btn-primary chip-active' : '') +
        '" data-pair="' + esc(pairKey(p)) + '">' + esc(pairCodigos(p)) + '</button>');
    });
    const zOn = S.pairKey === 'USD/USD';
    const z = '<button type="button" class="btn btn-small' + (zOn ? ' btn-primary chip-active' : '') +
      '" data-pair="USD/USD">USD/USD (Zelle)</button>';
    if (zOn) chips.push(z); else chips.unshift(z);
    cont.innerHTML = chips.join(' ');
    cont.querySelectorAll('[data-pair]').forEach(function (b) {
      b.addEventListener('click', function () { selectPair(b.dataset.pair); });
    });
  }

  function pairOfKey(key) {
    if (key === 'USD/USD') return ['USD', 'USD'];
    const parts = String(key || '').split('/');
    if (parts.length !== 2) return null;
    return todasLasPares().filter(function (p) {
      return (p[0] === parts[0] && p[1] === parts[1]) || (p[0] === parts[1] && p[1] === parts[0]);
    })[0] || null;
  }
  CT.pairOfKey = pairOfKey;

  function pairKey(pair) { return pair ? pair[0] + '/' + pair[1] : ''; }
  CT.pairKey = pairKey;

  // 4 modos por par = 2 direcciones (AB/BA) × 2 formas (forward "me depositan" /
  // reverse "necesito entregar", todos activos vía CTEngine.caseQuote con target).
  // USD/USD: forward (margen + override de entrega) e inverso (target => depósito).
  function modosFor(pair) {
    if (!pair) return [];
    if (pair[0] === 'USD' && pair[1] === 'USD') {
      return [
        { id: 'zelle-fwd', label: 'Recibo USD → entrego USD (Zelle)', dir: 'AB', _fwd: true, enabled: true },
        { id: 'zelle-rev', label: 'Necesito entregar USD, recibo USD (Zelle inverso)', dir: 'BA', _fwd: false, enabled: true }
      ];
    }
    const a = pair[0], b = pair[1];
    return [
      { id: 'ab-fwd', label: 'Me depositan ' + a + ' → entrego ' + b, dir: 'AB', _fwd: true, enabled: true },
      { id: 'ab-rev', label: 'Necesito ' + b + ' → me depositan ' + a, dir: 'AB', _fwd: false, enabled: true },
      { id: 'ba-fwd', label: 'Me depositan ' + b + ' → entrego ' + a, dir: 'BA', _fwd: true, enabled: true },
      { id: 'ba-rev', label: 'Necesito ' + a + ' → me depositan ' + b, dir: 'BA', _fwd: false, enabled: true }
    ];
  }
  CT.modosFor = modosFor;

  function selectPair(key) {
    S.pairKey = pairOfKey(key) ? key : 'USD/USD';
    const modos = modosFor(pairOfKey(S.pairKey)).filter(function (m) { return m.enabled; });
    // Modo por defecto coherente con el chip: el cliente deposita B del par (ba-fwd).
    const defId = defaultModoIdOf(pairOfKey(S.pairKey));
    S.modo = modos.filter(function (m) { return m.id === defId; })[0] || modos[0] || null;
    // Reset del panel de escenarios (3b/3c/3e) ANTES de saveCasoSel (P1: si el
    // reset va después, ct_caso guarda los modos/manuales del par ANTERIOR bajo
    // la clave del par nuevo y al recargar la manual de un par se aplica a otro).
    // Vuelve al default del par (Mejor) y a la comisión default de la config
    // (7 %; 8 % si el cliente deposita COP). Las tasas manuales son del par: se
    // limpian al cambiar.
    const scPair = pairOfKey(S.pairKey);
    S.scOriginMode = scDefaultMode(scPair);
    S.scDestMode = scDefaultMode(scPair);
    S.scOriginManual = null;
    S.scDestManual = null;
    const escOriginManual = el('casos-esc-origin-manual');
    if (escOriginManual) escOriginManual.value = '';
    const escDestManual = el('casos-esc-dest-manual');
    if (escDestManual) escDestManual.value = '';
    saveCasoSel();
    // Reset del formulario al cambiar par
    const montoEl = el('casos-monto');
    if (montoEl) montoEl.value = '';
    const resultEl = el('casos-resultado');
    if (resultEl) resultEl.innerHTML = '';
    const escCom = el('casos-esc-comision');
    if (escCom) {
      escCom.value = String(defaultCommissionPct(currenciesInPlay().currencyIn));
      // P2: el default del nuevo par manda: una edición previa (dataset.touched)
      // no debe sobrevivir al cambio de par.
      delete escCom.dataset.touched;
    }
    const obsEl = el('casos-obs');
    if (obsEl) obsEl.value = '';
    // Limpiar selects de cuenta para que no persista la selección del par anterior
    // (invalidar la moneda poblada: el próximo render vuelve a la primaria aunque
    // un lado del par nuevo comparta moneda con el par viejo, p. ej. VES/PEN → VES/COP).
    invalidarSeleccionCuentas();
    const inSel = el('casos-cuenta-in');
    if (inSel) inSel.value = '';
    const outSel = el('casos-cuenta-out');
    if (outSel) outSel.value = '';
    // Limpiar casilla de tercero (tercero off por defecto) y el nombre que la
    // acompaña: sin esto el nombre viejo viajaría al registro del par nuevo.
    const tercero = el('casos-tercero');
    if (tercero) tercero.checked = false;
    terceroNombre = '';
    pintarTerceroNombre('');
    // Limpiar margen Zelle
    const marginEl = el('casos-margin');
    if (marginEl) marginEl.value = '';
    // Limpiar warnings previos del banner
    banner();
    renderCasos();
  }
  CT.selectPair = selectPair;

  function renderModos() {
    const cont = el('casos-modos');
    if (!cont) return;
    const pair = pairOfKey(S.pairKey);
    const modos = modosFor(pair);
    cont.innerHTML = modos.map(function (m) {
      const active = S.modo && S.modo.id === m.id;
      return '<button type="button" class="btn btn-small' + (active ? ' btn-primary mode-active' : '') +
        '" data-modo="' + esc(m.id) + '">' + esc(m.label) + '</button>';
    }).join(' ');
    cont.querySelectorAll('[data-modo]').forEach(function (b) {
      b.addEventListener('click', function () {
        const m = modos.filter(function (mm) { return mm.id === b.dataset.modo; })[0];
        if (m) { S.modo = m; saveCasoSel(); renderCasos(); }
      });
    });
  }

  function currenciesInPlay() {
    const pair = pairOfKey(S.pairKey);
    if (!pair) return null;
    if (pair[0] === 'USD' && pair[1] === 'USD') return { currencyIn: 'USD', currencyOut: 'USD' };
    const dir = S.modo && S.modo.dir === 'BA' ? 'BA' : 'AB';
    return dir === 'AB' ? { currencyIn: pair[0], currencyOut: pair[1] } : { currencyIn: pair[1], currencyOut: pair[0] };
  }

  function defaultCommissionPct(id) {
    const s = S.ledger.settings;
    // Redondeo a 2 decimales: evita artefactos binarios (0.07 × 100 = 7.000…1).
    const v = id === 'COP' ? (s.commissionCop || 0.08) * 100 : (s.commissionDefault || 0.07) * 100;
    return Math.round(v * 100) / 100;
  }

  function primaryOf(code) {
    const list = S.ledger.accounts.filter(function (a) { return a.currency === code && !a.archived; });
    return list.filter(function (a) { return a.primary; })[0] || list[0] || null;
  }

  function accountOptions(code, selectedId, includeExternal) {
    const opts = [];
    if (includeExternal) opts.push('<option value=""' + (!selectedId ? ' selected' : '') + '>— externo (sin cuenta) —</option>');
    S.ledger.accounts.filter(function (a) { return a.currency === code && !a.archived; }).forEach(function (a) {
      opts.push('<option value="' + esc(a.id) + '"' + (a.id === selectedId ? ' selected' : '') + '>' +
        esc(a.name) + (a.primary ? ' · primaria' : '') + '</option>');
    });
    return opts.join('');
  }

  /* Moneda con la que se pobló por última vez cada select de cuenta (por lado).
   * Es la única huella que decide si la selección del usuario sobrevive a un
   * repintado; se invalida al cambiar de par y al iniciar una operación nueva
   * (ahí la selección anterior NO debe sobrevivir). */
  var _cuentasMoneda = { in: null, out: null };

  function invalidarSeleccionCuentas() { _cuentasMoneda = { in: null, out: null }; }

  function cuentaExiste(code, id) {
    if (!id) return false;
    return S.ledger.accounts.some(function (a) {
      return a.id === id && a.currency === code && !a.archived;
    });
  }

  function renderCuentaSelects() {
    if (S._resettingNewOp) return; // no repoblar selects durante "Iniciar nueva operación"
    const c = currenciesInPlay();
    if (!c) return;
    const inSel = el('casos-cuenta-in'), outSel = el('casos-cuenta-out');
    if (!inSel || !outSel) return;
    // Conservar la selección vigente del usuario por lado mientras la moneda de
    // ese lado no haya cambiado y el valor siga siendo una opción válida: este
    // repoblado corre en cada renderCasos()/renderTab('casos')/refreshRates()
    // (auto-refresh de 60 s, visibilitychange, online/offline, afterLedgerMutation)
    // y antes devolvía «— externo (sin cuenta) —» a la primaria en silencio, así
    // que el movimiento acababa saliendo de la cuenta primaria sin avisar.
    const prevIn = inSel.value, prevOut = outSel.value;
    const defIn = primaryOf(c.currencyIn), defOut = primaryOf(c.currencyOut);
    const selIn = (_cuentasMoneda.in === c.currencyIn && cuentaExiste(c.currencyIn, prevIn))
      ? prevIn
      : (defIn ? defIn.id : '');
    // `out` incluye «— externo (sin cuenta) —» (''), que siempre es válido.
    const outVigente = _cuentasMoneda.out === c.currencyOut &&
      (prevOut === '' || cuentaExiste(c.currencyOut, prevOut));
    const hasOutAccounts = S.ledger.accounts.some(function (a) { return a.currency === c.currencyOut && !a.archived; });
    const selOut = outVigente ? prevOut : (hasOutAccounts ? (defOut ? defOut.id : '') : '');
    inSel.innerHTML = accountOptions(c.currencyIn, selIn, false);
    outSel.innerHTML = accountOptions(c.currencyOut, selOut, true);
    inSel.value = selIn;
    outSel.value = selOut;
    _cuentasMoneda = { in: c.currencyIn, out: c.currencyOut };
  }

  // Panel EUR manual: solo visible si el caso involucra EUR y el snapshot no trae eurRef.
  function renderEurPanel() {
    const holder = el('casos-resultado');
    let panel = el('casos-eur-panel');
    const c = currenciesInPlay();
    const needsEur = !!(c && (c.currencyIn === 'EUR' || c.currencyOut === 'EUR'));
    const missing = needsEur && S.fx && S.fx.unitsPerUsd.EUR == null;
    if (!missing) { if (panel) panel.remove(); return; }
    if (panel) { panel.hidden = false; return; }
    panel = document.createElement('div');
    panel.id = 'casos-eur-panel';
    panel.className = 'card';
    panel.innerHTML =
      '<h2>EUR manual (el snapshot no trae eurRef)</h2>' +
      '<label for="eur-manual-usd">EUR por 1 USD (referencial)</label>' +
      '<input id="eur-manual-usd" type="number" inputmode="decimal" step="any" min="0" autocomplete="off" placeholder="Ej: 0,92">' +
      '<label for="eur-manual-ves">Bs por 1 EUR (informativo)</label>' +
      '<input id="eur-manual-ves" type="number" inputmode="decimal" step="any" min="0" autocomplete="off">' +
      '<button type="button" id="eur-manual-ok" class="btn btn-primary btn-big">Usar esta tasa EUR</button>';
    holder.appendChild(panel);
    const saved = readManualEur();
    el('eur-manual-usd').value = saved.eurUsd != null ? String(saved.eurUsd) : '';
    el('eur-manual-ves').value = saved.eurVes != null ? String(saved.eurVes) : '';
    el('eur-manual-ok').addEventListener('click', function () {
      const u = parseFloat(el('eur-manual-usd').value);
      const v = parseFloat(el('eur-manual-ves').value);
      if (!Number.isFinite(u) || u <= 0) { toast('La tasa EUR/USD manual debe ser un número > 0.'); return; }
      saveManualEur(u, Number.isFinite(v) && v > 0 ? v : null);
      toast('Tasa EUR manual aplicada.');
    });
  }

  function renderForm() {
    const c = currenciesInPlay();
    if (!c) return;
    const title = el('casos-titulo');
    if (title) title.textContent = 'Caso ' + (S.pairKey === 'USD/USD' ? 'USD/USD (Zelle)' : pairCodigos(pairOfKey(S.pairKey)));
    const montoLabel = el('casos-monto-label');
    if (montoLabel) {
      montoLabel.textContent = S.modo && !S.modo._fwd
        ? 'Tú entregas: ' + c.currencyOut + ' (monto objetivo a entregar)'
        : 'Cliente deposita: ' + c.currencyIn;
    }
    const zelleExtra = el('casos-zelle-extra');
    if (zelleExtra) zelleExtra.hidden = S.pairKey !== 'USD/USD';
    // En inverso la entrega la fija el monto: el override no aplica.
    const ovr = el('casos-override');
    if (ovr) ovr.disabled = !!(S.modo && !S.modo._fwd);
    // La comisión del caso es la del panel (casos-esc-comision): UNA sola fuente.
    // Init desde defaultCommissionPct (7 %; 8 % si el cliente deposita COP);
    // editable por operación: una vez tocada, los renders no la pisan.
    const escCom = el('casos-esc-comision');
    if (escCom && escCom.dataset.touched !== '1') {
      escCom.value = String(defaultCommissionPct(c.currencyIn));
    }
    renderModos();
    renderCuentaSelects();
  }

  /* Estado de la casilla «Tercero (25 % de la base)»: el motor sólo aplica el
   * 25 % con la casilla marcada (desmarcada → tercero 0 y el diezmo en cascada
   * sobre la base entera). Es el estado que viaja en `req.terceroOn` de TODA
   * cotización del caso (desglose, panel, recálculo del modal y registro), para
   * que lo mostrado y lo registrado salgan del mismo flag. */
  function terceroOn() {
    const t = el('casos-tercero');
    return !!(t && t.checked);
  }

  // Cotización legacy del caso Zelle (USD/USD): solo se usa ahí (desglose y
  // registro). Los pares fiat cotizan con quoteEscenario (caseQuoteScenario);
  // la comisión editable vive única en casos-esc-comision.
  function quoteCase() {
    const qSettings = Object.assign({}, S.ledger.settings);
    const monto = parseFloat(el('casos-monto') && el('casos-monto').value);
    const reverse = !!(S.modo && !S.modo._fwd);
    const marginRaw = parseFloat(el('casos-margin') && el('casos-margin').value);
    if (Number.isFinite(marginRaw) && marginRaw >= 0 && marginRaw < 100) qSettings.zelleMargin = marginRaw / 100;
    const reqZ = { pair: ['USD', 'USD'], terceroOn: terceroOn() };
    if (reverse) {
      reqZ.target = Number.isFinite(monto) ? monto : undefined; // inverso: la entrega queda fijada
    } else {
      reqZ.deposit = Number.isFinite(monto) ? monto : undefined;
      const overrideRaw = parseFloat(el('casos-override') && el('casos-override').value);
      reqZ.deliveredOverride = Number.isFinite(overrideRaw) && overrideRaw > 0 ? overrideRaw : undefined;
    }
    return globalThis.CTEngine.caseQuote(qSettings, S.fx, reqZ);
  }
  CT.quoteCase = quoteCase;

  // ==================== Cotización del panel de escenarios (3b) ====================

  /* ads del snapshot → motor: rateScenarios lee fx.pairs[cur].ads como un array
   * plano de {price,min,max,available} (adRateAt filtra min/max/available y usa
   * ad.price). El ORIGEN siempre usa la lista `compra` (asc) y el DESTINO la
   * lista `venta` (desc): se arma fx.pairs por cotización para no mezclar lados.
   * Sin ads para una moneda → la clave no va y el motor cae a la media FX. */
  function adsArrOf(code, side) {
    const p = S.rates && S.rates.pairs && S.rates.pairs[code];
    const arr = p && p.ads && p.ads[side];
    return Array.isArray(arr) ? arr : null;
  }

  function scenarioFx(origin, dest) {
    if (!S.fx) return null;
    if (!S.rates) return S.fx;
    const buy = adsArrOf(origin, 'compra');
    const sell = adsArrOf(dest, 'venta');
    if (!buy && !sell) return S.fx;
    const fx = Object.assign({}, S.fx);
    fx.pairs = {};
    if (buy) fx.pairs[origin] = { ads: buy };
    if (sell) fx.pairs[dest] = { ads: sell };
    return fx;
  }

  // req compartido del motor de escenarios: lo usan quoteEscenario (panel/desglose)
  // y registrarCaso (registro) — UNA sola cotización para ambos. Pasos:
  //   - modos de la matriz del panel: originMode/destMode (max/best/average/min);
  //   - tasas manuales del panel (3e): si el usuario activa una, manda sobre la
  //     del sistema (originManualRate/destManualRate);
  //   - comisión editable del panel en fracción (req.commissionPct);
  //   - casilla «Tercero (25 % de la base)» (req.terceroOn): marcada = 25 %,
  //     desmarcada = tercero 0 (estado de formulario, no se persiste);
  //   - monto compartido con el caso (forward = deposit, inverso = target +
  //     reversed:true, como exige el motor de escenarios).
  function scenarioReq() {
    syncManualRates();
    const reverse = !!(S.modo && !S.modo._fwd);
    const monto = parseFloat(el('casos-monto') && el('casos-monto').value);
    const req = {
      pair: pairOfKey(S.pairKey).slice(),
      direction: S.modo && S.modo.dir === 'BA' ? 'BA' : 'AB',
      originMode: S.scOriginMode,
      destMode: S.scDestMode,
      originManualRate: S.scOriginManual || undefined,
      destManualRate: S.scDestManual || undefined,
      terceroOn: terceroOn()
    };
    const comision = parseFloat(el('casos-esc-comision') && el('casos-esc-comision').value);
    if (Number.isFinite(comision) && comision >= 0 && comision <= 100) req.commissionPct = comision / 100;
    if (reverse) {
      req.target = monto;
      req.reversed = true;
    } else {
      req.deposit = monto;
    }
    return req;
  }

  // P2: parseo de las manuales del panel (mismo criterio que scenarioReq)
  // compartido por la cotización y el listener de persistencia: con #casos-monto
  // vacío la cotización aborta antes de scenarioReq, así que la persistencia debe
  // fijar S.scOriginManual/S.scDestManual por sí misma.
  function syncManualRates() {
    const omManual = parseFloat(el('casos-esc-origin-manual') && el('casos-esc-origin-manual').value);
    const dmManual = parseFloat(el('casos-esc-dest-manual') && el('casos-esc-dest-manual').value);
    S.scOriginManual = Number.isFinite(omManual) && omManual > 0 ? omManual : null;
    S.scDestManual = Number.isFinite(dmManual) && dmManual > 0 ? dmManual : null;
  }

  // Cotización del panel (y del desglose/registro): delega en
  // CTEngine.caseQuoteScenario.
  function quoteEscenario() {
    const pair = pairOfKey(S.pairKey);
    if (!globalThis.CTEngine || !S.fx || !S.ledger || !pair) {
      return { ok: false, error: 'Sin tasas del snapshot: no se puede cotizar. Pulsa Actualizar.' };
    }
    const c = currenciesInPlay();
    if (!c) return { ok: false, error: 'Par inválido.' };
    const reverse = !!(S.modo && !S.modo._fwd);
    const monto = parseFloat(el('casos-monto') && el('casos-monto').value);
    if (!Number.isFinite(monto) || monto <= 0) {
      return { ok: false, error: reverse ? 'Monto objetivo (a entregar) inválido.' : 'Monto a depositar inválido.' };
    }
    return globalThis.CTEngine.caseQuoteScenario(S.ledger.settings, scenarioFx(c.currencyIn, c.currencyOut), scenarioReq());
  }
  CT.quoteEscenario = quoteEscenario;

  function setEscenarioModo(side, mode) {
    if (side !== 'origin' && side !== 'dest') return false;
    // Matriz 3e: la misma fila de 4 modos (max/best/average/min) en cualquier par;
    // el 2% (conservative) ya no existe.
    if (!scModesFor(pairOfKey(S.pairKey)).some(function (m) { return m.id === mode; })) return false;
    // 3h exclusión mutua: elegir un modo limpia la tasa manual de ESE lado
    // (input vacío + S.*Manual=null): el modo vuelve a mandar, se recalcula y
    // se persiste la manual null en ct_caso. El otro lado no se toca.
    const manualIn = el(side === 'origin' ? 'casos-esc-origin-manual' : 'casos-esc-dest-manual');
    if (manualIn) manualIn.value = '';
    if (side === 'origin') {
      S.scOriginMode = mode;
      S.scOriginManual = null;
    } else {
      S.scDestMode = mode;
      S.scDestManual = null;
    }
    // P1: el cambio de modo del panel se persiste aquí (sin depender de que el
    // usuario toque después otro control que llame a saveCasoSel).
    saveCasoSel();
    renderEscenario();
    // P0: el desglose (#casos-resultado) cotiza con quoteEscenario, que depende de
    // los modos: repintarlo para que panel y desglose muestren la MISMA cifra y
    // registrarCaso no registre un quote distinto del que el usuario vio.
    if (S.pairKey) renderResultado();
    return true;
  }
  CT.setEscenarioModo = setEscenarioModo;

  // Tasa lateral por modo para los botones del panel (3f): la MISMA matriz
  // Máximo/Mejor/Promedio/Mínimo de la pestaña Tasas (compra origen / venta
  // destino). Solo se pinta una tasa del LIBRO: cuando el modo no tiene tasa
  // para ese lado (libro sin anuncio ejecutable o libro vacío → el motor
  // devuelve la media FX con source 'media(...)'), el chip muestra '—' y no se
  // disfraza la media de precio de anuncio. `refs` lleva, por lado, el tramo de
  // la escalera que usó «Mejor» (P2) para el title/aria-label del chip.
  function escLateralRates(pair, origin, dest) {
    if (!pair || !globalThis.CTEngine || !S.fx || !S.ledger) return null;
    const scn = globalThis.CTEngine.rateScenarios(
      S.ledger.settings, scenarioFx(origin, dest), [origin, dest], 'AB', 40, 'compra');
    const chipRate = function (s, side) {
      if (!s) return null;
      const rate = side === 'origin' ? s.originRate : s.destRate;
      const src = s[side + 'Source'];
      if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
      if (src && String(src).indexOf('media(') === 0) return null; // media FX ≠ precio del libro
      return rate;
    };
    const out = {};
    scModesFor(pair).forEach(function (m) {
      const s = scn && scn[m.id];
      const ro = chipRate(s, 'origin');
      const rd = chipRate(s, 'dest');
      out[m.id] = {
        origin: (typeof ro === 'number' && Number.isFinite(ro)) ? fmt(ro, Math.abs(ro) >= 1000 ? 2 : 4) : null,
        dest: (typeof rd === 'number' && Number.isFinite(rd)) ? fmt(rd, Math.abs(rd) >= 1000 ? 2 : 4) : null
      };
    });
    const best = scn && scn.best;
    const refOf = function (side) {
      if (!best) return null;
      const ref = side === 'origin' ? best.originRefUsd : best.destRefUsd;
      return (typeof ref === 'number' && Number.isFinite(ref)) ? ref : null;
    };
    return { rates: out, refs: { origin: refOf('origin'), dest: refOf('dest') } };
  }

  // Tramo superior de la escalera de «Mejor» (misma escalera del motor, P2):
  // el motivo del chip sin tasa es «no hay anuncio ejecutable hasta ese monto».
  function bestRefTopUsd() {
    const ladder = globalThis.CTEngine && globalThis.CTEngine.BEST_REF_LADDER;
    if (!Array.isArray(ladder) || !ladder.length) return null;
    const top = ladder[ladder.length - 1];
    return (typeof top === 'number' && Number.isFinite(top)) ? top : null;
  }

  function renderEscenarioButtons() {
    const scPair = pairOfKey(S.pairKey);
    const modes = scModesFor(scPair);
    const c = currenciesInPlay();
    const lateral = (c && scPair) ? escLateralRates(scPair, c.currencyIn, c.currencyOut) : null;
    const rates = lateral && lateral.rates;
    const refs = lateral && lateral.refs;
    [['origin', 'casos-esc-origin'], ['dest', 'casos-esc-dest']].forEach(function (row) {
      const side = row[0], cont = el(row[1]);
      if (!cont) return;
      const active = side === 'origin' ? S.scOriginMode : S.scDestMode;
      // 3h exclusión mutua: con tasa manual activa en el lado, NINGÚN botón de
      // modo aparece seleccionado (aria-pressed=false, sin mode-active) — la
      // manual manda. El modo último/default sigue guardado en S.*Mode y
      // vuelve a seleccionarse solo cuando el usuario borra la manual
      // (renderEscenarioButtons se repinta en cada evento input).
      const manualActive = (side === 'origin' ? S.scOriginManual : S.scDestManual) != null;
      cont.innerHTML = modes.map(function (m) {
        const on = !manualActive && m.id === active;
        const lr = (rates && rates[m.id]) ? rates[m.id][side] : null;
        // 3f: la tasa lateral (compra origen / venta destino) va DENTRO del
        // botón (compacto) y completa en el aria-label. Sin tasa del libro para
        // ese lado el chip muestra '—' (nunca la media FX disfrazada de anuncio).
        const chip = lr || '—';
        // P2: «Mejor» declara el tramo de la escalera que usó (por lado).
        const refUsd = (m.id === 'best' && refs) ? refs[side] : null;
        const refNote = (lr && refUsd != null) ? '· ref ' + fmt(refUsd, 0) + ' US$' : null;
        // P2: «Mejor» sin tasa dice la causa — ningún tramo de la escalera tiene
        // anuncio ejecutable en ese lado (libro vacío o libro que no cubre).
        const topUsd = (m.id === 'best' && !lr) ? bestRefTopUsd() : null;
        const noRung = topUsd != null ? 'sin anuncio ejecutable hasta ' + fmt(topUsd, 0) + ' US$' : null;
        const sideLabel = !c ? null : (side === 'origin'
          ? 'compra ' + c.currencyIn + (lr ? ' ' + lr + ' ' + c.currencyIn + '/US$' : ' sin tasa del libro')
          : 'venta ' + c.currencyOut + (lr ? ' ' + lr + ' ' + c.currencyOut + '/US$' : ' sin tasa del libro'));
        let aria = sideLabel ? m.label + ' — ' + sideLabel : null;
        if (aria && refNote) aria += ' ' + refNote;
        if (aria && noRung) aria += ' · ' + noRung;
        const title = refNote ? m.label + ' — ' + lr + ' ' + refNote
          : (noRung ? m.label + ' — ' + noRung : null);
        return '<button type="button" class="btn btn-small btn-sc' + (on ? ' mode-active' : '') +
          '" data-sc-side="' + side + '" data-sc-mode="' + m.id + '" aria-pressed="' + (on ? 'true' : 'false') + '"' +
          (title ? ' title="' + esc(title) + '"' : '') +
          (aria ? ' aria-label="' + esc(aria) + '"' : '') + '>' +
          esc(m.label) + ' <span class="sc-rate">' + esc(chip) + '</span></button>';
      }).join(' ');
      cont.querySelectorAll('[data-sc-side]').forEach(function (b) {
        b.addEventListener('click', function () {
          setEscenarioModo(b.dataset.scSide, b.dataset.scMode);
        });
      });
    });
  }

  // Panel 3b: dos filas de escenario + desglose con aria-live="polite" (el
  // resultado se recalcula en el sitio, sin recargar).
  function renderEscenario() {
    const card = el('casos-escenario-card');
    const out = el('casos-escenario');
    if (!card || !out) return;
    // Zelle (USD/USD) no tiene tasas FX: el panel no aplica. Sin snapshot tampoco.
    if (!S.pairKey || S.pairKey === 'USD/USD' || !S.fx || !S.ledger) {
      card.hidden = true;
      out.innerHTML = '';
      return;
    }
    card.hidden = false;
    // Normaliza los modos al par actual: un modo sin botón (p. ej. un 2% activo
    // guardado por una build anterior, o un modo desconocido) vuelve al default
    // del lado. Va antes de cotizar para que el desglose que
    // sigue use el modo normalizado.
    const scPair = pairOfKey(S.pairKey);
    if (!scModesFor(scPair).some(function (m) { return m.id === S.scOriginMode; })) S.scOriginMode = scDefaultMode(scPair);
    if (!scModesFor(scPair).some(function (m) { return m.id === S.scDestMode; })) S.scDestMode = scDefaultMode(scPair);
    const c = currenciesInPlay();
    const oLabel = el('casos-esc-origin-label'), dLabel = el('casos-esc-dest-label');
    if (c && oLabel) oLabel.textContent = 'Compra (origen): ' + c.currencyIn;
    if (c && dLabel) dLabel.textContent = 'Venta (destino): ' + c.currencyOut;
    renderEscenarioButtons();
    const monto = parseFloat(el('casos-monto') && el('casos-monto').value);
    if (!Number.isFinite(monto) || monto <= 0) {
      out.innerHTML = '<p class="muted hint">Ingresa el monto para cotizar el escenario.</p>';
      return;
    }
    const q = quoteEscenario();
    if (!q || !q.ok) {
      out.innerHTML = '<p class="warnline">⚠ ' + esc((q && q.error) || 'No se pudo cotizar el escenario: faltan tasas o ads.') + '</p>';
      return;
    }
    // Etiqueta de fuente de la tasa (bug 3d + 3e): el Promedio puede venir de la
    // media de los anuncios o del fallback a media FX; con tasa manual, manda la
    // que ingresó el usuario.
    const usdtNeto = q.grossUsd * (1 - q.commission);
    const rateSourceLabel = function (src) {
      if (!src) return '';
      if (src === 'manual') return ' · manual (manda la tasa ingresada)';
      if (src.indexOf('ad_average_') === 0) return ' · Promedio de anuncios';
      if (src.indexOf('media(') === 0) return ' · media FX (sin anuncios)';
      return '';
    };
    // Tramo de la escalera de «Mejor» por lado (P2): solo si el lado lo usó.
    const refSourceLabel = function (side) {
      const ref = q.rateInfo[side + 'RefUsd'];
      return (typeof ref === 'number' && Number.isFinite(ref)) ? ' · Mejor a ' + fmt(ref, 0) + ' US$' : '';
    };
    // Factor de seguridad por lado (3e): % aplicado vs la tasa del sistema;
    // positivo = descuento manual, negativo = recargo. Sin manual → sistema.
    const factorLabel = function (side) {
      if (q.rateInfo[side + 'ManualRate'] == null) return 'Tasa del sistema (sin manual)';
      return fmt(q.rateInfo[side + 'SecurityFactor'], 2) + ' % (sistema ' +
        fmt(q.rateInfo[side + 'SystemRate'], 4) + ' → manual ' + fmt(q.rateInfo[side + 'ManualRate'], 4) + ')';
    };
    const rows = [
      ['Tasa compra usada (origen)', fmt(q.rateInfo.originRate, 4) + ' ' + esc(c.currencyIn) + ' / US$' + rateSourceLabel(q.rateInfo.originSource) + refSourceLabel('origin')],
      ['Tasa venta usada (destino)', fmt(q.rateInfo.destRate, 4) + ' ' + esc(c.currencyOut) + ' / US$' + rateSourceLabel(q.rateInfo.destSource) + refSourceLabel('dest')],
      ['Factor de seguridad (origen)', factorLabel('origin')],
      ['Factor de seguridad (destino)', factorLabel('dest')],
      ['Comisión', fmt(q.commissionPct, 2) + ' %'],
      ['USDT bruto', fmtUsd(q.grossUsd)],
      ['USDT neto', fmtUsd(usdtNeto)],
      ['Moneda destino', esc(q.currencyOut)],
      ['Tasa pactada (efectiva)', fmt(q.rateInfo.effectiveRate, 8) + ' ' + esc(q.currencyOut) + ' / ' + esc(q.currencyIn)],
      ['Monto final', fmtMoney(q.delivered, q.currencyOut)]
    ];
    let html = '<div class="grid2">' + rows.map(function (row) {
      return '<div class="kv"><span class="k">' + esc(row[0]) + '</span><span class="v' +
        (row[0] === 'Monto final' ? ' big' : ' num') + '">' + row[1] + '</span></div>';
    }).join('') + '</div>';
    // Avisos del panel (3g + H5): el motor ya no emite warnings por modo (el
    // Máximo no es el tercer anuncio por plataforma), así que la lista llega
    // vacía y aquí solo se avisa del fallback a media FX del snapshot. El aviso
    // se construye leyendo la fuente REAL de cada lado
    // (rateInfo.originSource/destSource = 'media(<MON>/<compra|venta>)'): se
    // nombra la moneda y el lado que de verdad cayeron a la media, uno por lado
    // (nunca se culpa a la moneda origen por defecto). Con tasa manual la fuente
    // es 'manual' y ese lado no lleva aviso: la manual manda.
    const avisos = (q.rateInfo && Array.isArray(q.rateInfo.warnings)) ? q.rateInfo.warnings.slice() : [];
    const avisoMedia = function (src) {
      if (!src || String(src).indexOf('media(') !== 0) return null;
      const parts = /^media\(([^/]+)\/(compra|venta)\)$/.exec(src);
      if (!parts) return null;
      const cur = parts[1], side = parts[2];
      const rate = side === 'compra' ? q.rateInfo.originRate : q.rateInfo.destRate;
      return 'Sin anuncio ejecutable para ' + side + ' de ' + cur +
        ' (el libro no cubre el monto): se usa la media del snapshot ' + fmt(rate, 4) + '.';
    };
    [q.rateInfo.originSource, q.rateInfo.destSource].forEach(function (src) {
      const a = avisoMedia(src);
      if (a) avisos.push(a);
    });
    if (avisos.length) html += avisos.map(function (a) { return '<p class="warnline">⚠ ' + esc(a) + '</p>'; }).join('');
    out.innerHTML = html;
  }
  CT.renderEscenario = renderEscenario;

  // Utilidades orientadas a prueba/eventos: fijan modo y ejecutan registro.
  CT.setModo = function (id) {
    const modos = modosFor(pairOfKey(S.pairKey));
    const m = modos.filter(function (x) { return x.id === id && x.enabled; })[0];
    if (!m) return false;
    S.modo = m;
    saveCasoSel();
    renderForm();
    renderEscenario();
    renderResultado();
    return true;
 };
  CT.registrarCaso = registrarCaso;

  function adsFor(code) {
    const pairs = S.rates && S.rates.pairs;
    const pairObj = pairs && pairs[code];
    return pairObj && pairObj.ads ? pairObj.ads : null;
  }

  function snapshotLine() {
    const g = S.rates && S.rates.generatedAt ? formatUTC(S.rates.generatedAt) : '—';
    const c = S.rates && S.rates.generatedAtCaracas ? String(S.rates.generatedAtCaracas).replace('T', ' ').slice(0, 16) : '—';
    let origen;
    if (S.updateSource === 'local') origen = 'local (no publicado)';
    else if (S.updateSource === 'cache') origen = 'copia reciente ≤5 min';
    else if (S.fromCache) {
      const mins = Math.floor(ageMin(S.fetchedAt) || 0);
      origen = 'copia guardada hace ' + mins + ' min';
    } else if (S.updateSource) origen = S.updateSource;
    else origen = 'en vivo';
    return esc('Snapshot: ' + g + ' UTC · Caracas ' + (c === '—' ? '—' : c) + ' · fuente: ' + origen);
  }

  function formatUTC(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return String(d.getUTCFullYear()) + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(d.getUTCDate()).padStart(2, '0') + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' +
      String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
  }

  function relevantWarnings(q, c) {
    const av = [];
    const w = S.fx ? S.fx.warnings : [];
    w.forEach(function (x) {
      if (x.indexOf(c.currencyIn) >= 0 || x.indexOf(c.currencyOut) >= 0) av.push(x);
    });
    if (q.ok && !q.referencial) {
      // P2: la manual manda (igual que el panel) — si la tasa de un lado viene
      // del input manual (originManualRate/destManualRate), no se muestra el
      // aviso de “promedio del snapshot” de la entrega.
      const originManualWin = q.rateInfo && q.rateInfo.originManualRate != null;
      const destManualWin = q.rateInfo && q.rateInfo.destManualRate != null;
      if (!originManualWin && !destManualWin) {
        const ads = adsFor(c.currencyOut);
        const book = ads && ((ads.venta && ads.venta.length) || (ads.compra && ads.compra.length));
        if (!book) av.push('La entrega calcula con el promedio del snapshot: sin libro de anuncios disponible para ' + c.currencyOut + '.');
      }
    }
    return av;
  }

  const CASE_KEYS = { deposit: 'Cliente deposita', delivered: 'Tú entregas' };

  /* Textos derivados del quote (§9): los pinta el desglose inicial y los
   * reescribe updateDesgloseDerivados cuando se edita la VARIABLE, sin repintar
   * la tarjeta. Una sola fuente para el pintado y para la edición en vivo. */
  function derivadosDe(q, c, isZelle) {
    // §9.6: con importes fijos el neto sale de la tasa de la ENTREGA
    // (entregado / destRate), no de bruto × (1 − comisión): sólo así
    // bruto − neto coincide con la plusvalía que calcula el motor.
    const usdtNet = q.ok && !isZelle && Number.isFinite(q.grossUsd)
      ? (q.fixedAmounts === true && q.rateInfo && Number.isFinite(q.rateInfo.destRate) && q.rateInfo.destRate > 0
        ? q.delivered / q.rateInfo.destRate
        : q.grossUsd * (1 - (q.commission || 0)))
      : null;
    // Tasa pactada: en el quote del escenario (única fuente) es la efectiva; en
    // Zelle la fuente es el margen/override y en el legacy caseQuote el cross.
    const rate = q.ok && q.rateInfo && q.rateInfo.rateInPerOut != null
      ? fmt(q.rateInfo.rateInPerOut, 4) + ' ' + esc(c.currencyOut) + ' por ' + esc(c.currencyIn) + (q.referencial ? ' (referencial)' : '')
      : (q.ok && q.kind === 'scenario' && q.rateInfo && q.rateInfo.effectiveRate != null
        ? fmt(q.rateInfo.effectiveRate, 8) + ' ' + esc(c.currencyOut) + ' / ' + esc(c.currencyIn) + (q.referencial ? ' (referencial)' : '')
        : (q.ok && q.rateInfo && q.rateInfo.source ? esc(q.rateInfo.source) : '—'));
    return {
      tasa: { text: rate },
      'usdt-bruto': { text: isZelle ? fmtUsd(q.deposit) : fmtUsd(q.grossUsd) },
      'usdt-neto': { text: isZelle ? fmtUsd(q.delivered) : fmtUsd(usdtNet) },
      plusvalia: { text: fmtUsd(q.profitUsd), cls: q.profitUsd >= 0 ? 'pos' : 'neg' },
      diezmo: { text: fmtUsd(q.diezmo) },
      tercero: { text: fmtUsd(q.tercero) },
      neto: { text: fmtUsd(q.neto), cls: q.neto >= 0 ? 'pos' : 'neg' }
    };
  }

  /* Filas del desglose del caso. `field` convierte la fila en el importe
   * editable de §9 (ancla en una, variable en la otra) y `k` marca las filas
   * derivadas: updateDesgloseDerivados reescribe solo esas, sin innerHTML. */
  function casoRows(q, c) {
    const isZelle = S.pairKey === 'USD/USD';
    // Zelle no tiene tasas FX ni ancla/variable: sus importes siguen en spans.
    const editable = q.ok && q.kind === 'scenario';
    const d = derivadosDe(q, c, isZelle);
    const filaDer = function (label, key) {
      return { label: label, k: key, text: d[key].text, cls: d[key].cls };
    };
    const filaImporte = function (field, label, valor, cur) {
      return editable
        ? { label: label, field: field, value: numInput(valor, 2) }
        : { label: label, text: fmtMoney(valor, cur) };
    };
    return [
      // El desglose nombra la moneda explícitamente: nunca se presta a confusión
      // de dirección (el depósito siempre es currencyIn, la entrega currencyOut).
      filaImporte('deposit', CASE_KEYS.deposit + ': ' + c.currencyIn, q.deposit, c.currencyIn),
      filaImporte('delivered', CASE_KEYS.delivered + ': ' + c.currencyOut, q.delivered, c.currencyOut),
      filaDer('Tasa pactada', 'tasa'),
      filaDer('USDT bruto', 'usdt-bruto'),
      filaDer('USDT neto', 'usdt-neto'),
      filaDer('Plusvalía', 'plusvalia'),
      filaDer('Diezmo (10 %)', 'diezmo'),
      filaDer('Tercero (25 %)', 'tercero'),
      filaDer('Neto para mí', 'neto'),
      { label: 'Cuenta del depósito', text: nameOf(el('casos-cuenta-in') && el('casos-cuenta-in').value) },
      { label: 'Cuenta de la entrega', text: nameOf(el('casos-cuenta-out') && el('casos-cuenta-out').value) }
    ];
  }

  function nameOf(id) {
    const a = id && CTEngineAccount(id);
    return a ? a.name : '— externo —';
  }

  function CTEngineAccount(id) {
    const list = S.ledger ? S.ledger.accounts : [];
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  // ==================== §9: ANCLA + VARIABLE en el desglose ====================
  // Cada corrida tiene un ANCLA (depósito en forward, entrega en inverso) y una
  // VARIABLE (la otra). Editar la VARIABLE recotiza en vivo con los dos importes
  // del ancla intactos; editar el ANCLA equivale a abrir otra operación. El
  // ANCLA no se sobrescribe nunca desde aquí.

  function anclaField() { return S.modo && !S.modo._fwd ? 'delivered' : 'deposit'; }
  function variableField() { return S.modo && !S.modo._fwd ? 'deposit' : 'delivered'; }

  // Importe editable del desglose para un campo (null en Zelle: sin inputs).
  function casoInput(field) {
    const holder = el('casos-resultado');
    if (!holder || !holder.querySelectorAll) return null;
    const list = holder.querySelectorAll('[data-case-field]');
    for (let i = 0; i < list.length; i++) {
      if (list[i].dataset && list[i].dataset.caseField === field) return list[i];
    }
    return null;
  }

  // Importe del ANCLA que manda en la recotización: el input es lo que ve el
  // usuario; el quote vigente solo cubre el caso de que aún no esté pintado.
  function valorAncla() {
    const input = casoInput(anclaField());
    const v = input ? parseNumInput(input.value) : NaN;
    if (Number.isFinite(v) && v > 0) return v;
    if (_lastQuote && _lastQuote.ok) {
      return anclaField() === 'deposit' ? _lastQuote.deposit : _lastQuote.delivered;
    }
    return null;
  }

  /* Recotiza con la VARIABLE fijada y el ANCLA intacto (§9.6). Misma base que
   * scenarioReq (par, dirección, modos, manuales, comisión) más los dos importes
   * tal cual y sin target: el motor no re-deriva el ancla (engine §9,
   * deliveredFixed). `reversed` SÍ se conserva: con importes fijos sólo declara
   * el ancla del modo (inverso → 'delivered'). */
  function quoteConVariableFija(valor) {
    const c = currenciesInPlay();
    if (!globalThis.CTEngine || !S.ledger || !S.fx || !c) {
      return { ok: false, error: 'Sin tasas del snapshot: no se puede cotizar.' };
    }
    const ancla = valorAncla();
    if (ancla == null) return { ok: false, error: 'Falta el importe del ancla.' };
    // Los importes del caso se muestran con 2 decimales (numInput): la variable
    // se recotiza redondeada para que lo mostrado y lo registrado coincidan.
    const variable = Math.round(valor * 100) / 100;
    const req = scenarioReq(); // modos, manuales, comisión, tercero (+ monto del caso)
    req.terceroOn = terceroOn(); // casilla «Tercero (25 %)»: manda en la corrida fija
    delete req.target; // sin target el motor no re-deriva el ancla (deliveredFixed)
    if (anclaField() === 'deposit') {
      req.deposit = ancla;
      req.deliveredFixed = variable;
    } else {
      req.deposit = variable;
      req.deliveredFixed = ancla;
    }
    const q = globalThis.CTEngine.caseQuoteScenario(S.ledger.settings, scenarioFx(c.currencyIn, c.currencyOut), req);
    if (q && q.ok) {
      _lastQuote = q;
      updateDesgloseDerivados(q);
    }
    return q;
  }

  /* Edición en vivo (§9.2): reescribe SOLO las filas derivadas (data-k) y el
   * valor grande del modo. Nada de innerHTML: el foco y el texto a medio teclear
   * se conservan y el ANCLA no se toca. */
  function updateDesgloseDerivados(q) {
    const holder = el('casos-resultado');
    const c = currenciesInPlay();
    if (!holder || !c || !q || !q.ok || !holder.querySelectorAll) return;
    const d = derivadosDe(q, c, S.pairKey === 'USD/USD');
    const filas = holder.querySelectorAll('.kv[data-k]');
    for (let i = 0; i < filas.length; i++) {
      const kv = filas[i];
      const row = kv.dataset && d[kv.dataset.k];
      const v = kv.querySelector ? kv.querySelector('.v') : null;
      if (!row || !v) continue;
      v.textContent = row.text;
      // Las filas derivadas nunca son el destacado (el `big` es la VARIABLE).
      v.className = 'v num' + (row.cls ? ' ' + row.cls : '');
    }
    // Valor grande del modo = la VARIABLE. Con el foco dentro no se pisa el
    // texto tecleado (perdería el caret); fuera, se iguala al quote.
    const bigInput = casoInput(variableField());
    if (bigInput && document.activeElement !== bigInput) bigInput.value = numInput(q[variableField()], 2);
  }

  /* Casilla «Tercero (25 % de la base)» (B4): cambiarla recotiza en vivo por el
   * camino sin repintado de §9 — updateDesgloseDerivados reescribe solo las
   * filas derivadas (data-k) — así los dos importes del desglose y el foco
   * sobreviven, y el panel de escenarios se repinta. La corrida se rehace con
   * los importes que el usuario ve si venía de editar la VARIABLE (importes
   * fijos) y, si no, desde #casos-monto, como el resto del caso. */
  function aplicarTerceroOn() {
    if (!S.pairKey) return null;
    const variable = casoInput(variableField());
    const valorVariable = variable ? parseNumInput(variable.value) : NaN;
    const fijo = !!(_lastQuote && _lastQuote.ok && _lastQuote.fixedAmounts === true);
    let q;
    if (fijo && Number.isFinite(valorVariable) && valorVariable > 0) {
      q = quoteConVariableFija(valorVariable); // deja _lastQuote y los derivados
    } else {
      q = S.pairKey === 'USD/USD' ? quoteCase() : quoteEscenario();
      if (q && q.ok) {
        _lastQuote = q;
        updateDesgloseDerivados(q);
      }
    }
    if (q && q.ok) renderEscenario();
    return q;
  }

  /* Nombre de quien manda el trade con tercero (#casos-tercero-nombre): se anexa
   * al texto de la casilla y viaja a req.terceroNombre al registrar. */
  function pintarTerceroNombre(texto) {
    const span = el('casos-tercero-nombre');
    if (span) span.textContent = texto;
  }

  /* Modal pequeño «¿A nombre de quién?»: mismo patrón de overlay que
   * showConfirmDialog/hideConfirmDialog. El 25 % ya está aplicado al marcar la
   * casilla; el modal solo recoge el nombre y «Cancelar» desmarca y revierte. */
  function abrirDialogPersona() {
    const dialog = el('dialog-persona');
    const input = el('persona-nombre');
    if (input) input.value = terceroNombre || 'Chiqui';
    if (dialog) dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    if (input && input.focus) input.focus();
  }

  function cerrarDialogPersona() {
    const dialog = el('dialog-persona');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  // Input del desglose que originó el evento (delegación en el contenedor).
  function casoInputDe(ev) {
    const t = ev && ev.target;
    return t && t.dataset && t.dataset.caseField ? t : null;
  }

  /* ANCLA (§9.3): editarla es abrir otra operación → #casos-monto pasa a ser la
   * nueva ancla y se recotiza desde cero, así que la VARIABLE vuelve a su valor
   * calculado. Mismo mecanismo sin repintado que la VARIABLE: se reescriben los
   * dos importes y los spans derivados, NUNCA el innerHTML de la tarjeta, así que
   * el botón «Registrar operación» no muere bajo el blur del `input` y el clic
   * del usuario no se pierde. */
  function aplicarNuevoAncla(input) {
    const valor = parseNumInput(input.value);
    const monto = el('casos-monto');
    if (!Number.isFinite(valor) || valor <= 0 || !monto) return; // a medio teclear: no se toca nada
    monto.value = numInput(valor, 2);
    // Cotización desde cero desde el monto del caso: scenarioReq arma forward
    // (deposit = ancla) o inverso (target = ancla + reversed:true).
    const q = quoteEscenario();
    if (!q || !q.ok) return;
    _lastQuote = q;
    updateDesgloseDerivados(q); // VARIABLE + filas derivadas (sin innerHTML)
    // El ancla enfocada es la que se está tecleando: pisarla movería el caret y
    // rompería el número (4 → «4.00» → 4.000…); fuera del foco se sincroniza.
    const anclaInput = casoInput(anclaField());
    if (anclaInput && document.activeElement !== anclaInput) anclaInput.value = numInput(q[anclaField()], 2);
    renderEscenario();
  }

  // Al salir de la VARIABLE se normaliza el texto; si quedó vacía o en 0 se
  // restaura el importe del quote vigente (lo mostrado y lo registrado no pueden
  // divergir: confirmarOperacion registra los dos campos del desglose).
  function normalizarVariable(input) {
    const v = parseNumInput(input.value);
    const actual = _lastQuote && _lastQuote.ok ? _lastQuote[variableField()] : null;
    input.value = numInput(Number.isFinite(v) && v > 0 ? v : actual, 2);
  }

  // El ANCLA sigue la misma regla al perder el foco: un texto vacío o ≤ 0 no
  // puede quedar visible (es lo que se registra). Se restaura el importe del
  // quote vigente SIN recotizar: teclear un ancla válida ya recotizó en `input`.
  function normalizarAncla(input) {
    const v = parseNumInput(input.value);
    if (Number.isFinite(v) && v > 0) return;
    const actual = _lastQuote && _lastQuote.ok ? _lastQuote[anclaField()] : null;
    input.value = numInput(actual, 2);
  }

  /* Listeners del desglose (§9). Delegación en el contenedor: sobrevive a los
   * innerHTML de cada repintado, y dataset.bound evita acumular handlers porque
   * renderResultado corre muchas veces. */
  function bindCasoInputs(holder) {
    if (!holder || !holder.addEventListener || holder.dataset.bound) return;
    holder.dataset.bound = '1';
    holder.addEventListener('input', function (ev) {
      const input = casoInputDe(ev);
      if (!input) return;
      // ANCLA (§9.3): editar el ancla abre otra operación y se recotiza desde
      // cero sin repintar la tarjeta (el botón y el foco sobreviven).
      if (input.dataset.caseField === anclaField()) { aplicarNuevoAncla(input); return; }
      if (input.dataset.caseField !== variableField()) return;
      const v = parseNumInput(input.value);
      if (!Number.isFinite(v) || v <= 0) return; // a medio teclear: no se toca nada
      quoteConVariableFija(v);
    });
    holder.addEventListener('change', function (ev) {
      const input = casoInputDe(ev);
      if (!input) return;
      if (input.dataset.caseField === variableField()) { normalizarVariable(input); return; }
      if (input.dataset.caseField === anclaField()) normalizarAncla(input);
    });
  }

  // §9: mientras el foco está en un importe del desglose, un repintado completo
  // destruiría el nodo enfocado (foco y texto a medio teclear). Se sale sin
  // pintar: la edición de los dos importes va por updateDesgloseDerivados.
  function desgloseEnEdicion() {
    const active = document.activeElement;
    if (!active || !active.dataset || !active.dataset.caseField) return false;
    const holder = el('casos-resultado');
    for (let node = active; node; node = node.parentNode) if (node === holder) return true;
    return false;
  }

  function renderResultado() {
    const holder = el('casos-resultado');
    if (!holder) return;
    if (desgloseEnEdicion()) return;
    const c = currenciesInPlay();
    if (!c) { holder.innerHTML = ''; return; }
    if (!S.fx) {
      holder.innerHTML = '<div class="card"><p class="warnline">Sin tasas del snapshot: no se puede cotizar. Pulsa Actualizar.</p></div>';
      return;
    }
    // Una sola cotización: pares fiat usan el quote del panel de escenarios
    // (caseQuoteScenario, misma comisión/modos que ve el usuario); Zelle no
    // tiene tasas FX y mantiene su quoteCase legacy.
    const q = S.pairKey === 'USD/USD' ? quoteCase() : quoteEscenario();
    const reverse = !!(S.modo && !S.modo._fwd);
    // El destacado (v big) es la VARIABLE de §9: la fila que se edita.
    const bigField = variableField();
    const bigKey = reverse
      ? CASE_KEYS.deposit + ': ' + c.currencyIn
      : CASE_KEYS.delivered + ': ' + c.currencyOut;
    let html = '';
    if (!q.ok) {
      html = '<div class="card"><p class="warnline">⚠ ' + esc(q.error || 'No se pudo cotizar el caso.') + '</p></div>';
    } else {

      // === Balance check: verificar si las cuentas seleccionadas tienen saldo suficiente ===
      var inAccId = (el('casos-cuenta-in') && el('casos-cuenta-in').value) || null;
      var outAccId = (el('casos-cuenta-out') && el('casos-cuenta-out').value) || null;
      var eng = globalThis.CTEngine;
      var alertsHtml = '';

      // Check deposit account (inAccount) — cuánto necesita el caso
      var depositNeed = reverse ? null : q.deposit;
      var deliveredNeed = reverse ? q.delivered : null;
      if (depositNeed != null && inAccId) {
        var inBal = eng.accountBalance(S.ledger, inAccId);
        if (inBal && inBal.native < depositNeed - 1e-9) {
          var deficitIn = depositNeed - inBal.native;
          var inName = eng.accountById(S.ledger, inAccId) ? eng.accountById(S.ledger, inAccId).name : '—';
          var suggestions = findConversionsForDeficit(deficitIn, c.currencyIn, inAccId, q);
          alertsHtml += '<div class="card alert-insuf"><h3>⚠️ SALDO INSUFICIENTE</h3>';
          alertsHtml += '<p>Cuenta <strong>' + esc(inName) + '</strong> (' + c.currencyIn + '): saldo ' +
            esc(fmtMoney(inBal.native, c.currencyIn)) + ', el caso necesita ' + esc(fmtMoney(depositNeed, c.currencyIn)) +
            ' — <strong>faltan ' + esc(fmtMoney(deficitIn, c.currencyIn)) + '</strong></p>';
          if (suggestions.length) {
            alertsHtml += '<p><strong>Sugerencias de conversión (ordenadas por eficiencia):</strong></p>';
            alertsHtml += '<ul class="suggestion-list">' + suggestions.map(function (s) {
              return '<li>' + esc(s.text) +
                ' <button type="button" class="btn btn-small" data-conv-suggestion="' + esc(JSON.stringify(s)) + '">Usar esta conversión</button></li>';
            }).join('') + '</ul>';
          } else {
            alertsHtml += '<p class="muted hint">No se encontraron cuentas con saldo suficiente para cubrir el déficit.</p>';
          }
          alertsHtml += '<p class="muted hint">Puedes ignorar esta advertencia si el depósito se hace en efectivo o desde cuenta externa al sistema.</p>';
          alertsHtml += '</div>';
        }
      }

      // Check deliver account (outAccount) — cuánto se debe entregar
      if (deliveredNeed != null && outAccId) {
        var outBal = eng.accountBalance(S.ledger, outAccId);
        if (outBal && outBal.native < deliveredNeed - 1e-9) {
          var deficitOut = deliveredNeed - outBal.native;
          var outName = eng.accountById(S.ledger, outAccId) ? eng.accountById(S.ledger, outAccId).name : '—';
          var suggestions2 = findConversionsForDeficit(deficitOut, c.currencyOut, outAccId, q);
          alertsHtml += '<div class="card alert-insuf"><h3>⚠️ SALDO INSUFICIENTE</h3>';
          alertsHtml += '<p>Cuenta <strong>' + esc(outName) + '</strong> (' + c.currencyOut + '): saldo ' +
            esc(fmtMoney(outBal.native, c.currencyOut)) + ', el caso requiere entregar ' + esc(fmtMoney(deliveredNeed, c.currencyOut)) +
            ' — <strong>faltan ' + esc(fmtMoney(deficitOut, c.currencyOut)) + '</strong></p>';
          if (suggestions2.length) {
            alertsHtml += '<p><strong>Sugerencias de conversión:</strong></p>';
            alertsHtml += '<ul class="suggestion-list">' + suggestions2.map(function (s) {
              return '<li>' + esc(s.text) +
                ' <button type="button" class="btn btn-small" data-conv-suggestion="' + esc(JSON.stringify(s)) + '">Usar esta conversión</button></li>';
            }).join('') + '</ul>';
          }
          alertsHtml += '</div>';
        }
      }

      html = '<div class="card"><h2>Desglose del caso</h2>' +
        '<div class="grid2">' + casoRows(q, c).map(function (row) {
          const isBig = row.field ? row.field === bigField : row.label === bigKey;
          // §9: los dos importes son inputs; el resto sigue en spans, con data-k
          // en los derivados para refrescarlos sin repintar la tarjeta.
          if (row.field) {
            return '<div class="kv"><span class="k">' + esc(row.label) + '</span>' +
              '<input type="number" class="v num' + (isBig ? ' big' : '') + '" data-case-field="' + row.field +
              '" value="' + esc(row.value) + '" step="any" inputmode="decimal" aria-label="' + esc(row.label) + '"></div>';
          }
          const cls = (isBig ? ' big' : ' num') + (row.cls ? ' ' + row.cls : '');
          return '<div class="kv"' + (row.k ? ' data-k="' + row.k + '"' : '') + '><span class="k">' + esc(row.label) +
            '</span><span class="v' + cls + '">' + row.text + '</span></div>';
        }).join('') + '</div>' +
        '<p class="muted hint">' + snapshotLine() + '</p>';
      const avisos = relevantWarnings(q, c);
      if (avisos.length) html += avisos.map(function (a) { return '<p class="warnline">⚠ ' + esc(a) + '</p>'; }).join('');
      if (alertsHtml) html += alertsHtml;
      const btnText = S.pendingNewOp ? 'Iniciar nueva operación' : 'Registrar operación';
      html += '<button type="button" class="btn btn-primary btn-big" data-action="registrar"' + (S.pendingNewOp ? ' style="background:#00aa00"' : '') + '>' + btnText + '</button>' +
        '</div>';
    }
    holder.innerHTML = html;
    // El quote pintado es el quote vigente: lo consumen la edición en vivo (§9)
    // y el modal de confirmación, sin recotizar por su cuenta.
    if (q.ok) _lastQuote = q;
    bindCasoInputs(holder);
    // Bind conv-suggestion buttons
    holder.querySelectorAll('[data-conv-suggestion]').forEach(function (btn) {
      if (!btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', function () {
          try {
            var s = JSON.parse(btn.getAttribute('data-conv-suggestion'));
            executeConversionSuggestion(s);
          } catch (e) { avisoError('Error en la sugerencia', 'Error al procesar sugerencia: ' + e.message); }
        });
      }
    });
    renderEurPanel();
  }

  function registrarCaso() {
    try {
      const c = currenciesInPlay();
      if (!c) { avisoError('Error en el caso', 'Error: no se pudo identificar las monedas del caso.'); return; }
      // §9: con importes fijos (la VARIABLE se editó en el desglose) el modal
      // abre con el quote de la corrida, no con uno recotizado: se registra
      // exactamente lo que muestran los dos campos.
      const fijo = _lastQuote && _lastQuote.ok && _lastQuote.fixedAmounts === true;
      const q = fijo
        ? _lastQuote
        : (S.pairKey === 'USD/USD' ? quoteCase() : quoteEscenario());
      if (!q || !q.ok) { avisoError('No se pudo registrar', q && q.error || 'No se puede cotizar: no se puede registrar.'); return; }
      showConfirmDialog(q, c);
    } catch (e) {
      avisoError('No se pudo registrar', 'Error al intentar registrar: ' + e.message);
    }
  }
  CT.registrarCaso = registrarCaso;

  function bindCasos() {
    const addBtn = el('casos-addpair');
    if (addBtn && !addBtn.dataset.bound) {
      addBtn.dataset.bound = '1';
      addBtn.addEventListener('click', function () {
        const panel = el('casos-addpanel');
        if (!panel) return;
        panel.hidden = !panel.hidden;
        if (!panel.hidden) renderPairSelects();
      });
    }
    const addOk = el('casos-addpair-ok');
    if (addOk && !addOk.dataset.bound) {
      addOk.dataset.bound = '1';
      addOk.addEventListener('click', addCustomPair);
    }
    const addCancel = el('casos-addpair-cancel');
    if (addCancel && !addCancel.dataset.bound) {
      addCancel.dataset.bound = '1';
      addCancel.addEventListener('click', function () {
        const panel = el('casos-addpanel');
        if (panel) panel.hidden = true;
        const msg = el('casos-addpair-msg');
        if (msg) msg.textContent = '';
      });
    }
    ['casos-monto', 'casos-margin', 'casos-override', 'casos-esc-comision',
     'casos-esc-origin-manual', 'casos-esc-dest-manual'].forEach(function (id) {
      const f = el(id);
      if (f && !f.dataset.bound) {
        f.dataset.bound = '1';
        f.addEventListener('input', renderResultadoSafe);
      }
    });
    ['casos-esc-origin-manual', 'casos-esc-dest-manual'].forEach(function (id) {
      const f = el(id);
      if (f && !f.dataset.persistBound) {
        f.dataset.persistBound = '1';
        // P2: persiste ct_caso en el mismo evento input, pero parseando aquí
        // las manuales (syncManualRates): con #casos-monto vacío renderResultado
        // aborta sin llegar a scenarioReq y la manual quedaría sin guardar.
        f.addEventListener('input', function () {
          if (!S.pairKey) return;
          syncManualRates();
          saveCasoSel();
        });
      }
    });
    const escComInput = el('casos-esc-comision');
    if (escComInput && !escComInput.dataset.touchBound) {
      escComInput.dataset.touchBound = '1';
      escComInput.addEventListener('input', function () { escComInput.dataset.touched = '1'; });
    }
    const tercero = el('casos-tercero');
    if (tercero && !tercero.dataset.bound) {
      tercero.dataset.bound = '1';
      // B4: la casilla activa/desactiva el 25 % de verdad y recalcula en vivo
      // sin repintar el desglose (los inputs y el foco se conservan). Es estado
      // de FORMULARIO: no se persiste en ct_caso, así que vuelve desmarcada al
      // recargar o al cambiar de par (selectPair la limpia).
      // C: marcar la casilla significa «este trade TIENE tercero»: el 25 % se
      // aplica YA y el desglose queda al día mientras el modal está abierto; el
      // modal (#dialog-persona) solo recoge A QUIÉN va el trade.
      tercero.addEventListener('change', function () {
        if (!tercero.checked) {
          terceroNombre = '';
          pintarTerceroNombre('');
          cerrarDialogPersona(); // sin check no hay a quién nombrar: el modal no debe quedar abierto
          aplicarTerceroOn();
          return;
        }
        terceroNombre = 'Chiqui'; // valor por defecto, válido aunque no se toque el modal
        pintarTerceroNombre(' · ' + terceroNombre);
        aplicarTerceroOn();
        abrirDialogPersona();
      });
    }
    const personaOk = el('persona-ok');
    if (personaOk && !personaOk.dataset.bound) {
      personaOk.dataset.bound = '1';
      personaOk.addEventListener('click', function () {
        const input = el('persona-nombre');
        terceroNombre = ((input && input.value) || '').trim() || 'Chiqui';
        pintarTerceroNombre(' · ' + terceroNombre);
        cerrarDialogPersona();
        aplicarTerceroOn();
      });
    }
    const personaCancel = el('persona-cancel');
    if (personaCancel && !personaCancel.dataset.bound) {
      personaCancel.dataset.bound = '1';
      personaCancel.addEventListener('click', function () {
        const box = el('casos-tercero');
        if (box) box.checked = false;
        terceroNombre = '';
        pintarTerceroNombre('');
        cerrarDialogPersona();
        aplicarTerceroOn();
      });
    }
    const obs = el('casos-obs');
    if (obs && !obs.dataset.bound) {
      obs.dataset.bound = '1';
    }
    ['casos-cuenta-in', 'casos-cuenta-out'].forEach(function (id) {
      const s = el(id);
      if (s && !s.dataset.bound) {
        s.dataset.bound = '1';
        s.addEventListener('change', renderResultadoSafe);
      }
    });
    // Bind click delegado en el botón «Registrar operación» (siempre activo)
    const registrarHolder = el('casos-resultado');
    if (registrarHolder) {
      registrarHolder.addEventListener('click', function (ev) {
        try {
          const t = ev.target && ev.target.closest ? ev.target.closest('[data-action="registrar"]') : null;
          if (t) {
            if (S.pendingNewOp) {
              // Botón "Iniciar nueva operación": limpiar TODO y volver al inicio
              // Borrar localStorage de selección de caso para que no se restauren
              // los valores guardados (pairKey, modo, escenarios manuales, etc.)
              try { localStorage.removeItem(LS_CASO); sessionStorage.removeItem(LS_CASO); } catch (e) {}
              // También borrar tasa EUR manual si existe
              try { localStorage.removeItem(LS_EUR); } catch (e) {}
              S.pendingNewOp = false;
              S._resettingNewOp = true; // impedir que renderCuentaSelects repueble selects
              S.pairKey = null;
              S.modo = null;
              S.scOriginMode = null;
              S.scDestMode = null;
              S.scOriginManual = null;
              S.scDestManual = null;
              _lastQuote = null;
              hideConfirmDialog();
              // Operación nueva: la selección de cuentas anterior no sobrevive.
              invalidarSeleccionCuentas();
              // Limpiar todos los campos del formulario de casos
              const pairA = el('casos-pair-a'), pairB = el('casos-pair-b');
              if (pairA) pairA.selectedIndex = 0;
              if (pairB) pairB.selectedIndex = 0;
              const obs = el('casos-obs'); if (obs) obs.value = '';
              const margin = el('casos-margin'); if (margin) margin.value = '';
              const accIn = el('casos-cuenta-in'); if (accIn) accIn.selectedIndex = 0;
              const accOut = el('casos-cuenta-out'); if (accOut) accOut.selectedIndex = 0;
              const escOrigin = el('casos-esc-origin-manual'); if (escOrigin) escOrigin.value = '';
              const escDest = el('casos-esc-dest-manual'); if (escDest) escDest.value = '';
              const escComm = el('casos-esc-comision'); if (escComm) escComm.value = '';
              // Ocultar panel de escenarios
              const escCard = el('casos-escenario-card'); if (escCard) escCard.hidden = true;
              // Limpiar resultado
              const resultEl = el('casos-resultado'); if (resultEl) resultEl.innerHTML = '';
              // Re-renderizar el panel de casos para mostrar estado limpio
              renderCasos();
              S._resettingNewOp = false; // reactivar renderCuentaSelects
              // Scroll al inicio
              window.scrollTo({ top: 0, behavior: 'smooth' });
              toast('Operación iniciada. Selecciona una pareja para comenzar.');
            } else {
              registrarCaso();
            }
          }
        } catch (e) {
          avisoError('No se pudo registrar', 'Error al registrar: ' + e.message);
        }
      });
    }
    bindConfirmDialog();
  }

  // P1-fix (revisión 3h): syncManualRates ANTES de repintar — con #casos-monto
  // vacío quoteEscenario aborta sin llegar a scenarioReq y el listener de
  // persistencia corre después de este: sin el sync aquí, los botones de modo
  // quedarían repintados con la manual vieja (preset no deseleccionado).
  function renderResultadoSafe() { if (S.pairKey) { syncManualRates(); renderResultado(); renderEscenario(); } }
  CT.renderResultado = renderResultado;

  // ========== Modal de confirmación de operación (recálculo dinámico) ==========

  var _lastQuote = null; // quote actual para recalcular
  var _confirmOrigin = null; // currencyIn original
  var _confirmDest = null; // currencyOut original
  // Importes con los que el caso ABRIÓ el modal (no los recalculados): la
  // confirmación extra de «Cambio grande de monto» compara contra estos.
  var _confirmOriginal = null;
  // Umbral de desviación relativa (25 %) a partir del cual registrar exige una
  // segunda confirmación con la causa visible.
  var UMBRAL_CAMBIO_GRANDE = 0.25;
  // Último valor VISTO en cada input del modal (lo que el usuario tecleó o lo que
  // se rellenó al abrir/recalcular). `showConfirmDialog` los sincroniza con lo que
  // muestra: si no, el guard `inp.value !== lastX` se compara contra un valor viejo
  // (o contra nada) y puede ignorar un tecleo legítimo.
  var _lastConfirmDeposit = '';
  var _lastConfirmDelivered = '';
  // Campo que el usuario editó en el modal ('deposit' | 'delivered' | null).
  // Manda sobre el modo del caso: editar «Cliente deposita» fija el depósito
  // (forward) y editar «Tú entregas» fija el target (reverso), para que el
  // desglose y el movimiento registrado usen lo que el usuario tecleó.
  var _confirmEditado = null;
  // Registro en curso: un segundo clic en «Confirmar y registrar» (doble clic) no
  // debe producir un segundo movimiento ni un toast de error.
  var _registrandoConfirm = false;
  // Foto de las cuentas seleccionadas en el formulario al abrir el modal de
  // confirmación. Mientras el diálogo está abierto un auto-refresh puede
  // repoblar los selects; la operación debe salir de las cuentas que el usuario
  // vio al pulsar «Confirmar y registrar», no de lo que el refresh dejó puesto.
  var _pendingAcc = null;
  // Nombre de quien manda el trade cuando la casilla «Tercero» está marcada
  // (#dialog-persona, por defecto Chiqui). Es estado de FORMULARIO, como
  // terceroOn(): no se persiste; el nombre viaja al movimiento registrado.
  var terceroNombre = '';

  /**
   * Recalcula la cotización desde los valores del panel de escenarios,
   * modificando solo el monto indicado.
   * - 'deposit' → fija el depósito y deriva la entrega (forward), también en
   *   casos que abrieron en modo inverso.
   * - 'delivered' → fija el target y deriva el depósito (reversed:true).
   */
  function recalcQuote(confirmField, confirmValue) {
    if (!S.pairKey || !S.ledger || !S.fx) return null;
    if (!globalThis.CTEngine) return null;
    const pair = pairOfKey(S.pairKey);
    if (!pair) return null;
    const c = currenciesInPlay();
    if (!c) return null;

    // Construir request base igual que scenarioReq pero con el campo modificado
    syncManualRates();
    const req = {
      pair: pair.slice(),
      direction: S.modo && S.modo.dir === 'BA' ? 'BA' : 'AB',
      originMode: S.scOriginMode,
      destMode: S.scDestMode,
      originManualRate: S.scOriginManual || undefined,
      destManualRate: S.scDestManual || undefined,
      terceroOn: terceroOn(),
      // El quote que se recalcula aquí alimenta el registro: mismo nombre.
      terceroNombre: terceroOn() ? (terceroNombre || 'Chiqui') : ''
    };
    const comision = parseFloat(el('casos-esc-comision') && el('casos-esc-comision').value);
    if (Number.isFinite(comision) && comision >= 0 && comision <= 100) req.commissionPct = comision / 100;

    // El sentido del recálculo lo decide el CAMPO editado, no el modo del caso:
    // editar «Cliente deposita» fija el depósito y deriva la entrega (forward),
    // aunque el caso haya abierto en modo inverso; editar «Tú entregas» fija el
    // target y deriva el depósito (reversed:true), aunque el caso sea forward.
    const valor = parseNumInput(confirmValue);
    if (!Number.isFinite(valor) || valor <= 0) return null;
    if (confirmField === 'delivered') {
      req.target = valor;
      req.reversed = true;
    } else {
      req.deposit = valor;
    }

    const fx = scenarioFx(c.currencyIn, c.currencyOut);
    return globalThis.CTEngine.caseQuoteScenario(S.ledger.settings, fx, req);
  }

  /* Cuentas elegidas en los selects del caso: `in` = id o null; `out` = id o
   * null cuando el select está en «— externo (sin cuenta) —» (''). */
  function leerCuentasSeleccionadas() {
    const inEl = el('casos-cuenta-in'), outEl = el('casos-cuenta-out');
    return {
      in: (inEl && inEl.value) || null,
      out: (outEl && outEl.value) || null
    };
  }

  /**
   * Muestra el diálogo de confirmación con la cotización actual
   * y permite modificar deposit o delivered.
   */
  function showConfirmDialog(q, c) {
    _lastQuote = q;
    _confirmOrigin = c.currencyIn;
    _confirmDest = c.currencyOut;
    _pendingAcc = leerCuentasSeleccionadas();
    const dialog = el('dialog-confirm-op');
    if (!dialog) { avisoError('Error en el caso', 'ERROR: dialog element not found!'); return; }
    const depositInput = el('confirm-deposit');
    const deliveredInput = el('confirm-delivered');
    if (!depositInput || !deliveredInput) { avisoError('Error en el caso', 'ERROR: inputs not found!'); return; }

    // numInput (no fmtEN): un <input type="number"> rechaza "26,784.00" y queda vacío.
    depositInput.value = numInput(q.deposit, 2);
    deliveredInput.value = numInput(q.delivered, 2);
    _lastConfirmDeposit = depositInput.value;
    _lastConfirmDelivered = deliveredInput.value;
    _confirmEditado = null;
    _confirmOriginal = { deposit: q.deposit, delivered: q.delivered };

    renderConfirmBreakdown(q, c);
    // Al abrir los dos campos traen importes válidos del quote: se puede confirmar.
    setConfirmOkDisabled(false);

    dialog.hidden = false;
    dialog.scrollIntoView({ behavior: 'smooth' });
    // Activar overlay y bloquear fondo
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function hideConfirmDialog() {
    const dialog = el('dialog-confirm-op');
    if (dialog) dialog.hidden = true;
    const msg = el('confirm-msg');
    if (msg) msg.textContent = '';
    _lastQuote = null;
    _pendingAcc = null;
    _confirmOriginal = null;
    _lastConfirmDeposit = '';
    _lastConfirmDelivered = '';
    _confirmEditado = null;
    // Desactivar overlay y desbloquear fondo
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* Motivo legible de un importe rechazado del modal de confirmación. `label` es el
   * rótulo visible del campo («Cliente deposita» / «Tú entregas»); devuelve '' si el
   * valor sirve (número finito > 0). */
  function motivoImporteInvalido(label, raw) {
    const n = parseNumInput(raw);
    if (!Number.isFinite(n)) {
      return '«' + label + '» está vacío o no es un número. Escribe un monto mayor que cero.';
    }
    if (n <= 0) return '«' + label + '» debe ser mayor que cero.';
    return '';
  }

  /* «Confirmar y registrar» se deshabilita mientras algún campo del modal esté vacío
   * o inválido, y se rehabilita cuando el recálculo vuelve a producir un desglose
   * válido con los dos importes. */
  function setConfirmOkDisabled(disabled) {
    const okBtn = el('confirm-ok');
    if (okBtn) okBtn.disabled = !!disabled;
  }

  /* Estado de error del modal de confirmación: el motivo queda en #confirm-msg y el
   * desglose se sustituye por el aviso, para que las cifras del quote anterior no
   * sigan a la vista de un monto que ya no se puede registrar. */
  function renderConfirmInvalido(motivo) {
    const msg = el('confirm-msg');
    if (msg) { msg.textContent = motivo; msg.className = 'warnline'; }
    const bd = el('confirm-breakdown');
    if (bd) {
      bd.innerHTML = '<p class="warnline">⚠ Monto inválido: ' + esc(motivo) +
        ' El desglose se recalcula cuando el monto es válido.</p>';
    }
  }

  function renderConfirmBreakdown(q, c) {
    const bd = el('confirm-breakdown');
    if (!bd) return;
    if (!q || !q.ok) { bd.innerHTML = '<p class="warnline">No se pudo calcular.</p>'; return; }

    const isZelle = S.pairKey === 'USD/USD';
    // Misma fórmula que derivadosDe (§9.6): con importes fijos el neto es
    // entregado / destRate para que bruto − neto = plusvalía.
    const usdtNet = q.ok && !isZelle && Number.isFinite(q.grossUsd)
      ? (q.fixedAmounts === true && q.rateInfo && Number.isFinite(q.rateInfo.destRate) && q.rateInfo.destRate > 0
        ? q.delivered / q.rateInfo.destRate
        : q.grossUsd * (1 - (q.commission || 0)))
      : null;

    const rate = q.ok && q.rateInfo && q.rateInfo.rateInPerOut != null
      ? fmt(q.rateInfo.rateInPerOut, 4) + ' ' + esc(c.currencyOut) + ' por ' + esc(c.currencyIn)
      : (q.ok && q.rateInfo && q.rateInfo.effectiveRate != null
        ? fmt(q.rateInfo.effectiveRate, 8) + ' ' + esc(c.currencyOut) + ' / ' + esc(c.currencyIn)
        : '—');

    const rows = [
      ['Cliente deposita', fmtMoney(q.deposit, c.currencyIn)],
      ['Tú entregas', fmtMoney(q.delivered, c.currencyOut)],
      ['Tasa pactada', rate],
      ['USDT bruto', fmtUsd(q.grossUsd)],
      ['USDT neto', fmtUsd(usdtNet)],
      ['Plusvalía', fmtUsd(q.profitUsd), q.profitUsd >= 0 ? 'pos' : 'neg'],
      ['Diezmo (10 %)', fmtUsd(q.diezmo)],
      ['Tercero (25 %)', fmtUsd(q.tercero)],
      ['Neto para mí', fmtUsd(q.neto), q.neto >= 0 ? 'pos' : 'neg']
    ];

    bd.innerHTML = rows.map(function (r) {
      var cls = 'num' + (r[2] ? ' ' + r[2] : '');
      return '<div class="kv"><span class="k">' + esc(r[0]) + '</span><span class="v ' + cls + '">' + r[1] + '</span></div>';
    }).join('');
  }

  function bindConfirmDialog() {
    const depositInput = el('confirm-deposit');
    const deliveredInput = el('confirm-delivered');
    const okBtn = el('confirm-ok');
    if (okBtn && !okBtn.dataset.bound) {
      okBtn.dataset.bound = '1';
      okBtn.addEventListener('click', confirmarOperacion);
    }
    const cancelBtn = el('confirm-cancel');
    if (cancelBtn && !cancelBtn.dataset.bound) {
      cancelBtn.dataset.bound = '1';
      cancelBtn.addEventListener('click', function () { hideConfirmDialog(); });
    }
    // Detectar qué campo cambió y recalcularel otro (latches _lastConfirmDeposit /
    // _lastConfirmDelivered, que showConfirmDialog sincroniza al abrir el modal).
    ['confirm-deposit', 'confirm-delivered'].forEach(function (id) {
      const inp = el(id);
      if (!inp || inp.dataset.bound) return;
      inp.dataset.bound = '1';
      const esDeposito = id === 'confirm-deposit';
      const label = esDeposito ? 'Cliente deposita' : 'Tú entregas';
      const otroInput = esDeposito ? deliveredInput : depositInput;
      inp.addEventListener('input', function () {
        if (!S.pairKey || !S.ledger || !S.fx) return;
        const q = _lastQuote;
        if (!q || !q.ok) return;
        const c = currenciesInPlay();
        if (!c) return;
        // El aviso se limpia aquí; el repintado de error no depende de que
        // #confirm-msg exista (lo hace renderConfirmInvalido).
        const msg = el('confirm-msg');
        if (msg) { msg.textContent = ''; msg.className = 'muted hint'; }

        /* Campo inválido o recálculo fallido: se ANULA la contraparte. Vaciar el otro
         * input (asignar .value no dispara `input`, así que no hay recálculo en falso)
         * y limpiar su `last*` evita dos cosas: que quede a la vista la cifra vieja del
         * otro lado, y que el guard `inp.value !== lastX` ignore el próximo valor
         * válido si coincide con el que estaba antes. «Confirmar y registrar» se
         * deshabilita hasta que los dos importes vuelvan a ser válidos. */
        function anularContraparte(motivo) {
          otroInput.value = '';
          if (esDeposito) _lastConfirmDelivered = ''; else _lastConfirmDeposit = '';
          _confirmEditado = null;
          renderConfirmInvalido(motivo);
          setConfirmOkDisabled(true);
        }

        if (esDeposito && inp.value !== _lastConfirmDeposit) {
          _lastConfirmDeposit = inp.value;
          _lastConfirmDelivered = '';
          // Recalcular delivered: deposit fijo, delivered se calcula
          const motivo = motivoImporteInvalido(label, inp.value);
          if (motivo) { anularContraparte(motivo); return; }
          const rq = recalcQuote('deposit', parseNumInput(inp.value));
          if (!rq || !rq.ok) {
            anularContraparte(rq ? (rq.error || 'Error al recalcular.') : 'No se puede recalcular.');
            return;
          }
          deliveredInput.value = numInput(rq.delivered, 2);
          _lastConfirmDelivered = deliveredInput.value;
          _confirmEditado = 'deposit';
          renderConfirmBreakdown(rq, c);
          setConfirmOkDisabled(false);
        } else if (!esDeposito && inp.value !== _lastConfirmDelivered) {
          _lastConfirmDelivered = inp.value;
          _lastConfirmDeposit = '';
          // Recalcular deposit: target fijo, deposit se calcula (reversed)
          const motivo = motivoImporteInvalido(label, inp.value);
          if (motivo) { anularContraparte(motivo); return; }
          const rq = recalcQuote('delivered', parseNumInput(inp.value));
          if (!rq || !rq.ok) {
            anularContraparte(rq ? (rq.error || 'Error al recalcular.') : 'No se puede recalcular.');
            return;
          }
          depositInput.value = numInput(rq.deposit, 2);
          _lastConfirmDeposit = depositInput.value;
          _confirmEditado = 'delivered';
          renderConfirmBreakdown(rq, c);
          setConfirmOkDisabled(false);
        }
      });
    });
  }

  /* Desviación relativa de un importe respecto al original del caso. Sin original
   * (> 0) no hay nada que comparar: 0. */
  function desvioRelativo(nuevo, original) {
    if (!Number.isFinite(nuevo) || !(original > 0)) return 0;
    return Math.abs(nuevo - original) / original;
  }

  /* Frase de causa de un campo que se apartó más del 25 % del importe original del
   * caso; '' si la desviación no supera el umbral. Porcentaje redondeado a entero y
   * mismos importes formateados que el desglose (fmtMoney con la moneda del caso). */
  function causaCambioGrande(label, original, nuevo, code) {
    const desvio = desvioRelativo(nuevo, original);
    if (desvio <= UMBRAL_CAMBIO_GRANDE) return '';
    const pct = Math.round(desvio * 100);
    return 'El monto de «' + label + '» cambió de ' + fmtMoney(original, code) + ' a ' +
      fmtMoney(nuevo, code) + ' (' + pct + ' % ' + (nuevo < original ? 'menos' : 'más') + ').';
  }

  /* Causa legible de un cambio grande (> 25 %) respecto de los importes con los que
   * el caso abrió el modal (_confirmOriginal). '' cuando el cambio es chico o no hay
   * original con qué comparar. Si los dos campos se apartaron, van las dos frases. */
  function causaCambioGrandeMensaje(finalDeposit, finalDelivered, c) {
    if (!_confirmOriginal || !c) return '';
    return [
      causaCambioGrande('Cliente deposita', _confirmOriginal.deposit, finalDeposit, c.currencyIn),
      causaCambioGrande('Tú entregas', _confirmOriginal.delivered, finalDelivered, c.currencyOut)
    ].filter(Boolean).join(' ');
  }

  /**
   * Confirma y registra la operación actual con los valores mostrados
   * en el diálogo de confirmación (que pueden haber sido recalculados).
   */
  function confirmarOperacion() {
    // Anti doble clic: con el diálogo ya cerrado (el primer clic registró) o un
    // registro en curso no hay nada que confirmar, y tampoco es un error del usuario.
    const opDialog = el('dialog-confirm-op');
    if (!opDialog || opDialog.hidden || _registrandoConfirm) return;
    // Confirmación de la app pendiente (p. ej. «Cambio grande de monto» ya abierta:
    // #dialog-confirm tapa el modal): un segundo clic no la reabre ni registra.
    if (_confirmActionCb) return;
    const q = _lastQuote;
    if (!q || !q.ok) { avisoError('No se pudo registrar', 'No hay cotización válida para registrar.'); return; }
    const c = currenciesInPlay();
    if (!c) return;

    // Leer valores actuales del diálogo (pueden haber sido recalculados)
    const depositInput = el('confirm-deposit');
    const deliveredInput = el('confirm-delivered');
    if (!depositInput || !deliveredInput) return;

    // Verificar que se puedan registrar los valores actuales
    // El motor de escenarios necesita: si deposit cambió → modo forward;
    // si delivered cambió → modo reverse. Usar la lógica de recalc para obtener
    // un quote válido y luego construir el request con esos valores.
    const finalDeposit = parseNumInput(depositInput.value);
    const finalDelivered = parseNumInput(deliveredInput.value);
    // ≤ 0 también se rechaza: recalcQuote() lo rechaza, pero el request llegaría
    // al motor y recotizaría con el monto de referencia → se registraría un
    // movimiento con importes distintos a los mostrados en el diálogo.
    // El aviso visible es el modal de alerta de la app (un toast quedaría tapado
    // por el overlay del diálogo, que sigue abierto para que el usuario corrija).
    const motivos = [
      motivoImporteInvalido('Cliente deposita', depositInput.value),
      motivoImporteInvalido('Tú entregas', deliveredInput.value)
    ].filter(Boolean).join(' ');
    if (motivos) {
      showMessageAction({ title: 'Monto inválido', message: motivos, okLabel: 'Entendido', danger: true });
      return;
    }

    /* Cambio > 25 % respecto de los importes con los que abrió el modal: todavía NO se
     * registra. Se pide una segunda confirmación con la causa exacta; «Sí, registrar»
     * ejecuta el mismo registro de siempre y «Cancelar» solo cierra #dialog-confirm
     * (closeConfirmAction preserva overlay y body.modal-open porque #dialog-confirm-op
     * sigue visible), así el usuario corrige el monto sin perder el diálogo. */
    const causa = causaCambioGrandeMensaje(finalDeposit, finalDelivered, c);
    if (causa) {
      showConfirmAction({
        title: 'Cambio grande de monto',
        message: causa + ' ¿Confirmás registrar la operación con ese cambio?',
        okLabel: 'Sí, registrar',
        danger: true
      }, function () { registrarOperacionConfirmada(finalDeposit, finalDelivered); });
      return;
    }

    registrarOperacionConfirmada(finalDeposit, finalDelivered);
  }

  /* Registro efectivo de la operación confirmada en el modal: arma el request con los
   * importes finales y ejecuta CTEngine.executeCase + save + toast + repintados. Lo
   * comparten el camino directo (cambio ≤ 25 %) y el que pasa por la confirmación
   * extra de «Cambio grande de monto», para que el movimiento sea exactamente el mismo. */
  function registrarOperacionConfirmada(finalDeposit, finalDelivered) {
    if (_registrandoConfirm) return;
    const q = _lastQuote;
    const c = currenciesInPlay();
    if (!q || !q.ok || !c) return;

    // Campo que el usuario editó en el modal (manda sobre el modo del caso):
    // `deposit` fija el depósito y deriva la entrega (forward); `delivered` fija
    // el target y deriva el depósito (reverso). Si los dos importes volvieron al
    // original no hay edición y se registra la cotización original del caso.
    const origDeposit = _lastQuote.deposit;
    const origDelivered = _lastQuote.delivered;
    const depositChanged = Math.abs(finalDeposit - origDeposit) > 0.01;
    const deliveredChanged = Math.abs(finalDelivered - origDelivered) > 0.01;
    const cambio = depositChanged || deliveredChanged;
    // Fallback si los importes llegan sin evento `input` (asignación directa):
    // el único campo que se apartó del original es el editado.
    const editado = !cambio ? null : (_confirmEditado ||
      (depositChanged && !deliveredChanged ? 'deposit'
        : (deliveredChanged && !depositChanged ? 'delivered' : null)));

    // Construir request final con los valores confirmados
    const obs = (el('casos-obs') && el('casos-obs').value) || '';
    // Cuentas capturadas al abrir el modal (no se releen de los selects: un
    // auto-refresh pudo repoblarlos mientras el diálogo estaba abierto).
    const acc = _pendingAcc || leerCuentasSeleccionadas();
    const inAcc = acc.in;
    const outAcc = acc.out;
    const execState = Object.assign({}, S.ledger, { settings: Object.assign({}, S.ledger.settings) });

    let req, fx;
    if (S.pairKey === 'USD/USD') {
      // Zelle: cotización legacy
      const reverse = !!(S.modo && !S.modo._fwd);
      const marginRaw2 = parseFloat(el('casos-margin') && el('casos-margin').value);
      if (Number.isFinite(marginRaw2) && marginRaw2 >= 0 && marginRaw2 < 100) execState.settings.zelleMargin = marginRaw2 / 100;
      if (reverse) {
        req = {
          pair: ['USD', 'USD'],
          target: _lastQuote.delivered,
          terceroOn: terceroOn(),
          date: todayISO(),
          depositAccount: inAcc,
          deliverAccount: outAcc,
          note: (obs || undefined)
        };
      } else {
        req = {
          pair: ['USD', 'USD'],
          deposit: _lastQuote.deposit,
          deliveredOverride: _lastQuote.overridden ? _lastQuote.delivered : undefined,
          terceroOn: terceroOn(),
          date: todayISO(),
          depositAccount: inAcc,
          deliverAccount: outAcc,
          note: (obs || undefined)
        };
      }
      fx = S.fx;
    } else {
      // Escenario: usar los valores confirmados (pueden ser recalc o user-entered)
      const reverse = !!(S.modo && !S.modo._fwd);

      req = scenarioReq(); // modos, manual rates, comisión, tercero
      req.terceroOn = terceroOn(); // casilla «Tercero (25 %)» del desglose vigente
      req.date = todayISO();

      if (_lastQuote && _lastQuote.fixedAmounts === true) {
        // §9: corrida con importes fijos (la VARIABLE se editó en el desglose) →
        // se registra exactamente lo que muestran los dos campos: el ancla y el
        // importe fijado, sin target (el motor no re-deriva el ancla) y con
        // `reversed` para que meta.case.ancla declare el modo (§9).
        delete req.target; // sin target el motor no re-deriva el ancla
        req.deposit = cambio ? finalDeposit : _lastQuote.deposit;
        req.deliveredFixed = cambio ? finalDelivered : _lastQuote.delivered;
      } else if (editado === 'deposit') {
        // «Cliente deposita» editado → forward (deposit → delivered): sin target
        // ni reversed el motor no re-deriva el depósito desde la entrega previa,
        // aunque el caso haya abierto en modo inverso.
        delete req.target;
        delete req.reversed;
        req.deposit = finalDeposit;
      } else if (editado === 'delivered') {
        // «Tú entregas» editado → target fijo (reverso): el motor deriva el
        // depósito y conserva exactamente la entrega tecleada.
        delete req.deposit;
        req.target = finalDelivered;
        req.reversed = true;
      } else if (cambio) {
        // Ambos importes cambiaron sin campo editado identificable (asignación
        // directa): conservar el comportamiento previo según el modo del caso.
        req.deposit = finalDeposit;
        req.target = finalDelivered;
        if (reverse) { req.reversed = true; }
      }
      // Si ninguno cambió, req ya tiene el monto original de scenarioReq

      req.depositAccount = inAcc;
      req.deliverAccount = outAcc;
      req.note = obs || undefined;
      fx = scenarioFx(c.currencyIn, c.currencyOut);
    }

    // Nombre de quien manda el trade (C): viaja al meta.case del movimiento.
    // Sin casilla marcada no hay tercero y el nombre no se guarda.
    req.terceroNombre = terceroOn() ? (terceroNombre || 'Chiqui') : '';

    // Botón deshabilitado mientras se registra: el finally lo restaura también en el
    // camino de error, que deja el diálogo abierto para reintentar.
    const okBtn = el('confirm-ok');
    _registrandoConfirm = true;
    if (okBtn) okBtn.disabled = true;
    try {
      const r = globalThis.CTEngine.executeCase(execState, fx, req);
      globalThis.CTEngine.save(S.ledger);
      hideConfirmDialog();
      toast('Operación registrada (movimiento #' + r.movement.seq + ').');
      // Resetear estado para permitir nueva operación
      S.pendingNewOp = true;
      renderCuentas();
      renderBalance();
      renderHistorico();
      renderResultado();
    } catch (e) {
      avisoError('No se pudo registrar', 'No se pudo registrar: ' + e.message);
    } finally {
      _registrandoConfirm = false;
      if (okBtn) okBtn.disabled = false;
    }
  }
  CT.confirmarOperacion = confirmarOperacion;
  // Lectura del quote vigente (el que pinta el desglose): lo comparten la
  // edición en vivo de §9 y el modal; expuesto para inspección y pruebas.
  CT.lastQuote = function () { return _lastQuote; };

  function renderPairSelects() {
    const a = el('casos-pair-a'), b = el('casos-pair-b');
    if (!a || !b) return;
    const codes = globalThis.CTEngine ? globalThis.CTEngine.CURRENCIES : [];
    const opts = codes.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
    a.innerHTML = opts; b.innerHTML = opts;
    a.value = 'VES'; b.value = 'EUR';
  }

  function addCustomPair() {
    const a = el('casos-pair-a'), b = el('casos-pair-b');
    const msg = el('casos-addpair-msg');
    if (!a || !b) return;
    const ca = a.value, cb = b.value;
    if (!ca || !cb) return;
    if (ca === cb) { if (msg) msg.textContent = 'Elegí dos monedas distintas.'; return; }
    if (todasLasPares().some(function (p) { return (p[0] === ca && p[1] === cb) || (p[0] === cb && p[1] === ca); })) {
      if (msg) msg.textContent = 'El par ya está en tu lista.';
      return;
    }
    S.ledger.settings.customPairs.push([ca, cb]);
    globalThis.CTEngine.save(S.ledger);
    if (msg) msg.textContent = 'Par ' + ca + '/' + cb + ' agregado.';
    const panel = el('casos-addpanel');
    if (panel) panel.hidden = true;
    renderChips();
  }

  // Render principal de la pestaña Casos (lazy + en cada actualización de tasas).
  function renderCasos() {
    if (!S.pairKey) {
      // Estado inicial determinista: si hay selección guardada (par+modo) se
      // restaura; si no, VES/PEN con “Me depositan PEN → entrego Bs” (ba-fwd).
      const saved = readCasoSel();
      if (saved && saved.modoId) {
        S.pairKey = saved.pairKey;
        S.modo = modosFor(pairOfKey(S.pairKey)).filter(function (m) { return m.enabled && m.id === saved.modoId; })[0] || null;
      }
      // 3e: restaurar modos de la matriz + tasas manuales del panel (mismo ct_caso).
      if (saved) {
        if (saved.scOriginMode) S.scOriginMode = saved.scOriginMode;
        if (saved.scDestMode) S.scDestMode = saved.scDestMode;
        S.scOriginManual = saved.scOriginManual || null;
        S.scDestManual = saved.scDestManual || null;
      }
      const omIn = el('casos-esc-origin-manual');
      if (omIn) omIn.value = S.scOriginManual != null ? String(S.scOriginManual) : '';
      const dmIn = el('casos-esc-dest-manual');
      if (dmIn) dmIn.value = S.scDestManual != null ? String(S.scDestManual) : '';
      if (!S.pairKey) S.pairKey = pairKey(todasLasPares()[0]) || 'USD/USD';
      if (!S.modo) {
        const defId = defaultModoIdOf(pairOfKey(S.pairKey));
        const modos = modosFor(pairOfKey(S.pairKey)).filter(function (m) { return m.enabled; });
        S.modo = modos.filter(function (m) { return m.id === defId; })[0] || modos[0] || null;
      }
      saveCasoSel();
    }
    if (!S.fx) { // sin snapshot todavía: chips visibles, resultado vacío
      renderChips();
      const holder = el('casos-resultado');
      if (holder) holder.innerHTML = '<div class="card"><p class="muted hint">Cargando tasas…</p></div>';
      return;
    }
    renderChips();
    renderForm();
    renderEscenario();
    renderResultado();
  }
  CT.renderCasos = renderCasos;
  CT.parts.casos = renderCasos;
  // ==================== CUENTAS ====================

  function renderCuentas() {
    if (!S.ledger) return;
    const avisos = el('cuentas-avisos');
    if (avisos) {
      avisos.innerHTML = S.ledger.accounts
        .map(function (a) { return a.currency; })
        .filter(function (c, i, arr) { return arr.indexOf(c) === i; })
        .filter(function (c) { return S.fx && S.fx.unitsPerUsd[c] == null && globalThis.CTEngine.CURRENCIES.indexOf(c) >= 0 && c !== 'USD'; })
        .map(function (c) { return '<p class="warnline">⚠ Sin tasa publicada para ' + esc(c) + ': su balance no se valora en USD (saldo nativo intacto).</p>'; })
        .join('');
    }
    const cont = el('cuentas-lista');
    if (!cont) return;
    const eng = globalThis.CTEngine;
    // Reparto negocio/personal de cada cuenta, derivado de `meta.ambito` de sus movimientos.
    const ambitos = eng.ambitoPorCuenta(S.ledger);
    // Un ámbito negativo (p. ej. `Tuyo: US$ -110,00`) significa que el otro lo financió: el
    // signo solo no se entiende, así que el importe va en .neg y una línea aparte lo explica.
    const ambMoney = function (v, code) {
      const txt = esc(fmtMoney(v, code));
      return v < 0 ? '<span class="neg">' + txt + '</span>' : txt;
    };
    cont.innerHTML = S.ledger.accounts.map(function (a) {
      const b = eng.accountBalance(S.ledger, a.id);
      const amb = ambitos[a.id] || { negocio: 0, personal: 0, sinMarca: 0 };
      const usd = S.fx && S.fx.unitsPerUsd[a.currency] != null ? b.native / S.fx.unitsPerUsd[a.currency] : null;
      return '<div class="card"><h2>' + esc(a.name) +
        (a.archived ? ' (archivada)' : '') + '</h2>' +
        '<div class="rowline"><span class="name">' + esc(a.currency) + ' · ' + esc(kindLabel(a.kind)) +
        (a.country ? ' · ' + esc(a.country) : '') + '</span><span class="val num">' + esc(fmtMoney(b.native, a.currency)) + '</span></div>' +
        '<div class="rowline"><span class="name">Valor USD</span><span class="val num">' + esc(usd != null ? fmtUsd(usd) : '—') + '</span></div>' +
        '<div class="rowline"><span class="name">Apertura · créditos · débitos</span><span class="val num">' +
        esc(fmtMoney(b.opening, a.currency) + ' · +' + fmt(b.credits, 2) + ' · −' + fmt(b.debits, 2)) + '</span></div>' +
        '<div class="rowline"><span class="name">De eso, del negocio</span><span class="val num">' +
        ambMoney(amb.negocio, a.currency) + ' · Tuyo: ' + ambMoney(amb.personal, a.currency) + '</span></div>' +
        (amb.personal < 0
          ? '<div class="rowline"><span class="name muted">Usaste del negocio</span><span class="val num neg">' +
            esc(fmtMoney(Math.abs(amb.personal), a.currency)) + '</span></div>'
          : '') +
        (amb.negocio < 0
          ? '<div class="rowline"><span class="name muted">El negocio usó de lo tuyo</span><span class="val num neg">' +
            esc(fmtMoney(Math.abs(amb.negocio), a.currency)) + '</span></div>'
          : '') +
        (Math.abs(amb.sinMarca) > 1e-9
          ? '<div class="rowline"><span class="name muted">Sin clasificar</span><span class="val num' +
            (amb.sinMarca < 0 ? ' neg' : '') + '">' +
            esc(fmtMoney(amb.sinMarca, a.currency)) + '</span></div>'
          : '') +
        (a.primary && !a.archived ? '<p class="muted hint">Primaria de ' + esc(a.currency) + '.</p>' : '') +
        (a.archived
          ? '<button type="button" class="btn btn-small" data-ajustar="' + esc(a.id) + '">Ajustar saldo</button>' +
            '<button type="button" class="btn btn-small" data-act="unarchive" data-id="' + esc(a.id) + '">Reactivar</button>'
          : '<button type="button" class="btn btn-small" data-ajustar="' + esc(a.id) + '">Ajustar saldo</button>' +
            (a.primary
              ? '<button type="button" class="btn btn-small" data-act="unprimary" data-id="' + esc(a.id) + '">Quitar primaria</button>'
              : '<button type="button" class="btn btn-small" data-act="primary" data-id="' + esc(a.id) + '">Hacer primaria</button>') +
            '<button type="button" class="btn btn-small btn-danger" data-act="archive" data-id="' + esc(a.id) + '">Archivar</button>') +
        '</div>';
    }).join('') || '<p class="muted hint">Sin cuentas.</p>';
    cont.querySelectorAll('[data-act]').forEach(function (b) {
      if (b.dataset.boundAcc) return;
      b.dataset.boundAcc = '1';
      b.addEventListener('click', function () { accountAction(b.dataset.act, b.dataset.id); });
    });
    // Renderizar alertas de cuentas negativas
    renderAlertasCuentas();
  }

  CT.renderCuentas = renderCuentas;
  CT.parts.cuentas = renderCuentas;
  // Handlers usados por los botones inline del panel de alertas (escapados del IIFE).
  globalThis.abrirAporte = abrirAporte;
  globalThis.abrirFlujoInterno = abrirFlujoInterno;

  function kindLabel(k) {
    return { bank: 'banco', cash: 'efectivo', exchange: 'exchange', wallet: 'billetera' }[k] || (k || '—');
  }

  // 'opening' no es legible para el usuario; los demás tipos se muestran tal cual.
  function tipoLabel(t) {
    return { opening: 'Apertura' }[t] || t;
  }

  // === Módulo de alertas de cuentas negativas y flujo interno ===

  /**
   * Detecta cuentas con saldo negativo y retorna array de alertas.
   * @returns {Array<{accountId:string, accountName:string, currency:string, balance:number, deficit:number}>}
   */
  function detectarAlertasCuentas() {
    var alerts = [];
    if (!S.ledger) return alerts;
    var eng = globalThis.CTEngine;
    S.ledger.accounts.forEach(function (acc) {
      if (acc.archived) return;
      var bal = eng.accountBalance(S.ledger, acc.id);
      if (bal && bal.native < -0.01) {
        alerts.push({
          accountId: acc.id,
          accountName: acc.name,
          currency: acc.currency,
          balance: bal.native,
          deficit: Math.abs(bal.native)
        });
      }
    });
    return alerts;
  }

  /* Avisos INFORMATIVOS del mes anterior (sin botón de acción), calculados desde
   * `todayISO()`:
   *   a) el mes anterior tiene movimientos pero no se guardó su tasa de cierre, así que
   *      su corte usará la tasa de hoy;
   *   b) el mes anterior tiene movimientos y no está cerrado (su `periods[mes]` no trae
   *      `closedAt`): cerrarlo bloquea registrar movimientos con fecha de ese mes.
   * Sin movimientos en el mes anterior no hay nada que avisar y la barra sigue igual. */
  function avisosMesAnterior() {
    var avisos = [];
    if (!S.ledger || !Array.isArray(S.ledger.movements)) return avisos;
    var mes = mesAnteriorId(todayISO().slice(0, 7));
    var hayMovs = S.ledger.movements.some(function (m) {
      return typeof m.date === 'string' && m.date.slice(0, 7) === mes;
    });
    if (!hayMovs) return avisos;
    var snap = leerSnapshotsTasas()[mes];
    if (!snap || !snap.unitsPerUsd) {
      avisos.push('⚠ El mes ' + mes + ' no tiene tasa de cierre guardada. El corte de ese mes usará la tasa de hoy.');
    }
    var periodo = S.ledger.periods && S.ledger.periods[mes];
    if (!periodo || !periodo.closedAt) {
      var mesNum = Number(mes.slice(5, 7));
      avisos.push('ⓘ ' + (MESES[mesNum - 1] || mes) + ' ' + mes.slice(0, 4) +
        ' no está cerrado. Cerrarlo bloquea registrar movimientos con fecha de ese mes.');
    }
    return avisos;
  }

  /** Abre el modal de alertas: mismo patrón de overlay que los demás modales. */
  function abrirAlertasModal() {
    var dialog = el('dialog-alertas');
    if (!dialog) return;
    dialog.hidden = false;
    var overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  /** Cierra el modal de alertas. Lo usan «Cerrar» y los botones de las tarjetas,
   * que abren el modal de capital con el mismo overlay: alertas → aporte sin dos
   * modales peleando. */
  function cerrarAlertasModal() {
    var dialog = el('dialog-alertas');
    if (dialog) dialog.hidden = true;
    var overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* ---------- Modal de confirmación reutilizable (#dialog-confirm) ----------
   * La app no usa diálogos nativos del navegador (el confirm() de la ventana): toda
   * acción que necesita un «¿seguro?» abre este modal con el estilo de la app. Mismo
   * patrón de overlay que los demás modales; Cancelar cierra sin ejecutar y OK ejecuta la
   * acción una sola vez, ya con el modal cerrado. */
  var _confirmActionCb = null;
  /* ¿El overlay ya estaba activo (otro modal visible debajo) al abrir #dialog-confirm? */
  var _confirmActionOverlayPrevio = false;

  /* Modales amplios que pueden quedar abiertos DEBAJO de #dialog-confirm y que el
   * propio aviso tapa. Se consulta solo cuando #dialog-confirm ya estaba visible y se
   * reemplaza su contenido: así se distingue un reemplazo normal de un aviso sobre otro
   * modal. (Cuando #dialog-confirm no estaba abierto, basta el overlay activo.) */
  var MODALES_BAJO_AVISO = ['dialog-alertas', 'dialog-capital-wrap', 'dialog-confirm-op', 'dialog-pago-persona'];
  function hayModalDebajoDeAviso() {
    for (var i = 0; i < MODALES_BAJO_AVISO.length; i++) {
      var d = el(MODALES_BAJO_AVISO[i]);
      if (d && d.hidden === false) return true;
    }
    // #dialog-sync y #dialog-token-tasas se rastrean por bandera (no por el DOM)
    // para no depender de que el stub de los tests los inicialice ocultos.
    if (_syncModalOpen || _tokenTasasAbierto) return true;
    return false;
  }

  /** Abre el modal. `opts.title` / `opts.message` / `opts.okLabel` y `opts.danger` (OK en
   * rojo para acciones destructivas) son opcionales; `onOk` corre al confirmar.
   * Con `opts.hideCancel = true` funciona como aviso de un solo botón OK (por defecto
   * «Entendido»), sin callback: `showMessageAction()` lo envuelve. */
  function showConfirmAction(opts, onOk) {
    opts = opts || {};
    _confirmActionCb = typeof onOk === 'function' ? onOk : null;
    var title = el('dialog-confirm-title');
    if (title) title.textContent = opts.title || 'Confirmar';
    var msg = el('dialog-confirm-message');
    if (msg) msg.textContent = opts.message || '';
    var ok = el('dialog-confirm-ok');
    if (ok) {
      ok.textContent = opts.okLabel || (opts.hideCancel ? 'Entendido' : 'Confirmar');
      ok.classList.remove('btn-primary');
      ok.classList.remove('btn-danger');
      ok.classList.add(opts.danger ? 'btn-danger' : 'btn-primary');
    }
    var cancel = el('dialog-confirm-cancel');
    if (cancel) cancel.hidden = !!opts.hideCancel;
    var dialog = el('dialog-confirm');
    var yaAbierto = !!(dialog && dialog.hidden === false);
    /* Si el overlay ya estaba activo (otro modal abierto debajo), al cerrar este aviso
     * se conservan overlay y body.modal-open para ese modal subyacente. Si #dialog-confirm
     * ya estaba visible y no hay otro modal debajo, es un reemplazo del mismo aviso (se
     * conserva el estado previo para no perder el modal que hubiera debajo). */
    var ov = el('modal-overlay');
    var overlayActivo = !!(ov && ov.classList && ov.classList.contains('active'));
    if (yaAbierto) {
      _confirmActionOverlayPrevio = overlayActivo && (_confirmActionOverlayPrevio || hayModalDebajoDeAviso());
    } else {
      _confirmActionOverlayPrevio = overlayActivo;
    }
    if (dialog) dialog.hidden = false;
    if (ov) ov.classList.add('active');
    document.body.classList.add('modal-open');
  }
  CT.showConfirmAction = showConfirmAction;

  /** Aviso de un solo botón OK sobre el mismo modal (#dialog-confirm): oculta Cancelar
   * y no ejecuta callback al cerrar. */
  function showMessageAction(opts) {
    var o = Object.assign({}, opts || {}, { hideCancel: true });
    showConfirmAction(o);
  }
  CT.showMessageAction = showMessageAction;

  /* Avisos de ERROR de acciones explícitas: mantienen el toast (compatibilidad) y
   * abren además el modal de alerta de la app (un solo «Entendido» en danger), para
   * que el motivo no se pierda a los 3,2 s. Si ya hay un aviso abierto, el mismo
   * #dialog-confirm se reemplaza: no se apilan modales.
   * Tabla de títulos por contexto (el mensaje del modal es el motivo exacto):
   *   Casos / registro       → Error en la sugerencia · Error en el caso · No se pudo registrar
   *   Conversión             → No se pudo registrar la conversión
   *   Ajuste de saldo        → No se pudo guardar el saldo
   *   Tesorería / compensar  → No se pudo compensar · Datos inválidos
   *   Préstamos / cobro      → No se pudo crear el préstamo · No se pudo cobrar · Datos inválidos · No se pudo registrar
   *   Histórico              → No se pudo registrar la reversa · No se pudo cerrar el mes */
  function avisoError(titulo, mensaje) {
    var texto = String(mensaje == null ? '' : mensaje);
    toast(texto);
    showMessageAction({ title: titulo, message: texto, okLabel: 'Entendido', danger: true });
  }
  CT.avisoError = avisoError;

  /** Cierra el modal sin ejecutar la acción pendiente. Si el overlay ya estaba activo
   * al abrir el aviso (#dialog-capital-wrap, #dialog-confirm-op, #dialog-pago-persona,
   * #dialog-saldo-cuenta, #dialog-prestamo, #dialog-cobro, #dialog-compensar…), ese
   * modal sigue debajo: no quita overlay ni body.modal-open. */
  function closeConfirmAction() {
    var dialog = el('dialog-confirm');
    if (dialog) dialog.hidden = true;
    if (!_confirmActionOverlayPrevio) {
      var overlay = el('modal-overlay');
      if (overlay) overlay.classList.remove('active');
      document.body.classList.remove('modal-open');
    }
    _confirmActionOverlayPrevio = false;
    _confirmActionCb = null;
  }
  CT.closeConfirmAction = closeConfirmAction;

  /** Bind único de los dos botones del modal; guarda por `data-bound` porque los
   * handlers de las acciones pueden repintar la UI sin reabrir el modal. */
  function bindConfirmAction() {
    var ok = el('dialog-confirm-ok');
    if (ok && !ok.dataset.bound) {
      ok.dataset.bound = '1';
      ok.addEventListener('click', function () {
        var cb = _confirmActionCb;
        closeConfirmAction();
        if (cb) {
          try { cb(); } catch (e) { toast('No se pudo completar: ' + e.message); }
        }
      });
    }
    var cancel = el('dialog-confirm-cancel');
    if (cancel && !cancel.dataset.bound) {
      cancel.dataset.bound = '1';
      cancel.addEventListener('click', closeConfirmAction);
    }
  }

  /** Alertas de integridad del libro (`CTEngine.alertasMovimientos`): patas faltantes en
   * movimientos de dos patas y patas sin cuenta. Sin motor (o sin libro) no hay nada que
   * alertar y la forma del resultado se mantiene igual. */
  function detectarAlertasMovimientos() {
    var eng = globalThis.CTEngine;
    if (!S.ledger || !eng || typeof eng.alertasMovimientos !== 'function') {
      return { sinContrapartida: [], sinCuenta: [], total: 0 };
    }
    return eng.alertasMovimientos(S.ledger);
  }

  /* Tarjetas informativas de cada movimiento alertado: máximo 5 por grupo y «… y N más»
   * al final para no inundar la barra. Sin botones: no hay acción que ofrecer. */
  var MAX_TARJETAS_MOVIMIENTO = 5;

  function tarjetasAlertasMovimiento(lista, textoDe) {
    var visibles = lista.slice(0, MAX_TARJETAS_MOVIMIENTO);
    var html = visibles.map(function (a) {
      return '<div class="alert-card alert-info">' + esc(textoDe(a)) + '</div>';
    }).join('');
    var resto = lista.length - visibles.length;
    if (resto > 0) html += '<div class="alert-card alert-info">… y ' + resto + ' más</div>';
    return html;
  }

  /**
   * Renderiza la fila de alertas y las tarjetas del modal.
   * La fila se oculta solo si no hay NADA que avisar: ni cuentas en negativo, ni avisos
   * del mes anterior, ni alertas de integridad de movimientos (`alertasMovimientos`).
   * Las tarjetas se pintan aunque el modal esté cerrado: el conteo y el contenido
   * quedan listos para el «Ver».
   */
  function renderAlertasCuentas() {
    var wrap = el('alertas-wrap');
    var panel = el('alertas-panel');
    if (!panel) return;
    var ver = el('alertas-ver');
    if (ver && !ver.dataset.bound) {
      ver.dataset.bound = '1';
      ver.addEventListener('click', abrirAlertasModal);
    }
    var cerrar = el('alertas-cerrar');
    if (cerrar && !cerrar.dataset.bound) {
      cerrar.dataset.bound = '1';
      cerrar.addEventListener('click', cerrarAlertasModal);
    }
    var alerts = detectarAlertasCuentas();
    var avisosMes = avisosMesAnterior();
    var movs = detectarAlertasMovimientos();
    if (!alerts.length && !avisosMes.length && !movs.total) {
      if (wrap) wrap.hidden = true;
      panel.innerHTML = '';
      return;
    }
    if (wrap) wrap.hidden = false;
    var resumen = el('alertas-resumen');
    if (resumen) {
      var cuenta = alerts.length
        ? '⚠ ' + alerts.length + ' ' + (alerts.length === 1 ? 'alerta' : 'alertas') + ' de cuenta'
        : '';
      var sinCuenta = movs.sinCuenta.length
        ? movs.sinCuenta.length + ' ' + (movs.sinCuenta.length === 1 ? 'movimiento' : 'movimientos') + ' sin cuenta'
        : '';
      var sinContra = movs.sinContrapartida.length ? movs.sinContrapartida.length + ' sin contrapartida' : '';
      var mes = avisosMes.length
        ? 'ⓘ ' + avisosMes.length + ' ' + (avisosMes.length === 1 ? 'aviso' : 'avisos') + ' del mes anterior'
        : '';
      resumen.textContent = [cuenta, sinCuenta, sinContra, mes].filter(Boolean).join(' · ');
    }
    panel.innerHTML =
      alerts.map(function (a) {
        return '<div class="alert-card">' +
          '<strong>' + esc(a.accountName) + '</strong>: ' + esc(fmtMoney(a.balance, a.currency)) +
          '<br>¿De dónde salió este ' + esc(a.currency) + '?' +
          '<div class="alert-actions">' +
          '<button type="button" class="btn btn-small btn-add alert-action-aporte" data-aid="' + esc(a.accountId) + '" data-amt="' + a.deficit + '" data-cur="' + esc(a.currency) + '">Registrar aporte</button>' +
          '<button type="button" class="btn btn-small alert-action-flujo" data-aid="' + esc(a.accountId) + '" data-cur="' + esc(a.currency) + '">Flujo interno</button>' +
          '</div></div>';
      }).join('') +
      // Avisos del mes anterior: informativos, SIN botones (no hay acción que ofrecer).
      avisosMes.map(function (texto) {
        return '<div class="alert-card alert-info">' + esc(texto) + '</div>';
      }).join('') +
      // Movimientos apuntados por `alertasMovimientos`: informativos, SIN botones.
      tarjetasAlertasMovimiento(movs.sinCuenta, function (a) {
        return '⚠ Movimiento #' + a.seq + ' del ' + (a.date || 'sin fecha') + ' (' + tipoLabel(a.type) + '): la ' +
          a.lado + ' no tiene cuenta. Ese dinero no se movió de ninguna cuenta tuya.';
      }) +
      tarjetasAlertasMovimiento(movs.sinContrapartida, function (a) {
        return '⚠ Movimiento #' + a.seq + ' del ' + (a.date || 'sin fecha') + ' (' + tipoLabel(a.type) + '): ' +
          a.motivo + '. Debería tener dos patas.';
      });
    // Bind alert action buttons (CSP-safe: addEventListener, no inline onclick)
    if (!panel.dataset.listenersBound) {
      panel.dataset.listenersBound = '1';
      panel.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest('[data-aid]');
        if (!btn) return;
        var aid = btn.dataset.aid;
        if (btn.classList.contains('alert-action-aporte')) {
          cerrarAlertasModal();
          abrirAporte(aid, parseFloat(btn.dataset.amt || 0), btn.dataset.cur);
        } else if (btn.classList.contains('alert-action-flujo')) {
          cerrarAlertasModal();
          abrirFlujoInterno(aid, btn.dataset.cur);
        }
      });
    }
  }

  /**
   * Abre el dialog de contribución pre-llenado para cuadrar cuenta negativa.
   * El selector NO se filtra por moneda: se puede aportar a cualquier cuenta, así
   * que la lista es la misma que la del botón «+ Contribuir capital».
   * @param {string} accountId - ID de la cuenta con déficit (queda preseleccionada)
   * @param {number} amount - Monto a aportar
   * @param {string} currency - Moneda de la cuenta (informativa; no filtra el selector)
   */
  function abrirAporte(accountId, amount, currency) {
    fillAccountSelect('contrib-cuenta');
    var sel = el('contrib-cuenta');
    if (sel) sel.value = accountId;
    el('contrib-monto').value = amount;
    el('contrib-origen').value = '';
    el('contrib-tasa').value = '';
    el('contrib-fecha').value = todayISO();
    el('contrib-msg').textContent = '';
    showCapitalModal(); // el sub-diálogo vive dentro de #dialog-capital-wrap: primero se abre el wrap
    showDialog('dialog-contrib');
  }

  /**
   * Abre el dialog de flujo interno para reabastecer cuenta con déficit.
   * @param {string} accountId - ID de la cuenta que necesita fondos
   * @param {string} currency - Moneda que necesita
   */
  function abrirFlujoInterno(accountId, currency) {
    fillAccountSelect('flujo-destino', currency);
    el('flujo-destino').value = accountId;
    el('flujo-monto').value = '';
    el('flujo-nota').value = '';
    el('flujo-tasa').value = '';
    el('flujo-fecha').value = todayISO();
    el('flujo-msg').textContent = '';
    // Actualizar cuentas origen (las que tienen saldo positivo)
    actualizarOrigenFlujo(currency);
    showCapitalModal(); // el sub-diálogo vive dentro de #dialog-capital-wrap: primero se abre el wrap
    showDialog('dialog-flujo-interno');
  }

  /**
   * Actualiza el select de cuentas origen para el flujo interno (solo cuentas con saldo > 0).
   * @param {string} targetCurrency - Moneda de destino del flujo
   */
  function actualizarOrigenFlujo(targetCurrency) {
    var sel = el('flujo-origen');
    if (!sel || !S.ledger) return;
    var eng = globalThis.CTEngine;
    var positiveAccounts = S.ledger.accounts.filter(function (a) {
      if (a.archived) return false;
      if (a.currency !== targetCurrency) return false;
      var bal = eng.accountBalance(S.ledger, a.id);
      return bal && bal.native > 0.01;
    });
    sel.disabled = false;
    sel.innerHTML = '<option value="">— Seleccionar cuenta origen con saldo positivo —</option>' +
      positiveAccounts.map(function (a) {
        var bal = eng.accountBalance(S.ledger, a.id);
        return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' (' + esc(fmtMoney(bal.native, a.currency)) + ')</option>';
      }).join('');
  }

  /* Último motivo de fallo de los 4 formularios de capital (validación propia o
   * excepción del motor). Se limpia al iniciar cada envío y se pinta en el modal de
   * aviso al fallar, para que el motivo no quede solo en el toast efímero o el hint. */
  var _ultimoErrorCapital = '';

  function avisoErrorCapital(motivo) {
    var texto = motivo || _ultimoErrorCapital || 'Error al registrar. Revisá los datos.';
    showMessageAction({
      title: 'No se pudo registrar',
      message: texto,
      okLabel: 'Entendido',
      danger: true
    });
  }

  /**
   * Ejecuta el flujo interno: genera movimiento de tipo transfer/exchange vía createExchange.
   */
  function ejecutarFlujoInterno() {
    _ultimoErrorCapital = '';
    var msgEl = el('flujo-msg');
    var fromId = el('flujo-origen').value;
    var toId = el('flujo-destino').value;
    var amount = parseFloat(el('flujo-monto').value);
    var date = el('flujo-fecha').value;

    if (!fromId || !toId) {
      _ultimoErrorCapital = 'Selecciona cuenta origen y destino.';
      if (msgEl) msgEl.textContent = _ultimoErrorCapital;
      avisoErrorCapital();
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      _ultimoErrorCapital = 'Monto debe ser mayor a 0.';
      if (msgEl) msgEl.textContent = _ultimoErrorCapital;
      avisoErrorCapital();
      return;
    }
    if (fromId === toId) {
      _ultimoErrorCapital = 'Origen y destino deben ser cuentas diferentes.';
      if (msgEl) msgEl.textContent = _ultimoErrorCapital;
      avisoErrorCapital();
      return;
    }
    if (!date) {
      _ultimoErrorCapital = 'Fecha inválida.';
      if (msgEl) msgEl.textContent = _ultimoErrorCapital;
      avisoErrorCapital();
      return;
    }

    var eng = globalThis.CTEngine;
    var fromAcc = eng.accountById(S.ledger, fromId);
    var toAcc = eng.accountById(S.ledger, toId);
    if (!fromAcc || !toAcc) {
      _ultimoErrorCapital = 'Cuenta no encontrada.';
      if (msgEl) msgEl.textContent = _ultimoErrorCapital;
      avisoErrorCapital();
      return;
    }

    var rate = 1;
    if (fromAcc.currency !== toAcc.currency) {
      // Monedas diferentes: la tasa es obligatoria.
      var rateInput = el('flujo-tasa');
      rate = parseFloat(rateInput && rateInput.value);
      if (!Number.isFinite(rate) || rate <= 0) {
        _ultimoErrorCapital = 'Monedas diferentes: proporciona tasa de cambio válida.';
        if (msgEl) msgEl.textContent = _ultimoErrorCapital;
        avisoErrorCapital();
        return;
      }
    }
    if (createExchange(fromId, toId, amount, rate, date, leerAmbito('flow-ambito'))) {
      hideAllDialogs();
    } else {
      if (msgEl) msgEl.textContent = 'Error al registrar. Revisá los datos (posible saldo insuficiente).';
      avisoErrorCapital();
    }
  }

  function accountAction(act, id) {
    const eng = globalThis.CTEngine;
    const acc = S.ledger.accounts.filter(function (a) { return a.id === id; })[0];
    if (!acc) return;
    if (act === 'archive') {
      acc.archived = true;
      if (acc.primary) acc.primary = false;
    } else if (act === 'unarchive') {
      acc.archived = false;
    } else if (act === 'primary') {
      // Exactamente una primaria por moneda.
      S.ledger.accounts.forEach(function (a) { if (a.currency === acc.currency) a.primary = false; });
      acc.primary = true;
    } else if (act === 'unprimary') {
      acc.primary = false;
    }
    eng.save(S.ledger);
    renderCuentas();
    renderResultadoSafe();
  }
  CT.accountAction = accountAction;

  // ==================== Ajustar saldo desde la tarjeta ====================

  /* Modal «Ajustar saldo» (#dialog-saldo-cuenta), abierto desde el botón de CADA
   * tarjeta: la tarjeta de origen sigue a la vista, así el saldo nuevo se comprueba al
   * cerrar. `ajusteCuenta` es la cuenta en edición mientras el modal está abierto. */
  let ajusteCuenta = null;

  function cuentaAjuste() {
    const eng = globalThis.CTEngine;
    return ajusteCuenta && S.ledger ? eng.accountById(S.ledger, ajusteCuenta) : null;
  }

  /* Delta entre el saldo tecleado y el saldo ACTUAL de la cuenta. NaN si el campo está
   * vacío o no es número: «Guardar» queda deshabilitado en vez de asumir 0 y postear
   * una salida por todo el saldo (el prefill usa el saldo actual, no `a.opening`). */
  function leerDeltaSaldo() {
    const inp = el('saldo-nuevo');
    const raw = inp && inp.value != null ? String(inp.value).trim() : '';
    if (!raw) return NaN;
    const v = parseFloat(raw);
    const acc = cuentaAjuste();
    if (!Number.isFinite(v) || !acc) return NaN;
    return v - globalThis.CTEngine.accountBalance(S.ledger, acc.id).native;
  }

  function actualizarDeltaSaldo() {
    const acc = cuentaAjuste();
    const delta = leerDeltaSaldo();
    const msg = el('saldo-delta');
    const guardar = el('saldo-guardar');
    let texto = 'Escribe un número.';
    let habilitado = false;
    if (acc && Number.isFinite(delta)) {
      if (Math.abs(delta) < 1e-9) {
        texto = 'Sin cambios.';
      } else if (delta > 0) {
        texto = 'Se añadirán +' + fmtMoney(delta, acc.currency);
        habilitado = true;
      } else {
        texto = 'Se quitarán ' + fmtMoney(Math.abs(delta), acc.currency);
        habilitado = true;
      }
    }
    if (msg) msg.textContent = texto;
    if (guardar) guardar.disabled = !habilitado;
  }

  function abrirAjusteSaldo(accountId) {
    const eng = globalThis.CTEngine;
    const acc = S.ledger ? eng.accountById(S.ledger, accountId) : null;
    if (!acc) return;
    const actual = eng.accountBalance(S.ledger, acc.id).native;
    ajusteCuenta = acc.id;
    const nombre = el('saldo-cuenta-nombre');
    if (nombre) nombre.textContent = acc.name;
    const etiqueta = el('saldo-actual');
    if (etiqueta) etiqueta.textContent = fmtMoney(actual, acc.currency);
    const inp = el('saldo-nuevo');
    if (inp) inp.value = String(actual);
    const ambito = el('saldo-ambito');
    if (ambito) ambito.value = 'negocio';
    actualizarDeltaSaldo();
    const dialog = el('dialog-saldo-cuenta');
    if (dialog) dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    // Se enfoca y se selecciona el saldo actual: teclear el nuevo número lo reemplaza.
    if (inp) {
      inp.focus();
      if (typeof inp.select === 'function') inp.select();
    }
  }

  function cerrarAjusteSaldo() {
    const dialog = el('dialog-saldo-cuenta');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
    ajusteCuenta = null;
  }

  function guardarAjusteSaldo() {
    const acc = cuentaAjuste();
    if (!acc) return;
    const delta = leerDeltaSaldo();
    // El botón ya está deshabilitado en estos dos casos: sin delta no se postea nada.
    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-9) return;
    const importe = Math.abs(delta);
    const leg = { account: acc.id, currency: acc.currency, amount: importe };
    const rate = S.fx && S.fx.unitsPerUsd[acc.currency];
    if (rate != null) leg.rateAt = rate;
    const eng = globalThis.CTEngine;
    try {
      const mv = delta > 0
        ? { date: todayISO(), type: 'opening', in: leg, note: 'Saldo inicial / ajuste de apertura' }
        // 'opening' solo representa entradas de apertura: una baja va como salida tipo withdrawal.
        : { date: todayISO(), type: 'withdrawal', out: leg, note: 'Ajuste de apertura (baja)' };
      eng.appendMovement(S.ledger, aplicarAmbito(mv, leerAmbito('saldo-ambito')));
      eng.save(S.ledger);
    } catch (e) {
      avisoError('No se pudo guardar el saldo', 'No se pudo registrar el saldo: ' + e.message);
      return;
    }
    cerrarAjusteSaldo();
    toast(acc.name + (delta > 0 ? ': añadidos ' : ': quitados ') + fmtMoney(importe, acc.currency));
    afterLedgerMutation();
  }

  function bindAjusteSaldo() {
    const inp = el('saldo-nuevo');
    if (inp && !inp.dataset.bound) {
      inp.dataset.bound = '1';
      inp.addEventListener('input', actualizarDeltaSaldo);
    }
    const guardar = el('saldo-guardar');
    if (guardar && !guardar.dataset.bound) {
      guardar.dataset.bound = '1';
      guardar.addEventListener('click', guardarAjusteSaldo);
    }
    const cancelar = el('saldo-cancelar');
    if (cancelar && !cancelar.dataset.bound) {
      cancelar.dataset.bound = '1';
      cancelar.addEventListener('click', cerrarAjusteSaldo);
    }
  }

  // ==================== Reiniciar el libro (respaldo + archivo) ====================

  /* «Reiniciar libro» no borra a ciegas: descarga el respaldo JSON (el mismo
   * `downloadFile` + `CTEngine.exportState` de «Exportar JSON»), archiva ese JSON en
   * este navegador, deja la traza en `ct_reset_log` y solo entonces barre las claves de
   * la app y recarga con un libro nuevo y vacío. La traza NO es un asiento: el libro
   * nuevo arranca con la cadena SHA-256 vacía y el corte se lee de `ct_reset_log`. */
  const LS_ARCHIVO_LIBRO = 'ct_ledger_archivado_'; // + ISO del reinicio
  const LS_RESET_LOG = 'ct_reset_log';
  const MAX_ARCHIVOS_LIBRO = 3; // igual criterio que los snapshots de tasas
  const MAX_RESET_LOG = 5;
  // `consumo_operations` (v1) también se borra: si sobrevive, `loadAndMigrate` repoblaría
  // el libro nuevo con las operaciones viejas y el reinicio no dejaría nada vacío.
  const CLAVES_EXTRA_A_BORRAR = ['consumo_operations'];
  const TEXTO_REINICIAR = 'BORRAR';

  /* ¿El campo de confirmación dice BORRAR? Se compara en mayúsculas y sin espacios:
   * «borrar» vale igual que «BORRAR» y un espacio de más no habilita el botón. */
  function confirmacionReiniciarEscrita() {
    const inp = el('reiniciar-texto');
    const texto = inp && inp.value != null ? String(inp.value).toUpperCase().replace(/\s+/g, '') : '';
    return texto === TEXTO_REINICIAR;
  }

  function actualizarBotonReiniciar() {
    const ok = el('reiniciar-ok');
    if (ok) ok.disabled = !confirmacionReiniciarEscrita();
  }

  function abrirReiniciar() {
    const inp = el('reiniciar-texto');
    if (inp) inp.value = '';
    actualizarBotonReiniciar(); // con el campo vacío el botón queda deshabilitado
    const dialog = el('dialog-reiniciar');
    if (dialog) dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    if (inp && typeof inp.focus === 'function') inp.focus();
  }

  function cerrarReiniciar() {
    const dialog = el('dialog-reiniciar');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
    const inp = el('reiniciar-texto');
    if (inp) inp.value = '';
    actualizarBotonReiniciar();
  }

  function leerResetLog() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_RESET_LOG) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function clavesArchivoLibro() {
    const claves = [];
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf(LS_ARCHIVO_LIBRO) === 0) claves.push(k);
      });
    } catch (e) { /* sin almacenamiento */ }
    return claves.sort();
  }

  /* Archiva el JSON exportado (el MISMO string que se descarga) bajo la clave
   * `ct_ledger_archivado_<ISO>` y conserva los MAX_ARCHIVOS_LIBRO más recientes: el ISO
   * ordena lexicográficamente, así que basta con borrar las claves más viejas. */
  function archivarLibro(json, iso) {
    localStorage.setItem(LS_ARCHIVO_LIBRO + iso, json);
    const claves = clavesArchivoLibro();
    claves.slice(0, Math.max(0, claves.length - MAX_ARCHIVOS_LIBRO)).forEach(function (k) {
      localStorage.removeItem(k);
    });
  }

  function registrarReset(entrada) {
    const log = leerResetLog();
    log.push(entrada);
    localStorage.setItem(LS_RESET_LOG, JSON.stringify(log.slice(-MAX_RESET_LOG)));
  }

  /* Claves propias del almacén que hay que borrar: todo `ct_*` (libro, tasas cacheadas,
   * ct_caso, ct_ui_mode…) más el legado v1, EXCEPTO el archivo del libro y la traza del
   * reinicio. Nunca `clear()` a ciegas: el origen puede tener claves de otras apps. */
  function clavesABorrar(storage) {
    const claves = [];
    Object.keys(storage).forEach(function (k) {
      if (k === LS_RESET_LOG || k.indexOf(LS_ARCHIVO_LIBRO) === 0) return;
      // El barrido genérico NO borra ct_sync_token: lo decide quien llama
      // (reiniciarLibro desvincula el dispositivo con clearToken y, si CTSync no
      // está disponible, borra el token a mano después de este barrido).
      if (k === 'ct_sync_token') return;
      if (k.indexOf('ct_') === 0 || CLAVES_EXTRA_A_BORRAR.indexOf(k) >= 0) claves.push(k);
    });
    return claves;
  }

  function almacenesDelNavegador() {
    const almacenes = [];
    try { if (typeof localStorage !== 'undefined') almacenes.push(localStorage); } catch (e) { /* sin almacenamiento */ }
    try { if (typeof sessionStorage !== 'undefined') almacenes.push(sessionStorage); } catch (e) { /* sin almacenamiento */ }
    return almacenes;
  }

  function barrerClavesDeLaApp() {
    almacenesDelNavegador().forEach(function (storage) {
      clavesABorrar(storage).forEach(function (k) { storage.removeItem(k); });
    });
  }

  /* «Descargar respaldo y reiniciar». El orden importa y no se puede saltar el paso 1: si
   * el respaldo o el archivado fallan, se aborta SIN borrar nada (mejor no reiniciar que
   * reiniciar sin copia). `CTEngine.wipe()` no se usa: solo limpia las claves del libro
   * (ct_settings/ct_accounts/ct_movements/ct_periods + consumo_operations) y el barrido de
   * `ct_*` ya las cubre todas. */
  function reiniciarLibro() {
    if (!confirmacionReiniciarEscrita()) return; // el botón ya está deshabilitado: doble guarda
    const eng = globalThis.CTEngine;
    if (!S.ledger || !eng) return;
    const sync = globalThis.CTSync;
    let teniaToken = false;
    try {
      if (sync && typeof sync.hasToken === 'function') teniaToken = !!sync.hasToken();
      else if (typeof localStorage !== 'undefined') teniaToken = !!localStorage.getItem('ct_sync_token');
    } catch (e) { teniaToken = false; }
    const iso = new Date().toISOString();
    const archivo = 'consutasas-backup-antes-de-reiniciar-' + todayISO() + '.json';
    const json = JSON.stringify(eng.exportState(S.ledger), null, 2);
    const entrada = {
      fecha: iso,
      movimientos: S.ledger.movements.length,
      chainHead: eng.chainHead(S.ledger.movements),
      archivo: archivo
    };
    try {
      downloadFile(archivo, json, 'application/json');
      archivarLibro(json, iso);
      registrarReset(entrada);
    } catch (e) {
      toast('No se pudo respaldar el libro: ' + e.message + '. No se borró nada.');
      return;
    }
    function finalizarReinicio() {
      barrerClavesDeLaApp();
      // El barrido genérico respeta ct_sync_token; el reinicio desvincula el
      // dispositivo: se borra el token y todo estado/cola de sync, y se hace un
      // segundo barrido por si algo en vuelo alcanzó a persistir ct_* antes.
      if (sync) {
        try {
          if (teniaToken && typeof sync.clearToken === 'function') sync.clearToken();
          else if (teniaToken && typeof localStorage !== 'undefined') localStorage.removeItem('ct_sync_token');
          if (typeof sync.resetLocal === 'function') sync.resetLocal();
        } catch (e) { /* sin sincronización */ }
      } else if (teniaToken && typeof localStorage !== 'undefined') {
        // Fallback sin CTSync disponible: el token también se elimina.
        try { localStorage.removeItem('ct_sync_token'); } catch (e) { /* sin almacenamiento */ }
      }
      barrerClavesDeLaApp();
      toast('Libro reiniciado. Este dispositivo quedó desvinculado de la nube; la nube conserva su copia.');
      cerrarReiniciar();
      if (typeof location !== 'undefined' && typeof location.reload === 'function') location.reload();
    }
    // P2-4: si hay un ciclo de sync en vuelo, se espera a que asiente antes de
    // barrer para que un applyLedger/save en vuelo no re-persista el libro viejo
    // después del reinicio. Sin ciclo activo el reinicio sigue siendo síncrono.
    if (sync && typeof sync.isBusy === 'function' && sync.isBusy() && typeof sync.settle === 'function') {
      Promise.resolve(sync.settle()).then(finalizarReinicio, finalizarReinicio);
      return;
    }
    finalizarReinicio();
  }

  /* Traza del reinicio, arriba en Historico. Se pinta dentro de #hist-estadisticas (fila 1
   * del grid de la pestaña) para no alterar el layout 1b: la card de filtros sigue siendo
   * `#tab-historico > .card:first-child`. Informa, no es un asiento: el libro nuevo empieza
   * con la cadena de hashes vacía y estas líneas salen de `ct_reset_log`, no del libro. */
  function htmlReinicios() {
    const log = leerResetLog();
    if (!log.length) return '';
    const lineas = log.slice().reverse().map(function (e) {
      const cabeza = e.chainHead ? String(e.chainHead).slice(0, 8) + '…' : '—';
      return '<div class="alert-card alert-info">Libro reiniciado el ' + esc(e.fecha || '—') +
        '. El libro anterior tenia ' + fmt(e.movimientos, 0) + ' movimientos (cadena ' + esc(cabeza) +
        '). Respaldo: ' + esc(e.archivo || '—') + '.</div>';
    }).join('');
    return '<div class="card" id="hist-reinicios"><h2>Reinicios del libro</h2>' +
      '<p class="muted hint">Informacion de la app, no asientos: el libro nuevo empieza con la cadena de hashes vacia.</p>' +
      lineas + '</div>';
  }

  function bindReiniciarLibro() {
    const btn = el('btn-reiniciar');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', abrirReiniciar);
    }
    const inp = el('reiniciar-texto');
    if (inp && !inp.dataset.bound) {
      inp.dataset.bound = '1';
      inp.addEventListener('input', actualizarBotonReiniciar);
    }
    const ok = el('reiniciar-ok');
    if (ok && !ok.dataset.bound) {
      ok.dataset.bound = '1';
      ok.addEventListener('click', reiniciarLibro);
    }
    const cancelar = el('reiniciar-cancelar');
    if (cancelar && !cancelar.dataset.bound) {
      cancelar.dataset.bound = '1';
      cancelar.addEventListener('click', cerrarReiniciar);
    }
  }

  // ==================== Movimientos de capital ====================

  function showDialog(id) {
    ['dialog-contrib', 'dialog-withdraw', 'dialog-convert', 'dialog-flujo-interno'].forEach(function (d) {
      var dlg = el(d);
      if (dlg) dlg.hidden = (d !== id);
    });
  }

  function hideAllDialogs() {
    showDialog(null);
  }

  /* Modal amplio «Movimientos de capital» (#dialog-capital-wrap, fuera de <main>
   * junto a #dialog-confirm-op). Mismo patrón de overlay que
   * showConfirmDialog/hideConfirmDialog; los 4 sub-diálogos siguen abriéndose
   * dentro del wrapper con showDialog(). */
  function showCapitalModal() {
    var wrap = el('dialog-capital-wrap');
    if (!wrap) return;
    hideAllDialogs(); // se entra sin ningún sub-diálogo abierto
    wrap.hidden = false;
    var overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function hideCapitalModal() {
    hideAllDialogs(); // al reabrir no debe aparecer un sub-diálogo con datos viejos
    var wrap = el('dialog-capital-wrap');
    if (wrap) wrap.hidden = true;
    var overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  function fillAccountSelect(selId, currency) {
    var sel = el(selId);
    if (!sel) return;
    sel.disabled = false;
    var eng = globalThis.CTEngine;
    var list = S.ledger.accounts.filter(function (a) { return !a.archived; });
    if (currency) list = list.filter(function (a) { return a.currency === currency; });
    sel.innerHTML = list.map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' (' + esc(a.currency) + ')</option>';
    }).join('') || '<option value="">— sin cuentas —</option>';
  }

  /* Saldo de la cuenta elegida en «Retirar capital». Sin cuenta seleccionada el aviso
   * queda vacío. Se pinta al abrir el dialog y en cada cambio de cuenta. */
  function pintarSaldoRetiro() {
    var info = el('withdraw-saldo-info');
    if (!info) return;
    var sel = el('withdraw-cuenta');
    if (!sel || !sel.value) { info.textContent = ''; return; }
    var bal = globalThis.CTEngine.accountBalance(S.ledger, sel.value);
    if (bal) info.textContent = 'Saldo actual: ' + fmtMoney(bal.native, bal.currency);
  }

  /* Aviso de «Convertir / Transferir» («→ Misma moneda (X)…» / «→ Diferente moneda
   * (X → Y)…»). Sin ambas cuentas elegidas el aviso queda vacío. Se pinta al abrir el
   * dialog y en cada cambio de cuenta origen/destino. */
  function pintarInfoConversion() {
    var info = el('convert-currency-info');
    if (!info) return;
    var fromId = el('convert-cuenta-from') && el('convert-cuenta-from').value;
    var toId = el('convert-cuenta-to') && el('convert-cuenta-to').value;
    var eng = globalThis.CTEngine;
    var fromAcc = (fromId && toId) ? eng.accountById(S.ledger, fromId) : null;
    var toAcc = (fromId && toId) ? eng.accountById(S.ledger, toId) : null;
    if (!fromAcc || !toAcc) { info.textContent = ''; return; }
    info.textContent = fromAcc.currency === toAcc.currency
      ? '→ Misma moneda (' + fromAcc.currency + '): se registrará como Transferencia.'
      : '→ Diferente moneda (' + fromAcc.currency + ' → ' + toAcc.currency + '): se registrará como Conversión.';
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /* Marca de ÁMBITO del movimiento (`meta.ambito`): 'negocio' | 'personal'. El reparto
   * de cada cuenta lo deriva CTEngine.ambitoPorCuenta; aquí solo se lee el selector.
   * Sin selector o con un valor desconocido devuelve null: el movimiento queda SIN
   * marca y el reparto lo cuenta como «sin clasificar» (no se inventa un dueño). */
  function leerAmbito(selectId) {
    var sel = el(selectId);
    var valor = sel && sel.value;
    return (valor === 'negocio' || valor === 'personal') ? valor : null;
  }

  /* Añade la marca al `meta` del movimiento sin borrar lo que ya traiga
   * (`meta.person`, `meta.compensacion`…). Sin marca no se escribe `meta`. */
  function aplicarAmbito(mv, ambito) {
    if (!ambito) return mv;
    mv.meta = Object.assign({}, mv.meta || {}, { ambito: ambito });
    return mv;
  }

  function createContribution(accountId, amount, origin, rate, date, ambito) {
    var eng = globalThis.CTEngine;
    var acc = eng.accountById(S.ledger, accountId);
    if (!acc) { _ultimoErrorCapital = 'Cuenta no encontrada.'; toast(_ultimoErrorCapital); return false; }
    if (amount <= 0) { _ultimoErrorCapital = 'Monto debe ser > 0.'; toast(_ultimoErrorCapital); return false; }
    var mv = {
      date: date || todayISO(),
      type: 'contribution',
      in: { account: accountId, currency: acc.currency, amount: amount },
      note: (origin || '').trim() || ('Aporte de ' + acc.currency)
    };
    if (rate && Number.isFinite(rate) && rate > 0) {
      mv.in.rateAt = Number(rate);
    }
    aplicarAmbito(mv, ambito);
    try {
      eng.appendMovement(S.ledger, mv);
      eng.save(S.ledger);
      toast('Contribución de ' + acc.currency + ' ' + fmtMoney(amount, acc.currency) + ' registrada.');
      afterLedgerMutation();
      _ultimoErrorCapital = '';
      return true;
    } catch (e) {
      _ultimoErrorCapital = e.message;
      toast('No se pudo registrar: ' + e.message);
      return false;
    }
  }

  function createWithdrawal(accountId, amount, destination, rate, date, ambito) {
    var eng = globalThis.CTEngine;
    var acc = eng.accountById(S.ledger, accountId);
    if (!acc) { _ultimoErrorCapital = 'Cuenta no encontrada.'; toast(_ultimoErrorCapital); return false; }
    if (amount <= 0) { _ultimoErrorCapital = 'Monto debe ser > 0.'; toast(_ultimoErrorCapital); return false; }
    var bal = eng.accountBalance(S.ledger, accountId);
    if (amount > bal.native + 1e-9) {
      _ultimoErrorCapital = '⚠️ Saldo insuficiente: ' + acc.name + ' tiene ' + fmtMoney(bal.native, acc.currency) + ', intentas retirar ' + fmtMoney(amount, acc.currency);
      toast(_ultimoErrorCapital);
      return false;
    }
    var mv = {
      date: date || todayISO(),
      type: 'withdrawal',
      out: { account: accountId, currency: acc.currency, amount: amount },
      note: (destination || '').trim() || ('Retiro de ' + acc.currency)
    };
    if (rate && Number.isFinite(rate) && rate > 0) {
      mv.out.rateAt = Number(rate);
    }
    aplicarAmbito(mv, ambito);
    try {
      eng.appendMovement(S.ledger, mv);
      eng.save(S.ledger);
      toast('Retiro de ' + acc.currency + ' ' + fmtMoney(amount, acc.currency) + ' registrado.');
      afterLedgerMutation();
      _ultimoErrorCapital = '';
      return true;
    } catch (e) {
      _ultimoErrorCapital = e.message;
      toast('No se pudo registrar: ' + e.message);
      return false;
    }
  }

  function createExchange(fromId, toId, fromAmount, rate, date, ambito) {
    var eng = globalThis.CTEngine;
    var fromAcc = eng.accountById(S.ledger, fromId);
    var toAcc = eng.accountById(S.ledger, toId);
    if (!fromAcc) { _ultimoErrorCapital = 'Cuenta origen no encontrada.'; avisoError('No se pudo registrar la conversión', _ultimoErrorCapital); return false; }
    if (!toAcc) { _ultimoErrorCapital = 'Cuenta destino no encontrada.'; avisoError('No se pudo registrar la conversión', _ultimoErrorCapital); return false; }
    if (fromAmount <= 0) { _ultimoErrorCapital = 'Monto origen debe ser > 0.'; avisoError('No se pudo registrar la conversión', _ultimoErrorCapital); return false; }
    if (rate <= 0) { _ultimoErrorCapital = 'Tasa debe ser > 0.'; avisoError('No se pudo registrar la conversión', _ultimoErrorCapital); return false; }
    var fromBal = eng.accountBalance(S.ledger, fromId);
    if (fromAmount > fromBal.native + 1e-9) {
      _ultimoErrorCapital = '⚠️ Saldo insuficiente: ' + fromAcc.name + ' tiene ' + fmtMoney(fromBal.native, fromAcc.currency) + ', intentas convertir ' + fmtMoney(fromAmount, fromAcc.currency);
      avisoError('No se pudo registrar la conversión', _ultimoErrorCapital);
      return false;
    }
    var delivered = fromAmount * rate;
    var mv = {
      date: date || todayISO(),
      type: fromAcc.currency === toAcc.currency ? 'transfer' : 'exchange',
      out: { account: fromId, currency: fromAcc.currency, amount: fromAmount, rateAt: rate },
      in: { account: toId, currency: toAcc.currency, amount: delivered, rateAt: rate }
    };
    // Las DOS patas van en el MISMO movimiento: una sola marca para las dos.
    aplicarAmbito(mv, ambito);
    try {
      eng.appendMovement(S.ledger, mv);
      eng.save(S.ledger);
      var curOut = fmtMoney(fromAmount, fromAcc.currency);
      var curIn = fmtMoney(delivered, toAcc.currency);
      toast(fromAcc.currency === toAcc.currency
        ? 'Transferencia de ' + curOut + ' a ' + curIn + ' registrada.'
        : 'Conversión de ' + curOut + ' a ' + curIn + ' registrada.');
      afterLedgerMutation();
      _ultimoErrorCapital = '';
      return true;
    } catch (e) {
      _ultimoErrorCapital = e.message;
      avisoError('No se pudo registrar la conversión', 'No se pudo registrar: ' + e.message);
      return false;
    }
  }

  // === Sugerencias de conversión para cubrir déficit de saldo ===
  // ==================== Crear reversa de movimiento (corregir operación) ====================

  /* Importes monetarios de `meta.case`: al revertir se niegan TODOS; las tasas
   * (rateAtIn, rateAtOut, effectiveRate, commission, commissionPct, marginPct,
   * rateInfo) y los textos quedan intactos. */
  var CASE_MONETARY_KEYS = ['grossUsd', 'profitUsd', 'grossProfit', 'base', 'diezmo', 'tercero', 'neto', 'commissionUsd', 'retainedUsd'];
  var CASE_RAW_MONETARY_KEYS = ['profit', 'tercero', 'diezmo', 'profitUsd', 'grossUsd', 'base', 'neto', 'grossProfit', 'commissionUsd', 'retainedUsd'];
  function _negarImportesCaso(obj, keys) {
    if (!obj || typeof obj !== 'object') return;
    keys.forEach(function (k) {
      if (typeof obj[k] === 'number' && isFinite(obj[k])) obj[k] = -obj[k];
    });
  }
  /* Una reversa se reconoce por la PRESENCIA de `reversalOf` (aunque su valor sea
   * null/undefined cuando el original no tenía seq). */
  function _esReversaCaso(c) {
    return !!(c && typeof c === 'object' && Object.prototype.hasOwnProperty.call(c, 'reversalOf'));
  }

  function createReversal(originalMv, seq) {
    var eng = globalThis.CTEngine;
    if (!originalMv || !originalMv.type) return null;
    var originalSeq = (seq != null) ? seq : originalMv.seq;
    var reversalOf = (originalSeq != null) ? originalSeq : null;

    var reversal = {
      date: todayISO(),
      type: 'operation', // las reversas de casos P2P son operaciones
      in: null,
      out: null,
      meta: {},
      note: 'REVERSA #' + (originalSeq != null ? originalSeq : originalMv.seq) + ': ' + (originalMv.note || originalMv.type)
    };

    // Invertir in/out para la reversa copiando `rateAt` cruzado: la pata de la
    // reversa conserva la valoración histórica de la pata original opuesta.
    if (originalMv.in) {
      reversal.out = {
        account: originalMv.in.account,
        currency: originalMv.in.currency,
        amount: originalMv.in.amount,
        rateAt: originalMv.in.rateAt
      };
    }
    if (originalMv.out) {
      reversal.in = {
        account: originalMv.out.account,
        currency: originalMv.out.currency,
        amount: originalMv.out.amount,
        rateAt: originalMv.out.rateAt
      };
    }

    // Solo se copia el ÁMBITO y el CASO del original (nunca `meta.person` ni otras
    // claves ajenas: una reversa no es un pago ni un préstamo). `reversalOf` va
    // SIEMPRE en el meta (aunque el original no tenga `meta.case`).
    reversal.meta.reversalOf = reversalOf;
    if (originalMv.meta && originalMv.meta.ambito != null) {
      reversal.meta.ambito = originalMv.meta.ambito;
    }
    // Si era un caso P2P, clonar el caso con los importes NEGADOS (revierte de
    // verdad: los agregados restan y no se duplica deuda/pasivos/trades).
    if (originalMv.meta && originalMv.meta.case) {
      var caseRev = JSON.parse(JSON.stringify(originalMv.meta.case));
      caseRev.direction = caseRev.direction === 'AB' ? 'BA' : 'AB';
      caseRev.reversalOf = reversalOf;
      _negarImportesCaso(caseRev, CASE_MONETARY_KEYS);
      if (caseRev.raw && typeof caseRev.raw === 'object') {
        _negarImportesCaso(caseRev.raw, CASE_RAW_MONETARY_KEYS);
      }
      reversal.meta.case = caseRev;
    }

    // Si era una contribución, la reversa es un retiro (y viceversa)
    if (originalMv.type === 'contribution') {
      reversal.type = 'withdrawal';
      reversal.out = { account: originalMv.in.account, currency: originalMv.in.currency, amount: originalMv.in.amount, rateAt: originalMv.in.rateAt };
    } else if (originalMv.type === 'withdrawal') {
      reversal.type = 'contribution';
      reversal.in = { account: originalMv.out.account, currency: originalMv.out.currency, amount: originalMv.out.amount, rateAt: originalMv.out.rateAt };
    } else if (originalMv.type === 'transfer' || originalMv.type === 'exchange') {
      // Para transferencias/conversiones: invertir in/out completamente
      reversal.type = originalMv.type;
      var tmpIn = reversal.in;
      reversal.in = originalMv.out ? { account: originalMv.out.account, currency: originalMv.out.currency, amount: originalMv.out.amount, rateAt: originalMv.out.rateAt } : null;
      reversal.out = originalMv.in ? { account: originalMv.in.account, currency: originalMv.in.currency, amount: originalMv.in.amount, rateAt: originalMv.in.rateAt } : null;
    } else if (originalMv.type === 'opening') {
      // El asiento de apertura solo tiene entrada: su reversa es una salida (withdrawal, solo `out`).
      reversal.type = 'withdrawal';
      reversal.in = null;
      reversal.out = { account: originalMv.in.account, currency: originalMv.in.currency, amount: originalMv.in.amount, rateAt: originalMv.in.rateAt };
    }

    if (!reversal.in && !reversal.out) {
      console.error('No se puede generar reversa de tipo: ' + originalMv.type);
      return null;
    }

    return reversal;
  }
  CT.createReversal = createReversal;

  function findConversionsForDeficit(deficitAmount, deficitCurrency, excludeAccountId, quote) {
    var eng = globalThis.CTEngine;
    var suggestions = [];
    var fx = S.fx;
    if (!fx) return suggestions;

    S.ledger.accounts.forEach(function (acc) {
      if (acc.archived || acc.id === excludeAccountId) return;
      if (acc.currency === deficitCurrency) return; // misma moneda no ayuda
      var bal = eng.accountBalance(S.ledger, acc.id);
      if (!bal || bal.native <= 0) return;

      // Tasa actual de venta para esta moneda (cuántos deficitCurrency por 1 unidad de acc.currency)
      var sellRate = eng.unitPerUsdOf(fx, deficitCurrency) && eng.unitPerUsdOf(fx, acc.currency)
        ? eng.unitPerUsdOf(fx, deficitCurrency) / eng.unitPerUsdOf(fx, acc.currency)
        : null;
      if (!sellRate || sellRate <= 0) return;

      var amountDelivered = bal.native * sellRate;
      if (amountDelivered < deficitAmount - 1e-9) return; // no cubre el déficit

      var accName = eng.accountById(S.ledger, acc.id) ? eng.accountById(S.ledger, acc.id).name : acc.name;
      var needed = Math.ceil(deficitAmount / sellRate * 100) / 100; // mínima cantidad de acc.currency necesaria
      var actualFrom = Math.min(bal.native, needed);
      var actualDelivered = actualFrom * sellRate;

      suggestions.push({
        fromAccId: acc.id,
        fromAccName: accName,
        fromCurrency: acc.currency,
        toCurrency: deficitCurrency,
        toAccId: excludeAccountId,
        amountFrom: actualFrom,
        amountDelivered: actualDelivered,
        rate: sellRate,
        coversDeficit: amountDelivered >= deficitAmount,
        text: accName + ' (' + acc.currency + '): saldo ' + fmtMoney(bal.native, acc.currency) +
          ' → a tasa ' + fmt(sellRate, 4) + ' = ' + fmtMoney(amountDelivered, deficitCurrency) +
          (amountDelivered >= deficitAmount ? ' ✓ cubre' : ' ✗ no cubre todo'),
        partial: amountDelivered > deficitAmount
      });
    });

    // Ordenar: primero los que cubren todo el déficit, luego por menor cantidad necesaria
    suggestions.sort(function (a, b) {
      if (a.coversDeficit !== b.coversDeficit) return a.coversDeficit ? -1 : 1;
      return a.amountFrom - b.amountFrom;
    });

    return suggestions;
  }

  /* Cuenta destino de una sugerencia: `toAccId` viene en las sugerencias nuevas (la
   * cuenta con déficit, de la moneda a recibir); en datos viejos sin `toAccId` se usa
   * la primaria no archivada de `toCurrency` o, si no hay, la primera no archivada. */
  function cuentaDestinoSugerencia(s) {
    if (s.toAccId) return s.toAccId;
    var cuentas = (S.ledger && S.ledger.accounts ? S.ledger.accounts : []).filter(function (a) {
      return !a.archived && a.currency === s.toCurrency;
    });
    var primaria = cuentas.filter(function (a) { return a.primary; })[0] || cuentas[0];
    return primaria ? primaria.id : null;
  }

  function executeConversionSuggestion(s) {
    if (!s || !s.fromAccId) return;
    var toAccId = cuentaDestinoSugerencia(s);
    if (!toAccId) {
      avisoError('No se pudo registrar la conversión',
        'No hay una cuenta ' + (s.toCurrency || '') + ' disponible para recibir la conversión.');
      return;
    }
    // Confirmar (modal propio de la app, no el diálogo nativo del navegador)
    var msg = 'Convertir ' + fmtMoney(s.amountFrom, s.fromCurrency) + ' de ' + s.fromAccName +
      ' a ' + fmtMoney(s.amountDelivered, s.toCurrency) + ' a tasa ' + fmt(s.rate, 4) + '?';
    showConfirmAction({ title: 'Convertir', message: msg, okLabel: 'Convertir' }, function () {
      var date = todayISO();
      if (createExchange(s.fromAccId, toAccId, s.amountFrom, s.rate, date, null)) {
        // createExchange ya registra el movimiento, guarda, emite el toast de éxito
        // («Conversión de … registrada.») y llama afterLedgerMutation().
        return;
      }
      // createExchange ya abrió su aviso de error (y su toast) con el motivo exacto;
      // solo si no dejó motivo se usa el aviso genérico de la conversión.
      if (!_ultimoErrorCapital) {
        avisoError('No se pudo registrar la conversión', 'No se pudo registrar la conversión.');
      }
    });
  }
  CT.executeConversionSuggestion = executeConversionSuggestion;

  function renderCapitalMovements() {
    var container = el('capital-movimientos');
    var listEl = el('capital-lista');
    if (!container || !listEl || !S.ledger) return;
    var eng = globalThis.CTEngine;
    var tipo = (el('capital-tipo') && el('capital-tipo').value) || 'all';
    var capitalTypes = ['contribution', 'withdrawal', 'transfer', 'exchange'];
    var movs = S.ledger.movements.filter(function (m) {
      if (capitalTypes.indexOf(m.type) === -1) return false;
      if (tipo !== 'all' && m.type !== tipo) return false;
      return true;
    }).reverse();

    if (!movs.length) {
      container.hidden = true;
      listEl.innerHTML = '<p class="muted hint">Sin movimientos de capital.</p>';
      return;
    }

    container.hidden = false;
    var html = '<table class="mov-table">' +
      '<thead><tr>' +
      '<th>Fecha</th><th>Tipo</th><th>Cuenta</th><th>Monto</th><th>Tasa</th><th>Nota</th>' +
      '</tr></thead><tbody>' +
      movs.map(function (m) {
        var typeLabel = { contribution: 'Aporte', withdrawal: 'Retiro', transfer: 'Transfer.', exchange: 'Conversión' }[m.type] || m.type;
        var fromAcc = m.out ? (eng.accountById(S.ledger, m.out.account) || {}) : {};
        var toAcc = m.in ? (eng.accountById(S.ledger, m.in.account) || {}) : {};
        var fromName = fromAcc.name || '—';
        var toName = toAcc.name || '—';
        var note = esc(m.note || '');
        var rateDisplay = (m.out && m.out.rateAt != null) ? esc(fmt(m.out.rateAt, 4)) : '—';
        return '<tr>' +
          '<td>' + esc(m.date || '') + '</td>' +
          '<td>' + esc(typeLabel) + '</td>' +
          '<td>' + esc(fromName) + (m.in ? ' → ' + esc(toName) : '') + '</td>' +
          '<td>' + esc(fmtMoney(m.out ? m.out.amount : (m.in && m.in.amount), fromAcc.currency || toAcc.currency)) + '</td>' +
          '<td>' + rateDisplay + '</td>' +
          '<td>' + note + '</td>' +
          '</tr>';
      }).join('') +
      '</tbody></table>';
    listEl.innerHTML = html;
  }

  function bindCapitalForms() {
    var eng = globalThis.CTEngine;

    // ---- Modal de capital: abrir/cerrar ----
    var btnCapital = el('btn-capital');
    if (btnCapital && !btnCapital.dataset.bound) {
      btnCapital.dataset.bound = '1';
      btnCapital.addEventListener('click', showCapitalModal);
    }
    var btnCapitalClose = el('btn-capital-close');
    if (btnCapitalClose && !btnCapitalClose.dataset.bound) {
      btnCapitalClose.dataset.bound = '1';
      btnCapitalClose.addEventListener('click', hideCapitalModal);
    }

    // ---- Botones rápidos ----
    var btnContrib = el('btn-contrib');
    if (btnContrib && !btnContrib.dataset.bound) {
      btnContrib.dataset.bound = '1';
      btnContrib.addEventListener('click', function () {
        // Se puede aportar a cualquier cuenta de cualquier moneda: el selector lleva
        // TODAS las cuentas no archivadas (con su moneda en el texto) y solo se
        // pre-selecciona la primaria si existe.
        var primary = S.ledger.accounts.filter(function (a) { return !a.archived && a.primary; })[0];
        fillAccountSelect('contrib-cuenta');
        if (primary) el('contrib-cuenta').value = primary.id;
        el('contrib-fecha').value = todayISO();
        el('contrib-monto').value = '';
        el('contrib-origen').value = '';
        el('contrib-tasa').value = '';
        el('contrib-msg').textContent = '';
        showDialog('dialog-contrib');
      });
    }

    var btnWithdraw = el('btn-withdraw');
    if (btnWithdraw && !btnWithdraw.dataset.bound) {
      btnWithdraw.dataset.bound = '1';
      btnWithdraw.addEventListener('click', function () {
        fillAccountSelect('withdraw-cuenta');
        el('withdraw-fecha').value = todayISO();
        el('withdraw-monto').value = '';
        el('withdraw-destino').value = '';
        el('withdraw-tasa').value = '';
        el('withdraw-msg').textContent = '';
        pintarSaldoRetiro();
        showDialog('dialog-withdraw');
      });
    }

    var btnConvert = el('btn-convert');
    if (btnConvert && !btnConvert.dataset.bound) {
      btnConvert.dataset.bound = '1';
      btnConvert.addEventListener('click', function () {
        fillAccountSelect('convert-cuenta-from');
        fillAccountSelect('convert-cuenta-to');
        el('convert-fecha').value = todayISO();
        el('convert-monto-from').value = '';
        el('convert-tasa').value = '';
        el('convert-monto-to').value = '';
        el('convert-nota').value = '';
        el('convert-msg').textContent = '';
        pintarInfoConversion();
        showDialog('dialog-convert');
      });
    }

    // ---- Cancelar dialogs ----
    var contribCancel = el('contrib-cancel');
    if (contribCancel && !contribCancel.dataset.bound) {
      contribCancel.dataset.bound = '1';
      contribCancel.addEventListener('click', function () { hideAllDialogs(); });
    }
    var withdrawCancel = el('withdraw-cancel');
    if (withdrawCancel && !withdrawCancel.dataset.bound) {
      withdrawCancel.dataset.bound = '1';
      withdrawCancel.addEventListener('click', function () { hideAllDialogs(); });
    }
    var convertCancel = el('convert-cancel');
    if (convertCancel && !convertCancel.dataset.bound) {
      convertCancel.dataset.bound = '1';
      convertCancel.addEventListener('click', function () { hideAllDialogs(); });
    }

    // ---- Form: Contribuir capital ----
    var formContrib = el('form-contrib');
    if (formContrib && !formContrib.dataset.bound) {
      formContrib.dataset.bound = '1';
      formContrib.addEventListener('submit', function (ev) {
        ev.preventDefault();
        _ultimoErrorCapital = '';
        var msgEl = el('contrib-msg');
        var accountId = el('contrib-cuenta') && el('contrib-cuenta').value;
        var amount = parseFloat(el('contrib-monto') && el('contrib-monto').value);
        var origin = (el('contrib-origen') && el('contrib-origen').value) || '';
        var rate = parseFloat(el('contrib-tasa') && el('contrib-tasa').value);
        var date = el('contrib-fecha') && el('contrib-fecha').value;
        if (!accountId) { _ultimoErrorCapital = 'Elegí una cuenta destino.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!Number.isFinite(amount) || amount <= 0) { _ultimoErrorCapital = 'Monto debe ser un número > 0.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!date) { _ultimoErrorCapital = 'Fecha inválida.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        rate = Number.isFinite(rate) && rate > 0 ? rate : undefined;
        if (createContribution(accountId, amount, origin, rate, date, leerAmbito('contrib-ambito'))) {
          hideAllDialogs();
        } else {
          msgEl.textContent = 'Error al registrar. Revisá los datos.';
          avisoErrorCapital();
        }
      });
    }

    // ---- Form: Retirar capital ----
    var formWithdraw = el('form-withdraw');
    if (formWithdraw && !formWithdraw.dataset.bound) {
      formWithdraw.dataset.bound = '1';
      formWithdraw.addEventListener('submit', function (ev) {
        ev.preventDefault();
        _ultimoErrorCapital = '';
        var msgEl = el('withdraw-msg');
        var accountId = el('withdraw-cuenta') && el('withdraw-cuenta').value;
        var amount = parseFloat(el('withdraw-monto') && el('withdraw-monto').value);
        var destination = (el('withdraw-destino') && el('withdraw-destino').value) || '';
        var rate = parseFloat(el('withdraw-tasa') && el('withdraw-tasa').value);
        var date = el('withdraw-fecha') && el('withdraw-fecha').value;
        if (!accountId) { _ultimoErrorCapital = 'Elegí una cuenta origen.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!Number.isFinite(amount) || amount <= 0) { _ultimoErrorCapital = 'Monto debe ser un número > 0.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!date) { _ultimoErrorCapital = 'Fecha inválida.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        rate = Number.isFinite(rate) && rate > 0 ? rate : undefined;
        if (createWithdrawal(accountId, amount, destination, rate, date, leerAmbito('withdraw-ambito'))) {
          hideAllDialogs();
        } else {
          msgEl.textContent = 'Error al registrar. Revisá los datos (posible saldo insuficiente).';
          avisoErrorCapital();
        }
      });
      // Live balance display on account change
      if (el('withdraw-cuenta')) {
        el('withdraw-cuenta').addEventListener('change', pintarSaldoRetiro);
      }
    }

    // ---- Form: Convertir / Transferir ----
    var formConvert = el('form-convert');
    if (formConvert && !formConvert.dataset.bound) {
      formConvert.dataset.bound = '1';
      formConvert.addEventListener('submit', function (ev) {
        ev.preventDefault();
        _ultimoErrorCapital = '';
        var msgEl = el('convert-msg');
        var fromId = el('convert-cuenta-from') && el('convert-cuenta-from').value;
        var toId = el('convert-cuenta-to') && el('convert-cuenta-to').value;
        var fromAmount = parseFloat(el('convert-monto-from') && el('convert-monto-from').value);
        var rate = parseFloat(el('convert-tasa') && el('convert-tasa').value);
        var manualTo = parseFloat(el('convert-monto-to') && el('convert-monto-to').value);
        var nota = (el('convert-nota') && el('convert-nota').value) || '';
        var date = el('convert-fecha') && el('convert-fecha').value;
        if (!fromId || !toId) { _ultimoErrorCapital = 'Elegí ambas cuentas.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (fromId === toId) { _ultimoErrorCapital = 'Las cuentas origen y destino deben ser distintas.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!Number.isFinite(fromAmount) || fromAmount <= 0) { _ultimoErrorCapital = 'Monto origen debe ser > 0.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!Number.isFinite(rate) || rate <= 0) { _ultimoErrorCapital = 'Tasa debe ser un número > 0.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (!date) { _ultimoErrorCapital = 'Fecha inválida.'; msgEl.textContent = _ultimoErrorCapital; avisoErrorCapital(); return; }
        if (createExchange(fromId, toId, fromAmount, rate, date, leerAmbito('conv-ambito'))) {
          hideAllDialogs();
        } else {
          msgEl.textContent = 'Error al registrar. Revisá los datos.';
          avisoErrorCapital();
        }
      });
      // Auto-calculate delivered amount on rate change
      if (el('convert-tasa')) {
        el('convert-tasa').addEventListener('input', function () {
          var fromAmount = parseFloat(el('convert-monto-from') && el('convert-monto-from').value);
          var rate = parseFloat(el('convert-tasa') && el('convert-tasa').value);
          if (Number.isFinite(fromAmount) && fromAmount > 0 && Number.isFinite(rate) && rate > 0) {
            el('convert-monto-to').value = Number((fromAmount * rate).toFixed(8)).toString();
          }
        });
      }
      // Currency info on account change
      ['convert-cuenta-from', 'convert-cuenta-to'].forEach(function (id) {
        var sel = el(id);
        if (sel) sel.addEventListener('change', pintarInfoConversion);
      });
    }

    // ---- Flujo interno ----
    var btnFlujo = el('btn-flujo');
    if (btnFlujo && !btnFlujo.dataset.bound) {
      btnFlujo.dataset.bound = '1';
      btnFlujo.addEventListener('click', function () {
        el('flujo-fecha').value = todayISO();
        el('flujo-monto').value = '';
        el('flujo-nota').value = '';
        el('flujo-tasa').value = '';
        el('flujo-msg').textContent = '';
        var selOrigenFlujo = el('flujo-origen');
        if (selOrigenFlujo) {
          selOrigenFlujo.disabled = true;
          selOrigenFlujo.innerHTML = '<option value="">— Seleccionar origen —</option>';
        }
        fillAccountSelect('flujo-destino');
        var infoFlujo = el('flujo-currency-info');
        if (infoFlujo) infoFlujo.textContent = '';
        showDialog('dialog-flujo-interno');
      });
    }

    var flujoCancel = el('flujo-cancel');
    if (flujoCancel && !flujoCancel.dataset.bound) {
      flujoCancel.dataset.bound = '1';
      flujoCancel.addEventListener('click', function () {
        hideAllDialogs();
      });
    }

    var formFlujo = el('form-flujo');
    if (formFlujo && !formFlujo.dataset.bound) {
      formFlujo.dataset.bound = '1';
      formFlujo.addEventListener('submit', function (e) {
        e.preventDefault();
        ejecutarFlujoInterno();
      });
    }

    // Cuando cambia el destino, actualizar orígenes disponibles
    var selDestinoFlujo = el('flujo-destino');
    if (selDestinoFlujo && !selDestinoFlujo.dataset.bound) {
      selDestinoFlujo.dataset.bound = '1';
      selDestinoFlujo.addEventListener('change', function () {
        if (this.value) {
          var acc = eng.accountById(S.ledger, this.value);
          if (acc) {
            actualizarOrigenFlujo(acc.currency);
            var info = el('flujo-currency-info');
            if (info) info.textContent = '→ Cuenta destino en ' + acc.currency + '. Selecciona origen con saldo positivo.';
          }
        } else {
          var infoFlujo2 = el('flujo-currency-info');
          if (infoFlujo2) infoFlujo2.textContent = '';
        }
      });
    }

    // ---- Filter: Capital movements list ----
    var filterCapTipo = el('capital-tipo');
    if (filterCapTipo && !filterCapTipo.dataset.bound) {
      filterCapTipo.dataset.bound = '1';
      filterCapTipo.addEventListener('change', function () { renderCapitalMovements(); });
    }
  }

  function bindCuentas() {
    bindAjusteSaldo();
    bindReiniciarLibro();
    // «Ajustar saldo» vive en la tarjeta de cada cuenta y las tarjetas se repintan: la
    // delegación sobre la lista evita rebindear un listener por botón y por repintado.
    const lista = el('cuentas-lista');
    if (lista && !lista.dataset.boundAjuste) {
      lista.dataset.boundAjuste = '1';
      lista.addEventListener('click', function (ev) {
        const btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-ajustar]') : null;
        if (btn) abrirAjusteSaldo(btn.dataset.ajustar);
      });
    }
    const form = el('cuentas-form');
    if (form && !form.dataset.bound) {
      form.dataset.bound = '1';
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        addAccount();
      });
    }
  }

  function addAccount() {
    const eng = globalThis.CTEngine;
    const name = (el('cu-nombre') && el('cu-nombre').value.trim()) || '';
    const currency = (el('cu-moneda') && el('cu-moneda').value) || '';
    const kind = (el('cu-tipo') && el('cu-tipo').value) || 'bank';
    const countryVal = (el('cu-pais') && el('cu-pais').value.trim().toUpperCase()) || '';
    const opening = parseFloat(el('cu-apertura') && el('cu-apertura').value);
    const primary = !!(el('cu-primaria') && el('cu-primaria').checked);
    const msg = el('cu-msg');
    if (!name) { if (msg) msg.textContent = 'Ponle un nombre a la cuenta.'; return; }
    if (eng.CURRENCIES.indexOf(currency) < 0) { if (msg) msg.textContent = 'Moneda inválida.'; return; }
    if (Number.isFinite(opening) && opening < 0) { if (msg) msg.textContent = 'La apertura no puede ser negativa.'; return; }
    const acc = {
      id: 'acc-' + Date.now() + '-' + Math.floor(Math.random() * 1e4),
      name: name, currency: currency, kind: kind,
      country: countryVal || null,
      opening: 0 // legado en solo lectura: el saldo inicial es un asiento 'opening'
    };
    if (primary) {
      S.ledger.accounts.forEach(function (a) { if (a.currency === currency) a.primary = false; });
      acc.primary = true;
    }
    S.ledger.accounts.push(acc);
    eng.save(S.ledger);
    var openingError = '';
    if (Number.isFinite(opening) && opening > 0) {
      try {
        var openingLeg = { account: acc.id, currency: acc.currency, amount: opening };
        var openingRate = S.fx && S.fx.unitsPerUsd[acc.currency];
        if (openingRate != null) openingLeg.rateAt = openingRate;
        eng.appendMovement(S.ledger, aplicarAmbito({
          date: todayISO(), type: 'opening',
          in: openingLeg,
          note: 'Saldo inicial de la cuenta'
        }, leerAmbito('cu-ambito')));
        eng.save(S.ledger);
      } catch (e) {
        openingError = 'Cuenta ' + name + ' creada, pero el saldo inicial no se pudo registrar: ' + e.message;
      }
    }
    if (msg) msg.textContent = openingError || ('Cuenta ' + name + ' agregada.');
    const form = el('cuentas-form');
    if (form && form.reset) form.reset();
    renderCuentas();
    renderResultadoSafe();
  }
  CT.addAccount = addAccount;

  function fillCurrencySelects() {
    const eng = globalThis.CTEngine;
    const sel = el('cu-moneda');
    if (sel && !sel.dataset.filled) {
      sel.dataset.filled = '1';
      sel.innerHTML = eng.CURRENCIES.map(function (c) {
        return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
      }).join('');
    }
  }

  // ==================== BALANCE ====================

  function renderBalance() {
    const holder = el('balance-out');
    if (!holder || !S.ledger) return;
    if (!S.fx) {
      holder.innerHTML = '<div class="card"><p class="muted hint">Cargando tasas para la valoración USD…</p></div>';
      renderPersonas();
      renderTesoreria();
      renderPrestamos();
      return;
    }
    const eng = globalThis.CTEngine;
    const b = eng.balance(S.ledger, S.fx);
    const cuadreBadge = b.cuadre
      ? '<span class="badge badge-ok">Cuadre</span>'
      : '<span class="badge badge-bad">Descuadre</span>';
    let html = '<div class="card"><h2>Resumen ' + cuadreBadge + '</h2>' +
      '<div class="grid2">' +
      '<div class="kv"><span class="k">Activos</span><span class="v num">' + esc(fmtUsd(b.assetsUsd)) + '</span></div>' +
      '<div class="kv"><span class="k">Pasivos (diezmo + tercero)</span><span class="v num">' + esc(fmtUsd(b.liabilities.total)) + '</span></div>' +
      // Lo que te deben los préstamos vivos va aparte del pasivo y solo se pinta si existe.
      (b.receivablesUsd > 0
        ? '<div class="kv"><span class="k">Por cobrar (préstamos)</span><span class="v num">' + esc(fmtUsd(b.receivablesUsd)) + '</span></div>'
        : '') +
      '<div class="kv"><span class="k">Patrimonio</span><span class="v big num">' + esc(fmtUsd(b.equityUsd)) + '</span></div>' +
      '<div class="kv"><span class="k">Revalorización FX</span><span class="v num">' + esc(fmtUsd(b.fxDiffUsd)) + '</span></div>' +
      '</div><p class="muted hint">' + esc(b.fxNote || '') + '</p></div>';

    html += '<div class="card"><h2>Activos por moneda</h2>';
    Object.keys(b.currencies).forEach(function (code) {
      const slot = b.currencies[code];
      html += '<div class="rowline"><span class="name">' + esc(code) + '</span><span class="val num">' +
        esc(fmtMoney(slot.native, code) + ' ≈ ' + (slot.usdNow != null ? fmtUsd(slot.usdNow) : '— sin tasa —')) + '</span></div>';
      slot.accounts.forEach(function (acc) {
        html += '<div class="rowline"><span class="name muted">· ' + esc(acc.name) + '</span><span class="val num">' +
          esc(fmtMoney(acc.native, code)) + '</span></div>';
      });
      if (slot.fxDiff != null) {
        html += '<div class="rowline"><span class="name muted">· FX vs tasas de movim.</span><span class="val num">' +
          esc(fmtUsd(slot.fxDiff)) + '</span></div>';
      }
    });
    html += '</div>';

    html += '<div class="card"><h2>Pasivos (USD crudos)</h2><div class="grid2">' +
      '<div class="kv"><span class="k">Diezmo acumulado</span><span class="v num">' + esc(fmtUsd(b.liabilities.diezmo)) + '</span></div>' +
      '<div class="kv"><span class="k">Tercero acumulado</span><span class="v num">' + esc(fmtUsd(b.liabilities.tercero)) + '</span></div>' +
      '<div class="kv"><span class="k">Total</span><span class="v big num">' + esc(fmtUsd(b.liabilities.total)) + '</span></div>' +
      '</div></div>';

    if (b.warnings.length) {
      html += '<div class="card"><h2>Avisos</h2>' + b.warnings.map(function (w) {
        return '<p class="warnline">⚠ ' + esc(w) + '</p>';
      }).join('') + '</div>';
    }

    html += '<div class="card"><h2>Distribución por país</h2>';
    const byCountry = {};
    S.ledger.accounts.forEach(function (acc) {
      if (acc.archived) return;
      const bb = eng.accountBalance(S.ledger, acc.id);
      const key = (acc.country || 'sin país') + ' · ' + acc.currency;
      byCountry[key] = (byCountry[key] || 0) + bb.native;
    });
    const keys = Object.keys(byCountry).sort();
    html += keys.map(function (k) {
      const parts = k.split(' · ');
      const usd = S.fx && S.fx.unitsPerUsd[parts[1]] != null ? byCountry[k] / S.fx.unitsPerUsd[parts[1]] : null;
      return '<div class="rowline"><span class="name">' + esc(k) + '</span><span class="val num">' +
        esc(fmtMoney(byCountry[k], parts[1]) + ' ≈ ' + (usd != null ? fmtUsd(usd) : '—')) + '</span></div>';
    }).join('') || '<p class="muted hint">—</p>';
    html += '</div>';

    holder.innerHTML = html;
    renderPersonas();
    renderTesoreria();
    renderPrestamos();
  }
  CT.renderBalance = renderBalance;
  CT.parts.balance = renderBalance;

  // ==================== PERSONAS (25 % por persona + diezmo) ====================

  /* Sesión EN MEMORIA del modal «Pagar a …»: las cuotas se acumulan aquí y solo se
   * escriben en el libro al pulsar «Confirmar pago». Cerrar o cancelar anula la sesión
   * entera (no se persiste nada) y abrir el modal la reinicia.
   *   { persona, cuotas: [{ accountId, currency, amountNative, usd }], confirmando } */
  var pagoSesion = null;

  /* Card «Personas» del Balance: la deuda de cada persona se DERIVA del libro
   * (CTEngine.personLedger), no se guarda estado nuevo ni se toca el histórico.
   * Se separa en dos secciones porque son dos deudas distintas: POR PAGAR (balance
   * > 0: le debes el 25 % / el diezmo) y POR COBRAR (balance < 0: te debe). Solo
   * se lista quien tiene deuda: balance 0 no aparece (su informe sigue disponible
   * mientras el diálogo esté abierto). «Pagar» solo en POR PAGAR: no se le paga a
   * quien te debe. */
  function filaPersona(name, saldo, conPagar, cobrarId) {
    return '<div class="rowline"><span class="name">' + esc(name) + '</span>' +
      '<span class="val num">' + esc(fmtUsd(saldo)) + '</span></div>' +
      '<div class="persona-acciones">' +
      (conPagar ? '<button type="button" class="btn btn-small" data-pago-persona="' + esc(name) + '">Pagar</button>' : '') +
      (cobrarId ? '<button type="button" class="btn btn-small" data-cobrar="' + esc(cobrarId) + '">Cobrar</button>' : '') +
      '<button type="button" class="btn btn-small" data-informe-persona="' + esc(name) + '">Informe</button>' +
      '</div>';
  }

  function renderPersonas() {
    const holder = el('personas-lista');
    if (!holder || !S.ledger) return;
    const libro = globalThis.CTEngine.personLedger(S.ledger, S.fx);
    const nombres = Object.keys(libro).sort();
    const porPagar = nombres.filter(function (n) { return libro[n].balance > 0; });
    const porCobrar = nombres.filter(function (n) { return libro[n].balance < 0; });
    // Préstamo pendiente más antiguo de cada persona (`prestamos` ya viene ordenado
    // por fecha y seq): es el que abre el botón «Cobrar» de POR COBRAR.
    const pendientePorPersona = {};
    if (S.fx) {
      globalThis.CTEngine.prestamos(S.ledger, S.fx).prestamos.forEach(function (p) {
        if (p.estado !== 'pendiente' || !p.persona || pendientePorPersona[p.persona]) return;
        pendientePorPersona[p.persona] = p.id;
      });
    }
    if (!porPagar.length && !porCobrar.length) {
      holder.innerHTML = '<p class="muted hint">Sin deudas registradas.</p>';
      return;
    }
    let html = '<h3 class="personas-seccion">POR PAGAR</h3>';
    html += porPagar.length
      ? porPagar.map(function (n) { return filaPersona(n, libro[n].balance, true, null); }).join('')
      : '<p class="muted hint">Nada pendiente.</p>';
    html += '<h3 class="personas-seccion">POR COBRAR</h3>';
    html += porCobrar.length
      ? porCobrar.map(function (n) { return filaPersona(n, libro[n].balance, false, pendientePorPersona[n] || null); }).join('')
      : '<p class="muted hint">Nadie te debe.</p>';
    holder.innerHTML = html;
  }
  CT.renderPersonas = renderPersonas;

  // ==================== TESORERÍA (coste promedio ponderado) ====================

  /* Card «Tesorería» del Balance: SOLO consume `CTEngine.treasury` (el cálculo vive en
   * el motor) y pinta una fila por cuenta con capital o variación (`units` o `realized`
   * distintos de 0). Las cuentas vacías no ensucian la tabla y una cuenta descubierta
   * se marca: la deuda se ve, no se esconde. Los importes con signo llevan «+» en las
   * ganancias para que una pérdida se lea a simple vista. Los `warnings` del motor van
   * al pie, uno por línea: ninguna cifra ausente se rellena con 0. */
  function sinDato(v) { return v == null || typeof v !== 'number' || !Number.isFinite(v); }

  // USD con signo explícito: «+US$ 12,3400» en lo positivo, «—» si el dato no existe.
  function fmtUsdFirmado(v) {
    if (sinDato(v)) return '—';
    return (v > 0 ? '+' : '') + fmtUsd(v);
  }

  // Clase de color por signo: 0 (ni ganancia ni pérdida) no se pinta.
  function claseSigno(v) {
    if (sinDato(v) || v === 0) return '';
    return v > 0 ? 'pos' : 'neg';
  }

  const TESORERIA_COLUMNAS = ['Pais', 'Cuenta', 'Moneda', 'Unidades', 'Coste US$', 'Promedio', 'Hoy', 'Valor US$', 'No realizada', 'Realizada'];

  function renderTesoreria() {
    const holder = el('tesoreria-tabla');
    if (!holder || !S.ledger) return;
    const avisos = el('tesoreria-avisos');
    const pintarAvisos = function (lista) {
      if (avisos) avisos.innerHTML = (lista || []).map(function (w) { return '<p class="warnline">⚠ ' + esc(w) + '</p>'; }).join('');
    };
    if (!S.fx) {
      holder.innerHTML = '<p class="muted hint">Cargando tasas…</p>';
      pintarAvisos([]);
      return;
    }
    const t = globalThis.CTEngine.treasury(S.ledger, S.fx);
    pintarAvisos(t.warnings);

    const ids = Object.keys(t.accounts).filter(function (id) {
      const a = t.accounts[id];
      return a.units !== 0 || a.realized !== 0;
    });
    if (!ids.length) {
      holder.innerHTML = '<p class="muted hint">Sin capital registrado.</p>';
      return;
    }

    // Tasa nativa por USD con 2-6 decimales (el coste promedio puede ser 3,7 o 1.100).
    const NF26 = nf(2, 6);
    const tasa = function (v) { return sinDato(v) ? '—' : NF26.format(v); };
    const usd = function (v) { return sinDato(v) ? '—' : fmtUsd(v); };
    const celdaSigno = function (v) {
      const cls = claseSigno(v);
      return '<td class="num' + (cls ? ' ' + cls : '') + '">' + esc(fmtUsdFirmado(v)) + '</td>';
    };

    let html = '<table class="mov-table tesoreria-tabla"><thead><tr>' +
      TESORERIA_COLUMNAS.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
      '<th></th>' + // columna de acciones: «Compensar» solo en las cuentas descubiertas
      '</tr></thead><tbody>';
    html += ids.map(function (id) {
      const a = t.accounts[id];
      const hoy = S.fx.unitsPerUsd ? S.fx.unitsPerUsd[a.currency] : null;
      return '<tr>' +
        '<td>' + esc(a.country || '—') + '</td>' +
        '<td>' + esc(a.name) + (a.short ? ' <span class="muted">(descubierto)</span>' : '') + '</td>' +
        '<td>' + esc(a.currency) + '</td>' +
        '<td class="num">' + esc(fmtMoney(a.units, a.currency)) + '</td>' +
        '<td class="num">' + esc(usd(a.costUsd)) + '</td>' +
        '<td class="num">' + esc(a.avgRate == null ? '—' : tasa(a.avgRate) + ' ' + a.currency) + '</td>' +
        '<td class="num">' + esc(tasa(hoy)) + '</td>' +
        '<td class="num">' + esc(usd(a.marketUsd)) + '</td>' +
        celdaSigno(a.unrealized) +
        celdaSigno(a.realized) +
        '<td>' + (a.short
          ? '<button type="button" class="btn btn-small" data-compensar="' + esc(id) + '">Compensar</button>'
          : '') + '</td>' +
        '</tr>';
    }).join('');
    html += '</tbody><tfoot><tr class="tesoreria-total">' +
      '<td>TOTAL</td><td></td><td></td><td></td>' +
      '<td class="num">' + esc(usd(t.totals.costUsd)) + '</td>' +
      '<td></td><td></td>' +
      '<td class="num">' + esc(usd(t.totals.marketUsd)) + '</td>' +
      celdaSigno(t.totals.unrealized) +
      celdaSigno(t.totals.realized) +
      '<td></td>' +
      '</tr></tfoot></table>';
    holder.innerHTML = html;
  }
  CT.renderTesoreria = renderTesoreria;

  // ==================== COMPENSAR DESCUBIERTO (cubrir un corto) ====================

  /* Cubrir un descubierto es UNA COMPRA desde otra cuenta: se registra un movimiento
   * `exchange` normal y la variación realizada la calcula el motor
   * (`_treasuryEntry`) al reducir el corto. Aquí solo se previsualiza:
   *   cobraste  = monto · (costUsd / units)   lo cobrado al vender el corto (USD)
   *   pagas     = monto / tasa                 lo que cuesta recomprarlo (USD)
   *   resultado = cobraste − pagas            lo que el motor realizará al cubrir
   * La sesión vive en memoria: cerrar o cancelar no deja rastro en el libro. */
  var compensarSesion = null;

  /* Fila de tesorería de la cuenta en sesión, con las cifras vigentes del motor. */
  function cuentaCortaCompensar() {
    if (!compensarSesion || !S.fx) return null;
    const t = globalThis.CTEngine.treasury(S.ledger, S.fx);
    return t.accounts[compensarSesion.accountId] || null;
  }

  /* Cuentas desde las que se puede pagar: no archivadas, con saldo nativo > 0 y
   * distintas de la propia cuenta corta (no se compra contra sí misma). */
  function cuentasPagoCompensar(shortId) {
    const eng = globalThis.CTEngine;
    return S.ledger.accounts.filter(function (a) {
      if (a.archived || a.id === shortId) return false;
      const bal = eng.accountBalance(S.ledger, a.id);
      return !!bal && bal.native > 1e-9;
    });
  }

  /* Lectura del formulario y cifras derivadas: la comparten el resumen (que pinta y
   * habilita «Compensar») y el propio «Compensar» (que vuelve a validar antes de
   * escribir), así pantalla y registro no pueden discrepar. `saldoUsd` es el saldo
   * de la cuenta de pago valorado en USD (su saldo nativo / unitsPerUsd). */
  function leerCompensar() {
    const eng = globalThis.CTEngine;
    const corta = cuentaCortaCompensar();
    if (!corta) return null;
    const pendiente = -corta.units;
    // En un corto `units` y `costUsd` son negativos: el cociente es el precio medio
    // de VENTA en USD por unidad (positivo).
    const costePorUnidad = corta.short ? corta.costUsd / corta.units : null;
    const montoEl = el('comp-monto');
    const tasaEl = el('comp-tasa');
    const cuentaEl = el('comp-cuenta');
    const monto = parseNumInput(montoEl ? montoEl.value : '');
    const tasa = parseNumInput(tasaEl ? tasaEl.value : '');
    const pagoId = cuentaEl ? cuentaEl.value : '';
    const pago = pagoId ? eng.accountById(S.ledger, pagoId) : null;
    const balPago = pago ? eng.accountBalance(S.ledger, pago.id) : null;
    const tasaPago = (pago && S.fx && S.fx.unitsPerUsd) ? S.fx.unitsPerUsd[pago.currency] : null;
    const saldoUsd = (balPago && tasaPago != null) ? balPago.native / tasaPago : null;
    const cobraste = monto * costePorUnidad;
    const pagas = monto / tasa;
    const resultado = cobraste - pagas;
    const montoOk = Number.isFinite(monto) && monto > 0 && monto <= pendiente + 1e-9;
    const tasaOk = Number.isFinite(tasa) && tasa > 0;
    const saldoInsuficiente = saldoUsd != null && Number.isFinite(pagas) && pagas > saldoUsd + 1e-9;
    return {
      corta: corta, pendiente: pendiente, costePorUnidad: costePorUnidad,
      monto: monto, tasa: tasa, pago: pago, tasaPago: tasaPago, saldoUsd: saldoUsd,
      cobraste: cobraste, pagas: pagas, resultado: resultado,
      saldoInsuficiente: saldoInsuficiente,
      valido: montoOk && tasaOk && !!pago && !saldoInsuficiente
    };
  }

  /* Resumen de la compensación: lo cobrado al vender el corto, lo que se paga ahora
   * y el resultado (con signo y color). Si el monto no cae en (0, pendiente], la tasa
   * no sirve o la cuenta de pago no alcanza, «Compensar» queda deshabilitado.
   * Las tres cifras van a 2 decimales fijos (centavos, como un recibo): la precisión
   * de 4 decimales de `fmtUsd` mostraría fracciones de centavo que no existen. */
  function actualizarResumenCompensar() {
    const holder = el('comp-resumen');
    const ok = el('comp-ok');
    const d = leerCompensar();
    if (!holder) return;
    if (!d) {
      holder.innerHTML = '<p class="muted hint">Sin cuenta en descubierto.</p>';
      if (ok) ok.disabled = true;
      return;
    }
    // USD a 2 decimales fijos, con el separador de miles/coma decimal de la app.
    const fmtUsd2 = function (v) {
      const n = Number(v);
      if (!Number.isFinite(n)) return '—';
      return 'US$ ' + fmt(n, 2);
    };
    const linea = function (etiqueta, valor, cls) {
      return '<div class="rowline"><span class="name">' + esc(etiqueta) + '</span>' +
        '<span class="val num' + (cls ? ' ' + cls : '') + '">' + esc(valor) + '</span></div>';
    };
    // Banda muerta de medio centavo: los importes del motor vienen redondeados a 3
    // decimales, así que por debajo de 0,005 US$ no hay diferencia real que pintar.
    const resultado = Math.abs(d.resultado) < 0.005 ? 0 : d.resultado;
    holder.innerHTML =
      linea('Cobraste al vender', fmtUsd2(d.cobraste)) +
      linea('Pagas ahora', fmtUsd2(d.pagas)) +
      linea('Resultado', (resultado > 0 ? '+' : '') + fmtUsd2(resultado), claseSigno(resultado)) +
      (d.saldoInsuficiente
        ? '<p class="neg">⚠ La cuenta elegida no tiene saldo suficiente (tiene ' + esc(fmtUsd(d.saldoUsd)) + ').</p>'
        : '');
    if (ok) ok.disabled = !d.valido;
  }

  /* Abre «Compensar descubierto»: pendiente en unidades nativas, monto = todo el
   * pendiente (se puede bajar para cubrir solo una parte), cuentas de pago con saldo
   * y la tasa de compra de la moneda del corto (editable). */
  function abrirCompensar(accountId) {
    const dialog = el('dialog-compensar');
    if (!dialog || !S.fx) return;
    const t = globalThis.CTEngine.treasury(S.ledger, S.fx);
    const corta = t.accounts[accountId];
    if (!corta || !corta.short) { avisoError('No se pudo compensar', 'La cuenta no está en descubierto.'); return; }
    compensarSesion = { accountId: accountId };
    const pendiente = -corta.units;
    const nom = el('comp-persona-cuenta');
    if (nom) nom.textContent = corta.name;
    const pend = el('comp-pendiente');
    if (pend) pend.textContent = fmtMoney(pendiente, corta.currency);
    const monto = el('comp-monto');
    // El pendiente viene redondeado a 6 decimales por el motor: se escribe tal cual
    // (sin separador de miles, que el <input type="number"> rechazaría) para que el
    // prellenado pase la validación monto <= pendiente.
    if (monto) monto.value = String(Math.round(pendiente * 1e6) / 1e6);
    const sel = el('comp-cuenta');
    if (sel) {
      sel.innerHTML = cuentasPagoCompensar(corta.id).map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' (' + esc(a.currency) + ')</option>';
      }).join('') || '<option value="">— sin cuentas con saldo —</option>';
    }
    const tasa = el('comp-tasa');
    const tasaHoy = S.fx.unitsPerUsd[corta.currency];
    if (tasa) tasa.value = tasaHoy != null ? String(tasaHoy) : '';
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    actualizarResumenCompensar();
  }

  /* Cerrar o cancelar descarta la sesión sin tocar el libro. */
  function cerrarCompensar() {
    const dialog = el('dialog-compensar');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
    compensarSesion = null;
  }

  /* «Compensar»: registra UN movimiento `exchange`. La pata de salida va en la moneda
   * de la cuenta que paga (`pagas` convertido con su propia tasa; en USD es `pagas`
   * tal cual) y la de entrada por el monto comprado a la tasa de compra. La variación
   * realizada NO se escribe: la calcula el motor al cubrir el corto.
   * Si el motor rechaza el asiento, el modal queda abierto para corregir. */
  function confirmarCompensar() {
    const eng = globalThis.CTEngine;
    const d = leerCompensar();
    if (!d) { avisoError('No se pudo compensar', 'No hay un descubierto en sesión: cerrá y volvé a abrirlo.'); return; }
    if (!d.valido) { avisoError('Datos inválidos', 'Revisá el monto, la tasa y el saldo de la cuenta de pago.'); return; }
    const mv = {
      date: todayISO(),
      type: 'exchange',
      out: {
        account: d.pago.id,
        currency: d.pago.currency,
        amount: d.pago.currency === 'USD' ? d.pagas : d.pagas * d.tasaPago,
        rateAt: d.tasaPago
      },
      in: { account: d.corta.id, currency: d.corta.currency, amount: d.monto, rateAt: d.tasa },
      note: 'Compensacion de descubierto',
      meta: { compensacion: true }
    };
    try {
      eng.appendMovement(S.ledger, mv);
      eng.save(S.ledger);
    } catch (e) {
      avisoError('No se pudo compensar', 'No se pudo registrar: ' + e.message);
      return;
    }
    const nombre = d.corta.name;
    const comprado = fmtMoney(d.monto, d.corta.currency);
    const realizada = fmtUsdFirmado(d.resultado);
    cerrarCompensar();
    afterLedgerMutation();
    toast('Descubierto de ' + nombre + ' compensado: ' + comprado +
      ' · variación realizada ' + realizada + '.');
  }

  /* Enlaces de la tabla de tesorería y de su modal. Los botones «Compensar» se
   * rehacen en cada repintado, así que el clic se toma por delegación. */
  function bindTesoreria() {
    const tabla = el('tesoreria-tabla');
    if (tabla && tabla.addEventListener && !tabla.dataset.bound) {
      tabla.dataset.bound = '1';
      tabla.addEventListener('click', function (ev) {
        const t = ev && ev.target;
        const btn = (t && t.closest) ? t.closest('[data-compensar]') : null;
        if (btn) abrirCompensar(btn.dataset.compensar);
      });
    }
    const ok = el('comp-ok');
    if (ok && !ok.dataset.bound) {
      ok.dataset.bound = '1';
      ok.addEventListener('click', confirmarCompensar);
    }
    const cancel = el('comp-cancel');
    if (cancel && !cancel.dataset.bound) {
      cancel.dataset.bound = '1';
      cancel.addEventListener('click', cerrarCompensar);
    }
    ['comp-monto', 'comp-tasa', 'comp-cuenta'].forEach(function (id) {
      const campo = el(id);
      if (!campo || campo.dataset.bound) return;
      campo.dataset.bound = '1';
      campo.addEventListener('input', actualizarResumenCompensar);
      campo.addEventListener('change', actualizarResumenCompensar);
    });
  }
  CT.bindTesoreria = bindTesoreria;

  // ==================== PRÉSTAMOS A PERSONAS (interfaz) ====================

  /* Card «Prestamos» del Balance: SOLO consume `CTEngine.prestamos(S.ledger, S.fx)`
   * (usdOrigen / usdHoy / cobrado / pendiente / resultado y estado). Lo que el motor
   * no puede valorar llega null y se pinta «—»: nunca un 0 inventado; los avisos del
   * motor (tipo B sin tasa, préstamo sin monto) van al pie.
   * Un préstamo es UN movimiento (`withdrawal` con `meta.concepto='prestamo'`) y su
   * devolución otro (`contribution` con `meta.concepto='cobro'` y el mismo
   * `prestamoId`, puede haber cobros parciales): aquí no se calcula nada. */
  const PRESTAMOS_COLUMNAS = ['Fecha', 'Persona', 'Tipo', 'Moneda', 'Monto', 'Tasa origen',
    'US$ origen', 'US$ hoy', 'Cobrado US$', 'Pendiente US$', 'Resultado US$', 'Estado'];

  function tipoPrestamo(tipo) {
    return tipo === 'B' ? 'B (abierta)' : 'A (fija)';
  }

  function estadoPrestamoHtml(estado) {
    return estado === 'cobrado'
      ? '<span class="badge badge-ok">cobrado</span>'
      : '<span class="badge badge-warn">pendiente</span>';
  }

  function renderPrestamos() {
    const holder = el('prestamos-tabla');
    if (!holder || !S.ledger) return;
    const avisos = el('prestamos-avisos');
    const pintarAvisos = function (lista) {
      if (avisos) avisos.innerHTML = (lista || []).map(function (w) {
        return '<p class="warnline">⚠ ' + esc(w) + '</p>';
      }).join('');
    };
    if (!S.fx) {
      holder.innerHTML = '<p class="muted hint">Cargando tasas…</p>';
      pintarAvisos([]);
      return;
    }
    const p = globalThis.CTEngine.prestamos(S.ledger, S.fx);
    pintarAvisos(p.warnings);
    if (!p.prestamos.length) {
      holder.innerHTML = '<p class="muted hint">Sin prestamos registrados.</p>';
      return;
    }

    // Tasa nativa por USD con 2-6 decimales (una tasa puede ser 1 o 1.100,50).
    const NF26 = nf(2, 6);
    const tasa = function (v) { return sinDato(v) ? '—' : NF26.format(v); };
    const usd = function (v) { return sinDato(v) ? '—' : fmtUsd(v); };

    let html = '<table class="mov-table prestamos-tabla"><thead><tr>' +
      PRESTAMOS_COLUMNAS.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
      '<th></th>' + // columna de acciones: «Cobrar» solo en los pendientes
      '</tr></thead><tbody>';
    html += p.prestamos.map(function (it) {
      const signo = claseSigno(it.resultadoUsd);
      return '<tr>' +
        '<td>' + esc(it.date || '—') + '</td>' +
        '<td>' + esc(it.persona || '—') + '</td>' +
        '<td>' + esc(tipoPrestamo(it.tipo)) + '</td>' +
        '<td>' + esc(it.moneda || '—') + '</td>' +
        '<td class="num">' + esc(fmtMoney(it.monto, it.moneda)) + '</td>' +
        '<td class="num">' + esc(tasa(it.tasaOrigen)) + '</td>' +
        '<td class="num">' + esc(usd(it.usdOrigen)) + '</td>' +
        '<td class="num">' + esc(usd(it.usdHoy)) + '</td>' +
        '<td class="num">' + esc(usd(it.cobradoUsd)) + '</td>' +
        '<td class="num">' + esc(usd(it.pendienteUsd)) + '</td>' +
        '<td class="num' + (signo ? ' ' + signo : '') + '">' + esc(fmtUsdFirmado(it.resultadoUsd)) + '</td>' +
        '<td>' + estadoPrestamoHtml(it.estado) + '</td>' +
        '<td>' + (it.estado === 'pendiente'
          ? '<button type="button" class="btn btn-small" data-cobrar="' + esc(it.id) + '">Cobrar</button>'
          : '') + '</td>' +
        '</tr>';
    }).join('');
    const signoTotales = claseSigno(p.totals.resultadoUsd);
    html += '</tbody><tfoot><tr class="tesoreria-total">' +
      '<td>TOTAL</td><td></td><td></td><td></td><td></td><td></td>' +
      '<td class="num">' + esc(usd(p.totals.usdOrigen)) + '</td>' +
      '<td class="num">—</td>' +
      '<td class="num">' + esc(usd(p.totals.cobradoUsd)) + '</td>' +
      '<td class="num">' + esc(usd(p.totals.pendienteUsd)) + '</td>' +
      '<td class="num' + (signoTotales ? ' ' + signoTotales : '') + '">' +
        esc(fmtUsdFirmado(p.totals.resultadoUsd)) + '</td>' +
      '<td></td><td></td>' +
      '</tr></tfoot></table>';
    holder.innerHTML = html;
  }
  CT.renderPrestamos = renderPrestamos;

  /* Cuentas de UNA moneda desde las que puede salir dinero: no archivadas, de esa
   * moneda y con saldo nativo > 0 (mismo criterio que «Compensar descubierto», pero
   * sin convertir nada: un préstamo sale de una cuenta de SU moneda). */
  function cuentasConSaldoDeMoneda(moneda) {
    const eng = globalThis.CTEngine;
    return S.ledger.accounts.filter(function (a) {
      if (a.archived) return false;
      if (a.currency !== moneda) return false;
      const bal = eng.accountBalance(S.ledger, a.id);
      return !!bal && bal.native > 1e-9;
    });
  }

  /* Reconstruye el selector con las cuentas de `moneda` con saldo (orden del libro).
   * Conserva la cuenta elegida si sigue en la lista; si no, selecciona la primera. */
  function llenarCuentasConSaldo(selId, moneda) {
    const sel = el(selId);
    if (!sel) return;
    const previa = sel.value;
    const cuentas = cuentasConSaldoDeMoneda(moneda);
    sel.innerHTML = cuentas.map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' (' + esc(a.currency) + ')</option>';
    }).join('') || '<option value="">— sin cuentas ' + esc(moneda) + ' con saldo —</option>';
    const sigue = cuentas.filter(function (a) { return a.id === previa; })[0];
    sel.value = sigue ? sigue.id : (cuentas[0] ? cuentas[0].id : '');
  }

  /* Primera divisa distinta de USD con tasa publicada: la moneda por defecto del
   * tipo B, que es el único que se revalúa. */
  function monedaAbiertaPorDefecto() {
    const conTasa = globalThis.CTEngine.CURRENCIES.filter(function (c) {
      return c !== 'USD' && S.fx && S.fx.unitsPerUsd[c] != null;
    });
    return conTasa[0] || 'VES';
  }

  function llenarMonedasPrestamo() {
    const sel = el('pr-moneda');
    if (!sel) return;
    sel.innerHTML = globalThis.CTEngine.CURRENCIES.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    sel.value = 'USD';
  }

  /* La tasa de origen se prellena con la tasa de HOY de la moneda elegida, pero queda
   * EDITABLE: es la tasa a la que TÚ valoras el préstamo (no tiene que ser la de hoy). */
  function prefillTasaPrestamo() {
    const sel = el('pr-moneda');
    const tasa = el('pr-tasa');
    if (!tasa) return;
    const rate = (S.fx && sel) ? S.fx.unitsPerUsd[sel.value] : null;
    tasa.value = rate != null ? String(rate) : '';
  }

  /* Moneda en la que se contrata el préstamo: el tipo A se debe en USD (la moneda se
   * oculta y queda fija en USD); el tipo B, en la del selector #pr-moneda. */
  function monedaDePrestamo() {
    const tipo = (el('pr-tipo') && el('pr-tipo').value) === 'B' ? 'B' : 'A';
    if (tipo === 'A') return 'USD';
    return String((el('pr-moneda') && el('pr-moneda').value) || 'USD');
  }

  /* Tipo A: la deuda es fija en USD (la moneda se oculta y queda en USD, porque en A
   * se presta en USD). Tipo B: se debe en la moneda elegida y se revalúa a la tasa de
   * hoy, así que moneda y tasa de origen se muestran. El selector de cuenta se
   * reconstruye siempre: solo ofrece cuentas de la moneda del préstamo. */
  function aplicarTipoPrestamo(tipoValor) {
    const esB = tipoValor === 'B';
    const campoTasa = el('pr-tasa-campo');
    const campoMoneda = el('pr-moneda-campo');
    const selMoneda = el('pr-moneda');
    if (campoTasa) campoTasa.hidden = !esB;
    if (campoMoneda) campoMoneda.hidden = !esB;
    if (selMoneda) {
      selMoneda.disabled = !esB;
      if (!esB) selMoneda.value = 'USD';
      else if (selMoneda.value === 'USD') selMoneda.value = monedaAbiertaPorDefecto();
    }
    prefillTasaPrestamo();
    llenarCuentasConSaldo('pr-cuenta', monedaDePrestamo());
    actualizarResumenPrestamo();
  }

  /* Lectura del formulario y cifras derivadas: la comparten el resumen (que pinta y
   * habilita «Crear prestamo») y el propio «Crear prestamo» (que vuelve a validar),
   * así pantalla y registro no pueden discrepar.
   *   montoNativo = importe REAL que sale de la cuenta, en SU moneda: la cuenta es
   *                 SIEMPRE de la moneda del préstamo, así que es el mismo `monto`
   *                 (no hay ninguna conversión)
   *   usdDeuda    = valor de la deuda a la tasa de ORIGEN (lo que el préstamo vale
   *                 para ti): en tipo A es el `monto`; en B, `monto / tasaOrigen`
   *   sinTasa     = la moneda del préstamo no tiene tasa publicada hoy: el asiento
   *                 no se puede valorar, así que no se puede registrar
   *   hayCuentas  = hay alguna cuenta de esa moneda con saldo para prestar */
  function leerNuevoPrestamo() {
    const eng = globalThis.CTEngine;
    const persona = String((el('pr-persona') && el('pr-persona').value) || '').trim();
    const tipo = (el('pr-tipo') && el('pr-tipo').value) === 'B' ? 'B' : 'A';
    const moneda = monedaDePrestamo();
    const monto = parseNumInput(el('pr-monto') ? el('pr-monto').value : '');
    const tasaOrigen = tipo === 'A' ? 1 : parseNumInput(el('pr-tasa') ? el('pr-tasa').value : '');
    const cuentaId = el('pr-cuenta') ? el('pr-cuenta').value : '';
    const cuenta = cuentaId ? eng.accountById(S.ledger, cuentaId) : null;
    const fecha = (el('pr-fecha') && el('pr-fecha').value) || todayISO();
    const rateMoneda = moneda === 'USD' ? 1 : (S.fx ? S.fx.unitsPerUsd[moneda] : null);
    const sinTasa = rateMoneda == null;
    // La cuenta tiene que ser de la MISMA moneda que el préstamo (se revalida aquí
    // aunque el selector ya la filtre: manipular el DOM no puede grabar otra divisa).
    const cuentaValida = !!cuenta && cuenta.currency === moneda;
    const montoOk = Number.isFinite(monto) && monto > 0;
    const tasaOk = tipo === 'A' || (Number.isFinite(tasaOrigen) && tasaOrigen > 0);
    const usdDeuda = (montoOk && tasaOk) ? (tipo === 'A' ? monto : monto / tasaOrigen) : null;
    const saldo = cuentaValida ? eng.accountBalance(S.ledger, cuenta.id) : null;
    const saldoNativo = saldo ? saldo.native : null;
    const saldoInsuficiente = !!(montoOk && saldoNativo != null && monto > saldoNativo + 1e-9);
    const hayCuentas = cuentasConSaldoDeMoneda(moneda).length > 0;
    return {
      persona: persona, tipo: tipo, moneda: moneda, monto: monto, tasaOrigen: tasaOrigen,
      cuenta: cuentaValida ? cuenta : null, fecha: fecha, montoNativo: montoOk ? monto : null,
      usdDeuda: usdDeuda, saldoNativo: saldoNativo, saldoInsuficiente: saldoInsuficiente,
      sinTasa: sinTasa, hayCuentas: hayCuentas,
      valido: !!persona && montoOk && tasaOk && cuentaValida && !saldoInsuficiente &&
        !sinTasa && hayCuentas
    };
  }

  function actualizarResumenPrestamo() {
    const holder = el('pr-resumen');
    const ok = el('pr-ok');
    const etiquetaMoneda = el('pr-monto-moneda');
    const d = leerNuevoPrestamo();
    if (etiquetaMoneda) etiquetaMoneda.textContent = '(' + d.moneda + ')';
    if (!holder) return;
    let html = '';
    if (d.usdDeuda != null) {
      html += '<div class="rowline"><span class="name">Se presta</span>' +
        '<span class="val num">' + esc(fmtMoney(d.monto, d.moneda) + ' = ' + fmtUsd(d.usdDeuda)) + '</span></div>';
    } else {
      html += '<p class="muted hint">Elegí el monto' + (d.tipo === 'B' ? ' y la tasa de origen' : '') + '.</p>';
    }
    // Un solo aviso, el que bloquea: sin tasa no hay valoración posible; sin cuentas
    // de la moneda no hay de dónde sacar el dinero; con cuenta, el saldo nativo manda.
    if (d.sinTasa) {
      html += '<p class="neg">⚠ Sin tasa publicada para ' + esc(d.moneda) +
        ': el préstamo no se puede registrar.</p>';
    } else if (!d.hayCuentas) {
      html += '<p class="neg">⚠ No hay cuentas ' + esc(d.moneda) + ' con saldo para prestar.</p>';
    } else if (d.saldoInsuficiente) {
      html += '<p class="neg">⚠ La cuenta elegida no tiene saldo suficiente (tiene ' +
        esc(fmtMoney(d.saldoNativo, d.moneda)) + ').</p>';
    }
    holder.innerHTML = html;
    if (ok) ok.disabled = !d.valido;
  }

  /* Abre «Nuevo prestamo»: tipo A (deuda fija en USD) por defecto, fecha de hoy,
   * cuentas de la moneda del préstamo con saldo y el resumen en vivo. Mismo patrón de
   * overlay que el resto de modales; cerrar o cancelar no deja rastro en el libro. */
  function abrirNuevoPrestamo() {
    const dialog = el('dialog-prestamo');
    if (!dialog || !S.ledger) return;
    if (!S.fx) { avisoError('No se pudo crear el préstamo', 'Faltan las tasas para valorar el prestamo.'); return; }
    const persona = el('pr-persona');
    if (persona) persona.value = '';
    const monto = el('pr-monto');
    if (monto) monto.value = '';
    const tipo = el('pr-tipo');
    if (tipo) tipo.value = 'A';
    const fecha = el('pr-fecha');
    if (fecha) fecha.value = todayISO();
    llenarMonedasPrestamo();
    aplicarTipoPrestamo('A');
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    actualizarResumenPrestamo();
  }

  function cerrarNuevoPrestamo() {
    const dialog = el('dialog-prestamo');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* «Crear prestamo»: registra UN movimiento `withdrawal` con `meta.concepto`,
   * `meta.prestamoId` y `meta.prestamo = { tipo, moneda, monto, tasaOrigen }`. El
   * `monto` de `meta.prestamo` es la DEUDA (USD en tipo A, moneda nativa en tipo B);
   * `out.amount` es el importe REAL que sale de la cuenta, en su moneda, y
   * `out.rateAt` la tasa de mercado de hoy de esa moneda (lo que el motor valora).
   * La cuenta es de la moneda del préstamo, así que el importe que sale y la deuda
   * del tipo B son el mismo número: no hay conversión de por medio.
   * Si el motor rechaza el asiento, el modal queda abierto para corregir. */
  function confirmarNuevoPrestamo() {
    const eng = globalThis.CTEngine;
    const d = leerNuevoPrestamo();
    if (!d.valido) { avisoError('Datos inválidos', 'Revisá el nombre, el monto, la tasa y el saldo de la cuenta.'); return; }
    const rateAt = d.moneda === 'USD' ? 1 : S.fx.unitsPerUsd[d.moneda];
    try {
      eng.appendMovement(S.ledger, {
        date: d.fecha,
        type: 'withdrawal',
        out: { account: d.cuenta.id, currency: d.moneda, amount: d.montoNativo, rateAt: rateAt },
        note: 'Prestamo a ' + d.persona,
        meta: {
          person: d.persona,
          concepto: 'prestamo',
          prestamoId: 'pr-' + Date.now(),
          prestamo: { tipo: d.tipo, moneda: d.moneda, monto: d.monto, tasaOrigen: d.tasaOrigen }
        }
      });
      eng.save(S.ledger);
    } catch (e) {
      avisoError('No se pudo registrar', 'No se pudo registrar: ' + e.message);
      return;
    }
    const persona = d.persona;
    const prestado = fmtMoney(d.monto, d.moneda);
    const usd = fmtUsd(d.usdDeuda);
    cerrarNuevoPrestamo();
    afterLedgerMutation();
    toast('Prestamo a ' + persona + ' registrado: ' + prestado + ' (' + usd + ').');
  }

  var cobroSesion = null;

  function prestamoPorId(prestamoId) {
    if (!prestamoId || !S.fx || !S.ledger) return null;
    const lista = globalThis.CTEngine.prestamos(S.ledger, S.fx).prestamos;
    return lista.filter(function (p) { return p.id === prestamoId; })[0] || null;
  }

  /* Prellenado de «Cobrar prestamo»: el pendiente en USD se lleva a la moneda DEL
   * PRÉSTAMO con la tasa de hoy de esa moneda (la que se escribe en `in.rateAt`) y
   * esa tasa queda editable. La cuenta de entrada es siempre de esa moneda, así que
   * no hay cambio de divisa oculto. Se recalcula al cambiar de cuenta, no al editar
   * la tasa. */
  function prefillCobroMonto() {
    const p = cobroSesion ? prestamoPorId(cobroSesion.prestamoId) : null;
    const rate = (p && S.fx)
      ? (p.moneda === 'USD' ? 1 : S.fx.unitsPerUsd[p.moneda])
      : null;
    const tasa = el('co-tasa');
    if (tasa) tasa.value = rate != null ? String(rate) : '';
    const monto = el('co-monto');
    if (monto) {
      monto.value = (p && p.pendienteUsd != null && rate != null)
        ? numInput(p.pendienteUsd * rate, 2)
        : '';
    }
    actualizarResumenCobro();
  }

  /* Lectura del cobro: la cuenta es obligatoria y de la MISMA moneda del préstamo
   * (se revalida aunque el selector ya la filtre), `usdCobrado = monto / tasa` y
   * `hayCuentas` dice si hay alguna cuenta de esa moneda donde recibir el dinero. */
  function leerCobro() {
    if (!cobroSesion) return null;
    const p = prestamoPorId(cobroSesion.prestamoId);
    if (!p) return null;
    const eng = globalThis.CTEngine;
    const cuentaId = el('co-cuenta') ? el('co-cuenta').value : '';
    const cuenta = cuentaId ? eng.accountById(S.ledger, cuentaId) : null;
    const cuentaValida = !!cuenta && cuenta.currency === p.moneda;
    const monto = parseNumInput(el('co-monto') ? el('co-monto').value : '');
    const tasa = parseNumInput(el('co-tasa') ? el('co-tasa').value : '');
    const fecha = (el('co-fecha') && el('co-fecha').value) || todayISO();
    const tasaOk = Number.isFinite(tasa) && tasa > 0;
    const usdCobrado = (Number.isFinite(monto) && monto > 0 && tasaOk) ? monto / tasa : null;
    // Mismo cálculo que el motor tras el cobro: pendiente = usdHoy − cobrado.
    const pendienteTras = (usdCobrado != null && p.pendienteUsd != null) ? p.pendienteUsd - usdCobrado : null;
    const hayCuentas = S.ledger.accounts.some(function (a) {
      return !a.archived && a.currency === p.moneda;
    });
    return {
      p: p, cuenta: cuentaValida ? cuenta : null, monto: monto, tasa: tasa, fecha: fecha,
      usdCobrado: usdCobrado, pendienteTras: pendienteTras, hayCuentas: hayCuentas,
      valido: cuentaValida && Number.isFinite(monto) && monto > 0 && tasaOk
    };
  }

  function actualizarResumenCobro() {
    const holder = el('co-resumen');
    const ok = el('co-ok');
    const etiquetaMoneda = el('co-monto-moneda');
    const d = leerCobro();
    if (etiquetaMoneda) etiquetaMoneda.textContent = d && d.p ? '(' + d.p.moneda + ')' : '';
    if (!holder) return;
    if (!d) {
      holder.innerHTML = '<p class="muted hint">Sin prestamo en sesión.</p>';
      if (ok) ok.disabled = true;
      return;
    }
    const linea = function (etiqueta, valor) {
      return '<div class="rowline"><span class="name">' + esc(etiqueta) + '</span>' +
        '<span class="val num">' + esc(valor) + '</span></div>';
    };
    // Al prellenar el pendiente completo el resto puede quedar en -1e-16: se pinta
    // 0,00 en vez de «US$ -0,0000» (solo presentación; el cálculo no cambia).
    const pendienteMostrado = (d.pendienteTras != null && Math.abs(d.pendienteTras) < 0.005)
      ? 0
      : d.pendienteTras;
    let html = linea('Cobras', fmtMoney(d.monto, d.p.moneda) + ' = ' + fmtUsd(d.usdCobrado)) +
      linea('Pendiente tras el cobro', fmtUsd(pendienteMostrado));
    if (!d.hayCuentas) {
      html += '<p class="neg">⚠ No hay cuentas ' + esc(d.p.moneda) + ' para recibir el cobro.</p>';
    }
    holder.innerHTML = html;
    if (ok) ok.disabled = !d.valido;
  }

  /* Abre «Cobrar prestamo»: entra el dinero en una cuenta de la MONEDA DEL PRÉSTAMO
   * (la primera de la lista), monto = pendiente llevado a esa moneda y la tasa de hoy
   * editable. Solo se ofrecen préstamos pendientes. */
  function abrirCobro(prestamoId) {
    const dialog = el('dialog-cobro');
    if (!dialog || !S.ledger) return;
    if (!S.fx) { avisoError('No se pudo cobrar', 'Faltan las tasas para valorar el prestamo.'); return; }
    const p = prestamoPorId(prestamoId);
    if (!p) { avisoError('No se pudo cobrar', 'Prestamo no encontrado.'); return; }
    if (p.estado !== 'pendiente') { avisoError('No se pudo cobrar', 'Ese prestamo ya esta cobrado.'); return; }
    cobroSesion = { prestamoId: p.id };
    const info = el('co-prestamo-info');
    if (info) {
      info.innerHTML = esc(p.persona || '—') + ' · ' + esc(tipoPrestamo(p.tipo)) +
        ' · pendiente ' + esc(fmtUsd(p.pendienteUsd));
    }
    const sel = el('co-cuenta');
    const cuentas = S.ledger.accounts.filter(function (a) {
      return !a.archived && a.currency === p.moneda;
    });
    if (sel) {
      sel.innerHTML = cuentas.map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' (' + esc(a.currency) + ')</option>';
      }).join('') || '<option value="">— sin cuentas ' + esc(p.moneda) + ' —</option>';
      sel.value = cuentas[0] ? cuentas[0].id : '';
    }
    const fecha = el('co-fecha');
    if (fecha) fecha.value = todayISO();
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    prefillCobroMonto();
  }

  function cerrarCobro() {
    cobroSesion = null;
    const dialog = el('dialog-cobro');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* «Cobrar»: registra UN movimiento `contribution` con `meta.concepto='cobro'` y el
   * `prestamoId` del préstamo (el motor lo aplica como devolución, admitiendo cobros
   * parciales). El monto va en la moneda del préstamo (la misma de la cuenta que
   * recibe) y `in.rateAt` es la tasa de hoy que el usuario confirmó. */
  function confirmarCobro() {
    const eng = globalThis.CTEngine;
    const d = leerCobro();
    if (!d) { avisoError('No se pudo cobrar', 'No hay un cobro en curso: cerra y volve a abrirlo.'); return; }
    if (!d.valido) { avisoError('Datos inválidos', 'Revisá la cuenta, el monto y la tasa.'); return; }
    try {
      eng.appendMovement(S.ledger, {
        date: d.fecha,
        type: 'contribution',
        in: { account: d.cuenta.id, currency: d.p.moneda, amount: d.monto, rateAt: d.tasa },
        note: 'Cobro de prestamo de ' + d.p.persona,
        meta: { person: d.p.persona, concepto: 'cobro', prestamoId: d.p.id }
      });
      eng.save(S.ledger);
    } catch (e) {
      avisoError('No se pudo cobrar', 'No se pudo registrar: ' + e.message);
      return;
    }
    const persona = d.p.persona;
    const cobrado = fmtMoney(d.monto, d.p.moneda);
    const usd = fmtUsd(d.usdCobrado);
    cerrarCobro();
    afterLedgerMutation();
    toast('Cobro de ' + persona + ' registrado: ' + cobrado + ' (' + usd + ').');
  }

  /* Enlaces de la tarjeta «Prestamos» y de los dos modales. Los botones «Cobrar» se
   * rehacen en cada repintado, así que el clic se toma por delegación. */
  function bindPrestamos() {
    const btnNuevo = el('btn-nuevo-prestamo');
    if (btnNuevo && !btnNuevo.dataset.bound) {
      btnNuevo.dataset.bound = '1';
      btnNuevo.addEventListener('click', abrirNuevoPrestamo);
    }
    const tabla = el('prestamos-tabla');
    if (tabla && tabla.addEventListener && !tabla.dataset.bound) {
      tabla.dataset.bound = '1';
      tabla.addEventListener('click', function (ev) {
        const t = ev && ev.target;
        const btn = (t && t.closest) ? t.closest('[data-cobrar]') : null;
        if (btn) abrirCobro(btn.dataset.cobrar);
      });
    }
    const tipo = el('pr-tipo');
    if (tipo && !tipo.dataset.bound) {
      tipo.dataset.bound = '1';
      tipo.addEventListener('change', function () { aplicarTipoPrestamo(tipo.value); });
    }
    const moneda = el('pr-moneda');
    if (moneda && !moneda.dataset.bound) {
      moneda.dataset.bound = '1';
      moneda.addEventListener('change', function () {
        prefillTasaPrestamo();
        llenarCuentasConSaldo('pr-cuenta', monedaDePrestamo());
        actualizarResumenPrestamo();
      });
    }
    ['pr-persona', 'pr-monto', 'pr-tasa', 'pr-cuenta', 'pr-fecha'].forEach(function (id) {
      const campo = el(id);
      if (!campo || campo.dataset.bound) return;
      campo.dataset.bound = '1';
      campo.addEventListener('input', actualizarResumenPrestamo);
      campo.addEventListener('change', actualizarResumenPrestamo);
    });
    const ok = el('pr-ok');
    if (ok && !ok.dataset.bound) {
      ok.dataset.bound = '1';
      ok.addEventListener('click', confirmarNuevoPrestamo);
    }
    const cancel = el('pr-cancel');
    if (cancel && !cancel.dataset.bound) {
      cancel.dataset.bound = '1';
      cancel.addEventListener('click', cerrarNuevoPrestamo);
    }
    const cuentaCobro = el('co-cuenta');
    if (cuentaCobro && !cuentaCobro.dataset.bound) {
      cuentaCobro.dataset.bound = '1';
      cuentaCobro.addEventListener('change', prefillCobroMonto);
    }
    ['co-monto', 'co-tasa', 'co-fecha'].forEach(function (id) {
      const campo = el(id);
      if (!campo || campo.dataset.bound) return;
      campo.dataset.bound = '1';
      campo.addEventListener('input', actualizarResumenCobro);
      campo.addEventListener('change', actualizarResumenCobro);
    });
    const okCobro = el('co-ok');
    if (okCobro && !okCobro.dataset.bound) {
      okCobro.dataset.bound = '1';
      okCobro.addEventListener('click', confirmarCobro);
    }
    const cancelCobro = el('co-cancel');
    if (cancelCobro && !cancelCobro.dataset.bound) {
      cancelCobro.dataset.bound = '1';
      cancelCobro.addEventListener('click', cerrarCobro);
    }
  }
  CT.bindPrestamos = bindPrestamos;

  /* La deuda de una persona está en USD y cada cuota sale en la moneda de SU cuenta
   * (`rateAt` = unitsPerUsd de esa moneda, como en `confirmarPagoPersona`): el monto
   * prellenado muestra el equivalente en esa moneda, no los USD. */
  function montoPagoEnCuenta(usd, cuentaId) {
    const acc = cuentaId ? globalThis.CTEngine.accountById(S.ledger, cuentaId) : null;
    const rate = (acc && S.fx) ? S.fx.unitsPerUsd[acc.currency] : null;
    if (!acc || acc.currency === 'USD' || rate == null) return usd;
    return usd * rate;
  }

  /* Tasa de la cuenta elegida para el pago simple: USD vale 1; una moneda no-USD sin
   * `unitsPerUsd` publicado no tiene tasa (`rate: null`) y el pago simple no se puede
   * registrar desde esa cuenta (misma regla que `usdDeCuota` en cuotas). */
  function tasaCuentaPago(cuentaId) {
    const acc = cuentaId ? globalThis.CTEngine.accountById(S.ledger, cuentaId) : null;
    if (!acc) return { acc: null, rate: null };
    if (acc.currency === 'USD') return { acc: acc, rate: 1 };
    const rate = S.fx ? S.fx.unitsPerUsd[acc.currency] : null;
    return { acc: acc, rate: (rate != null && rate > 0) ? rate : null };
  }

  /* Código de la moneda de la cuenta elegida si el pago simple no puede valorarse por
   * falta de tasa publicada (null si hay cuenta con tasa o si todavía no se eligió). */
  function cuentaPagoSinTasa() {
    const cuentaId = el('pago-cuenta') ? el('pago-cuenta').value : '';
    if (!cuentaId) return null;
    const t = tasaCuentaPago(cuentaId);
    return (t.acc && t.rate == null) ? t.acc.currency : null;
  }

  /* Valor en USD de una cuota en moneda nativa: nativo / unitsPerUsd. Devuelve null
   * si esa moneda no tiene tasa publicada: sin tasa la cuota no se puede comparar con
   * el restante ni valorar el pago, así que no se admite. */
  function usdDeCuota(amountNative, currency) {
    const rate = S.fx ? S.fx.unitsPerUsd[currency] : null;
    if (rate == null || !(rate > 0)) return null;
    return amountNative / rate;
  }

  /* Suma en USD de las cuotas ya cargadas en la sesión (no toca el libro). */
  function totalCuotasPago() {
    if (!pagoSesion) return 0;
    return pagoSesion.cuotas.reduce(function (suma, c) { return suma + c.usd; }, 0);
  }

  /* Deuda viva de la persona según personLedger: es la cifra de «Deuda pendiente», el
   * importe congelado de «Monto a pagar» en modo simple y el tope de cada cuota. Se
   * DERIVA del libro, así que un pago registrado la baja sin guardar estado nuevo. */
  function deudaPagoPersona() {
    if (!pagoSesion) return 0;
    const libro = globalThis.CTEngine.personLedger(S.ledger, S.fx);
    const persona = libro ? libro[pagoSesion.persona] : null;
    return (persona && persona.balance > 0) ? persona.balance : 0;
  }

  /* Modo del modal: la casilla «Pagar en cuotas» decide si «Confirmar pago» registra
   * UN withdrawal por el «Monto a pagar» (simple) o uno por cada cuota cargada. Se lee
   * del DOM para que la casilla y la sesión no puedan desincronizarse. */
  function pagoEnCuotas() {
    const toggle = el('pago-cuotas-toggle');
    return !!(toggle && toggle.checked);
  }

  /* Foto derivada de la sesión (nada de esto se persiste):
   *   deuda     deuda viva de la persona (personLedger, positivo): es el importe
   *             congelado de «Monto a pagar» en modo simple y el tope de cada cuota
   *   total     Σ cuotas cargadas (USD)
   *   restante  deuda − total: lo que queda por pagar tras las cuotas cargadas (acotado
   *             a 0). Es la cifra de «Deuda restante después del pago», del resumen de
   *             deuda y el tope de cada cuota nueva; no hay objetivo que repartir. */
  function estadoPagoPersona() {
    const deuda = deudaPagoPersona();
    const total = totalCuotasPago();
    const restante = Math.max(0, deuda - total);
    return { deuda: deuda, total: total, restante: restante };
  }

  /* Prellenado de «Monto de la cuota»: la deuda que queda por pagar (deuda − Σ cuotas)
   * convertida a la moneda de la cuenta elegida. Se llama al abrir, al cambiar de
   * cuenta, al marcar «Pagar en cuotas», al añadir y al quitar una cuota; ningún otro
   * campo del modal cambia el restante. Sin tasa publicada no hay conversión posible:
   * queda vacío. */
  function prefillMontoCuota() {
    const monto = el('pago-monto');
    if (!monto) return;
    const cuenta = el('pago-cuenta');
    const cuentaId = cuenta ? cuenta.value : '';
    const restante = estadoPagoPersona().restante;
    const tasa = cuentaId ? tasaCuentaPago(cuentaId) : null;
    const sinTasa = !!(tasa && tasa.acc && tasa.rate == null);
    monto.value = (restante > 0 && !sinTasa)
      ? numInput(montoPagoEnCuenta(restante, cuentaId), 2)
      : '';
  }

  /* Pinta las cuotas de la sesión: una fila por cuota con la cuenta de la que sale, el
   * monto nativo, su equivalente en USD y «Quitar» (índice de la cuota en la sesión:
   * al quitar una, las siguientes se renumeran solas al repintar). */
  function pintarCuotasPago() {
    const holder = el('pago-cuotas');
    if (!holder) return;
    if (!pagoSesion || !pagoSesion.cuotas.length) {
      holder.innerHTML = '<p class="muted hint">Sin cuotas todavía.</p>';
      return;
    }
    holder.innerHTML = pagoSesion.cuotas.map(function (c, i) {
      const acc = globalThis.CTEngine.accountById(S.ledger, c.accountId);
      return '<div class="pago-cuota"><span class="pago-cuota-cuenta">' + esc((i + 1) + '. ') +
        esc(acc ? acc.name : c.accountId) + '</span>' +
        '<span class="pago-cuota-monto num">' + esc(fmtMoney(c.amountNative, c.currency)) +
        ' <span class="muted">≈ ' + esc(fmtUsd(c.usd)) + '</span></span>' +
        '<button type="button" class="btn btn-small pago-cuota-quitar" data-quitar-cuota="' + i +
        '">Quitar</button></div>';
    }).join('');
  }

  /* Único punto que decide qué se ve tras cambiar la sesión: deuda mostrada, «Monto a
   * pagar» congelado (solo modo simple) o sección de cuotas (solo con «Pagar en cuotas»
   * marcado), lista, «Deuda restante después del pago», resumen de deuda y el estado de
   * los botones. El aviso de #pago-msg sale de aquí con esta prioridad:
   *   modo simple: deuda 0 > cuenta sin tasa (las dos bloquean «Confirmar pago» con su
   *                aviso) > «Deuda completa: pulse Confirmar pago.»
   *   modo cuotas: sin aviso sin cuotas > «Deuda completa» (restante ≤ 0,01) >
   *                «Se pagará …; quedarán … pendientes.» */
  function refrescarPagoPersona() {
    if (!pagoSesion) return;
    const enCuotas = pagoEnCuotas();
    const est = estadoPagoPersona();
    const sinTasa = enCuotas ? null : cuentaPagoSinTasa();
    const cantidad = pagoSesion.cuotas.length;
    const deudaEl = el('pago-deuda');
    if (deudaEl) deudaEl.textContent = fmtUsd(est.deuda);
    // En cuotas no hay importe congelado: «Monto a pagar» desaparece con su rótulo.
    const objetivoWrap = el('pago-objetivo-wrap');
    if (objetivoWrap) objetivoWrap.hidden = enCuotas;
    const objetivoValor = el('pago-objetivo-valor');
    if (objetivoValor) objetivoValor.textContent = fmtUsd(est.deuda);
    const seccion = el('pago-cuotas-seccion');
    if (seccion) seccion.hidden = !enCuotas;
    pintarCuotasPago();
    const restEl = el('pago-restante');
    if (restEl) {
      restEl.textContent = enCuotas
        ? 'Deuda restante después del pago: ' + fmtUsd(est.restante)
        : '';
    }
    // Resumen de deuda (donde estaba el campo Fecha): solo en cuotas, en vivo con cada
    // cuota añadida o quitada; con Σ = 0 al abrir muestra la deuda completa pendiente.
    const resumenEl = el('pago-resumen-deuda');
    if (resumenEl) {
      resumenEl.hidden = !enCuotas;
      resumenEl.textContent = enCuotas
        ? 'Deuda: ' + fmtUsd(est.deuda) + ' · Pagas ahora: ' + fmtUsd(est.total) +
          ' · Queda: ' + fmtUsd(est.restante)
        : '';
    }
    const add = el('pago-anadir');
    if (add) add.disabled = false;
    const ok = el('pago-ok');
    if (ok) {
      // Simple: la deuda completa (congelada) y cuenta con tasa (no-USD sin tasa no se
      // puede grabar). En cuotas: basta con al menos una cuota cargada; lo que no
      // cubran queda pendiente en la deuda derivada (personLedger).
      ok.disabled = enCuotas ? !(cantidad > 0) : !(est.deuda > 0 && !sinTasa);
    }
    const msg = el('pago-msg');
    if (msg) {
      if (!enCuotas) {
        if (!(est.deuda > 0)) {
          msg.textContent = 'No hay deuda pendiente para esta persona.';
        } else if (sinTasa) {
          msg.textContent = 'Sin tasa publicada para ' + sinTasa +
            ': el pago no se puede registrar desde esa cuenta.';
        } else {
          msg.textContent = 'Deuda completa: pulse Confirmar pago.';
        }
      } else if (cantidad > 0) {
        msg.textContent = est.restante <= 0.01
          ? 'Deuda completa: pulse Confirmar pago.'
          : 'Se pagará ' + fmtUsd(est.total) + '; quedarán ' + fmtUsd(est.restante) + ' pendientes.';
      } else {
        msg.textContent = '';
      }
    }
  }

  /* Abre «Pagar a …» en estado limpio: deuda pendiente visible, «Monto a pagar»
   * congelado a la deuda completa (solo lectura), cuotas vacías, «Pagar en cuotas»
   * desmarcado y cuenta por defecto la primera no archivada. La sesión arranca sin
   * cuotas: no se escribe nada hasta «Confirmar pago»; la fecha del asiento se fija al
   * confirmar (`todayISO()`), no hay campo de fecha en el modal. Mismo patrón de
   * overlay que showConfirmDialog. */
  function abrirPagoPersona(name) {
    const dialog = el('dialog-pago-persona');
    if (!dialog) return;
    const nom = el('pago-persona-nombre');
    if (nom) nom.textContent = name;
    const id = el('pago-persona-id');
    if (id) id.value = name;
    pagoSesion = { persona: name, cuotas: [], confirmando: false };
    const toggle = el('pago-cuotas-toggle');
    if (toggle) toggle.checked = false;
    fillAccountSelect('pago-cuenta');
    prefillMontoCuota();
    refrescarPagoPersona();
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  /* Cerrar o cancelar descarta la sesión: las cuotas no registradas desaparecen y la
   * casilla vuelve a desmarcada. Nada de esto toca el libro. */
  function cerrarPagoPersona() {
    pagoSesion = null;
    const toggle = el('pago-cuotas-toggle');
    if (toggle) toggle.checked = false;
    const holder = el('pago-cuotas');
    if (holder) holder.innerHTML = '';
    const seccion = el('pago-cuotas-seccion');
    if (seccion) seccion.hidden = true;
    const restEl = el('pago-restante');
    if (restEl) restEl.textContent = '';
    const resumenEl = el('pago-resumen-deuda');
    if (resumenEl) {
      resumenEl.textContent = '';
      resumenEl.hidden = true;
    }
    const msg = el('pago-msg');
    if (msg) msg.textContent = '';
    const dialog = el('dialog-pago-persona');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* Aviso de error del modal «Pagar a <persona>»: el motivo va al hint #pago-msg (se
   * conserva por compatibilidad) y, sobre todo, al modal de alerta de la app
   * (#dialog-confirm vía showMessageAction), porque el overlay del pago tapa el hint.
   * Al cerrar el aviso, `closeConfirmAction` preserva overlay y body.modal-open porque
   * #dialog-pago-persona sigue visible debajo y el usuario puede corregir y reintentar. */
  function avisoPagoPersona(titulo, motivo) {
    const msg = el('pago-msg');
    if (msg) msg.textContent = motivo;
    showMessageAction({ title: titulo, message: motivo, okLabel: 'Entendido', danger: true });
  }

  /* Saldo nativo actual de una cuenta del libro (0 si no existe o no hay libro). */
  function saldoCuentaPago(cuentaId) {
    const eng = globalThis.CTEngine;
    const b = (cuentaId && S.ledger && eng) ? eng.accountBalance(S.ledger, cuentaId) : null;
    return b ? b.native : 0;
  }

  /* Aviso informativo de saldo del modal «Pagar a <persona>»: abre el modal de la app
   * (#dialog-confirm vía showMessageAction) sin tocar #pago-msg, que sigue siendo el
   * estado derivado de refrescarPagoPersona (un saldo justo no es un error de validación
   * y no bloquea el pago). */
  function avisoSaldoPago(titulo, motivo) {
    showMessageAction({ title: titulo, message: motivo, okLabel: 'Entendido', danger: true });
  }

  /* Al elegir en #pago-cuenta una cuenta sin saldo (≤ 0), avisa en el momento de que
   * pagar desde ella la dejará en negativo. No bloquea: el modal sigue utilizable.
   * Elegir una cuenta con saldo 0 y después añadir una cuota que lo supera puede mostrar
   * ambos avisos en su momento (primero «Cuenta sin saldo» y luego «Saldo insuficiente»):
   * son eventos distintos (elegir la cuenta / añadir la cuota). */
  function avisarCuentaSinSaldoPago() {
    const cuentaId = el('pago-cuenta') ? el('pago-cuenta').value : '';
    const eng = globalThis.CTEngine;
    const acc = (cuentaId && S.ledger && eng) ? eng.accountById(S.ledger, cuentaId) : null;
    if (!acc) return;
    const saldo = saldoCuentaPago(acc.id);
    if (saldo > 1e-9) return;
    avisoSaldoPago('Cuenta sin saldo', acc.name + ' (' + acc.currency + ') no tiene saldo (' +
      fmtMoney(saldo, acc.currency) + '). Si pagas desde ella, la cuenta quedará en negativo.');
  }

  /* «+ Añadir cuota»: valida y ACUMULA en memoria. La cuota se valora en USD
   * (nativo / unitsPerUsd) y no puede superar la deuda que queda pendiente (+0,01 de
   * tolerancia por el redondeo de los inputs). Aquí no se escribe nada en el libro.
   * Cada rechazo abre el aviso de la app (título «Cuota inválida») con el motivo exacto.
   * Si el importe nativo de la cuota supera el saldo actual de la cuenta, la cuota SÍ se
   * añade y se avisa (título «Saldo insuficiente») de que tras el pago quedará en
   * negativo; el usuario puede seguir y confirmar. */
  function anadirCuotaPago() {
    const eng = globalThis.CTEngine;
    if (!pagoSesion || !pagoEnCuotas()) return;
    const cuentaId = el('pago-cuenta') ? el('pago-cuenta').value : '';
    const monto = parseNumInput(el('pago-monto') ? el('pago-monto').value : '');
    if (!cuentaId) {
      avisoPagoPersona('Cuota inválida', 'Elegí la cuenta de la que sale el pago.');
      return;
    }
    const acc = eng.accountById(S.ledger, cuentaId);
    if (!acc) {
      avisoPagoPersona('Cuota inválida', 'Cuenta no encontrada.');
      return;
    }
    if (!Number.isFinite(monto) || monto <= 0) {
      avisoPagoPersona('Cuota inválida', 'El monto de la cuota debe ser mayor que 0.');
      return;
    }
    const usd = usdDeCuota(monto, acc.currency);
    if (usd == null) {
      avisoPagoPersona('Cuota inválida', 'Sin tasa publicada para ' + acc.currency +
        ': la cuota no se puede sumar al pago.');
      return;
    }
    const restante = estadoPagoPersona().restante;
    if (usd > restante + 0.01) {
      avisoPagoPersona('Cuota inválida', 'La cuota (' + fmtUsd(usd) +
        ') supera la deuda pendiente (' + fmtUsd(restante) + ').');
      return;
    }
    pagoSesion.cuotas.push({ accountId: acc.id, currency: acc.currency, amountNative: monto, usd: usd });
    prefillMontoCuota();
    refrescarPagoPersona();
    const saldo = saldoCuentaPago(acc.id);
    if (monto > saldo + 1e-9) {
      avisoSaldoPago('Saldo insuficiente', acc.name + ' (' + acc.currency + ') tiene ' +
        fmtMoney(saldo, acc.currency) + ' y esta cuota es ' + fmtMoney(monto, acc.currency) +
        ': tras el pago la cuenta quedará en negativo.');
    }
  }

  /* «Quitar» de una cuota: la saca de la sesión y recalcula (lo que queda se renumera
   * al repintar). El libro no se toca. */
  function quitarCuotaPago(indice) {
    if (!pagoSesion || !Number.isFinite(indice)) return;
    if (indice < 0 || indice >= pagoSesion.cuotas.length) return;
    pagoSesion.cuotas.splice(indice, 1);
    prefillMontoCuota();
    refrescarPagoPersona();
  }

  /* «Confirmar pago». Flujo simple: UN `withdrawal` por la DEUDA completa (el importe
   * congelado de «Monto a pagar») desde la cuenta elegida, con `meta.person` y nota
   * «Pago a <persona>». Con «Pagar en cuotas»: un `withdrawal` por cuota (en orden),
   * notado «Pago a <persona> (cuota i/N)»; el importe que las cuotas no cubran queda
   * pendiente en la deuda derivada. En los dos casos la fecha del asiento es HOY
   * (`todayISO()`, el modal no tiene campo de fecha), el libro se guarda una sola vez y
   * personLedger resta el pago del saldo sin borrar histórico. Si el motor rechaza una
   * cuota a mitad, el modal NO se cierra: se informa cuántas entraron y las que faltan
   * quedan en la sesión para reintentar sin duplicar. El flag `confirmando` + el botón
   * deshabilitado evitan el doble clic.
   * Todo motivo que impide confirmar (sesión inválida, sin cuotas, sin cuenta o sin tasa
   * en modo simple, fallo del motor) abre el aviso de la app con el texto exacto; «No hay
   * deuda pendiente para esta persona.» es informativo (el botón nace deshabilitado) y
   * sigue solo en #pago-msg. En modo simple, si el importe nativo del pago supera el saldo
   * nativo de la cuenta, antes de registrar se pide confirmación («Saldo insuficiente»,
   * «Sí, pagar» / «Cancelar»): Cancelar no registra y deja el modal abierto. */
  function confirmarPagoPersona() {
    const eng = globalThis.CTEngine;
    const msg = el('pago-msg');
    if (!pagoSesion) {
      avisoPagoPersona('No se pudo confirmar el pago', 'No hay un pago en curso: cerrá y volvé a abrirlo.');
      return;
    }
    if (pagoSesion.confirmando) return;
    const persona = pagoSesion.persona;
    const fecha = todayISO();
    const botonOk = el('pago-ok');

    if (!pagoEnCuotas()) {
      const deuda = deudaPagoPersona();
      if (!(deuda > 0)) {
        if (msg) msg.textContent = 'No hay deuda pendiente para esta persona.';
        return;
      }
      const cuentaId = el('pago-cuenta') ? el('pago-cuenta').value : '';
      if (!cuentaId) {
        avisoPagoPersona('No se pudo confirmar el pago', 'Elegí la cuenta de la que sale el pago.');
        return;
      }
      const acc = eng.accountById(S.ledger, cuentaId);
      if (!acc) {
        avisoPagoPersona('No se pudo confirmar el pago', 'Cuenta no encontrada.');
        return;
      }
      // Misma validación que en cuotas: una cuenta no-USD sin tasa publicada no puede
      // grabar un débito nativo (se omitiría `rateAt` y la magnitud sería el USD crudo).
      const tasa = tasaCuentaPago(acc.id);
      if (tasa.rate == null) {
        avisoPagoPersona('No se pudo confirmar el pago', 'Sin tasa publicada para ' +
          acc.currency + ': el pago no se puede registrar desde esa cuenta.');
        return;
      }
      const montoNativo = Math.round(montoPagoEnCuenta(deuda, acc.id) * 100) / 100;
      const out = {
        account: acc.id,
        currency: acc.currency,
        // 2 decimales: evita artefactos binarios (5,02 × 1.100 = 5521,999…).
        amount: montoNativo,
        rateAt: tasa.rate
      };
      // Registro efectivo del pago simple (lo llama este mismo flujo o el callback de
      // la confirmación de saldo insuficiente). `confirmando` + botón deshabilitado
      // impiden duplicar el asiento.
      const registrarSimple = function () {
        if (!pagoSesion || pagoSesion.confirmando) return;
        pagoSesion.confirmando = true;
        if (botonOk) botonOk.disabled = true;
        try {
          eng.appendMovement(S.ledger, {
            date: fecha, type: 'withdrawal', out: out,
            note: 'Pago a ' + persona,
            meta: { person: persona }
          });
          eng.save(S.ledger);
        } catch (e) {
          pagoSesion.confirmando = false;
          refrescarPagoPersona();
          avisoPagoPersona('No se pudo registrar', 'No se pudo registrar el pago: ' + e.message);
          return;
        }
        cerrarPagoPersona();
        afterLedgerMutation();
        toast('Pago de ' + fmtUsd(deuda) + ' a ' + persona + ' registrado.');
      };
      const saldo = saldoCuentaPago(acc.id);
      if (montoNativo > saldo + 1e-9) {
        // Saldo insuficiente en modo simple: confirmación explícita («Sí, pagar» /
        // «Cancelar»); Cancelar no registra y el modal de pago sigue abierto.
        showConfirmAction({
          title: 'Saldo insuficiente',
          message: acc.name + ' (' + acc.currency + ') tiene ' + fmtMoney(saldo, acc.currency) +
            ' y el pago es ' + fmtMoney(montoNativo, acc.currency) +
            ': la cuenta quedará en negativo. ¿Registrar el pago igualmente?',
          okLabel: 'Sí, pagar',
          danger: true
        }, registrarSimple);
        return;
      }
      registrarSimple();
      return;
    }

    const cuotas = pagoSesion.cuotas;
    const total = cuotas.length;
    if (!total) {
      avisoPagoPersona('No se pudo confirmar el pago', 'Añadí al menos una cuota antes de confirmar.');
      return;
    }
    pagoSesion.confirmando = true;
    if (botonOk) botonOk.disabled = true;
    let registradas = 0;
    try {
      cuotas.forEach(function (c, i) {
        const out = { account: c.accountId, currency: c.currency, amount: c.amountNative };
        const rate = S.fx && S.fx.unitsPerUsd[c.currency];
        if (rate != null) out.rateAt = rate;
        eng.appendMovement(S.ledger, {
          date: fecha, type: 'withdrawal', out: out,
          note: 'Pago a ' + persona + ' (cuota ' + (i + 1) + '/' + total + ')',
          meta: { person: persona }
        });
        registradas++;
      });
      eng.save(S.ledger);
    } catch (e) {
      const aviso = 'Se registraron ' + registradas + ' de ' + total + ' cuotas: ' + e.message;
      pagoSesion.confirmando = false;
      if (registradas) {
        // Best effort: lo ya añadido al libro se persiste antes de seguir. Las cuotas
        // que faltan quedan en la sesión y la deuda ya baja por lo registrado.
        try { eng.save(S.ledger); } catch (ignorado) { /* el aviso de abajo ya lo cubre */ }
        pagoSesion.cuotas = cuotas.slice(registradas);
      }
      refrescarPagoPersona();
      avisoPagoPersona('No se pudo registrar', aviso);
      return;
    }
    const pagadoUsd = cuotas.reduce(function (suma, c) { return suma + c.usd; }, 0);
    cerrarPagoPersona();
    afterLedgerMutation();
    toast('Pago de ' + fmtUsd(pagadoUsd) + ' a ' + persona + ' registrado en ' + total +
      ' cuota' + (total === 1 ? '' : 's') + '.');
  }

  function kvPersona(k, v, grande) {
    return '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v ' +
      (grande ? 'big ' : '') + 'num">' + esc(v) + '</span></div>';
  }

  /* Mes en curso para el informe del diezmo: `id` = 'YYYY-MM' (como m.date.slice(0,7))
   * y `label` = 'enero 2026'. */
  function mesEnCurso() {
    const iso = todayISO();
    const partes = iso.split('-');
    const m = Number(partes[1]);
    return { id: iso.slice(0, 7), label: (MESES[m - 1] || partes[1]) + ' ' + partes[0] };
  }

  /* Mes anterior a un periodo 'YYYY-MM': '2026-01' → '2025-12'. */
  function mesAnteriorId(periodoId) {
    const anio = Number(periodoId.slice(0, 4));
    const mes = Number(periodoId.slice(5, 7)) - 1;
    const previo = mes < 1 ? { anio: anio - 1, mes: 12 } : { anio: anio, mes: mes };
    return previo.anio + '-' + String(previo.mes).padStart(2, '0');
  }

  /* Tabla del informe: cabeceras escapadas aquí, celdas ya escapadas por quien arma
   * las filas (todas pasan por esc/fmt). */
  function tablaInforme(cabeceras, filas) {
    return '<table class="mov-table"><thead><tr>' +
      cabeceras.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + filas.join('') + '</tbody></table>';
  }

  /* Valoración de un pago en el informe: `personReport` devuelve el importe NATIVO sin
   * moneda ni tasa, así que se recuperan del movimiento del libro (mismo `seq`): nativo
   * en su moneda + «≈ USD» con `amount / rateAt`, igual que `pagosDeTodas`/historial.
   * Sin tasa publicada no se inventa el USD: se muestra el nativo con «— sin tasa —». */
  function montoPagoInformeHtml(eng, p) {
    const movs = (S.ledger && Array.isArray(S.ledger.movements)) ? S.ledger.movements : [];
    let currency = null, rateAt = null;
    for (let i = 0; i < movs.length; i++) {
      const m = movs[i];
      if (m && m.seq === p.seq && m.meta && m.meta.person && m.out) {
        currency = m.out.currency || null;
        rateAt = Number(m.out.rateAt);
        break;
      }
    }
    if (!currency && p.account) {
      const acc = eng.accountById(S.ledger, p.account);
      currency = acc ? acc.currency : null;
    }
    if (!currency) return fmtUsd(p.amount);
    const nativo = fmtMoney(p.amount, currency);
    const usd = currency === 'USD' ? p.amount : (rateAt > 0 ? p.amount / rateAt : null);
    return nativo + ' ≈ ' + (usd != null ? fmtUsd(usd) : '— sin tasa —');
  }

  /* «Pagos registrados» (Fecha | Monto | Cuenta): la sección que comparten los dos
   * informes. Se muestra SIEMPRE: sin pagos, el aviso (los pagos parciales y su
   * histórico tienen que verse dentro del informe, no solo cuando hay alguno). */
  function pagosRegistradosHtml(eng, payments) {
    if (!payments.length) return '<h2>Pagos registrados</h2><p class="muted hint">Sin pagos registrados.</p>';
    return '<h2>Pagos registrados</h2>' + tablaInforme(['Fecha', 'Monto', 'Cuenta'],
      payments.map(function (p) {
        const acc = p.account && eng.accountById(S.ledger, p.account);
        return '<tr><td>' + esc(p.date || '—') + '</td><td>' + esc(montoPagoInformeHtml(eng, p)) + '</td>' +
          '<td>' + esc(acc ? acc.name : '—') + '</td></tr>';
      }));
  }

  /* «Monto origen / Entregado»: los dos lados del movimiento en SU moneda nativa, en
   * una sola celda. Si el movimiento no tiene lado de salida (`out`), esa mitad queda
   * en «—» en vez de romper la fila. */
  function montosNativosHtml(t) {
    const origen = fmtMoney(t.amountIn, t.currencyIn);
    const entregado = (t.amountOut == null) ? '—' : fmtMoney(t.amountOut, t.currencyOut);
    return origen + ' / ' + entregado;
  }

  /* Informe de una persona, en dos variantes según a quién se le debe:
   *  - 'Iglesia' (diezmo): acumulado del mes en curso y total, con base y costos
   *    (25 %) por trade.
   *  - Cualquier otra (quien manda el trade): la comisión que le corresponde en cada
   *    trade, con el monto nativo de ENTRADA y su moneda como referencia.
   * En las dos, el histórico de pagos va siempre al final del detalle.
   * Todas las cifras salen de CTEngine.personReport: aquí no se calcula nada. */
  function abrirInformePersona(name) {
    const dialog = el('dialog-informe-persona');
    if (!dialog) return;
    const eng = globalThis.CTEngine;
    const rep = eng.personReport(S.ledger, name, S.fx);
    const nom = el('informe-persona-nombre');
    if (nom) nom.textContent = rep.name;

    function par(t) {
      return Array.isArray(t.pair) ? t.pair.join('/') : (t.pair || '—');
    }

    const resumen = el('informe-persona-resumen');
    let html = '';
    if (rep.name === 'Iglesia') {
      const mes = mesEnCurso();
      const diezmoDelMes = rep.trades
        .filter(function (t) { return String(t.date || '').slice(0, 7) === mes.id; })
        .reduce(function (s, t) { return s + t.diezmo; }, 0);
      if (resumen) {
        resumen.innerHTML = '<div class="grid2">' +
          kvPersona('Acumulado de ' + mes.label, fmtUsd(diezmoDelMes)) +
          kvPersona('Total acumulado', fmtUsd(rep.owedDiezmo)) +
          kvPersona('Pagado', fmtUsd(rep.paid)) +
          kvPersona('Pendiente', fmtUsd(rep.balance), true) +
          '</div>';
      }
      if (rep.trades.length) {
        html += tablaInforme(['Fecha', 'Par', 'Base', 'Costos (comisión 25 %)', 'Diezmo'],
          rep.trades.map(function (t) {
            return '<tr><td>' + esc(t.date || '—') + '</td><td>' + esc(par(t)) + '</td>' +
              '<td>' + esc(fmtUsd(t.base)) + '</td><td>' + esc(fmtUsd(t.tercero)) + '</td>' +
              '<td>' + esc(fmtUsd(t.diezmo)) + '</td></tr>';
          }));
      }
    } else {
      if (resumen) {
        resumen.innerHTML = '<div class="grid2">' +
          kvPersona('Comisión total', fmtUsd(rep.owed25)) +
          kvPersona('Pagado', fmtUsd(rep.paid)) +
          kvPersona('Pendiente', fmtUsd(rep.balance), true) +
          '</div>';
      }
      if (rep.trades.length) {
        html += tablaInforme(['Fecha', 'Par', 'Monto origen / Entregado', 'Comisión generada'],
          rep.trades.map(function (t) {
            return '<tr><td>' + esc(t.date || '—') + '</td><td>' + esc(par(t)) + '</td>' +
              '<td>' + esc(montosNativosHtml(t)) + '</td>' +
              '<td>' + esc(fmtUsd(t.tercero)) + '</td></tr>';
          }));
      }
    }
    html += pagosRegistradosHtml(eng, rep.payments);

    const detalle = el('informe-persona-detalle');
    if (detalle) detalle.innerHTML = html || '<p class="muted hint">Sin movimientos.</p>';

    // «Pagar» reutiliza el modal de pago: el nombre vigente va en el dataset del botón.
    const pagar = el('informe-pagar');
    if (pagar) pagar.dataset.persona = rep.name;

    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function cerrarInformePersona() {
    const dialog = el('dialog-informe-persona');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* TODOS los pagos hechos a personas, sin mirar el saldo: un pago sigue en el
   * histórico aunque la deuda ya esté en 0 (por eso el saldo no sirve de filtro).
   * Mismo criterio que `personLedger`/`personReport`: `meta.person` + `out`; el USD es
   * `amount / rateAt` (unitsPerUsd) y sin `rateAt` se asume 1. Más reciente primero. */
  function pagosDeTodas(state) {
    const eng = globalThis.CTEngine;
    const movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    return movs.filter(function (m) {
      return m.meta && m.meta.person && m.out;
    }).map(function (m) {
      const acc = m.out.account != null ? eng.accountById(state, m.out.account) : null;
      const amount = Number(m.out.amount) || 0;
      const rate = Number(m.out.rateAt);
      return {
        seq: m.seq,
        date: m.date,
        person: m.meta.person,
        accountName: acc ? acc.name : null,
        currency: m.out.currency || null,
        amount: amount,
        usd: amount / (rate > 0 ? rate : 1)
      };
    }).sort(function (a, b) {
      if ((a.date || '') !== (b.date || '')) return (a.date || '') < (b.date || '') ? 1 : -1;
      return b.seq - a.seq;
    });
  }
  CT.pagosDeTodas = pagosDeTodas;

  /* Nombres que conoce el libro, aunque nunca hayan cobrado: el tercero de cada trade
   * (`meta.case.terceroNombre`), el de cada pago (`meta.person`) y 'Iglesia' en cuanto
   * algún trade dejó diezmo > 0 (es la única acreedora del diezmo). Sin repetir, sin
   * vacíos y en orden alfabético: es la fuente del select del historial. */
  function personasConocidas(state) {
    const movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    const nombres = [];
    function add(nombre) {
      if (!nombre || nombres.indexOf(nombre) >= 0) return;
      nombres.push(nombre);
    }
    movs.forEach(function (m) {
      const meta = m && m.meta;
      if (!meta) return;
      add(meta.person);
      const caso = meta.case;
      if (!caso) return;
      add(caso.terceroNombre);
      if (Number(caso.diezmo) > 0) add('Iglesia');
    });
    return nombres.sort();
  }
  CT.personasConocidas = personasConocidas;

  /* Tabla del historial (Fecha | Persona | Monto | Cuenta | En USD) filtrada por el
   * select de personas. Sin pagos se avisa; con pagos, el pie muestra el total en USD
   * de lo listado. Un pago en moneda nativa se muestra en su moneda y en USD. */
  function pintarHistorialPagos() {
    const holder = el('historial-pagos-lista');
    if (!holder) return;
    const filtro = (el('historial-persona') && el('historial-persona').value) || 'all';
    const pagos = pagosDeTodas(S.ledger).filter(function (p) {
      return filtro === 'all' || p.person === filtro;
    });
    if (!pagos.length) {
      holder.innerHTML = '<p class="muted hint">' +
        (filtro === 'all' ? 'Todavía no hay pagos registrados.' : 'Sin pagos registrados para esta persona.') +
        '</p>';
      return;
    }
    const totalUsd = pagos.reduce(function (suma, p) { return suma + p.usd; }, 0);
    holder.innerHTML = tablaInforme(['Fecha', 'Persona', 'Monto', 'Cuenta', 'En USD'],
      pagos.map(function (p) {
        return '<tr><td>' + esc(p.date || '—') + '</td><td>' + esc(p.person) + '</td>' +
          '<td>' + esc(fmtMoney(p.amount, p.currency)) + '</td>' +
          '<td>' + esc(p.accountName || '—') + '</td>' +
          '<td>' + esc(fmtUsd(p.usd)) + '</td></tr>';
      })) +
      '<p class="dialog-total">Total: ' + esc(fmtUsd(totalUsd)) + '</p>';
  }

  /* Abre «Historial de pagos»: puebla el select con TODAS las personas conocidas por el
   * libro (las que ya cobraron y las que no: `personasConocidas`), conserva la elegida y
   * pinta la lista. Mismo patrón de overlay que el informe. */
  function abrirHistorialPagos() {
    const dialog = el('dialog-historial-pagos');
    if (!dialog) return;
    const nombres = personasConocidas(S.ledger);
    const sel = el('historial-persona');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = '<option value="all">Todas las personas</option>' + nombres.map(function (n) {
        return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
      }).join('');
      sel.value = nombres.indexOf(prev) >= 0 ? prev : 'all';
    }
    pintarHistorialPagos();
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function cerrarHistorialPagos() {
    const dialog = el('dialog-historial-pagos');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  function bindPersonas() {
    // Delegación: los botones de la lista se rehacen en cada repintado.
    const lista = el('personas-lista');
    if (lista && lista.addEventListener && !lista.dataset.bound) {
      lista.dataset.bound = '1';
      lista.addEventListener('click', function (ev) {
        const t = ev && ev.target;
        if (!t || !t.dataset) return;
        if (t.dataset.pagoPersona) abrirPagoPersona(t.dataset.pagoPersona);
        else if (t.dataset.cobrar) abrirCobro(t.dataset.cobrar);
        else if (t.dataset.informePersona) abrirInformePersona(t.dataset.informePersona);
      });
    }
    const okPago = el('pago-ok');
    if (okPago && !okPago.dataset.bound) {
      okPago.dataset.bound = '1';
      okPago.addEventListener('click', confirmarPagoPersona);
    }
    // Cambiar la cuenta cambia la moneda de la cuota: se reprellena la deuda restante.
    const cuentaPago = el('pago-cuenta');
    if (cuentaPago && !cuentaPago.dataset.bound) {
      cuentaPago.dataset.bound = '1';
      cuentaPago.addEventListener('change', function () {
        if (!pagoSesion) return;
        // En cuotas la cuota se precarga con la deuda restante en la moneda de la nueva
        // cuenta; en modo simple el «Monto a pagar» está en USD y no se toca.
        if (pagoEnCuotas()) prefillMontoCuota();
        refrescarPagoPersona();
        avisarCuentaSinSaldoPago();
      });
    }
    const toggleCuotas = el('pago-cuotas-toggle');
    if (toggleCuotas && !toggleCuotas.dataset.bound) {
      toggleCuotas.dataset.bound = '1';
      toggleCuotas.addEventListener('change', function () {
        if (!pagoSesion) return;
        if (!pagoEnCuotas()) {
          // Desmarcar «Pagar en cuotas» descarta las cuotas cargadas: el modo simple no
          // guarda estado oculto, así que al volver a marcar la lista arranca vacía y
          // «Monto a pagar» vuelve a mostrar la deuda completa (derivada del libro).
          pagoSesion.cuotas = [];
        } else {
          prefillMontoCuota();
        }
        refrescarPagoPersona();
      });
    }
    const anadirPago = el('pago-anadir');
    if (anadirPago && !anadirPago.dataset.bound) {
      anadirPago.dataset.bound = '1';
      anadirPago.addEventListener('click', anadirCuotaPago);
    }
    // Corregir «Monto de la cuota» borra el error de validación que dejó el último
    // rechazo en #pago-msg (el aviso modal ya se cerró): se recalcula el estado del
    // modal, que es quien decide el texto de #pago-msg, y así los avisos informativos
    // («Se pagará …», «Deuda completa…») siguen vigentes. refrescarPagoPersona no
    // escribe #pago-monto, así que lo tecleado y el foco se conservan y teclear no
    // abre ningún aviso modal.
    const montoPago = el('pago-monto');
    if (montoPago && !montoPago.dataset.bound) {
      montoPago.dataset.bound = '1';
      montoPago.addEventListener('input', function () {
        if (!pagoSesion) return;
        refrescarPagoPersona();
      });
    }
    // Delegación en la lista: los botones «Quitar» se rehacen en cada repintado.
    const listaCuotas = el('pago-cuotas');
    if (listaCuotas && !listaCuotas.dataset.bound) {
      listaCuotas.dataset.bound = '1';
      listaCuotas.addEventListener('click', function (ev) {
        const t = ev && ev.target;
        if (!t || !t.dataset || t.dataset.quitarCuota == null) return;
        quitarCuotaPago(Number(t.dataset.quitarCuota));
      });
    }
    const cancelPago = el('pago-cancel');
    if (cancelPago && !cancelPago.dataset.bound) {
      cancelPago.dataset.bound = '1';
      cancelPago.addEventListener('click', cerrarPagoPersona);
    }
    const cerrarInforme = el('informe-cerrar');
    if (cerrarInforme && !cerrarInforme.dataset.bound) {
      cerrarInforme.dataset.bound = '1';
      cerrarInforme.addEventListener('click', cerrarInformePersona);
    }
    const pagarInforme = el('informe-pagar');
    if (pagarInforme && !pagarInforme.dataset.bound) {
      pagarInforme.dataset.bound = '1';
      pagarInforme.addEventListener('click', function () {
        const persona = pagarInforme.dataset.persona;
        if (!persona) return;
        // Se pasa del informe al pago: se cierra el informe para que el modal de pago
        // quede visible y reciba el clic (antes se abría detrás, mismo z-index).
        cerrarInformePersona();
        abrirPagoPersona(persona);
      });
    }
    const btnHistorial = el('personas-historial');
    if (btnHistorial && !btnHistorial.dataset.bound) {
      btnHistorial.dataset.bound = '1';
      btnHistorial.addEventListener('click', abrirHistorialPagos);
    }
    const selHistorial = el('historial-persona');
    if (selHistorial && !selHistorial.dataset.bound) {
      selHistorial.dataset.bound = '1';
      selHistorial.addEventListener('change', pintarHistorialPagos);
    }
    const cerrarHistorial = el('historial-cerrar');
    if (cerrarHistorial && !cerrarHistorial.dataset.bound) {
      cerrarHistorial.dataset.bound = '1';
      cerrarHistorial.addEventListener('click', cerrarHistorialPagos);
    }
  }
  CT.bindPersonas = bindPersonas;

  // ==================== HISTÓRICO ====================

  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  function monthLabel(periodId) {
    const parts = String(periodId).split('-');
    const m = Number(parts[1]);
    return parts[0] + ' · ' + (MESES[m - 1] || '?');
  }

  function fillFilters() {
    const eng = globalThis.CTEngine;
    const meses = [], anos = [], paises = [];
    S.ledger.movements.forEach(function (m) {
      const p = /^\d{4}-\d{2}/.test(m.date || '') ? m.date.slice(0, 7) : null;
      if (p && meses.indexOf(p) < 0) meses.push(p);
      const y = /^\d{4}/.test(m.date || '') ? m.date.slice(0, 4) : null;
      if (y && anos.indexOf(y) < 0) anos.push(y);
      [[m.in, +1], [m.out, -1]].forEach(function (lado) {
        const leg = lado[0];
        if (!leg || leg.account == null) return;
        const acc = eng.accountById(S.ledger, leg.account);
        if (acc && acc.country && paises.indexOf(acc.country) < 0) paises.push(acc.country);
      });
    });
    Object.keys(S.ledger.periods).forEach(function (p) {
      if (meses.indexOf(p) < 0) meses.push(p);
    });
    meses.sort().reverse(); anos.sort().reverse(); paises.sort();

    const mes = el('hist-mes');
    if (mes) {
      const prev = mes.value;
      mes.innerHTML = '<option value="all">Todos</option>' + meses.map(function (m2) {
        const closed = S.ledger.periods[m2] && S.ledger.periods[m2].closedAt ? ' (cerrado)' : '';
        return '<option value="' + esc(m2) + '">' + esc(monthLabel(m2) + closed) + '</option>';
      }).join('');
      if (meses.indexOf(prev) >= 0) mes.value = prev; else mes.value = 'all';
    }
    const ano = el('hist-ano');
    if (ano) {
      const prev = ano.value;
      ano.innerHTML = '<option value="all">Todos</option>' + anos.map(function (y2) {
        return '<option value="' + esc(y2) + '">' + esc(y2) + '</option>';
      }).join('');
      if (anos.indexOf(prev) >= 0) ano.value = prev; else ano.value = 'all';
    }
    const pais = el('hist-pais');
    if (pais) {
      const prev = pais.value;
      pais.innerHTML = '<option value="all">Todos</option>' + paises.map(function (p2) {
        return '<option value="' + esc(p2) + '">' + esc(p2) + '</option>';
      }).join('');
      if (paises.indexOf(prev) >= 0) pais.value = prev; else pais.value = 'all';
    }
    const cierre = el('hist-cierre-mes');
    if (cierre) {
      const prev = cierre.value;
      if (!meses.length) cierre.innerHTML = '<option value="">—</option>';
      else cierre.innerHTML = meses.map(function (m2) {
        const closed = S.ledger.periods[m2] && S.ledger.periods[m2].closedAt;
        return '<option value="' + esc(m2) + '"' + (closed ? ' data-closed="1"' : '') + '>' + esc(monthLabel(m2) + (closed ? ' · cerrado' : '')) + '</option>';
      }).join('');
      if (meses.indexOf(prev) >= 0) cierre.value = prev;
    }
  }

  function filteredMovements() {
    const eng = globalThis.CTEngine;
    const mes = (el('hist-mes') && el('hist-mes').value) || 'all';
    const ano = (el('hist-ano') && el('hist-ano').value) || 'all';
    const pais = (el('hist-pais') && el('hist-pais').value) || 'all';
    const tipo = (el('hist-tipo') && el('hist-tipo').value) || 'all';
    return S.ledger.movements.slice().reverse().filter(function (m) {
      const date = m.date || '';
      if (mes !== 'all' && date.slice(0, 7) !== mes) return false;
      if (ano !== 'all' && date.slice(0, 4) !== ano) return false;
      if (tipo !== 'all' && m.type !== tipo) return false;
      if (pais !== 'all') {
        let match = false;
        [[m.in, 0], [m.out, 1]].forEach(function (lado) {
          const leg = lado[0];
          if (!leg || leg.account == null) return;
          const acc = eng.accountById(S.ledger, leg.account);
          if (acc && acc.country === pais) match = true;
        });
        if (!match) return false;
      }
      return true;
    });
  }

  function histStats(movs) {
    const eng = globalThis.CTEngine;
    const t = { n: movs.length, ops: 0, base: 0, diezmo: 0, tercero: 0, neto: 0 };
    movs.forEach(function (m) {
      if (m.type === 'operation' && m.meta && m.meta.case) {
        const c = m.meta.case;
        // Conteo con signo: una reversa resta (−1) y sus importes vienen negados.
        t.ops += _esReversaCaso(c) ? -1 : 1;
        t.base += c.base || 0;
        t.diezmo += c.diezmo || 0;
        t.tercero += c.tercero || 0;
        t.neto += c.neto || 0;
      }
    });
    // Capital por país: saldo nativo de cuentas activas agrupado y valorado con tasas actuales.
    const capital = {};
    const fxUsed = S.fx || eng.buildFx(S.rates);
    S.ledger.accounts.forEach(function (acc) {
      if (acc.archived) return;
      const b = eng.accountBalance(S.ledger, acc.id);
      const key = acc.country || 'sin país';
      capital[key] = (capital[key] || 0) + b.native;
    });
    const capitalUsd = {};
    Object.keys(capital).forEach(function (k) {
      // mezcla de monedas por país se lista en USD cuando hay tasa; sin tasa → excluida con aviso del buildFx
      let sum = 0, complete = true;
      S.ledger.accounts.forEach(function (acc) {
        if (acc.archived || (acc.country || 'sin país') !== k) return;
        const b = eng.accountBalance(S.ledger, acc.id);
        const rate = fxUsed ? fxUsed.unitsPerUsd[acc.currency] : null;
        if (rate == null) { complete = false; return; }
        sum += b.native / rate;
      });
      capitalUsd[k] = complete ? sum : null;
    });
    return { t: t, capitalUsd: capitalUsd };
  }

  function renderHistorico() {
    if (!S.ledger || !globalThis.CTEngine) return;
    const eng = globalThis.CTEngine;
    fillFilters();
    const movs = filteredMovements();
    const st = histStats(movs);
    const statsEl = el('hist-estadisticas');
    if (statsEl) {
      let rows = [
        ['Movimientos', fmt(st.t.n, 0)],
        ['Operaciones', fmt(st.t.ops, 0)],
        ['Base (plusvalía)', fmtUsd(st.t.base)],
        ['Diezmo (10 %)', fmtUsd(st.t.diezmo)],
        ['Tercero (25 %)', fmtUsd(st.t.tercero)],
        ['Neto para mí', fmtUsd(st.t.neto)]
      ];
      Object.keys(st.capitalUsd).sort().forEach(function (k) {
        rows.push(['Capital ' + k, st.capitalUsd[k] != null ? fmtUsd(st.capitalUsd[k]) : '— sin tasa']);
      });
      statsEl.innerHTML = htmlReinicios() + '<div class="card"><div class="personas-cabecera"><h2>Estadísticas</h2>' +
        '<button type="button" id="btn-graficos" class="btn btn-small">Gráficos</button></div><div class="grid2">' + rows.map(function (r) {
        return '<div class="kv"><span class="k">' + esc(r[0]) + '</span><span class="v num">' + r[1] + '</span></div>';
      }).join('') + '</div></div>';
      const btnGraficos = el('btn-graficos');
      if (btnGraficos && !btnGraficos.dataset.bound) {
        btnGraficos.dataset.bound = '1';
        btnGraficos.addEventListener('click', abrirEstadisticas);
      }
    }
    const list = el('hist-lista');
    if (list) {
      list.innerHTML = movs.map(function (m) {
        const leg = function (side, verb) {
          if (!m[side]) return '';
          const acc = m[side].account != null ? eng.accountById(S.ledger, m[side].account) : null;
          return '<div class="rowline"><span class="name">' + esc(verb + ' ' + fmt(m[side].amount, m[side].amount >= 1000 || Number.isInteger(m[side].amount) ? 0 : 2) + ' ' + esc(m[side].currency)) +
            (acc ? ' · ' + esc(acc.name) : ' · externo') + '</span><span class="val num">' +
            esc(m[side].rateAt != null ? '@ ' + fmt(m[side].rateAt, 4) : 'sin valoración') + '</span></div>';
        };
        const caseInfo = m.meta && m.meta.case
          ? '<div class="rowline"><span class="name">Caso</span><span class="val num">' +
            esc((m.meta.case.pair || []).join('/') + ' ' + (m.meta.case.direction || '') +
              (m.meta.case.reversalOf != null ? ' · reversa de #' + m.meta.case.reversalOf : '') +
              ' · plusvalía ' + fmt(m.meta.case.profitUsd, 2) + ' · neto ' + fmt(m.meta.case.neto, 2) +
              (m.meta.case.terceroNombre ? ' · tercero: ' + m.meta.case.terceroNombre : '')) + '</span></div>'
          : '';
        return '<div class="opcard" data-mv-seq="' + esc(m.seq) + '"><div class="ophead">' +
          '<span class="pair num">#' + esc(m.seq) + ' · ' + esc(m.date || 'sin fecha') + ' · ' + esc(tipoLabel(m.type)) + '</span>' +
          '<button type="button" class="btn btn-small btn-danger" data-correct-seq="' + esc(m.seq) + '">Corregir</button>' +
          '</div>' + leg('in', 'Entra') + leg('out', 'Sale') + caseInfo +
          (m.note ? '<p class="opobs">' + esc(m.note) + '</p>' : '') +
          '<p class="muted hint mono">hash ' + esc(String(m.hash).slice(0, 12)) + '… · prev ' + esc(String(m.prevHash).slice(0, 8)) + '…</p>' +
          '</div>';
      }).join('') || '<p class="muted hint">Sin movimientos con estos filtros.</p>';
    }
    // Bind correction buttons in historico list
    list.querySelectorAll('[data-correct-seq]').forEach(function (btn) {
      if (!btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', function () {
          var seq = parseInt(btn.getAttribute('data-correct-seq'), 10);
          if (isNaN(seq)) return;
          var mv = S.ledger.movements.filter(function (m) { return m.seq === seq; })[0];
          if (!mv) { avisoError('No se pudo registrar la reversa', 'Movimiento no encontrado.'); return; }
          // Una sola reversa por movimiento: si ya existe (#M), se avisa y no se
          // abre siquiera la confirmación (no se crea una segunda reversa).
          var yaRev = S.ledger.movements.filter(function (m) {
            return (m.meta && m.meta.reversalOf === seq) ||
              (m.meta && m.meta.case && m.meta.case.reversalOf === seq);
          })[0];
          if (yaRev) {
            showMessageAction({
              title: 'Reversa ya existente',
              message: 'El movimiento #' + seq + ' ya tiene una reversa registrada (#' + yaRev.seq + ').',
              okLabel: 'Entendido',
              danger: true
            });
            return;
          }
          // `seq`/`mv` quedan capturados por el closure: la reversa se arma recién al
          // confirmar, y `appendMovement` valida antes de tocar el libro (si el mes está
          // cerrado lanza y aquí solo se avisa: no queda movimiento a medias).
          showConfirmAction({
            title: 'Corregir operación',
            message: '¿Crear reversa de movimiento #' + seq + ' (' + mv.type + ')? Esto no borra el original: se agrega una reversa al final del libro.',
            okLabel: 'Corregir',
            danger: true
          }, function () {
            try {
              var reversal = createReversal(mv);
              if (reversal) {
                // `appendMovement` devuelve el movimiento ya anexado (con su seq); la reversa
                // no lo tiene antes de append, así que el toast usa el retorno.
                var added = eng.appendMovement(S.ledger, reversal);
                var newSeq = added && added.seq != null
                  ? added.seq
                  : (S.ledger.movements.length ? S.ledger.movements[S.ledger.movements.length - 1].seq : null);
                eng.save(S.ledger);
                toast('Reversa de #' + seq + ' registrada' +
                  (newSeq != null ? ' (movimiento #' + newSeq + ').' : '.'));
                // La reversa puede añadir/cambiar alertas de integridad (pata sin cuenta):
                // mismo refresco global que cualquier otra mutación del libro.
                afterLedgerMutation();
              }
            } catch (e) {
              avisoError('No se pudo registrar la reversa', 'No se pudo registrar reversa: ' + e.message);
            }
          });
        });
      }
    });

  renderChainStatus();
    renderMigrateButton();
  }
  CT.renderHistorico = renderHistorico;
  CT.parts.historico = renderHistorico;

  function renderChainStatus() {
    const eng = globalThis.CTEngine;
    const cont = el('hist-cadena');
    if (!cont) return;
    const ok = eng.verifyChain(S.ledger.movements);
    const head = eng.chainHead(S.ledger.movements);
    cont.innerHTML = '<p class="' + (ok ? 'hint muted' : 'warnline') + '">' +
      (ok ? '✔' : '⚠') + ' Cadena de hashes: ' + (ok ? 'íntegra' : 'ALTERADA') +
      ' · ' + fmt(S.ledger.movements.length, 0) + ' movimientos' +
      (head ? ' · cabeza ' + esc(String(head).slice(0, 12)) + '…' : '') + '</p>';
  }

  function bindHistorico() {
    ['hist-mes', 'hist-ano', 'hist-pais', 'hist-tipo'].forEach(function (id) {
      const f = el(id);
      if (f && !f.dataset.bound) {
        f.dataset.bound = '1';
        f.addEventListener('change', renderHistorico);
      }
    });
    const cerrar = el('hist-cerrar');
    if (cerrar && !cerrar.dataset.bound) {
      cerrar.dataset.bound = '1';
      cerrar.addEventListener('click', function () {
        const periodo = (el('hist-cierre-mes') && el('hist-cierre-mes').value) || '';
        if (!periodo) { avisoError('No se pudo cerrar el mes', 'No hay mes para cerrar.'); return; }
        showConfirmAction({
          title: 'Cerrar mes',
          message: '¿Cerrar ' + monthLabel(periodo) + '? No se aceptarán más movimientos de ese mes.',
          okLabel: 'Cerrar mes',
          danger: true
        }, function () {
          try {
            globalThis.CTEngine.closePeriod(S.ledger, periodo, S.fx);
            globalThis.CTEngine.save(S.ledger);
            toast('Periodo ' + monthLabel(periodo) + ' cerrado.');
            renderHistorico();
            // El aviso «<mes> no está cerrado» vive en la banda global: se repinta
            // aquí sin abrir/cerrar modales (el de alertas, si está abierto, se queda).
            renderAlertasCuentas();
          } catch (e) { avisoError('No se pudo cerrar el mes', 'No se pudo cerrar: ' + e.message); }
        });
      });
    }
    const expJ = el('hist-exp-json');
    if (expJ && !expJ.dataset.bound) {
      expJ.dataset.bound = '1';
      expJ.addEventListener('click', function () {
        downloadFile('consutasas-backup-' + todayISO() + '.json',
          JSON.stringify(globalThis.CTEngine.exportState(S.ledger), null, 2), 'application/json');
      });
    }
    const expC = el('hist-exp-csv');
    if (expC && !expC.dataset.bound) {
      expC.dataset.bound = '1';
      expC.addEventListener('click', function () {
        downloadFile('consutasas-movimientos-' + todayISO() + '.csv',
          globalThis.CTEngine.exportCsv(S.ledger), 'text/csv');
      });
    }
    const imp = el('hist-imp');
    const file = el('hist-imp-file');
    if (imp && file && !imp.dataset.bound) {
      imp.dataset.bound = '1';
      imp.addEventListener('click', function () { file.click(); });
      file.addEventListener('change', importLedger);
    }
    const man = el('hist-manifiesto');
    if (man && !man.dataset.bound) {
      man.dataset.bound = '1';
      man.addEventListener('click', function () {
        const pre = el('hist-manifiesto-pre');
        if (!pre) return;
        pre.hidden = !pre.hidden;
        pre.textContent = pre.hidden ? '' : JSON.stringify(globalThis.CTEngine.manifest(S.ledger), null, 2);
      });
    }
    const mig = el('hist-migrar');
    if (mig && !mig.dataset.bound) {
      mig.dataset.bound = '1';
      mig.addEventListener('click', migrateLegacy);
    }
  }

  function downloadFile(name, content, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: mime + ';charset=utf-8' }));
    a.download = name;
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('Descarga: ' + name);
  }

  /* Rechazo de un respaldo o de una migración: el toast dura 3,2 s y el usuario puede
   * perderlo, así que además del toast se abre el modal de alerta de la app
   * (#dialog-confirm vía showMessageAction) con el motivo exacto. */
  function avisoRechazoRespaldo(titulo, motivo) {
    showMessageAction({ title: titulo, message: motivo, okLabel: 'Entendido', danger: true });
  }

  function importLedger(ev) {
    const input = ev.target;
    const file = input.files && input.files[0];
    input.value = ''; // permite reintentar el mismo archivo
    if (!file) return;
    const reader = new FileReader();
    /* Archivo ilegible (JSON roto o error de lectura): el libro no se toca. */
    function archivoIlegible() {
      toast('JSON inválido: no se pudo leer el archivo.');
      avisoRechazoRespaldo('JSON inválido', 'No se pudo leer el archivo.');
    }
    reader.onload = function () {
      let payload;
      try { payload = JSON.parse(String(reader.result)); }
      catch (e) { archivoIlegible(); return; }
      /* 1) Validación: `importState` no toca el libro; si rechaza, S.ledger queda intacto. */
      let state;
      try {
        state = globalThis.CTEngine.importState(payload);
      } catch (e) {
        toast('Respaldo rechazado: ' + e.message);
        avisoRechazoRespaldo('Respaldo rechazado', e.message);
        return;
      }
      /* 2) Migración y guardado sobre una COPIA: se trabaja en `nuevo` y solo se publica
       *    en S.ledger si TODO tuvo éxito (migrarCuentas + save). */
      const sync = globalThis.CTSync;
      const teniaToken = !!(sync && typeof sync.hasToken === 'function' && sync.hasToken());
      let nuevo, migracion;
      try {
        nuevo = deepClone(state);
        /* Un respaldo antiguo trae la definición vieja de cuentas: se migra aquí
         * (load() solo migra al recargar) para que Cuentas se repinte ya completo. */
        migracion = globalThis.CTEngine.migrarCuentas(nuevo);
        globalThis.CTEngine.save(nuevo);
        /* Recién con el save exitoso se reinicia el estado de sync (sin cola,
         * lastSeq=0, metaDirty=false, lastMetaJson=null): si el save falla, la
         * cola/estado del libro viejo quedan intactos. El pull siguiente detecta
         * local_divergent y pide decisión explícita en vez de mezclar o fallar
         * con invalid_chain. */
        if (teniaToken && sync && typeof sync.resetLocal === 'function') sync.resetLocal();
      } catch (e) {
        toast('No se pudo guardar el respaldo: ' + e.message);
        avisoRechazoRespaldo('No se pudo guardar el respaldo', e.message);
        return;
      }
      S.ledger = nuevo;
      let msg = 'Respaldo importado: ' + nuevo.movements.length + ' movimientos.';
      const nuevas = migracion.cambios.filter(function (c) { return c.indexOf('añadida: ') === 0; }).length;
      if (migracion.cambios.length) {
        msg += nuevas ? ' Se añadieron ' + nuevas + ' cuentas.' : ' Cuentas migradas (' + migracion.cambios.length + ' cambios).';
      }
      if (migracion.avisos.length) msg += ' Aviso: ' + migracion.avisos.join(' ');
      if (teniaToken) {
        msg += ' Sincronización reiniciada; si la nube tiene otro libro se pedirá decidir.';
        _syncImportAviso = true;
        if (sync && typeof sync.syncNow === 'function') {
          Promise.resolve(sync.syncNow()).then(function () { _syncImportAviso = false; }, function () { _syncImportAviso = false; });
        }
      }
      toast(msg);
      afterLedgerMutation();
    };
    reader.onerror = archivoIlegible;
    reader.readAsText(file);
  }

  function afterLedgerMutation() {
    // La barra de alertas vive ahora en <main> (global, fuera de las pestañas):
    // se repinta en cada mutación del libro aunque el usuario no abra Cuentas.
    renderAlertasCuentas();
    renderCuentas();
    renderBalance();
    renderHistorico();
    renderCapitalMovements();
    renderCasos();
  }
  CT.afterLedgerMutation = afterLedgerMutation;

  function renderMigrateButton() {
    const btn = el('hist-migrar');
    if (!btn) return;
    const legacy = readLegacyOps();
    btn.hidden = !(Array.isArray(legacy) && legacy.length);
  }

  function readLegacyOps() {
    try {
      const raw = localStorage.getItem('consumo_operations');
      const arr = raw ? JSON.parse(raw) : null;
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function migrateLegacy() {
    const eng = globalThis.CTEngine;
    const legacy = readLegacyOps();
    if (!legacy.length) { toast('No hay operaciones v1 en este dispositivo.'); return; }
    const migrated = eng.migrateLegacyOperations(legacy, S.ledger.movements);
    const res = el('hist-migrar-result');
    if (!migrated.length) {
      if (res) res.textContent = 'Ya estaban migradas (nada por añadir).';
      toast('Nada por migrar (ya están en el libro).');
      renderMigrateButton();
      return;
    }
    /* Atómico: TODOS los movimientos se aplican sobre un clon del libro y se guardan
     * ahí; si cualquiera falla (validación del motor, mes cerrado, save) S.ledger sigue
     * siendo el objeto original sin migración parcial. Recién con éxito se publica. */
    const sync = globalThis.CTSync;
    const capturarSync = !!(sync && typeof sync.suspendCapture === 'function' && sync.hasToken && sync.hasToken());
    if (capturarSync) sync.suspendCapture();
    try {
      const clon = deepClone(S.ledger);
      const movsAntes = S.ledger.movements.length;
      migrated.forEach(function (mv) { eng.appendMovement(clon, mv); });
      eng.save(clon);
      S.ledger = clon;
      if (capturarSync && typeof sync.captureMovements === 'function') {
        sync.captureMovements(clon, clon.movements.slice(movsAntes));
      }
      if (res) res.textContent = 'Migradas ' + migrated.length + ' operación(es) v1 como movimientos legacy (sin cuentas: null = externo).';
      toast('Migradas ' + migrated.length + ' operación(es) v1.');
      afterLedgerMutation();
      renderMigrateButton();
    } catch (e) {
      // Si la migración falla a mitad no se encoló nada (captura suspendida).
      toast('No se pudo migrar: ' + e.message);
      avisoRechazoRespaldo('No se pudo migrar', e.message);
    } finally {
      if (capturarSync && typeof sync.resumeCapture === 'function') sync.resumeCapture();
    }
  }

  CT.migrateLegacy = migrateLegacy;

  // ==================== ESTADÍSTICAS POR PERIODO (día / mes / año) ====================

  /* Movimientos históricos segmentados para analizar la rentabilidad del negocio:
   * una fila por periodo agrupando las operaciones (`type:'operation'` con `meta.case`)
   * por día (`YYYY-MM-DD`), mes (`YYYY-MM`) o año (`YYYY`). Solo LEE el libro: no
   * recalcula nada ni toca `histStats`/`renderHistorico` (esa vista sigue igual) y los
   * grupos salen de más reciente a más antiguo. */
  const ESTAD_LARGOS = { dia: 10, mes: 7, ano: 4 };

  function calcularEstadisticas(state, agrupa) {
    const largo = ESTAD_LARGOS[agrupa] || ESTAD_LARGOS.mes;
    const movs = (state && Array.isArray(state.movements)) ? state.movements : [];
    const grupos = {};
    movs.forEach(function (m) {
      const c = m.meta && m.meta.case;
      if (m.type !== 'operation' || !c) return;
      const periodo = String(m.date || '').slice(0, largo);
      const g = grupos[periodo] || (grupos[periodo] = {
        periodo: periodo, trades: 0, volumenUsd: 0, base: 0, tercero: 0, diezmo: 0, neto: 0,
        personas: new Set()
      });
      // Una reversa resta (−1) y no añade persona: sus importes del caso ya vienen negados.
      g.trades += _esReversaCaso(c) ? -1 : 1;
      g.volumenUsd += Number(c.grossUsd) || 0;
      g.base += Number(c.base) || 0;
      g.tercero += Number(c.tercero) || 0;
      g.diezmo += Number(c.diezmo) || 0;
      g.neto += Number(c.neto) || 0;
      if (c.terceroNombre && !_esReversaCaso(c)) g.personas.add(c.terceroNombre);
    });
    return Object.keys(grupos).sort().reverse().map(function (k) { return grupos[k]; });
  }
  CT.calcularEstadisticas = calcularEstadisticas;

  /* Número de personas distintas que movieron cada periodo: solo se muestra cuando el
   * periodo tiene nombres (los trades sin tercero no cuentan). */
  function personasPeriodoHtml(g) {
    const n = g.personas.size;
    if (!n) return '';
    return ' <span class="muted">· ' + esc(fmt(n, 0)) + ' persona' + (n === 1 ? '' : 's') + '</span>';
  }

  /* Tabla del modal (Periodo | Trades | Volumen US$ | Base US$ | Comisión 25 % |
   * Diezmo US$ | Neto US$) + el total de todas las columnas en #estad-totales. Los
   * importes se acumulan crudos y se formatean al pintar: un periodo con 0 trades no
   * existe como grupo, y un mov sin `meta.case` no entra. */
  function pintarEstadisticas() {
    pintarGraficoEstadisticas();
    const tabla = el('estad-tabla');
    if (!tabla) return;
    const agrupa = (el('estad-agrupa') && el('estad-agrupa').value) || 'mes';
    const grupos = calcularEstadisticas(S.ledger, agrupa);
    const tot = { trades: 0, volumenUsd: 0, base: 0, tercero: 0, diezmo: 0, neto: 0 };
    grupos.forEach(function (g) {
      Object.keys(tot).forEach(function (k) { tot[k] += g[k]; });
    });
    if (!grupos.length) {
      tabla.innerHTML = '<p class="muted hint">Todavía no hay operaciones registradas.</p>';
    } else {
      tabla.innerHTML = tablaInforme(
        ['Periodo', 'Trades', 'Volumen US$', 'Base US$', 'Comisión 25 %', 'Diezmo US$', 'Neto US$'],
        grupos.map(function (g) {
          const periodo = agrupa === 'mes' ? monthLabel(g.periodo) : g.periodo;
          return '<tr><td>' + esc(periodo) + personasPeriodoHtml(g) + '</td>' +
            '<td>' + esc(fmt(g.trades, 0)) + '</td>' +
            '<td>' + esc(fmtUsd(g.volumenUsd)) + '</td>' +
            '<td>' + esc(fmtUsd(g.base)) + '</td>' +
            '<td>' + esc(fmtUsd(g.tercero)) + '</td>' +
            '<td>' + esc(fmtUsd(g.diezmo)) + '</td>' +
            '<td>' + esc(fmtUsd(g.neto)) + '</td></tr>';
        }));
    }
    const totales = el('estad-totales');
    if (totales) {
      totales.innerHTML = grupos.length
        ? '<p class="dialog-total">Totales · ' + esc(fmt(tot.trades, 0)) + ' trades · ' +
          'Volumen ' + esc(fmtUsd(tot.volumenUsd)) + ' · Base ' + esc(fmtUsd(tot.base)) + ' · ' +
          'Comisión 25 % ' + esc(fmtUsd(tot.tercero)) + ' · Diezmo ' + esc(fmtUsd(tot.diezmo)) + ' · ' +
          'Neto ' + esc(fmtUsd(tot.neto)) + '</p>'
        : '';
    }
  }

  /* Métrica del gráfico: qué magnitud del grupo se dibuja y cómo se rotula. El gráfico
   * solo LEE los grupos de `calcularEstadisticas`; no recalcula importes. */
  const ESTAD_GRAFICO_CAMPO = { neto: 'neto', volumen: 'volumenUsd', base: 'base', tercero: 'tercero', diezmo: 'diezmo' };
  const ESTAD_GRAFICO_TITULO = { neto: 'Neto', volumen: 'Volumen', base: 'Base', tercero: 'Comisión', diezmo: 'Diezmo' };
  const ESTAD_GRAFICO_MAX = 12; // más barras no dejan etiqueta legible en el ancho del modal
  const ESTAD_GRAFICO_ANCHO = 640;
  const ESTAD_GRAFICO_M = { izq: 64, der: 12, sup: 18, inf: 34 };
  const ESTAD_GRAFICO_ALTO = 220;

  /* Etiqueta corta del periodo para el eje X: `13/12` (día), `dic 26` (mes), `2026` (año). */
  function etiquetaPeriodoCorta(periodo, agrupa) {
    const p = String(periodo);
    if (agrupa === 'dia') return p.slice(8, 10) + '/' + p.slice(5, 7);
    if (agrupa === 'ano') return p.slice(0, 4);
    const m = MESES[Number(p.slice(5, 7)) - 1] || '?';
    return m.slice(0, 3) + ' ' + p.slice(2, 4);
  }

  /* Valor del eje Y en poco ancho: sin centavos cuando ya hay miles. */
  function etiquetaEjeValor(v) {
    return Math.abs(v) >= 1000 ? fmt(v, 0) : fmt(v, 2);
  }

  /* Gráfico de barras del modal de Estadísticas: SVG generado a mano (sin librerías).
   * Una barra por periodo (antiguo → reciente) de la métrica elegida en #estad-metrica;
   * `width="100%"` + viewBox lo hacen responsive y el contenedor oculta el desborde, así
   * que nunca provoca scroll horizontal. Con más de 12 periodos se dibujan los 12 más
   * recientes y se avisa debajo; con max 0 solo hay línea base y «Sin datos para graficar.». */
  function pintarGraficoEstadisticas() {
    const caja = el('estad-grafico');
    if (!caja) return;
    const agrupa = (el('estad-agrupa') && el('estad-agrupa').value) || 'mes';
    const metrica = (el('estad-metrica') && el('estad-metrica').value) || 'neto';
    const campo = ESTAD_GRAFICO_CAMPO[metrica] || 'neto';
    const grupos = calcularEstadisticas(S.ledger, agrupa);
    const truncado = grupos.length > ESTAD_GRAFICO_MAX;
    const serie = grupos.slice(0, ESTAD_GRAFICO_MAX).reverse();
    const valores = serie.map(function (g) { return Number(g[campo]) || 0; });
    const max = Math.max(...valores, 0);

    const vbw = ESTAD_GRAFICO_ANCHO;
    const vbh = truncado ? ESTAD_GRAFICO_ALTO + 16 : ESTAD_GRAFICO_ALTO;
    const anchoUtil = vbw - ESTAD_GRAFICO_M.izq - ESTAD_GRAFICO_M.der;
    const altoUtil = ESTAD_GRAFICO_ALTO - ESTAD_GRAFICO_M.sup - ESTAD_GRAFICO_M.inf;
    const base = ESTAD_GRAFICO_M.sup + altoUtil; // y de la línea base (valor 0)
    const piezas = ['<svg viewBox="0 0 ' + vbw + ' ' + vbh + '" width="100%" height="' + vbh +
      '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' +
      esc('Gráfico de ' + (ESTAD_GRAFICO_TITULO[metrica] || 'Neto') + ' por ' + agrupa) + '">'];

    if (!serie.length || max === 0) {
      piezas.push('<line x1="' + ESTAD_GRAFICO_M.izq + '" y1="' + base + '" x2="' + (vbw - ESTAD_GRAFICO_M.der) +
        '" y2="' + base + '" stroke="currentColor" stroke-opacity="0.25" stroke-width="1"/>');
      piezas.push('<text class="estad-etiqueta" x="' + (vbw / 2) + '" y="' + (base - 12) +
        '" text-anchor="middle" font-size="13">Sin datos para graficar.</text>');
      piezas.push('</svg>');
      caja.innerHTML = piezas.join('');
      return;
    }

    // Guías horizontales suaves con su valor a la izquierda (4 tramos sobre el máximo).
    for (let i = 1; i <= 4; i++) {
      const v = max * i / 4;
      const y = base - altoUtil * i / 4;
      piezas.push('<line x1="' + ESTAD_GRAFICO_M.izq + '" y1="' + y.toFixed(1) + '" x2="' + (vbw - ESTAD_GRAFICO_M.der) +
        '" y2="' + y.toFixed(1) + '" stroke="currentColor" stroke-opacity="0.12" stroke-width="1"/>');
      piezas.push('<text class="estad-etiqueta" x="' + (ESTAD_GRAFICO_M.izq - 8) + '" y="' + (y + 3.5).toFixed(1) +
        '" text-anchor="end" font-size="10">' + esc(etiquetaEjeValor(v)) + '</text>');
    }
    piezas.push('<line x1="' + ESTAD_GRAFICO_M.izq + '" y1="' + base + '" x2="' + (vbw - ESTAD_GRAFICO_M.der) +
      '" y2="' + base + '" stroke="currentColor" stroke-opacity="0.25" stroke-width="1"/>');

    const slot = anchoUtil / serie.length;
    const anchoBarra = Math.min(slot * 0.62, 44);
    serie.forEach(function (g, i) {
      const v = Number(g[campo]) || 0;
      const alto = Math.max(0, v / max) * altoUtil;
      const x = ESTAD_GRAFICO_M.izq + slot * i + (slot - anchoBarra) / 2;
      const y = base - alto;
      const centro = x + anchoBarra / 2;
      const periodo = etiquetaPeriodoCorta(g.periodo, agrupa);
      piezas.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + anchoBarra.toFixed(1) +
        '" height="' + alto.toFixed(1) + '" rx="3" fill="currentColor"><title>' +
        esc(periodo + ' · ' + fmt(v, 2)) + '</title></rect>');
      if (serie.length <= 10) {
        piezas.push('<text class="estad-etiqueta" x="' + centro.toFixed(1) + '" y="' + (y - 5).toFixed(1) +
          '" text-anchor="middle" font-size="9">' + esc(fmt(v, 2)) + '</text>');
      }
      piezas.push('<text class="estad-etiqueta" x="' + centro.toFixed(1) + '" y="' + (base + 15) +
        '" text-anchor="middle" font-size="10">' + esc(periodo) + '</text>');
    });

    if (truncado) {
      piezas.push('<text class="estad-etiqueta" x="' + (vbw / 2) + '" y="' + (vbh - 6) +
        '" text-anchor="middle" font-size="10">Mostrando los 12 periodos mas recientes de ' +
        esc(fmt(grupos.length, 0)) + '.</text>');
    }
    piezas.push('</svg>');
    caja.innerHTML = piezas.join('');
  }
  CT.pintarGraficoEstadisticas = pintarGraficoEstadisticas;

  function abrirEstadisticas() {
    const dialog = el('dialog-estadisticas');
    if (!dialog) return;
    pintarEstadisticas();
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function cerrarEstadisticas() {
    const dialog = el('dialog-estadisticas');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  function bindEstadisticas() {
    const btn = el('btn-estadisticas');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', abrirEstadisticas);
    }
    const agrupa = el('estad-agrupa');
    if (agrupa && !agrupa.dataset.bound) {
      agrupa.dataset.bound = '1';
      agrupa.addEventListener('change', pintarEstadisticas);
    }
    const metrica = el('estad-metrica');
    if (metrica && !metrica.dataset.bound) {
      metrica.dataset.bound = '1';
      metrica.addEventListener('change', pintarGraficoEstadisticas);
    }
    const cerrar = el('estad-cerrar');
    if (cerrar && !cerrar.dataset.bound) {
      cerrar.dataset.bound = '1';
      cerrar.addEventListener('click', cerrarEstadisticas);
    }
  }
  CT.bindEstadisticas = bindEstadisticas;

  // ==================== CORTE MENSUAL ====================

  /* «Corte mensual»: SOLO consume `CTEngine.corteMensual` (el cálculo vive en el motor).
   * Tres bloques con su <h3> — resultado del mes, tesorería por diferencia y pendiente al
   * cierre — más la lista de personas con saldo. Los importes usan fmtUsd y las
   * variaciones llevan el signo explícito (fmtUsdFirmado + claseSigno), igual que la
   * card de Tesorería. Un mes sin movimientos lo dice en vez de pintar ceros. */
  function movimientosDelMes(periodo) {
    const movs = (S.ledger && Array.isArray(S.ledger.movements)) ? S.ledger.movements : [];
    return movs.filter(function (m) {
      return typeof m.date === 'string' && m.date.slice(0, 7) === periodo;
    });
  }

  function pintarCorteMensual() {
    const caja = el('corte-contenido');
    if (!caja) return;
    const eng = globalThis.CTEngine;
    if (!eng || !S.ledger) {
      caja.innerHTML = '<p class="muted hint">Libro no disponible.</p>';
      return;
    }
    if (!S.fx) {
      caja.innerHTML = '<p class="muted hint">Cargando tasas…</p>';
      return;
    }
    const entrada = el('corte-mes');
    const periodo = (entrada && entrada.value) || mesEnCurso().id;
    if (!movimientosDelMes(periodo).length) {
      caja.innerHTML = '<p class="muted hint">Sin movimientos en este mes.</p>';
      return;
    }
    const corte = eng.corteMensual(S.ledger, S.fx, periodo, leerSnapshotsTasas());
    const t = corte.tesoreria;

    // Fila etiqueta/importe. Las variaciones van con fmtUsdFirmado (signo explícito) y el
    // color de claseSigno; un saldo (inicio/cierre) se pinta sin signo para no leerlo
    // como variación del mes.
    const fila = function (etiqueta, texto, clase) {
      return '<tr><td>' + esc(etiqueta) + '</td><td class="num' +
        (clase ? ' ' + clase : '') + '">' + esc(texto) + '</td></tr>';
    };
    const filaSaldo = function (etiqueta, v) { return fila(etiqueta, fmtUsd(v), ''); };
    const filaVariacion = function (etiqueta, v) { return fila(etiqueta, fmtUsdFirmado(v), claseSigno(v)); };

    const resultado = tablaInforme(['Concepto', 'Importe'], [
      fila('Trades', fmt(corte.trades, 0), ''),
      filaSaldo('Volumen', corte.volumenUsd),
      filaSaldo('Base', corte.baseUsd),
      filaSaldo('Comisión 25 %', corte.terceroUsd),
      filaSaldo('Diezmo', corte.diezmoUsd),
      filaSaldo('Neto', corte.netoUsd)
    ]);
    const tesoreria = tablaInforme(['Concepto', 'Importe'], [
      filaSaldo('Valor al inicio', t.inicio.marketUsd),
      filaSaldo('Valor al cierre', t.cierre.marketUsd),
      filaVariacion('Variación no realizada', t.variacionNoRealizada),
      filaVariacion('Variación realizada', t.variacionRealizada),
      filaVariacion('Variación total', t.variacionTotal)
    ]);
    // Qué tasa se usó en cada extremo: sin snapshot del mes, las dos son la de hoy y la
    // variación no realizada de un mes pasado no mide el movimiento de la moneda.
    // La fecha se rotula en UTC, como el resto de la app para los snapshots de tasas
    // («Generado (UTC)» en Tasas): en hora local un `asOf` a medianoche UTC cae en el día
    // anterior y el corte diría que la tasa de cierre de diciembre es de noviembre.
    const fechaTasa = function (asOf) {
      if (!asOf) return 'tasa actual';
      const d = new Date(asOf);
      if (isNaN(d.getTime())) return 'tasa actual';
      const p = function (n) { return String(n).padStart(2, '0'); };
      return p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
    };
    const tasasHint = '<p class="muted hint">Tasas: inicio ' +
      esc(fechaTasa(corte.fx && corte.fx.inicioAsOf)) + ' · cierre ' +
      esc(fechaTasa(corte.fx && corte.fx.cierreAsOf)) + '</p>';
    const pendiente = tablaInforme(['Concepto', 'Importe'], [
      filaSaldo('Tercero pendiente', corte.terceroPendiente),
      filaSaldo('Diezmo pendiente', corte.diezmoPendiente)
    ]);
    const nombres = Object.keys(corte.personas).sort();
    const personasHtml = nombres.length
      ? tablaInforme(['Persona', 'Saldo'], nombres.map(function (nombre) {
        return fila(nombre, fmtUsdFirmado(corte.personas[nombre].balance), claseSigno(corte.personas[nombre].balance));
      }))
      : '<p class="muted hint">Sin saldos pendientes al cierre.</p>';
    const avisos = (corte.warnings || []).map(function (w) {
      return '<p class="warnline">⚠ ' + esc(w) + '</p>';
    }).join('');

    caja.innerHTML =
      '<h3>RESULTADO DEL MES</h3><div class="tabla-scroll">' + resultado + '</div>' +
      '<h3>TESORERÍA DEL MES</h3>' + tasasHint + '<div class="tabla-scroll">' + tesoreria + '</div>' +
      '<h3>PENDIENTE AL CIERRE</h3><div class="tabla-scroll">' + pendiente + '</div>' +
      '<h4>Personas con saldo</h4><div class="tabla-scroll">' + personasHtml + '</div>' +
      avisos;
  }
  CT.pintarCorteMensual = pintarCorteMensual;

  function abrirCorteMensual() {
    const dialog = el('dialog-corte');
    if (!dialog) return;
    const entrada = el('corte-mes');
    if (entrada && !entrada.value) entrada.value = mesEnCurso().id; // por defecto, el mes en curso
    pintarCorteMensual();
    dialog.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function cerrarCorteMensual() {
    const dialog = el('dialog-corte');
    if (dialog) dialog.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  function bindCorteMensual() {
    const btn = el('btn-corte');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', abrirCorteMensual);
    }
    const mes = el('corte-mes');
    if (mes && !mes.dataset.bound) {
      mes.dataset.bound = '1';
      mes.addEventListener('change', pintarCorteMensual);
    }
    const cerrar = el('corte-cerrar');
    if (cerrar && !cerrar.dataset.bound) {
      cerrar.dataset.bound = '1';
      cerrar.addEventListener('click', cerrarCorteMensual);
    }
  }
  CT.bindCorteMensual = bindCorteMensual;

  // ==================== Sincronización con la nube (CTSync) ====================

  let _syncInfo = null;
  var _syncModalOpen = false;
  let _syncNoticeKey = null;
  var _syncImportAviso = false;

  const SYNC_STATUS_LABEL = {
    unconfigured: 'sin configurar',
    idle: 'al día',
    syncing: 'sincronizando…',
    pending: 'pendiente',
    offline: 'sin conexión',
    unauthorized: 'token inválido',
    conflict: 'conflicto',
    local_divergent: 'libro local distinto',
    error: 'error'
  };

  function syncStatusTexto(info) {
    if (!info) return SYNC_STATUS_LABEL.unconfigured;
    if (info.status === 'pending') {
      return info.pending + ' pendiente' + (info.pending === 1 ? '' : 's');
    }
    if (info.status === 'offline' && info.pending) {
      return 'sin conexión (' + info.pending + ' pendiente' + (info.pending === 1 ? '' : 's') + ')';
    }
    return SYNC_STATUS_LABEL[info.status] || String(info.status || 'desconocido');
  }

  function renderSyncBadge(info) {
    const badge = el('badge-sync');
    if (!badge) return;
    const txt = syncStatusTexto(info);
    badge.textContent = 'Nube: ' + txt;
    const cls = info && (info.status === 'idle')
      ? 'badge-ok'
      : (info && (info.status === 'pending' || info.status === 'offline'))
        ? 'badge-warn'
        : (info && (info.status === 'unauthorized' || info.status === 'conflict' || info.status === 'local_divergent' || info.status === 'error'))
          ? 'badge-bad'
          : 'badge-wait';
    badge.className = 'badge badge-sync ' + cls;
    let title = 'Clic para abrir la Nube';
    if (info && info.lastSyncAt) title = 'Último sync: ' + info.lastSyncAt + ' · ' + title;
    if (info && info.localDivergent && info.localDivergent.reason) title = info.localDivergent.reason;
    else if (info && info.lastError) title = info.lastError;
    badge.title = title;
  }

  function renderSyncModal(info) {
    info = info || _syncInfo || { status: 'unconfigured', pending: 0, lastSeq: 0, lastRev: 0, queueErrors: [] };
    const estado = el('sync-estado');
    if (estado) estado.textContent = 'Estado: ' + syncStatusTexto(info);
    const detalle = el('sync-detalle');
    if (detalle) {
      detalle.textContent = 'Último sync: ' + (info.lastSyncAt ? fmtDate(info.lastSyncAt, true) : '—') +
        ' · seq ' + (info.lastSeq || 0) + ' · rev ' + (info.lastRev || 0) +
        (info.pending ? ' · ' + info.pending + ' pendiente' + (info.pending === 1 ? '' : 's') : '');
    }
    const errorLine = el('sync-error');
    if (errorLine) {
      errorLine.textContent = info.lastError || '';
      errorLine.hidden = !info.lastError;
    }
    const tokenInp = el('sync-token');
    if (tokenInp) {
      tokenInp.placeholder = info.tokenSet
        ? 'Token configurado (pegá uno nuevo para cambiarlo)'
        : 'Pegá el token de sincronización';
    }
    const ahora = el('sync-ahora');
    if (ahora) ahora.disabled = info.status === 'syncing';
    const subir = el('sync-subir');
    if (subir) subir.hidden = !(info.tokenSet && info.remoteEmpty);
    const bajar = el('sync-bajar');
    const localVacio = !!(S.ledger && Array.isArray(S.ledger.movements) && S.ledger.movements.length === 0);
    if (bajar) bajar.hidden = !(info.tokenSet && localVacio);
    const desvincular = el('sync-desvincular');
    if (desvincular) desvincular.hidden = !info.tokenSet;
    const conflicto = el('sync-conflicto');
    if (conflicto) {
      const hay = !!(info.conflict || info.status === 'conflict');
      conflicto.hidden = !hay;
      const txt = el('sync-conflicto-texto');
      if (txt && hay) {
        const rev = info.conflict && info.conflict.rev != null ? info.conflict.rev : '—';
        txt.textContent = 'La configuración de la nube cambió (rev ' + rev + ') y este dispositivo también tiene cambios locales. ' +
          'Elegí si adoptar la de la nube o sobrescribirla con la de este dispositivo.';
      }
      const ocupado = !!(info.syncing || info.status === 'syncing');
      const adoptarBtn = el('sync-conflicto-adoptar');
      const sobrescribirBtn = el('sync-conflicto-sobrescribir');
      if (adoptarBtn) adoptarBtn.disabled = ocupado;
      if (sobrescribirBtn) sobrescribirBtn.disabled = ocupado;
    }
    const divergencia = el('sync-divergencia');
    if (divergencia) {
      const hayDiv = !!(info.localDivergent || info.status === 'local_divergent');
      divergencia.hidden = !hayDiv;
      const txtDiv = el('sync-divergencia-texto');
      if (txtDiv && hayDiv) {
        const d = info.localDivergent || {};
        const motivo = d.reason || 'Este dispositivo tiene un libro local que no coincide con el de la nube.';
        const cuenta = (d.localMovements != null || d.remoteSeq != null)
          ? ' (local: ' + (d.localMovements || 0) + ' movimiento(s); nube: ' + (d.remoteSeq || 0) + ' movimiento(s)).'
          : '';
        txtDiv.textContent = motivo + cuenta +
          ' No se reemplazó nada automáticamente: elegí reemplazar tu libro por el de la nube (se descarga antes un respaldo JSON local) o desvincular este dispositivo.';
      }
    }
    const rechazos = el('sync-rechazos');
    if (rechazos) {
      const errs = Array.isArray(info.queueErrors) ? info.queueErrors : [];
      rechazos.hidden = !errs.length;
      rechazos.innerHTML = errs.map(function (e) {
        return '<div class="alert-card alert-info">Pendiente rechazado por la nube: ' + esc(e.message || e.code || 'motivo desconocido') +
          ' <button type="button" class="btn btn-small btn-danger" data-sync-discard="' + esc(e.clientId || '') + '">Descartar pendiente</button></div>';
      }).join('');
    }
  }

  function abrirSyncModal() {
    const dlg = el('dialog-sync');
    if (!dlg) return;
    _syncModalOpen = true;
    dlg.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
    const sync = globalThis.CTSync;
    renderSyncModal(sync && typeof sync.status === 'function' ? sync.status() : _syncInfo);
  }

  function cerrarSyncModal() {
    _syncModalOpen = false;
    const dlg = el('dialog-sync');
    if (dlg) dlg.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  /* Avisos de sincronización: solo errores accionables van al modal propio
   * (#dialog-confirm vía showMessageAction); el éxito se anuncia con toast. */
  function syncNotice(info) {
    if (!info) return;
    // Durante un nuevo intento no se resetea la clave del aviso: un reintento
    // que vuelve a fallar con el mismo motivo no reabre el modal en bucle.
    if (info.status === 'syncing') return;
    let key = null;
    let title = 'No se pudo sincronizar';
    let msg = info.lastError || '';
    if (info.status === 'unauthorized') {
      key = 'unauthorized:' + msg;
      title = 'Token de sincronización inválido';
      msg = msg || 'La nube rechazó el token. Revisá que sea el mismo SYNC_TOKEN configurado en el Worker.';
    } else if (info.localDivergent || info.status === 'local_divergent') {
      const razon = (info.localDivergent && info.localDivergent.reason) || 'Este dispositivo tiene un libro local que no coincide con el de la nube.';
      key = 'local_divergent:' + razon + ':' + (info.localDivergent && info.localDivergent.localMovements);
      title = 'Libro local distinto al de la nube';
      msg = (_syncImportAviso ? 'El respaldo importado no es el libro de la nube. ' : '') + razon +
        ' Abrí la Nube para reemplazar tu libro por el de la nube o desvincular este dispositivo.';
      _syncImportAviso = false;
    } else if (info.conflict || info.status === 'conflict') {
      key = 'conflict:' + (info.conflict && info.conflict.rev != null ? info.conflict.rev : '') + ':' + msg;
      title = 'Conflicto de configuración con la nube';
      msg = (msg || 'La configuración cambió en otro dispositivo.') +
        ' Abrí la Nube para adoptar la de la nube o sobrescribirla con la de este dispositivo.';
    } else if (info.status === 'error' && msg && info.lastErrorCode !== 'network') {
      key = 'error:' + (info.lastErrorCode || '') + ':' + msg;
      if (info.lastErrorCode === 'period_closed') title = 'Mes cerrado en la nube';
      else if (info.lastErrorCode === 'reversal_exists') title = 'Reversa ya existente en la nube';
      else if (info.lastErrorCode === 'meta_required') title = 'La nube todavía no tiene libro';
      else if (info.lastErrorCode === 'already_initialized') title = 'La nube ya tiene libro';
    }
    if (!key) { _syncNoticeKey = null; return; }
    if (_syncNoticeKey === key) return;
    _syncNoticeKey = key;
    showMessageAction({ title: title, message: msg, okLabel: 'Entendido', danger: true });
  }

  function guardarTokenSync() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.setToken !== 'function') return;
    const inp = el('sync-token');
    const val = inp ? String(inp.value || '').trim() : '';
    if (!val) {
      showMessageAction({
        title: 'Token requerido',
        message: 'Pegá el token de sincronización que copiaste de la PC o del Worker.',
        okLabel: 'Entendido',
        danger: true
      });
      return;
    }
    sync.setToken(val);
    if (inp) inp.value = '';
    toast('Token guardado. Sincronizando…');
    sync.syncNow();
  }

  function sincronizarAhora() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.syncNow !== 'function') return;
    if (!sync.hasToken()) {
      showMessageAction({
        title: 'Sin token de sincronización',
        message: 'Pegá el token de la nube y pulsá Guardar token.',
        okLabel: 'Entendido',
        danger: true
      });
      return;
    }
    const p = sync.syncNow();
    if (p && typeof p.then === 'function') {
      p.then(function (info) {
        if (info && info.status === 'idle') toast('Sincronización al día.');
      });
    }
  }

  function subirLibroSync() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.bootstrap !== 'function') return;
    if (!sync.hasToken()) {
      showMessageAction({
        title: 'Sin token de sincronización',
        message: 'Pegá el token de la nube y pulsá Guardar token.',
        okLabel: 'Entendido',
        danger: true
      });
      return;
    }
    const n = S.ledger && Array.isArray(S.ledger.movements) ? S.ledger.movements.length : 0;
    showConfirmAction({
      title: 'Subir libro de este dispositivo',
      message: 'Se subirán la configuración y ' + n + ' movimiento(s) de este dispositivo a la nube. ' +
        'Solo funciona si la nube todavía está vacía.',
      okLabel: 'Subir libro'
    }, function () {
      sync.bootstrap().then(function (res) {
        if (res && res.ok) {
          toast('Libro subido a la nube (' + res.seq + ' movimiento(s)).');
          if (_syncModalOpen) renderSyncModal(sync.status());
        } else if (res && res.error === 'already_initialized') {
          showConfirmAction({
            title: 'La nube ya tiene libro',
            message: 'La nube ya está inicializada, así que no se subió nada. ' +
              '¿Traer el libro de la nube y reemplazar el local?',
            okLabel: 'Traer libro',
            danger: true
          }, function () { ejecutarTraerLibro(); });
        }
      });
    });
  }

  function ejecutarTraerLibro() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.downloadAll !== 'function') return;
    sync.downloadAll().then(function (res) {
      if (res && res.ok) {
        toast('Libro traído de la nube (' + res.movements + ' movimiento(s)).');
        if (_syncModalOpen) renderSyncModal(sync.status());
      }
    });
  }

  function traerLibroSync() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.downloadAll !== 'function') return;
    if (!sync.hasToken()) {
      showMessageAction({
        title: 'Sin token de sincronización',
        message: 'Pegá el token de la nube y pulsá Guardar token.',
        okLabel: 'Entendido',
        danger: true
      });
      return;
    }
    const n = S.ledger && Array.isArray(S.ledger.movements) ? S.ledger.movements.length : 0;
    if (n === 0) { ejecutarTraerLibro(); return; }
    showConfirmAction({
      title: 'Traer libro de la nube',
      message: 'Se reemplazará el libro local (' + n + ' movimiento(s)) por el de la nube. ¿Continuar?',
      okLabel: 'Traer libro',
      danger: true
    }, ejecutarTraerLibro);
  }

  function crearRespaldoSync() {
    if (!S.ledger || !globalThis.CTEngine) return;
    downloadFile('consutasas-backup-' + todayISO() + '.json',
      JSON.stringify(globalThis.CTEngine.exportState(S.ledger), null, 2), 'application/json');
  }

  /* Desvincular el dispositivo: borra el token y limpia estado/cola de sync.
     El libro local NO se toca y la nube conserva su copia. */
  function desvincularDispositivoSync() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.clearToken !== 'function') return;
    showConfirmAction({
      title: 'Desvincular este dispositivo',
      message: 'Se borrará el token de sincronización de este dispositivo; el libro local queda como está y la nube conserva su copia. ¿Continuar?',
      okLabel: 'Desvincular',
      danger: true
    }, function () {
      sync.clearToken();
      if (typeof sync.resetLocal === 'function') sync.resetLocal();
      toast('Dispositivo desvinculado de la nube.');
      if (_syncModalOpen) renderSyncModal(sync.status());
    });
  }

  /* P0: reemplazo explícito del libro local por el de la nube. Primero descarga
     un respaldo JSON local (exportState) y recién después llama a downloadAll(). */
  function reemplazarLibroLocalSync() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.downloadAll !== 'function') return;
    showConfirmAction({
      title: 'Reemplazar mi libro por el de la nube',
      message: 'Se descargará un respaldo JSON del libro local y luego se reemplazará por el libro de la nube. ' +
        'El libro local actual dejará de estar en este dispositivo. ¿Continuar?',
      okLabel: 'Reemplazar',
      danger: true
    }, function () {
      var respaldoError = null;
      try { crearRespaldoSync(); } catch (e) { respaldoError = e; }
      if (respaldoError) {
        // P2-2: sin respaldo local no se reemplaza nada; se informa el motivo real.
        showMessageAction({
          title: 'No se pudo crear el respaldo',
          message: 'No se reemplazó el libro: no se pudo descargar el respaldo JSON local (' +
            (respaldoError && respaldoError.message ? respaldoError.message : 'error desconocido') + ').',
          okLabel: 'Entendido',
          danger: true
        });
        return;
      }
      sync.downloadAll().then(function (res) {
        if (res && res.ok) {
          toast('Libro reemplazado por el de la nube (' + res.movements + ' movimiento(s)).');
          if (_syncModalOpen) renderSyncModal(sync.status());
        }
      });
    });
  }

  /* P2.4: descarta un pendiente rechazado (con confirmación propia) para no
     congelar la cola FIFO; luego retoma el push del resto. */
  function descartarPendienteSync(clientId) {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.discardPending !== 'function' || !clientId) return;
    const info = (_syncInfo && _syncInfo.queueErrors) ? _syncInfo.queueErrors : [];
    let motivo = 'rechazado por la nube';
    for (let i = 0; i < info.length; i++) {
      if (info[i].clientId === clientId) { motivo = info[i].message || info[i].code || motivo; break; }
    }
    showConfirmAction({
      title: 'Descartar pendiente',
      message: 'Se descartará de la cola el movimiento pendiente rechazado por la nube (' + motivo + '). ' +
        'No se enviará y se quitará del libro local. ¿Continuar?',
      okLabel: 'Descartar',
      danger: true
    }, function () {
      // P2-1: discardPending puede devolver el resultado síncrono o una promesa
      // (si había un ciclo de sync en vuelo y tuvo que esperar a que asiente).
      function aplicarResultadoDescarte(res) {
        if (res && res.ok) {
          toast('Pendiente descartado.');
          if (_syncModalOpen) renderSyncModal(sync.status());
          if (typeof sync.syncNow === 'function') sync.syncNow();
        } else {
          showMessageAction({
            title: 'No se pudo descartar el pendiente',
            message: (res && res.message) || 'No se pudo descartar el movimiento pendiente.',
            okLabel: 'Entendido',
            danger: true
          });
        }
      }
      const resultado = sync.discardPending(clientId);
      if (resultado && typeof resultado.then === 'function') {
        resultado.then(aplicarResultadoDescarte, function () {
          showMessageAction({
            title: 'No se pudo descartar el pendiente',
            message: 'No se pudo descartar el movimiento pendiente.',
            okLabel: 'Entendido',
            danger: true
          });
        });
      } else {
        aplicarResultadoDescarte(resultado);
      }
    });
  }

  function adoptarMetaNube() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.resolveConflictAdoptRemote !== 'function') return;
    showConfirmAction({
      title: 'Usar la configuración de la nube',
      message: 'Se adoptarán settings, cuentas y periodos de la nube y se re-aplicarán los movimientos pendientes. ¿Continuar?',
      okLabel: 'Adoptar'
    }, function () {
      sync.resolveConflictAdoptRemote().then(function (res) {
        if (res && res.ok) toast('Configuración de la nube adoptada.');
      });
    });
  }

  function sobrescribirMetaNube() {
    const sync = globalThis.CTSync;
    if (!sync || typeof sync.resolveConflictOverwriteLocal !== 'function') return;
    const info = _syncInfo || {};
    const rev = info.conflict && info.conflict.rev != null ? info.conflict.rev : 'actual';
    showConfirmAction({
      title: 'Sobrescribir la configuración de la nube',
      message: 'Se publicará la configuración de este dispositivo sobre la de la nube (rev ' + rev + '). ' +
        'La copia de la nube se reemplaza. ¿Continuar?',
      okLabel: 'Sobrescribir',
      danger: true
    }, function () {
      sync.resolveConflictOverwriteLocal().then(function (res) {
        if (res && res.ok) toast('Tu configuración quedó publicada en la nube.');
      });
    });
  }

  function bindSyncUi() {
    const badge = el('badge-sync');
    if (badge && !badge.dataset.bound) {
      badge.dataset.bound = '1';
      badge.addEventListener('click', abrirSyncModal);
    }
    const cerrar = el('sync-cerrar');
    if (cerrar && !cerrar.dataset.bound) {
      cerrar.dataset.bound = '1';
      cerrar.addEventListener('click', cerrarSyncModal);
    }
    const guardar = el('sync-guardar-token');
    if (guardar && !guardar.dataset.bound) {
      guardar.dataset.bound = '1';
      guardar.addEventListener('click', guardarTokenSync);
    }
    const ahora = el('sync-ahora');
    if (ahora && !ahora.dataset.bound) {
      ahora.dataset.bound = '1';
      ahora.addEventListener('click', sincronizarAhora);
    }
    const subir = el('sync-subir');
    if (subir && !subir.dataset.bound) {
      subir.dataset.bound = '1';
      subir.addEventListener('click', subirLibroSync);
    }
    const bajar = el('sync-bajar');
    if (bajar && !bajar.dataset.bound) {
      bajar.dataset.bound = '1';
      bajar.addEventListener('click', traerLibroSync);
    }
    const respaldo = el('sync-respaldo');
    if (respaldo && !respaldo.dataset.bound) {
      respaldo.dataset.bound = '1';
      respaldo.addEventListener('click', crearRespaldoSync);
    }
    const desvincular = el('sync-desvincular');
    if (desvincular && !desvincular.dataset.bound) {
      desvincular.dataset.bound = '1';
      desvincular.addEventListener('click', desvincularDispositivoSync);
    }
    const divReemplazar = el('sync-divergencia-reemplazar');
    if (divReemplazar && !divReemplazar.dataset.bound) {
      divReemplazar.dataset.bound = '1';
      divReemplazar.addEventListener('click', reemplazarLibroLocalSync);
    }
    const divDesvincular = el('sync-divergencia-desvincular');
    if (divDesvincular && !divDesvincular.dataset.bound) {
      divDesvincular.dataset.bound = '1';
      divDesvincular.addEventListener('click', desvincularDispositivoSync);
    }
    const rechazos = el('sync-rechazos');
    if (rechazos && !rechazos.dataset.bound) {
      rechazos.dataset.bound = '1';
      rechazos.addEventListener('click', function (ev) {
        const target = ev && ev.target;
        const cid = target && target.dataset ? target.dataset.syncDiscard : null;
        if (cid) descartarPendienteSync(cid);
      });
    }
    const adoptar = el('sync-conflicto-adoptar');
    if (adoptar && !adoptar.dataset.bound) {
      adoptar.dataset.bound = '1';
      adoptar.addEventListener('click', adoptarMetaNube);
    }
    const sobrescribir = el('sync-conflicto-sobrescribir');
    if (sobrescribir && !sobrescribir.dataset.bound) {
      sobrescribir.dataset.bound = '1';
      sobrescribir.addEventListener('click', sobrescribirMetaNube);
    }
  }

  function initSync() {
    const sync = globalThis.CTSync;
    const eng = globalThis.CTEngine;
    if (!sync || typeof sync.init !== 'function' || !eng) return false;
    sync.init({
      engine: eng,
      getLedger: function () { return S.ledger; },
      setLedger: function (state) {
        S.ledger = state;
        try { afterLedgerMutation(); } catch (e) { /* se repinta en el próximo render */ }
        if (_syncModalOpen) renderSyncModal(sync.status());
      },
      onStatus: function (info) {
        _syncInfo = info;
        renderSyncBadge(info);
        if (_syncModalOpen) renderSyncModal(info);
        syncNotice(info);
      }
    });
    return true;
  }

  // ==================== Token de tasas vencido (GH_TOKEN) ====================

  let _tokenTasasFallo = false;
  let _tokenTasasBound = false;
  var _tokenTasasAbierto = false;

  function abrirModalTokenTasas() {
    bindTokenTasasModal();
    const dlg = el('dialog-token-tasas');
    if (!dlg) return;
    const msg = el('dialog-token-tasas-msg');
    if (msg) msg.textContent = '';
    _tokenTasasAbierto = true;
    dlg.hidden = false;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.add('active');
    document.body.classList.add('modal-open');
  }

  function cerrarModalTokenTasas() {
    _tokenTasasAbierto = false;
    const dlg = el('dialog-token-tasas');
    if (dlg) dlg.hidden = true;
    const overlay = el('modal-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
  }

  function reintentarTokenTasas() {
    const msg = el('dialog-token-tasas-msg');
    if (msg) msg.textContent = 'Reintentando…';
    _tokenTasasFallo = false;
    refreshWithBot({ forceTrigger: true, source: 'manual' }).then(function () {
      if (!_tokenTasasFallo) {
        cerrarModalTokenTasas();
        toast('Actualización de tasas reintentada.');
      } else if (msg) {
        msg.textContent = 'El token sigue sin funcionar. Verificá que el secret GH_TOKEN esté guardado en Cloudflare.';
      }
    }).catch(function (e) {
      if (msg) msg.textContent = 'No se pudo reintentar: ' + (e && e.message ? e.message : 'error');
    });
  }

  function bindTokenTasasModal() {
    if (_tokenTasasBound) return;
    _tokenTasasBound = true;
    const reintentar = el('btn-token-tasas-reintentar');
    if (reintentar) reintentar.addEventListener('click', reintentarTokenTasas);
    const cerrar = el('btn-token-tasas-cerrar');
    if (cerrar) cerrar.addEventListener('click', cerrarModalTokenTasas);
  }

  // ==================== INIT ====================

  const TABS = ['casos', 'cuentas', 'balance', 'historico', 'tasas'];

  /* El resultado de la última pasada de `migrarCuentas` (ver `load()`) se perdía:
   * el usuario no sabía que se añadieron/reactivaron cuentas ni que cambió la
   * primaria. Va en un bloque propio (no en `#banner`, que el propio refresh de
   * tasas limpia al cargar) y se muestra UNA vez por sesión: flag `ct_mig_avisado`
   * en sessionStorage, puesto al mostrarlo. */
  function avisarMigracion() {
    const eng = globalThis.CTEngine;
    const r = (eng && typeof eng.ultimaMigracion === 'function') ? eng.ultimaMigracion() : null;
    if (!r || (!r.cambios.length && !r.avisos.length)) return;
    try {
      if (sessionStorage.getItem('ct_mig_avisado') === '1') return;
      sessionStorage.setItem('ct_mig_avisado', '1');
    } catch (e) { /* sin sessionStorage: se avisa igual en cada carga */ }
    if (el('migracion-aviso')) return;
    const box = document.createElement('div');
    box.id = 'migracion-aviso';
    box.className = 'banner banner-warn';
    box.setAttribute('role', 'status');
    const titulo = document.createElement('b');
    titulo.textContent = 'Libro actualizado al cargar: ' + r.cambios.length + ' cambio(s), ' + r.avisos.length + ' aviso(s)';
    const lista = document.createElement('ul');
    lista.style.cssText = 'margin:6px 0 8px;padding-left:18px';
    r.cambios.concat(r.avisos).forEach(function (linea) {
      const li = document.createElement('li');
      li.textContent = linea;
      lista.appendChild(li);
    });
    const cerrar = document.createElement('button');
    cerrar.type = 'button';
    cerrar.className = 'btn btn-small';
    cerrar.textContent = 'Entendido';
    cerrar.addEventListener('click', function () { if (typeof box.remove === 'function') box.remove(); });
    box.appendChild(titulo);
    box.appendChild(lista);
    box.appendChild(cerrar);
    const ancla = el('banner');
    const padre = ancla && ancla.parentNode;
    if (padre && typeof padre.insertBefore === 'function') padre.insertBefore(box, ancla.nextSibling);
    else (document.body || document.documentElement).appendChild(box);
  }

  function requireEngine() {
    if (!globalThis.CTEngine) {
      banner('bad', 'Error grave: no se cargó el motor (assets/engine.js). La app no puede funcionar sin él.');
      return false;
    }
    return true;
  }

  async function init() {
    // P2: el modo UI se restaura AUNQUE el motor falte (antes del return),
    // para que el layout (web/phone) sea correcto también en ese error grave.
    bindUiMode();
    applyUiMode(readUiMode());
    if (!requireEngine()) return;
    // Load del libro; si hay operaciones v1 pendientes, loadAndMigrate migra
    // idempotentemente y persiste antes de seguir.
    S.ledger = readLegacyOps().length
      ? globalThis.CTEngine.loadAndMigrate()
      : globalThis.CTEngine.load();
    // La migración de cuentas del libro se hacía en silencio: si la última pasada
    // añadió/reactivó cuentas o cambió la primaria, se cuenta UNA vez por sesión.
    avisarMigracion();
    bindTabs();
    bindRefresh();
    bindConfirmAction();
    bindCasos();
    bindCuentas();
    bindCapitalForms();
    bindPersonas();
    bindTesoreria();
    bindPrestamos();
    bindHistorico();
    bindEstadisticas();
    bindCorteMensual();
    bindSyncUi();
    bindTokenTasasModal();
    initSync();
    fillCurrencySelects();
    // La barra de alertas es global y debe estar visible al abrir la app, sin
    // esperar a que el usuario entre a Cuentas ni a que refresquen las tasas.
    renderAlertasCuentas();

    let tab = null;
    try { tab = sessionStorage.getItem('ct_tab'); } catch (e) { /* sin sessionStorage */ }
    switchTab(TABS.indexOf(tab) >= 0 ? tab : 'casos');

    const cached = readCachedRates();
    if (cached) { S.fromCache = false; S.updateSource = 'cache'; applyRates(cached, 'cache'); }
    await refreshRates(false);
    afterLedgerMutation();
    // Auto-disparo al arrancar (sin await, no retrasa el pintado): si el snapshot
    // llegó con 15 min o más, se pide un run del bot en segundo plano para mostrar
    // tasas frescas sin que el usuario pulse nada. Va después del primer render y
    // del primer getRates, y convive con el auto-refresh de 60 s (que solo relee).
    autoRefreshIfStale();
    // Auto-refresh: 60 s con pestaña visible
    let autoTimer = null;
    function startAutoRefresh() {
      stopAutoRefresh();
      autoTimer = setInterval(function () {
        if (document.visibilityState === 'visible') refreshRates(false, 'auto');
      }, 60000);
    }
    function stopAutoRefresh() {
      if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    }
    startAutoRefresh();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') startAutoRefresh();
      else stopAutoRefresh();
    });
    window.addEventListener('online', function () { refreshRates(false, 'auto'); });
    window.addEventListener('offline', function () { refreshRates(false, 'auto'); });
    // Bot status inicial y re-render en cada tick (badge no debe quedar hidden)
    refreshBotStatus().then(function () { if (typeof CT.renderBotStatus === 'function') CT.renderBotStatus(); });
    setInterval(function () {
      if (document.visibilityState === 'visible') {
        refreshBotStatus().then(function () { if (typeof CT.renderBotStatus === 'function') CT.renderBotStatus(); });
      }
    }, BOT_STATUS_TTL_MS);
  }
  CT.init = init;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); });
  } else {
    init();
  }
})();
// force cache bust 1796057247
