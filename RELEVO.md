# 🔄 MÉTODO DE RELEVO — Protocolo de Transición entre Sesiones

> **Propósito:** Si ocurre un fallo catastrófico (chat cortado, sesión perdida, problema técnico), la siguiente sesión recupera el contexto COMPLETO y continúa exactamente donde nos quedamos. Sin perder datos, sin repetir trabajo.

---

## 1. PROTOCOLO DE RELEVO (qué hacer al iniciar nueva sesión)

### Paso 0: Leer archivos de contexto (orden obligatorio)

```bash
# 1. Protocolo de desarrollo
cat /home/avelis/consutasas/PROTOCOLO-CONSUTASAS.md

# 2. Bitácora de la sesión actual
cat /home/avelis/consutasas/BITACORA.md

# 3. Este archivo de relevo (contexto técnico amplificado)
cat /home/avelis/consutasas/RELEVO.md

# 4. Documento de pruebas
cat /home/avelis/consutasas/docs/PLAN_PRUEBAS.md
```

### Paso 1: Verificar estado del repositorio

```bash
cd /home/avelis/consutasas
git status                  # ¿Hay cambios sin commit?
git log --oneline -5        # Últimos 5 commits
git branch -a               # Ramas existentes
ls -la webapp/              # Archivos presentes
```

### Paso 2: Verificar tests

```bash
cd /home/avelis/consutasas/webapp
node test/run-tests.js      # ¿Pasaron todos?
```

### Paso 3: Continuar desde RELEVO.md

Relevo.md contiene:
- Estado actual del proyecto (testing, implementación)
- **TODO técnico detallado** para implementar features pendientes
- Decisiones de arquitectura tomadas
- Referencias a líneas específicas del código
- Pasos exactos a seguir

---

## 2. ESTRUCTURA DE DOCUMENTOS

| Archivo | Propósito | Cuándo actualizar |
|---------|-----------|-------------------|
| `PROTOCOLO-CONSUTASAS.md` | Protocolo general, testing fase A/B/C | Al completar una fase |
| `BITACORA.md` | Log cronológico de la sesión actual | Cada evento significativo |
| `RELEVO.md` | **Contexto técnico amplificado** para relevo | Al terminar sesión / antes de delegar |
| `README.md` | Doc del proyecto | Cambios estructurales |
| `docs/PLAN_PRUEBAS.md` | Casos de prueba | Cambios de feature |

---

## 3. REGLAS DE RELEVO

### Regla 1: RELEVO.md es la fuente de verdad
- Si PROTOCOLO-CONSUTASAS y BITACORA no tienen suficiente contexto → RELEVO sí lo tiene.
- RELEVO se lee PRIMERO al iniciar sesión tras un corte.

### Regla 2: Referencias al código
- Cuando se menciona un feature, indicar:
  - Archivo: `webapp/assets/app.js` o `webapp/assets/engine.js`
  - Línea aproximada o nombre de función
  - Comportamiento esperado vs actual

### Regla 3: Estado del testing
- Indicar claramente qué fase está en progreso:
  - `Task X/5` de testing
  - Features implementadas pero sin commit
  - Bugs encontrados y solución propuesta

### Regla 4: No asumir, documentar
- Si no estás seguro de algo, escríbelo con `⚠️ DESCONOCIDO: descripción`
- Mejor tener contexto incompleto que contexto incorrecto

---

## 4. HANDOFF (entrega entre worker y reviewer)

Cuando el orquestador delega a un worker:

1. **Brief incluye:**
   - Objetivo del cambio
   - Archivos a modificar
   - Comportamiento esperado
   - Tests que deben pasar
   - Líneas de referencia del código

2. **Worker al terminar:**
   - Ejecuta tests: `node test/run-tests.js`
   - Reporta resultado
   - Pide revisión al reviewer

3. **Reviewer al aprobar:**
   - Orquestador hace commit y push
   - Se actualiza RELEVO.md con nuevo estado

---

## 5. EMERGENCIA: Si NO existe RELEVO.md

Si por alguna razón RELEVO.md no existe:

```bash
cat /home/avelis/consutasas/PROTOCOLO-CONSUTASAS.md
cat /home/avelis/consutasas/BITACORA.md
cd /home/avelis/consutasas
git log --oneline -10
git status
```

Continuar desde la última entrada de BITACORA.md.

---

> **Última actualización:** 2026-11-28T19:50Z (UTC)
> **Próxima sesión:** Task 5/5 — Balance y Histórico (pendiente)

---

## 6. CONTEXTO TÉCNICO AMPLIFICADO — Task 6/5: Alertas + Flujo Interno

### 6.1 PROBLEMA ACTUAL

Al registrar un trade (operación de tipo "operation"), el sistema mueve dinero entre cuentas internas:
- Ejemplo: usuario reporta 2 trades de prueba
- **Efectivo VES** quedó con **Bs -97.069,30** (saldo negativo)
- **Chile (CLP)** quedó con **$ 100.000,00** (positivo)

**El problema no es el saldo negativo en sí:** el ledger append-only lo permite.
**El problema es la falta de trazabilidad:** ¿de dónde salió el VES? ¿Es un saldo que debería aportarse al sistema?

### 6.2 SOLUCIÓN REQUERIDA: OPCIÓN C

**A) Módulo de ALERTAS de cuentas**
- Cuando una cuenta tiene saldo negativo → mostrar alerta
- Alerta debe indicar:
  - Cuánto saldo negativo tiene
  - Sugerencia: "¿Desea registrar un aporte de capital para cuadrar esta cuenta?"
  - Botón rápido: "Registrar aporte" (abre dialog de contribución prellenado)
  - Opción alternativa: "Registrar flujo interno" (si es transferencia no contada)

**B) Módulo de FLUJO INTERNO entre cuentas**
- Similar a "transferencia" pero con contexto de origen/destino interno
- Cuando el dinero se mueve entre cuentas del sistema sin ser un trade
- Ejemplo: mover fondos de Zelle a Chile para reabastecer
- Debe generar un movimiento de tipo `transfer` o `exchange` en el ledger
- Debe permitir registrar el "por qué" del flujo (nota motivación)

### 6.3 CONTEXTO DEL CÓDIGO ACTUAL

#### Funciones existentes en `webapp/assets/app.js`:

| Función | Línea aprox | Descripción |
|---------|-------------|-------------|
| `createContribution(accId, amount, origin, rate, date)` | ~1783 | Aporte de capital → tipo `contribution` |
| `createWithdrawal(accId, amount, dest, rate, date)` | ~1813 | Retiro de capital → tipo `withdrawal` |
| `createExchange(fromId, toId, fromAmount, rate, date)` | ~1842 | Conversión entre cuentas → tipo `transfer` o `exchange` |
| `createReversal(originalMv)` | ~1897 | Reversa de operación → tipo `operation` con in/out invertidos |

#### UI de Cuentas (index.html):
- Listado de cuentas con balance, créditos, débitos
- Botones: "Hacer primaria", "Quitar primaria", "Archivar"
- Formulario "Editar apertura" (solo modifica opening, NO genera movimiento)
- Formulario "+ Agregar cuenta" (modal con nombre, moneda, tipo, país, apertura)

#### UI de Movimientos de Capital (ya implementada pero no visible en pestaña Cuentas):
- Diálogos: contribución, retiro, conversión
- Tabla de movimientos de capital con filtro
- Referencias: `webapp/assets/app.js` ~2009 (`capitalTypes`), ~2028 (`renderCapitalMovements`)

### 6.4 DISEÑO PROPUESTO

#### A) Panel de Alertas en pestaña Cuentas

Ubicación: Debajo de la lista de cuentas, antes de "Editar apertura"

```html
<div class="alerts-panel">
  <h2>⚠️ Alertas de Cuenta</h2>
  <!-- Una alerta por cuenta con saldo negativo -->
  <div class="alert-card">
    <strong>Efectivo VES</strong>: Bs -97.069,30
    <br>¿De dónde salió este VES?
    <div class="alert-actions">
      <button onclick="abrirAporte('efectivo-ves', 97069.30, 'VES')">Registrar aporte</button>
      <button onclick="abrirFlujo('efectivo-ves', 'chile', 97069.30)">Flujo interno</button>
    </div>
  </div>
</div>
```

**Lógica de detección (app.js):**
```javascript
function detectarAlertasCuentas() {
  var alerts = [];
  S.ledger.accounts.forEach(function(acc) {
    if (acc.archived) return;
    var bal = engine.accountBalance(S.ledger, acc.id);
    if (bal && bal.native < -0.01) {
      alerts.push({
        accountId: acc.id,
        accountName: acc.name,
        currency: acc.currency,
        balance: bal.native,
        deficit: Math.abs(bal.native)
      });
    }
  });
  return alerts;
}
```

#### B) Formulario de Flujo Interno

```html
<!-- Modal o sección expandible -->
<div id="flujo-interno-panel">
  <h2>🔄 Flujo Interno entre Cuentas</h2>
  <label>Desde:
    <select id="flujo-origen">
      <!-- cuentas con saldo positivo -->
    </select>
  </label>
  <label>Hacia:
    <select id="flujo-destino">
      <!-- cuentas con saldo negativo -->
    </select>
  </label>
  <label>Monto:
    <input type="number" id="flujo-monto" step="0.01">
  </label>
  <label>Nota (motivo):
    <input type="text" id="flujo-nota" placeholder="Reabastecimiento, corrección...">
  </label>
  <button onclick="ejecutarFlujoInterno()">Ejecutar flujo</button>
</div>
```

**Lógica (app.js):**
```javascript
function ejecutarFlujoInterno(fromId, toId, amount, note) {
  // Usar createExchange ya existente pero con contexto de flujo interno
  // El movimiento generado será tipo 'transfer' o 'exchange'
  createExchange(fromId, toId, amount, rate, date); // rate según tipo de cuenta
  toast('Flujo interno registrado: ' + amount + ' ' + currency + ' de ' + fromName + ' → ' + toName);
  afterLedgerMutation();
}
```

### 6.5 INTEGRACIÓN CON MÓDULO EXISTENTE

La clave: **NO reescribir**, usar las funciones existentes:
- `createContribution` para aportes de capital (cuando se necesita cuadrar un saldo negativo)
- `createExchange` para flujos internos (transferencia entre cuentas del sistema)
- `createWithdrawal` para retiros

Las alertas y el flujo interno son la **UI que falta** para que el usuario pueda:
1. Ver que tiene una cuenta negativa
2. Elegir la corrección adecuada
3. Ejecutarla con un click

### 6.6 ESTADO ACTUAL DE TESTING

**Status actualizado: 2026-11-28T19:50Z**

| Fase | Estado | Detalles |
|------|--------|----------|
| Task 1/5 Carga | ✅ Comprobante | Badge verde, navegación OK |
| Task 2/5 Tasas | ✅ Comprobante | Actualizar funciona (fix Cloudflare) |
| Task 3/5 Casos | ✅ Comprobante | 10/10 escenarios validados |
| Task 4/5 Cuentas | ✅ Completado | UI validada + alertas + flujo interno implementados |
| Task 6/5 Alertas+Flujo | ✅ Completado | Commit `e2c4e5b`, reviewer aprobó, 43/43 tests |
| Task 5/5 Balance/Histórico | ⏳ Pendiente | Próxima tarea |

**Avance global: 50%**

### 6.6.1 COMPLETADO: Task 6/5 - Alertas + Flujo Interno

**Commit:** `e2c4e5b` | **Reviewer:** ✅ aprobó

**Funciones implementadas en `webapp/assets/app.js`:**
- `detectarAlertasCuentas()` — detecta cuentas con saldo < -0.01, retorna array de alertas
- `renderAlertasCuentas()` — panel con alertas, botones rápidos (aporte/flujo)
- `abrirAporte(accountId, amount, currency)` — abre dialog contribución pre-llenado
- `abrirFlujoInterno(accountId, currency)` — abre dialog flujo interno
- `actualizarOrigenFlujo(targetCurrency)` — filtra cuentas con saldo positivo
- `ejecutarFlujoInterno()` — validación completa + llama createExchange

**HTML añadido en `index.html`:**
- `#alertas-panel` — panel de alertas debajo de lista de cuentas
- `#dialog-flujo-interno` — dialog con selects origen/destino, monto, tasa, nota, fecha
- `#btn-flujo` — botón "Flujo interno" en acciones rápidas

**CSS añadido en `styles.css`:**
- `.alerts-panel`, `.alert-card`, `.alert-actions`

### 6.7 DECISIONES DE ARQUITECTURA TOMADAS

1. **Append-only ledger:** No se borra, se revierte. Relevo.md ya lo documenta.
2. **Módulo de capital:** Ya existe en app.js (`createContribution`, `createWithdrawal`, `createExchange`). Lo que falta es la UI que lo exponga.
3. **Alertas vs bloqueo:** El sistema no bloquea operaciones con saldo negativo, las alerta. El usuario decide cómo cuadrar.
4. **Cuenta T:** El usuario menciona "Cuenta T" como referencia contable (tipo partida doble). Esto es para trazar el origen de cada unidad monetaria. El flujo interno es el mecanismo para cumplir esto.

### 6.8 ARCHIVOS A MODIFICAR

| Archivo | Cambios necesarios |
|---------|-------------------|
| `webapp/index.html` | 1. Añadir panel de alertas debajo de lista de cuentas
2. Añadir panel/formulario de flujo interno
3. Asegurar que los dialogs de contribución/retiro/conversión sean accesibles desde pestaña Cuentas |
| `webapp/assets/app.js` | 1. Función `detectarAlertasCuentas()`
2. Función `renderAlertasCuentas()`
3. Función `ejecutarFlujoInterno()` (wrapper sobre createExchange)
4. Funciones `abrirAporte()` y `abrirFlujo()` para los botones rápidos de las alertas |
| `webapp/assets/styles.css` | Estilos para:
- `.alerts-panel`
- `.alert-card`
- `.alert-actions`
- `.flujo-interno-panel` |

### 6.9 CRITERIOS DE ÉXITO

| # | Criterio | Estado |
|---|----------|--------|
| 1 | Alertas aparecen para cuentas con saldo < 0 | |
| 2 | Alerta muestra monto negativo, sugerencia de corrección | |
| 3 | Botón "Registrar aporte" abre dialog prellenado | |
| 4 | Botón "Flujo interno" abre formulario de movimiento | |
| 5 | Flujo interno genera movimiento tipo `transfer`/`exchange` en ledger | |
| 6 | Alertas se actualizan tras ejecutar corrección | |
| 7 | Tests pasan: `node test/run-tests.js` → X/X OK | |

### 6.10 PRÓXIMOS PASOS EXACTOS

**Task 6/5 COMPLETADO.** Pasos 1-9 ya ejecutados, aprobados por reviewer, tests 43/43 OK.

**Siguiente tarea: Task 5/5 — Balance y Histórico**
1. Validar pestaña Balance: resumen de activos, pasivos, patrimonio
2. Validar pestaña Histórico: append-only ledger, botón "Corregir" genera reversas
3. Confirmar que el ledger chain de hashes sigue íntegro tras las nuevas operaciones
4. Tests: `cd webapp && node test/run-tests.js` → 43/43 OK
5. Validación pantalla-pantalla por el usuario

**Para hacer deploy (posterior a completar todas las fases):**
1. Tests pasan: `cd webapp && node test/run-tests.js` → 43/43 OK ✅
2. Build: `cd webapp && ./build.sh`
3. Push: `git push origin feat/ledger-casos`
4. Merge a `main` (`git push origin feat/ledger-casos:main`) → esperar el run **Deploy to GitHub Pages** en success (Actions). La rama `gh-pages` es legacy/rollback.
5. Validar en `https://afvelis.github.io/consutasas/`