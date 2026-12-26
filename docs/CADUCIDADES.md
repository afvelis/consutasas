# Caducidades y tokens — ConsuTasas

> **Regla de diseño:** el libro (D1 `consutasas-ledger` + Worker `consutasas-sync` + la copia
> local/cola offline del dispositivo) **no depende de tokens caducables**. Los tokens con
> vencimiento o revocables son solo de automatización (refresco de tasas y deploy); si vencen o se
> revocan, el libro y la app siguen funcionando. Nunca pegues un token en un chat, issue, PR ni en
> la documentación: este documento solo describe dónde viven y cómo se renuevan.

| Credencial | Tipo / servicio | Caducidad | Dónde vive / permisos | Qué se rompe si vence o se revoca | Cómo renovarlo |
|---|---|---|---|---|---|
| `consutasas-worker-refresh` | GitHub **fine-grained PAT** (el token de refresco de tasas) | **90 días** · vence **2027-03-07** · política de GitHub: un fine-grained PAT no puede quedar «no expiration» | Secret **`GH_TOKEN`** del Worker **`consutasas-rates-test`** (Cloudflare → Workers & Pages → `consutasas-rates-test` → Settings → Variables and Secrets). Permisos: repo `afvelis/consutasas`, **Actions: Read and write** | Solo el **botón de refresco de tasas / Forzar bot** (`POST /refresh` del Worker de tasas): el Worker responde `error: 'token_expired'` y la app abre el **modal guiado** «El token de tasas necesita renovarse». Las tasas siguen llegando por el **cron** (`rates.yml`) y por el fallback de lectura; el libro, las cuentas, el histórico y la sincronización con D1 **no se afectan** | 1) GitHub → Settings → Developer settings → Fine-grained tokens → **New token** con acceso a `afvelis/consutasas` y permiso **Actions: Read and write**. 2) Copiar el token. 3) Cloudflare → Workers & Pages → `consutasas-rates-test` → Settings → Variables and Secrets → editar el secret **`GH_TOKEN`** → pegar. 4) En la app, pulsar **«Ya lo actualicé, reintentar»** en el modal guiado |
| `consutasas-worker-deploy` | **Cloudflare API token** para desplegar Workers | **No expiration** | Secrets de GitHub Actions: `CLOUDFLARE_API_TOKEN` (y `CLOUDFLARE_ACCOUNT_ID`). Permisos: Workers Scripts: Edit, **D1: Edit**, Account Settings: Read (los que usa `wrangler deploy`) | Solo el **deploy automático** de `.github/workflows/worker-deploy.yml`: el workflow avisa `Falta el secret CLOUDFLARE_API_TOKEN` y no despliega. Los Workers ya publicados y la base D1 siguen sirviendo; también se puede desplegar a mano con `wrangler` o desde el dashboard | Cloudflare → My Profile → API Tokens → Create Token con los mismos permisos (incluido **D1: Edit**) → actualizar el secret `CLOUDFLARE_API_TOKEN` en GitHub → probar con `workflow_dispatch` de `worker-deploy.yml` |
| `SYNC_TOKEN` | Secret estático largo del Worker **`consutasas-sync`** | **No expira** (secreto aleatorio; rotarlo es una decisión manual) | Secret del Worker: `cd workers/sync-worker && npx wrangler secret put SYNC_TOKEN` (también se puede cargar en Cloudflare → Workers & Pages → `consutasas-sync` → Settings → Variables and Secrets). Cada dispositivo guarda una copia en `localStorage['ct_sync_token']` | Si se cambia/borra, los dispositivos con el token viejo reciben **401 `unauthorized`** y ven el modal «Token de sincronización inválido»; el libro en D1 **no se pierde**. Deja de poder empujarse/leerse la nube hasta re-vincular con el token nuevo | Generar uno nuevo localmente (p. ej. `openssl rand -hex 32` o en la consola) y cargarlo con `npx wrangler secret put SYNC_TOKEN` en `workers/sync-worker` (y redesplegar si hace falta). Después pegar el token nuevo en cada dispositivo: modal **Nube → campo Token → Guardar token**, o abrir la app con `#sync=<token>` (se guarda y se limpia del hash). Si se filtró, rotarlo de inmediato |
| Token de acceso de cada dispositivo | Copia local del `SYNC_TOKEN` | **No expira** en el dispositivo; se borra al desvincular o reiniciar el libro | `localStorage['ct_sync_token']` del navegador (el `#sync=<token>` de la URL se guarda y se limpia con `history.replaceState`). No se muestra en la UI ni se imprime | Si perdés el dispositivo o querés cortar su acceso: **Nube → Desvincular este dispositivo** (borra el token y la cola/estado de sync de ese dispositivo; el libro local queda y la nube conserva su copia). También **Reiniciar libro** desvincula el dispositivo. Para cortar todos a la vez, rotar `SYNC_TOKEN` | Re-vincular con el token vigente (campo del modal Nube o `#sync=<token>`). Para limpiar a mano: DevTools → Application → Local Storage → borrar `ct_sync_token` (y opcionalmente `ct_sync_state`, `ct_sync_queue`, `ct_sync_meta_dirty`) |

## Aviso in-app de `token_expired`

Cuando el Worker de tasas responde `error: 'token_expired'` (PAT de GitHub vencido o revocado), la
app abre el modal propio **«El token de tasas necesita renovarse»** con el paso a paso (GitHub →
Fine-grained tokens → `afvelis/consutasas` con `Actions: Read and write`; copiar el token;
Cloudflare → `consutasas-rates-test` → Variables and Secrets → editar `GH_TOKEN`; pegar) y el botón
**«Ya lo actualicé, reintentar»**, que reintenta el refresh. El resto de errores del bot mantienen su
aviso habitual. Mientras tanto, el libro local, la sincronización con D1 y las tasas ya publicadas
siguen operativos.

## Por qué el libro no depende de tokens caducables

- La sincronización usa **`SYNC_TOKEN`** (secreto estático, sin vencimiento) sobre HTTPS con
  `Authorization: Bearer`; no hay OAuth ni tokens que expiren solos.
- La base **D1 `consutasas-ledger`** es la copia remota del libro; el cliente mantiene una cola
  offline (`ct_sync_queue`) y reconstruye desde la nube cuando vuelve la red.
- El PAT de GitHub (`consutasas-worker-refresh`) solo dispara el refresco manual del bot de tasas;
  el cron publica `rates.json` igual y la app cae a la última copia/`raw` si hace falta.
- El token de Cloudflare (`consutasas-worker-deploy`) solo permite el deploy automático por CI; no
  participa del tráfico de la app ni del Worker en ejecución.
