# 💱 ConsuTasas — panel de tasas y registro de operaciones

Herramienta web (uso familiar) **phone-first** que consume el snapshot `rates.json` generado por el bot del repositorio (tasa P2P de **Binance** y **Bybit** contra **BCV**, en **VES, PEN, CLP, COP y MXN**), con calculadora de remesas y registro privado de operaciones.

- `webapp/index.html` = **solo maquetado** (sin `<script>`/`<style>` inline ni `onclick`).
- Lógica en `webapp/assets/app.js` y estilos en `webapp/assets/styles.css` (vanilla, `defer`).
- Producción minificada en `webapp/dist/` → se publica en **GitHub Pages** por `.github/workflows/deploy-pages.yml` (Actions).

**🌐 En vivo:** https://afvelis.github.io/consutasas/
**📦 Datos:** `https://raw.githubusercontent.com/afvelis/consutasas/data/rates.json` (CORS `*`)

---

## 1. Arquitectura

```
webapp/
├── index.html              # maquetado (HTML + <link>/<script defer src>)
├── assets/
│   ├── styles.css          # estilos mobile-first
│   ├── engine.js           # motor contable + cadena SHA-256 (CTEngine)
│   ├── sync.js             # cliente de sincronización con la nube (CTSync)
│   ├── tasas.js            # paneles de tasas / comprobador
│   └── app.js              # lógica de UI completa (IIFE, sin dependencias)
├── dist/                   # PRODUCCIÓN (publicada en GitHub Pages vía Actions)
│   ├── index.html          # apunta a app.min.*.js y conserva engine/sync/tasas
│   └── assets/{app.min.*.js, styles.min.*.css, engine.js, sync.js, tasas.js}
├── build.sh                # regenera dist/ (npx terser + minificador CSS propio)
└── test/run-all.js         # runner de todas las suites (webapp + Workers)
workers/
├── rates-worker/           # Worker de tasas (proxy rates.json + /refresh + GH_TOKEN)
└── sync-worker/            # Worker consutasas-sync + D1 (libro: movements + meta)
```

- **Bot de tasas** (NO tocar): `.github/workflows/rates.yml` + `scripts/build_rates.py` — cada 15 min (`cron: '*/15'`; GitHub puede retrasarlo) consultan BCV/Binance/Bybit y publican `rates.json` en la rama `data`.
- **Workers**: `workers/rates-worker` sirve el snapshot y dispara el bot; `workers/sync-worker` (`consutasas-sync`) sincroniza el libro multi-dispositivo sobre **D1 `consutasas-ledger`** (ver §7 y `docs/MODELO-CONTABLE.md` §17).
- **UI** (esto): 5 pestañas con navegación inferior; fondo oscuro; entradas grandes con `inputmode="decimal"`.

## 2. Seguridad y privacidad

| Medida | Detalle |
|---|---|
| HTML básico | `index.html` sin scripts/estilos inline ni manejadores inline |
| CSP (`<meta>`) | `script-src 'self'`; `connect-src` permitido solo a `self`, `raw.githubusercontent.com`, `api.github.com`, `consutasas-rates-test.secrfinanzas.workers.dev` y `consutasas-sync.secrfinanzas.workers.dev`; `object-src`, `base-uri`, `form-action` en `none` |
| `noindex` | `<meta name="robots" content="noindex, nofollow">` |
| Sanitización | Todo lo interpolado pasa por `esc()`; importación JSON validada (monedas en lista blanca, números finitos, fechas válidas) |
| Datos personales | El libro vive en `localStorage` (`ct_settings/ct_accounts/ct_movements/ct_periods`), con export/import manual y, si el usuario vincula el dispositivo, copia/sync en **D1** (`consutasas-ledger`) mediante `consutasas-sync`. El token de sync (`SYNC_TOKEN`) se guarda solo en el dispositivo (`ct_sync_token`) y nunca está en el código; ver `docs/CADUCIDADES.md` |

La minificación no es cifrado; toda la lógica es inspeccionable por diseño y no hay secretos: las APIs del bot son públicas y sin claves.

## 3. Datos del snapshot (schema publicado)

Campos que consume la UI: `generatedAt`, `generatedAtCaracas`, `sources.{bcv,binance,bybit}` (estado/HTTP/`samples`), `pairs.{VES,PEN,CLP,COP,MXN}` (`compra`, `venta`, `spreadPct`, `mejorCompra/Venta`, `mejorSpreadPct`, `muestras`, `promediosPorPagina`, `porPlataforma`), `vesDetail`, `cross` (rutas con % de variación), `variations[]`, `purchasingPower[]`, `diagnostics`, `meta` (pages/rows/fiats), `warnings`.

- **Frescura**: verde **Reciente** < 20 min · amarillo **Aceptable** 20–59 min · rojo ≥ 60 min (**Desactualizado**), calculada con `generatedAt`.
- **Auto-refresh** cada 60 s solo si la pestaña está visible (no interrumpe el scroll), `?t=Date.now()` anti-caché.
- **Sin conexión**: usa la copia guardada (`consumo_rates`) e indica honestamente “datos guardados hace X”; nunca inventa tasas (`null` → `—`).

## 4. Pestañas

1. **Tasas**: BCV USD/EUR, P2P Binance/Bybit USD→VES con variación vs BCV (`cross`), `variations` y `purchasingPower`, tarjetas multi-par en rejilla de 2 columnas (VE/PE/CL/COP/MXN), detalle VES (totales, mejores precios, promedios P1/P2, muestras), diagnóstico y avisos del bot; botones **Actualizar** y **Forzar bot** (workflow).
2. **Cálculo**: modos **Integrado** (hacia VES), **Combinado** (desde VES), **Cruzada** (sin VES); monedas VES/PEN/COP/CLP/MXN/USD (sin pares iguales); comisión 5 % (8 % si origen COP); tasa origen = `pairs[from].compra`, destino = `pairs[to].venta`; **USD se asume 1:1 con USDT** (aviso visible). `USDT_bruto = monto/compra`, `USDT_neto = bruto×(1−comisión)`, `resultado = neto×venta`; botón **Registrar en Operaciones** precarga esa pestaña.
3. **Operaciones** (reemplaza TotalizadorRemesasV5): fecha, origen/destino, “lo que sale” + tasa, “lo que entra” + tasa, observación, casilla **Tercero (25 %)**. Cálculo exacto en USD: `costoUSD = sale/saleRate`, `netoUSD = entry/entryRate`, `plusvalia = netoUSD − costoUSD`; si es positiva: base = plusvalía, **diezmo 10 %**, tercero 25 % opcional, neto para mí = plusvalía − diezmo − tercero; si es negativa: base/diezmo/tercero = 0 y el neto para mí es la pérdida en negativo. Filtro por mes, totales separados (ganancias/pérdidas/base/diezmo/tercero/neto), eliminar, exportar CSV/JSON e importar JSON validado sin duplicar. Corrige los bugs del V5: totales desde valores crudos, tasa 0/∞ (divisiones por cero), fechas reales y persistencia por dispositivo.
4. **Comprobador**: `generatedAt` (UTC + Caracas), antigüedad, próximo run estimado (~15 min; GitHub puede retrasarlo y Pages añade su propia demora), **SHA-256** del texto crudo (Web Crypto, local), enlaces (JSON crudo, commits de `data`, workflow), estado por fuente (HTTP + muestras), `diagnostics`, `meta`/`warnings` y **Ver insumos** (cross/variations/purchasingPower/promedios prettificados).

La app consulta **únicamente** `raw.githubusercontent.com`; ni Binance, ni Bybit, ni el BCV son llamados desde el navegador.

## 5. Formato de respaldo de operaciones

```json
{
  "version": "1.0",
  "exportedAt": "2026-11-25T10:00:00Z",
  "operations": [
    {
      "fecha": "2026-11-25", "origen": "PEN", "destino": "VES",
      "sale": 25600, "saleRate": 1000, "entry": 95, "entryRate": 3.46,
      "obs": "nombre/tope/nota", "tercero": false
    }
  ]
}
```

Importación: monedas en lista blanca (`VES/PEN/COP/CLP/MXN/USD`), números finitos > 0, fechas `YYYY-MM-DD` válidas; duplicados (fecha + par + montos con ±0,01) se omiten tras confirmación.

## 6. Regenerar producción / probar

```bash
cd webapp && ./build.sh          # (desde la raíz del repo) descarga el snapshot de la rama `data` + terser + CSS min + copia engine/sync/tasas
cd webapp && node test/run-all.js  # (desde la raíz del repo) todas las suites (webapp + rates-worker + sync-worker)
node workers/sync-worker/test/worker-tests.js  # (desde la raíz del repo) solo el Worker de sincronización (D1 simulado)
python3 -m http.server 8080 --directory webapp/dist   # (desde la raíz del repo) http://localhost:8080
```

`./build.sh` descarga `rates.json` fresco de la rama `data` y lo empaqueta en `dist/data/` (si no hay red, usa `webapp/data/rates.json`). `CONSUTASAS_OFFLINE=1 ./build.sh` fuerza ese snapshot local versionado. `build.sh` copia `assets/engine.js`, `assets/sync.js` y `assets/tasas.js` tal cual a `dist/assets/` (sin minificar) y conserva sus `<script defer>` en `dist/index.html`; `app.js` y `styles.css` sí se minifican con cache-busting.

- `webapp/dist/` y `dist/` están en `.gitignore`: los regenera `build.sh` (y el CI en cada deploy). No los commitees.

## 7. Despliegue

- **GitHub Pages** con **Source = GitHub Actions** (Settings → Pages). La app vive en `https://afvelis.github.io/consutasas/`.
- `.github/workflows/deploy-pages.yml`: jobs `build` (guarda anti-fixture + `build.sh` + `upload-pages-artifact`) y `deploy` (`deploy-pages`). Se dispara con push a `main`/`feat/ledger-casos`, con `workflow_run` del bot `rates` y con `workflow_dispatch`.
- El environment `github-pages` **solo permite desplegar desde `main`**: un push a `feat/ledger-casos` construye pero no publica.
- `.github/workflows/worker-deploy.yml`: despliega **ambos** Cloudflare Workers con `wrangler@3`: `workers/rates-worker` (`consutasas-rates-test`) y `workers/sync-worker` (`consutasas-sync`). Corre antes los tests de cada worker (`node workers/rates-worker/test/worker-tests.js`, `node workers/sync-worker/test/worker-tests.js`). Se dispara en push a `main` que toque cualquiera de los dos workers (o el propio workflow) y también por `workflow_dispatch` desde cualquier rama (útil para probar el deploy de sync antes de mergear). Requiere los secrets `CLOUDFLARE_API_TOKEN` (permisos de Workers y **D1: Edit**) y `CLOUDFLARE_ACCOUNT_ID`; sin ellos avisa y no despliega (así repo y producción no se separan por copiar/pegar en el dashboard).
- **`sync-worker` (`workers/sync-worker`)**: Worker ESM sin dependencias con binding D1 `DB` → base `consutasas-ledger` (el `database_id` está en `workers/sync-worker/wrangler.toml`). El esquema de tablas está en `workers/sync-worker/schema.sql`: el Worker **no migra ni crea tablas**; en una base nueva hay que aplicar el esquema a mano con `npx wrangler d1 execute consutasas-ledger --remote --file=schema.sql` (la base de producción ya existe; no re-ejecutar DDL a ciegas). El secreto de autenticación es **`SYNC_TOKEN`**: `cd workers/sync-worker && npx wrangler secret put SYNC_TOKEN` (valor largo aleatorio, p. ej. `openssl rand -hex 32`; nunca en el repo ni en docs/chat). Ese token se pega una vez en cada dispositivo (modal **Nube** o enlace `#sync=<token>`). Endpoints: `GET /health` (sin auth), `GET /ledger?since&metaSince`, `POST /ledger/movement`, `PUT /ledger/meta`, `POST /ledger/bootstrap`, `GET /ledger/export` (todos con `Authorization: Bearer <SYNC_TOKEN>`). El Worker no calcula contabilidad: solo mueve/valida el libro; ver `docs/MODELO-CONTABLE.md` §17 y `docs/CADUCIDADES.md`.
- **CSP y `sync.js`**: `webapp/index.html` carga `engine.js → sync.js → app.js → tasas.js` y su CSP incluye `https://consutasas-sync.secrfinanzas.workers.dev` en `connect-src`; `build.sh` copia `sync.js` a `dist/assets/`. El libro del usuario **ya no depende solo de `localStorage`**: la copia local sigue siendo la fuente de trabajo (con cola offline `ct_sync_*`) y, si vincula el dispositivo, se respalda/sincroniza en D1 entre PC y teléfono; sin token la app funciona igual que siempre y no hace ninguna petición de sync.
- **main** = código fuente (`webapp/`, `README.md`) + bot (`scripts/`, `.github/`).
- La rama **`gh-pages`** es **legacy**: Pages ya no la usa. Se conserva solo como rollback manual.
- El bot publica `rates.json` en la rama **`data`**; la UI lo lee de `raw.githubusercontent.com`. `build.sh` también lo descarga para empaquetarlo en `dist/data/`, con `CONSUTASAS_OFFLINE=1` para forzar el snapshot local.

## 8. Limitaciones

- Tasas indicativas (P2P); no garantizan ejecución ni disponibilidad de anuncios.
- El workflow corre ~cada 15 min, pero las Pages de GitHub pueden tardar unos minutos en refrescar.
- Historial local, sin autenticación (URL pública por diseño — ver §2).
