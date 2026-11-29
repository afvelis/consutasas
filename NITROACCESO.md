# 🔥 MÉTODO NITROACCESO — Protocolo de Desarrollo ConsuTasas

> **Regla de oro:** Si este chat se corta, cualquier sesión lee este archivo, lee `BITACORA.md`, y arranca exactamente donde nos quedamos. **NUNCA SE PIERDE CONTEXT.**

---

## 0. ¿Qué es NITROACCESO?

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

| Campo | Valor actual (2026-11-28) |
|-------|--------------------------|
| **Rama activa** | `feat/ledger-casos` |
| **HEAD commit** | `5f5afbb` docs: añadir método NITROACCESO + bitácora de sesión (pendiente commit RELEVO.md) |
| **Prod URL** | https://afvelis.github.io/consutasas/ |
| **Avance** | 40% — Task 6/5 (Alertas + Flujo Interno) pendiente de implementación |
| **Estado testing** | Tasas ✅ / Casos ✅ | En progreso: Cuentas (Task 4/5) |
| **Cambios sin commit** | `webapp/assets/app.js` (fix Cloudflare cache-bypass) |
| **Tests** | 43/43 OK (webapp/test/run-tests.js) |
| **Problemas pendientes** | Cloudflare ✅ | Task 4/5 (Cuentas) incompleto: faltan alertas + flujo interno (Task 6/5) |
| **Bloqueos** | Ninguno — pero se requiere relevo al finalizar sesión |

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

1. Tests pasan: `cd webapp && node test/run-tests.js` → **X/X OK**
2. Build: `cd webapp && ./build.sh`
3. Commit: `git commit -am "feat: description"`
4. Push: `git push origin feat/ledger-casos`
5. **No force-push a main ni gh-pages**
6. Deploy gh-pages: subir `dist/` a rama `gh-pages` (instrucciones en README.md §7)
7. User abre `https://afvelis.github.io/consutasas/` → valida que funciona

---

## 3. Reglas de GIT (NO OBLIGAR)

| Regla | Detalle |
|-------|---------|
| **No force-push a main ni gh-pages** | Nunca. Si se necesita, avisar al usuario primero |
| **Ramal de feature** | `feat/nombre-de-feature` — siempre separar changes |
| **Commit messages** | `tipo(módulo): descripción corta` (feat/fix/docs/chore) |
| **BITACORA se actualiza** | Cada commit que cambie algo, se actualiza BITACORA.md |
| **NITROACCESO se actualiza** | Cada fase completada, se actualiza §0 y §2 de este archivo |

---

## 4. Testing (Criterio de aceptación)

Antes de reportar "listo", **TODOS** estos tests deben pasar:

```bash
cd webapp && node test/run-tests.js
```

**Debe salir:** `===== RESULTADO: X/X pruebas OK, 0 fallidas =====`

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

---

## 5. Estructura del repositorio

```
consutasas/
├── NITROACCESO.md       ← ESTE ARCHIVO (protocolo)
├── BITACORA.md          ← Log de sesión actual
├── README.md            ← Doc del proyecto
├── .gitignore
├── webapp/
│   ├── index.html       ← UI maquetada
│   ├── assets/
│   │   ├── app.js       ← Lógica completa (IIFE)
│   │   ├── styles.css   ← Estilos
│   │   └── engine.js    ← Motor de cálculos CTEngine
│   ├── dist/            ← Producción minificada (gh-pages)
│   ├── build.sh         ← Script de build
│   └── test/
│       └── run-tests.js ← Suite de tests
├── scripts/
│   └── build_rates.py   ← Bot script (NO tocar)
├── data/                ← rates.json (generado por bot)
└── .github/workflows/
    └── rates.yml        ← Schedule bot (NO tocar)
```

---

## 6. Recuperación de emergencia

> **SIESTE ESTE CHAT SE CORTA, LA PRÓXIMA SESIÓN EJECUTA ESTO:**

### Paso 0: Leer archivo de relevo (CRÍTICO)

```bash
cat /home/avelis/consutasas/RELEVO.md       # ← PRIMERO: contexto amplificado
cat /home/avelis/consutasas/NITROACCESO.md  # Protocolo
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
| **Badge** | Indicador de frescura: 🟢 Reciente / 🟡 Envejecido / 🔴 Desactualizado |
| **Ghost** | Datos cacheados en localStorage cuando no hay red |
| **Dist** | Versión minificada para producción (`webapp/dist/`) |
| **gh-pages** | Rama donde se despliega la app (raíz del repo) |

---

## 8. Checklist de "LISTO PARA PRODUCCIÓN"

Cuando TODOS estos checks sean ✅ → se declara el proyecto listo.

- [ ] Tests automáticos: `node test/run-tests.js` → X/X OK
- [ ] Tests manuales: los 7 de §4 pasan
- [ ] Badge frescura funciona (verde tras actualizar)
- [ ] Botón "Actualizar" hace fetch real (200 OK, no 304)
- [ ] Pestaña Tasas: muestra BCV, P2P, EUR correctamente
- [ ] Pestaña Casos: calcula correctamente contra manual
- [ ] Pestaña Cuentas: saldos, movimientos, capital funcionan
- [ ] Pestaña Balance: totales coinciden con ledger
- [ ] Pestaña Histórico: append-only, "Corregir" genera reversas
- [ ] Deploy gh-pages actualizado con `dist/`
- [ ] Prod URL (`https://afvelis.github.io/consutasas/`) funciona sin errores

---

> **Última actualización de este documento:** 2026-11-28T18:45Z (UTC)  
> **Próxima tarea:** Task 4/5 — Pestaña Cuentas (validación pantalla-pantalla: lista de cuentas, saldos, movimientos)