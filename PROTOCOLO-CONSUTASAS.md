# 🔥 PROTOCOLO CONSUTASAS — Guía de desarrollo

> **Regla de oro:** Si este chat se corta, cualquier sesión lee este archivo, lee `BITACORA.md`, y arranca exactamente donde nos quedamos. **NUNCA SE PIERDE CONTEXT.**

---

## 0. ¿Qué es este protocolo?

Método de desarrollo **guía-paso-a-paso** donde:
1. El **orquestador** planea y delega
2. El **worker** implementa el cambio
3. El **reviewer** valida con tests
4. El **usuario** ejecuta la validación pantalla-pantalla en producción
5. Se avanza solo cuando la validación es confirmada

**Principio:** Una tarea a la vez. Una validación a la vez. Progreso visible siempre.

---

## 1. Estado actual (SESIÓN ACTIVA)

> ⚠️ **ESTO SE ACTUALIZA CON CADA SESIÓN NUEVA.**

| Campo | Valor actual (2026-12-08) |
|-------|--------------------------|
| **Rama activa** | `feat/ledger-casos` (local; `HEAD == origin/main`) |
| **HEAD commit** | `c349cce docs: alinear textos y verificador con la escalera de Mejor` |
| **Prod URL** | https://afvelis.github.io/consutasas/ (repo `afvelis/consutasas`; `deploy-pages.yml` solo despliega desde `main`) |
| **Deploy** | GitHub Actions: `deploy-pages.yml` (Pages, solo `main`) · `ci.yml` (gate de calidad en push/PR) · `worker-deploy.yml` (Worker, wrangler@3) |
| **Worker** | `GET /rates.json` = proxy de lectura a api.github.com (fallback raw) · `POST /refresh` = allowlist de Origin/Referer + throttle por IP (30 s, fail-open) + dedupe de run en curso |
| **Avance** | Casos cerrados B1–B5 y en producción (`c349cce`). Pendientes: T8, T9 y T12 (ver *Problemas pendientes*). |
| **Estado testing** | Tasas ✅ / Casos ✅ (B1–B5) / Cuentas ✅ (Task 4/5) — pendiente: Balance / Histórico (Task 5/5) pantalla-pantalla |
| **Cambios sin commit** | Ninguno al cerrar la sesión: el commit de cierre (`BITACORA.md` + `PROTOCOLO-CONSUTASAS.md`) se hace justo después de esta actualización |
| **Tests (medidos 2026-12-08)** | `node webapp/test/run-all.js` → 11 suites, 1010 checks, 0 fallos. Desglose: engine 370 · run-tests 50 · tasas 101 · casos-cálculos 42 · casos-importes-fijos 56 · confirm-recalc 24 · ingesta-cache 28 · modal-inputs 40 · refresh-bot 21 · ui 263 · worker 15 |
| **Tests con fallos pre-existentes** | Ninguno: `ui-tests.js` 263/263 (el registro pasó a modal de 2 pasos y el DOM simulado no implementaba `scrollIntoView`, el `try/catch` se tragaba el error y el `TypeError` posterior cortaba la suite) · `tasas-tests.js` 101/101. La nota anterior («`3g matriz` por contar `<tr>` anidados») era falsa: **no hay `<tr>` anidados**; el render añade 3 filas VES (`<tr><td>VES BCV/Binance/EUR</td>`) y el check contaba todas las `<tr><td>` |
| **Problemas pendientes** | T8 (la reversa duplica base/diezmo/tercero) · T9 (validación pantalla-pantalla 5/5 Balance/Histórico) · T12 (mostrar comisión implícita y retenido separados) · deuda P2 del reviewer B4 (assert de registro con tercero OFF). `webapp/test/test-casos-playwright.py` sigue fuera del runner y del CI (los `.py` no son Node: `run-all.js` solo descubre `*.js`). Ya resueltos: Cloudflare ✅ · runner `run-all.js` + `.github/workflows/ci.yml` ✅ · Worker con proxy de lectura, dedupe del disparo, allowlist de Origin y throttle por IP ✅ · B1–B5 ✅ |
| **Bloqueos** | Ninguno |

**Criterio de «Mejor»:** ya no es un monto fijo, sino la escalera de referencia por lado **40/80/160/320/640/1.280 US$** (`BEST_REF_LADDER` en `bestRefFor`): se usa el primer tramo con al menos un anuncio ejecutable y, dentro del tramo, compra = MAYOR price y venta = MENOR. Sin tramo ejecutable el lado queda sin tasa (null), nunca la media disfrazada de anuncio.

---

## 2. Flujo de trabajo (PASO A PASO)

### Fase A: Testing pantalla-pantalla (la que estamos en este momento)

Cada pestaña se valida en orden. **No se avanza hasta que el usuario confirme.**

| Paso | Pestaña | Qué validar | Criterio de éxito |
|------|---------|-------------|-------------------|
| 1/5 | Carga y entorno | Badge frescura, bot status, navegación | 🟢 badge verde, navegación funciona ✅ |
| 2/5 | Tasas | Botón "Actualizar", datos BCV, P2P, EUR, banner cambios | 🟢 badge verde tras click, datos coherentes ✅ |
| 3/5 | Casos | Selector pares, modos, cálculo, override, errores | 🟢 cálculos correctos vs manual ✅ |
| 4/5 | Cuentas | Saldo, movimientos, contribución/retiro/conversión, filtro | 🟢 saldos correctos, UI responde → 🔲 EN PROGRESO |
| 5/5 | Balance / Histórico | Resumen patrimonio, ledger append-only, "Corregir" | 🟢 totales correctos, reversas funcionan |

**Progreso:** `3/5` completados — Task 4/5 (Cuentas) en curso.

---

### Resultados detallados Task 3/5 (Casos) — validado 2026-11-28

| Escenario | Resultado |
|-----------|----------|
| USD/USD (Zelle) con margen manual (5%) | ✅ Cálculo automático, números correctos |
| USD/USD (Zelle) con override (92) | ✅ Override sobrescribe tasa, recálculo perfecto |
| VES/CLP modo directo (deposita CLP → entrega VES) | ✅ Escenarios correctos, monto final 47.732,86 |
| VES/CLP modo inverso (deposita VES → entrega CLP) | ✅ Escenarios invertidos, monto final 43.513,85 |
| Monto 0 | ✅ Bloqueado, warning "Monto a depositar inválido" |
| Monto negativo (-100) | ✅ Bloqueado, warning |
| Monto vacío | ✅ Bloqueado, warning |
| Cambio de par (UI se actualiza) | ✅ Títulos, dropdowns, modos cambian |
| Tercero checkbox on/off | ✅ Sincronizado con motor, warning desaparece cuando activo |
| Override NO visible en pares multi-moneda | ⚠️ Solo en Zelle (comportamiento esperado) |
| Warnings informativos | ✅ Aparecen correctamente |
| Botón "Registrar operación" | ✅ Presente tras calcular |

**Nota sobre localStorage:** El par seleccionado se persiste en `localStorage.ct_caso`. Al recargar, el sistema vuelve al último par usado, no a un default fijo.

### Fase B: Corrección de bugs (si se encuentran)

1. User reporta bug (screenshots + pasos)
2. ORQUESTADOR analiza → identifica causa
3. WORKER implementa fix
4. REVIEWER verifica con tests (`node test/run-tests.js`)
5. Se hace `git commit`
6. Se valida en prod (user refresca, confirma)
7. Se actualiza `BITACORA.md`
8. Se continúa con la siguiente tarea

### Fase C: Deploy a producción

1. Tests: `cd webapp && node test/run-tests.js` → **X/X OK**
2. Build: `cd webapp && ./build.sh` (descarga el snapshot de la rama `data` y minifica)
3. Commit siguiendo la convención: `git commit -am "feat(módulo): descripción"`
4. Push de la rama: `git push origin feat/ledger-casos`
5. Merge a `main` (fast-forward): `git push origin feat/ledger-casos:main`
6. El push a `main` dispara `.github/workflows/deploy-pages.yml` → verificar el run **`Deploy to GitHub Pages`** en **success** en la pestaña Actions
7. Validar `https://afvelis.github.io/consutasas/`

> **Nota:** la rama `gh-pages` es **legacy**: Pages ya no la usa. Se conserva solo como rollback.

---

## 3. Reglas de GIT (NO OBLIGAR)

| Regla | Detalle |
|-------|---------|
| **No force-push a main ni gh-pages** | Nunca. Si se necesita, avisar al usuario primero |
| **Ramal de feature** | `feat/nombre-de-feature` — siempre separar changes |
| **Commit messages** | `tipo(módulo): descripción corta` (feat/fix/docs/chore) |
| **BITACORA se actualiza** | Cada commit que cambie algo, se actualiza BITACORA.md |
| **Este archivo se actualiza** | Cada fase completada, se actualiza §0 y §2 de este archivo |
| **No commitear artefactos** | `webapp/dist/` y `dist/` están en `.gitignore`: los regenera `build.sh`. No commitear artefactos. |

---

## 4. Testing (Criterio de aceptación)

Antes de reportar "listo", **TODOS** estos tests deben pasar:

```bash
node webapp/test/run-all.js
```

**Debe salir:** `TOTAL: 10 suites · 840 ✓ · 0 ✗ · 0 fallidas` y **exit code 0**.

`run-all.js` es **el runner**: descubre todas las suites `webapp/test/*.js` más la
del Worker, corre cada una en su propio proceso (timeout 120 s) y agrega los
checks. `webapp/test/run-tests.js` es **una** de esas suites, no el runner:
correrla sola **no** es criterio de aceptación. El mismo comando es lo que
ejecuta el CI (`.github/workflows/ci.yml`) en cada push y pull request.

### Tests manuales obligatorios

| # | Acción | Resultado esperado |
|---|--------|-------------------|
| 1 | Abrir `https://afvelis.github.io/consutasas/` | Carga en <3s, badge verde |
| 2 | Click en "Actualizar" | Fetch 200 (ver Network tab), badge sigue verde |
| 3 | Cambiar de pestañas | Sin errores en console, datos renderizan |
| 4 | Modo offline (DevTools) | Muestra datos cacheados con aviso "guardados hace X" |
| 5 | Pestaña Casos → calcular | Resultado coincide con cálculo manual |
| 6 | Pestaña Cuentas → contribución | Saldo se actualiza correctamente |
| 7 | Pestaña Histórico → corregir | Reversa aparece, saldo se ajusta |

> **Dev local:** el disparo del bot desde local solo funciona en `http://localhost:8080` / `http://127.0.0.1:8080` (allowlist de Origin del Worker); en otro puerto el POST da 403 y la app cae a solo-lectura.

---

## 5. Estructura del repositorio

```
consutasas/
├── PROTOCOLO-CONSUTASAS.md  ← ESTE ARCHIVO (protocolo)
├── BITACORA.md          ← Log de sesión actual
├── README.md            ← Doc del proyecto
├── webapp/
│   ├── index.html       ← UI maquetada
│   ├── assets/
│   │   ├── app.js       ← Lógica completa (IIFE)
│   │   ├── styles.css   ← Estilos
│   │   └── engine.js    ← Motor de cálculos CTEngine
│   ├── data/
│   │   └── rates.json   ← Snapshot local de respaldo (el bot publica en la rama `data`)
│   ├── dist/            ← Producción minificada (artifact de GitHub Pages)
│   ├── build.sh         ← Script de build (descarga rates.json de la rama `data`)
│   └── test/
│       ├── run-all.js   ← Runner único de la batería Node (lo ejecuta el CI)
│       └── run-tests.js ← Suite de tests (una de las que corre el runner)
├── scripts/
│   ├── build_rates.py   ← Bot script (NO tocar)
│   └── verificar-arranque.py ← Healthcheck del arranque
├── docs/
│   ├── AUDITORIA.md
│   └── PLAN_PRUEBAS.md
├── workers/
│   └── rates-worker/    ← Cloudflare Worker: `POST /refresh` dispara `rates.yml` (secret `GH_TOKEN`; Origin permitido + throttle 30 s por IP); NO fetchea tasas porque Binance/BCV bloquean sus IPs
└── .github/workflows/
    ├── ci.yml           ← CI: `node --check` + `node webapp/test/run-all.js` + `build.sh`
    ├── worker-deploy.yml ← Despliega el Worker con wrangler (secrets `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`)
    ├── rates.yml        ← Schedule bot */15 (NO tocar)
    └── deploy-pages.yml ← Publica webapp/dist en GitHub Pages vía Actions
```

**El Worker se despliega por CI** (`worker-deploy.yml`, en push a `main` que toque `workers/rates-worker/**` o a mano con `workflow_dispatch`); requiere los secrets `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`. Sin ellos, el workflow avisa y no despliega.

---

## 6. Recuperación de emergencia

> **SIESTE ESTE CHAT SE CORTA, LA PRÓXIMA SESIÓN EJECUTA ESTO:**

### Paso 0: Leer archivo de relevo (CRÍTICO)

```bash
cat /home/avelis/consutasas/RELEVO.md       # ← PRIMERO: contexto amplificado
cat /home/avelis/consutasas/PROTOCOLO-CONSUTASAS.md  # Protocolo
cat /home/avelis/consutasas/BITACORA.md     # Estado actual
cat /home/avelis/consutasas/README.md       # Doc proyecto
```

### Paso 1: Verificar estado del repo

```bash
cd /home/avelis/consutasas
git status                  # Cambios sin commit
git log --oneline -5        # Últimos commits
ls -la webapp/              # Archivos presentes
```

### Paso 2: Verificar tests

```bash
cd /home/avelis/consutasas/webapp
node test/run-tests.js      # ¿Pasaron todos?
```

### Paso 3: Verificar deploy

```bash
# Abrir https://afvelis.github.io/consutasas/ en navegador
# ¿Badge de frescura? ¿Tasas visibles? ¿Pestañas funcionan?
```

### Paso 4: Continuar desde BITACORA.md

- Revisar "Next steps" en BITACORA.md
- Si hay Task X/Y pendiente → ejecutar Task X+1/Y
- Si no hay tareas pendientes → revisar si el deploy está completo

---

## 7. Glossary / Referencias rápidas

| Término | Significado |
|---------|-------------|
| **Tasas** | Pestaña donde se muestran BCV, Binance P2P, Bybit P2P |
| **Casos** | Pestaña de cálculo de remesas con escenarios |
| **Cuentas** | Pestaña de gestión de saldos (contribuciones, retiros) |
| **Balance** | Resumen de activos, pasivos, patrimonio |
| **Histórico** | Ledger append-only de todas las operaciones |
| **Bot** | Workflow GitHub Actions que genera rates.json |
| **rates.json** | Snapshot de tasas publicado en rama `data` |
| **rama `data`** | Rama donde el bot publica `rates.json` (force-push); la UI lo lee de `raw.githubusercontent.com` |
| **deploy-pages.yml** | Workflow que publica `webapp/dist` en GitHub Pages vía Actions |
| **Badge** | Indicador de frescura: 🟢 Reciente < 20 min / 🟡 Aceptable 20–59 min / 🔴 Desactualizado ≥ 60 min |
| **Ghost** | Datos cacheados en localStorage cuando no hay red |
| **Dist** | Versión minificada para producción (`webapp/dist/`) |
| **gh-pages** | Rama **legacy**: Pages ya no la usa. Se conserva solo como rollback manual |

---

## 8. Checklist de "LISTO PARA PRODUCCIÓN"

Cuando TODOS estos checks sean ✅ → se declara el proyecto listo.

- [ ] Tests automáticos: `node webapp/test/run-all.js` → 10 suites, 855 ✓, 0 ✗ (exit 0)
- [ ] CI en verde (`.github/workflows/ci.yml`)
- [ ] Worker desplegado por CI (secrets CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID configurados)
- [ ] Tests manuales: los 7 de §4 pasan
- [ ] Badge frescura funciona (verde tras actualizar)
- [ ] Botón "Actualizar" hace fetch real (200 OK, no 304)
- [ ] Pestaña Tasas: muestra BCV, P2P, EUR correctamente
- [ ] Pestaña Casos: calcula correctamente contra manual
- [ ] Pestaña Cuentas: saldos, movimientos, capital funcionan
- [ ] Pestaña Balance: totales coinciden con ledger
- [ ] Pestaña Histórico: append-only, "Corregir" genera reversas
- [ ] Run `Deploy to GitHub Pages` en **success** (branch `main`)
- [ ] Prod URL (`https://afvelis.github.io/consutasas/`) funciona sin errores

---

> **Última actualización de este documento:** 2026-12-08  
> **Próxima tarea:** Task 5/5 — Pestaña Balance / Histórico (validación pantalla-pantalla: totales del patrimonio, ledger append-only, reversas)