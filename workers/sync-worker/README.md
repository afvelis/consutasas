# sync-worker (consutasas-sync)

Worker de sincronización multi-dispositivo del libro ConsuTasas (v1.0.0). Sin dependencias: ESM +
D1 (`env.DB`) + `crypto.subtle`. **No** toca `rates.json` ni las tasas: solo mueve el libro
(settings/cuentas/periodos + movimientos encadenados) entre dispositivos y la nube.

## Modelo

La nube guarda dos cosas con reglas de escritura distintas:

1. **`movements` — libro append-only.** El dispositivo **no** elige `seq` ni `hash`: manda el
   movimiento "crudo" (`date/type/in/out/note/meta`) y el Worker lee el head, toma
   `seq = head.seq + 1`, encadena `prevHash` y calcula
   `hash = sha256Hex(canonicalJson({seq,date,type,in,out,note,meta,prevHash}))` con el **mismo**
   `canonicalJson` y SHA-256 que `webapp/assets/engine.js` (`id` no entra en el hash; el registro
   guardado es `{...campos, prevHash, hash, id:'mv-<seq>'}`). El test cruzado
   (`test/worker-tests.js`) compara ambas implementaciones con ≥40 fixtures: si divergen, la cadena
   del cliente deja de verificar al instante.
   - **Idempotencia por `client_id`:** reintentar el mismo POST (mismo `clientId`) devuelve
     `duplicate:true` con el movimiento ya guardado y no hace crecer el libro.
   - **Concurrencia:** el `INSERT` es `ON CONFLICT(seq) DO NOTHING`; si dos dispositivos pelean por
     el mismo `seq`, el que pierde relee el head y reintenta (máx. 5). Se prefiere `409 busy` a
     reutilizar un `seq` con el hash equivocado.
   - **Reversas:** `meta.reversalOf` (o `meta.case.reversalOf`) debe apuntar a un `seq` existente y
     solo puede haber una reversa por movimiento; `reversalOf: null` (legacy) se acepta. El
     `SELECT` de duplicado se repite **dentro del bucle de reintento de `seq`, justo antes del
     `INSERT`** (además del pre-chequeo), pero no hay índice único sobre `reversalOf`: si dos
     dispositivos crean la misma reversa en la misma ventana entre ese `SELECT` y el `INSERT`,
     ambos pueden pasar. Esa **ventana residual** se detecta después: `chainError` (bootstrap y
     export) rechaza un libro con dos reversas del mismo `seq` → `400 invalid_chain` al bootstrapear
     y `manifest.chainOk:false` al exportar. Cerrarla del todo pediría un índice único parcial
     sobre `json_extract(payload,'$.meta.reversalOf')` (migración aparte; el Worker no migra).
   - **Periodos cerrados:** si `meta.periods['YYYY-MM'].closedAt` existe, no se aceptan movimientos
     de ese mes.
   - **Validaciones espejo de `appendMovement`:** fecha de **calendario real** (`isValidDate` del
     motor: rechaza `2026-13-45` y `2026-02-31`), reglas por tipo (`withdrawal` solo con `out`,
     `contribution` solo con `in`, `opening` con `in` y sin `out`, nunca sin `in` ni `out`) y
     `in`/`out` normalizados como `_assertEntry` (`amount` número > 0, `currency` de las monedas del
     motor, cuenta existente en `meta.accounts` que opere esa moneda, `rateAt` numérico o `null`, sin
     claves extra). Esa normalización es la que hace que el hash del Worker coincida con el que
     calcularía el motor para el mismo movimiento.

2. **`meta_doc` + `meta_history` — documento con `rev` monótono.** `settings/accounts/periods` se
   guarda como un único documento con compare-and-swap sobre `baseRev`: el que llega tarde recibe
   `409 rev_conflict` con el `current` vigente y fusiona en el cliente. Cada escritura deja una
   copia en `meta_history` y se poda a las **últimas 50 revisiones**.
   - **El CAS es real, no check-then-act:** el `DO UPDATE` lleva `WHERE meta_doc.rev = <baseRev>`, y
     el INSERT del historial solo aplica si `meta_doc` quedó en esa rev. Si dos dispositivos mandan
     el mismo `baseRev` a la vez, uno actualiza y el otro no toca nada (el batch choca con
     `UNIQUE(meta_history.rev)` y se revierte, o el upsert reporta 0 filas); en ambos casos se relee
     `meta_doc` y se responde `409 rev_conflict` con el `current` real. Si la rev no cambió, es un
     fallo de D1 de verdad → `500 internal_error`.

El **bootstrap** (`POST /ledger/bootstrap`) es el único camino para subir un libro ya existente:
solo se permite mientras no haya `meta_doc`, valida la cadena completa antes de escribir (mismo
criterio que `CTEngine.importState`, más el chequeo de tipos y duplicados de `reversalOf`) y carga
meta en `rev = 1`. El `DELETE` inicial y **cada `INSERT` van condicionados a
`NOT EXISTS (SELECT 1 FROM meta_doc WHERE id = 1)`**: si dos dispositivos bootstrapean a la vez, el
que llega tarde no borra ni mezcla nada (sus `INSERT` afectan 0 filas → `409 already_initialized`) y
el libro del ganador queda intacto. El **export** (`GET /ledger/export`) devuelve el JSON
`consutasas/v2` con `integrity` y `manifest`, que `CTEngine.importState` acepta sin cambios.

### Esquema D1 (ya existe; el Worker no migra)

El esquema está copiado en [`schema.sql`](./schema.sql) (referencia y para levantar una base nueva a
mano). **El Worker no crea ni migra tablas**: no ejecuta DDL; si falta una tabla o un índice, las
consultas fallan con `500 internal_error`.

```sql
CREATE TABLE meta_doc (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE meta_history (rev INTEGER PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE movements (seq INTEGER PRIMARY KEY, hash TEXT NOT NULL, client_id TEXT, payload TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX idx_movements_hash ON movements(hash);
CREATE UNIQUE INDEX idx_movements_client_id ON movements(client_id) WHERE client_id IS NOT NULL;
```

`payload` guarda el JSON tal cual (movimiento completo en `movements`; `{settings,accounts,periods}`
en `meta_doc`/`meta_history`). `client_id` es `NULL` en los movimientos del bootstrap.

## Endpoints

Todos devuelven JSON con `ok` booleano; los errores traen `{ok:false, error:'<código>', message}`
(`message` en español). Respuestas compactas y `Cache-Control: no-store`.

- `GET /health` → `{ok:true, service:'consutasas-sync', version:'1.0.0', now:<ISO>}`. Sin auth y sin
  datos del libro.
- `GET /ledger?since=<int≥0>&metaSince=<int≥0>` → `{ok:true, head:{seq,hash}, rev, movements, hasMore, nextSince, meta}`.
  `head` es el último movimiento (`{seq:0,hash:'GENESIS'}` si el libro está vacío); `movements` son
  los de `seq > since` en orden ASC, máximo **500** por página (`hasMore`/`nextSince` para seguir);
  `meta` es `{rev, payload}` solo si `rev > metaSince` (si no, `null`). `since`/`metaSince` por
  defecto `0`; algo que no sea entero ≥ 0 → `400 invalid_query`.
- `POST /ledger/movement` → alta. Cuerpo `{clientId, movement}`:
  `clientId` string de 8..80 chars `[A-Za-z0-9_-]`; `movement` con `type` en
  `operation|transfer|withdrawal|contribution|exchange|legacy|opening`, `date` fecha real
  `YYYY-MM-DD` o `null` (null solo en `legacy`), `in`/`out` objeto o ausentes/null, `note` string o
  ausente, `meta` objeto o ausente; `in`/`out` y el tipo se validan con las reglas de
  `appendMovement` (ver [Modelo](#modelo)). Cualquier `seq`, `hash`, `prevHash` o `id` que venga en
  `movement` se descarta: los asigna el servidor. Respuesta `{ok:true, duplicate:false, movement}`
  (o `duplicate:true` con el existente).
- `PUT /ledger/meta` → cuerpo `{baseRev, payload:{settings,accounts,periods}}`. Valida la forma de
  `payload` igual que `importState` (`accounts` no vacío, ids únicos, `name` no vacío, `currency` en
  las monedas del motor; `periods` con claves `YYYY-MM` y valores objeto). Respuesta
  `{ok:true, rev, updatedAt}`. Carrera con otro dispositivo → `409 rev_conflict` con `current`.
- `POST /ledger/bootstrap` → cuerpo `{payload, movements}`. Solo mientras no exista `meta_doc`
  (si existe → `409 already_initialized`). Respuesta `{ok:true, seq:<n movimientos>, rev:1}`.
- `GET /ledger/export` → `{format:'consutasas/v2', version, exportedAt, settings, accounts, movements, periods, integrity:{algo:'sha256', value}, manifest:{engine, version, generatedAt, counts:{accounts,movements,periods}, chainOk, chainHead, periodsClosed, liabilitiesAccrued}}`.
  `version` (y `manifest.version`) es siempre la constante del motor (`2.0.0`), igual que
  `CTEngine.exportState`: el `settings.version` que traiga el libro se preserva dentro de `settings`
  pero no se estampa. `manifest.chainOk` se re-verifica en cada llamada y es `false` si la cadena no
  verifica o si hay reversas duplicadas.
  El `manifest` tiene la **misma forma y los mismos valores que `CTEngine.manifest()`**: `periodsClosed`
  es el array de claves de periodo con `closedAt`, `counts.periods` su largo, `liabilitiesAccrued`
  `{diezmo, tercero}` sumados de `meta.case.raw` de las operaciones, y `chainHead` es `null` con el
  libro vacío. Requiere `meta_doc`.
  _Nota de coste:_ este endpoint **no pagina** (devuelve el libro entero) y **re-verifica la cadena**
  completa en cada llamada (SHA-256 de cada movimiento, en serie). Aceptable con libros chicos; con
  miles de movimientos conviene vigilar tiempo/cuota y, si hace falta, paginar y/o cachear el chequeo.
- `OPTIONS *` → 204 (preflight CORS).
- Cualquier otra ruta → `404 {ok:false, error:'not_found'}`.

### Códigos de error

| HTTP | `error` | Cuándo |
|------|---------|--------|
| 400 | `invalid_query` | `since`/`metaSince` no son enteros ≥ 0 |
| 400 | `invalid_json` | el cuerpo no es JSON válido |
| 400 | `invalid_movement` | `clientId` o `movement` no cumplen el contrato |
| 400 | `invalid_reversal` | `reversalOf` no es `null` ni un entero ≥ 1 existente en el libro |
| 400 | `invalid_meta` | forma de `payload`/`baseRev` inválida |
| 400 | `invalid_chain` | la cadena del bootstrap no verifica (seq, prevHash, hash, `reversalOf` con tipo inválido o reversa duplicada) |
| 401 | `unauthorized` | falta `Authorization: Bearer <token>` o no coincide |
| 404 | `not_found` | ruta o método desconocido |
| 409 | `meta_required` | POST de movimiento o export sin `meta_doc` |
| 409 | `period_closed` | el mes del movimiento tiene `closedAt` (`period:'YYYY-MM'`) |
| 409 | `reversal_exists` | ya hay una reversa de ese `seq` (`reversalOf`, `seq` existente) |
| 409 | `rev_conflict` | `baseRev` no es la `rev` vigente (`current:{rev, payload}`) |
| 409 | `already_initialized` | bootstrap con `meta_doc` ya existente (libro inicializado) |
| 409 | `busy` | no se pudo reservar `seq` tras 5 reintentos |
| 413 | `payload_too_large` | cuerpo > 256 KB |
| 500 | `missing_secret` | falta el secret `SYNC_TOKEN` en el Worker |
| 500 | `internal_error` | fallo inesperado (D1, bug) |

## Auth y CORS

- **`SYNC_TOKEN` es obligatorio** (secret del Worker, `wrangler secret put SYNC_TOKEN`). Se compara en
  **tiempo constante** contra `Authorization: Bearer <token>`. Sin secret configurado se responde
  `500 missing_secret`; token ausente o inválido → `401 unauthorized`. Todos los endpoints exigen auth
  **excepto** `GET /health` y `OPTIONS`. El token nunca se devuelve ni se registra en el cuerpo.
- **CORS** se abre solo para `https://afvelis.github.io` y para desarrollo local
  (`http://localhost:<puerto>` y `http://127.0.0.1:<puerto>`, cualquier puerto). Se refleja el origen
  exacto en `Access-Control-Allow-Origin`, con `Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS`,
  `Access-Control-Allow-Headers: Authorization, Content-Type`, `Vary: Origin` y `Cache-Control: no-store`.
  Un origen no listado recibe la respuesta normal pero sin `Access-Control-Allow-Origin` (el navegador
  la bloquea; el gate real es el token).

## Límites

- Cuerpo máximo: **256 KB** por petición (413 si se pasa).
- Página de `GET /ledger`: **500** movimientos; `hasMore`/`nextSince` para pedir la siguiente.
- Reintentos de asignación de `seq`: **5** (luego `409 busy`, el cliente reintenta).
- Historial de meta: **50** revisiones (las anteriores se podan).
- Bootstrap: los movimientos van en **tandas de 50** statements por `db.batch` (un bootstrap grande
  son varios batches, no uno gigante) y `meta_doc` + `meta_history` se escriben **al final**, en su
  propio batch. La cadena se valida completo antes de escribir el primero.
  - **Es recuperable:** la única marca de "libro inicializado" es `meta_doc` (POST/PUT lo exigen),
    así que una base con movimientos y sin `meta_doc` solo puede ser un bootstrap que falló a medias.
    El reintento **borra `movements`** antes de reinsertar y completa; no queda un prefijo huérfano ni
    hace falta limpiar a mano (`already_initialized` solo con `meta_doc` presente). Un `409`/`400` de
    validación no borra nada.
  - **Concurrente:** el `DELETE` y los `INSERT` condicionados a `NOT EXISTS (meta_doc)` hacen que el
    bootstrap que llega tarde no toque el libro del ganador; si algún `INSERT` afecta 0 filas se
    relee `meta_doc`: si existe → `409 already_initialized`; si no → `500 internal_error`.
  - **Re-chequeo antes de `meta_doc`:** justo antes del batch final se releen todos los movimientos
    de la base y se corren el conteo y `chainError`. Si no coinciden con lo validado (p. ej. otro
    bootstrap **grande** intercaló una tanda suya entre dos nuestras), **no se escribe `meta_doc`**:
    se responde `409 already_initialized` si `meta_doc` ya existe o `500 internal_error` si no, y la
    base queda "no inicializada" → el siguiente intento la limpia con el `DELETE` condicionado y la
    reescribe, sin quedar nunca un libro mixto marcado como inicializado. No se intenta cerrar con
    locks porque D1 no los ofrece y el bootstrap es una operación de un solo uso.
- `PUT /ledger/meta` hace `meta_doc` (con la guarda del CAS) + `meta_history` + poda en **un solo
  `db.batch`** (atómico).
- `date` e `in`/`out` se validan en el Worker con las mismas reglas que `appendMovement` (ver
  [Modelo](#modelo)); el motor sigue validando en el cliente antes de crear el movimiento.

## Tests

```bash
node --check workers/sync-worker/src/index.js
node workers/sync-worker/test/worker-tests.js    # o: cd workers/sync-worker && npm test
```

Node puro, **sin red y sin D1 real**: `env.DB` es un stub en memoria que despacha por el texto de la
SQL y hace `batch()` atómico (snapshot + rollback). Tiene **interferencias programables**
(`db.gancho(/regex SQL/, (state, args) => {...}, { despues, unaVez })`) para simular a otro
dispositivo escribiendo en medio o un fallo de D1, y así cubrir las ramas de carrera.

Cubre health, auth, CORS, límites, el test cruzado de `canonicalJson`/SHA-256 contra
`webapp/assets/engine.js`, el alta de movimientos con su cadena verificada por `verifyChain`,
idempotencia, validaciones espejo de `appendMovement` (fechas de calendario, reglas por tipo,
`in`/`out` y cuentas), periodos cerrados, reversas, carreras del POST (seq perdido → reintento;
`client_id` único → `duplicate`), `PUT /ledger/meta` con `rev_conflict`, carrera del CAS (otro
dispositivo gana la rev → 409 con `current`), `baseRev` obsoleta fuera de la ventana del historial,
fallo del batch sin cambio de rev → 500, poda del historial, bootstrap (feliz,
`already_initialized`, cadena inválida que no escribe, `reversalOf` con tipo inválido o duplicado,
restos parciales que se limpian, fallo a mitad de batch que se recupera reintentando, bootstrap
concurrente que no borra ni mezcla el libro del ganador, dos reversas de originales distintos que
sí son válidas, cadena mezclada/pisada que bloquea el `metaInsert` y deja la base recuperable),
reversa rival que aparece tras el pre-chequeo (re-chequeo del bucle → 409), `export` que pasa
`CTEngine.importState`, cuyo `manifest`
coincide con `CTEngine.manifest()` en forma y valores, que estampa siempre `ENGINE_VERSION` y que
marca `chainOk:false` ante reversas duplicadas o un hash roto.

## Deploy

Requisitos: Node 18+, `wrangler` (`npx wrangler` sirve), y la base D1 `consutasas-ledger` ya creada
(`wrangler.toml` la enlaza como `DB`). Si la base es nueva, aplicá el esquema de
[`schema.sql`](./schema.sql) a mano antes del primer uso:

```bash
cd workers/sync-worker
npx wrangler login
npx wrangler d1 execute consutasas-ledger --remote --file=schema.sql   # migración manual (el Worker no migra)
npx wrangler secret put SYNC_TOKEN   # pega un token largo y aleatorio (p.ej. `openssl rand -hex 32`)
npx wrangler deploy                  # usa wrangler.toml: name, main, compatibility_date, workers_dev
```

Ojo: `wrangler d1 execute --remote` apunta a la base **real**; la base `consutasas-ledger` ya existe
en producción, así que ese paso solo hace falta en una base nueva (el `CREATE TABLE` de una tabla
existente falla y no migra nada).

Prueba rápida (sustituye `<worker>` y `<token>`):

```bash
curl -s https://<worker>.workers.dev/health
curl -s -H "Authorization: Bearer <token>" https://<worker>.workers.dev/ledger
curl -s -X POST -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"baseRev":0,"payload":{"settings":{},"accounts":[{"id":"zelle","name":"Zelle","currency":"USD"}],"periods":{}}}' \
  https://<worker>.workers.dev/ledger/meta
```

⚠️ **Nunca pegues `SYNC_TOKEN` en chats, issues, PRs ni en el código del navegador**: el token vive
solo en el Worker y en el dispositivo que sincroniza. Si se filtra, rótalo con
`wrangler secret put SYNC_TOKEN` y actualiza los dispositivos.

> Este Worker **no** se despliega desde `.github/workflows/worker-deploy.yml` (ese workflow es del
> rates-worker); el deploy es manual con Wrangler o desde el dashboard.
