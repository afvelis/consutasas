# Plan de prueba manual — ConsuTasas (versión `e94be68`, rama `feat/ledger-casos`)

Este documento es para que **lo ejecutes tú**, a mano, intentando **romper** la aplicación.
No hay que instalar nada ni escribir comandos: todo se hace con el ratón y el teclado en el navegador.

Al final hay dos secciones que importan: **criterios de aprobación** (qué tiene que cumplirse
para pasar a producción) y **cómo reportarme un fallo**.

Son **243 pasos** repartidos en 14 bloques. La copia para leer cómoda en el navegador (y en el móvil) está en
`https://ads-sense-cheapest-farms.trycloudflare.com/dist/e2e/plan.html`; la versión de referencia, la que se
versiona, es `docs/PLAN-PRUEBA-MANUAL.md`.

---

## Cómo leer este documento

- Cada paso tiene un número (**P1**, **P2**…) y sus líneas:
  `Acción` (lo que haces), `Qué debes ver` (lo que debería pasar), `Fallo si` (la señal de que algo está mal) y, en B13, `Repórtame` (qué datos enviar si falla).
- **Un paso = una acción.** Si un paso te pide dos cosas, es un fallo del documento: avísame.
- No hay que marcar nada mientras ejecutas. Al final de cada bloque hay una línea
  «Si todo el bloque pasa: marca [x]»: esa sí la marcas tú, sólo si **todos** los pasos del bloque pasaron.
- Cuando un paso diga **«anota»**, apunta el dato (papel o nota del móvil). Lo vas a necesitar más adelante.

### Cinco cosas que tienes que saber antes de empezar

1. **La prueba va en una ventana de incógnito.** El libro (cuentas, movimientos, deudas) se guarda
   **dentro de ese navegador**. En incógnito arranca vacío y, al cerrar la ventana, todo lo que hagas
   desaparece: **tu libro real no se toca**.
2. **Los avisos flotantes** («Zelle: añadidos US$ 200,0000», «Operación registrada (movimiento #5).»…)
   salen **abajo, en el centro de la pantalla**, y duran unos 3 segundos. Si no los ves, se han ido:
   repite la acción. Los modales de aviso y de confirmación son propios de la app (no diálogos nativos
   del navegador).
3. **Los títulos de las tarjetas y las cabeceras de las tablas se ven en MAYÚSCULAS** por el estilo de la
   app, aunque el texto real sea «Ajustar saldo» o «Comisión 25 %». En este plan uso el texto real y,
   cuando importa, aclaro que en pantalla se ve en mayúsculas.
4. **Formato de los importes:** se usa el formato de Venezuela (punto para los miles, coma para los
   decimales) y el dólar se muestra con **4 decimales** por debajo de 1.000 («US$ 12,3400») y con **2
   decimales** a partir de 1.000 («US$ 1.234,00»). Los bolívares llevan «Bs», los soles «S/».
5. **Las tasas cambian cada minuto** (las publica un bot). Por eso casi ningún paso te da un importe
   cerrado: te da **la cuenta exacta** que debe cumplirse con las cifras que veas en pantalla.

### Los nombres exactos que vas a ver

- Pestañas: **Casos · Cuentas · Balance · Histórico · Tasas**.
- Las 5 cuentas de dólares: **Zelle · Panamá · Binance · Efectivo USD · Zinli**.
- Las de bolívares: **Efectivo VES** (nace *archivada*) · **Provincial · Mercantil · Banesco · Activo · Venezuela**.

---

## Índice de bloques

- **B0 — Preparación** (P1–P10)
- **B1 — Saldos iniciales (apertura)** (P11–P24)
- **B2 — Negocio y personal** (P25–P34)
- **B3 — Un trade con 25 %** (P35–P53)
- **B4 — Personas, informe y pagos** (P54–P73)
- **B5 — Tesorería y descubierto** (P74–P93)
- **B6 — Corte mensual** (P94–P106)
- **B7 — Estadísticas** (P107–P118)
- **B8 — Préstamos** (P119–P141)
- **B9 — Las cinco alertas** (P142–P160)
- **B10 — Intentar romperlo** (P161–P196)
- **B11 — Integridad final** (P197–P209)
- **B12 — Móvil** (P210–P222)
- **B13 — Nube / sincronización** (P223–P243)
- **Criterios de aprobación**
- **Cómo reportarme un fallo**

---

## B0 — Preparación

Objetivo: abrir la app con un libro limpio, comprobar que arranca en cero y aprender a reiniciar la
prueba si algo se ensucia.

> **Cómo reiniciar si algo se ensucia:** cierra **todas** las ventanas de incógnito (la ventana entera,
> no la pestaña), abre otra de incógnito y entra otra vez a la misma dirección. Vuelves a tener el libro
> vacío. Si quieres empezar de cero, repite desde **P1**.

**P1.** Abre una ventana de incógnito en el túnel
**Acción:** Abre una ventana de incógnito (Chrome/Edge: menú ⋮ → «Nueva ventana de incógnito»; Firefox: Ctrl+Shift+P) y escribe en la barra de direcciones `https://ads-sense-cheapest-farms.trycloudflare.com`
**Debes ver:** La app «ConsuTasas» abierta en la pestaña «Casos», con el distintivo «Cargando…» al lado del título.
**Fallo si:** No carga, sale un error de red, o aparece un libro con movimientos (señal de que NO estás en incógnito).

**P2.** Espera a que lleguen las tasas
**Acción:** Quédate mirando la cabecera hasta 10 segundos, sin tocar nada.
**Debes ver:** El distintivo «Cargando…» se sustituye por algo como «Reciente · 3 min · bot» (también vale «Aceptable» o «Desactualizado») y al lado aparece «Caracas: AAAA-MM-DD HH:MM».
**Fallo si:** Sigue en «Cargando…», dice «Sin datos», o nunca aparece la hora de Caracas.

**P3.** Anota la frescura de las tasas
**Acción:** Anota en tu hoja el texto exacto del distintivo y la hora de Caracas.
**Debes ver:** Un texto con la forma «<estado> · <minutos> min · <origen>».
**Fallo si:** No hay nada que anotar (entonces ya falló P2).

**P4.** Comprueba que el libro arranca vacío
**Acción:** Pulsa la pestaña «Histórico».
**Debes ver:** «Sin movimientos con estos filtros.» en la lista, y al pie de la tarjeta «MES Y RESPALDO» (título en mayúsculas) la línea «✔ Cadena de hashes: íntegra · 0 movimientos».
**Fallo si:** Hay cualquier movimiento o la cadena dice «ALTERADA».

**P5.** Cuenta las cuentas
**Acción:** Pulsa la pestaña «Cuentas» y cuenta las tarjetas (una tarjeta por cuenta, con el nombre de la cuenta como título).
**Debes ver:** 16 tarjetas: Zelle, Panamá, Binance, Efectivo USD, «Efectivo VES (archivada)», Perú, Colombia, Chile, México, EUR, Zinli, Provincial, Mercantil, Banesco, Activo, Venezuela.
**Fallo si:** Falta alguna, sobra alguna, o alguna tarjeta tiene saldo distinto de cero.

**P6.** Comprueba que las 16 cuentas están a cero
**Acción:** Recorre las 16 tarjetas y lee la línea que lleva la moneda y el tipo (por ejemplo «USD · banco · US»).
**Debes ver:** Todas a cero: «US$ 0,0000», «Bs 0,0000», «S/ 0,0000», «$ 0,0000» o «€ 0,0000».
**Fallo si:** Alguna tarjeta muestra un importe distinto de 0.

**P7.** Comprueba el distintivo de cuadre
**Acción:** Pulsa la pestaña «Balance» y mira el título de la primera tarjeta.
**Debes ver:** «RESUMEN» (mayúsculas por estilo) con un distintivo verde que dice «Cuadre» a su lado. El texto real es «Cuadre»: el estilo pone en mayúsculas los títulos, no las etiquetas.
**Fallo si:** Dice «Descuadre» (en rojo).

**P8.** Comprueba los totales en cero
**Acción:** En esa misma tarjeta, lee las casillas «Activos», «Pasivos (diezmo + tercero)» y «Patrimonio».
**Debes ver:** Las tres en «US$ 0,0000».
**Fallo si:** Alguna muestra un número distinto de 0 o un guion «—».

**P9.** Comprueba que no hay deudas, capital ni préstamos
**Acción:** Baja por la pestaña «Balance» y lee las tarjetas «PERSONAS», «TESORERIA» (en la app va sin tilde) y «PRESTAMOS».
**Debes ver:** Personas: «POR PAGAR» → «Nada pendiente.» y «POR COBRAR» → «Nadie te debe.»; Tesoreria: «Sin capital registrado.»; Prestamos: «Sin prestamos registrados.». Y **arriba de las pestañas** no debe verse la fila de alertas («⚠ … alerta de cuenta»).
**Fallo si:** Aparece alguna persona, algún capital, algún préstamo o la fila de alertas.

**P10.** Aprende a reiniciar la prueba
**Acción:** Cierra TODAS las ventanas de incógnito y abre una nueva de incógnito con la misma dirección.
**Debes ver:** Otra vez todo a cero, 0 movimientos (como en P4 y P6).
**Fallo si:** La ventana nueva trae los movimientos anteriores (entonces NO estabas en incógnito: vuelve a P1 antes de seguir).

**Si todo el bloque pasa: marca [x]**

---

## B1 — Saldos iniciales (apertura)

Objetivo: fijar saldos con «Ajustar saldo» y comprobar que cada cambio deja un asiento fechado en el
Histórico, que repetir el mismo valor no crea nada y que bajar un saldo crea un **retiro** (no borra el
asiento anterior).

> **Actualizado 2026-12-22:** ya no existe la tarjeta «Editar apertura». El saldo se ajusta con el botón **«Ajustar saldo»** que está en cada tarjeta de cuenta. Abre el modal **«Ajustar saldo · <cuenta>»** con «Saldo actual» (solo lectura), el campo «Nuevo saldo» (se teclea el saldo deseado; delta = nuevo − actual), el selector «Ámbito» («Del negocio» / «Mío personal») y los botones «Guardar» / «Cancelar». El hint vivo dice «Sin cambios.» si el número es igual al actual, «Se añadirán +…» si sube, «Se quitarán …» si baja o «Escribe un número.» si el campo queda vacío; «Guardar» solo se habilita con un delta distinto de 0.
>
> «Ajustar saldo» significa «quiero que esta cuenta **tenga** este saldo». La app calcula sola la diferencia contra el saldo actual: si sube, registra una **apertura** (`opening`); si baja, registra un **retiro** (`withdrawal`, nota «Ajuste de apertura (baja)»). Al guardar, el toast es `<Cuenta>: añadidos <importe>` o `<Cuenta>: quitados <importe>`.

**P11.** Encuentra el botón de ajuste
**Acción:** En «Cuentas», busca la tarjeta «Zelle» y mira los botones que trae.
**Debes ver:** Un botón «Ajustar saldo» dentro de la tarjeta de Zelle (junto a «Hacer primaria» / «Archivar» o los que correspondan a esa cuenta). No existe ninguna tarjeta «Editar apertura».
**Fallo si:** La tarjeta no tiene «Ajustar saldo» o todavía aparece una tarjeta «EDITAR APERTURA».

**P12.** Abre «Ajustar saldo» de Zelle
**Acción:** Pulsa «Ajustar saldo» en la tarjeta de Zelle.
**Debes ver:** El modal «Ajustar saldo · Zelle» con «Saldo actual» = «US$ 0,0000», el campo «Nuevo saldo» precargado con `0`, el selector «Ámbito» («Del negocio» inicialmente), el hint «Sin cambios.» y los botones «Guardar» (deshabilitado) y «Cancelar».
**Fallo si:** El modal no abre o le falta alguno de esos controles (o no trae el nombre de la cuenta en el título).

**P13.** Escribe el saldo 200
**Acción:** En «Nuevo saldo» escribe `200`.
**Debes ver:** El hint cambia a «Se añadirán +US$ 200,0000» y el botón «Guardar» se habilita.
**Fallo si:** El campo no acepta el número o el hint no cambia.

**P14.** Guarda el saldo
**Acción:** Pulsa «Guardar».
**Debes ver:** El modal se cierra, sale el aviso flotante «Zelle: añadidos US$ 200,0000» y la tarjeta de Zelle muestra «US$ 200,0000».
**Fallo si:** No sale aviso, o el saldo no queda en 200.

**P15.** Comprueba el asiento en el Histórico
**Acción:** Pulsa la pestaña «Histórico».
**Debes ver:** Un movimiento «#1 · <fecha de hoy> · Apertura», con la línea «Entra 200 USD · Zelle», la valoración «@ 1,0000» y la nota «Saldo inicial / ajuste de apertura».
**Fallo si:** No hay movimiento, el número no es #1, o la fecha no es la de hoy.

**P16.** Repite el MISMO valor
**Acción:** Vuelve a «Cuentas» → «Ajustar saldo» en Zelle → escribe `200` otra vez.
**Debes ver:** El hint dice «Sin cambios.» y «Guardar» está deshabilitado; **ningún** asiento nuevo (pulsa «Cancelar» para cerrar).
**Fallo si:** Se crea un movimiento (por pequeño que sea) o «Guardar» se habilita con el mismo saldo.

**P17.** Confirma que no se creó nada
**Acción:** Vuelve a «Histórico» y cuenta los movimientos (mira la cifra de la línea «✔ Cadena de hashes: … movimientos»).
**Debes ver:** Sigue habiendo exactamente **1** movimiento.
**Fallo si:** Hay 2.

**P18.** Baja el saldo a 150
**Acción:** «Cuentas» → «Ajustar saldo» en Zelle → escribe `150` en «Nuevo saldo» → «Guardar».
**Debes ver:** Antes de guardar el hint dice «Se quitarán US$ 50,0000»; al guardar sale el aviso «Zelle: quitados US$ 50,0000» y el saldo queda en «US$ 150,0000».
**Fallo si:** El saldo no queda en 150 o no hay aviso.

**P19.** Comprueba que la bajada es un retiro y que no borra nada
**Acción:** Ve a «Histórico» y mira los dos primeros movimientos.
**Debes ver:** «#1 … Apertura» sigue ahí; aparece «#2 · <fecha de hoy> · withdrawal» con «Sale 50 USD · Zelle» y la nota «Ajuste de apertura (baja)».
**Fallo si:** El asiento #1 desapareció, o el #2 no es un retiro de 50, o el sistema creó una apertura en vez de un retiro.

**P20.** Comprueba la línea de apertura, créditos y débitos
**Acción:** En la tarjeta de Zelle, lee la línea «Apertura · créditos · débitos».
**Debes ver:** «US$ 200,0000 · +0,00 · −50,00» (la apertura sigue siendo 200; lo que bajó está en débitos).
**Fallo si:** Los tres números no son esos.

**P21.** Abre Panamá con 100
**Acción:** En «Cuentas» → «Ajustar saldo» en la tarjeta Panamá → «Nuevo saldo» `100` → «Guardar».
**Debes ver:** Aviso «Panamá: añadidos US$ 100,0000»; Panamá en «US$ 100,0000»; en el Histórico aparece el «#3 … Apertura».
**Fallo si:** El saldo no queda en 100 o el asiento no es el #3.

**P22.** Abre Perú con 1.000 soles
**Acción:** «Ajustar saldo» en la tarjeta Perú → «Nuevo saldo» `1000` → «Guardar».
**Debes ver:** Aviso «Perú: añadidos S/ 1.000,00»; Perú en «S/ 1.000,00»; asiento «#4 … Apertura».
**Fallo si:** El saldo no queda en «S/ 1.000,00» o el asiento no es el #4.

**P23.** Abre Provincial con 500.000 bolívares
**Acción:** «Ajustar saldo» en la tarjeta Provincial → «Nuevo saldo» `500000` → «Guardar».
**Debes ver:** Aviso «Provincial: añadidos Bs 500.000,00»; Provincial en «Bs 500.000,00»; asiento «#5 … Apertura».
**Fallo si:** El saldo no queda en «Bs 500.000,00» o el asiento no es el #5.

**P24.** Cuadra el total
**Acción:** Pestaña «Balance» → tarjeta «ACTIVOS POR MONEDA»: suma a mano los valores «≈ US$ …» de cada moneda (USD, PEN, VES) y compáralos con «Activos» del «RESUMEN».
**Debes ver:** «Activos» = suma de los «≈ US$ …» (puede diferir en céntimos por el redondeo del formato). El distintivo sigue en «Cuadre».
**Fallo si:** La suma no coincide, aparece «— sin tasa —» en USD/PEN/VES, o el distintivo dice «Descuadre».

**Si todo el bloque pasa: marca [x]**

---

## B2 — Negocio y personal

Objetivo: separar, dentro de una misma cuenta, lo que es **del negocio** y lo que es **tuyo**, y
comprobar que el sistema lo explica cuando sacas más personal del que hay.

**P25.** Elige una cuenta limpia
**Acción:** «Cuentas» → en la tarjeta «Binance» pulsa «Ajustar saldo».
**Debes ver:** El modal «Ajustar saldo · Binance» con «Saldo actual» = «US$ 0,0000» y el campo «Nuevo saldo» precargado con `0`.
**Fallo si:** El campo trae otro número.

**P26.** Mete 100 del negocio
**Acción:** En «Nuevo saldo» escribe `100`, deja «Ámbito» = «Del negocio» y pulsa «Guardar».
**Debes ver:** Hint «Se añadirán +US$ 100,0000»; aviso «Binance: añadidos US$ 100,0000»; saldo «US$ 100,0000».
**Fallo si:** El saldo no queda en 100.

**P27.** Lee el reparto
**Acción:** En la tarjeta de Binance, busca la línea «De eso, del negocio».
**Debes ver:** «US$ 100,0000 · Tuyo: US$ 0,0000».
**Fallo si:** Los importes no son esos, o la línea «Usaste del negocio» ya aparece (no debe aparecer).

**P28.** Mete 60 tuyos
**Acción:** «Ajustar saldo» en Binance → «Nuevo saldo» `160`, «Ámbito» = «Mío personal», «Guardar».
**Debes ver:** Hint «Se añadirán +US$ 60,0000» y aviso «Binance: añadidos US$ 60,0000»; saldo «US$ 160,0000»; la línea «De eso, del negocio» pasa a «US$ 100,0000 · Tuyo: US$ 60,0000».
**Fallo si:** El reparto no es 100 / 60.

**P29.** Saca más personal del que hay
**Acción:** «Ajustar saldo» en Binance → «Nuevo saldo» `50`, «Ámbito» = «Mío personal», «Guardar».
**Debes ver:** Hint «Se quitarán US$ 110,0000» y aviso «Binance: quitados US$ 110,0000»; saldo «US$ 50,0000» y, debajo de «De eso, del negocio», una línea nueva «Usaste del negocio» con «US$ 50,0000» en rojo.
**Fallo si:** No aparece la línea «Usaste del negocio», o el importe no es 50.

**P30.** Comprueba el signo del reparto
**Acción:** Lee la línea «De eso, del negocio» de Binance.
**Debes ver:** «US$ 100,0000 · Tuyo: US$ -50,0000» (el negativo en rojo).
**Fallo si:** El personal no es negativo o el del negocio cambió.

**P31.** Comprueba que la suma cuadra
**Acción:** Suma a mano: «del negocio» + «Tuyo».
**Debes ver:** 100 + (−50) = **50**, que es exactamente el saldo de la cuenta («US$ 50,0000»).
**Fallo si:** La suma no da el saldo.

**P32.** Comprueba la línea «Sin clasificar»
**Acción:** Mira si en la tarjeta de Binance aparece la línea «Sin clasificar».
**Debes ver:** **No** aparece: todos los asientos de esta cuenta llevan ámbito puesto.
**Fallo si:** Aparece «Sin clasificar» con un importe distinto de cero.

**P33.** Comprueba el Histórico
**Acción:** Ve a «Histórico» y mira los movimientos #6, #7 y #8 (los tres de Binance).
**Debes ver:** Uno de apertura de 100, uno de apertura de 60 y un retiro de 110 (con nota «Ajuste de apertura (baja)»).
**Fallo si:** Los importes no son 100, 60 y 110, o falta alguno.

**P34.** Comprueba que nada más cambió
**Acción:** «Balance»: mira el «RESUMEN».
**Debes ver:** El distintivo sigue en «Cuadre» y no aparece la fila de alertas (el reparto negativo es del dueño, no del saldo).
**Fallo si:** Aparece «Descuadre» o una alerta de cuenta.

**Si todo el bloque pasa: marca [x]**

---

## B3 — Un trade con 25 %

Objetivo: registrar un caso P2P con tercero, comprobar que el 25 % se aplica **en el momento** de marcar la
casilla, que el nombre viaja al movimiento y que «Cancelar» revierte todo.

> El par que viene seleccionado por defecto es **VES/PEN** con el modo **«Me depositan PEN → entrego Bs»**:
> el cliente te deposita **soles** y tú entregas **bolívares**.

**P35.** Abre la pestaña Casos y lee el estado
**Acción:** Pulsa «Casos».
**Debes ver:** Tarjeta «PARES» con los botones «USD/USD (Zelle)», «VES/PEN», «VES/COP», «VES/CLP», «VES/MXN», «PEN/COP», «PEN/CLP», «COP/CLP» y «+ Agregar par»; debajo, «CASO VES/PEN» con cuatro botones de modo y, activo, «Me depositan PEN → entrego Bs».
**Fallo si:** No hay pares, o el par activo no es VES/PEN.

**P36.** Escribe el monto del caso
**Acción:** En el campo «Cliente deposita: PEN» (así se llama la etiqueta encima del campo «Monto») escribe `1000`.
**Debes ver:** Aparece la tarjeta «DESGLOSE DEL CASO» con el depósito en soles y la entrega en bolívares.
**Fallo si:** No aparece el desglose o sale un aviso de error de cotización.

**P37.** Revisa las cuentas del caso
**Acción:** Mira los selectores «Cuenta donde entra el depósito» y «Cuenta desde la que sales lo entregado».
**Debes ver:** «Perú · primaria» en el primero y «Provincial · primaria» en el segundo, y en el desglose las filas «Cuenta del depósito: Perú» y «Cuenta de la entrega: Provincial».
**Fallo si:** Están vacíos, apuntan a otra cuenta, o el desglose dice «— externo —».

**P38.** Anota el desglose SIN tercero
**Acción:** Anota los cuatro importes del desglose: «Plusvalía», «Diezmo (10 %)», «Tercero (25 %)» y «Neto para mí».
**Debes ver:** «Tercero (25 %)» = «US$ 0,0000» (la casilla del tercero está desmarcada).
**Fallo si:** «Tercero (25 %)» es distinto de 0 sin haber marcado la casilla.

**P39.** Comprueba la aritmética sin tercero
**Acción:** Con calculadora, comprueba: Diezmo = 10 % de la Plusvalía; Neto = Plusvalía − Diezmo.
**Debes ver:** Las dos cuentas dan el importe que muestra el desglose (admite ±0,01 por redondeo).
**Fallo si:** No cuadra por más de un céntimo.

**P40.** Marca la casilla del tercero
**Acción:** Marca la casilla «Tercero (25 % de la base)».
**Debes ver:** Se abre el modal «¿A NOMBRE DE QUIÉN?» y, en la casilla, aparece el texto « · Chiqui».
**Fallo si:** No se abre el modal, o el texto de la casilla no se actualiza.

**P41.** Comprueba el modal del nombre
**Acción:** Mira el contenido del modal.
**Debes ver:** Un campo «Nombre» que ya dice «Chiqui», el texto «Por defecto Chiqui. Cámbialo si el trade lo manda otra persona.» y los botones «Aceptar» y «Cancelar».
**Fallo si:** El campo está vacío o falta alguno de los dos botones.

**P42.** Comprueba que el 25 % se aplicó YA
**Acción:** Sin cerrar el modal, mira el desglose de detrás.
**Debes ver:** «Tercero (25 %)» ya **no** es 0 y vale el 25 % de la «Plusvalía».
**Fallo si:** Sigue en 0 hasta pulsar «Aceptar».

**P43.** Acepta el nombre
**Acción:** Pulsa «Aceptar».
**Debes ver:** El modal se cierra y el desglose sigue mostrando el 25 % aplicado.
**Fallo si:** El modal no se cierra o el 25 % desaparece.

**P44.** Comprueba la aritmética CON tercero
**Acción:** Con calculadora: Tercero = 25 % de la Plusvalía; Diezmo = 10 % de (Plusvalía − Tercero); Neto = Plusvalía − Tercero − Diezmo.
**Debes ver:** Las tres cuentas dan lo que muestra el desglose (admite ±0,01).
**Fallo si:** No cuadra, o el Neto sube al marcar el tercero (tiene que bajar).

**P45.** Abre el modal de confirmación
**Acción:** Pulsa «Registrar operación».
**Debes ver:** El modal «✔ CONFIRMAR OPERACIÓN DE CAMBIO» con los dos campos «Cliente deposita» y «Tú entregas», el desglose («Tasa pactada», «USDT bruto», «USDT neto», «Plusvalía», «Diezmo (10 %)», «Tercero (25 %)», «Neto para mí») y los botones «Confirmar y registrar» y «Cancelar».
**Fallo si:** No se abre, o faltan importes.

**P46.** Comprueba que el modal dice lo mismo que el desglose
**Acción:** Compara los importes del modal con los del desglose.
**Debes ver:** «Cliente deposita» = «S/ 1.000,00» y «Tú entregas» = el mismo importe en Bs que el desglose; «Tercero (25 %)» y «Neto para mí» idénticos.
**Fallo si:** Cambia algún importe entre las dos pantallas.

**P47.** Confirma y registra
**Acción:** Pulsa «Confirmar y registrar».
**Debes ver:** El aviso «Operación registrada (movimiento #N).», el modal se cierra y el botón del formulario pasa a decir «Iniciar nueva operación».
**Fallo si:** Sale un error, o el botón sigue diciendo «Registrar operación» sin haber registrado nada.

**P48.** Comprueba el movimiento en el Histórico
**Acción:** Pulsa «Histórico» y busca el movimiento #N.
**Debes ver:** «#N · <fecha de hoy> · operation», con las dos patas («Entra 1.000 PEN · Perú» y «Sale <importe> VES · Provincial»).
**Fallo si:** No existe, tiene una sola pata, o las cuentas no son Perú y Provincial.

**P49.** Comprueba que el movimiento lleva el nombre
**Acción:** En esa misma tarjeta, lee la línea «Caso».
**Debes ver:** «VES/PEN BA · plusvalía <importe> · neto <importe> · tercero: Chiqui».
**Fallo si:** No aparece «tercero: Chiqui».

**P50.** Comprueba las cuentas después del trade
**Acción:** Ve a «Cuentas» y mira Perú y Provincial.
**Debes ver:** Perú = «S/ 2.000,00» (1.000 de apertura + 1.000 del depósito) y Provincial = 500.000 menos lo entregado. El Histórico no perdió ningún asiento.
**Fallo si:** Los saldos no cuadran con los dos importes del movimiento.

**P51.** Prepara otro caso sin registrar y prueba «Cancelar»
**Acción:** Vuelve a «Casos», escribe `10` en «Monto» y marca otra vez la casilla «Tercero (25 % de la base)».
**Debes ver:** Se abre el modal «¿A NOMBRE DE QUIÉN?» y el desglose ya aplica el 25 %.
**Fallo si:** No pasa nada al marcar la casilla.

**P52.** Cancela el nombre
**Acción:** Pulsa «Cancelar» en el modal.
**Debes ver:** La casilla queda **desmarcada**, el texto « · Chiqui» desaparece y «Tercero (25 %)» vuelve a «US$ 0,0000».
**Fallo si:** La casilla sigue marcada, o el 25 % sigue aplicado.

**P53.** Comprueba que Cancelar devolvió los importes
**Acción:** Mira «Diezmo (10 %)» y «Neto para mí» del desglose.
**Debes ver:** El diezmo vuelve a ser el 10 % de toda la Plusvalía y el Neto sube respecto a cuando el tercero estaba aplicado.
**Fallo si:** Los importes no vuelven a los de P38/P39.

**Si todo el bloque pasa: marca [x]**

---

## B4 — Personas, informe y pagos

Objetivo: ver la deuda del tercero en Personas, comprobar el informe (y que **no** aparece el «25 %»),
pagar en dos cuotas desde dos cuentas distintas y ver los dos asientos en el Histórico.

> Lo que el sistema te debe a ti no se guarda en ningún sitio: se **deriva** de los trades registrados.

> **Actualizado 2026-12-22:** el modal «Pagar a <persona>» cambió. Ya no tiene campo «Fecha», ni botón «Recalcular», ni «Restante», ni «Monto a pagar» editable. Empieza en modo simple (deuda completa, solo lectura) y al marcar «Pagar en cuotas» muestra la lista editable de cuotas con «Monto de la cuota», «+ Añadir cuota», «Quitar», «Deuda restante después del pago» y el resumen «Deuda / Pagas ahora / Queda». La fecha del asiento es siempre hoy.

**P54.** Abre Personas
**Acción:** Pestaña «Balance» → tarjeta «PERSONAS».
**Debes ver:** «POR PAGAR» con una fila para «Chiqui» y otra para «Iglesia», cada una con su importe; «POR COBRAR» con «Nadie te debe.».
**Fallo si:** Chiqui o Iglesia no aparecen (con un trade con tercero tienen que estar las dos).

**P55.** Comprueba la deuda de Chiqui
**Acción:** Anota el importe de Chiqui y compáralo con el «Tercero (25 %)» del desglose del caso (paso P44).
**Debes ver:** El mismo importe (±0,01): es el 25 % de la plusvalía de ese trade.
**Fallo si:** No coincide.

**P56.** Abre el informe de Chiqui
**Acción:** En la fila de Chiqui, pulsa «Informe».
**Debes ver:** El modal «INFORME: CHIQUI» con las casillas «Comisión total», «Pagado» y «Pendiente» (grande) y una tabla.
**Fallo si:** El modal no abre o no tiene esas tres casillas.

**P57.** Comprueba las columnas del informe
**Acción:** Lee las cabeceras de la tabla del informe.
**Debes ver:** Exactamente `Fecha | Par | Monto origen / Entregado | Comisión generada`, con una fila por trade (la del trade de B3).
**Fallo si:** Las columnas son otras o falta la fila del trade.

**P58.** Comprueba que NO aparece el «25 %»
**Acción:** Recorre con la vista todo el modal del informe de Chiqui buscando el texto «25 %».
**Debes ver:** **No** aparece por ninguna parte (ni en títulos ni en columnas; se llama «Comisión generada»).
**Fallo si:** Aparece «25 %» en el informe de Chiqui.

**P59.** Comprueba «Pagos registrados» con cero pagos
**Acción:** Baja por el informe hasta la sección «Pagos registrados».
**Debes ver:** «Sin pagos registrados.».
**Fallo si:** Hay pagos (todavía no pagaste nada) o la sección no existe.

**P60.** Compara con el informe de Iglesia
**Acción:** Cierra el informe («Cerrar») y abre el «Informe» de Iglesia.
**Debes ver:** Un informe distinto: casillas «Acumulado de <mes>», «Total acumulado», «Pagado», «Pendiente» y una tabla con `Costos (comisión 25 %)`. Ese «25 %» es **esperado** aquí (es el diezmo, otra deuda): no lo reportes como fallo.
**Fallo si:** El informe de Iglesia es igual al de Chiqui.

**P61.** Abre el pago de Chiqui
**Acción:** Cierra el informe y, en la fila de Chiqui, pulsa «Pagar».
**Debes ver:** El modal «Pagar a Chiqui» con «Deuda pendiente» (solo lectura, el importe de P55), la casilla «Pagar en cuotas» desmarcada, la fila «Monto a pagar» con la misma deuda (solo lectura, importe congelado), el selector «Cuenta de la que sale» (Zelle por defecto), el mensaje «Deuda completa: pulse Confirmar pago.» y los botones «Confirmar pago» y «Cancelar». No hay campo «Fecha», ni «Recalcular», ni «Restante».
**Fallo si:** Falta alguno de esos controles, hay un campo «Fecha», o «Monto a pagar» no trae la deuda completa.

**P62.** Activa «Pagar en cuotas»
**Acción:** Marca la casilla «Pagar en cuotas».
**Debes ver:** Desaparece la fila «Monto a pagar»; aparece «Monto de la cuota» precargado con la deuda restante en la moneda de la cuenta, el botón «+ Añadir cuota», la lista «Sin cuotas todavía.», «Deuda restante después del pago: US$ <deuda>» y el resumen «Deuda: US$ <deuda> · Pagas ahora: US$ 0,0000 · Queda: US$ <deuda>»; «Confirmar pago» queda deshabilitado hasta añadir una cuota.
**Fallo si:** Sigue visible «Monto a pagar», no aparece la sección de cuotas o el resumen no muestra «Pagas ahora: US$ 0,0000».

**P63.** Carga la primera cuota desde Zelle
**Acción:** En «Monto de la cuota» escribe `0.50` y pulsa «+ Añadir cuota».
**Debes ver:** La lista muestra «1. Zelle» con «US$ 0,5000 ≈ US$ 0,5000» y su botón «Quitar»; «Deuda restante después del pago: US$ <deuda − 0,50>»; el resumen «Deuda: US$ <deuda> · Pagas ahora: US$ 0,5000 · Queda: US$ <deuda − 0,50>»; el mensaje «Se pagará US$ 0,5000; quedarán US$ <deuda − 0,50> pendientes.»; «Monto de la cuota» se reprefilla con lo que queda y «Confirmar pago» se habilita.
**Fallo si:** La cuota no se añade o el restante no baja a la deuda menos 0,50.

**P64.** Carga la segunda cuota desde Panamá
**Acción:** Cambia «Cuenta de la que sale» a «Panamá (USD)», escribe `1.50` en «Monto de la cuota» y pulsa «+ Añadir cuota».
**Debes ver:** La lista con dos cuotas («1. Zelle» y «2. Panamá»), «Deuda restante después del pago: US$ <deuda − 2,00>», el resumen «Deuda: US$ <deuda> · Pagas ahora: US$ 2,0000 · Queda: US$ <deuda − 2,00>» y el mensaje «Se pagará US$ 2,0000; quedarán US$ <deuda − 2,00> pendientes.»; «+ Añadir cuota» sigue habilitado y «Monto de la cuota» se reprefilla con lo que queda.
**Fallo si:** El restante no baja a la deuda menos 2,00 o la segunda cuota no se añade.

**P65.** Prueba «Quitar» antes de confirmar
**Acción:** Pulsa «Quitar» en la segunda cuota (Panamá).
**Debes ver:** La lista queda solo con «1. Zelle» (0,5000) y su «Quitar»; «Deuda restante después del pago: US$ <deuda − 0,50>»; el resumen «Pagas ahora: US$ 0,5000 · Queda: US$ <deuda − 0,50>»; el mensaje «Se pagará US$ 0,5000; quedarán US$ <deuda − 0,50> pendientes.»; «Confirmar pago» sigue habilitado (hay al menos una cuota).
**Fallo si:** La cuota no se quita o no se recalcula el restante.

**P66.** Comprueba que Quitar no tocó el libro
**Acción:** Pulsa «Cancelar» en el modal y mira el Histórico (cuenta los movimientos).
**Debes ver:** El mismo número de movimientos que en P50: no se creó **nada** por las cuotas ni por quitarlas.
**Fallo si:** Aparece un movimiento nuevo de 2 dólares, de 0,50 o de 1,50.

**P67.** Vuelve a cargar las dos cuotas
**Acción:** «Pagar» a Chiqui otra vez: marca «Pagar en cuotas»; escribe `0.50` en «Monto de la cuota» y pulsa «+ Añadir cuota» desde Zelle; cambia a «Panamá (USD)», escribe `1.50` y añade la segunda.
**Debes ver:** Dos cuotas («1. Zelle» y «2. Panamá») y «Deuda restante después del pago: US$ <deuda − 2,00>» (como en P64).
**Fallo si:** No consigues reproducir el estado de P64.

**P68.** Confirma el pago
**Acción:** Pulsa «Confirmar pago».
**Debes ver:** El aviso «Pago de US$ 2,0000 a Chiqui registrado en 2 cuotas.» y el modal se cierra.
**Fallo si:** Sale un error o el aviso habla de otra cantidad.

**P69.** Comprueba los DOS asientos en el Histórico
**Acción:** Ve a «Histórico» y mira los dos últimos movimientos.
**Debes ver:** Dos asientos seguidos de tipo «withdrawal»: uno «Sale 0,50 USD · Zelle» con nota «Pago a Chiqui (cuota 1/2)» y otro «Sale 1,50 USD · Panamá» con nota «Pago a Chiqui (cuota 2/2)». El resto del libro sigue igual.
**Fallo si:** Hay un solo asiento, los importes son otros, o el pago borró algún movimiento anterior.

**P70.** Comprueba las cuentas
**Acción:** «Cuentas»: mira Zelle y Panamá.
**Debes ver:** Zelle bajó exactamente 0,50 y Panamá exactamente 1,50 respecto a los valores de P50.
**Fallo si:** Las cuentas no bajaron esos importes.

**P71.** Comprueba el informe con los pagos
**Acción:** «Balance» → «Personas» → «Informe» de Chiqui.
**Debes ver:** «Pagado» = «US$ 2,0000», «Pendiente» = el importe de P55 menos 2,0000, y en «Pagos registrados» **dos** filas con `Fecha | Monto | Cuenta` (una de Zelle y otra de Panamá).
**Fallo si:** «Pagado» no es 2,0000, o «Pagos registrados» no muestra las dos cuotas.

**P72.** Comprueba el historial de pagos de todas las personas
**Acción:** Cierra el informe y pulsa «Historial de pagos» (arriba, en la tarjeta Personas).
**Debes ver:** Un selector «Persona» con «Todas las personas», «Chiqui» e «Iglesia»; la tabla `Fecha | Persona | Monto | Cuenta | En USD` con los dos pagos y el pie «Total: US$ 2,0000».
**Fallo si:** Faltan personas en el selector, o el total no es 2,0000.

**P73.** Comprueba el efecto en el Balance
**Acción:** Cierra el historial y mira el «RESUMEN» del Balance.
**Debes ver:** El distintivo sigue en «Cuadre»; «Pasivos (diezmo + tercero)» bajó en 2,00 respecto a antes del pago (los pagos descuentan la deuda) y no aparecen alertas nuevas.
**Fallo si:** «Pasivos» no bajó, o el distintivo pasó a «Descuadre».

**Si todo el bloque pasa: marca [x]**

---

## B5 — Tesorería y descubierto

Objetivo: comprobar la tabla de tesorería (unidades, coste, promedio, valor y variación no realizada),
provocar un descubierto y **compensarlo**, comprobando que la cuenta se cierra y que la variación pasa a
«Realizada».

> **Actualizado 2026-12-22:** el saldo de las cuentas se cambia con «Ajustar saldo» en la tarjeta (modal «Ajustar saldo · <cuenta>»), no con la antigua «Editar apertura».

> La tabla de tesorería **sólo** incluye cuentas con capital o con variación realizada.
> Promedio = Unidades ÷ Coste US$ · Valor US$ = Unidades ÷ Hoy · No realizada = Valor US$ − Coste US$.

**P74.** Abre la tesorería
**Acción:** Pestaña «Balance» → tarjeta «TESORERIA».
**Debes ver:** Una tabla con las cuentas que tienen saldo (Zelle, Panamá, Perú, Provincial…) y un pie «TOTAL».
**Fallo si:** La tabla está vacía o dice «Cargando tasas…» para siempre.

**P75.** Comprueba las columnas
**Acción:** Lee las cabeceras de la tabla (se ven en mayúsculas).
**Debes ver:** `Pais | Cuenta | Moneda | Unidades | Coste US$ | Promedio | Hoy | Valor US$ | No realizada | Realizada` y una última columna sin título (ahí aparecerá el botón «Compensar»).
**Fallo si:** Falta alguna columna o aparece otra cosa.

**P76.** Comprueba la aritmética de una fila
**Acción:** Toma la fila de Perú y calcula: Unidades ÷ Hoy, y Valor US$ − Coste US$.
**Debes ver:** El primer resultado da el «Valor US$» de la fila y el segundo la «No realizada» (admite ±0,01).
**Fallo si:** No cuadra.

**P77.** Comprueba que no hay descubiertos todavía
**Acción:** Busca la palabra «(descubierto)» en la columna «Cuenta» y avisos ⚠ debajo de la tabla.
**Debes ver:** No aparece «(descubierto)» en ninguna fila y no hay avisos.
**Fallo si:** Aparece alguno (no debería: todas las cuentas están en positivo).

**P78.** Provoca un descubierto
**Acción:** «Cuentas» → en la tarjeta «Mercantil» pulsa «Ajustar saldo» → en «Nuevo saldo» escribe `-100000` → «Ámbito» = «Del negocio» → «Guardar».
**Debes ver:** Hint «Se quitarán Bs 100.000,00»; el aviso «Mercantil: quitados Bs 100.000,00»; la tarjeta de Mercantil con «Bs -100.000,00» en rojo; en el Histórico un retiro de 100.000 Bs con nota «Ajuste de apertura (baja)».
**Fallo si:** El campo rechaza el negativo sin explicar por qué, o el saldo no queda en −100.000.

**P79.** Comprueba la alerta global
**Acción:** Mira la banda que está arriba de las pestañas.
**Debes ver:** La fila de alertas con «⚠ 1 alerta de cuenta» y un botón «Ver».
**Fallo si:** No aparece la fila.

**P80.** Mira la cuenta descubierta en la tabla
**Acción:** Vuelve a «Balance» → «TESORERIA».
**Debes ver:** La fila «Mercantil (descubierto)» con Unidades «Bs -100.000,00», Promedio «—», y debajo de la tabla el aviso «⚠ descubierto: mercantil» (usa el identificador interno, no el nombre: anótalo como detalle de texto).
**Fallo si:** La fila no se marca «(descubierto)», o no sale el aviso.

**P81.** Abre «Compensar»
**Acción:** Pulsa el botón «Compensar» de la fila de Mercantil.
**Debes ver:** El modal «COMPENSAR DESCUBIERTO: MERCANTIL» con «Pendiente por cubrir» = «Bs 100.000,00», «Cantidad a comprar» precargada con 100000, «Cuenta desde la que pagas» (Panamá), «Tasa de compra (unidades por USD)» precargada con la tasa de hoy, y el resumen con «Cobraste al vender», «Pagas ahora» y «Resultado».
**Fallo si:** No abre, o no trae las tres líneas del resumen.

**P82.** Comprueba el resultado “sin cambio de tasa”
**Acción:** Sin tocar nada, lee «Resultado».
**Debes ver:** «US$ 0,00» (sin signo): con la tasa de hoy no hay ganancia ni pérdida respecto a cuando abriste la deuda.
**Fallo si:** El resultado es un importe grande (querría decir que la tasa de referencia no es la de hoy).

**P83.** Anota «Cobraste al vender» y «Pagas ahora»
**Acción:** Apunta los dos importes tal cual.
**Debes ver:** «Pagas ahora» = Cantidad a comprar ÷ Tasa (compruébalo con calculadora).
**Fallo si:** No cuadra.

**P84.** Cambia la tasa a favor
**Acción:** Multiplica a mano la tasa que traía por 1,5 (ejemplo: si decía 1082,2375 escribe `1623.3563`) y escríbela en «Tasa de compra».
**Debes ver:** «Pagas ahora» baja y «Resultado» pasa a positivo (verde, con «+»), igual a «Cobraste al vender» − «Pagas ahora».
**Fallo si:** El resultado no cambia, o no cuadra con esa resta.

**P85.** Cambia la tasa en contra
**Acción:** Escribe la tasa original dividida entre 2 (ejemplo: `541.1187`).
**Debes ver:** «Pagas ahora» sube (casi el doble) y «Resultado» pasa a negativo (rojo).
**Fallo si:** No cambia de signo o no cuadra con la resta.

**P86.** Vuelve a la tasa a favor y compensa
**Acción:** Escribe otra vez la tasa × 1,5 y pulsa «Compensar».
**Debes ver:** El aviso «Descubierto de Mercantil compensado: Bs 100.000,00 · variación realizada US$ +<importe>.» y el modal se cierra.
**Fallo si:** Sale un error, o el aviso no menciona la variación realizada.

**P87.** Comprueba que la cuenta se cerró
**Acción:** Mira la fila de Mercantil en «TESORERIA».
**Debes ver:** Ya **no** dice «(descubierto)»; Unidades «Bs 0,0000» (o 0) y en la columna «Realizada» el mismo importe (con «+») que mostró el «Resultado» del paso P86.
**Fallo si:** Sigue marcada como descubierto, o «Realizada» está en 0.

**P88.** Comprueba que la alerta desapareció
**Acción:** Mira la banda de alertas arriba de las pestañas.
**Debes ver:** Ya no aparece «1 alerta de cuenta» (si no había otros avisos, la banda desaparece entera).
**Fallo si:** La alerta de cuenta sigue.

**P89.** Comprueba el asiento de la compensación
**Acción:** Ve a «Histórico» y mira el último movimiento.
**Debes ver:** Tipo «exchange», con «Entra 100.000 VES · Mercantil» y «Sale <importe> USD · Panamá», y la nota «Compensacion de descubierto».
**Fallo si:** El movimiento no existe o no tiene dos patas.

**P90.** Comprueba las cuentas
**Acción:** «Cuentas»: mira Mercantil y Panamá.
**Debes ver:** Mercantil en «Bs 0,0000» y Panamá más baja exactamente el «Pagas ahora» que anotaste.
**Fallo si:** Mercantil no está a cero o Panamá no bajó ese importe.

**P91.** Comprueba el pie de la tabla
**Acción:** En «TESORERIA», compara la fila «TOTAL» con la suma a mano de las columnas «Coste US$», «Valor US$», «No realizada» y «Realizada».
**Debes ver:** Coinciden (admite ±0,01 por redondeo).
**Fallo si:** El total no es la suma.

**P92.** Comprueba el «Promedio» de una cuenta en moneda extranjera
**Acción:** Toma la fila de Perú y calcula Unidades ÷ Coste US$.
**Debes ver:** El resultado es el valor de la columna «Promedio» (la tasa a la que entró el dinero, no la de hoy).
**Fallo si:** No coincide.

**P93.** Comprueba el cuadre global
**Acción:** Mira el «RESUMEN» del Balance.
**Debes ver:** El distintivo sigue en «Cuadre» y «Patrimonio» = Activos + Por cobrar − Pasivos (compruébalo con calculadora).
**Fallo si:** «Descuadre», o la resta no da el patrimonio mostrado.

**Si todo el bloque pasa: marca [x]**

---

## B6 — Corte mensual

Objetivo: abrir el «Corte mensual», cambiar de mes, comprobar los tres bloques, cuadrar el pendiente con
Personas y ver los avisos del mes anterior (sin tasa de cierre y sin cerrar).

> El corte puede leer el libro de un mes pasado. Para que el mes pasado tenga algo, primero hay que
> registrar un movimiento con fecha del mes pasado.

**P94.** Abre los movimientos de capital
**Acción:** «Cuentas» → pulsa el botón «Movimientos de capital» (arriba de la lista de cuentas).
**Debes ver:** Un modal «MOVIMIENTOS DE CAPITAL» con los botones «+ Contribuir capital», «− Retirar capital», «⇄ Convertir / Transferir» y «🔄 Flujo interno», y un botón «Cerrar» al pie.
**Fallo si:** El modal no aparece.

**P95.** Registra un aporte con fecha del mes pasado
**Acción:** Pulsa «+ Contribuir capital», pon Cuenta destino «Binance (USD)», Ambito «Del negocio», Monto `10`, Origen «prueba B6», Fecha = el **último día del mes pasado** (por ejemplo, si estamos en marzo, el 28/29/30/31 de febrero) y pulsa «Registrar contribución».
**Debes ver:** El aviso «Contribución de USD US$ 10,0000 registrada.» y el modal se cierra.
**Fallo si:** El campo de fecha rechaza una fecha pasada o sale un error.

**P96.** Comprueba la fecha en el Histórico
**Acción:** Ve a «Histórico».
**Debes ver:** Un movimiento «contribution» con la **fecha del mes pasado**, arriba del todo (la lista ordena por número de asiento, no por fecha), con «Entra 10 USD · Binance».
**Fallo si:** El movimiento tiene la fecha de hoy o no existe.

**P97.** Comprueba la barra de avisos del mes anterior
**Acción:** Mira la banda de alertas arriba de las pestañas.
**Debes ver:** Un texto con «ⓘ 2 avisos del mes anterior» (si además quedó alguna cuenta en negativo, verás «⚠ N alerta de cuenta · ⓘ 2 avisos del mes anterior»).
**Fallo si:** No aparece el aviso, o dice un número distinto de 2.

**P98.** Lee los dos avisos
**Acción:** Pulsa «Ver» en la banda de alertas.
**Debes ver:** El modal «ALERTAS DE CUENTA» con dos tarjetas informativas: «⚠ El mes AAAA-MM no tiene tasa de cierre guardada. El corte de ese mes usará la tasa de hoy.» y «ⓘ <mes> AAAA no está cerrado. Cerrarlo bloquea registrar movimientos con fecha de ese mes.». **Ninguna de las dos tiene botones** (solo el «Cerrar» del pie del modal).
**Fallo si:** Las tarjetas no aparecen, o traen botones de acción.

**P99.** Abre el corte mensual
**Acción:** Cierra el modal y ve a «Histórico» → pulsa «Corte mensual».
**Debes ver:** Un modal «CORTE MENSUAL» con un selector de mes («Mes») precargado con el mes en curso y el informe debajo.
**Fallo si:** No abre o el mes está vacío.

**P100.** Comprueba los tres bloques
**Acción:** Recorre el informe de arriba abajo.
**Debes ver:** Los tres títulos «RESULTADO DEL MES», «TESORERÍA DEL MES» y «PENDIENTE AL CIERRE», y además «Personas con saldo».
**Fallo si:** Falta alguno de los tres bloques.

**P101.** Comprueba el resultado del mes
**Acción:** Compara «RESULTADO DEL MES» con el desglose del trade de B3 (paso P44).
**Debes ver:** «Trades» = 1; «Volumen» = el USDT bruto del trade; «Base» = la Plusvalía; «Comisión 25 %» = el Tercero; «Diezmo» = el Diezmo; «Neto» = el Neto para mí.
**Fallo si:** Alguna cifra no coincide con el desglose del trade.

**P102.** Comprueba la línea de tasas del mes
**Acción:** En «TESORERÍA DEL MES», lee la línea que empieza con «Tasas:».
**Debes ver:** «Tasas: inicio <fecha o «tasa actual»> · cierre <fecha o «tasa actual»>». Si el mes no tiene tasa de cierre guardada, aparecerá también un aviso «⚠ sin tasa de cierre para AAAA-MM: se usa la tasa actual».
**Fallo si:** La línea no existe o no dice de dónde salió cada tasa.

**P103.** Cambia de mes
**Acción:** En el selector «Mes» elige el mes pasado.
**Debes ver:** El informe se repinta para ese mes: «Trades» = 0 (el aporte no es un trade) y los importes de resultado en «US$ 0,0000»; no hay error.
**Fallo si:** Sale un error, se queda en blanco, o el mes no cambia.

**P104.** Vuelve al mes en curso y cuadra el pendiente
**Acción:** Vuelve a poner el mes en curso. Suma a mano «Tercero pendiente» + «Diezmo pendiente» y compáralo con la suma de los saldos de «POR PAGAR» de la tarjeta Personas.
**Debes ver:** Los dos totales coinciden (admite ±0,01). Si no coinciden, anótalo: puede pasar si el libro tiene movimientos con fecha de otro mes.
**Fallo si:** La diferencia es grande o el bloque «PENDIENTE AL CIERRE» está vacío.

**P105.** Comprueba «Personas con saldo»
**Acción:** Mira la tabla «Personas con saldo» del corte.
**Debes ver:** Chiqui e Iglesia con el mismo saldo que en la tarjeta Personas (Chiqui ya con el pago de B4 descontado).
**Fallo si:** Falta alguna persona o los saldos no coinciden con Personas.

**P106.** Anota los avisos pendientes
**Acción:** Cierra el corte y anota los avisos que quedan en la banda (deberían seguir los dos del mes anterior).
**Debes ver:** La banda sigue mostrando «ⓘ 2 avisos del mes anterior». **No cierres el mes todavía**: eso se hace en B9.
**Fallo si:** Los avisos desaparecieron solos.

**Si todo el bloque pasa: marca [x]**

---

## B7 — Estadísticas

Objetivo: comprobar el modal de estadísticas (agrupación por día/mes/año), las cinco métricas del gráfico y
que el gráfico y la tabla cuentan exactamente lo mismo.

> **Ojo: hay dos cosas con el nombre «Estadísticas».** La tarjeta de arriba en el Histórico (que respeta los
> filtros de Mes/Año/País/Tipo) y el **modal** que abre el botón «Estadísticas» (que cuenta **todas** las
> operaciones, sin filtros). Este bloque prueba el modal.

**P107.** Abre el modal de estadísticas
**Acción:** «Histórico» → botón «Estadísticas».
**Debes ver:** El modal «ESTADÍSTICAS» con el selector «Agrupar» (Por día / Por mes / Por año), el selector «Métrica» (Neto / Volumen / Base / Comision / Diezmo), un gráfico de barras, una tabla y los totales.
**Fallo si:** No abre o falta alguno de los dos selectores.

**P108.** Comprueba las columnas y la fila
**Acción:** Con «Agrupar» = «Por día», lee las cabeceras y la fila.
**Debes ver:** `Periodo | Trades | Volumen US$ | Base US$ | Comisión 25 % | Diezmo US$ | Neto US$`, con una fila por día con operaciones (en un libro nuevo, todas las operaciones son de hoy: habrá **una** fila).
**Fallo si:** Las columnas son otras, o la fila no aparece.

**P109.** Comprueba los totales
**Acción:** Lee el pie «Totales · N trades · Volumen … · Base … · Comisión 25 % … · Diezmo … · Neto …».
**Debes ver:** Cada total es la suma de su columna (con una sola fila, idéntico a la fila).
**Fallo si:** El pie no existe o los números no son la suma.

**P110.** Prueba «Por mes» y «Por año»
**Acción:** Cambia «Agrupar» a «Por mes» y luego a «Por año».
**Debes ver:** La tabla y el gráfico se repintan; en un libro nuevo hay un solo periodo (el mes en curso o el año en curso) y el «Periodo» se escribe como «AAAA · <mes>» o «AAAA».
**Fallo si:** La tabla queda en blanco, aparecen periodos de más, o los importes cambian al cambiar de agrupación.

**P111.** Prueba las cinco métricas
**Acción:** Con «Agrupar» = «Por mes», recorre «Métrica»: Neto, Volumen, Base, Comision, Diezmo.
**Debes ver:** La barra cambia de altura en cada métrica y el valor escrito encima de la barra coincide con la columna correspondiente de la tabla (Neto→Neto US$, Volumen→Volumen US$, Base→Base US$, Comision→Comisión 25 %, Diezmo→Diezmo US$).
**Fallo si:** Alguna barra no cambia, o el valor de la barra no coincide con la tabla.

**P112.** Comprueba la proporcionalidad
**Acción:** Pasa el ratón por encima de la barra y lee la etiqueta emergente; después compara la altura de la barra con la escala del eje (las líneas de guía marcan 1/4, 2/4, 3/4 y el máximo).
**Debes ver:** La etiqueta dice «<periodo> · <valor>» y ese valor es el de la tabla; la barra llega a la altura que le corresponde respecto al máximo (con un solo periodo, al 100 %). Si tienes dos o más periodos, la barra del valor mayor es la más alta y la proporción entre dos barras es la misma que entre sus dos valores.
**Fallo si:** La etiqueta no coincide con la tabla o la proporción no se cumple.

**P113.** Comprueba que tabla y gráfico cuentan lo mismo
**Acción:** Cuenta las barras y las filas.
**Debes ver:** El mismo número (si hubiera más de 12 periodos, el gráfico dibuja los 12 más recientes y avisa «Mostrando los 12 periodos mas recientes de N.»).
**Fallo si:** El número de barras y de filas no coincide sin ese aviso.

**P114.** Comprueba los nombres exactos
**Acción:** Mira las opciones del selector «Métrica» y la columna del 25 %.
**Debes ver:** La opción se llama «Comision» (sin tilde) y la columna «Comisión 25 %» (con tilde). Son los textos reales: no los reportes como falta de ortografía, pero anótalo si te molesta.
**Fallo si:** Las opciones son otras.

**P115.** Comprueba que el modal no depende de los filtros
**Acción:** Cierra el modal, pon en el Histórico «Tipo» = «Apertura» y vuelve a abrir «Estadísticas».
**Debes ver:** La tabla del modal sigue mostrando los mismos trades que antes (el filtro sólo afecta a la tarjeta de arriba y a la lista).
**Fallo si:** El modal cambia al cambiar los filtros.

**P116.** Comprueba que ninguna métrica deja el gráfico roto
**Acción:** Recorre las cinco métricas y mira el gráfico de cada una.
**Debes ver:** Siempre una barra con su valor para la métrica elegida; nunca «NaN», «Infinity» ni una barra sin valor. El texto «Sin datos para graficar.» sólo debe aparecer si esa métrica vale 0 en todos los periodos (con este libro todas tienen importe, así que si lo ves, anótalo).
**Fallo si:** Aparece «NaN», «Infinity», el gráfico se queda vacío sin ese texto, o la barra no corresponde a la columna de la tabla.

**P117.** Comprueba que no hay scroll horizontal
**Acción:** En el modal, intenta desplazarte de lado (rueda con Shift o arrastrando la barra inferior).
**Debes ver:** El gráfico se adapta al ancho del modal y **no** hay barra de desplazamiento horizontal en la página.
**Fallo si:** La página se desplaza de lado.

**P118.** Cruza los totales con el corte mensual
**Acción:** Con «Agrupar» = «Por mes», compara la fila del mes en curso con «RESULTADO DEL MES» del corte (paso P101).
**Debes ver:** Base, Comisión 25 %, Diezmo y Neto coinciden con los del corte del mes en curso.
**Fallo si:** No coinciden.

**Si todo el bloque pasa: marca [x]**

---

## B8 — Préstamos

Objetivo: crear un préstamo TIPO A (se debe en dólares) y otro TIPO B (se debe en bolívares, revalorizado
por la tasa), cobrar parcial y total, y comprobar «Pendiente», «Resultado», el dinero en las cuentas y la
fila de «POR COBRAR».

**P119.** Abre el formulario de préstamo
**Acción:** «Balance» → tarjeta «PRESTAMOS» → botón «Nuevo prestamo».
**Debes ver:** El modal «NUEVO PRESTAMO» con «Persona», «Tipo», «Moneda», «Monto (USD)», «Tasa de origen (unidades por USD)», «Cuenta de la que sale», «Fecha», el resumen «Se presta» y los botones «Crear prestamo» y «Cancelar».
**Fallo si:** No abre.

**P120.** Comprueba lo que se oculta en el tipo A
**Acción:** Con «Tipo» = «Tasa fija (se debe en USD)», mira «Moneda» y «Tasa de origen».
**Debes ver:** Esos dos campos están **ocultos** y el campo «Monto» dice «(USD)» a su lado.
**Fallo si:** Aparecen «Moneda» o «Tasa de origen» en el tipo A.

**P121.** Rellena el préstamo tipo A
**Acción:** Persona `Pedro`, Monto `100`, «Cuenta de la que sale» = «Zelle (USD)», Fecha = hoy.
**Debes ver:** El resumen «Se presta US$ 100,0000 = US$ 100,0000» y el botón «Crear prestamo» habilitado.
**Fallo si:** El resumen no aparece o el botón sigue deshabilitado.

**P122.** Crea el préstamo
**Acción:** Pulsa «Crear prestamo».
**Debes ver:** El aviso «Prestamo a Pedro registrado: US$ 100,0000 (US$ 100,0000).» y una fila nueva en la tabla de Prestamos.
**Fallo si:** Sale un error o la fila no aparece.

**P123.** Comprueba las columnas y los valores del tipo A
**Acción:** Lee las cabeceras y la fila de Pedro.
**Debes ver:** Columnas `Fecha | Persona | Tipo | Moneda | Monto | Tasa origen | US$ origen | US$ hoy | Cobrado US$ | Pendiente US$ | Resultado US$ | Estado`; fila: Tipo «A (fija)», Moneda USD, Monto «US$ 100,0000», Tasa origen «1,00», US$ origen «US$ 100,0000», US$ hoy «US$ 100,0000», Cobrado «US$ 0,0000», Pendiente «US$ 100,0000», Resultado «US$ 0,0000» y Estado «pendiente».
**Fallo si:** Algún valor no es ese, o la tasa de origen no es 1,00.

**P124.** Comprueba que el tipo A no se revaloriza
**Acción:** Compara «US$ origen» y «US$ hoy» de Pedro.
**Debes ver:** Son iguales (la deuda está fijada en dólares).
**Fallo si:** Difieren.

**P125.** Comprueba PERSONAS
**Acción:** Baja a la tarjeta «PERSONAS».
**Debes ver:** «POR COBRAR» ahora lista a «Pedro» con «US$ -100,0000» y un botón «Cobrar» (no hay «Pagar»: no se le paga a quien te debe).
**Fallo si:** Pedro no aparece en POR COBRAR o aparece con «Pagar».

**P126.** Comprueba el resumen del Balance
**Acción:** Sube al «RESUMEN» del Balance.
**Debes ver:** Una casilla nueva «POR COBRAR (PRÉSTAMOS)» (mayúsculas por estilo) con «US$ 100,0000».
**Fallo si:** La casilla no aparece.

**P127.** Comprueba el dinero que salió
**Acción:** «Cuentas»: mira Zelle.
**Debes ver:** Zelle bajó exactamente 100 respecto al saldo que tenía.
**Fallo si:** No bajó.

**P128.** Crea el préstamo tipo B
**Acción:** «Balance» → «Nuevo prestamo» → Persona `Ana` → «Tipo» = «Tasa abierta (se debe en su moneda)».
**Debes ver:** Ahora **sí** aparecen «Moneda» y «Tasa de origen»; el campo «Monto» cambia a «(VES)» y la tasa se precarga sola con la tasa de hoy (y se puede editar).
**Fallo si:** Los campos siguen ocultos.

**P129.** Rellena el préstamo tipo B
**Acción:** Moneda «VES», Monto `12000`, «Tasa de origen» `1200`, «Cuenta de la que sale» = «Provincial (VES)».
**Debes ver:** El resumen «Se presta Bs 12.000,00 = US$ 10,0000» (12.000 ÷ 1.200).
**Fallo si:** El resumen no dice US$ 10,0000.

**P130.** Crea el préstamo y comprueba la fila
**Acción:** Pulsa «Crear prestamo».
**Debes ver:** Fila nueva de Ana con Tipo «B (abierta)», Moneda VES, Monto «Bs 12.000,00», Tasa origen «1.200,00», US$ origen «US$ 10,0000» y US$ hoy = 12.000 ÷ la tasa de hoy de VES.
**Fallo si:** No se crea, o el US$ origen no es 10,00.

**P131.** Comprueba que el tipo B se revaloriza
**Acción:** Pestaña «Tasas» → tarjeta «VES (USD→VES)» → lee la fila «Venta». Después vuelve a «Balance» → «PRESTAMOS» y calcula 12.000 ÷ esa «Venta».
**Debes ver:** «US$ hoy» de Ana = ese resultado (admite ±0,01) y, si la «Venta» es distinta de 1.200, «US$ hoy» ≠ «US$ origen».
**Fallo si:** «US$ hoy» no coincide con la cuenta.

**P132.** Comprueba que el tipo A no se movió
**Acción:** Mira otra vez la fila de Pedro.
**Debes ver:** Los mismos valores que en P123 (US$ origen = US$ hoy = 100,00).
**Fallo si:** Cambió.

**P133.** Abre «Cobrar» de Pedro
**Acción:** En la fila de Pedro, pulsa «Cobrar».
**Debes ver:** El modal «COBRAR PRESTAMO» con la línea «Pedro · A (fija) · pendiente US$ 100,0000», «Cuenta en la que entra», «Monto (USD)» precargado con 100.00, «Tasa de hoy», «Fecha» y el resumen «Cobras … = US$ 100,0000» y «Pendiente tras el cobro US$ 0,0000».
**Fallo si:** No abre o el monto no está precargado con la deuda.

**P134.** Cobra 40 (parcial)
**Acción:** Escribe `40` en «Monto» y pulsa «Cobrar».
**Debes ver:** «Pendiente tras el cobro» = «US$ 60,0000» (antes de confirmar) y, al pulsar, el aviso «Cobro de Pedro registrado: US$ 40,0000 (US$ 40,0000).».
**Fallo si:** El pendiente previo no es 60,0000 o no se registra.

**P135.** Comprueba la fila tras el cobro parcial
**Acción:** Mira la fila de Pedro.
**Debes ver:** Cobrado «US$ 40,0000», Pendiente «US$ 60,0000» y Estado «pendiente».
**Fallo si:** El pendiente no es 60,0000.

**P136.** Entiende el «Resultado» con un cobro parcial
**Acción:** Mira «Resultado US$» de Pedro ahora.
**Debes ver:** «Resultado = Cobrado US$ − US$ origen» = 40 − 100 = **−60,0000** (en rojo, «US$ -60,0000»). Es la fórmula, no un fallo: sólo cuadra cuando el préstamo está cobrado del todo. Anótalo si te resulta confuso.
**Fallo si:** El número no es −60,0000.

**P137.** Cobra el resto de Pedro
**Acción:** «Cobrar» en la fila de Pedro (el monto se precarga con los 60 que faltan) → «Cobrar».
**Debes ver:** Pendiente «US$ 0,0000», Estado «cobrado» (distintivo verde) y Resultado «US$ 0,0000» (cobró exactamente lo prestado).
**Fallo si:** El estado no cambia o el resultado no es 0.

**P138.** Cobra el préstamo de Ana
**Acción:** «Cobrar» en la fila de Ana (la cuenta de entrada se propone en VES y el monto viene precargado con el pendiente en bolívares) → «Cobrar».
**Debes ver:** Pendiente «US$ 0,0000», Estado «cobrado» y Resultado = «Cobrado US$» − «US$ origen» (será distinto de 0 si la tasa cambió desde que prestaste: eso es la ganancia o pérdida por cambio de tasa).
**Fallo si:** No se puede cobrar o el resultado no es esa resta.

**P139.** Comprueba que el dinero entró
**Acción:** «Cuentas»: mira Zelle y Provincial.
**Debes ver:** Zelle subió exactamente 100 (40 + 60) y Provincial subió el importe cobrado de Ana en bolívares.
**Fallo si:** Las cuentas no subieron.

**P140.** Comprueba que POR COBRAR se vació
**Acción:** «Balance» → «PERSONAS» → «POR COBRAR».
**Debes ver:** «Nadie te debe.» y la casilla «POR COBRAR (PRÉSTAMOS)» del resumen ya no aparece (no queda deuda viva).
**Fallo si:** Queda alguna deuda listada.

**P141.** Comprueba el pie de la tabla
**Acción:** Mira la fila «TOTAL» de la tabla de Préstamos.
**Debes ver:** «US$ origen» = «US$ 110,0000» (100 + 10), «Cobrado US$» = la suma de lo cobrado y «Resultado US$» = Cobrado − US$ origen.
**Fallo si:** El total no es la suma.

**Si todo el bloque pasa: marca [x]**

---

## B9 — Las cinco alertas

Objetivo: provocar una por una las cinco alertas y comprobar cuáles **aparecen**, cuáles **desaparecen al
resolverse** y cuáles **no se pueden provocar** con la interfaz (para no confundir un límite del diseño con un
fallo).

> Las cinco son: (1) cuenta negativa, (2) movimiento sin contrapartida, (3) movimiento sin cuenta,
> (4) mes sin tasa de cierre, (5) mes sin cerrar.

**P142.** Anota el estado de partida
**Acción:** Mira la banda de alertas y anota el texto exacto.
**Debes ver:** Algo con «ⓘ 2 avisos del mes anterior» (los de B6) y nada más.
**Fallo si:** Hay alertas de cuenta o de movimientos que no esperabas.

**P143.** Alerta 1: provoca una cuenta negativa
**Acción:** «Cuentas» → tarjeta «Banesco» → «Ajustar saldo» → «Nuevo saldo» `-20` → «Guardar».
**Debes ver:** Hint «Se quitarán Bs 20,0000»; aviso «Banesco: quitados Bs 20,0000»; Banesco con «Bs -20,0000» en rojo y la banda con «⚠ 1 alerta de cuenta · ⓘ 2 avisos del mes anterior».
**Fallo si:** No aparece la alerta de cuenta.

**P144.** Lee la tarjeta de la cuenta negativa
**Acción:** Pulsa «Ver» en la banda.
**Debes ver:** El modal «Alertas de cuenta» con la tarjeta «Banesco: Bs -20,0000», la pregunta «¿De dónde salió este VES?» y **dos botones**: «Registrar aporte» y «Flujo interno». (Esta tarjeta sí tiene botones porque ofrece una acción; las informativas no.)
**Fallo si:** La tarjeta no tiene botones, o el importe no es 20.

**P145.** Resuelve la cuenta negativa
**Acción:** Pulsa «Registrar aporte» (abre el modal «Contribuir capital» con la cuenta y el importe ya puestos) → pulsa «Registrar contribución».
**Debes ver:** El aviso «Contribución de VES Bs 20,0000 registrada.», Banesco a «Bs 0,0000» y la alerta de cuenta desaparece de la banda (queda sólo el «ⓘ 2 avisos del mes anterior»).
**Fallo si:** La alerta sigue, o el aporte se registró en otra cuenta.

**P146.** Alerta 3: provoca un movimiento sin cuenta
**Acción:** «Casos» (si el botón dice «Iniciar nueva operación», púlsalo primero y vuelve a elegir el par VES/PEN): Monto `10`, «Cuenta desde la que sales lo entregado» = «— externo (sin cuenta) —» → «Registrar operación» → «Confirmar y registrar».
**Debes ver:** El aviso «Operación registrada (movimiento #N).» y la banda con «1 movimiento sin cuenta · ⓘ 2 avisos del mes anterior».
**Fallo si:** No aparece la alerta o el caso no se puede registrar.

**P147.** Lee la tarjeta del movimiento sin cuenta
**Acción:** Pulsa «Ver».
**Debes ver:** Una tarjeta «⚠ Movimiento #N del <fecha> (operation): la salida no tiene cuenta. Ese dinero no se movió de ninguna cuenta tuya.» y **sin ningún botón**.
**Fallo si:** La tarjeta trae botones, o el número de movimiento no es el que registraste.

**P148.** Comprueba que esta alerta no se puede «resolver» desde la app
**Acción:** Ve a «Histórico», busca ese movimiento #N y pulsa su botón «Corregir». Se abre el modal propio de la app «Corregir operación» (se ve en mayúsculas) con el texto «¿Crear reversa de movimiento #N (operation)? Esto no borra el original: se agrega una reversa al final del libro.»; pulsa «Corregir».
**Debes ver:** El aviso «Reversa de #N registrada (movimiento #M).» y una **reversa** al final del libro (no se borra el original): el asiento #M es un `operation` con nota «REVERSA #N: …», la línea «Caso» dice «reversa de #N» con la plusvalía y el neto **negados**, y hereda el ámbito y el `rateAt` del original para revertir la contabilidad del trade. La alerta **sigue** y pasa a «2 movimientos sin cuenta» (el original y la pata sin cuenta de la reversa). Es el comportamiento del libro «append-only»: sólo desaparecería importando un respaldo corregido. **Además, si vuelves a pulsar «Corregir» en el #N**, sale el modal de alerta «Reversa ya existente» con «El movimiento #N ya tiene una reversa registrada (#M).» y botón «Entendido», sin crear nada.
**Fallo si:** El movimiento original desaparece del libro, la app se queda en blanco, la cadena dice «ALTERADA», o la reversa no revierte la contabilidad (importes positivos o sin `reversalOf`).

**P149.** Alerta 2: comprueba que NO se puede provocar con la interfaz
**Acción:** Repasa las pantallas que registran movimientos (Casos, Movimientos de capital, Pagos, Préstamos) buscando alguna que cree un movimiento de dos patas con una sola pata.
**Debes ver:** Ninguna lo permite; la alerta «falta la entrada / falta la salida» **no** aparece nunca. (Un respaldo editado a mano para forzarla es rechazado al importar: «Cadena de hashes inválida: el respaldo fue alterado.».)
**Fallo si:** Aparece esa alerta usando sólo la app: sería un movimiento mal formado (fallo grave).

**P150.** Alerta 4: mes sin tasa de cierre
**Acción:** Lee el primer aviso de la banda (el que empieza con «⚠»).
**Debes ver:** «⚠ El mes AAAA-MM no tiene tasa de cierre guardada. El corte de ese mes usará la tasa de hoy.» — es el mes pasado.
**Fallo si:** No aparece.

**P151.** Comprueba que esta alerta tampoco se puede resolver a mano
**Acción:** Busca en «Histórico», «Tasas» y «Corte mensual» algún botón para guardar la tasa de cierre de un mes pasado.
**Debes ver:** No existe: la tasa de cierre se sella sola, y sólo para el mes en curso. Anótalo como límite conocido.
**Fallo si:** Encuentras un botón que no hace nada o que rompe la pantalla.

**P152.** Alerta 5: mes sin cerrar
**Acción:** Lee el segundo aviso de la banda (el que empieza con «ⓘ»).
**Debes ver:** «ⓘ <mes> AAAA no está cerrado. Cerrarlo bloquea registrar movimientos con fecha de ese mes.».
**Fallo si:** No aparece.

**P153.** Resuelve el mes sin cerrar
**Acción:** «Histórico» → tarjeta «Mes y respaldo» → selector «Cerrar mes (bloquea)» elige el mes pasado → pulsa «Cerrar mes» → en el modal propio de la app «Cerrar mes» (no es el confirm del navegador) pulsa «Cerrar mes».
**Debes ver:** El aviso «Periodo <AAAA> · <mes> cerrado.» (por ejemplo, si la prueba es en diciembre de 2026: «Periodo 2026 · noviembre cerrado.») y la banda pierde el aviso «no está cerrado» (queda el «sin tasa de cierre» y el «1 movimiento sin cuenta»).
**Fallo si:** El aviso no desaparece, o el mes no queda cerrado.

**P154.** Comprueba que el mes quedó marcado como cerrado
**Acción:** Mira los selectores «Mes» y «Cerrar mes (bloquea)» del Histórico.
**Debes ver:** El mes pasado aparece con «(cerrado)» / «· cerrado» en las dos listas.
**Fallo si:** No aparece la marca.

**P155.** Comprueba el bloqueo del mes cerrado
**Acción:** Intenta registrar un aporte con fecha del mes cerrado («Movimientos de capital» → «+ Contribuir capital» → «Monto» `5` → «Fecha» en ese mes → «Registrar contribución»).
**Debes ver:** Se abre el modal de alerta de la app «No se pudo registrar» con el motivo exacto del motor («El periodo AAAA-MM está cerrado; no se aceptan movimientos de AAAA-MM-DD.») y botón «Entendido»; el toast es «No se pudo registrar: El periodo …», el hint del formulario dice «Error al registrar. Revisá los datos.» y **ningún** movimiento nuevo entra al libro.
**Fallo si:** El movimiento se registra, la app se queda en blanco, o no sale el modal con el motivo.

**P156.** Comprueba el resumen de la banda
**Acción:** Mira el texto completo de la banda de alertas.
**Debes ver:** Un resumen con los grupos separados por « · », en este orden: alertas de cuenta, movimientos sin cuenta, movimientos sin contrapartida y avisos del mes anterior. Con el estado actual: «<N> movimiento(s) sin cuenta · ⓘ 1 aviso del mes anterior», donde N es el número que hayas provocado (1, o 2 si la reversa de P148 añadió otro).
**Fallo si:** El orden o los números no coinciden.

**P157.** Comprueba qué tarjetas tienen botones
**Acción:** Abre «Ver» y revisa las tres tarjetas que quedan.
**Debes ver:** La del movimiento sin cuenta **sin** botones; la del mes sin tasa de cierre **sin** botones; y (si quedara alguna cuenta negativa) esa sí con «Registrar aporte» y «Flujo interno».
**Fallo si:** Alguna tarjeta informativa trae botones.

**P158.** Comprueba que el modal se cierra y se vuelve a abrir
**Acción:** Pulsa «Cerrar» y luego «Ver» otra vez.
**Debes ver:** El modal se cierra y se vuelve a abrir con el mismo contenido; el fondo queda bloqueado mientras está abierto.
**Fallo si:** El modal no se cierra, o queda una capa que impide pulsar nada.

**P159.** Anota el estado final de las alertas
**Acción:** Anota qué alertas quedan y por qué (una línea cada una).
**Debes ver:** Quedan los movimientos sin cuenta de P146/P148 (no se pueden quitar) y «1 aviso del mes anterior» (el de la tasa de cierre, tampoco se puede quitar).
**Fallo si:** Queda alguna alerta de cuenta (todas las cuentas deberían estar en positivo).

**P160.** Comprueba que el badge sigue en Cuadre
**Acción:** «Balance» → «RESUMEN».
**Debes ver:** El distintivo «Cuadre».
**Fallo si:** «Descuadre».

**Si todo el bloque pasa: marca [x]**

---

## B10 — Intentar romperlo

Aquí está lo importante: probar los límites. Cada paso te da **lo que debería pasar**; si pasa otra cosa (o
revienta), es un fallo que hay que reportar con el número de paso.

> **Actualizado 2026-12-22:** los saldos se ajustan con «Ajustar saldo» (no «Editar apertura»), los pagos usan el modal con «Pagar en cuotas» y los errores de validación/aviso salen en modales propios de la app.

**P161.** Importe 0 en apertura
**Acción:** «Cuentas» → «Ajustar saldo» en la tarjeta «Chile» → escribe `0` en «Nuevo saldo».
**Debes ver:** El hint «Sin cambios.» (la cuenta ya estaba en 0), «Guardar» deshabilitado y ningún asiento nuevo (pulsa «Cancelar» para cerrar).
**Fallo si:** Se crea un movimiento de 0 o «Guardar» se habilita.

**P162.** Confirma que no se creó nada
**Acción:** «Histórico»: cuenta los movimientos.
**Debes ver:** El mismo número que antes del paso.
**Fallo si:** Hay un movimiento más.

**P163.** Importe negativo en apertura
**Acción:** «Cuentas» → «Ajustar saldo» en la tarjeta «Chile» → «Nuevo saldo» `-5` → «Guardar».
**Debes ver:** Hint «Se quitarán $ 5,0000»; aviso «Chile: quitados $ 5,0000»; Chile en «$ -5,0000» y la banda de alertas con «⚠ 1 alerta de cuenta». El hint **no avisa** de que estás creando un descubierto: anótalo como observación.
**Fallo si:** La app se rompe, no pasa nada, o el saldo no queda en −5.

**P164.** Limpia la cuenta
**Acción:** «Ajustar saldo» en la tarjeta «Chile» → «Nuevo saldo» `0` → «Guardar».
**Debes ver:** Aviso «Chile: añadidos $ 5,0000»; Chile a «$ 0,0000» y la alerta de cuenta desaparece.
**Fallo si:** La alerta sigue o el saldo no vuelve a 0.

**P165.** Texto donde va un número (apertura)
**Acción:** «Ajustar saldo» en la tarjeta «Chile» → borra el campo «Nuevo saldo» y escribe `abc`.
**Debes ver:** El campo no acepta letras (Chrome/Edge las ignoran y lo dejan vacío; Firefox las escribe pero el valor queda vacío) y el hint dice «Escribe un número.» con «Guardar» deshabilitado; ningún asiento y ningún «NaN» en pantalla.
**Fallo si:** Aparece «NaN» o «undefined» en alguna cifra, o se registra un movimiento.

**P166.** Texto donde va un número (monto del caso)
**Acción:** «Casos» → en «Monto» escribe `abc` (si el botón del desglose dice «Iniciar nueva operación», púlsalo antes).
**Debes ver:** El desglose desaparece y muestra el aviso «⚠ Monto a depositar inválido.» (sin importes inventados y sin botón para registrar).
**Fallo si:** El desglose muestra importes raros, aparece «NaN», o el botón «Registrar operación» sigue disponible.

**P167.** Texto donde va un número (monto del pago)
**Acción:** «Balance» → «Personas» → «Pagar» en Chiqui → marca «Pagar en cuotas» → en «Monto de la cuota» escribe `abc` → «+ Añadir cuota».
**Debes ver:** Se abre el modal de alerta de la app «Cuota inválida» con «El monto de la cuota debe ser mayor que 0.» y botón «Entendido»; al cerrarlo, la lista sigue en «Sin cuotas todavía.».
**Fallo si:** Se añade una cuota con «NaN», o no aparece el modal con ese motivo.

**P168.** Muchos decimales
**Acción:** «Cuentas» → «Ajustar saldo» en la tarjeta «Colombia» → «Nuevo saldo» `10.123456789` → «Guardar».
**Debes ver:** Hint «Se añadirán +$ 10,1235»; aviso «Colombia: añadidos $ 10,1235»; el saldo se muestra redondeado a 4 decimales («$ 10,1235») y en el Histórico el asiento se muestra con 2 decimales («Entra 10,12 COP»). El número completo NO se pierde (lo verás en el JSON de B11): lo que se redondea es la pantalla.
**Fallo si:** El saldo cambia solo, o aparecen decimales con «NaN».

**P169.** Repite con un valor casi igual
**Acción:** «Ajustar saldo» en «Colombia» → «Nuevo saldo» `10.12` → «Guardar».
**Debes ver:** Se crea **otro** asiento por la diferencia (≈0,0035 COP) porque el saldo objetivo cambió: el sistema compara con el saldo exacto, no con lo que muestra la pantalla.
**Fallo si:** No se crea asiento (el sistema redondeó el saldo real) o se crea por el total.

**P170.** Importe enorme
**Acción:** «Ajustar saldo» en «Colombia» → «Nuevo saldo» `999999999` → «Guardar».
**Debes ver:** El saldo se escribe con separadores («$ 999.999.999,00») y la tarjeta no se rompe.
**Fallo si:** Sale «NaN»/«Infinity», o la tarjeta se desborda.

**P171.** Comprueba el layout con el importe enorme
**Acción:** Mira la página entera e intenta desplazarte de lado.
**Debes ver:** No hay barra de desplazamiento horizontal en la página; los números largos se acomodan.
**Fallo si:** La página se desplaza de lado o hay texto cortado.

**P172.** Comprueba el Balance con el importe enorme
**Acción:** «Balance» → «RESUMEN» y «ACTIVOS POR MONEDA».
**Debes ver:** Importes con separadores, el distintivo sigue en «Cuadre» y no aparece «NaN».
**Fallo si:** «Descuadre», o cifras raras.

**P173.** Comprueba la Tesorería con el importe enorme
**Acción:** «TESORERIA»: mira la fila de Colombia y la fila «TOTAL».
**Debes ver:** Importes con separadores, sin desbordes y sin «NaN».
**Fallo si:** La fila se rompe o el total no es la suma.

**P174.** Comprueba el gráfico con el importe enorme
**Acción:** «Histórico» → «Estadísticas» → «Métrica» = «Volumen».
**Debes ver:** El gráfico se sigue adaptando al ancho del modal (la barra más alta ocupa el 100 %) y no hay scroll horizontal.
**Fallo si:** El gráfico se sale del recuadro o la página se desplaza de lado.

**P175.** Devuelve Colombia a cero
**Acción:** «Ajustar saldo» en «Colombia» → «Nuevo saldo» `0` → «Guardar».
**Debes ver:** Aviso «Colombia: quitados $ …»; Colombia a «$ 0,0000».
**Fallo si:** No vuelve a 0.

**P176.** Pagar más de lo que debes (en cuotas)
> **Obsoleto el sobrepago (2026-12-22):** ya no se puede pagar más que la deuda; el modal topa cada cuota contra la deuda pendiente.
**Acción:** «Balance» → «Personas»: anota el saldo de «Iglesia» (<deuda>). Abre su «Pagar», marca «Pagar en cuotas», escribe `1000000` en «Monto de la cuota» y pulsa «+ Añadir cuota».
**Debes ver:** El modal de alerta de la app «Cuota inválida» con «La cuota (US$ 1.000.000,00) supera la deuda pendiente (US$ <deuda>).» y botón «Entendido»; al cerrarlo la lista sigue «Sin cuotas todavía.» y «Confirmar pago» deshabilitado.
**Fallo si:** La cuota se añade, la acción se bloquea sin explicar por qué, o la app se rompe.

**P177.** Confirma que el modo simple paga la deuda completa (sin sobrepago)
**Acción:** Pulsa «Cancelar» para cerrar el modal del intento anterior y vuelve a abrir «Pagar» en Iglesia **sin** marcar «Pagar en cuotas» → pulsa «Confirmar pago».
**Debes ver:** El aviso «Pago de US$ <deuda> a Iglesia registrado.» (la deuda completa de P176), el modal se cierra y **no** hay campo editable para pagar más.
**Fallo si:** Sale un error, el importe pagado no es la deuda completa, o se registra un pago mayor.

**P178.** Comprueba qué pasó con la deuda
**Acción:** Mira la tarjeta «Personas».
**Debes ver:** Iglesia ya no está en «POR PAGAR» (su saldo quedó en 0 y la lista no muestra saldos en cero) y **no** aparece en «POR COBRAR»: ya no existe el sobrepago que creaba saldo negativo.
**Fallo si:** Iglesia sigue en POR PAGAR con saldo positivo, o aparece en POR COBRAR con saldo negativo (sería un sobrepago).

**P179.** Comprueba la cuenta que pagó
**Acción:** «Cuentas»: mira Zelle.
**Debes ver:** Zelle bajó exactamente el importe de la deuda de Iglesia que anotaste en P176 (ni más ni menos).
**Fallo si:** No bajó o bajó otro importe.

**P180.** Pagar desde una cuenta sin saldo
**Acción:** «Personas» → «Pagar» en Chiqui → «Cuenta de la que sale» = «Efectivo USD» (saldo 0): en el modal de alerta «Cuenta sin saldo» pulsa «Entendido». Marca «Pagar en cuotas», escribe `1` en «Monto de la cuota» y pulsa «+ Añadir cuota»: en el modal «Saldo insuficiente» pulsa «Entendido»; pulsa «Confirmar pago».
**Debes ver:** Al elegir Efectivo USD aparece el modal de alerta «Cuenta sin saldo» con «Efectivo USD (USD) no tiene saldo (US$ 0,0000). Si pagas desde ella, la cuenta quedará en negativo.». Al añadir la cuota aparece «Saldo insuficiente» con «Efectivo USD (USD) tiene US$ 0,0000 y esta cuota es US$ 1,0000: tras el pago la cuenta quedará en negativo.». Ninguno bloquea: la cuota se añade, «Confirmar pago» registra el pago, «Efectivo USD» queda en «US$ -1,0000» y aparece la alerta de cuenta negativa.
**Fallo si:** No aparece alguno de los dos avisos, el pago se rechaza sin explicación, o la cuenta no queda negativa (querría decir que el pago se registró en otra cuenta).

**P181.** Compensar más unidades que las descubiertas
**Acción:** «Cuentas» → «Ajustar saldo» en la tarjeta «Activo» → «Nuevo saldo» `-1000` → «Guardar»; después «Balance» → «TESORERIA» → «Compensar» en la fila de Activo.
**Debes ver:** Hint «Se quitarán Bs 1.000,00» y aviso «Activo: quitados Bs 1.000,00»; el modal abre con «Pendiente por cubrir» «Bs 1.000,00» y «Cantidad a comprar» precargada con 1000.
**Fallo si:** No abre.

**P182.** Intenta compensar de más
**Acción:** Escribe `1001` en «Cantidad a comprar».
**Debes ver:** El botón «Compensar» queda **deshabilitado** (gris) y no se puede registrar nada.
**Fallo si:** El botón sigue activo o se registra.

**P183.** Vuelve al pendiente y cancela
**Acción:** Escribe `1000` (el botón se habilita) y pulsa «Cancelar».
**Debes ver:** El modal se cierra sin registrar nada; la cuenta Activo sigue en «Bs -1.000,00».
**Fallo si:** Se registró algo al cancelar.

**P184.** Pulsa dos veces el botón de confirmar
**Acción:** «Casos» (pulsa «Iniciar nueva operación» si hace falta, vuelve a VES/PEN), Monto `10` → «Registrar operación» → **doble clic rápido** en «Confirmar y registrar».
**Debes ver:** **Un** solo aviso «Operación registrada (movimiento #N).» y **un** solo movimiento nuevo.
**Fallo si:** Aparecen dos movimientos iguales.

**P185.** Comprueba que no se duplicó
**Acción:** «Histórico»: mira los dos últimos movimientos.
**Debes ver:** Un único movimiento «operation» de 10 (los anteriores son pagos o ajustes de la prueba, no otra «operation» de 10).
**Fallo si:** Hay dos «operation» de 10.

**P186.** Doble clic en «Confirmar pago»
**Acción:** «Personas» → «Pagar» en Chiqui → marca «Pagar en cuotas» → «Monto de la cuota» `0.20` → «+ Añadir cuota» → **doble clic** en «Confirmar pago».
**Debes ver:** Un solo pago registrado («Pago de US$ 0,2000 a Chiqui registrado en 1 cuota.») y un solo asiento nuevo.
**Fallo si:** Se registran dos pagos.

**P187.** Refresca el navegador a mitad de un pago
**Acción:** Abre «Pagar» en Chiqui, marca «Pagar en cuotas», escribe `1.00` en «Monto de la cuota» y pulsa «+ Añadir cuota» **sin confirmar** y pulsa el botón de recargar del navegador (F5).
**Debes ver:** La app vuelve a cargar; no hay ningún modal abierto y el aviso de la cuota que estabas cargando desapareció.
**Fallo si:** La app muestra un error o queda en blanco.

**P188.** Comprueba que no se registró nada
**Acción:** «Histórico» y «Personas».
**Debes ver:** Ningún asiento nuevo de 1,00 y la deuda de Chiqui igual que antes de P187. (El diseño dice que la sesión de pago vive en memoria y se pierde al recargar.)
**Fallo si:** Aparece un pago a medias.

**P189.** Deja campos vacíos y confirma (caso)
**Acción:** «Casos» → borra el campo «Monto» (déjalo vacío).
**Debes ver:** El desglose se sustituye por el aviso «⚠ Monto a depositar inválido.» y **no hay** botón «Registrar operación».
**Fallo si:** Se puede registrar un caso sin monto.

**P190.** Deja vacío un importe en el modal de confirmación
**Acción:** Escribe Monto `10` → «Registrar operación» → en el modal, borra «Cliente deposita» → «Confirmar y registrar».
**Debes ver:** Se abre el modal de alerta de la app «Monto inválido» con ««Cliente deposita» está vacío o no es un número. Escribe un monto mayor que cero.» y botón «Entendido»; la confirmación sigue abierta y **ningún** registro.
**Fallo si:** Se registra con 0, con «NaN» o con un importe que no viste.

**P191.** Deja vacíos los campos del préstamo
**Acción:** «Balance» → «Nuevo prestamo» → sin escribir nada, mira el botón «Crear prestamo».
**Debes ver:** El botón está deshabilitado (gris) y el resumen dice «Elegí el monto.».
**Fallo si:** Se puede crear un préstamo vacío.

**P192.** Fecha pasada y fecha del pago
**Acción:** Comprueba que el modal «Pagar a Chiqui» no tiene campo «Fecha» (cierra con «Cancelar»). Luego ve a «Cuentas» → «Movimientos de capital» → «+ Contribuir capital»: elige una cuenta, escribe «Monto» `1` y «Fecha» `2020-01-15`, y pulsa «Registrar contribución».
**Debes ver:** El modal de pago no tiene campo «Fecha» (la fecha del pago es **hoy** al confirmar); el aporte con fecha `2020-01-15` sí se registra en esa fecha y en el Histórico aparece con «2020-01-15».
**Fallo si:** El modal de pago tiene campo Fecha, la fecha del aporte se ignora, o el registro se rechaza sin motivo.

**P193.** Fecha dentro de un mes cerrado
**Acción:** «Cuentas» → «Movimientos de capital» → «+ Contribuir capital»: elige una cuenta, «Monto» `5` y «Fecha» un día del **mes que cerraste en B9** → «Registrar contribución». (Si prefieres probar un pago, cierra el mes en curso y paga hoy en cuotas: el modal de pago no tiene fecha y reporta el rechazo.)
**Debes ver:** El modal de alerta de la app «No se pudo registrar» con «El periodo AAAA-MM está cerrado; no se aceptan movimientos de AAAA-MM-DD.» y botón «Entendido», el toast «No se pudo registrar: El periodo …» y **ningún** asiento nuevo; el modal de capital sigue abierto para corregir. Si pagas en cuotas con el mes en curso cerrado, el modal de alerta dice «Se registraron 0 de N cuotas: El periodo AAAA-MM está cerrado; no se aceptan movimientos de …».
**Fallo si:** El movimiento se registra en un mes cerrado, no sale el motivo en el modal, o la app se queda en blanco.

**P194.** Cambia de pestaña con un modal abierto
**Acción:** Abre «Pagar» en Chiqui (modal abierto) e intenta pulsar la pestaña «Histórico» de detrás.
**Debes ver:** No se puede: la capa del modal bloquea el fondo y la pestaña no cambia.
**Fallo si:** La pestaña cambia y el modal queda huérfano (o se pierden los datos cargados).

**P195.** Cancelar y comprobar que no quedó nada
**Acción:** Pulsa «Cancelar» y mira el Histórico.
**Debes ver:** Ningún asiento del pago cancelado.
**Fallo si:** Aparece un pago.

**P196.** Cambia de pestaña a mitad de un caso
**Acción:** «Casos» → Monto `500` → marca la casilla «Tercero (25 % de la base)» → «Aceptar» → sin registrar, ve a «Cuentas» y vuelve a «Casos».
**Debes ver:** El Monto sigue en 500 y el desglose sigue con el tercero aplicado; no se registró nada.
**Fallo si:** Se pierde el monto, el 25 % o se registra un movimiento.

**Si todo el bloque pasa: marca [x]**

---

## B11 — Integridad final

Objetivo: comprobar que el libro se puede exportar, que el manifiesto dice la verdad (cadena íntegra y
conteos) y que reimportar el respaldo deja **todo** igual.

> **Actualizado 2026-12-22:** el JSON exportado incluye `integrity` (sha256 de `settings`, `accounts`, `movements` y `periods`); la importación valida forma, cadena, numeración, settings/cuentas/periodos e integridad y es atómica. Los rechazos salen en toast y en el modal propio de la app «Respaldo rechazado».

**P197.** Exporta el JSON
**Acción:** «Histórico» → «Exportar JSON».
**Debes ver:** El aviso «Descarga: consutasas-backup-AAAA-MM-DD.json» y el archivo en tu carpeta de descargas. El JSON incluye `settings`, `accounts`, `movements`, `periods`, `integrity` (`algo: "sha256"` y `value`) y `manifest`; `integrity` cubre los cuatro bloques de datos (no `manifest`).
**Fallo si:** No se descarga nada, el archivo pesa 0 o falta `integrity`.

**P198.** Abre el Manifiesto
**Acción:** Pulsa «Manifiesto».
**Debes ver:** Un bloque de texto con «engine», «version», «generatedAt», «counts» (con «accounts», «movements» y «periods»), «chainOk», «chainHead», «periodsClosed» y «liabilitiesAccrued».
**Fallo si:** No aparece o sale un texto de error.

**P199.** Comprueba la cadena del manifiesto
**Acción:** Busca «chainOk».
**Debes ver:** «chainOk»: **true**.
**Fallo si:** Es «false».

**P200.** Comprueba los conteos del manifiesto
**Acción:** Compara «counts.movements» con el número que muestra la línea «✔ Cadena de hashes: íntegra · N movimientos».
**Debes ver:** El mismo número.
**Fallo si:** No coincide.

**P201.** Comprueba las cuentas y los periodos del manifiesto
**Acción:** Lee «counts.accounts» y «counts.periods».
**Debes ver:** «counts.accounts» = 16 y «counts.periods» = 1 (el mes que cerraste en B9).
**Fallo si:** Los números no son 16 y 1.

**P202.** Comprueba la línea de la cadena
**Acción:** Cierra el manifiesto (vuelve a pulsar «Manifiesto») y lee la línea de la cadena.
**Debes ver:** «✔ Cadena de hashes: íntegra · N movimientos · cabeza <12 caracteres>…».
**Fallo si:** Dice «ALTERADA».

**P203.** Anota el estado completo
**Acción:** Haz captura (o anota) de: los saldos de las 16 cuentas, la tarjeta Personas completa y la tabla de Préstamos.
**Debes ver:** Todo con cifras coherentes (sin «NaN»).
**Fallo si:** No puedes anotarlo porque algo está roto: es un fallo en sí mismo.

**P204.** Reimporta el respaldo
**Acción:** Pulsa «Importar JSON», elige el archivo que descargaste en P197 y espera.
**Debes ver:** El aviso «Respaldo importado: N movimientos.» con el mismo N de P200 (la importación es atómica: o reemplaza el libro completo o no lo toca).
**Fallo si:** El archivo se rechaza, o el aviso dice otro número.

**P205.** Comprueba los saldos
**Acción:** «Cuentas»: compara los 16 saldos con los que anotaste en P203.
**Debes ver:** Idénticos.
**Fallo si:** Cambia algún saldo.

**P206.** Comprueba personas y préstamos
**Acción:** «Balance»: compara «PERSONAS» y «PRESTAMOS» con lo anotado.
**Debes ver:** Idénticos (mismas personas, mismos saldos, mismos préstamos y estados).
**Fallo si:** Cambia algo.

**P207.** Comprueba el cuadre y las alertas tras importar
**Acción:** Mira el «RESUMEN» y la banda de alertas.
**Debes ver:** El distintivo sigue en «Cuadre», la cadena sigue íntegra con la misma cabeza, y las alertas son exactamente las que anotaste en P159 (no aparecen nuevas).
**Fallo si:** «Descuadre», cadena alterada o alertas nuevas.

**P208.** (Avanzado y opcional) Intenta importar un respaldo manipulado
**Acción:** Abre el archivo del P197 con el Bloc de notas, cambia **un solo número** de un importe dentro de `movements`, guárdalo con otro nombre y trata de importarlo con «Importar JSON».
**Debes ver:** El toast «Respaldo rechazado: Cadena de hashes inválida: el respaldo fue alterado.» y, además, el modal de alerta de la app con título «Respaldo rechazado», mensaje «Cadena de hashes inválida: el respaldo fue alterado.» y botón «Entendido». Al cerrarlo con «Entendido», **nada** cambia en tu libro: la importación es atómica (valida sobre una copia; si falla no reemplaza el libro).
**Fallo si:** El archivo se acepta (sería grave: querría decir que la cadena no protege nada), el modal no aparece, o el libro queda a medias.

> **Integridad sobre el resto del respaldo:** repite la manipulación cambiando un campo de `accounts`, `settings` o `periods`: el rechazo es igual en toast + modal «Respaldo rechazado» con el motivo «Integridad del respaldo inválida: el respaldo fue alterado.». Un respaldo antiguo sin `integrity` sigue admitiéndose si pasa las demás validaciones (forma y cadena).

**P209.** Termina la prueba
**Acción:** Cierra la ventana de incógnito.
**Debes ver:** Al volver a abrir una ventana normal, tu libro real está exactamente igual que antes de empezar.
**Fallo si:** Algo de esta prueba aparece en tu libro real (señal de que ejecutaste pasos fuera de incógnito: avísame cuanto antes).

**Si todo el bloque pasa: marca [x]**

---

## B12 — Móvil

Objetivo: repetir en el teléfono los bloques más “de pantalla” (B3, B4, B5 y B7) y comprobar que no hay
desplazamiento horizontal y que los modales caben.

> En el teléfono tienes un libro nuevo y vacío (otra ventana de incógnito, otro dispositivo). No hay que
> repetir todo el plan: sólo estos cuatro bloques, con los mismos criterios.

> **Actualizado 2026-12-22:** los flujos de esta sección usan la UI actual: «Ajustar saldo», el modal de pago con «Pagar en cuotas» y cuotas editables, y los modales de Estadísticas y Corte. Los modales de aviso y confirmación son propios de la app (no diálogos nativos del navegador ni del sistema).

**P210.** Abre la app en el teléfono
**Acción:** En el teléfono, abre una pestaña de incógnito y entra a `https://ads-sense-cheapest-farms.trycloudflare.com`.
**Debes ver:** La app con las cinco pestañas en una fila arriba (si no caben, se reparten en dos líneas), el contenido en una sola columna y, arriba a la derecha, el botón «Modo Phone».
**Fallo si:** No carga, o el contenido se ve apretado en dos columnas.

**P211.** Pasa a «Modo Phone»
**Acción:** Pulsa el botón «Modo Phone» de la cabecera.
**Debes ver:** La barra de pestañas se va **abajo, fija**, y el botón pasa a decir «Modo Web».
**Fallo si:** No cambia nada al pulsarlo.

**P212.** Comprueba que no hay scroll horizontal
**Acción:** Recorre las cinco pestañas deslizando el dedo de derecha a izquierda sobre el contenido.
**Debes ver:** La página **no** se mueve de lado en ninguna pestaña.
**Fallo si:** La página se desplaza horizontalmente en alguna.

**P213.** Prepara una cuenta con saldo
**Acción:** «Cuentas» → tarjeta «Zelle» → «Ajustar saldo» → «Nuevo saldo» `200` → «Del negocio» → «Guardar».
**Debes ver:** Hint «Se añadirán +US$ 200,0000», aviso «Zelle: añadidos US$ 200,0000» y Zelle con «US$ 200,0000».
**Fallo si:** No se puede ajustar o el teclado del móvil no deja escribir.

**P214.** Prepara bolívares
**Acción:** «Ajustar saldo» en la tarjeta «Provincial» → «Nuevo saldo» `500000` → «Guardar».
**Debes ver:** Aviso «Provincial: añadidos Bs 500.000,00» y Provincial con «Bs 500.000,00».
**Fallo si:** El saldo no queda.

**P215.** B3 en el móvil: abre el modal del tercero
**Acción:** «Casos» → Monto `1000` → marca «Tercero (25 % de la base)».
**Debes ver:** El modal «¿A NOMBRE DE QUIÉN?» cabe entero en la pantalla, con el campo «Chiqui» y los botones «Aceptar» y «Cancelar» visibles **sin** hacer zoom ni desplazarse.
**Fallo si:** Los botones quedan fuera de la pantalla o hay que hacer zoom.

**P216.** B3 en el móvil: confirma el trade
**Acción:** «Aceptar» → «Registrar operación» → «Confirmar y registrar».
**Debes ver:** El modal de confirmación cabe completo (se ven los importes y los botones), el aviso «Operación registrada (movimiento #N).» y el Histórico con el movimiento y «tercero: Chiqui».
**Fallo si:** No se puede pulsar el botón porque está fuera de la pantalla.

**P217.** B4 en el móvil: informe de Chiqui
**Acción:** «Balance» → «Personas» → «Informe» en Chiqui.
**Debes ver:** El modal cabe; la tabla `Fecha | Par | Monto origen / Entregado | Comisión generada` se desplaza **dentro de su caja** (no arrastra la página entera).
**Fallo si:** La página entera se desplaza de lado al mirar la tabla.

**P218.** B4 en el móvil: paga una cuota
**Acción:** Cierra el informe → «Pagar» en Chiqui → marca «Pagar en cuotas» → escribe `1` en «Monto de la cuota» → «+ Añadir cuota» → «Confirmar pago».
**Debes ver:** El modal de pago cabe entero (se ven «Deuda pendiente», la casilla, «Monto de la cuota», la lista de cuotas con «Quitar», «Deuda restante después del pago», el resumen «Deuda / Pagas ahora / Queda» y los botones) y el pago se registra.
**Fallo si:** No se ven los botones o no se puede escribir en los campos.

**P219.** B5 en el móvil: descubierto
**Acción:** «Cuentas» → «Ajustar saldo» en la tarjeta «Mercantil» → «Nuevo saldo» `-100000` → «Guardar» → «Balance» → «TESORERIA».
**Debes ver:** Hint «Se quitarán Bs 100.000,00», aviso «Mercantil: quitados Bs 100.000,00»; la fila «Mercantil (descubierto)» y la tabla desplazándose **dentro** de su caja.
**Fallo si:** La página entera se desplaza de lado.

**P220.** B5 en el móvil: compensar
**Acción:** Pulsa «Compensar» en la fila de Mercantil.
**Debes ver:** El modal propio «Compensar descubierto: Mercantil» (se ve en mayúsculas) cabe entero, con «Cantidad a comprar», la cuenta, la tasa y el resumen visibles, y el botón «Compensar» alcanzable. Pulsa «Cancelar» sin confirmar.
**Fallo si:** No se llega al botón.

**P221.** B7 en el móvil: estadísticas y corte
**Acción:** «Histórico» → «Estadísticas» → «Por mes» → cambia «Métrica». Cierra y pulsa «Corte mensual».
**Debes ver:** El modal de Estadísticas cabe; el gráfico se adapta al ancho (no se sale del recuadro), la tabla se desplaza dentro de su caja y no hay scroll horizontal de página. El modal «Corte mensual» también cabe con su selector «Mes» y los bloques «RESULTADO DEL MES», «TESORERÍA DEL MES» y «PENDIENTE AL CIERRE» sin desbordar la página.
**Fallo si:** El gráfico se corta, el corte desborda la página o la página se desplaza de lado.

**P222.** Recorre las cinco pestañas
**Acción:** Visita Casos, Cuentas, Balance, Histórico y Tasas en el móvil.
**Debes ver:** Ninguna provoca desplazamiento horizontal de la página y todos los botones se pueden pulsar con el dedo.
**Fallo si:** Alguna pestaña se desplaza de lado o tiene botones inalcanzables.

**Si todo el bloque pasa: marca [x]**

---

## B13 — Nube / sincronización

Objetivo: comprobar el respaldo/sincronización del libro entre dos dispositivos (PC y teléfono) con el
Worker `consutasas-sync` y la base D1 `consutasas-ledger`: subir/bajar el libro, sincronizar en ambos
sentidos, trabajar sin red, resolver un conflicto de configuración, reconocer una divergencia local,
renovar el token de tasas, desvincular/reiniciar y verificar la integridad.

> **Precondición:** un libro de prueba en la PC (puedes usar la ventana de incógnito de B0/B1) y otro
> navegador/dispositivo para el teléfono. Usa **dos ventanas de incógnito separadas** (o PC + teléfono).
> El token de sync (`SYNC_TOKEN`) es un secreto: **nunca lo pegues en el chat, en un issue ni en la
> documentación**.

### Paso P223 — Generar `SYNC_TOKEN` localmente y cargarlo como secret
**Acción:** En tu terminal local genera un token largo con `openssl rand -hex 32` (o en la consola de Cloudflare) y cárgalo en el Worker de sync con `cd workers/sync-worker && npx wrangler secret put SYNC_TOKEN` (pega el valor cuando lo pida; también puede hacerse en Cloudflare → Workers & Pages → `consutasas-sync` → Settings → Variables and Secrets).
**Qué debes ver:** Wrangler confirma que el secret `SYNC_TOKEN` quedó guardado; `npx wrangler secret list` muestra `SYNC_TOKEN` sin revelar el valor; el token quedó anotado solo en tu gestor local (no en el chat).
**Fallo si:** El secret no aparece, se imprime el valor en un log/documento o el Worker queda sin `SYNC_TOKEN` (`GET /ledger` respondería `500 missing_secret`).
**Repórtame:** salida de `wrangler secret list` (sin el valor), si falló el comando y el mensaje exacto.

### Paso P224 — Desplegar/verificar el Worker `sync-worker`
**Acción:** Si corresponde, desplega `workers/sync-worker` con `npx wrangler deploy` en `workers/sync-worker` o desde GitHub Actions → «Worker deploy» → Run workflow eligiendo la rama; luego abre `https://consutasas-sync.secrfinanzas.workers.dev/health`.
**Qué debes ver:** El health responde un JSON con `"ok":true`, `"service":"consutasas-sync"` y `"version":"1.0.0"`; el workflow corre también los tests del Worker (`workers/sync-worker/test/worker-tests.js`).
**Fallo si:** El health da error/CORS raro, el deploy falla o el workflow no incluye el worker de sync.
**Repórtame:** URL del health con su respuesta, estado del run de Actions y mensaje de error si lo hay.

### Paso P225 — Preparar PC y teléfono y mirar el badge Nube
**Acción:** Abre la app en una ventana de incógnito en la PC y en otra ventana de incógnito en el teléfono (sin vincular todavía). Mira la cabecera junto a «Reciente/Aceptable».
**Qué debes ver:** En ambos dispositivos el botón/badge de la cabecera dice **«Nube: sin configurar»** (aspecto de sello, clicable) y al pulsarlo se abre el modal **Nube** con la ayuda para vincular el teléfono y el campo **Token de sincronización** (password).
**Fallo si:** No existe el badge, dice otro estado sin haber puesto token o al pulsarlo no abre el modal.
**Repórtame:** texto exacto del badge y qué pasa al pulsarlo (captura de la cabecera/modal).

### Paso P226 — Vincular la PC con el token
**Acción:** En la PC pulsa el badge **Nube**, pega el `SYNC_TOKEN` en **Token de sincronización** y pulsa **Guardar token**. Cierra el modal con **Cerrar**.
**Qué debes ver:** Toast «Token guardado. Sincronizando…», luego el badge cambia a **«Nube: al día»** (o «Nube: sin conexión» si no hay red) y en el modal el estado deja de decir «sin configurar»; el campo queda vacío con placeholder de token configurado.
**Fallo si:** El token no se guarda, el badge se queda en «sin configurar» o aparece «Token de sincronización inválido» (revisa que sea el mismo `SYNC_TOKEN`).
**Repórtame:** texto del badge/estado, toast/modal visto y si el token es el mismo del Worker.

### Paso P227 — Crear un movimiento de prueba en la PC
**Acción:** En la PC, pestaña **Cuentas** → tarjeta **Zelle** → **Ajustar saldo** → «Nuevo saldo» `100` → ámbito «Del negocio» → **Guardar**.
**Qué debes ver:** Toast «Zelle: añadidos US$ 100,0000», Zelle con «US$ 100,0000» y en **Histórico** el movimiento «#1 · <fecha de hoy> · Apertura» con la cadena íntegra.
**Fallo si:** El saldo no queda en 100 o no aparece el asiento #1.
**Repórtame:** saldo de Zelle, número/nombre del último movimiento y estado de la cadena.

### Paso P228 — Subir el libro de la PC a la nube
**Acción:** En la PC pulsa el badge **Nube** → **Subir libro de este dispositivo** → confirma **Subir libro**.
**Qué debes ver:** Toast «Libro subido a la nube (1 movimiento(s)).», el estado pasa a **al día**; en el modal desaparece el botón **Subir libro de este dispositivo** (la nube ya no está vacía); `seq` y `rev` del detalle son ≥ 1 y coinciden con el libro (1 movimiento, `rev` 1).
**Fallo si:** Da `already_initialized` sin motivo (ya había libro de una prueba anterior), error de red/validación, o el libro local cambia.
**Repórtame:** mensaje/toast, estado/seq/rev visibles y si el error es de nube preinicializada.

### Paso P229 — Vincular el teléfono y traer el libro
**Acción:** En el teléfono abre la app con el enlace que incluye `#sync=<tu-token>` (o pega el token en **Nube** → **Guardar token**). Si el libro no aparece solo en unos segundos, pulsa **Nube** → **Traer libro** (visible mientras el libro local siga vacío) y confirma.
**Qué debes ver:** Si usaste `#sync=`, el fragmento se limpia de la barra de direcciones y el token queda guardado. El libro llega solo (pull automático al vincular) o con **Traer libro**: toast «Libro traído de la nube (1 movimiento(s)).» si lo pulsaste, Zelle con «US$ 100,0000», el movimiento #1 en Histórico, cadena «íntegra» y badge **«Nube: al día»**; `seq`/`rev` iguales a la PC.
**Fallo si:** El libro no llega, se duplica el movimiento, la cadena dice «ALTERADA» o el token no se guarda con `#sync=`.
**Repórtame:** barra de direcciones antes/después, estado del badge, movimientos y saldos que ves.

### Paso P230 — Registrar en la PC y verlo en el teléfono
**Acción:** En la PC registra otro movimiento (p. ej. **Cuentas** → **Panamá** → **Ajustar saldo** → `50` → **Guardar**) y pulsa **Nube** → **Sincronizar ahora**. En el teléfono pulsa **Nube** → **Sincronizar ahora**.
**Qué debes ver:** En la PC aparece el asiento #2 y la cola se vacía (estado al día). En el teléfono llega el asiento #2 con el mismo hash/cabeza que la PC, Panamá en «US$ 50,0000» y la cadena íntegra.
**Fallo si:** El teléfono no lo ve, los hashes difieren o el orden cambia.
**Repórtame:** seq/rev de cada dispositivo, hash visible del último movimiento y estado de cadena.

### Paso P231 — Registrar en el teléfono y verlo en la PC
**Acción:** En el teléfono registra un movimiento (p. ej. **Cuentas** → **Perú** → **Ajustar saldo** → `20` → **Guardar**) y pulsa **Sincronizar ahora**. Luego en la PC pulsa **Sincronizar ahora**.
**Qué debes ver:** El asiento queda **después** del anterior (seq #3), la PC lo recibe al sincronizar con el mismo hash que el teléfono, y ambas cadenas siguen íntegras.
**Fallo si:** Se duplica, se reordena o la cadena de alguno deja de verificar.
**Repórtame:** seq/rev de ambos, hash del #3 y mensaje de error (si hay).

### Paso P232 — Trabajar sin red en la PC (cola pendiente)
**Acción:** En la PC desconecta la red (modo avión o DevTools → Network → Offline), registra un movimiento (p. ej. **Cuentas** → **Efectivo USD** → **Ajustar saldo** → `10` → **Guardar**) y espera unos segundos.
**Qué debes ver:** El saldo local se actualiza, el asiento aparece en Histórico y la cadena local sigue íntegra; el badge de Nube muestra **pendiente** o **sin conexión** con la cantidad de pendientes (1). No se pierde nada ni aparece un error grave.
**Fallo si:** El movimiento no se registra localmente, la app se rompe o la cadena local se altera.
**Repórtame:** estado del badge, cantidad de pendientes y cadena local.

### Paso P233 — Volver la red y confirmar la cola
**Acción:** En la PC quita el modo avión/Offline y pulsa **Nube** → **Sincronizar ahora**. Luego sincroniza el teléfono.
**Qué debes ver:** La PC empuja el pendiente en orden (FIFO), el estado vuelve a **al día**, el pendiente desaparece del modal Nube y `seq`/`rev` avanzan; el teléfono recibe el mismo movimiento con el mismo hash.
**Fallo si:** El pendiente queda colgado, se duplica o el teléfono no lo recibe.
**Repórtame:** cantidad de pendientes antes/después, seq/rev finales y hash del movimiento.

### Paso P234 — Conflicto de configuración: cambiar cuentas en la PC sin sincronizar
**Acción:** En la PC activa modo avión/Offline y crea una cuenta nueva: **Cuentas** → **+ Agregar cuenta** → Nombre `Conflicto PC`, Moneda `USD`, Tipo `Banco`, **Agregar cuenta**. NO sincronices (está sin red).
**Qué debes ver:** La cuenta «Conflicto PC» aparece en la PC y el cambio local queda pendiente de publicar (sin errores).
**Fallo si:** No se puede crear la cuenta o la app intenta sincronizar y falla de forma visible.
**Repórtame:** cuentas nuevas visibles y estado del badge.

### Paso P235 — El teléfono publica otro cambio de cuentas
**Acción:** En el teléfono (con red) crea una cuenta `Conflicto Tel` (**Cuentas** → **+ Agregar cuenta** → Nombre `Conflicto Tel`, Moneda `USD`, Tipo `Banco` → **Agregar cuenta**) y pulsa **Nube** → **Sincronizar ahora**.
**Qué debes ver:** El teléfono sincroniza sin conflicto (su `rev` de configuración sube), toast/estado al día y «Conflicto Tel» queda en la nube.
**Fallo si:** El teléfono falla o pierde cuentas.
**Repórtame:** rev visible antes/después y cuentas que ve el teléfono.

### Paso P236 — La PC sincroniza y aparece el conflicto
**Acción:** En la PC quita el modo avión/Offline y pulsa **Nube** → **Sincronizar ahora**. Observa la alerta y abre el modal **Nube**.
**Qué debes ver:** Estado **conflicto** / badge «Nube: conflicto»; modal de alerta «Conflicto de configuración con la nube» con el motivo real; en el modal Nube aparece la sección de conflicto con la rev remota y los botones **Usar la configuración de la nube** y **Subir mi configuración y pisar la nube** (deshabilitados si hay un sync en curso). La cuenta «Conflicto PC» sigue en el libro local y la nube NO fue pisada.
**Fallo si:** Se resuelve solo, se pierde «Conflicto PC», la nube cambia sin confirmación o no aparece el modal.
**Repórtame:** textos de estado/alerta, rev del conflicto y cuentas en PC.

### Paso P237 — Resolver el conflicto adoptando la nube
**Acción:** En la PC, en el modal Nube, pulsa **Usar la configuración de la nube** → confirma **Adoptar** (alternativa a probar: **Subir mi configuración y pisar la nube** → confirmar **Sobrescribir**).
**Qué debes ver:** Toast de éxito; el estado vuelve a **al día**, el conflicto desaparece y las cuentas quedan coherentes: al adoptar, «Conflicto Tel» está y «Conflicto PC» ya no; al sobrescribir, al revés y la nube recibe tu configuración tras la confirmación.
**Fallo si:** La cuenta local/remota queda mezclada, el conflicto no se limpia o se pisa sin confirmación.
**Repórtame:** opción elegida, toast/estado y lista de cuentas resultante en PC y teléfono.

### Paso P238 — `local_divergent`: dispositivo con libro propio
**Acción:** En una **tercera ventana de incógnito** (sin vincular), crea un movimiento local propio (p. ej. **Cuentas** → **Zelle** → **Ajustar saldo** → `50` → **Guardar**). Después pulsa el badge **Nube**, pega el mismo `SYNC_TOKEN`, pulsa **Guardar token** y luego **Sincronizar ahora**.
**Qué debes ver:** Badge **«Nube: libro local distinto»**; modal de alerta «Libro local distinto al de la nube» explicando que este dispositivo tiene un libro local que no coincide; **el libro local NO se reemplaza** (el movimiento #1 de 50 sigue). Al abrir **Nube**, la sección de divergencia explica la situación y ofrece **Reemplazar mi libro por el de la nube** y **Desvincular este dispositivo**. No se hace ninguna escritura automática en la nube.
**Fallo si:** El libro local se pisa solo, se borra el movimiento, se sube algo a la nube o no aparece la explicación/acciones.
**Repórtame:** estado/badge, texto de la alerta/sección y el movimiento local que seguís viendo.

### Paso P239 — Resolver la divergencia reemplazando con respaldo previo
**Acción:** En esa tercera ventana, en **Nube** → sección de divergencia → **Reemplazar mi libro por el de la nube** → confirma **Reemplazar**. Si querés probar el aborto, antes bloqueá la descarga (por ejemplo, cancelando/negando la descarga del navegador).
**Qué debes ver:** Primero se descarga un respaldo JSON local (`consutasas-backup-AAAA-MM-DD.json`); si la descarga falla, aparece el modal «No se pudo crear el respaldo» con el motivo y **no se reemplaza nada**. Si la descarga funciona, luego se reemplaza el libro por el de la nube, el estado pasa a **al día**, desaparece la divergencia y el #1 local de 50 ya no está (quedan los movimientos de la nube).
**Fallo si:** Se reemplaza sin respaldo, no aparece el modal de error si falla la descarga o el libro queda mezclado.
**Repórtame:** si se descargó el JSON, texto del modal si falló y movimientos finales.

### Paso P240 — Desvincular un dispositivo
**Acción:** En un dispositivo vinculado abre **Nube** → **Desvincular este dispositivo** → confirma **Desvincular**.
**Qué debes ver:** Toast «Dispositivo desvinculado de la nube.»; el badge vuelve a **«Nube: sin configurar»**; el libro local queda como estaba; en DevTools `localStorage` ya no está `ct_sync_token` ni el estado/cola de sync; la nube conserva su copia (visible desde el otro dispositivo).
**Fallo si:** El libro local se borra, la nube pierde datos o el token sigue guardado.
**Repórtame:** badge final, si `ct_sync_token` desapareció y qué ve el otro dispositivo.

### Paso P241 — Reiniciar el libro (queda desvinculado)
**Acción:** En un dispositivo vinculado ve a **Cuentas** → **Reiniciar libro** → escribe `BORRAR` → **Descargar respaldo y reiniciar**.
**Qué debes ver:** El diálogo avisa «Libro reiniciado. Este dispositivo quedó desvinculado de la nube; la nube conserva su copia.»; se descarga el respaldo, la app recarga con el libro vacío y el badge **«Nube: sin configurar»**; la nube conserva sus movimientos (verificable desde el otro dispositivo).
**Fallo si:** El dispositivo sigue vinculado y el pull devuelve el libro remoto, se pierde el respaldo o la nube cambia.
**Repórtame:** texto del diálogo/aviso, badge tras recargar y estado del otro dispositivo.

### Paso P242 — Renovación del token de tasas (`token_expired`)
**Acción:** Simula un `GH_TOKEN` vencido/inválido (o esperá el vencimiento real) y en la app pulsa **Tasas** → **Actualizar** o **Forzar bot**. Luego corregí el secret en Cloudflare y volvé a la app.
**Qué debes ver:** Se abre el modal propio **«El token de tasas necesita renovarse»** con el paso a paso (GitHub → Settings → Developer settings → Fine-grained tokens → New token para `afvelis/consutasas` con `Actions: Read and write`; copiar el token; Cloudflare → Workers & Pages → `consutasas-rates-test` → Settings → Variables and Secrets → editar `GH_TOKEN` → pegar) y el botón **«Ya lo actualicé, reintentar»**. Mientras tanto, las tasas ya publicadas siguen disponibles (fallback/cron) y el libro/sync no se afectan. Al corregir y pulsar el botón, el modal se cierra y aparece toast «Actualización de tasas reintentada.».
**Fallo si:** La app se queda muda, rompe las tasas ya mostradas, no ofrece el botón de reintento o el botón no reintenta el refresh.
**Repórtame:** captura del modal, si el botón reintentó y si las tasas viejas siguieron visibles.

### Paso P243 — `chainOk` en Manifiesto, Exportar e Importar
**Acción:** En la PC ve a **Histórico** → **Mes y respaldo** → **Manifiesto**; luego **Exportar JSON** y guardá el archivo. En una ventana de incógnito limpia y sin token, ve a **Histórico** → **Importar JSON** y elegí ese archivo (si preferís, probá importar con token para ver que se pide decisión en vez de mezclar).
**Qué debes ver:** El manifiesto muestra `"chainOk": true`, `counts.movements` igual al número de asientos visibles y un `chainHead` de 64 hex; el JSON exportado trae `format: "consutasas/v2"`, `integrity.algo: "sha256"` y `manifest` con los mismos valores. Al importar en la ventana limpia, los movimientos, saldos y cadena íntegra coinciden; con token configurado, en vez de mezclar aparece la decisión de `local_divergent` (Respaldo importado no es el libro de la nube).
**Fallo si:** `chainOk` es `false`, los conteos/hash no coinciden, la importación pierde o altera movimientos, o con token se mezclan libros.
**Repórtame:** salida del manifiesto (conteos/chainHead/chainOk), resultado de Exportar e Importar y, si aplica, estado de divergencia.

**Si todo el bloque pasa: marca [x]**

## Criterios de aprobación

Para pasar a producción tiene que cumplirse **todo** esto:

1. **Cero fallos en B1–B11 y B13.** Un solo paso con «Fallo si» cumplido bloquea el pase. (Los pasos marcados
   como «anótalo» u «observación» no bloquean por sí solos: se decide con el informe.)
2. **Ningún «Descuadre» y ninguna «Cadena ALTERADA»** en ningún momento de la prueba (P7, P24, P73, P93,
   P160, P199, P202, P207).
3. **Las cuentas de aritmética cuadran**: 25 % de la plusvalía, diezmo 10 % de lo que queda, neto =
   plusvalía − tercero − diezmo; Valor US$ = Unidades ÷ Hoy; No realizada = Valor − Coste; resultado de la
   compensación = cobraste − pagas; resultado del préstamo = cobrado − origen.
4. **No se duplica nada**: un doble clic en «Confirmar y registrar» o en «Confirmar pago» deja **un** solo
   asiento.
5. **Nada se pierde en silencio**: recargar a mitad de un pago no deja asientos a medias; cancelar
   («Cancelar») o **«Quitar»** una cuota no deja rastro; una fecha de un mes cerrado se rechaza con el
   motivo en el modal de alerta de la app.
6. **Integridad**: el manifiesto dice «chainOk: true», los conteos coinciden con la pantalla y reimportar el
   respaldo deja saldos, personas y préstamos idénticos.
7. **Alertas**: las cinco se comportan como dice B9 (aparecen, desaparecen cuando se resuelven desde la app,
   y las dos que no se pueden resolver quedan documentadas).
8. **Móvil usable** (B12): sin scroll horizontal de página y con todos los modales y botones alcanzables.
9. **Ningún fallo grave de datos**: no aparece «NaN», «Infinity», «undefined» ni importes que cambian solos;
   no se borra ningún asiento anterior; el saldo de una cuenta siempre coincide con
   apertura + créditos − débitos.

Si algo de esto falla, **no se pasa a producción**: se reporta y se corrige.

---

## Cómo reportarme un fallo

Para cada fallo, mándame **una línea por fallo** con estos cuatro datos:

1. **Número de paso** (por ejemplo «P142») y bloque («B9»).
2. **Qué esperabas** (copia la línea «Debes ver» del paso).
3. **Qué viste** (lo que apareció en pantalla, con el texto exacto si es un mensaje).
4. **Captura de pantalla** si puedes (o foto del móvil). Si el fallo es un importe, recorta la zona donde
   se ve el número.

Añade, si lo sabes:

- **Navegador y dispositivo** («Chrome en Windows», «Safari en iPhone»).
- **Qué estabas haciendo justo antes** (una acción anterior puede explicar el fallo).
- **Si el fallo se repite**: cierra la ventana de incógnito, abre otra y repite desde el principio del
  bloque. Si no se repite, dilo igual: los fallos que aparecen una sola vez también son fallos.
- **El estado del libro** en ese momento: los saldos de las cuentas implicadas y el número del último
  movimiento («#N»).

Formato sugerido (una línea por fallo):

`P142 (B9) · esperaba: la banda muestra «⚠ 1 alerta de cuenta» · vi: la banda no aparece y Banesco está en −20 · captura: sí · Chrome/Windows · se repite: sí`

Con eso puedo reproducirlo y corregirlo.
