/**
 * Test standalone del Worker rates: `GET /rates.json` (proxy de lectura) y
 * `POST /refresh` (Origin permitido, throttle por IP y dedupe del disparo).
 *
 * Ejecutar: node workers/rates-worker/test/worker-tests.js
 *
 * Sin red: `globalThis.fetch` se stubbea por caso con rutas fijas, así que el
 * test verifica qué URL/cabeceras salen del Worker y qué se devuelve al cliente
 * sin depender de GitHub. Termina siempre (`process.exit` + guard de 20 s).
 */

import worker from '../src/index.js';

const WORKER_BASE = 'https://worker.example';
const REPO_API = 'https://api.github.com/repos/afvelis/consutasas';
const CONTENTS_URL = REPO_API + '/contents/rates.json?ref=data';
const RAW_URL = 'https://raw.githubusercontent.com/afvelis/consutasas/data/rates.json';
const RUNS_URL = REPO_API + '/actions/workflows/rates.yml/runs?per_page=1';
const DISPATCH_URL = REPO_API + '/actions/workflows/rates.yml/dispatches';

/** Token de mentira con prefijo realista: se busca en TODAS las respuestas (Caso 13). */
const TOKEN = 'ghp_test_token_no_debe_salir';
/** Origen de la app publicada: el único que `/refresh` acepta junto a localhost. */
const ORIGIN_PROD = 'https://afvelis.github.io';
const RATES_BODY = JSON.stringify({
  schema: 'consutasas/rates.v1',
  generatedAt: '2026-01-01T00:00:00Z',
  pairs: {},
});

let passed = 0, failed = 0;
/** Cuerpos de respuesta vistos (assert explícito de que el token nunca sale). */
const responsesSeen = [];
/** Peticiones salientes del Worker en el caso en curso. */
const calls = [];
/** Rutas del `fetch` simulado: [{match, reply}] en orden de evaluación. */
let rutas = [];

function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function caso(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); passed++; }
  catch (e) { console.log('  ✗ ' + name + ': ' + (e && e.message)); failed++; }
}

/** Respuesta simulada de `fetch` (status/ok derivados del código). */
function reply(body, { status = 200 } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: function () { return null; } },
    text: async function () { return text; },
    json: async function () { return JSON.parse(text); },
  };
}

function stubFetch(nuevasRutas) {
  rutas = nuevasRutas;
  calls.length = 0;
}

globalThis.fetch = async function (url, opts) {
  const u = String(url);
  const o = opts || {};
  calls.push({
    url: u,
    method: String(o.method || 'GET').toUpperCase(),
    headers: o.headers || {},
    cache: o.cache || null,
  });
  for (const ruta of rutas) {
    if (ruta.match(u)) return typeof ruta.reply === 'function' ? ruta.reply(u, o) : ruta.reply;
  }
  throw new Error('fetch inesperado: ' + u);
};

/** Llama al Worker como lo haría el navegador y registra el cuerpo devuelto. */
async function pedir(path, { method = 'GET', env = { GH_TOKEN: TOKEN }, headers = {} } = {}) {
  const request = new Request(WORKER_BASE + path, { method, headers });
  const res = await worker.fetch(request, env, {});
  const text = await res.text();
  responsesSeen.push(text);
  return { res, text, json: text ? JSON.parse(text) : null };
}

/**
 * Cache API simulada (`caches.default`): Map por clave con la Response guardada,
 * para comprobar clave, Cache-Control y que la 2ª llamada se descarta.
 */
function cacheSimulada() {
  const entradas = new Map();
  return {
    entradas: entradas,
    default: {
      match: async function (key) { return entradas.get(key) || undefined; },
      put: async function (key, response) { entradas.set(key, response); },
    },
  };
}

/** Instala (o quita, con null) `globalThis.caches` para el caso en curso. */
function usarCaches(cache) {
  if (cache) globalThis.caches = cache;
  else delete globalThis.caches;
}

function llamadasA(url) { return calls.filter(function (c) { return c.url === url; }); }

console.log('');
console.log('='.repeat(70));
console.log('  TEST: Worker rates (proxy /rates.json + dedupe /refresh)');
console.log('='.repeat(70));
console.log('');

// Salvaguarda: nunca colgar el CI.
setTimeout(function () {
  console.log('');
  console.log('✗ TIMEOUT global: el test no terminó en 20 s');
  console.log('===== RESULTADO: ' + passed + '/' + (passed + failed) + ' OK =====');
  process.exit(1);
}, 20000).unref();

async function main() {
  // Sin Cache API salvo en los casos que la simulan explícitamente.
  usarCaches(null);

  // ============================================================
  // 1) GET /rates.json → contents con Accept raw + Authorization
  // ============================================================
  console.log('[Caso 1] GET /rates.json con token → api.github.com (Accept raw)');
  await caso('pide contents con Accept raw y Authorization, y devuelve el cuerpo tal cual', async () => {
    stubFetch([{ match: function (u) { return u === CONTENTS_URL; }, reply: reply(RATES_BODY) }]);
    const { res, text } = await pedir('/rates.json');
    assert(res.status === 200, 'status=' + res.status);
    assert(text === RATES_BODY, 'cuerpo distinto del recibido: ' + text);
    assert(calls.length === 1, 'llamadas salientes=' + JSON.stringify(calls.map(function (c) { return c.url; })));
    assert(calls[0].url === CONTENTS_URL, 'url=' + calls[0].url);
    assert(calls[0].method === 'GET', 'method=' + calls[0].method);
    assert(calls[0].headers['Accept'] === 'application/vnd.github.raw',
      'Accept=' + calls[0].headers['Accept']);
    assert(calls[0].headers['Authorization'] === 'Bearer ' + TOKEN,
      'Authorization=' + calls[0].headers['Authorization']);
    assert(calls[0].headers['User-Agent'] === 'consutasas-rates-worker',
      'User-Agent=' + calls[0].headers['User-Agent']);
    // no-store también en contents (no solo en raw): el proxy promete no servir
    // bytes cacheados en el borde.
    assert(calls[0].cache === 'no-store', 'cache de contents=' + calls[0].cache);
    assert(res.headers.get('X-Consutasas-Source') === 'github-contents',
      'X-Consutasas-Source=' + res.headers.get('X-Consutasas-Source'));
    assert(res.headers.get('Cache-Control') === 'no-store',
      'Cache-Control=' + res.headers.get('Cache-Control'));
    assert(res.headers.get('Content-Type') === 'application/json; charset=utf-8',
      'Content-Type=' + res.headers.get('Content-Type'));
    assert(res.headers.get('Access-Control-Allow-Origin') === '*',
      'Access-Control-Allow-Origin=' + res.headers.get('Access-Control-Allow-Origin'));
  });

  // ============================================================
  // 2) contents 500 → fallback a raw sin caché
  // ============================================================
  console.log('[Caso 2] contents 500 → fallback raw.githubusercontent.com');
  await caso('responde el cuerpo de raw con X-Consutasas-Source: raw-fallback', async () => {
    stubFetch([
      { match: function (u) { return u === CONTENTS_URL; }, reply: reply({ message: 'boom' }, { status: 500 }) },
      { match: function (u) { return u === RAW_URL; }, reply: reply(RATES_BODY) },
    ]);
    const { res, text } = await pedir('/rates.json');
    assert(res.status === 200, 'status=' + res.status);
    assert(text === RATES_BODY, 'cuerpo distinto del de raw: ' + text);
    assert(calls.length === 2, 'llamadas salientes=' + calls.length);
    assert(calls[1].url === RAW_URL, 'segunda url=' + calls[1].url);
    assert(calls[1].cache === 'no-store', 'cache de raw=' + calls[1].cache);
    assert(res.headers.get('X-Consutasas-Source') === 'raw-fallback',
      'X-Consutasas-Source=' + res.headers.get('X-Consutasas-Source'));
    assert(res.headers.get('Cache-Control') === 'no-store',
      'Cache-Control=' + res.headers.get('Cache-Control'));
  });

  // ============================================================
  // 3) Ambos orígenes caídos → 503 rates_unavailable
  // ============================================================
  console.log('[Caso 3] contents y raw caídos → 503 rates_unavailable');
  await caso('responde 503 {ok:false, error:rates_unavailable}', async () => {
    stubFetch([
      { match: function (u) { return u === CONTENTS_URL; }, reply: reply('', { status: 502 }) },
      { match: function (u) { return u === RAW_URL; }, reply: reply('', { status: 503 }) },
    ]);
    const { res, json } = await pedir('/rates.json');
    assert(res.status === 503, 'status=' + res.status);
    assert(json && json.ok === false, 'ok=' + JSON.stringify(json));
    assert(json.error === 'rates_unavailable', 'error=' + json.error);
    assert(calls.length === 2, 'llamadas salientes=' + calls.length);
  });

  // ============================================================
  // 4) POST /refresh con un run en curso → no dispara
  // ============================================================
  console.log('[Caso 4] POST /refresh con el último run in_progress → no dispara');
  await caso('responde {skipped:"en curso"} con run_status/run_id y sin dispatch', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 4242, status: 'in_progress' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(json.skipped === 'en curso', 'skipped=' + json.skipped);
    assert(json.run_status === 'in_progress', 'run_status=' + json.run_status);
    assert(json.run_id === 4242, 'run_id=' + json.run_id);
    assert(llamadasA(DISPATCH_URL).length === 0, 'se disparó el workflow con un run en curso');
    assert(llamadasA(DISPATCH_URL).every(function (c) { return c.method === 'POST'; }), 'método del dispatch');
    assert(llamadasA(RUNS_URL).length === 1, 'consultas a /runs=' + llamadasA(RUNS_URL).length);
    assert(llamadasA(RUNS_URL)[0].headers['Authorization'] === 'Bearer ' + TOKEN,
      'Authorization del /runs=' + llamadasA(RUNS_URL)[0].headers['Authorization']);
  });

  // ============================================================
  // 5) POST /refresh con el último run completed → sí dispara
  // ============================================================
  console.log('[Caso 5] POST /refresh con el último run completed → dispatch');
  await caso('hace POST a dispatches y responde {dispatched:true, status:204}', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 1, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(json.dispatched === true, 'dispatched=' + json.dispatched);
    assert(json.status === 204, 'status del body=' + json.status);
    assert(json.skipped === undefined, 'skipped inesperado=' + json.skipped);
    const dispatches = llamadasA(DISPATCH_URL);
    assert(dispatches.length === 1, 'dispatches=' + dispatches.length);
    assert(dispatches[0].method === 'POST', 'método=' + dispatches[0].method);
    assert(dispatches[0].headers['Authorization'] === 'Bearer ' + TOKEN,
      'Authorization del dispatch=' + dispatches[0].headers['Authorization']);
  });

  // ============================================================
  // 6) POST /refresh sin GH_TOKEN → 500 missing_secret (sin salir a la red)
  // ============================================================
  console.log('[Caso 6] POST /refresh sin GH_TOKEN → 500 missing_secret');
  await caso('responde 500 missing_secret sin consultar GitHub', async () => {
    stubFetch([]);
    // Con un Origin permitido: el gate de origen pasa y falta el secret.
    const { res, json } = await pedir('/refresh', {
      method: 'POST',
      env: {},
      headers: { Origin: ORIGIN_PROD },
    });
    assert(res.status === 500, 'status=' + res.status);
    assert(json.ok === false, 'ok=' + json.ok);
    assert(json.error === 'missing_secret', 'error=' + json.error);
    assert(calls.length === 0, 'peticiones salientes sin token=' + calls.length);
  });

  // ============================================================
  // 7) POST /refresh sin Origin ni Referer → 403 forbidden_origin
  // ============================================================
  console.log('[Caso 7] POST /refresh sin Origin ni Referer → 403 forbidden_origin');
  await caso('rechaza con 403 y no toca GitHub', async () => {
    stubFetch([]);
    const { res, json } = await pedir('/refresh', { method: 'POST' });
    assert(res.status === 403, 'status=' + res.status);
    assert(json.ok === false, 'ok=' + json.ok);
    assert(json.error === 'forbidden_origin', 'error=' + json.error);
    assert(calls.length === 0, 'peticiones salientes=' + calls.length);
  });

  // ============================================================
  // 8) POST /refresh con un Origin ajeno → 403
  // ============================================================
  console.log('[Caso 8] POST /refresh con Origin: https://evil.example → 403');
  await caso('rechaza un origen no listado con 403 forbidden_origin', async () => {
    stubFetch([]);
    const { res, json } = await pedir('/refresh', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    assert(res.status === 403, 'status=' + res.status);
    assert(json.error === 'forbidden_origin', 'error=' + json.error);
    assert(calls.length === 0, 'peticiones salientes=' + calls.length);
  });

  // ============================================================
  // 9) POST /refresh con el Origin de la app → procede
  // ============================================================
  console.log('[Caso 9] POST /refresh con Origin: ' + ORIGIN_PROD + ' → procede');
  await caso('pasa el gate de origen y consulta /runs (dispatched o dedupe)', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 7, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(json.dispatched === true || json.skipped === 'en curso',
      'ni dispatched ni skipped: ' + JSON.stringify(json));
    assert(llamadasA(RUNS_URL).length === 1, 'consultas a /runs=' + llamadasA(RUNS_URL).length);
  });

  // ============================================================
  // 10) POST /refresh sin Origin pero con Referer de la app → procede
  // ============================================================
  console.log('[Caso 10] POST /refresh sin Origin, Referer de la app → procede');
  await caso('usa el origen del Referer (sin path) como respaldo del Origin', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 8, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const { res, json } = await pedir('/refresh', {
      method: 'POST',
      headers: { Referer: ORIGIN_PROD + '/consutasas/' },
    });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.ok === true, 'ok=' + json.ok);
    assert(llamadasA(RUNS_URL).length === 1, 'consultas a /runs=' + llamadasA(RUNS_URL).length);
  });

  // ============================================================
  // 11) Throttle por IP con la Cache API simulada → 2ª llamada descartada
  // ============================================================
  console.log('[Caso 11] throttle: 2ª llamada en <30 s → {skipped:"throttled"} sin GitHub');
  await caso('guarda rl:refresh:<IP> con max-age=30 y descarta la segunda llamada', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 9, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const cache = cacheSimulada();
    usarCaches(cache);
    try {
      const ip = '203.0.113.7';
      const headers = { Origin: ORIGIN_PROD, 'CF-Connecting-IP': ip };
      const primera = await pedir('/refresh', { method: 'POST', headers });
      assert(primera.res.status === 200, 'status 1ª=' + primera.res.status);
      assert(primera.json.dispatched === true, '1ª dispatched=' + primera.json.dispatched);
      const clave = 'https://consutasas-rates.internal/rl/refresh/' + ip;
      const guardada = cache.entradas.get(clave);
      assert(!!guardada, 'claves en caché=' + JSON.stringify(Array.from(cache.entradas.keys())));
      assert(guardada.headers.get('Cache-Control') === 'max-age=30',
        'Cache-Control=' + guardada.headers.get('Cache-Control'));
      const salientesAntes = calls.length;
      const segunda = await pedir('/refresh', { method: 'POST', headers });
      assert(segunda.res.status === 200, 'status 2ª=' + segunda.res.status);
      assert(segunda.json.ok === true, '2ª ok=' + segunda.json.ok);
      assert(segunda.json.skipped === 'throttled', '2ª skipped=' + segunda.json.skipped);
      assert(calls.length === salientesAntes, 'la 2ª consultó GitHub: ' + (calls.length - salientesAntes) + ' llamada(s)');
    } finally {
      usarCaches(null);
    }
  });

  // ============================================================
  // 12) Sin Cache API (tests en Node) → fail-open y procede
  // ============================================================
  console.log('[Caso 12] sin caches (undefined) → el throttle se salta (fail-open)');
  await caso('procede igualmente aunque no haya Cache API', async () => {
    usarCaches(null);
    assert(typeof globalThis.caches === 'undefined', 'caches definido: ' + typeof globalThis.caches);
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 10, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 200, 'status=' + res.status);
    assert(json.dispatched === true, 'dispatched=' + json.dispatched);
    assert(llamadasA(DISPATCH_URL).length === 1, 'dispatches=' + llamadasA(DISPATCH_URL).length);
  });

  // ============================================================
  // 13) El token nunca sale en una respuesta
  // ============================================================
  console.log('[Caso 13] el token no aparece en ninguna respuesta');
  await caso('ningún cuerpo devuelto contiene el GH_TOKEN', async () => {
    assert(responsesSeen.length >= 12, 'respuestas registradas=' + responsesSeen.length);
    const fugas = responsesSeen.filter(function (body) { return body.indexOf(TOKEN) >= 0; });
    assert(fugas.length === 0, 'el token aparece en ' + fugas.length + ' respuesta(s)');
  });

  // ============================================================
  // 14) cache.put rechaza → fail-open y el dispatch sigue
  // ============================================================
  console.log('[Caso 14] cache.put lanza → /refresh no falla (fail-open)');
  await caso('responde 200 con dispatched y la excepción del throttle no se propaga', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 11, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    usarCaches({
      default: {
        match: async function () { return undefined; },
        put: async function () { throw new Error('QuotaExceededError'); },
      },
    });
    try {
      const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
      assert(res.status === 200, 'status=' + res.status);
      assert(json.ok === true, 'ok=' + json.ok);
      assert(json.dispatched === true || json.skipped === 'en curso',
        'ni dispatched ni skipped: ' + JSON.stringify(json));
      assert(llamadasA(DISPATCH_URL).length === 1,
        'dispatches=' + llamadasA(DISPATCH_URL).length);
    } finally {
      usarCaches(null);
    }
  });

  // ============================================================
  // 15) cache.match rechaza → fail-open y el dispatch sigue
  // ============================================================
  console.log('[Caso 15] cache.match lanza → /refresh no falla (fail-open)');
  await caso('responde 200 con dispatched aunque match rechace', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 12, status: 'completed' }] }),
      },
      { match: function (u) { return u === DISPATCH_URL; }, reply: reply('', { status: 204 }) },
    ]);
    usarCaches({
      default: {
        match: async function () { throw new Error('cache match failed'); },
        put: async function () { throw new Error('no debería llamarse: match ya falló'); },
      },
    });
    try {
      const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
      assert(res.status === 200, 'status=' + res.status);
      assert(json.ok === true, 'ok=' + json.ok);
      assert(json.dispatched === true || json.skipped === 'en curso',
        'ni dispatched ni skipped: ' + JSON.stringify(json));
      assert(llamadasA(DISPATCH_URL).length === 1,
        'dispatches=' + llamadasA(DISPATCH_URL).length);
    } finally {
      usarCaches(null);
    }
  });

  // ============================================================
  // 16) GitHub responde 401 en el dispatch → 502 token_expired
  // ============================================================
  console.log('[Caso 16] dispatch con 401 de GitHub → 502 token_expired');
  await caso('responde 502 con error token_expired y mensaje accionable', async () => {
    stubFetch([
      {
        match: function (u) { return u === RUNS_URL; },
        reply: reply({ workflow_runs: [{ id: 13, status: 'completed' }] }),
      },
      {
        match: function (u) { return u === DISPATCH_URL; },
        reply: reply({ message: 'Bad credentials' }, { status: 401 }),
      },
    ]);
    const { res, json } = await pedir('/refresh', { method: 'POST', headers: { Origin: ORIGIN_PROD } });
    assert(res.status === 502, 'status=' + res.status);
    assert(json.ok === false, 'ok=' + json.ok);
    assert(json.error === 'token_expired', 'error=' + json.error);
    assert(/Renová el PAT/.test(json.message || ''), 'message=' + json.message);
    assert(json.status === 401, 'status de GitHub=' + json.status);
    assert(llamadasA(DISPATCH_URL).length === 1, 'dispatches=' + llamadasA(DISPATCH_URL).length);
  });
}

main().then(function () {
  finalizar();
}).catch(function (e) {
  console.log('  ✗ error fatal: ' + (e && e.message));
  console.log(e && e.stack ? e.stack : '');
  failed++;
  finalizar();
});

function finalizar() {
  const total = passed + failed;
  console.log('');
  console.log('===== RESULTADO: ' + passed + '/' + total + ' OK =====');
  process.exit(failed ? 1 : 0);
}
