# PROMPT DE RELEVO — Sesión 2026-12-13/14

> **Léelo entero antes de tocar nada.** Este documento reemplaza a la versión anterior (que
> certificaba el cierre del 2026-11-30 con HEAD `b1254b9` y estaba obsoleto). Si algo de aquí
> contradice tu memoria o tu intuición, **manda este documento**.

---

## 0. Regla cero

**No empieces haciendo preguntas ni auditorías de cosas que aquí están resueltas.** Esta sesión
construyó y verificó todo lo que se describe. Si algo te parece raro, primero comprueba si está
en la sección **«Errores ya superados — NO volver a buscarlos»**. Si no está, entonces sí: pregunta.

---

## 1. Verificación obligatoria al arrancar

```bash
cd /home/avelis/consutasas
python3 VERIFICAR-ARRANQUE.py     # debe dar 12 OK, 0 AVISOS, 0 FALLAS
cd webapp && node test/run-all.js # debe dar 19 suites · 1154 ✓ · 0 ✗ · 0 fallidas
cd .. && git status --porcelain   # debe estar vacío
```

Estado medido al cierre (2026-12-14):

| | |
|---|---|
| Rama | `feat/ledger-casos` |
| HEAD | `11a43f2` (`feat(cuentas): reiniciar el libro con respaldo descargado, archivo local y traza en el historico`) |
| `origin/feat/ledger-casos` | `11a43f2` (sincronizada) |
| `origin/main` | **`98e9a1a` — INTACTO desde el 8 de diciembre** |
| Commits sobre main | **28** |
| Árbol | limpio |
| Suites | **19 · 1154 verificaciones · 0 fallos** |

**Producción NO está actualizada.** `afvelis.github.io/consutasas` sigue sirviendo el código del
8 de diciembre. El merge a `main` **no se ha hecho a propósito** y requiere aprobación explícita
del usuario.

---

## 2. Qué es el proyecto

App estática (GitHub Pages) para arbitraje de divisas multi-país, uso personal. El usuario opera
entre Venezuela, Perú, Colombia, Chile, México, Panamá y Europa: recibe una moneda, entrega otra,
y cobra un margen. Trabaja con dinero de terceros y con su propio dinero, y necesita un libro
que cuadre y que aguante una auditoría.

- Repo: `/home/avelis/consutasas` · remoto `consutasas.git`
- Stack: HTML + JS vanilla (`app.js` ~6300 líneas, `engine.js` ~2400), sin dependencias ni build en runtime
- `webapp/build.sh` minifica a `webapp/dist/` con hash MD5 en CSS y JS (cache-busting)
- Deploy: GitHub Actions desde `main` (`deploy-pages.yml`). La rama `gh-pages` es legacy
- Sincronización de tasas: workflow `rates.yml` → rama `data` → `build.sh`; Worker de Cloudflare
  (`workers/rates-worker`) hace de proxy de lectura y dispara el bot

---

## 3. El modelo contable (esto NO se cambia sin hablarlo con el usuario)

Está documentado en `docs/MODELO-CONTABLE.md` (315 líneas, actualizado al código real). Resumen
operativo:

1. **Unidad de cuenta: dólares.** La deuda con terceros nace en USD en el momento del trade. El
   usuario asume la pérdida por devaluación. **No hay revaluación del pasivo.**
2. **El 25 %** (comisión de quien manda el trade, p. ej. Chiqui) se calcula sobre **la ganancia del
   trade** (`base = max(plusvalía, 0)`), **no** sobre el volumen. Se paga aunque el usuario tenga
   pérdidas de tesorería: ella no maneja las cuentas.
3. **El diezmo** es deuda **con la iglesia**, no una reserva propia: 10 % del remanente después del
   25 %. Se acumula y se paga cuando se junta.
4. **Reparto por persona**, no global: cada trade guarda `meta.case.terceroNombre`. `Iglesia` acumula
   diezmo; cualquier otro nombre acumula su 25 %; un trade con tercero **sin nombre** cae en
   `Sin asignar`.
5. **Pagos a personas**: movimientos `withdrawal` con `meta.person` y `meta.concepto` ∈
   `{pago (por defecto), prestamo, cobro}`. Se convierten a USD con `out.rateAt`. Admiten parciales
   y **cuotas desde varias cuentas** (se acumulan en memoria y se registran todas al confirmar;
   «Recalcular» no deja rastro).
6. **Ámbito negocio/personal**: la marca va en **cada movimiento** (`meta.ambito`), nunca en la
   cuenta. Cada cuenta muestra saldo, «de eso, del negocio» y «tuyo». Un movimiento **sin marca no
   se reparte**: cae en `Sin clasificar`. Los trades son siempre `negocio`.
7. **Tesorería**: coste promedio ponderado por cuenta con **unidades con signo**. Una salida sin
   existencias **no es ganancia, es deuda (descubierto)**: no realiza nada al abrirse, se realiza al
   cubrirse. Los avisos de descubierto se emiten mirando el **estado actual**, no el histórico.
8. **Compensar un descubierto**: un `exchange` normal (entra la moneda debida, sale el dinero),
   tasa real editable, `meta.compensacion = true`. La diferencia la realiza el motor.
9. **Corte mensual**: resultado del mes + tesorería del mes + pendientes al cierre. **La variación
   del mes es la diferencia de la NO REALIZADA**, no la del valor de mercado: si compras moneda
   durante el mes, el valor sube por el capital aportado y eso **no es resultado**. Las tasas de
   cierre por mes se guardan **automáticamente** (`ct_fx_snap`) al cargar tasas. Cerrar el mes es
   **manual** y bloquea movimientos de ese mes.
10. **El capital = activos + por cobrar − pasivos.** `balance().receivablesUsd` recoge los préstamos
    pendientes; sin él, prestar dinero empobrecería el patrimonio.
11. **Alertas**: cuenta negativa, movimiento sin contrapartida, movimiento sin cuenta, mes sin tasa
    de cierre, mes sin cerrar. **Regla de oro: un aviso desaparece cuando su causa desaparece.**

---

## 4. Qué está construido (y dónde vive)

| Pieza | Estado | Dónde |
|---|---|---|
| Cuentas reales (16, con `efectivo-ves` archivada) | ✅ | `engine.js` `INITIAL_ACCOUNTS` |
| Saldo inicial como **asiento fechado y encadenado** | ✅ | tipo `opening`; se ajusta desde el botón «Ajustar saldo» de cada tarjeta |
| Ámbito negocio/personal y reparto por cuenta | ✅ | `ambitoPorCuenta()` |
| Personas: saldo neto, informe, pagos parciales y en cuotas, histórico | ✅ | `personLedger()`, `personReport()`, modales de pago |
| Tesorería: coste promedio, realizado/no realizado, descubiertos | ✅ | `treasury()` |
| Compensar descubiertos | ✅ | modal de compensación → `exchange` |
| Préstamos tipo A (USD fijo) y B (moneda nativa, revalúa) | ✅ | `prestamos()` |
| Corte mensual con tasas de cierre automáticas | ✅ | `corteMensual()` |
| Estadísticas día/mes/año + gráfico SVG puro | ✅ | estadísticas |
| Alertas (5 tipos) con barra compacta + modal | ✅ | `alertasMovimientos()` |
| Migración de libros antiguos (10 → 16 cuentas) | ✅ | `migrarCuentas()` en `load()` y al importar |
| Reiniciar libro con respaldo + archivo + traza | ✅ | botón «Reiniciar libro» |
| Operaciones pagadas con **varias cuentas de origen** | ❌ **PENDIENTE, aplazado a propósito** | ver §9 |

---

## 5. Cómo se trabaja aquí (método probado — no lo improvises)

El usuario trabaja con **subagentes** y verificación cruzada. Este método encontró bugs reales;
no es burocracia.

1. **`scout`** para leer y mapear (nunca adivines rutas ni rangos de línea).
2. **`worker`** para escribir código. **Un solo escritor por workspace.** Si el usuario está
   probando, o hay un `delegate` commiteando, no lances otro escritor.
3. **`reviewer`** para auditar la lógica **leyendo el código**. **No tiene shell**: márcale lo que
   no puede verificar como «NO VERIFICADO» y certifícalo aparte.
4. **`delegate`** para **ejecutar**: tests, git, curl, Playwright.
5. **E2E con Playwright + capturas** antes de dar nada por bueno. El usuario **valora las capturas**;
   publícalas en `webapp/dist/e2e/` (gitignored) y pásale el enlace del túnel.
6. **Commit solo con todo verde**: `node --check`, `run-all.js`, `VERIFICAR-ARRANQUE.py`, y `git status`
   mostrando exactamente los ficheros esperados.
7. **Push siempre a la rama**: `git push origin feat/ledger-casos`. **NUNCA `git push` a secas**
   (el upstream apunta a `origin/main`) y **nunca a `main`**.

### Trampa de proceso ya vivida

Un `delegate` commiteó mientras un `worker` editaba los mismos ficheros. Salió bien por suerte.
**Serializa: nadie commitea mientras otro escribe.**

### La lección más importante de esta sesión

**1.136 pruebas automáticas verdes no detectaron dos bugs graves.** Los detectó el usuario mirando
pantallas con datos reales:

- **Bug del préstamo (−92 USD):** `balance()` restaba cualquier movimiento con `meta.person` del
  pasivo, incluido un **préstamo**; y el dinero prestado no se contaba como por cobrar.
- **Bug del campo que se borraba:** el auto-refresh de tasas (60 s) reescribía el campo de apertura
  y el usuario perdía el número tecleado en silencio.

**Conclusión operativa: los tests verifican lo que alguien pensó en probar. La prueba manual con
datos que parezcan del negocio encuentra lo que nadie pensó.** No cierres una etapa sin E2E manual.

---

## 6. Entorno de prueba (ya montado — no lo vuelvas a montar)

| Cosa | Valor |
|---|---|
| **Túnel público** | `https://ads-sense-cheapest-farms.trycloudflare.com` (Cloudflare quick tunnel) |
| **Servidor local** | `python3 /tmp/e2e/serve.py` en `127.0.0.1:8082` sirviendo `webapp/`, con **no-store** |
| PIDs | servidor `2113224`, túnel `2074872` (en `/tmp/consutasas-server.pid` y `/tmp/tunnel.pid`) |
| Si el túnel muere | relánzalo y **la URL cambia**; extrae la nueva con `grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/tunnel.log` |
| Chromium para Playwright | `LD_LIBRARY_PATH=/home/avelis/lib-linux64/usr/lib/x86_64-linux-gnu:/home/avelis/lib-linux64/system-libs`, binario en `~/.cache/ms-playwright` |
| Demo importable | `webapp/dist/e2e/demo.json` (16 movimientos, 3 meses) |
| Snapshots de demo | `webapp/dist/e2e/demo-snapshots.json` |
| Plan escrito (222 pasos) | `docs/PLAN-PRUEBA-MANUAL.md` · HTML en `webapp/dist/e2e/plan.html` |
| Capturas | `webapp/dist/e2e/` (~129 PNG) |

### Limitaciones conocidas del entorno (no son bugs)

- **El túnel no puede actualizar tasas**: el Worker solo acepta `Origin` de `localhost:8080`, así que
  desde el túnel da **403** y la app queda en solo lectura de tasas. Es esperado.
- **Las tasas del snapshot tienen días**: el badge dirá «Desactualizado». Es esperado.
- **El incógnito comparte almacenamiento** entre sus ventanas mientras quede una abierta. Para
  arrancar de cero: cerrar **todas**, o usar el botón **«Reiniciar libro»** de la app.

---

## 7. Errores ya superados — NO volver a buscarlos

Estos están **arreglados y verificados**. Si los «encuentras», es que estás mirando una copia vieja
o el árbol no está en `11a43f2`:

1. Alertas que empujaban el layout → hoy es barra compacta + modal.
2. El overlay de los modales no cubría la pantalla (`height: 0`) → corregido; los modales tienen
   `z-index` propio por encima del overlay.
3. `#informe-pagar` abría el pago **detrás** del informe → corregido (cierra el informe, z-index 10050).
4. El «total» de la leyenda de alertas era tautológico → ahora los avisos reflejan el estado actual.
5. La discrepancia de decimales USD↔PEN del 25 % → documentada como elección de unidad de cuenta.
6. `balance()` restando préstamos del pasivo y sin contar el por cobrar → corregido (§0 de la lección).
7. El campo de apertura se borraba solo → **el campo ya no existe**; ahora es el modal
   «Ajustar saldo» por tarjeta.
8. Libros antiguos (10 cuentas) → `migrarCuentas()` añade las 6 que falten, archiva `efectivo-ves`
   solo si está a cero y reactiva cualquier cuenta archivada que tenga saldo.
9. «Revalorización FX» falsa con `acc.opening` heredado → el opening se valora a la tasa actual, su
   aporte al `fxDiff` es 0.
10. Tablas que desbordaban en móvil (histórico, estadísticas, tesorería, préstamos) → todas van en
    `.tabla-scroll` con `white-space: nowrap` y el `body` nunca pasa de `innerWidth`.
11. Superávit sin origen / operación sin cuenta: **las dos alertas ya existen** (`alertasMovimientos`).

---

## 8. Dónde estamos exactamente

El usuario decidió **no** mergear su libro viejo (no reflejaba la realidad y "el sistema actual no
funciona"). Plan acordado, en este orden:

1. ✅ **Probar con datos reales en el laboratorio** — hecho; encontró los dos bugs de §5.
2. ✅ **Migración de cuentas** — hecha.
3. ✅ **Cerrar los pendientes pequeños** (alertas) — hechas.
4. ⏸️ **Operaciones con varias cuentas de origen** — aplazado, ver §9.
5. ⏳ **REPASO MANUAL COMPLETO, paso a paso, en vivo** ← **AQUÍ ESTAMOS**
6. ⏳ Cargar los saldos reales actuales (los montos cambiaron; los dará el usuario)
7. ⏳ Merge a `main` y publicación — **solo con aprobación explícita**

### El repaso manual en vivo: cómo se hace

El usuario **no quiere un documento para leer solo**: quiere que el agente le mande **una acción por
mensaje**, él la ejecute, reporte qué vio, y el agente evalúe antes de mandar la siguiente.

**Formato obligatorio de cada paso:**

```
# Paso N de M — <título>

**Acción:** (lista numerada; CADA campo con su valor exacto, incluido el ámbito)
**Qué debes ver:** ...
**Fallo si:** ...

**Repórtame:** (1 o 2 cosas concretas)
```

Reglas de este modo:
- **Un paso por mensaje.** No adelantes varios.
- **Enumera todos los campos** con su valor (olvidar el selector de ámbito ya provocó un fallo de prueba).
- Si un paso falla: **parar**, arreglar, **repetir ese paso**, y solo entonces seguir. No acumular fallos.
- Llevar la cuenta de los pasos hechos en el propio mensaje.

### Estado del repaso al cierre

- **Paso 1 de ~45 completado y aprobado**: reinicio del libro desde cero, 16 cuentas a 0,00, y la
  traza del reinicio visible en Histórico. **Funciona.**
- **Los pasos del bloque B1 del documento escrito están obsoletos** (hablaban de la tarjeta
  «Editar apertura» de abajo, que ya no existe): reescríbelos para el modal «Ajustar saldo».

Continuación inmediata: **Paso 2 — primer saldo real desde la tarjeta.**

---

## 9. Deudas conocidas (documentadas a propósito)

1. **Operaciones pagadas con varias cuentas de origen**: hoy una operación es un **solo par de
   cuentas**. El caso real del usuario (parte en Perú, parte en Colombia) exige registrarla en
   varias. Es un cambio estructural (Casos + motor + informes + corte + estadísticas): **aplazado**.
2. **Reparto de un pago entre concepto tercero y diezmo**: se imputa por **nombre**
   (`Iglesia` = diezmo, el resto = tercero), porque un pago no dice a qué concepto va.
3. **Legacy v1** cuenta como movimiento pero no como trade en estadísticas/corte.
4. Textos sin tildes en el documento de relevo por decisión de estilo del repo.

---

## 10. Reglas duras del usuario (no las rompas)

1. **Una instrucción por turno.** Si hay dudas, **una pregunta por turno**, granular.
2. **No invadir lo que funciona.** Lo nuevo entra como **botón, modal o barra**. Nada de
   reorganizar pantallas que ya funcionan.
3. **No tocar `main`.** El push es `git push origin feat/ledger-casos`.
4. **Nunca inventar datos.** Si una cifra no se puede medir, se dice y se detiene el trabajo.
5. **Todo el SQL lo ejecuta el usuario** (hoy no hay SQL; si algún día lo hay).
6. **Nunca commitear credenciales.**
7. Cuando algo no cuadra: **detenerse y reportar**, no «arreglarlo» por cuenta propia.

---

## 11. Arranque recomendado para el nuevo agente

```
1. python3 VERIFICAR-ARRANQUE.py            → 12 OK, 0 FALLAS
2. cd webapp && node test/run-all.js        → 19 suites · 1154 ✓
3. Lee docs/MODELO-CONTABLE.md (§3 de este relevo es el resumen)
4. Lee las secciones 5, 7 y 8 de este documento
5. Comprueba túnel + servidor (§6). Si el túnel cambió de URL, avísale.
6. Manda al usuario el PASO 2 del repaso manual, con el formato de §8
```

**No empieces preguntando por la arquitectura, ni por qué no está en producción, ni por qué hay
28 commits sin mergear: todo eso está decidido y explicado arriba.**
