# Bitácora — ConsuTasas (consutasas)

**Última actualización:** 2026-12-06 (UTC)
**Sesión activa:** 2026-12-06

---

## Estado actual

| Campo | Valor |
|-------|-------|
| **Rama** | `feat/ledger-casos` |
| **HEAD** | `e2c4e5b` feat(cuentas): alertas de cuentas negativas + flujo interno entre cuentas |
| **Prod URL** | https://afvelis.github.io/consutasas/ |
| **Avance testing** | 50% (Task 3/5 completado, 4/5 en progreso, 6/5 completado) |
| **Último fix aplicado** | Cloudflare CDN cache-bypass (no-cache headers + random query param) |

---

## Resumen de trabajo

### Fase 1: Implementación (completada ✅)

| # | Feature | Estado | Commit |
|---|---------|--------|--------|
| 1 | Movimientos de capital (contribución, retiro, conversión) | ✅ Done | `142b28a` |
| 2 | Corrección de errores (reversal / "Corregir") en Histórico | ✅ Done | `1153fa7` |
| 3 | Sugerencias de conversión en Pestaña Casos | ✅ Done | `142b28a` |
| 4 | Alertas "Saldo insuficiente" | ✅ Done | `142b28a` |
| 5 | Botón "Registrar" no se puede doble-click | ✅ Done | `1153fa7` |
| 6 | Tabla de movimientos de capital + filtro | ✅ Done | `142b28a` |
| 7 | Fix: Cloudflare CDN cache-bypass | ✅ Done | `1153fa7` (M) |

### Fase 2: Testing pantalla-pantalla (en progreso)

| Paso | Pestaña / Tab | Avance | Estado |
|------|---------------|--------|--------|
| 1/5 | Carga y entorno | ✅ | Completado |
| 2/5 | Tasas | ✅ | Completado — botón Actualizar funcionando, badges frescos confirmados en DevTools (200 OK, no 304) |
| 3/5 | Casos | ✅ | Completado — 10/10 escenarios validados |
| 4/5 | Cuentas | 🔲 | En progreso — Task 11/5: explorar UI de cuentas |
| 5/5 | Balance / Histórico | ⏳ | Pendiente |

**Avance global testing: 40%**

### Fase 3: Deploy final (pendiente)

- [ ] Todos los tests pasan (575/575 en branch)
- [ ] Push to `gh-pages` — ⚠️ SUPERSEDED: el deploy ahora es automático vía `.github/workflows/deploy-pages.yml` al mergear a `main`.
- [ ] Confirmar en prod que funciona

---

## Problemas encontrados y resolución

| # | Problema | Causa | Solución | Estado |
|---|----------|-------|----------|--------|
| 1 | Botón "Actualizar" no refrescaba tasas | Cloudflare CDN caché de raw.githubusercontent.com | Headers `Cache-Control: no-cache` + query param aleatorio en fetch | ✅ Resuelto |
| 2 | Doble-click en botón "Registrar" | Sin protección de doble submit | Deshabilitar botón tras primer click | ✅ Resuelto |
| 3 | No se podía corregir errores en el libro | Ledger era solo append-only | Implementar "Corregir" que genera reversals vinculados | ✅ Resuelto |

---

## Archivos modificados (no confirmados aún)

| Archivo | Cambios |
|---------|---------|
| `webapp/assets/app.js` | Fix Cloudflare cache-bypass |

---

## Decisiones de arquitectura

1. **Corrección append-only**: En vez de editar/eliminar entradas, se genera una operación de reversa vinculada por nota/referencia. Mantiene integridad del SHA-256 chain.
2. **Testing paso a paso**: Se valida una pestaña a la vez antes de continuar.
3. **Badge de frescura**: Fuente de verdad para verificar que las tasas están frescas (verde = reciente, amarillo = >60min, rojo = >2h).

---

## Next steps

1. ✅ Cloudflare fix confirmado
2. ✅ Task 3/5 Casos completado
3. ✅ Task 4/5 Cuentas — UI validada + alertas implementadas
4. ✅ Task 6/5 — Alertas de cuentas + Flujo interno COMPLETADO
5. Task 5/5: Balance y Histórico (pendiente)
6. Si todo pasa → push to gh-pages y declarar listo para producción — ⚠️ SUPERSEDED: el deploy ahora es automático vía `.github/workflows/deploy-pages.yml` al mergear a `main`.

---

## Notas de sesión

- [2026-11-28 18:20Z] Usuario reporta que botón "Actualizar" no refresca tasas. Badge muestra "Desactualizado · 449 min · cache".
- [2026-11-28 18:25Z] Verificado: workflow del bot funciona (todos runs ✅), pero Cloudflare CDN caché raw.githubusercontent.com.
- [2026-11-28 18:30Z] Fix aplicado: headers Cache-Control + random query param. Test con DevTools confirma fetch 200 (no 304), badge verde "Reciente".
- [2026-11-28 18:35Z] Fix confirmado. Usuario pide guardar bitácora antes de continuar.
- [2026-11-28 18:40Z] Task 3/5 Casos validado: 10/10 escenarios OK. USD/USD (Zelle), VES/CLP directo/inverso, override, errores (0, negativo, vacío), checkbox tercero, Warnings. Todo funcionando.
- [2026-11-28 18:45Z] NITROACCESO.md y BITACORA.md actualizados. Avance: 40%. Task 4/5 Cuentas iniciando.
- [2026-11-28 19:00Z] **RELEVO.md creado** — protocolo de relevo entre sesiones implementado. Se documenta:
  - Problema: cuentas con saldo negativo (Efectivo VES -97.069,30)
  - Solución: Task 6/5 = Alertas + Flujo Interno (Opción C)
  - Funciones existentes: createContribution, createWithdrawal, createExchange
  - Todo el contexto técnico detallado en RELEVO.md §6
  - Próxima sesión debe leer RELEVO.md primero y continuar desde §6.10
- [2026-11-28 19:40Z] **Task 6/5 implementado y completado** ✅
  - Panel de alertas: detecta cuentas con saldo < 0, muestra deficit y acciones
  - Botón "Registrar aporte" → abre dialog contribución pre-llenado (account, monto, fecha)
  - Botón "Flujo interno" → abre dialog con select de origen/destino + motivo
  - Validación completa: IDs, monto > 0, from != to, fecha, cuentas, tasa para cross-currency
  - Usa createExchange internamente (ya existente), hideAllDialogs al éxito
  - Integración con renderCuentas(): alertas se refrescan automáticamente tras corrección
  - Tests: 43/43 OK | Reviewer aprobó | Commit: e2c4e5b
## Sesión 2026-11-30 — Continuación

### VESEUR en matriz de tasas
- Se agregó fila `VES EUR` a la matriz lateral (junto a VES BCV y VES Binance)
- Lee directamente de `sources.bcv.samples.eur` (tasa oficial BCV: ~1016,30)
- NO diferencia compra/venta (BCV publica tasa única para EUR)

### Modal de confirmación con recálculo dinámico (Caso)
- Al pulsar "Registrar operación" se abre un diálogo de confirmación en lugar de registrar inmediatamente
- El diálogo muestra:
  - Dos campos editables: "Cliente deposita" y "Tú entregas"
  - Desglose completo en modo lectura: tasa pactada, USDT bruto/neto, plusvalía, diezmo, tercero, neto para mí
- Cuando el usuario modifica el monto de depósito o entrega:
  - El sistema recalcula automáticamente el otro valor usando `caseQuoteScenario` del motor
  - Si cambia "Cliente deposita" → modo forward, "Tú entregas" se recalcula
  - Si cambia "Tú entregas" → modo reverse, "Cliente deposita" se recalcula
  - El desglose completo se actualiza en tiempo real
- "Confirmar y registrar" registra la operación con los valores confirmados (pueden ser los originales o los recalculados)
- Implementación: `showConfirmDialog()`, `recalcQuote()`, `confirmarOperacion()`, `renderConfirmBreakdown()`, `bindConfirmDialog()`
- Tests: 43/43 OK | Commit gh-pages: e318ebb | Commit feature: ec0ead7
- [2026-12-06] NITROACCESO.md renombrado a PROTOCOLO-CONSUTASAS.md (el nombre venía de otro proyecto). Deploy migrado a GitHub Pages vía Actions; cron del bot */15.
- [2026-12-07] Sesión de diagnóstico y rediseño de la fuente de tasas.
  · Causa raíz del síntoma "la página no toma los valores del bot":
    (a) GitHub estrangula el `schedule` (media 6,9 h pese a cron */5, y luego */15):
        el snapshot envejecía sin que el bot fallara.
    (b) BUG REAL de ingesta: `localStorage.setItem(LS_RATES)` se ejecutaba ANTES de
        validar si el snapshot era más nuevo. Con el CDN de raw sirviendo bytes
        atrasados (300 s; el `?t=` NO lo bustea) el caché quedaba envenenado
        `{data: viejo, fetchedAt: ahora}` y la recarga siguiente servía viejo SIN
        hacer fetch, re-sellándose en cada reintento.
  · Fixes desplegados: `persistRates()` (solo escribe si el generatedAt es más
    nuevo), guard en memoria que trata generatedAt ilegible/futuro como ausente,
    `RATES_MAX_AGE_MS=15 min` en el cortocircuito de caché, `updateBadge()` en el
    return temprano. Tests: `test-ingesta-cache.js` (21 assertions, con prueba de
    mutación: revertir cada guard hace fallar 4 y 8 assertions).
  · Deploy: GitHub Pages migrado de rama `gh-pages` a **GitHub Actions**
    (`deploy-pages.yml`: jobs build+deploy, environment `github-pages` solo desde
    `main`, guard anti-fixture, node 22). `webapp/dist` y `dist` salen del repo
    (.gitignore). `build.sh` descarga el snapshot de la rama `data` en tiempo de
    build (CONSUTASAS_OFFLINE=1 fuerza el local).
  · Actualización on-demand: Cloudflare Worker `consutasas-rates-test` expone
    `POST /refresh` (dispara `rates.yml` con el secret GH_TOKEN; el token NUNCA
    llega al navegador) y `GET /debug/gh`. La app gana `triggerBot()`,
    `refreshWithBot()` y `autoRefreshIfStale()` (al abrir con dato >= 15 min,
    dispara sola en segundo plano). "Forzar bot" pasa de enlace a `<button>`.
    Medido: de pulsar a tasas frescas ≈ 44 s.
  · Límite arquitectónico verificado: Cloudflare NO puede alcanzar Binance
    (403 WAF) ni BCV (526 SSL). Por eso el fetch lo hace GitHub Actions y el
    Worker solo es el interruptor. Bybit sí responde, pero su liquidez es baja
    y sus precios no son referenciables → no se usa como fuente única.
  · Deudas abiertas (no bloquean): umbral de frescura del badge (10 min) es
    agresivo para uso on-demand; 2 fallos pre-existentes en `ui-tests.js`
    (`P0 registrarCaso…`, `operación registrada en el libro`) y 1 en
    `tasas-tests.js` (`3g matriz` cuenta `<tr>` anidados).
- [2026-12-08] Cierre de la etapa "tasas frescas bajo demanda" sin deuda pendiente.
  · Bug de producto encontrado y corregido: el modal de confirmación poblaba inputs
    type=number con fmtEN() ('26,784.00'); el navegador deja el campo VACÍO, así que
    para todo importe >= 1.000 los campos 'Cliente deposita' y 'Tú entregas' salían
    en blanco y se confirmaba a ciegas; además parseFloat('26,784.00'.replace(',','.'))
    daba 26.78. Ahora numInput() (punto decimal, sin miles) + parseNumInput()
    (tolera 26,784.00 / 26.784,00 / 26784.00) y confirmarOperacion rechaza no-finitos
    y montos <= 0.
  · Deuda de tests cerrada: '3g matriz' contaba todas las <tr><td> (el render había
    añadido 3 filas VES) -> cuenta solo filas fiat + checks nuevos de VES BCV/
    Binance/EUR; test-confirm-recalc colgaba (exit 124, falso verde) -> stub de
    setInterval + exit incondicional; ui-tests moría por TypeError al llamar
    registrarCaso() sin confirmar el modal de 2 pasos y por scrollIntoView
    inexistente -> desbloqueada, de 118 checks ejecutados a 222, sin relajar nada.
  · Gate de calidad: webapp/test/run-all.js (10 suites, 855 checks) + .github/
    workflows/ci.yml en cada push y PR. Deploy de Pages ya no puede publicar si el
    build rompe.
  · Frescura: badge con umbrales de uso on-demand (Reciente < 20 min, Aceptable
    20-59, Desactualizado >= 60) + tooltip con el criterio.
  · Worker: POST /refresh endurecido con allowlist de Origin/Referer (403
    forbidden_origin) y throttle por IP con Cache API (30 s, fail-open total).
    Despliegue del Worker por CI (.github/workflows/worker-deploy.yml con
    wrangler@3) usando los secrets CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID:
    se elimina el copiar/pegar por dashboard, que permitía deriva entre repo y
    producción. Verificado en producción: 403 sin Origin y con Origin ajeno, 200
    con el origen del sitio, throttled en < 30 s.
  · Limitación conocida: el disparo desde local solo funciona en localhost:8080 /
    127.0.0.1:8080 (allowlist); en otro puerto da 403 y la app cae a solo-lectura.
  · Deuda restante (opcional, no bloquea desarrollo): test E2E de navegador
    (Playwright) que cubriría el modal y el sondeo de tasas de punta a punta.
- [2026-12-08] BLOQUE B1 (acuerdos A1/A2/A3) — diezmo sobre el remanente y tasa efectiva
  a 8 decimales.
  · A1+A2: el tercero se calcula PRIMERO y el diezmo sale de `(base − tercero) × 0,10`,
    no de la base entera. Aplica a las cuatro ramas del motor: escenario inverso y
    forward (`caseQuoteScenario`), Zelle USD/USD y par fiat de `caseQuote`; el `raw`
    de cada rama se calcula una sola vez con la misma cascada. El neto sigue siendo
    `round2(plusvalía − diezmo − tercero)` y los montos siguen a 2 dec (A4). La
    retención sobre la plusvalía pasa de 35,0 % a 32,5 % (neto 0,675·P).
    Medido: PEN→VES 3.700 → diezmo 5,55 / neto 49,95 (antes 7,40 / 48,10); Zelle
    320→305 → tercero 3,75, diezmo 1,13 (crudo 1,125), neto 10,12 (antes 1,50 /
    9,75); VES/COP 100.000 COP con compra 3.500 / venta 1.070 → diezmo 0,17 / neto
    1,55 (antes 0,23 / 1,49).
  · A3: `effectiveRate` deja de pasar por `round2` (y `quotedRate` también, para no
    truncar la tasa pactada) y la pantalla la pinta con 8 decimales (`NF8`,
    `fmt(v, 8)`) en el panel de escenarios, en la fila «Tasa pactada» del caso y en
    el desglose del modal de confirmación. Antes todo el rango 0,275–0,28499
    colapsaba en «0,28» y mover la tasa manual no se reflejaba.
  · Gate: `webapp/test/run-all.js` → 10 suites · 864 ✓ · 0 ✗ (antes 855 ✓). Los
    asserts tocados solo cambian de valor esperado (diezmo, neto, pasivos, tasa
    efectiva); se añaden checks nuevos que fijan la cascada y el no-redondeo.
- [2026-12-08] BLOQUE B1.1 — precisión fiscal: `tercero` sigue en 2 decimales.
  · `diezmo = round3((base − tercero) × 0,10)` y `neto = round3(profit − diezmo −
    tercero)` en las cuatro ramas del motor (escenario inverso y forward, Zelle y par
    fiat). Casos: Zelle 320→305 → tercero 3,75 / diezmo 1,125 / neto 10,125 ·
    VES/COP 100.000 (3.500/1.070, 8 %) → diezmo 0,172 / neto 1,548 · PEN→VES
    3.700 → diezmo 5,55 / neto 49,95.
  · Gate: `webapp/test/run-all.js` → 10 suites · 871 ✓ · 0 ✗ (antes 864 ✓).
- [2026-12-08] BLOQUE B2a — motor de importes fijos (§9 ancla + variable).
  · Nuevo camino `deliveredFixed` en `caseQuoteScenario`: el ANCLA es el depósito
    (no se recotiza) y la VARIABLE es la entrega fijada por el usuario; se usan los
    dos importes tal cual: `grossUsd = depósito / Rin`, `profit = round2(depósito /
    Rin − entrega / Rout)`, `base = max(profit, 0)`, `tercero = round2(base × 0,25)`,
    `diezmo = round3((base − tercero) × 0,10)`, `neto = round3(profit − diezmo −
    tercero)`, `effectiveRate = entrega / depósito` sin redondear. Marca
    `fixedAmounts: true` y deja `scenario.ancla = 'deposit'`, `variableEditada = true`.
  · `commissionUsd` y `retainedUsd` se exponen CRUDOS (sin redondear):
    `commissionUsd = grossUsd × c`, `retainedUsd = profit − commissionUsd`. Medido en
    VES/COP 100.000 con 3.500/1.070 y 8 %: entrega 28.000 → profit 2,4 / tercero 0,6 /
    diezmo 0,18 / neto 1,62 / commissionUsd 2,2857142857 / retainedUsd 0,1142857143.
  · `executeCase` propaga `ancla`, `variableEditada`, `commissionUsd` y `retainedUsd`
    a `meta.case` solo cuando vienen del camino fijo; sin `deliveredFixed` nada
    cambia (VES/COP 100.000 → entrega 28.125,71, sin esos campos).
  · Suite nueva `webapp/test/test-casos-importes-fijos.js` (56 checks) + verificación
    independiente en /tmp con las cinco entregas (28.000 · 28.125,71 · 28.300 ·
    30.571,43 · 32.000): 87/87 identidades PASA.
  · Gate: `webapp/test/run-all.js` → 11 suites · 927 ✓ · 0 ✗ (antes 10 suites · 871 ✓).
- [2026-12-08] BLOQUE B2 (UI) — inputs editables en el «Desglose del caso» (B2b + B2c).
  · El desglose expone «Cliente deposita» y «Tú entregas» como `<input
    data-case-field>` cuando el quote es de escenario (Zelle sigue con spans: no
    tiene tasas FX ni ancla/variable). El ANCLA la manda el modo — depósito en
    forward, entrega en inverso (`anclaField()` / `variableField()` según
    `S.modo._fwd`) — y la VARIABLE recalcula en vivo sin repintar la tarjeta:
    `updateDesgloseDerivados(q)` reescribe sólo las filas derivadas (`k`) por
    `textContent`, sin `innerHTML`, así el foco y el caret del input nunca se
    pierden.
  · Editar la VARIABLE recotiza sin `target` con `deliveredFixed`: el motor usa
    los dos importes tal cual (§9), de modo que `confirmarOperacion` registra
    exactamente lo mostrado en los dos campos. Se conserva `reversed` para que
    `meta.case.ancla` declare el modo y se persiste `meta.case.variableEditada`.
  · «USDT neto» con importes fijos deja de ser `grossUsd × (1 − comisión)` y pasa
    a `entrega / tasa` (`q.delivered / q.rateInfo.destRate`), única forma de que
    bruto − neto coincida con la plusvalía del motor.
  · Editar el ANCLA equivale a abrir otra operación: se recotiza desde cero y la
    VARIABLE vuelve a su valor derivado; al PERDER EL FOCO el ancla se normaliza
    con `numInput(_, 2)` (sólo si no está enfocada, para no mover el caret).
  · Guard `desgloseEnEdicion()`: mientras hay un input del desglose enfocado, el
    repintado de la pestaña no pisa el DOM que se está editando.
  · Gate: `webapp/test/run-all.js` → 11 suites · 946 ✓ · 0 ✗ (antes 11 suites ·
    927 ✓; ui-tests pasa de 224 a 243 checks).
- [2026-12-08] BLOQUE B3 — panel de escenarios: tasa por lado, fallback honesto y
  chips sin inventar (T4/T5/T6).
  · T4: `rateScenarios` materializa best/max/min/average POR LADO — ya no exige
    el AND de los dos: si un lado no tiene tasa, el otro conserva la suya y sólo
    el lado sin tasa queda sin `originRate`/`destRate` (antes se descartaba el
    lado válido y el escenario entero caía a la media FX).
  · T5: el fallback a media FX reemplaza SÓLO el lado que no cubre el monto; el
    lado que sí tiene libro se respeta tal cual (antes la media sobrescribía los
    dos lados y se perdía el precio real de compra/venta).
  · T6: el aviso nombra el lado y la moneda reales que caen a la media, y el chip
    muestra '--' cuando el modo no tiene tasa del libro, en vez de disfrazar la
    media como «Mejor».
  · Medido en VES/COP: la compra toma 3.498 del libro en lugar de la media
    3.568,6246 → entrega 28.141,80 (+556,94 Bs a favor).
  · Gate: `webapp/test/run-all.js` → 11 suites · 965 ✓ · 0 ✗ (antes 11 suites ·
    946 ✓; engine-tests 341 y ui-tests 247 checks).
- [2026-12-08] BLOQUE B4 — T7: la casilla «Tercero (25 % de la base)» activa o
  desactiva el 25 % de verdad (antes solo pintaba un aviso de que no servía).
  · Motor: `caseQuote` acepta `req.terceroOn` y con `false` deja `tercero = 0`
    (`raw.tercero` también 0) y calcula el diezmo en cascada sobre la base
    entera; en `caseQuoteScenario` el flag ya existía (B2a) y ahora lo alimenta
    el mismo estado de formulario en las tres ramas (forward, inverso y
    `deliveredFixed`). Sin `terceroOn` el motor mantiene el 25 % histórico
    (compatibilidad hacia atrás).
  · UI: `terceroOn()` lee la casilla y viaja en `req.terceroOn` por TODOS los
    caminos del caso (desglose fiat, Zelle, panel de escenarios, recálculo del
    modal de confirmación y `executeCase`), de modo que lo mostrado y lo
    registrado salen del mismo flag. `change` dispara `aplicarTerceroOn()`, que
    recotiza en vivo por el camino sin repintado de §9
    (`updateDesgloseDerivados` reescribe solo las filas `data-k`), así los
    inputs del desglose y el foco sobreviven.
  · Eliminado el aviso obsoleto «La casilla de tercero está desmarcada, pero el
    motor registra el tercero (25 %) en cada operación por defecto».
  · La casilla NO se persiste en `ct_caso`: es estado de formulario, así que
    vuelve DESMARCADA al recargar o al cambiar de par (`selectPair` la limpia y
    el HTML no lleva `checked`). Desmarcada por defecto = tercero 0.
  · Medido con PEN→VES 3.700 PEN @7 % (base 74):
    OFF → tercero 0 · diezmo 7,4 · neto 66,6 ; ON → tercero 18,5 · diezmo 5,55 ·
    neto 49,95.
    Medido con Zelle 320→305 (base 15):
    OFF → tercero 0 · diezmo 1,5 · neto 13,5 ; ON → tercero 3,75 · diezmo 1,125 ·
    neto 10,125.
  · Gate: `webapp/test/run-all.js` → 11 suites · 988 ✓ · 0 ✗ (antes 11 suites ·
    965 ✓; engine-tests 354 y ui-tests 257 checks).
- [2026-12-08] BLOQUE B5 — «Mejor» con escalera de referencia (P2): el precio
  ejecutable ya no se evalúa a un monto fijo, sino en el primer tramo del lado
  que tenga anuncios.
  · Causa: `BEST_REF_USD = 40` fijo frente a tickets mínimos del libro de
    105.000 Bs ≈ 96 US$ en VES venta → **0/20 anuncios ejecutables** (40 × 1.095
    = 43.800 < 105.000) → `best` null en ese lado → el chip mostraba «—»
    (correcto desde T6, pero inútil: el modo por DEFECTO se quedaba sin precio).
  · Solución (P2): `BEST_REF_LADDER = [40, 80, 160, 320, 640, 1.280]` US$ eq y
    `bestRefFor(ads, side)` recorren la escalera POR LADO y se quedan con el
    primer tramo con al menos un anuncio ejecutable (`adsExecutable`: min ≤
    ref·price ≤ max y available ≥ ref); dentro del tramo se mantiene el criterio
    conservador (compra = MAYOR price, venta = MENOR). Sin ningún tramo
    ejecutable el lado sigue sin tasa (null, nunca la media disfrazada de
    anuncio) y los otros modos (MAX/MIN/AVG) no cambian: siguen sin filtro.
  · `refUsd` viaja con la tasa usada (`adRateAt` → `best.origin/destRefUsd` →
    `rateInfo.origin/destRefUsd` → `meta.case.rateInfo`) y solo lo llevan «Mejor»
    y los lados sin tasa manual: la matriz y el chip declaran el tramo («ref 320
    US$») y, cuando no hay ninguno, el chip dice el motivo («sin anuncio
    ejecutable hasta 1.280 US$»). MAX/MIN/AVG y la tasa manual no exponen el
    campo.
  · Medido en el caso de la captura (100.000 COP → VES, comisión 8,5 %, VES
    venta con mins de 105.000 Bs): antes el destino caía a la media (entrega
    28.596,99) y el chip de Mejor era «—»; ahora el tramo del destino es 160
    (80 × 1.095,79 = 87.663 < 105.000; 160 × 1.095,79 = 175.326 ≥ 105.000) y
    Mejor entrega 28.663,41 (+66,42 Bs a favor), con la compra COP en su propio
    tramo (40). Reproducido con el fixture de 20 anuncios: `refUsd` 40/160 y
    entrega 28.642,80 frente a 27.988,85 con la referencia fija.
  · Gate: `webapp/test/run-all.js` → 11 suites · 1010 ✓ · 0 ✗ (antes 11 suites ·
    988 ✓; engine-tests 370 y ui-tests 263 checks).
- [2026-12-08] CIERRE DE SESIÓN
  · Publicado en producción: `c349cce` (B5) sobre `main`; deploy de Pages y CI en
    success.
  · Bloques cerrados: B1 (diezmo en cascada + tasa 8 dec), B1.1 (diezmo y neto a
    3 dec), B2 (importes editables ancla/variable), B3 (tasa por lado, fallback y
    chips honestos), B4 (casilla Tercero funcional), B5 (Mejor con escalera de
    referencia por lado).
  · Gate: 11 suites · 1010 ✓ · 0 ✗.
  · Pendiente para la próxima sesión: T8 (la reversa duplica base/diezmo/tercero),
    T9 (validación pantalla-pantalla 5/5 Balance/Histórico), T12 (mostrar comisión
    implícita y retenido separados), y la deuda P2 del reviewer B4 (assert de
    registro con tercero OFF).
  · Verificado en campo por el usuario: actualización en segundo plano y casos con
    importes editables (depósito y entrega) funcionando.
