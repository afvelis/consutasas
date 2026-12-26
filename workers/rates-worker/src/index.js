/**
 * Cloudflare Worker para consutasas-rates (v0.1.0).
 * Sin KV/cron; revisa /debug/sources para el estado de las fuentes externas.
 * /rates.json es un proxy de lectura del snapshot publicado en la rama `data`
 * (api.github.com y, si falla, raw); /refresh es el único endpoint con secreto
 * (GH_TOKEN) y nunca lo devuelve. /refresh exige además un Origin permitido y
 * aplica un throttle de 30 s por IP con la Cache API.
 */

/**
 * Publicación oficial del BCV (comprueba TLS/geobloqueo desde el Worker).
 * UA calcada de _UA_CHROME en scripts/build_rates.py.
 */
const BCV_URL = 'https://www.bcv.org.ve/';
const UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** Endpoints públicos de dolarapi.com y frankfurter.app (sin parámetros de usuario). */
const SOURCE_URLS = {
  'dolarapi-dolares': 'https://ve.dolarapi.com/v1/dolares',
  'dolarapi-euros': 'https://ve.dolarapi.com/v1/euros',
  'frankfurter-eur-usd': 'https://api.frankfurter.app/latest?from=EUR&to=USD',
};

/** URL fija del libro P2P de Binance (calcada de BINANCE_URL en scripts/build_rates.py). */
const BINANCE_URL = 'https://p2p.binance.com/bapi/c2c/v2/friendly/c2c/adv/search';
/** URL fija del libro P2P de Bybit (calcada de BYBIT_URL en scripts/build_rates.py). */
const BYBIT_URL = 'https://api2.bybit.com/fiat/otc/item/online';

/** Headers calcados de HEADERS_BINANCE en scripts/build_rates.py. */
const HEADERS_BINANCE = { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' };
/** Headers calcados de HEADERS_BYBIT en scripts/build_rates.py. */
const HEADERS_BYBIT = {
  'Accept': 'application/json, text/plain, */*',
  'Accept-Encoding': 'gzip, deflate',
  'Accept-Language': 'es-ES,es;q=0.9',
  'Origin': 'https://www.bybit.com',
  'Referer': 'https://www.bybit.com/es-ES/p2p/buy/USDT/VES',
  'User-Agent': UA_CHROME,
};

/** Fiat fijo del diagnóstico P2P (FIATS[0] en scripts/build_rates.py) y página/rows calcadas (PAGES[1], ROWS). */
const P2P_FIAT = 'VES';
const P2P_PAGE = 1;
const P2P_ROWS = 20;

/** Payload calcado de _peticion_binance en scripts/build_rates.py; tradeType BUY/SELL según el lado. */
function binancePayload(tradeType) {
  return {
    asset: 'USDT',
    fiat: P2P_FIAT,
    tradeType,
    page: P2P_PAGE,
    rows: P2P_ROWS,
    payTypes: [],
    proMerchantAds: false,
    shieldMerchantAds: false,
    publisherType: null,
    classifies: ['mass', 'profession', 'fiat_trade'],
  };
}

/** Payload calcado de _peticion_bybit en scripts/build_rates.py; side "1"=compra, "0"=vende (form-urlencoded). */
function bybitPayload(side) {
  return {
    userId: '',
    tokenId: 'USDT',
    currencyId: P2P_FIAT,
    side,
    size: String(P2P_ROWS),
    page: String(P2P_PAGE),
    amount: '',
    authMaker: 'false',
    canTrade: 'false',
    itemRegion: '2',
  };
}

/**
 * 4 pruebas fijas de /debug/p2p (sin URLs ni parámetros de usuario).
 * Bybit usa form-urlencoded (requests data= en build_rates.py), por eso URLSearchParams;
 * el content-type lo añade fetch al serializar, pero lo fijamos explícito porque
 * el body se pasa como string (requests añade application/x-www-form-urlencoded).
 */
const P2P_PROBES = [
  {
    name: 'binance-buy',
    url: BINANCE_URL,
    method: 'POST',
    headers: HEADERS_BINANCE,
    body: JSON.stringify(binancePayload('BUY')),
  },
  {
    name: 'binance-sell',
    url: BINANCE_URL,
    method: 'POST',
    headers: HEADERS_BINANCE,
    body: JSON.stringify(binancePayload('SELL')),
  },
  {
    name: 'bybit-buy',
    url: BYBIT_URL,
    method: 'POST',
    headers: { ...HEADERS_BYBIT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(bybitPayload('1')).toString(),
  },
  {
    name: 'bybit-sell',
    url: BYBIT_URL,
    method: 'POST',
    headers: { ...HEADERS_BYBIT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(bybitPayload('0')).toString(),
  },
];

/** Repo y workflow de GitHub que el Worker usa como interruptor (URLs fijas, sin parámetros de usuario). */
const GH_REPO = 'afvelis/consutasas';
const GH_WORKFLOW_FILE = 'rates.yml';
const GH_REPO_URL = `https://api.github.com/repos/${GH_REPO}`;
const GH_DISPATCH_URL = `${GH_REPO_URL}/actions/workflows/${GH_WORKFLOW_FILE}/dispatches`;
const GH_RUNS_URL = `${GH_REPO_URL}/actions/workflows/${GH_WORKFLOW_FILE}/runs?per_page=1`;
/** UA propio del Worker para api.github.com (GitHub rechaza peticiones sin User-Agent). */
const GH_HEADERS = {
  'User-Agent': 'consutasas-rates-worker',
  'Accept': 'application/vnd.github+json',
};

/**
 * Snapshot de lectura: contents de la rama `data` (Accept raw = contenido crudo,
 * sin base64 que decodificar) y respaldo en raw.githubusercontent.com.
 */
const GH_RATES_CONTENTS_URL = `${GH_REPO_URL}/contents/rates.json?ref=data`;
const RAW_RATES_URL = `https://raw.githubusercontent.com/${GH_REPO}/data/rates.json`;
const RATES_TIMEOUT_MS = 10000;

/** Estados de run de GitHub en los que un dispatch nuevo solo encolaría un ciclo duplicado. */
const GH_ACTIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);

/**
 * Orígenes con permiso para `POST /refresh`: la app publicada en Pages y el
 * desarrollo local (`webapp/` servido en el 8080).
 */
const REFRESH_ALLOWED_ORIGINS = new Set([
  'https://afvelis.github.io',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
]);
/** Ventana del throttle por IP de `/refresh`. */
const REFRESH_THROTTLE_SECONDS = 30;
/** Prefijo de la clave de throttle (`rl:refresh:<IP>`); la Cache API exige una URL. */
const REFRESH_THROTTLE_KEY = 'https://consutasas-rates.internal/rl/refresh/';

/**
 * ¿El POST lo lanza la app? Se compara el origen exacto (esquema+host+puerto) de
 * `Origin` o, en su defecto, de `Referer` (que trae path y hay que reducir).
 * Sin header → no se puede atribuir a la app → false.
 */
function refreshOriginAllowed(request) {
  const declared = request.headers.get('Origin') || request.headers.get('Referer');
  if (!declared) return false;
  let origin;
  try {
    origin = new URL(declared).origin;
  } catch (err) {
    return false; // p.ej. `Origin: null` (iframe sandbox) o un valor no parseable
  }
  return REFRESH_ALLOWED_ORIGINS.has(origin);
}

/**
 * Throttle por IP con la Cache API (sin KV, sin coste de writes de KV): si la IP
 * ya pidió un refresco dentro de la ventana, no se vuelve a consultar GitHub.
 * Es fail-open: si la Cache API no existe (tests en Node) o si `match`/`put`
 * rechazan en runtime (quota, error del edge, clave inválida), la petición sigue
 * al dispatch normal. Quedarse sin throttle es preferible a que `/refresh`
 * devuelva un 500 por un detalle del runtime.
 * `CF-Connecting-IP` ausente (tests, proxies) cuenta como 'unknown'.
 * @returns {Promise<boolean>} true si la petición se descarta por throttle
 */
async function refreshThrottled(request) {
  try {
    const cache = globalThis.caches && globalThis.caches.default;
    if (!cache) return false;
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const key = REFRESH_THROTTLE_KEY + ip;
    const seen = await cache.match(key);
    if (seen) return true;
    await cache.put(key, new Response('1', {
      headers: { 'Cache-Control': `max-age=${REFRESH_THROTTLE_SECONDS}` },
    }));
    return false;
  } catch (err) {
    return false; // fail-open: sin throttle antes que romper `/refresh`
  }
}

/**
 * Las 2 pruebas fijas de /debug/gh: repo público (200 esperado) y dispatch sin token
 * (401 esperado, prueba de que el endpoint existe y es alcanzable).
 */
const GH_PROBES = [
  {
    name: 'gh-repo',
    url: GH_REPO_URL,
    method: 'GET',
    headers: GH_HEADERS,
  },
  {
    name: 'gh-dispatch-probe',
    url: GH_DISPATCH_URL,
    method: 'POST',
    headers: { ...GH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
  },
];

const DEBUG_TIMEOUT_MS = 8000;
const DEBUG_PREVIEW_CHARS = 300;

/** AbortController + setTimeout (APIs web estándar, sin APIs de Node); el llamador debe invocar cancelTimeout tras leer el body o en finally. */
function createTimeoutSignal(timeoutMs = DEBUG_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`timeout ${Math.round(timeoutMs / 1000)}s`)),
    timeoutMs
  );
  return { signal: controller.signal, cancelTimeout: () => { clearTimeout(timer); } };
}

/**
 * Modelo de resultados de /debug/sources y /debug/p2p (fuentes del Worker, salida de diagnóstico;
 * no contiene secretos ni URLs controladas por el usuario).
 */
/** @typedef {{name: string, url: string, method: string, ok: boolean|null, status: number|null, ms: number, contentType: string|null, error: string|null, preview: string|null}} SourceResult */

/** @returns {Promise<SourceResult>} */
async function probeSource(name, url, { headers, method = 'GET', body } = {}) {
  const startedAt = Date.now();
  const { signal, cancelTimeout } = createTimeoutSignal();
  try {
    const response = await fetch(url, {
      method,
      signal,
      redirect: 'follow',
      ...(headers ? { headers } : {}),
      ...(body ? { body } : {}),
    });
    let preview = null;
    let previewError = null;
    try {
      // El timeout de 8s cubre también la lectura del body (response.text()).
      const bodyText = await response.text();
      preview = bodyText.slice(0, DEBUG_PREVIEW_CHARS);
    } catch (err) {
      previewError = `preview_no_disponible: ${shortError(err)}`;
    }
    // ms mide el ciclo completo fetch+lectura del body (no solo TTFB).
    const ms = Date.now() - startedAt;
    return {
      name,
      url,
      method,
      ok: response.ok,
      status: response.status,
      ms,
      contentType: response.headers.get('content-type'),
      error: previewError,
      preview,
    };
  } catch (err) {
    return {
      name,
      url,
      method,
      ok: null,
      status: null,
      ms: Date.now() - startedAt,
      contentType: null,
      error: shortError(err),
      preview: null,
    };
  } finally {
    cancelTimeout();
  }
}

/**
 * Dispara workflow_dispatch de rates.yml con el secret GH_TOKEN.
 * Solo devuelve estado y mensaje de GitHub: el token no sale de esta función.
 * @returns {Promise<{ok: boolean, status: number|null, error: string|null}>}
 */
async function dispatchRatesWorkflow(token) {
  const { signal, cancelTimeout } = createTimeoutSignal();
  try {
    const response = await fetch(GH_DISPATCH_URL, {
      method: 'POST',
      signal,
      redirect: 'follow',
      headers: {
        ...GH_HEADERS,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    if (response.status === 204) {
      return { ok: true, status: 204, error: null };
    }
    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch (err) {
      bodyText = `preview_no_disponible: ${shortError(err)}`;
    }
    // GitHub no refleja el token, pero se recorta por si acaso antes de salir al cliente.
    const error = bodyText.split(token).join('[redacted]').slice(0, DEBUG_PREVIEW_CHARS);
    return { ok: false, status: response.status, error: error || `HTTP ${response.status}` };
  } catch (err) {
    return { ok: false, status: null, error: shortError(err) };
  } finally {
    cancelTimeout();
  }
}

/**
 * Lee el snapshot de una URL y devuelve su cuerpo crudo, o null si falla
 * (HTTP no-ok, red o timeout de RATES_TIMEOUT_MS).
 * @returns {Promise<string|null>}
 */
async function fetchRatesBody(url, { headers, cache } = {}) {
  const { signal, cancelTimeout } = createTimeoutSignal(RATES_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal,
      redirect: 'follow',
      ...(headers ? { headers } : {}),
      ...(cache ? { cache } : {}),
    });
    if (!response.ok) return null;
    return await response.text();
  } catch (err) {
    return null;
  } finally {
    cancelTimeout();
  }
}

/** Respuesta del proxy de lectura: cuerpo tal cual, sin caché intermedia en el borde. */
function ratesResponse(body, source) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Consutasas-Source': source,
    },
  });
}

/**
 * Proxy de lectura del snapshot: primero contents de api.github.com (Accept raw,
 * sin base64 y sin caché) y, si falla, raw.githubusercontent.com sin caché. El
 * token solo viaja en la cabecera de la petición saliente; nunca se refleja en el
 * cuerpo.
 * @returns {Promise<Response>}
 */
async function proxyRates(token) {
  const contentsHeaders = {
    'User-Agent': 'consutasas-rates-worker',
    'Accept': 'application/vnd.github.raw',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
  };
  const fromContents = await fetchRatesBody(GH_RATES_CONTENTS_URL, { headers: contentsHeaders, cache: 'no-store' });
  if (fromContents != null) return ratesResponse(fromContents, 'github-contents');

  const fromRaw = await fetchRatesBody(RAW_RATES_URL, { cache: 'no-store' });
  if (fromRaw != null) return ratesResponse(fromRaw, 'raw-fallback');

  return jsonResponse({ ok: false, error: 'rates_unavailable' }, { status: 503 });
}

/**
 * Último run de rates.yml (solo status e id) o null si la consulta falla: ante la
 * duda se prefiere disparar (comportamiento previo) antes que bloquear el refresco.
 * @returns {Promise<{status: string, id: number|null}|null>}
 */
async function lastRatesRun(token) {
  const { signal, cancelTimeout } = createTimeoutSignal();
  try {
    const response = await fetch(GH_RUNS_URL, {
      method: 'GET',
      signal,
      redirect: 'follow',
      headers: { ...GH_HEADERS, 'Authorization': `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const body = await response.json();
    const run = body && Array.isArray(body.workflow_runs) ? body.workflow_runs[0] : null;
    if (!run || typeof run.status !== 'string') return null;
    return { status: run.status, id: typeof run.id === 'number' ? run.id : null };
  } catch (err) {
    return null;
  } finally {
    cancelTimeout();
  }
}

/** Mensaje corto y sin secretos a partir de un error desconocido. */
function shortError(err) {
  const base = (err && err.message) || String(err);
  const causeMessage = err && err.cause && err.cause.message;
  const message = causeMessage ? `${base} (${causeMessage})` : base;
  return message.length > 200 ? `${message.slice(0, 200)}…` : message;
}

const VERSION = '0.1.0';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    // Preflight CORS
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (request.method === 'GET' && (pathname === '/health' || pathname === '/health/')) {
      return jsonResponse({
        ok: true,
        service: 'consutasas-rates',
        version: VERSION,
        now: new Date().toISOString(),
      });
    }

    if (request.method === 'GET' && (pathname === '/rates.json' || pathname === '/rates.json/')) {
      // Proxy de lectura: el navegador no puede saltarse el CDN de 5 min de raw,
      // así que lee el snapshot a través del Worker (api.github.com con no-store).
      return proxyRates(env && env.GH_TOKEN);
    }

    if (request.method === 'GET' && (pathname === '/debug/sources' || pathname === '/debug/sources/')) {
      // Sin URLs controladas por el usuario: 4 destinos fijos, en paralelo, 8s c/u.
      const results = /** @type {SourceResult[]} */ (
        await Promise.all([
          probeSource('bcv', BCV_URL, { headers: { 'User-Agent': UA_CHROME } }),
          ...Object.entries(SOURCE_URLS).map(([name, sourceUrl]) => probeSource(name, sourceUrl)),
        ])
      );
      return jsonResponse({
        generatedAt: new Date().toISOString(),
        results,
      });
    }

    if (request.method === 'GET' && (pathname === '/debug/p2p' || pathname === '/debug/p2p/')) {
      // Sin URLs controladas por el usuario: 4 pruebas fijas VES (Binance/Bybit x BUY/SELL),
      // en paralelo, 8s c/u, patrón de timeout/preview/errores de /debug/sources.
      const results = /** @type {SourceResult[]} */ (
        await Promise.all(P2P_PROBES.map((probe) => probeSource(probe.name, probe.url, probe)))
      );
      return jsonResponse({
        generatedAt: new Date().toISOString(),
        results,
      });
    }

    if (request.method === 'GET' && (pathname === '/debug/gh' || pathname === '/debug/gh/')) {
      // Alcanzabilidad de api.github.com desde el Worker: 2 pruebas fijas, en paralelo, 8s c/u.
      // gh-repo espera 200; gh-dispatch-probe espera 401 (sin token). No usa secretos.
      const results = /** @type {SourceResult[]} */ (
        await Promise.all(GH_PROBES.map((probe) => probeSource(probe.name, probe.url, probe)))
      );
      return jsonResponse({
        generatedAt: new Date().toISOString(),
        results,
      });
    }

    if (request.method === 'POST' && (pathname === '/refresh' || pathname === '/refresh/')) {
      // Allowlist de origen ANTES de tocar GitHub: `/refresh` es el único endpoint
      // que gasta el secret, así que se filtra a quien no es la app.
      if (!refreshOriginAllowed(request)) {
        return jsonResponse({ ok: false, error: 'forbidden_origin' }, { status: 403 });
      }
      const token = env && env.GH_TOKEN;
      if (!token) {
        return jsonResponse(
          { ok: false, error: 'missing_secret', message: 'Falta el secret GH_TOKEN en el Worker.' },
          { status: 500 }
        );
      }
      // Throttle por IP: clics repetidos o bucles no encadenan consultas a GitHub.
      if (await refreshThrottled(request)) {
        return jsonResponse({ ok: true, skipped: 'throttled' }, { status: 200 });
      }
      // Dedupe: un run ya en curso publica el ciclo que el usuario espera; un
      // dispatch aquí solo encolaría un segundo run (y otro ciclo de fuentes).
      const ultimoRun = await lastRatesRun(token);
      if (ultimoRun && GH_ACTIVE_RUN_STATUSES.has(ultimoRun.status)) {
        return jsonResponse({
          ok: true,
          skipped: 'en curso',
          run_status: ultimoRun.status,
          run_id: ultimoRun.id,
        });
      }
      const result = await dispatchRatesWorkflow(token);
      if (result.ok) {
        return jsonResponse({ ok: true, dispatched: true, status: result.status });
      }
      // 401 de GitHub: el PAT venció (caduca a los 90 días) o se revocó. Se responde
      // 502 —el fallo es del Worker contra GitHub, no del cliente— con un error
      // accionable en vez del texto crudo de GitHub.
      if (result.status === 401) {
        return jsonResponse(
          {
            ok: false,
            status: result.status,
            error: 'token_expired',
            message: 'El token GH_TOKEN de GitHub expiró o es inválido. Renová el PAT y actualizá el secret GH_TOKEN del Worker.',
          },
          { status: 502 }
        );
      }
      // Sin status de GitHub (red/timeout) se responde 502; si lo hay, se refleja para no ocultarlo.
      const status = typeof result.status === 'number' && result.status >= 400 ? result.status : 502;
      return jsonResponse({ ok: false, status: result.status, error: result.error }, { status });
    }

    return jsonResponse(
      { error: 'not_found', path: pathname },
      { status: 404 }
    );
  },
};
