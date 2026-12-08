/**
 * Test standalone del Worker rates: `GET /rates.json` (proxy de lectura) y
 * `POST /refresh` (dedupe del disparo).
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

/** Token de mentira con prefijo realista: se busca en TODAS las respuestas (Caso 7). */
const TOKEN = 'ghp_test_token_no_debe_salir';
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
async function pedir(path, { method = 'GET', env = { GH_TOKEN: TOKEN } } = {}) {
  const request = new Request(WORKER_BASE + path, { method });
  const res = await worker.fetch(request, env, {});
  const text = await res.text();
  responsesSeen.push(text);
  return { res, text, json: text ? JSON.parse(text) : null };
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
    const { res, json } = await pedir('/refresh', { method: 'POST' });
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
    const { res, json } = await pedir('/refresh', { method: 'POST' });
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
    const { res, json } = await pedir('/refresh', { method: 'POST', env: {} });
    assert(res.status === 500, 'status=' + res.status);
    assert(json.ok === false, 'ok=' + json.ok);
    assert(json.error === 'missing_secret', 'error=' + json.error);
    assert(calls.length === 0, 'peticiones salientes sin token=' + calls.length);
  });

  // ============================================================
  // 7) El token nunca sale en una respuesta
  // ============================================================
  console.log('[Caso 7] el token no aparece en ninguna respuesta');
  await caso('ningún cuerpo devuelto contiene el GH_TOKEN', async () => {
    assert(responsesSeen.length >= 6, 'respuestas registradas=' + responsesSeen.length);
    const fugas = responsesSeen.filter(function (body) { return body.indexOf(TOKEN) >= 0; });
    assert(fugas.length === 0, 'el token aparece en ' + fugas.length + ' respuesta(s)');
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
