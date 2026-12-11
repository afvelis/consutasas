# Modelo contable de ConsuTasas

## 1. Que problema resuelve

Haces arbitraje de divisas entre varios paises (Venezuela, Peru, Colombia, Chile, Panama, Mexico, Europa): recibes un pago en una moneda y entregas en otra, con un porcentaje de ganancia que tu defines. Cobras un 25 % de la plusvalia a favor de la persona que te manda el trade, y tambien haces operaciones personales al 0 %. Mezclas dinero personal con dinero del negocio. No eres contador.

Este modelo tiene que responder cuatro preguntas, en cualquier fecha:

| Pregunta | Como se responde |
|---|---|
| Cuanto tengo y cuanto debo | Saldos por cuenta + saldos por persona |
| Cuanto le debo a cada persona que me manda trades | Informe por persona (§9) |
| Gane o perdi este mes | Corte mensual (§8) |
| Los libros estan bien | Suma de todo = cero (§7d) |

No se presenta a la autoridad fiscal. Se quiere igual que cumpla normas contables, porque un libro que cuadra es el unico que sirve para decidir.

## 2. Las cuentas

Una cuenta es un lugar concreto donde hay dinero tuyo hoy. Son 15 cuentas reales, con saldo medido el 2026-12-11. Cada una de estas cuentas muestra ademas cuanto de su saldo es del negocio y cuanto tuyo (§6).

| Moneda | Cuenta | Saldo 2026-12-11 |
|---|---|---|
| USD | Zelle | 593 |
| USD | Sobre de efectivo | 455 |
| USD | Zinli | 20 |
| USD | Panama | 0 |
| USDT | Binance | 36 |
| PEN | Peru | 1000 |
| CLP | Chile | 336480 |
| COP | Colombia | 0 |
| MXN | Mexico | 0 |
| EUR | Europa | 0 |
| VES | Provincial | 0 |
| VES | Mercantil | 0 |
| VES | Banesco | 0 |
| VES | Activo | 0 |
| VES | Venezuela | 0 |

Dos hechos que el modelo tiene que respetar:

- **Las cinco cuentas en bolivares estan siempre a cero.** Son cuentas de paso: el dinero entra y sale. Nunca tienes bolivares en efectivo. Si una aparece con saldo, no es una ganancia: es un movimiento a medias.
- **El sobre es el unico efectivo que tienes.** Son dolares fisicos dentro de un sobre. Se cuenta como cuenta, con su saldo, no como caja aparte.

Referencias de control:

| Concepto | Valor |
|---|---|
| Patrimonio total medido | 1.728,64 USD |
| Tasas usadas en esa medicion | snapshot 2026-11-26 |
| Antiguedad de esas tasas | 15 dias |
| Capital inicial declarado por ti | 2.000 USD |
| Diferencia | 271,36 USD |

Esa diferencia de 271,36 USD **no se puede explicar hoy**: no habia registro, asi que no se sabe si fue perdida, gasto o retiro. El modelo no debe inventarle una causa; debe dejarla como diferencia a explicar cuando exista historial.

**Restriccion operativa real:** para Binance solo usas Provincial y Mercantil. Vender bolivares para comprar USDT solo desde Provincial; comprar bolivares vendiendo USDT puede usar Mercantil. Decision tomada: el sistema **avisa, no prohibe**.

## 3. Las personas

Una persona es una contraparte: alguien con quien tienes una deuda pendiente, en cualquier direccion. Una sola lista, con saldo y signo.

| Signo del saldo | Significado |
|---|---|
| Positivo | Le debes tu (ej. el 25 % acumulado de Chiqui) |
| Negativo | Te debe a ti (ej. el contador que se llevo bolivares, la persona de Peru cuyo encargo pagaste) |

Los cuatro casos reales:

- **Chiqui.** Es la persona con la que trabajas siempre; la buscas por ese nombre cuando vas a pagarle. Su saldo es el 25 % de la plusvalia de los trades que **ella** manda. Se acumula mes a mes. No se paga automatico: se paga cuando ella lo pide. Tiene que poder pedir un informe verificable y recibirlo (§9).
- **El contador.** Le prestas bolivares y te repone despues en USDT, en USD en efectivo o en los mismos bolivares. Mientras no reponga, te debe a ti.
- **La persona de Peru.** Le pagas cosas en Venezuela con bolivares de tu cuenta; ella decide si te paga por Chile o por Colombia. El dinero esta "en transito": tu ya lo pagaste, ella lo tiene. Contablemente es una **cuenta por cobrar** (plata que salio de tu bolsillo y todavia no volvio), no un gasto.
- **La iglesia.** El diezmo es una **deuda con la iglesia**, no un fondo propio. Se acumula en el sistema y se paga cuando se junta. Su saldo es positivo (le debes), igual que Chiqui. Al pagar, sale de la cuenta elegida y el saldo baja.

**Regla clave: un prestamo no es un gasto.** Un prestamo es dinero que te deben y que va a volver. Si se registra como gasto, el margen del mes miente: pareces mas pobre de lo que eres y el resultado del mes queda mal.

**Como se paga a Chiqui (y como se paga el diezmo).** El dinero para pagar el 25 % y el diezmo **ya esta** en las cuentas del sistema, porque salio de las ganancias. Las dos son deudas, no reservas propias del usuario: el 25 % es una deuda con una persona concreta y el diezmo es una deuda con la iglesia. Mientras no se pague, el dinero sigue en la cuenta y la deuda sigue registrada: el saldo de Chiqui queda en positivo y no se toca ninguna otra cosa. Al pagar, sale de la cuenta que elijas y el pasivo reservado baja por el mismo monto. No aparece ni desaparece dinero: se mueve de lugar y se cancela la deuda.

## 4. Los prestamos

Un prestamo es dinero que sale de tu cuenta y que va a volver. Nunca es un gasto (§3): si se registra como gasto, el margen del mes miente. Se puede prestar a **cualquier persona**, no solo al contador.

Hay **dos tipos** de prestamo, y hay que elegir uno al crear el prestamo:

**Tipo A - tasa fija: la deuda queda cerrada el dia que prestas.** Prestas 10.000 bolivares y fijas la tasa en 1.000 bolivares por dolar, asi que la deuda son 10,00 USD. Se define desde el principio en que se cobra: dolares en efectivo o USDT. La deuda **no cambia** aunque el bolivar se mueva despues. Si el bolivar se derrumba tu ganas; si se dispara pierdes; pero se pacto y no se renegocia.

**Tipo B - tasa abierta: la deuda se cierra el dia que cobras.** Pagas 20.000 bolivares de un condominio por otra persona. La deuda queda en 20.000 bolivares. Esa persona decide si paga por Peru o por Colombia. El dia que cobras, conviertes 20.000 bolivares a la tasa de ese dia y le dices cuanto tiene que depositar; el dinero entra por esa cuenta. Aqui no fijaste nada al prestar: fijas la tasa el dia que cobras. Eso es un arbitraje.

**Los tres datos que guarda todo prestamo:**

| Dato | Tipo A | Tipo B |
|---|---|---|
| Que salio de tu cuenta | 10.000 bolivares | 20.000 bolivares |
| En que se convierte la deuda | 10,00 USD, fijado | 20.000 bolivares, abierto |
| En que se espera cobrar | USD efectivo o USDT | PEN o COP, lo decide la otra persona |

**El resultado del prestamo.** Al cobrar, el sistema compara lo que salio (valorado en USD el dia que salio) con lo que entro. La diferencia es **ganancia o perdida del prestamo**, y se registra como resultado propio del prestamo, no como ingreso de una operacion normal. Ejemplo:

| Momento | Dolar | Los 20.000 Bs valen | Resultado |
|---|---|---|---|
| Prestamo | 1.000 | 20 USD | — |
| Cobro, un mes despues | 1.250 | 16 USD | Pierdes 4 |
| Cobro, si el dolar baja | 800 | 25 USD | Ganas 5 |

**Estado del prestamo:** pendiente (no ha vuelto) o cobrado. Mientras este pendiente, aparece en la lista de personas con saldo **negativo** (te debe a ti), segun §3.

**Como se registra un prestamo (confirmado):**

- Se registra **en bolivares del dia**. Ejemplo: anota "contador me debe 10.000 bolivares = 10 USDT".
- Desde el principio se fija **en que se cobra**: 10 USDT, o 10 USD en efectivo. La persona sabe desde el primer momento que debe devolver dolares, no bolivares.
- Si presta en **otra moneda**, cobra **esa misma moneda**. La tasa no importa.
- **Excepcion - Chiqui.** A ella si le entregas bolivares y te los devuelve en **bolivares**, el mismo dia o al dia siguiente, **a la tasa del dia de la devolucion**. Es el unico caso en que un prestamo en bolivares se cobra en bolivares.

## 5. Las tres patas

Una **pata** es un lado de una operacion. La regla es unica: toda operacion tiene patas y **suman cero**. Nada aparece ni desaparece; solo cambia de lugar o se convierte en resultado.

| Pata | Que es | Donde va |
|---|---|---|
| 1 | Lo que sale de una cuenta tuya | Sale de esa cuenta |
| 2 | Lo que entra a otra cuenta tuya | Entra a esa cuenta |
| 3 | La diferencia | Ganancia (positiva) o Perdida (negativa) |

Las patas pueden estar en monedas distintas. Para poder compararlas, cada pata se valora en USD usando la tasa registrada en el movimiento. El cuadre exacto, al centavo, es **por moneda**: dentro de cada moneda, lo que sale y lo que entra cuadran. Sumar cuentas de monedas distintas sin valorarlas no es una comprobacion valida.

Ejemplo verificado con el motor, sobre una plusvalia de 310,95:

| Concepto | Monto | Como se obtiene |
|---|---|---|
| Plusvalia | 310,95 | Lo que ganas entre lo que entregas y lo que recibes, valorado en USD |
| Tercero (25 %) | 77,74 | 25 % de la plusvalia |
| Diezmo | 23,321 | 10 % del remanente **despues** de restar el tercero, no 10 % de la base |
| Neto para ti | 209,889 | 310,95 − 77,74 − 23,321 |

Esa cascada ya funciona en el motor. Cuando no hay tercero, el paso del tercero vale cero y la cascada sigue igual.

**Confirmado por ti: el 25 % se calcula sobre la plusvalia BRUTA del trade**, el total generado, no sobre la plusvalia neta de gastos. De tu resto sale el diezmo; cualquier otro costo sale de tu ganancia.

**Cuando hay perdida**, la tercera pata es negativa y aparece como perdida. No hay casos especiales, ni formulas alternativas, ni excepciones por moneda.

**Regla de la perdida: la base es `base = max(plusvalia, 0)`.** La plusvalia es la ganancia de la operacion; si esa resta da negativa, se toma como 0. Si la plusvalia es cero o negativa, la base es 0 y por lo tanto **tercero = 0 y diezmo = 0**. La plusvalia no depende de que haya comision: una operacion Zelle con comision 0 % igual genera plusvalia por el margen, y en la entrega fijada la plusvalia la fija el usuario. El 25 % y el diezmo solo nacen de plusvalia positiva: si no ganaste, no hay nada que repartir ni que reservar.

Esta regla **ya esta implementada en el motor** (`Math.max(plusvalia, 0)` en cada rama de calculo) y se verifico ejecutandolo: con plusvalia positiva la cascada cuadra al centavo (base − tercero − diezmo = neto). Lo que todavia no cuadra es la fila cuando hay perdida (§11, defecto extra).

## 6. Personal y negocio

Todas tus cuentas son personales: son tuyas y las usas para mover dinero tuyo y dinero ajeno. El dinero del negocio no esta en una cuenta aparte, vive dentro de las mismas cuentas. Por eso la marca no va en la cuenta: va en **cada movimiento**. Un solo campo, con dos valores posibles: negocio o personal.

**Reparto por cuenta.** Cada cuenta muestra dos cifras:

| Cifra | Que es |
|---|---|
| Saldo total fisico | El dinero que hay de verdad en esa cuenta |
| De eso, del negocio | La parte de ese dinero que pertenece al negocio |

La diferencia entre las dos es tu parte personal. Ejemplo:

```
Zelle
  Tiene        593,00 USD
  Del negocio  500,00
  Tuyo          93,00
```

El calculo es una suma, no una estimacion:

> saldo del negocio de una cuenta = suma de las entradas marcadas negocio − suma de las salidas marcadas negocio

Los cruces entre las dos mitades son siempre movimientos fechados:

| Movimiento | Que significa | Efecto |
|---|---|---|
| Dinero personal que entra a la parte del negocio | Aporte de capital | El capital del negocio sube; no es ingreso |
| Dinero del negocio que pasa a tu parte | Retiro | Sale del negocio; no es gasto |
| Dinero que se mueve entre dos cuentas personales | Nada del negocio | Queda fuera y no toca el margen |

El tercer caso es el que hay que proteger: mandas plata a tu mujer en Colombia al 0 %. Eso no es una operacion del negocio, no genera ingreso ni gasto, y **no debe ensuciar el margen** (el margen es la ganancia real del negocio en el periodo). Si se registra como operacion del negocio, el mes miente dos veces: infla el volumen y ensucia el resultado.

**Limitacion honesta:** el reparto refleja lo que el usuario declara, no lo que el programa adivine. Si mete dinero propio sin registrarlo, el sistema no lo detecta.

## 7. Las cinco alertas

| Alerta | Cuando salta | Que dice el sistema |
|---|---|---|
| a) Saldo insuficiente | Una salida deja una cuenta por debajo de cero | Ya existe y funciona |
| b) Movimiento sin contrapartida | Algo entra o sale sin que se sepa de donde | Nada entra ni sale sin decir de donde |
| c) Superavit sin origen | Entra dinero que no salio de ninguna cuenta del negocio | "Entraron N USDT al negocio que no salieron de ninguna cuenta del negocio; los aportas como capital o los retiras?" |
| d) No cuadra | La suma de todos los saldos no da cero | Algo esta mal: hay una pata sin registrar o un monto mal puesto |
| e) El sobre en negativo | El sobre de efectivo queda por debajo de cero | Se permite y se avisa en rojo: un sobre fisico no entrega billetes que no tiene |

La alerta (b) es una decision tomada: si registras una operacion sin elegir cuenta de entrada o de salida, el sistema **NO impide guardarla**, pero avisa: "esta operacion no toco ninguna cuenta, el dinero no se movio". Se avisa y no se bloquea porque hay dias en que todavia no se sabe por donde entro el dinero, y bloquear obligaria a inventar una cuenta.

La alerta (c) es un caso real: aparece dinero en el negocio que no viene de ninguna cuenta tuya. Solo hay dos respuestas legitimas, aportarlo como capital o retirarlo; el sistema no elige por ti, pregunta.

La alerta (d) es la red de seguridad de todo el modelo: si toda operacion tiene patas que suman cero, la suma de todos los saldos —cuentas y personas, con signo— tiene que dar **cero**. Si no da cero, no es un redondeo: es un error de registro.

La alerta (e) es sobre el sobre de efectivo, y la decision es **permitir y avisar, nunca bloquear**. El sobre **puede** quedar negativo: el sistema lo permite y lo marca en rojo. Un sobre fisico no puede entregar billetes que no tiene, asi que un saldo negativo **no** significa que falte dinero: significa que falta un registro. Hay tres casos posibles: (1) se entrego de mas; (2) un pago salio de dos cuentas y se cargo todo al sobre; (3) se registro la salida antes que la entrada.

Aqui hay un detalle que hay que decir claro: las patas pueden estar en monedas distintas. Para poder compararlas, cada pata se valora en USD usando la tasa registrada en el movimiento. El cuadre exacto, al centavo, es **por moneda**: dentro de cada moneda, lo que sale y lo que entra cuadran. Sumar cuentas de monedas distintas sin valorarlas no es una comprobacion valida.

### Los pendientes de compensar

**Los pendientes no son avisos que pasan: son una lista.**

Una alerta que aparece y desaparece se olvida. Por eso las alertas de los tipos (b), (c) y (e) —operacion sin cuenta, superavit sin origen y cuenta en negativo— no son mensajes sueltos: se acumulan en un panel de **Pendientes de compensar**, con un contador visible en la cabecera (por ejemplo "3 pendientes"). El usuario las encuentra cada vez que entra, hasta que dejan de existir.

| Pendiente | Se resuelve cuando |
|---|---|
| El sobre esta en −45 | Se registra de donde salieron esos 45 |
| Esta operacion no toco ninguna cuenta | Se le asigna la cuenta |
| Entraron 400 USDT sin origen | Se aportan como capital o se retiran |

**Regla confirmada: el pendiente se borra SOLO cuando el problema ya no existe.** No hay boton de "cerrar" ni de "ya lo vi": si el saldo vuelve a cero o se asigna la cuenta, el pendiente desaparece por si mismo. Asi no depende de que el usuario se acuerde de limpiarlo.

## 8. El corte mensual

> **El diezmo es un pasivo reservado, no un gasto operativo.** Un pasivo reservado es plata apartada que hay que entregar y que por tanto ya no es tuya, aunque siga en tu cuenta. En el caso del diezmo, ese pasivo es una **deuda con la iglesia**; el resto de los pasivos reservados son deudas con personas concretas (por ejemplo, el 25 % de Chiqui). Un gasto operativo es lo que te cuesta operar (comisiones, envios, transporte). Por eso el diezmo **no** se mezcla con los egresos: en el corte va **arriba y aparte**, en su propia linea, porque es deuda con la iglesia que hay que entregar. Si se suma a los egresos, el resultado del mes parece mejor de lo que es.

Un corte mensual es el resumen de un mes concreto. Son seis numeros, ni uno mas:

| Numero | Que mide |
|---|---|
| Ingresos del mes | Todo lo que entro como ingreso del negocio |
| Egresos del mes | Lo que salio como gasto operativo del negocio (sin el diezmo) |
| Resultado | Ganancia o perdida del mes |
| 25 % acumulado pendiente a esa fecha | Lo que se debe a Chiqui y a las demas personas que mandan trades |
| Diezmo acumulado pendiente | **Pasivo reservado**, no gasto: deuda con la iglesia acumulada y todavia no saldada |
| Volumen movido | Cuanto dinero paso por tus manos, aunque no fuera tuyo |

Volumen no es ganancia: mover mucho dinero en un mes no dice nada del resultado. Se informa igual, porque mide el tamano de la operacion.

**Hoy nada de esto existe.** `accountBalance` (engine.js:1294) no acepta fechas y no hay ninguna funcion con rango de fechas en el motor. Todo lo que hay es un saldo a hoy, sin periodo.

## 9. El informe por persona

El informe responde una pregunta concreta: cuanto le debes a esta persona entre estas dos fechas, y como se llego a ese numero. Ejemplo (cifras ilustrativas):

```
Chiqui - del 1 al 30 de noviembre
  Trades registrados        25
  Plusvalia generada        25,00 US$
  Tu 25 %                    6,25 US$
  Pagado                     0,00
  Pendiente                  6,25 US$
```

Cada linea se puede verificar: los trades registrados son una lista con nombre y fecha, la plusvalia es la suma de esos trades, el 25 % se calcula sobre esa suma, lo pagado son los pagos registrados, y lo pendiente es la resta. Chiqui puede pedir el informe y comprobar linea por linea que no hay nada inventado.

Para que esto exista hace falta que cada operacion sepa **quien** la mando. Hoy no lo sabe (§11, defecto 1).

## 10. El asiento de saldo inicial

Un **asiento** es una linea del libro: fecha, cuentas que toca, montos y motivo. Hoy la apertura de cada cuenta es un simple numero editable (app.js:3459, `acc.opening = v`) que cambia el saldo sin registro, sin fecha, sin hash y sin romper `verifyChain`.

Consecuencia: se puede mover el saldo de una cuenta y el libro sigue diciendo que esta integro. `verifyChain` comprueba que la cadena de asientos no fue alterada; la apertura editable queda fuera de esa cadena, asi que es un hueco por donde se puede cambiar el pasado sin dejar rastro.

Debe pasar a ser un **asiento fechado y encadenado, una sola vez**:

> Saldo inicial al 2026-12-11: Zelle 593, Sobre 455, Zinli 20, Binance 36, Peru 1000 PEN, Chile 336480 CLP, resto 0.

Encadenado significa que el asiento lleva una huella (hash) calculada sobre su contenido mas la huella del asiento anterior. Si alguien cambia un monto, la huella deja de coincidir y la cadena se rompe a la vista. Fechado y unico significa que la foto inicial se toma una vez y no se retoca: todo lo que venga despues son movimientos con fecha.

## 11. Defectos conocidos que hay que corregir

| # | Defecto | Donde esta | Que pasa hoy |
|---|---|---|---|
| 1 | No identifica persona | engine.js:1352, `res.liabilities.tercero +=` | El motor acumula **un solo numero global** de tercero. `meta.case` tiene 18 campos y ninguno dice quien mando el trade. El formulario de Casos no tiene campo de nombre: solo montos, cuentas propias, la casilla "Tercero (25 %)" y una observacion de texto libre que no se puede filtrar ni agrupar. Por eso el informe de §9 no se puede emitir. |
| 2 | Pierde centavos por redondeo | ramas de escenario del motor | El motor redondea el tercero a 2 decimales y no guarda el valor exacto. Medido: 25 trades con base 1,01 → el sistema acumula 6,25 cuando el 25 % real es 6,3125. Se pierden 0,0625 en 25 trades; en un ano de operacion, mas. |
| 3 | Dos calculos distintos del diezmo | motor vs app.js:162-186 `computeOperation` | El motor hace 10 % de (base − tercero). La pestana heredada "Operaciones" hace 10 % de la plusvalia completa, **sin restar el tercero**. Dos verdades para el mismo impuesto: una de las dos esta mal y el usuario no puede saber cual. |
| 4 | Basura decimal | acumulado del diezmo | El diezmo acumulado de 25 × 0,075 da 1,8749999999999993 en vez de 1,875. Es el error clasico de guardar decimales en coma flotante; se ve feo y no cuadra al centavo. |
| extra | No reconcilia en perdida | el caso de prueba con perdida de 50 | En una perdida de 50 el motor devuelve base = 0 pero neto = −50, asi que la fila no reconcilia consigo misma: neto ≠ base − tercero − diezmo. La identidad de las tres patas no se sostiene en ese caso. |

## 12. Decisiones cerradas y pendientes

### Decisiones cerradas (confirmadas por el usuario)

| Decision | Resultado |
|---|---|
| Prestamos | Se registran en bolivares del dia; se fija al prestar si se cobra en USDT o en USD efectivo; si se presta otra moneda se cobra esa misma; unica excepcion: Chiqui devuelve bolivares a la tasa del dia de la devolucion |
| Base del 25 % | Plusvalia bruta del trade |
| Diezmo | Deuda con la iglesia; se acumula y se paga cuando se junta |
| Operacion sin cuenta asignada | Se avisa, no se bloquea |
| Sobre de efectivo en negativo | Se permite y se avisa, no se bloquea |

### Lo que queda abierto

Ninguna decision pendiente por ahora. Las que aparezcan se anotaran aqui antes de escribir codigo.

> Documento de diseno. No describe el codigo actual: describe lo que hay que construir.
