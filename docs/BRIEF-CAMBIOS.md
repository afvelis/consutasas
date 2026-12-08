# BRIEF-CAMBIOS — ConsuTasas

> Documento vivo de diagnóstico. **Fase actual: DIAGNÓSTICO — 0 cambios aplicados al código.**
> Método: diagnosticar → acordar → anotar aquí → implementar en commits separados. Nada se
> implementa si su fila no dice `ACUERDO: sí`.
> Última actualización: 2026-12-08 · rama `feat/ledger-casos` · HEAD `d042f7f` · gate 10 suites · 855 ✓

---

## 1. Cómo se usa este archivo

1. Todo hallazgo entra en §4 con evidencia medida (ruta:línea + número).
2. Toda tarea entra en §5 con ID `T<n>`, estado y si tiene acuerdo.
3. Al aprobar una tarea: se marca `ACUERDO: sí`, se implementa en un commit `feat|fix(...)` y se
   mueve el estado a `HECHO` con el sha.
4. Los descartes se registran en §3 con fecha y motivo — no se borran.
5. §8 es append-only: una línea por sesión.

---

## 2. Acuerdos cerrados

| ID | Acuerdo | Fórmula / valor | Evidencia | ACUERDO |
|----|---------|-----------------|-----------|---------|
| A1 | Diezmo sobre el remanente tras tercero (pares fiat) | `D = (P − T) × 0,10` → `Neto = P − T − D` | caso VES/COP: P 2,285714 → D 0,171429 (hoy 0,23) | **sí** |
| A2 | La cascada de A1 aplica también a Zelle USD/USD | `P = 15 → T 3,75 → D 1,125 → Neto 10,125` (hoy D 1,50 → Neto 9,75) | usuario, 2026-12-08 | **sí** |
| A3 | Tasa mostrada con 8 decimales (sin truncar) | eliminar `round2` de `effectiveRate`; `0,27584860` en vez de `0,28` | `engine.js:869`, `engine.js:884` | **sí** |
| A4 | Sin políticas nuevas de redondeo en montos ni en tasas de entrada | montos siguen `round2` a 2 dec (como hoy); tasas propuestas del libro se usan y muestran crudas | usuario, 2026-12-08 | **sí** |

Efecto consolidado de A1+A2: retención fiscal sobre la plusvalía pasa de **35,0 %** a **32,5 %**;
el neto para el usuario pasa de `0,65·P` a `0,675·P`.

---

## 3. Descartado (no se implementa)

| ID | Propuesta | Motivo | Fecha |
|----|-----------|--------|-------|
| D1 | Entregas redondeadas hacia arriba, al entero | el redondeo es discrecional del usuario; en PEN/USD un 11,67 → 12 sería +2,8 % | 2026-12-08 |
| D2 | Tasas propuestas del libro: compra al entero superior / venta al entero inferior | idem: política discrecional, no del sistema | 2026-12-08 |
| D3 | Aplicar el redondeo de tasa dentro del cálculo | descartado con D2 | 2026-12-08 |

---

## 4. Hallazgos medidos (diagnóstico, nada implementado)

### H1 — El diezmo se calcula sobre la base equivocada
- Código: `engine.js:850-851` (fiat forward), `:808-809` (fiat inverso), `:946-947` (Zelle), `:999-1000` (par legacy).
- Hoy: `D = 0,10 × P` (independiente del tercero). Debe ser `D = 0,10 × (P − T)`.
- Caso de control VES/COP (100.000 COP, compra 3.500, venta 1.070, comisión 8 %): `P 2,285714` → hoy `D 0,23` / `Neto 1,49`; correcto `D 0,171429` / `Neto 1,542857`.
- Zelle (320 → 305): `P 15` → hoy `D 1,50` / `Neto 9,75`; correcto `D 1,125` / `Neto 10,125`.
- Corregir además: el usuario **no** compone redondeos intermedios (su 1,548 salía de restar partidas ya redondeadas; el exacto es 1,542857).

### H2 — La tasa efectiva se trunca a 2 decimales
- Código: `engine.js:869` `effectiveRate: round2(deliveredF / depositVal)`; `round2` en `engine.js:884`; se pinta con `fmt(...,4)` en `app.js:1500`.
- Medido con VES/COP: venta 1.070 → 0,28 · venta 1.084,1557 → 0,28 · venta 1.000 → 0,26.
- Todo el rango 0,275–0,28499 colapsa en «0,28»: mover la tasa manual no se refleja. Resuelve A3.

### H3 — «Mejor» se pierde si UN lado no tiene anuncio ejecutable
- Código: `engine.js:603` `if (aBestO && aBestD)`: sin ambos lados, `scenarios.best` queda `{}` y se descarta el lado que sí era válido.
- Medido (snapshot `2026-12-08T12:04:45Z`): COP compra **5/20 ejecutables a 40 US$** (mejor = 3.498); VES venta **0/20** (el `min` más bajo es 550.200 Bs frente a ~43.500 Bs de 40 US$).
- Consecuencia: se ignora el 3.498 real de compra.

### H4 — El fallback sobrescribe los DOS lados con la media FX
- Código: `engine.js:740-748`.
- Efecto medido: `originMode='max', destMode='best'` → la compra vuelve a la media `3.568,6246` aunque el máximo del libro (3.498) estaba disponible.
- Rompe el invariante documentado «Máximo ≥ Mejor ≥ Mínimo»: la captura muestra **Mejor 3.568,62 > Máximo 3.498,00**.
- Coste en el caso VES/COP: media 3.568,6246 → entregas **27.584,86**; mejor ejecutable 3.498 → **28.141,80** (**+556,94 Bs, +2,02 %** a favor del usuario).

### H5 — El aviso y el chip engañan sobre la fuente
- `app.js:1523` culpa al libro de COP («el libro de anuncios de COP no cubre el monto») cuando el que no cubre es **VES venta**.
- `app.js:1389-1390` sustituye el `best` ausente por `unitsPerUsdCompra/Venta` (media FX) sin marcarlo como tal; `app.js:1392` lo imprime con 2 dec → el chip «Mejor 3.568,62» **no es un precio del libro**.
- `app.js:1384-1385` calcula los chips con `amountUsd = 40` fijo, mientras la cotización usa el monto real del caso.

### H6 — La casilla «Tercero (25 % de la base)» no llega al motor
- `app.js:1297-1322` (`scenarioReq`) nunca envía `terceroOn`; `engine.js:700` lo resuelve a `settings.tercero > 0` = `true` siempre.
- Efecto: la casilla solo pinta un aviso (`app.js:1597-1600`); el tercero se registra siempre.

### H7 — La reversa duplica la carga fiscal (por lectura de código, sin verificar en pantalla)
- `app.js:2716-2718` copia `meta.case` completo (incluye `base`, `diezmo`, `tercero`, `neto`).
- Efecto esperado: tras «Corregir», Estadísticas (Base/Diezmo/Tercero/Neto) y Balance → Pasivos se **duplican** en vez de volver a cero.
- Además, las patas de la reversa no llevan `rateAt` → `fxDiff` de esa moneda pasa a `null` y aparece el aviso de flujos sin valoración.
- Pendiente de confirmar en la validación 5/5 (T9).

### H8 — El modal de confirmación está acoplado: no permite fijar depósito y entrega a la vez
- Código: editar «Tú entregas» (`app.js:2068-2081`) llama `recalcQuote('delivered', nv)`, que entra **siempre** en rama inversa (`app.js:1932-1939`: `target` + `reversed:true`); el motor recalcula el **depósito** (`engine.js:802-803`) y el modal lo reescribe (`app.js:2080`).
- Medido (VES/COP, depósito 100.000, entrega tecleada 28.000): el modal cambia el depósito a **99.553,03**. No existe estado alcanzable con depósito 100.000 y entrega 28.000: al reescribir el depósito, la entrega vuelve a 28.125,71.
- `app.js:2188-2192` (ambos campos editados) es inalcanzable en el flujo normal; si se alcanzara, `req.target` se **ignora** en la rama forward (`engine.js:843`) y la entrega tecleada se pierde.
- Consecuencia contable: el libro registra `in.amount = 99.553,03` (no 100.000) y la plusvalía vuelve al 8 % (2,28) en lugar de reflejar lo retenido (2,40). Ejecutando el motor: `{target:28000, reversed:true}` → deposit 99.553,03, profit 2,28; `{deposit:100000, target:28000}` → target ignorado, delivered 28.125,71.

### H9 — «Mejor» era inalcanzable para VES con la referencia fija de 40 US$
- Causa: `BEST_REF_USD = 40` frente a tickets mínimos del libro de 105.000 Bs ≈ 96 US$ en VES venta → **0/20 anuncios ejecutables** → `best` null → el chip mostraba «—» (correcto desde T6, pero inútil).
- Coste medido del fallback a la media: entrega **28.596,99** en vez de **28.663,41** (−66,42 Bs).
- Solución adoptada (P2, 2026-12-08): escalera por lado **40/80/160/320/640/1.280 US$**, primer tramo con anuncios ejecutables, expuesta como `refUsd`.

---

## 5. Backlog

| ID | Tarea | Hallazgo | Estado | ACUERDO |
|----|-------|----------|--------|---------|
| T1 | Diezmo cascada en pares fiat | H1 | HECHO (B1, redondeo en B1.1) | **sí** (A1) |
| T2 | Diezmo cascada en Zelle USD/USD | H1 | HECHO (B1, redondeo en B1.1) | **sí** (A2) |
| T3 | Tasa efectiva a 8 decimales (quitar `round2`) | H2 | HECHO (B1) | **sí** (A3) |
| T4 | `best` calculado por lado, no por AND de ambos (B3) | H3 | HECHO | **sí** |
| T5 | Fallback a media FX por lado, sin sobrescribir el lado válido (B3) | H4 | HECHO | **sí** |
| T6 | Aviso correcto (nombrar el lado que no cubre) y chip «Mejor» sin media disfrazada (B3) | H5 | HECHO | **sí** |
| T7 | Conectar o eliminar la casilla «Tercero» | H6 | HECHO (B4) | **sí** |
| T8 | La reversa no debe repetir base/diezmo/tercero (anular el pasivo, no duplicarlo) | H7 | PROPUESTA | no |
| T9 | Validación pantalla-pantalla 5/5 (Balance / Histórico) | — | PENDIENTE | — |
| T10 | Actualizar asserts afectados por T1/T2/T3 | H1, H2 | BLOQUEADA por T1-T3 | — |
| T11 | Ancla + variable: un solo campo editable por corrida (ver §9) | H8 | ACORDADO | **sí** (§9) |
| T12 | Desglose: separar «comisión implícita 8 %» y «retenido por entrega» para auditar la plusvalía | H8 | PROPUESTA | no |
| T13 | «Mejor» con escalera de referencia por lado (P2) | H9 | HECHO (B5) | **sí** |

---

## 6. Impacto en tests cuando se implemente T1/T2/T3

| Suite | Assert actual | Valor nuevo |
|-------|---------------|-------------|
| `webapp/test/ui-tests.js:899` | `diezmo 7.4`, `neto 48.1` (base 74) | `diezmo 5.55`, `neto 49.95` |
| `webapp/test/ui-tests.js:975-976` | pasivos `diezmo 7.4` / `tercero 18.5` | `diezmo 5.55` / `tercero 18.5` |
| `webapp/test/engine-tests.js:277-278` | `diezmo 1.5`, `tercero 3.75` (Zelle, base 15) | `diezmo 1.125`, `tercero 3.75` |
| `webapp/test/test-casos-calculos.js` | casos con `commissionPct: 0` (diezmo 0) | sin cambio |
| `PROTOCOLO-CONSUTASAS.md:123` | «840 ✓» | desfase documental: el medido es 855 |

---

## 7. Pendientes de decisión

1. ~~T4/T5/T6~~ — implementados en B3 (commit pendiente de este cierre): el panel ya usa el precio del libro por lado, cae a la media solo en el lado que no cubre, y el aviso nombra el lado real.
2. ~~T7~~ — implementado en B4: la casilla activa/desactiva el 25 % en fiat y Zelle, sin persistirse (estado de formulario).
3. **T8**: tras una reversa, ¿la carga fiscal debe volver a cero (anular el pasivo) o mantenerse?
4. **T9**: la validación 5/5 sigue pendiente y es la que confirma H7.
5. **T12**: ¿la comisión 8 % sigue visible en el desglose aunque no intervenga en el cálculo, mostrando «comisión implícita» y «retenido por la entrega» por separado?
6. Deuda menor (P2 del reviewer B4): falta un assert que compruebe directamente que un movimiento registrado con la casilla desmarcada lleva `meta.case.tercero === 0`.

---

## 8. Registro (append-only)

- `2026-12-08` · Brief creado en fase de diagnóstico. HEAD `d042f7f`, rama `feat/ledger-casos`, árbol limpio previo. **0 cambios en código.** Hallazgos H1-H7 medidos con el motor real y el snapshot `2026-12-08T12:04:45Z`.
- `2026-12-08` · Añadido H8 (modal acoplado: editar la entrega reescribe el depósito) y T11/T12 (entrega discrecional). Pendientes §7 ampliados a 7 decisiones. **0 cambios en código.**
- 2026-12-08 · Bloque B3 (T4/T5/T6): best/max/min/average por lado, fallback a media FX por lado, chips '—' sin tasa inventada y aviso que nombra el lado que cae. Medido VES/COP: compra 3.498 del libro en vez de la media 3.568,6246 → entrega 28.141,80 (+556,94 Bs). Gate 11 suites · 965 ✓.
- 2026-12-08 · Bloque B4 (T7): casilla «Tercero» funcional (OFF = 0, ON = 25 %), recalculo en vivo sin repintado, aviso obsoleto eliminado, sin persistencia. Base 74: OFF 0/7,4/66,6 · ON 18,5/5,55/49,95. Gate 11 suites · 988 ✓.

---

## 9. Especificación T11 — ANCLA + VARIABLE (acordada 2026-12-08)

Cada corrida del caso tiene **un ancla y una variable**. Nunca cambian las dos a la vez.

| | Forward (el cliente deposita) | Inverso (el cliente quiere recibir) |
|---|---|---|
| **ANCLA** (se fija al inicio, manda en el cálculo) | `Cliente deposita` | `Tú entregas` |
| **VARIABLE** (editable durante la corrida) | `Tú entregas` | `Cliente deposita` |

Reglas:

1. Una corrida = un ancla. Todo el cálculo parte del ancla: `USDT_BRUTO = ANCLA / Rin`, y la variable se deriva de la comisión.
2. Durante la corrida **solo** se edita la VARIABLE, desde el propio «Desglose del caso». Al editarla se recalculan en vivo: `USDT_NETO`, `Plusvalía`, `Tercero`, `Diezmo`, `Neto para mí` y `Tasa pactada`. El ancla **no se toca**.
3. Editar el ANCLA equivale a **abrir una operación distinta**: se recotiza todo y la variable vuelve a su valor calculado.
4. Los dos campos no se modifican en la misma corrida.
5. Se registra exactamente lo que muestran ambos campos. `meta.case` guarda `ancla: 'deposit' | 'delivered'` y `variableEditada: true | false`, junto con `commissionUsd` y `retainedUsd`.
6. Fórmulas con la variable editada (forward): `USDT_BRUTO = depósito/Rin` (no cambia) · `USDT_NETO = entrega/Rout` · `PLUSVALÍA = USDT_BRUTO − USDT_NETO` · `Tercero = round2(base×0,25)` · `Diezmo = round2((base − Tercero)×0,10)` · `Neto = P − Tercero − Diezmo` · `Tasa = entrega/depósito` a 8 decimales.
7. La plusvalía queda descompuesta en `comisión implícita = USDT_BRUTO × c` + `retenido = PLUSVALÍA − comisión implícita`. En el caso de control (VES/COP, depósito 100.000, entrega 28.000): `2,2857 + 0,1175 = 2,4032`.

Tabla de referencia ya medida (forward, Rin 3.500, Rout 1.070, depósito 100.000):

| Entrega (VES) | Plusvalía | Tercero | Diezmo | Neto | Tasa (8 dec) |
|---|---|---|---|---|---|
| 28.125,71 (calculada) | 2,28572 | 0,57 | 0,17 | 1,55 | 0,28125710 |
| 28.000 (editada) | 2,40320 | 0,60 | 0,18 | 1,62 | 0,28000000 |
| 27.500 (editada) | 2,87049 | 0,72 | 0,22 | 1,93 | 0,27500000 |

Alcance de implementación (no ejecutado todavía): `engine.js` (aceptar ancla + variable explícitas), `executeCase` (propagar `ancla`/`variableEditada`/`commissionUsd`/`retainedUsd` a `meta.case`), `app.js` (input en la fila del ancla y en la de la variable del «Desglose del caso», con actualización de spans sin repintar la tarjeta y guard para no perder el foco), suite nueva `webapp/test/test-casos-entrega-fija.js`.
