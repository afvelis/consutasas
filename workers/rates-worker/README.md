# rates-worker (scaffold)

Scaffold de Cloudflare Worker para `consutasas-rates` (v0.1.0).
**No es producción de tasas**: no calcula tasas, solo sirve el snapshot que publica el bot. `GET /rates.json` es un proxy de lectura del snapshot publicado en la rama `data`, y `/refresh` dispara el workflow que lo publica. Las peticiones de `/debug/sources` hacen fetch a 4 URLs fijas externas (BCV, dolarapi, frankfurter) con fines de diagnóstico, sin usar esos datos como fuente productiva.

Motivo del proxy: el navegador no puede saltarse el CDN de `raw.githubusercontent.com` (hasta 5 min de bytes atrasados); el Worker lee con `Cache-Control: no-store` y responde igual, así la app ve el snapshot vigente.

## Endpoints

- `GET /health` → `{ok:true, service:'consutasas-rates', version:'0.1.0', now:<ISO>}`
- `GET /rates.json` → proxy de lectura del snapshot. Primero `GET https://api.github.com/repos/afvelis/consutasas/contents/rates.json?ref=data` con `Accept: application/vnd.github.raw` (contenido crudo, sin base64) y `Authorization: Bearer <GH_TOKEN>` si el secret existe; si esa lectura falla (sin token, 4xx/5xx, red o timeout de 10 s) reintenta `https://raw.githubusercontent.com/afvelis/consutasas/data/rates.json` sin caché. Devuelve el cuerpo tal cual con `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store` y `X-Consutasas-Source: github-contents|raw-fallback`; si ambos orígenes fallan responde 503 `{ok:false, error:'rates_unavailable'}`. Nunca refleja el token.
- `GET /debug/sources` → diagnóstico de las 4 fuentes fijas (`bcv`, `dolarapi-dolares`, `dolarapi-euros`, `frankfurter-eur-usd`), con `ok`, `status`, `ms`, `preview` (primeros 300 chars) y error por cada una. Timeout de 8s por fuente (incluye la lectura del body). No expone secretos ni URLs controladas por el usuario.
- `GET /debug/p2p` → diagnóstico de 4 pruebas fijas P2P en VES (`binance-buy`, `binance-sell`, `bybit-buy`, `bybit-sell`), mismas métricas y timeout de 8s que `/debug/sources`. Payloads cablados desde `scripts/build_rates.py` (Binance: POST JSON `tradeType` BUY/SELL; Bybit: POST form-urlencoded `side` "1"/"0", page 1, rows/size 20). Sin parámetros de usuario.
- `GET /debug/gh` → diagnóstico de alcanzabilidad de `api.github.com` desde el Worker, con 2 pruebas fijas: `gh-repo` (`GET https://api.github.com/repos/afvelis/consutasas`, esperado 200) y `gh-dispatch-probe` (`POST .../actions/workflows/rates.yml/dispatches` **sin token**, esperado 401). Mismas métricas y timeout de 8s que `/debug/sources`. No usa secretos.
- `POST /refresh` → dispara `workflow_dispatch` del workflow `rates.yml` (ref `main`) en `afvelis/consutasas` y responde `{ok:true, dispatched:true, status:204}` si GitHub acepta el dispatch, o `{ok:false, status:<n>, error:<texto>}` si falla (sin status de GitHub — red/timeout — responde 502). Si GitHub responde **401** (PAT vencido o revocado) responde **502** `{ok:false, status:401, error:'token_expired', message:'El token GH_TOKEN de GitHub expiró o es inválido. Renová el PAT y actualizá el secret GH_TOKEN del Worker.'}`; ver [Renovación del GH_TOKEN](#renovación-del-ghtoken-caduca-a-los-90-días). **Dedupe**: antes consulta `runs?per_page=1`; si el último run está en `queued`, `in_progress`, `requested`, `waiting` o `pending` no dispara y responde `{ok:true, skipped:'en curso', run_status:<status>, run_id:<id>}` (200), porque ese run ya publica el ciclo que se espera. **Requiere el secret `GH_TOKEN`** en el Worker: un fine-grained PAT con permiso `Actions: write` sobre el repo `afvelis/consutasas`. Sin el secret responde 500 `{ok:false, error:'missing_secret', ...}`. Antes de consultar GitHub aplica dos defensas (ver [Defensas de `/refresh`](#defensas-de-refresh)).
- `OPTIONS *` → 204 (CORS preflight, permite `GET, POST`)
- Cualquier otra ruta → 404 JSON

Todos los responses incluyen `Access-Control-Allow-Origin: *`, `Cache-Control: no-store` y content-type JSON.

## Defensas de `/refresh`

Dos defensas baratas, **sin secretos en el navegador** y sin KV (por tanto sin coste de writes):

1. **Allowlist de `Origin`/`Referer`.** El POST solo se atiende si `Origin` (o, en su defecto, `Referer`) es exactamente uno de:
   - `https://afvelis.github.io` (app publicada)
   - `http://localhost:8080` y `http://127.0.0.1:8080` (desarrollo local)

   Si el header falta o no coincide se responde `403 {ok:false, error:'forbidden_origin'}` **antes** de consultar GitHub. Del `Referer` se compara solo el origen (esquema+host+puerto), no el path.
2. **Throttle por IP con la Cache API.** Clave `rl:refresh:<CF-Connecting-IP>` (materializada como URL interna `https://consutasas-rates.internal/rl/refresh/<IP>` porque la Cache API exige una URL) en `caches.default`: si ya existe, se responde `200 {ok:true, skipped:'throttled'}` y no se consulta GitHub; si no, se guarda con `Cache-Control: max-age=30` y se procede. `CF-Connecting-IP` ausente se trata como `'unknown'`. Si la Cache API no está disponible (tests en Node), el throttle se salta (**fail-open**): quedarse sin throttle es preferible a bloquear el refresco por un detalle del runtime.

**Límites (esto es disuasión, no autenticación):**

- Cualquier cliente que no sea un navegador puede falsificar `Origin`/`Referer` con un `curl`. El objetivo es evitar abuso casual y bucles de clics, no impedir el acceso decidido.
- La Cache API es por centro de datos: el throttle no es global, y las entradas pueden desalojarse antes de los 30 s (worst case: algún refresco extra).
- El dedupe de runs activos sigue siendo la defensa principal contra ciclos duplicados; estas dos se suman a él, no lo sustituyen.

Para cerrar el endpoint de verdad haría falta autenticación real (p.ej. un token de un proxy propio que firme la app), que hoy no existe por diseño: no hay secretos en el navegador.

## Deploy opción A — desde el Dashboard (sin tools)

> Preferido: **despliegue por CI** (`.github/workflows/worker-deploy.yml` en la raíz del repo). Copiar/pegar en el dashboard es solo el plan B cuando faltan los secrets del workflow, y es la vía por la que repo y producción se desincronizan.

1. Entra al dashboard de Cloudflare → **Workers & Pages**.
2. **Create** → **Worker** (Hello World).
3. Ponle el nombre `consutasas-rates-test` (o el que prefieras para pruebas) y **Deploy**.
4. **Edit code**: borra el código de ejemplo y pega el contenido de [`src/index.js`](./src/index.js).
5. **Deploy** de nuevo.
6. URL de prueba: `https://<tu-subdominio>.workers.dev/health` y `/rates.json`.

## Deploy opción B — con Wrangler (CLI)

Requiere Node 18+ y wrangler (`npx wrangler` funciona sin instalar nada global):

```bash
cd workers/rates-worker
npx wrangler login        # abre el navegador para autenticar tu cuenta
npx wrangler deploy       # usa wrangler.toml: name, main, compatibility_date, workers_dev
```

Tras el deploy, wrangler imprime la URL `https://consutasas-rates-test.<tu-subdominio>.workers.dev`.
Prueba:

```bash
curl -s https://consutasas-rates-test.<tu-subdominio>.workers.dev/health
curl -s https://consutasas-rates-test.<tu-subdominio>.workers.dev/rates.json
```

## Renovación del GH_TOKEN (caduca a los 90 días)

Los fine-grained PAT de GitHub **caducan a los 90 días** (o antes si se revocan). Cuando eso pasa, `POST /refresh` deja de poder disparar el workflow y responde:

```json
{ "ok": false, "status": 401, "error": "token_expired", "message": "El token GH_TOKEN de GitHub expiró o es inválido. Renová el PAT y actualizá el secret GH_TOKEN del Worker." }
```

con HTTP 502 (el fallo es del Worker contra GitHub, no del cliente). El snapshot publicado (`GET /rates.json`) sigue sirviéndose: solo se rompe el disparo manual.

Cómo renovarlo:

1. GitHub → **Settings → Developer settings → Fine-grained personal access tokens** → el PAT del Worker → **Regenerate token** (o crea uno nuevo con `Actions: write` sobre `afvelis/consutasas` y fecha de caducidad lo más lejana posible).
2. Actualiza el secret del Worker: `cd workers/rates-worker && npx wrangler secret put GH_TOKEN` (o dashboard → Worker → **Settings → Variables and Secrets**).
3. No hace falta redeploy: el secret queda disponible en la siguiente petición. Comprueba con `curl -X POST -H 'Origin: https://afvelis.github.io' https://<worker>/refresh` → `{ok:true, dispatched:true, ...}`.
4. Nunca pegues el PAT en chats, issues o PRs.

## Seguridad

⚠️ **Nunca pegues API tokens ni secretos en chats, issues o PRs.** Si usas `CLOUDFLARE_API_TOKEN` localmente, mantenlo en tu entorno y revoca cualquier token expuesto de inmediato.

`/refresh` necesita el secret `GH_TOKEN` (fine-grained PAT con permiso `Actions: write` sobre `afvelis/consutasas`), configurado con `wrangler secret put GH_TOKEN` o en el dashboard del Worker (**Settings → Variables and Secrets**). Ese token **nunca** se commitea, ni se pega en el código, ni se sirve al navegador: el Worker lo lee de `env.GH_TOKEN`, lo usa solo en la cabecera `Authorization` hacia GitHub y no lo incluye en ninguna respuesta ni en logs.

Motivo del interruptor: Cloudflare Workers no alcanza Binance (403 WAF) ni BCV (526 SSL), pero sí `dolarapi`/`frankfurter`/`api.github.com`; el build real de tasas corre en GitHub Actions, que sí alcanza las fuentes.

Este worker **no calcula tasas**: sirve (`/rates.json`) y dispara (`/refresh`) el snapshot que publica el workflow de GitHub Actions; sus otras conexiones externas son diagnósticas vía `/debug/sources`, `/debug/p2p` y `/debug/gh` (URLs fijas calcadas de `scripts/build_rates.py` y de `api.github.com`), sin integrar esas respuestas como datos productivos, y sin estar conectado a KV ni cron.

Test local (sin red, `fetch` stubbeado): `node workers/rates-worker/test/worker-tests.js`.
