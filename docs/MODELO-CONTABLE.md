# Modelo contable de ConsuTasas

Este documento describe **lo que está construido hoy** en el libro de ConsuTasas: cómo se registra el dinero, cómo nacen las deudas, cómo se pagan y qué cálculos hace el sistema solo. Está escrito para que lo entienda alguien que no es contador.

Fecha de referencia: **2026-12-22** (rama `feat/ledger-casos`, último commit `e94be68`). Todo lo que figura acá existe en el código. Lo que no existe está marcado como **PENDIENTE** en la sección 15.

## 1. Que problema resuelve

Haces arbitraje de divisas entre varios países (Venezuela, Perú, Colombia, Chile, México, Panamá, Europa): recibes un pago en una moneda y entregas en otra, con un porcentaje de ganancia que tú defines. Cobras una comisión sobre el volumen. De esa ganancia, un 25 % le corresponde a la persona que te manda el trade, y un 10 % del remanente es diezmo para la iglesia. Además mezclas dinero del negocio con dinero tuyo en las mismas cuentas.

El sistema tiene que responder cuatro preguntas, en cualquier fecha:

| Pregunta | Dónde se responde |
|---|---|
| ¿Cuánto tengo y cuánto debo? | Cuentas (§2) + personas (§3) + balance |
| ¿Cuánto le debo a cada persona que me manda trades? | Informe por persona (§10) |
| ¿Gané o perdí este mes? | Corte mensual (§9) |
| ¿Los libros están íntegros? | Distintivo **Cuadre / Descuadre** + cadena de huellas del histórico |

No es una contabilidad para presentar a la autoridad fiscal. Es un libro interno: sirve para decidir, para saber cuánto hay y para que una deuda no se pierda de vista.

Dos principios que el sistema respeta en todo:

- **No inventa datos.** Si falta una tasa, no valoriza y avisa. Si falta un nombre, no reparte: lo deja a la vista en «Sin asignar».
- **Nada aparece ni desaparece.** Cada movimiento tiene una entrada y/o una salida; el dinero cambia de lugar o se convierte en deuda o en resultado.

## 2. Las cuentas

Una cuenta es un lugar concreto donde hay dinero. El libro tiene **16 cuentas: 15 en uso y una archivada**. No hay una cuenta «del negocio» y otra «personal»: el negocio vive dentro de las mismas cuentas y se marca movimiento por movimiento (§6).

| Moneda | Cuenta | Qué es |
|---|---|---|
| USD | Zelle | Cuenta principal en dólares |
| USD | Efectivo USD (el sobre) | Billetes físicos; el único efectivo en uso |
| USD | Zinli | Billetera en dólares |
| USD | Panamá | Cuenta bancaria en dólares |
| USD | Binance | Exchange; el libro lo lleva en USD |
| PEN | Perú | Cuenta principal en soles |
| COP | Colombia | Cuenta principal en pesos colombianos |
| CLP | Chile | Cuenta principal en pesos chilenos |
| MXN | México | Cuenta principal en pesos mexicanos |
| EUR | EUR | Cuenta principal en euros |
| VES | Provincial | Cuenta de paso en bolívares (principal) |
| VES | Mercantil | Cuenta de paso en bolívares |
| VES | Banesco | Cuenta de paso en bolívares |
| VES | Activo | Cuenta de paso en bolívares |
| VES | Venezuela | Cuenta de paso en bolívares |
| VES | Efectivo VES | **Archivada**; no se usa para operar |

Tres hechos que el modelo respeta:

- **Las cinco cuentas activas en bolívares están siempre a cero.** Son cuentas de paso: el dinero entra y sale. Si una aparece con saldo, no es una ganancia: es un movimiento a medias. (La sexta cuenta en bolívares, Efectivo VES, está archivada.)
- **El sobre es el único efectivo en uso.** Son dólares físicos dentro de un sobre. Se cuenta como una cuenta más, con su saldo, no como una caja aparte.
- **Binance se lleva en USD en el libro.** El sistema no tiene una moneda USDT separada: dólar y USDT se tratan 1 a 1.

El saldo de una cuenta no se cambia reescribiendo un número: sale de sumar sus movimientos. La apertura es un asiento fechado (§13). Los saldos de hoy no se copian en este documento porque cambian con cada movimiento; se leen en la pestaña Cuentas.

## 3. Las personas (por pagar / por cobrar)

Una persona es una contraparte: alguien con quien tienes una deuda pendiente, en cualquier dirección. **El saldo no se guarda aparte: se calcula del libro cada vez.** Por eso el informe y la lista nunca muestran cifras distintas.

| Signo del saldo | Significado |
|---|---|
| Positivo | Le debes tú (por pagar) |
| Negativo | Te debe a ti (por cobrar) |
| Cero | Nada pendiente (no aparece en la lista) |

**El reparto es por persona, no un número global.** Cada trade guarda el nombre de quien lo mandó (`meta.case.terceroNombre`). Con ese nombre se arma el saldo:

- **Chiqui (o cualquier nombre).** Acumula el 25 % de la ganancia de los trades que **ella** manda. Se acumula mes a mes y no se paga automático: se paga cuando ella lo pide.
- **Iglesia.** Es la persona fija que acumula el diezmo. No es un fondo tuyo: es una deuda con la iglesia (§4).
- **Sin asignar.** Es el cajón donde cae un trade que tiene tercero pero **no tiene nombre**. La deuda no desaparece: queda a la vista y se puede informar, pero no se sabe de quién es.
- **Cualquier otro nombre.** Acumula su propio 25 %.

**Por cobrar:** un saldo negativo (te deben) nace de un **préstamo** hecho a esa persona (`prestamos()` A/B): el préstamo se registra como un `withdrawal` con `meta.concepto = 'prestamo'` y el cobro (parcial o total) como un `contribution` con `meta.concepto = 'cobro'`. `personLedger` calcula `prestamos` y `cobros` para cada persona, `balance()` expone `receivablesUsd` con lo pendiente de cobrar y el resumen del Balance añade «Por cobrar (préstamos)». Prestar no es un gasto: el tipo A queda fijo en dólares y el B se revalúa con la tasa de hoy de su moneda. Los selectores de cuenta de préstamo y cobro se filtran por la moneda del préstamo (no hay conversión de divisa). Un saldo negativo también puede quedar en libros viejos con sobrepago, pero el modal de pago actual no permite pagar más que la deuda pendiente (§5).

El saldo de una persona se calcula en dólares. Cuando se paga en otra moneda, el pago se convierte con la tasa de ese movimiento (§5).

## 4. Como nace una deuda: el 25 % y el diezmo

En el momento del trade nacen **dos deudas, en dólares**:

| Concepto | Fórmula | Ejemplo con una ganancia de 70 |
|---|---|---|
| Ganancia del trade (base) | `max(plusvalía, 0)` | 70,00 |
| 25 % de quien manda el trade | base × 0,25 | 17,50 |
| Diezmo (iglesia) | (base − 25 %) × 0,10 | 5,25 |
| Neto para ti | base − 25 % − diezmo | 47,25 |

La ganancia del trade es, en un trade normal, **la comisión que cobras sobre el volumen**. Si cambias 1.000 USD y cobras un 7 %, la ganancia son 70 USD. De esos 70, el 25 % (17,50) es de quien te mandó el trade, y el 10 % de lo que queda (5,25) es diezmo.

> **La deuda nace en dólares el día del trade y no se revaloriza.** Aunque el pago se haga en bolívares, la deuda no sube cuando el bolívar se devalúa: la pérdida por devaluación la asume el usuario. No hay revaluación del pasivo.

> **El 25 % se debe siempre que el trade tenga ganancia, aunque tu tesorería esté en pérdida.** Ejemplo: un trade deja 100 de ganancia, así que debes 25. Si al mismo tiempo tus bolívares se devaluaron y perdiste 500, igual debes 25: la persona que manda el trade no maneja tus cuentas ni tus pérdidas.

> **El diezmo es deuda con la iglesia, no una reserva propia.** Se acumula y se paga cuando se junta. Mientras no se pague, el dinero sigue en tu cuenta y la deuda sigue registrada.

**Cuando no hay ganancia**, la base es 0 y por lo tanto el 25 % y el diezmo son 0. La base nunca es negativa: `base = max(plusvalía, 0)`. Si el trade se registró con pérdida, el neto queda negativo (§14).

El motor guarda el valor exacto de cada deuda y redondea solo al mostrar. La comisión se muestra a centavos y el diezmo a milésimos; por eso la suma de las líneas de un informe puede diferir en centavos del total (§14).

## 5. Los pagos (parciales y en cuotas)

Un pago a una persona es un movimiento de salida (`withdrawal`) con `meta.person`. **No es un gasto: baja la deuda.** El dinero sale de la cuenta elegida y la deuda de la persona disminuye en su equivalente en dólares. **La fecha del asiento es siempre hoy**: el modal «Pagar a <persona>» no tiene campo Fecha y la fecha se fija con `todayISO()` al confirmar.

**Se admite pago parcial.** Si debes 100, puedes pagar 50 y quedan 50 pendientes.

**El modal «Pagar a <persona>»** muestra la **«Deuda pendiente»** (solo lectura) y la casilla **«Pagar en cuotas»** desmarcada por defecto:

- **Modo simple (casilla desmarcada):** la fila **«Monto a pagar»** está congelada en la deuda completa (solo lectura, sin input editable). Se elige la **cuenta de la que sale** y «Confirmar pago» registra **un** `withdrawal` por la deuda completa, con `meta.person` y nota «Pago a <persona>». No se puede escribir otro importe. Si la cuenta no tiene saldo, primero se avisa en modal («Cuenta sin saldo») y antes de registrar se pide confirmación («Saldo insuficiente», con «Sí, pagar» / «Cancelar»); «Cancelar» no registra y deja el modal abierto.
- **Modo cuotas (casilla marcada):** desaparece «Monto a pagar» y se despliega la lista **editable** de cuotas. Cada cuota se carga con **«Monto de la cuota»** (en la moneda de la cuenta elegida), la cuenta de la que sale y **«+ Añadir cuota»**; las filas cargadas tienen **«Quitar»** y se renumeran solas. El modal muestra **«Deuda restante después del pago»** y el resumen en vivo **«Deuda: … · Pagas ahora: … · Queda: …»**. Se confirma con **al menos 1 cuota**; los pagos parciales están permitidos. Cada cuota se valora en USD con la tasa de su cuenta (`unitsPerUsd`) y **no puede superar la deuda pendiente**: si la supera se rechaza con el modal de alerta de la app (título «Cuota inválida», motivo «La cuota (…) supera la deuda pendiente (…).»). No hay botón «Recalcular».
- **Al confirmar en cuotas** se registran **todas** las cuotas en orden como `withdrawal` con `meta.person`, cada una con nota «Pago a <persona> (cuota i/N)». Cerrar o cancelar no escribe nada. Si el motor rechaza una cuota a mitad, el modal no se cierra, avisa cuántas entraron («Se registraron 0 de N cuotas: …») y las restantes quedan en la sesión para reintentar sin duplicar.
- **Avisos de saldo y validación:** al elegir una cuenta sin saldo (≤ 0) se avisa («Cuenta sin saldo»); al añadir una cuota cuyo importe nativo supera el saldo de la cuenta se avisa («Saldo insuficiente») pero la cuota **sí** se añade y el pago no se bloquea. Todos los errores de validación (monto ≤ 0, cuenta sin elegir, moneda sin tasa publicada, cuota mayor que la deuda) salen en el modal de alerta de la app, con título «Cuota inválida», «No se pudo registrar» o «No se pudo confirmar el pago», no solo como hint.

**Conversión a dólares.** La deuda está en USD; cada cuota sale en la moneda de su cuenta y se convierte con la tasa de ese movimiento (`out.rateAt`). Por eso un pago de 3.500 bolívares a 100 Bs/USD descuenta 35 USD, no 3.500 dólares. El saldo de la persona y el pasivo global del balance bajan por el valor en dólares del pago.

**El histórico no se borra.** Los pagos quedan en el libro y se muestran siempre en el informe y en el historial, aunque la deuda ya esté en cero.

**Imputación por nombre.** Hoy 'Iglesia' descuenta diezmo y cualquier otro nombre descuenta el 25 %. Un pago **no dice a qué concepto va**: si quieres pagar el 25 % y el diezmo, tienes que hacer dos pagos con nombres distintos. Esa limitación está en §15.

**No hay sobrepago.** El modo simple paga la deuda completa y en cuotas cada cuota se topa contra la deuda pendiente; ya no se puede pagar más de lo debido. Un saldo negativo de una persona hoy nace de un préstamo a su favor, no de un pago de más.

## 6. Negocio y personal

Todas tus cuentas son tuyas. El dinero del negocio no está en una cuenta aparte: vive dentro de las mismas cuentas. Por eso **la marca no va en la cuenta: va en cada movimiento** (`meta.ambito`), con dos valores posibles: negocio o personal.

Cada cuenta muestra tres cifras:

| Cifra | Qué es |
|---|---|
| Saldo | El dinero que hay de verdad en esa cuenta |
| De eso, del negocio | La parte de ese dinero que pertenece al negocio |
| Tuyo | La diferencia: tu parte personal |

El cálculo es una suma de movimientos, no una estimación:

> saldo del negocio de una cuenta = entradas marcadas negocio − salidas marcadas negocio

Los cruces entre las dos mitades son movimientos fechados:

| Movimiento | Qué significa | Efecto |
|---|---|---|
| Dinero personal que entra al negocio | Aporte de capital | Sube el capital del negocio; no es ingreso |
| Dinero del negocio que pasa a tu parte | Retiro | Sale del negocio; no es gasto |
| Dinero que se mueve entre dos cuentas personales | Nada del negocio | Queda fuera y no ensucia el margen |

**Los trades son siempre del negocio.** Un movimiento sin marca (o con una marca desconocida) **no se reparte**: cae en «Sin clasificar» y se muestra en la tarjeta de la cuenta, con su signo (en rojo si es negativo) y siempre que el importe sea distinto de cero. El sistema no le inventa un dueño.

**Si una parte queda negativa**, el signo solo no se entiende; por eso la pantalla lo explica con una línea aparte:

- «Usaste del negocio»: tu parte personal quedó negativa porque el negocio te financió.
- «El negocio usó de lo tuyo»: la parte del negocio quedó negativa porque tú la financiaste.

**Limitación honesta:** el reparto refleja lo que declaras en cada movimiento. Si entra dinero propio sin registrarlo, el sistema no lo adivina.

## 7. La tesoreria: coste promedio, variaciones y descubiertos

La tesorería responde: ¿cuánto vale lo que tengo en cada cuenta y cuánto gané o perdí por tenerlo? Usa el método del **coste promedio ponderado**, cuenta por cuenta. No es FIFO ni LIFO: cada entrada suma unidades y su coste en dólares; cada salida resta al coste promedio del momento.

| Campo | Qué significa |
|---|---|
| `units` | Unidades que hay, **con signo**. Negativo = debes unidades (descubierto) |
| `costUsd` | Lo que costaron esas unidades, **con signo**. En un corto, negativo |
| `avgRate` | Tasa media de coste (`units ÷ costUsd`). Solo en largo; en corto no hay precio de compra |
| `marketUsd` | Valor de hoy: unidades ÷ tasa actual. Si las unidades son negativas, es deuda |
| `unrealized` | No realizada: `marketUsd − costUsd` |
| `realized` | Realizada: lo que ya se cerró |

**Largo (tienes existencias).** Una salida realiza `valor de venta − coste promedio de lo vendido`. Ejemplo: compraste 1.000 PEN a 4 PEN/USD (coste 250 USD); vendes 400 PEN a 3,5 PEN/USD (114,29 USD). El coste de esos 400 era 100 USD, así que realizas **+14,29 USD**.

**Corto o descubierto (entregas lo que no tienes).** Una salida sin existencias **no es una ganancia: es una deuda**. Al abrirse no se realiza nada. Se realiza al cubrirse: `lo que cobraste al vender el corto − lo que pagaste por recomprarlo`. Ejemplo: entregas 500 VES que no tenías a 100 Bs/USD (cobras 5 USD); después compras 500 VES a 120 Bs/USD (pagas 4,17 USD). Realizas **+0,83 USD**.

**Los avisos de descubierto se emiten al final**, mirando cómo termina la cuenta. Si abres un corto y lo cubres en la misma pasada, no queda un aviso falso.

**La apertura heredada sin tasa** (`acc.opening`, un número suelto de cuentas viejas) se valora a la tasa actual y **avisa**. No se ignora en silencio. Si la tasa de una moneda falta, el valor de mercado queda vacío y avisa; no se cuenta como cero.

## 8. Compensar un descubierto

Compensar es comprar la moneda que debes. **No es un movimiento especial:** se registra un `exchange` normal con `meta.compensacion = true`.

- Entra a la cuenta descubierta la moneda que se debía.
- Sale de la cuenta que paga el dinero con que se compra.
- La tasa es la real y se puede editar.
- La diferencia la calcula el motor como variación realizada.

Se puede **compensar parcialmente**: bajas el monto y el resto queda como deuda. Si la cuenta de pago no alcanza, el botón «Compensar» queda bloqueado con un aviso y no se registra nada a medias.

## 9. El corte mensual y las tasas de cierre

El corte responde: ¿cómo fue el mes? Se abre desde **Histórico → Corte mensual** y tiene tres bloques:

| Bloque | Qué muestra |
|---|---|
| Resultado del mes | Trades, volumen, base, 25 %, diezmo y neto |
| Tesorería del mes | Valor al inicio, valor al cierre, variación no realizada, realizada y total |
| Pendiente al cierre | Tercero pendiente, diezmo pendiente y personas con saldo |

**La variación del mes es la diferencia de la NO REALIZADA entre inicio y cierre**, no la del valor de mercado. Razón: si compras moneda durante el mes, el valor de mercado sube por el capital que aportaste; contarlo como resultado confunde aportar con ganar. La no realizada solo se mueve con la tasa. La realizada es la diferencia de lo ya cerrado, y el total es no realizada + realizada.

**Tasas de cierre mensuales automáticas.** Mientras corre el mes, la app guarda la última tasa del mes en la clave de ese mes; al terminar queda la del último día. Al hacer el corte, valora el inicio con la tasa del **mes anterior** y el cierre con la del **mes**. Si falta alguna, usa la tasa actual y **avisa**. El corte muestra de qué fecha es cada tasa. Si miras el mes en curso, el «cierre» es la última tasa guardada, no una tasa futura.

**Cerrar el mes es manual y bloquea los movimientos de ese mes.** El botón «Cerrar mes» guarda el cierre y, desde ese momento, no se aceptan movimientos con fecha de ese mes. No es automático a propósito: cerrar un mes es una decisión, no un efecto de pasar la fecha. La barra de avisos recuerda el mes anterior sin cerrar.

## 10. Los informes

Hay dos informes de persona, según a quién se le deba:

| Informe | Qué muestra |
|---|---|
| Quien manda el trade | Fecha, par, **monto origen / entregado** (los dos en su moneda nativa) y su **comisión generada**. No muestra «25 %» |
| Iglesia (diezmo) | Fecha, par, base, **costos (la comisión 25 %)** y diezmo, con **acumulado del mes** y **total acumulado** |

Los dos tienen el botón **Pagar** arriba y el **histórico de pagos siempre visible**, aunque ya no se deba nada. Las cifras salen del mismo cálculo que la lista de personas: el informe no recalcula por su cuenta.

En el panel de Personas hay un botón **«Historial de pagos»** que permite ver los pagos de cualquiera, **con saldo 0 incluido**, y filtrar por persona. Muestra fecha, persona, monto, cuenta y el equivalente en dólares, con el total al pie.

## 11. Las estadisticas

El botón **«Estadísticas»** de Histórico agrupa por **día, mes o año** y muestra, por periodo: trades, volumen, base, 25 %, diezmo y neto, con una fila de totales.

El gráfico es de **barras en SVG puro**, sin librerías, y tiene un **selector de métrica**: neto, volumen, base, comisión o diezmo. Se muestran hasta 12 barras para que las etiquetas se lean.

Solo entran las operaciones con su caso guardado (`meta.case`). Las operaciones migradas de la versión vieja no entran (§15).

## 12. Las alertas y su regla de oro

Arriba de todo hay una **barra compacta de una línea** con el resumen y un botón **Ver** (por ejemplo, `⚠ 2 alertas de cuenta · Ver`). Si no hay nada que avisar, la barra no aparece. «Ver» abre el **modal «Alertas de cuenta»** con las tarjetas. El resumen concatena con « · » los grupos que tengan algo, en este orden: alertas de cuenta, movimientos sin cuenta, movimientos sin contrapartida y avisos del mes anterior.

| Alerta | Estado | Qué hace |
|---|---|---|
| Cuenta en negativo | Construida | Dice cuánto falta y ofrece **Registrar aporte** o **Flujo interno**; los dos abren el modal de capital |
| Mes anterior sin tasa de cierre | Construida | Aviso informativo, sin botón: el corte de ese mes usará la tasa de hoy |
| Mes anterior sin cerrar | Construida | Recuerda que cerrarlo bloquea registrar movimientos de ese mes |
| Movimiento sin cuenta | Construida | Tarjeta informativa, sin botón: una pata existente con `account` nulo o vacío (`alertasMovimientos`) |
| Movimiento sin contrapartida | Construida | Tarjeta informativa, sin botón: un movimiento de dos patas (`operation`, `transfer`, `exchange`) al que le falta `in` o `out`. El tipo `legacy` queda fuera a propósito |
| Superávit sin origen | **PENDIENTE** | Dinero que entra al negocio sin salir de una cuenta tuya. No existe todavía (§15) |

> **Regla de oro: un aviso debe desaparecer cuando su problema desaparece.** Las alertas se calculan cada vez desde el estado actual; no hay botón de «ya lo vi» ni un pendiente que se cierre a mano. Si el saldo vuelve a cero, el aviso desaparece. Cuando la causa deja de existir, el aviso desaparece. Un aviso que sobrevive a su causa enseña a ignorar los avisos.

Los avisos del mes anterior solo miran el **mes inmediatamente anterior**; un mes más viejo sin cerrar no aparece en la barra (§14).

## 13. El saldo inicial

El saldo inicial de cada cuenta es **un asiento más del libro**: tipo `opening`, con fecha y encadenado. Lo que se guarda no es un número suelto que se pueda reescribir: es un movimiento.

Para ajustar el saldo, cada tarjeta de cuenta trae el botón **«Ajustar saldo»**, que abre el modal **«Ajustar saldo · <cuenta>»**: muestra **«Saldo actual»** (solo lectura), pide el **«Nuevo saldo»** que debería haber (delta = nuevo − actual) y el **«Ámbito»** («Del negocio» o «Mío personal»). Un hint vivo indica «Sin cambios.», «Se añadirán +…», «Se quitarán …» o «Escribe un número.»; «Guardar» queda deshabilitado cuando no hay delta. Al guardar, la app calcula la diferencia y postea **un asiento por la diferencia**, con toast `<Cuenta>: añadidos <importe>` o `<Cuenta>: quitados <importe>`:

- Si el saldo sube: un asiento `opening` por la diferencia (nota «Saldo inicial / ajuste de apertura»).
- Si el saldo baja: un `withdrawal` por la diferencia (nota «Ajuste de apertura (baja)»; una apertura solo puede sumar).

El asiento queda en el histórico con su fecha y su huella. **La cadena de huellas** funciona así: cada movimiento lleva una huella calculada con su contenido y la huella del movimiento anterior. Si alguien cambia un monto, la huella deja de coincidir y la cadena se rompe a la vista. El saldo inicial ya no queda fuera de esa cadena (salvo la apertura heredada de cuentas viejas, que se trata en §14).

Las cuentas viejas todavía pueden traer `acc.opening` como número suelto; la tesorería lo valora a la tasa actual y avisa (§14).

## 14. Defectos conocidos que quedan

| # | Defecto | Qué pasa | Impacto |
|---|---|---|---|
| 1 | Un trade con pérdida no reconcilia | Base 0, 25 % 0, diezmo 0, pero neto negativo | La fila no cumple `base − 25 % − diezmo = neto`. El neto sí muestra la pérdida. Se puede provocar con los importes fijos, fijando una entrega mayor que el valor del depósito |
| 2 | Líneas del informe redondeadas | Cada línea se muestra a centavos y el total se calcula exacto | La suma de las líneas puede diferir del total en centavos |
| 3 | Avisos solo del mes anterior | No mira meses más viejos | Un mes viejo sin cerrar no aparece en la barra |
| 4 | Apertura heredada sin tasa | `acc.opening` numérico se valora a la tasa actual | El coste y la no realizada de cuentas viejas pueden quedar aproximados; el sistema avisa |
| 5 | Foto del cierre | Al cerrar un mes se guardan los saldos de hoy, no los del último día del mes | El corte no usa esa foto (recalcula desde los movimientos), pero la foto guardada no es la del cierre |
| 6 | Fórmula vieja en el código | `computeOperation` calcula el diezmo sin restar el 25 % | Ninguna pantalla la usa (solo pruebas), pero sigue en `app.js`: dos verdades para el mismo impuesto |
| 7 | Pago a «Sin asignar» | Se puede pagar el cajón | La deuda baja sin identificar al acreedor |

## 15. Lo que NO esta construido

Todo lo que sigue está **PENDIENTE**. No existe en el código de hoy; no lo busques en las pantallas. (Los préstamos y las alertas de movimiento sin cuenta / sin contrapartida ya están construidos: se describen en §3 y §12.)

### PENDIENTE — Reparto de un pago entre concepto tercero y diezmo

Hoy un pago se imputa **por nombre**: 'Iglesia' descuenta diezmo y cualquier otro nombre descuenta el 25 %. Un pago no dice a qué concepto va. Si quieres pagar las dos cosas, hay que hacer dos pagos con nombres distintos. Falta que un pago pueda repartirse entre los dos conceptos.

### PENDIENTE — Operaciones pagadas con varias cuentas de origen

Hoy una operación es **un solo par de cuentas**: una de entrada y una de salida. Si el cliente paga con dos cuentas, hay que registrar la operación en varias partes (o varias operaciones). No hay un movimiento que reparta el pago entre cuentas.

### PENDIENTE — Aviso de superávit sin origen

El diseño preveía un aviso cuando entra dinero al negocio sin que salga de ninguna cuenta tuya. **Hoy no está construido**: la barra detecta cuentas en negativo, movimientos sin cuenta o sin contrapartida y los avisos del mes anterior. Si entra dinero sin origen, el sistema no lo marca.

### PENDIENTE — Operaciones migradas de la v1

Las operaciones de la versión vieja se conservan como `legacy`, con su dato original, pero no tienen `meta.case`: **no generan 25 % ni diezmo, no salen en informes ni estadísticas ni en el corte**. Migrarlas desde la interfaz es opcional; se copian como movimientos `legacy` sin cuentas (conteo propio) y no entran en la contabilidad de casos. Si se quiere que cuenten, hay que decidirlo y construir el puente.

### No está construido y es a propósito

Estas dos cosas no son tareas pendientes: son decisiones tomadas.

- **Revaluación del pasivo.** La deuda nace en dólares y no se revaloriza (§4).
- **Cierre automático del mes.** Cerrar es manual y bloquea; la barra solo recuerda (§9).

## 16. Correcciones de esta sesion (2026-12-22)

- **Reversas contables completas.** La reversa hereda `meta.ambito` y `rateAt` del original, copia `meta.case` con los importes negados y marca `reversalOf` (en `meta.case` y en `meta`), de modo que resta en pasivos, personas, estadísticas y corte. El conteo de trades usa signo (+1 normal, −1 reversa) y las filas de detalle no duplican el trade original. Una segunda reversa del mismo movimiento se bloquea con el modal de alerta «Reversa ya existente».
- **`executeCase` no hereda la cuenta del depósito.** Si `deliverAccount` no viene o es nulo, la pata de salida queda externa (`account: null`), nunca apunta a la cuenta donde entró el depósito.
- **Respaldo con `integrity`.** El JSON exportado añade `integrity = { algo: 'sha256', value }` sobre el JSON canónico de `settings`, `accounts`, `movements` y `periods`. La importación valida forma, cadena de hashes, numeración, settings, cuentas, periodos e integridad; un respaldo antiguo sin `integrity` sigue admitiéndose si pasa las demás validaciones. El rechazo se muestra en toast y en el modal de alerta de la app («Respaldo rechazado», botón «Entendido»), y la importación es atómica: trabaja sobre una copia y no reemplaza el libro si falla la validación o el guardado.
- **`sinMarca` negativo visible.** La tarjeta de una cuenta muestra la línea «Sin clasificar» siempre que el importe sin marca sea distinto de cero, con su signo y en rojo si es negativo; no se oculta ni se trata como cero.
- **Migración v1 atómica.** La migración de `consumo_operations` se aplica sobre un clon del libro y solo se publica y guarda si todos los movimientos se añaden sin error; un fallo no deja migración parcial.
- **Conversión sugerida operativa.** En el desglose del caso, las sugerencias por saldo insuficiente («Usar esta conversión») abren el modal de confirmación propio de la app («Convertir») y registran el `exchange` real mediante `createExchange`; no son solo texto informativo.

## 17. Nube y sincronizacion

El libro se puede respaldar y compartir entre dispositivos con un Worker propio (`consutasas-sync`) y una base **D1 `consutasas-ledger`** (binding `DB`, esquema en `workers/sync-worker/schema.sql`). La nube **no recalcula contabilidad**: no valida diezmos, terceros, saldos ni tasas; solo guarda los movimientos y la configuración, valida su forma y la cadena de hashes con las mismas reglas del motor, y los devuelve tal cual. Todo lo que se ve en pantalla (saldos, personas, corte, tesorería, pasivos) lo sigue calculando `engine.js` en el navegador.

| Pieza | Que es |
|---|---|
| `movements` (D1) | Libro append-only. El cliente nunca elige `seq` ni `hash`: el Worker lee la cabeza, asigna `seq = head.seq + 1`, encadena `prevHash` y calcula `hash = sha256(canonicalJson({seq,date,type,in,out,note,meta,prevHash}))` con el **mismo** `canonicalJson` + SHA-256 que `engine.js` (mismo registro `{...campos, prevHash, hash, id:'mv-<seq>'}`). |
| `client_id` | Idempotencia del alta: reintentar el mismo POST (`POST /ledger/movement`) devuelve `duplicate:true` con el movimiento ya guardado y no hace crecer el libro. `client_id` es `NULL` en los movimientos del bootstrap. |
| `meta_doc` + `meta_history` | `settings`, `accounts` y `periods` viven como un único documento con `rev` monótono y **compare-and-swap** sobre `baseRev`. Si dos dispositivos escriben a la vez, el que llega tarde recibe `409 rev_conflict` con `current {rev, payload}` y la UI ofrece **adoptar la de la nube** o **sobrescribirla con la confirmación explícita** (re-envía con `baseRev = current.rev`). Cada cambio deja copia en `meta_history` (se podan las últimas 50 revisiones). |
| Bootstrap | `POST /ledger/bootstrap` solo se acepta mientras la nube no tiene `meta_doc` (nube vacía): sube `{payload, movements}` del libro local tal cual, con sus hashes, y valida la cadena completa antes de escribir. Si ya está inicializada responde `409 already_initialized` y se ofrece **Traer libro** (`downloadAll`) en vez de pisar nada. |
| Export | `GET /ledger/export` devuelve `consutasas/v2` con `integrity` y `manifest` con la misma forma/valores que `CTEngine.manifest()` (`chainOk`, `chainHead`, `counts`, `periodsClosed`, `liabilitiesAccrued`); `CTEngine.importState` lo acepta sin cambios. |
| Cola offline y estado local | En el navegador viven `ct_sync_token`, `ct_sync_state` (`lastSeq`, `lastHash`, `lastRev`, `lastSyncAt`, `lastError`, `conflict`, `localDivergent`, `remoteEmpty`, `status`), `ct_sync_queue` (FIFO de pendientes `{clientId, input, refHash?, refClientId?, localHash, attempts, lastError}`) y `ct_sync_meta_dirty`. El `input` encolado es el movimiento normalizado sin `seq/prevHash/hash/id`. Las mutaciones se capturan solas envolviendo `appendMovement`/`executeCase`/`save`; nada se encola durante un pull/rebuild interno. `ct_sync_url` permite override local de la URL del Worker (tests/local). |
| Reconstrucción | Un pull incremental (`GET /ledger?since=lastSeq&metaSince=lastRev`, paginado de a 500 con `hasMore`) valida continuidad (`prevHash` del primero === `lastHash`); si no enlaza o la nube se reinició pide un full pull desde `since=0`. El libro local se rearma como **confirmados (nube) + pendientes (cola FIFO re-aplicada con `engine.appendMovement` en un estado clonado)**, resolviendo reversas por `refHash`/`refClientId` y parcheando `meta.reversalOf` y el prefijo `note` (`REVERSA #N`). La cadena resultante debe pasar `engine.verifyChain`. Un rechazo del Worker (`period_closed`, `reversal_exists`, `invalid_*`, `meta_required`, `payload_too_large`, `413`, etc.) deja el pendiente marcado con el motivo real y la UI permite **Descartar pendiente** (con confirmación) para no congelar la FIFO; `red`/`5xx`/`busy` se reintentan con backoff. |
| Estados de sync | `unconfigured` (sin token: cero requests), `idle`, `syncing`, `pending` (N), `offline`, `unauthorized` (401: token inválido), `conflict` (meta con rev remota nueva y cambios locales), `local_divergent`, `error`. `syncNow()` corre pull→push cola→push meta con un mutex que impide solapar operaciones; el pull también se dispara al iniciar (si hay token), al volver `visibilitychange`/`online`, tras encolar y con **Sincronizar ahora**. |
| `local_divergent` | Guard contra pérdida silenciosa: si el libro local tiene movimientos propios no confirmados/no encolados o su parte confirmada no es prefijo exacto de la cadena de la nube, y la nube **no** está vacía, **no se aplica el rebuild** ni se toca el libro local; se pasa a `local_divergent` con motivo. La UI del modal **Nube** ofrece dos acciones explícitas con confirmación propia: **Reemplazar mi libro por el de la nube** (primero descarga un respaldo JSON local con `exportState`; si el respaldo falla se aborta, y recién luego `downloadAll()`) o **Desvincular este dispositivo**. Con nube vacía, en cambio, sigue ofreciendo **Subir libro de este dispositivo**. |
| Conflicto de meta | Cuando `ct_sync_meta_dirty` está activo y la nube tiene una `rev` distinta, o el `PUT /ledger/meta` devuelve `rev_conflict`, no se pisa nada: estado `conflict` con el `current` guardado. El usuario decide adoptar la configuración remota (re-reconstruye pendientes sobre `meta` de la nube) o sobrescribir con la local (tras confirmación). |
| Reinicio y desvinculación | **Reiniciar libro** descarga/archiva el respaldo, borra el libro local y, si había token, **desvincula el dispositivo** (`clearToken` + limpieza de estado/cola): la nube conserva su copia y el pull no deshace el reinicio. El modal **Nube** tiene además **Desvincular este dispositivo** (borra `ct_sync_token` y estado/cola de sync; el libro local no se toca). Si un ciclo de sync está en vuelo, el reinicio espera a que asiente antes de barrer. |
| Importar con token | Si se importa un respaldo JSON con un token configurado, primero se valida/guarda el respaldo y recién con éxito se reinicia el estado de sync (`lastSeq=0`, sin cola, `meta_dirty` limpio); el siguiente pull detecta la divergencia y pide decisión explícita en vez de mezclar o fallar con `invalid_chain`. |

El Worker **no** guarda tasas, no consulta Binance/BCV, no calcula saldos ni deuda y no modifica
movimientos: es transporte + validación de forma/cadena + CAS de configuración. El bot de tasas y el
libro son sistemas separados (ver `docs/CADUCIDADES.md`: el libro no depende de tokens caducables).

> Documento de estado. Describe lo que hay construido a la fecha y lo que falta.

Fecha: 2026-12-22.
