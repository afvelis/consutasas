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
