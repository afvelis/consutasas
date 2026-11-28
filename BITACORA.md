# Bitácora — ConsuTasas (consutasas)

**Última actualización:** 2026-11-28T18:30Z (UTC)  
**Sesión activa:** 2026-11-28  

---

## Estado actual

| Campo | Valor |
|-------|-------|
| **Rama** | `feat/ledger-casos` |
| **HEAD** | `1153fa7` fix(registrar): congelar botón tras registrar, añadir corrección de operaciones |
| **Prod URL** | https://afvelis.github.io/consutasas/ |
| **Avance testing** | 25% (de validación pantalla-pantalla) |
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
| 3/5 | Casos | ⏳ | Pendiente |
| 4/5 | Cuentas | ⏳ | Pendiente |
| 5/5 | Balance / Histórico | ⏳ | Pendiente |

**Avance global testing: 25%**

### Fase 3: Deploy final (pendiente)

- [ ] Todos los tests pasan (575/575 en branch)
- [ ] Push to `gh-pages`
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

1. User confirma que el fix de Cloudflare funciona (✅ ya confirmado con DevTools)
2. Continuar con Task 3/5: Pestaña Casos
3. Task 4/5: Cuentas
4. Task 5/5: Balance y Histórico
5. Si todo pasa → push to gh-pages y declarar listo para producción

---

## Notas de sesión

- [2026-11-28 18:20Z] Usuario reporta que botón "Actualizar" no refresca tasas. Badge muestra "Desactualizado · 449 min · cache".
- [2026-11-28 18:25Z] Verificado: workflow del bot funciona (todos runs ✅), pero Cloudflare CDN caché raw.githubusercontent.com.
- [2026-11-28 18:30Z] Fix aplicado: headers Cache-Control + random query param. Test con DevTools confirma fetch 200 (no 304), badge verde "Reciente".
- [2026-11-28 18:35Z] Fix confirmado. Usuario pide guardar bitácora antes de continuar.