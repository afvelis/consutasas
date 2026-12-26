#!/usr/bin/env bash
# ConsuTasas: genera dist/ (producción minificada) desde webapp/.
# Standalone: sirve todo con `python3 -m http.server --directory dist` (CSP
# script-src 'self', sin inline) → copia rates.json (rama `data`, con respaldo
# local) y el motor/módulo Tasas.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf dist
mkdir -p dist/assets dist/data

# JS del núcleo: minificar + ofuscar nombres internos, con cache-busting.
# Versión de terser FIJADA a propósito (no `terser` ni `terser@5`): con un rango
# npx resuelve la última versión en cada build, y un cambio de minor cambia el
# minificado → cambia JS_HASH y `dist/` deja de ser reproducible entre builds
# (y entre máquinas/CI). 5.51.4 es la versión que resolvía `terser` al fijarla;
# subirla es un cambio deliberado que también renueva el cache-busting.
npx --yes terser@5.51.4 assets/app.js -c -m -o dist/assets/app.min.js
JS_HASH=$(md5sum dist/assets/app.min.js | awk '{print $1}')
cp dist/assets/app.min.js "dist/assets/app.min.${JS_HASH}.js"
rm -f dist/assets/app.min.js

# Motor, sincronización y módulo Tasas: se copian tal cual (assets/engine.js define
# CTEngine; assets/sync.js define CTSync; assets/tasas.js se engancha por
# CT.renderTasas) para mantenerlos auditables. dist/index.html conserva sus <script>.
cp assets/engine.js assets/sync.js assets/tasas.js dist/assets/

# ── Snapshot de tasas ────────────────────────────────────────────────────────
# Preferir SIEMPRE el rates.json publicado por el bot en la rama `data`.
# Si no hay red (o el CDN falla), se usa la copia local versionada como respaldo.
# Para forzar el respaldo local: CONSUTASAS_OFFLINE=1 ./build.sh
RATES_URL="https://raw.githubusercontent.com/afvelis/consutasas/data/rates.json"
RATES_FALLBACK="data/rates.json"
RATES_SRC="$RATES_FALLBACK"
RATES_TMP=""

# Limpieza del temporal ante salida abrupta (`exit 1` del guard de fixture);
# se vuelve no-op al consumirlo. No aborta el script: devuelve 0 si no hay temporal.
cleanup_rates_tmp() { [ -z "${RATES_TMP:-}" ] || rm -f "$RATES_TMP"; }
trap cleanup_rates_tmp EXIT

if [ "${CONSUTASAS_OFFLINE:-0}" != "1" ]; then
  if ! command -v curl >/dev/null 2>&1; then
    echo "AVISO: curl no disponible; usando la copia local de rates.json." >&2
  else
    RATES_TMP="$(mktemp)"
    # La asignación va dentro de la condición: si node falla (fixture/sin
    # generatedAt) el `if` cae al else sin abortar por `set -e`.
    if curl -fsSL --max-time 20 "$RATES_URL" -o "$RATES_TMP" 2>/dev/null && \
       RATES_GA=$(node -e '
         const fs = require("fs");
         const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
         if (j.fixture === true) process.exit(2);
         if (!j.generatedAt) process.exit(3);
         process.stdout.write(j.generatedAt);
       ' "$RATES_TMP" 2>/dev/null); then
      RATES_SRC="$RATES_TMP"
      echo "rates.json: rama data (generatedAt=$RATES_GA)"
    else
      echo "AVISO: no se pudo descargar el snapshot de la rama data; usando copia local." >&2
      rm -f "$RATES_TMP"
      RATES_TMP=""
    fi
  fi
fi

# Guard: nunca empaquetar un fixture de test como datos reales
if grep -q '"fixture"[[:space:]]*:[[:space:]]*true' "$RATES_SRC" 2>/dev/null; then
  echo "ERROR: $RATES_SRC es un FIXTURE (fixture:true). Restaura el snapshot real antes de buildear." >&2
  exit 1
fi

cp "$RATES_SRC" dist/data/rates.json
if [ -n "$RATES_TMP" ]; then rm -f "$RATES_TMP"; fi

# CSS: quitar comentarios, espacios, saltos finales (gzip online no lo cambia)
# y cache-busting análogo al del JS: styles.min.<md5>.css
node -e "
const fs = require('fs');
let css = fs.readFileSync('assets/styles.css', 'utf8');
css = css.replace(/\/\*[\s\S]*?\*\//g, '')
         .replace(/\s+/g, ' ')
         .replace(/: \K/g, '')
         .replace(/\s*([{};:,>])\s*/g, '\$1')
         .replace(/;}/g, '}')
         .trim() + '\n';
fs.writeFileSync('dist/assets/styles.min.css', css);
"
CSS_HASH=$(md5sum dist/assets/styles.min.css | awk '{print $1}')
cp dist/assets/styles.min.css "dist/assets/styles.min.${CSS_HASH}.css"
rm -f dist/assets/styles.min.css

# HTML: mismo markup, apuntando a los *.min.* (engine.js / tasas.js conservan su nombre)
sed -e 's|assets/styles.css|assets/styles.min.'"${CSS_HASH}"'.css|' -e 's|assets/app.js|assets/app.min.'"${JS_HASH}"'.js|' index.html > dist/index.html
