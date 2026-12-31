# Cálculo de despegue y aterrizaje

Las pestañas **TAKEOFF** y **LANDING** calculan las velocidades y la pista
necesaria con el peso, el clima y la pista que leen de X-Plane. La carga y el
combustible, de SimBrief o a mano, van aparte, en **DISPATCH**. En TAKEOFF y
LANDING se pueden corregir a mano el aeropuerto, la pista, el clima y la
configuración; los pesos son siempre los del avión.

> Es un cálculo aproximado, sin tablas del fabricante. Sirve para simulación,
> no para volar de verdad.

## Qué muestra

**Despegue**: V1, VR y V2 (las avionetas solo VR), flaps, empuje (reducido
con su temperatura supuesta o FLEX, o máximo), carrera en tierra, distancia
hasta 35 ft (50 ft en avionetas), pista necesaria y pista disponible.

**Aterrizaje**: VREF y VAPP, flaps, frenada, distancia de aterrizaje, la misma
con un 15 % de margen, la distancia de despacho (×1,67 seca, ×1,92 mojada) y la
pista disponible.

En los dos: viento de cara o de cola y cruzado, altitud de presión, una barra
con el porcentaje de pista que se usa y avisos (no cabe, margen justo, viento
de cola o cruzado fuerte, peso por encima del máximo, pista sin pavimentar).

Los pesos y las distancias se muestran sin punto de miles (209327 kg).

## De dónde salen los datos

| Dato | Origen |
| --- | --- |
| Pesos | Combustible (FOB) = `m_fuel_total`; ZFW = `m_total` − combustible. TOW = ZFW + FOB. En LANDING, el combustible es el previsto al aterrizar. |
| Temperatura, QNH, viento | Clima de X-Plane en el avión (botón **Get sim weather**). El viento es en grados verdaderos, como lo da X-Plane. |
| Pistas | `apt.dat` de X-Plane: primero los paquetes de *Custom Scenery* en el orden de `scenery_packs.ini`, luego los aeropuertos globales. El plugin los lee en segundo plano al arrancar; tarda unos segundos. |
| Velocidades de pérdida, peso máximo, motores, empuje | Datos de Plane Maker del avión cargado (`acf_Vs`, `acf_Vso`, `acf_m_max`, `acf_en_type`, `acf_tmax`, `acf_pmax`) |

En **Datos del avión** se ven los valores de Plane Maker que usa el cálculo
(solo lectura).

## Cómo calcula

- **Velocidades**: la pérdida en configuración de despegue se interpola entre
  la pérdida limpia y la de aterrizaje según los flaps, y se escala con la raíz
  del peso. V2 = 1,2 × pérdida, VR unos nudos por debajo de V2, V1 entre VR − 8
  y VR según el margen de pista (5 kt menos en pista mojada). VREF = 1,3 ×
  pérdida de aterrizaje; VAPP = VREF + un tercio del viento de cara (entre 5 y
  15 kt), o VREF + 10 kt en avionetas.
- **Distancias**: física sencilla (velocidad verdadera de despegue al cuadrado
  entre dos veces la aceleración media). La aceleración sale del empuje o la
  potencia por peso, corregida por altitud y temperatura, y está ajustada con
  cifras de manual del A330, B737, ATR 72 y C172. Solo cuenta la mitad del
  viento de cara y 1,5 veces el de cola.
- **Empuje reducido** (solo reactores): la temperatura supuesta más alta con
  la que la pista necesaria todavía cabe, sin bajar más del 25 % de empuje. En
  los E-Jets el tope es más bajo, 14,5 °C por encima de ISA+15: SimBrief da 41 °C
  en LEMD con 11 °C, sin que cambie con el peso ni con la pista. Solo está
  contrastado en ese aeropuerto.
- Flaps y frenada usan los nombres de la cabina en Airbus, B737, otros
  Boeing y Embraer E-Jets (flaps 1, 2 y 4; FLEX); en el resto,
  mínimos/medios/máximos.

## DISPATCH: SimBrief y datos a mano

Los datos de SimBrief y los que escribe el piloto van en dos apartados con
colores distintos y no se mezclan:

- **SIMBRIEF · READ ONLY** (azul): PAX, CARGO, PAYLOAD, BLOCK FUEL, TRIP FUEL y
  pesos previstos del OFP. No se pueden cambiar.
- **MANUAL ENTRY** (naranja): PAX, CARGO, FUEL TO LOAD y TRIP FUEL.
  TRIP FUEL vacío (AUTO) deja que lo calcule la EFB.

**LOAD AIRCRAFT**: un solo botón elige la carga. Al principio están todos en
reposo; el que se pulsa se enciende con su color, dice LOADED en vez de LOAD, y el
otro vuelve a reposo. Encima salen las cifras en uso.

- **LOAD SIMBRIEF AIRCRAFT** (azul): carga en el avión lo del OFP.
- **LOAD X-PLANE AIRCRAFT** (verde): la carga del propio avión, por ejemplo la que
  puso su tablet. Si es la que lleva, no cambia nada. Si el EFB la había
  cambiado, la vuelve a poner, así que se puede pasar de una a otra. La diferencia
  con SimBrief se enseña pero no se marca. Sin OFP es el de serie.
- **LOAD MANUAL AIRCRAFT** (naranja, en MANUAL ENTRY): carga lo escrito a mano.

Al cargar un OFP nuevo se usan sus datos, pero **no se toca el avión** hasta pulsar
el botón: los botones vuelven a reposo y sale NOT LOADED YET. SIMBRIEF y MANUAL
también vuelven a reposo si la tablet del avión cambia la carga, o al cargar otra
vez el avión en X-Plane, para que LOADED sea siempre verdad. Escribir a
mano no cambia el que está en uso. Lo mismo dicen IN USE y NOT IN USE en cada
apartado; ONLY TRIP FUEL IN USE es cuando de ahí solo sale el TRIP FUEL.

Solo carga con el avión parado en tierra; si no, queda elegido y lo avisa. No carga
nada si se pasa del MTOW, de la carga máxima o de la capacidad de los depósitos.

- La carga va a `m_fixed` y X-Plane la reparte entre las estaciones del avión.
  El combustible va a `m_fuel`, en proporción al tamaño de cada depósito.
- Un segundo después se lee lo que hay de verdad y se avisa si no coincide:
  algunos aviones llevan su propia carga y pueden deshacer la nuestra.
- Ruta: `POST /api/load?payloadKg=&fuelKg=` con la cabecera `X-EFB`.
- Antes de poner su carga, el plugin guarda la que lleva el avión si no es suya:
  kilos por estación y combustible por depósito (`keptPayloadKg`, `keptFuelKg`).
  Vale la última: cada LOAD PLANE sustituye a la anterior. `POST /api/load?restore=1`
  la devuelve escribiendo en `m_stations`, y así vuelve también el CG. Se olvida
  al cargar otra vez el avión en X-Plane.
- La tablet propia de algunos aviones (LOAD PLANE en la del E195 de X-Crafts)
  escribe en el mismo sitio y manda la última que se pulsa. Debajo del botón se
  dice quién ha puesto la carga que hay: este EFB, otro programa después de
  cargar (con la diferencia en kg) o nadie desde aquí. El plugin recuerda lo que
  cargó (`ownPayloadKg`) hasta que se vuelve a cargar el avión en X-Plane. El
  combustible no se vigila, porque baja solo al gastarlo.
- Cada cambio de carga en tierra se apunta en
  `X-Plane 12/Output/UniversalEFB/loads.csv`, con lo que hay en cada una de las 9
  estaciones (`m_stations`), para saber qué deja cada programa.

**SimBrief**: se escribe una vez el usuario o el Pilot ID y se pulsa «Load OFP».
La tablet descarga el último OFP directamente de SimBrief (necesita internet) y lo
vuelve a mirar al abrir la página. Rellena el aeropuerto y la pista de TAKEOFF
(origen) y LANDING (destino). Al abrir la página solo se aplica un OFP nuevo, para
no pisar cambios. El OFP se comparte con la otra tablet, que no necesita usuario
ni internet para verlo; el usuario se guarda solo en la tablet donde se escribe.

**SIMBRIEF VS X-PLANE** compara tipo de avión, OEW, payload, ZFW, combustible y
peso en rampa. Avisa si el tipo no coincide, si la carga difiere más de 100 kg de
la que está en uso o si falta combustible en el aeropuerto de salida. El OEW bueno
es el de X-Plane; el de SimBrief es el de su airframe, y esa diferencia se enseña
pero no se marca.

**RECORDED FLIGHTS** dice lo que gastaron los vuelos grabados de ese avión (ver
abajo) y lo compara con el TRIP FUEL de SimBrief. Sale en ámbar si gastan más de
un 10 % más.

## Página FMS

Reúne lo que hay que teclear en el FMS, en orden: ruta (del OFP), pesos,
despegue y aproximación, cada apartado con su color de fondo: ruta en azul, pesos
en violeta, despegue en verde y aproximación en rojo. Los títulos son los de cada familia (INIT A/B y PERF en
Airbus, PERF INIT y TAKEOFF REF en Boeing…) y pueden variar según el avión.
Airbus y Boeing llevan los pesos en miles. Al tocar una línea se marca como
tecleada; si después cambia (más de 100 kg en los pesos), sale CHANGED. Las
marcas son de cada tablet y se borran al recargar la página. El viento va en
grados verdaderos y el QNH en la unidad elegida en la cabecera. Con empuje
reducido, la temperatura supuesta va en su propia línea (FLEX TO TEMP en Airbus,
SEL TEMP en Boeing, TEMP SELECT en el resto); con empuje completo no sale.

## Combustible al aterrizar y LW

LANDING enseña dos pesos, y dos botones dicen con cuál se calculan las velocidades
y la pista:

- **ACTUAL LW** = ZFW + FOB: lo que pesa el avión ahora, por si hay que aterrizar
  ya. Baja con el combustible.
- **ESTIMATED LW** = ZFW + combustible previsto al llegar al aeropuerto elegido.

En tierra se calcula con ESTIMATED y desde el despegue con ACTUAL. Si el piloto
pulsa **CALCULATED ACTUAL** o **CALCULATED ESTIMATED**, vale para ese vuelo, en las
dos tablets. La página FMS pone cuál es: ACTUAL LW o EST LW.

### Peso máximo al aterrizaje (MLW)

**Para qué hace falta.** Con el MLW el EFB dice si se puede aterrizar ya o si sobra
peso, y cuánto combustible hay que quemar o descargar antes. En una emergencia recién
despegado es el dato que decide.

**Por qué no se lee de otro sitio.** X-Plane no lo da de forma fiable. El de SimBrief,
o el de otro planificador, depende de la estructura que haya escrito cada usuario. Y
el EFB no lee la tablet propia de cada avión, porque tiene que servir para todos. Por
eso lleva su propia lista, sacada de documentos oficiales.

**Por qué hay dos ficheros `mlw.csv`:**

| Fichero | Qué es | Al actualizar el plugin |
| --- | --- | --- |
| `UniversalEFB/web/mlw.csv` | La lista oficial, 182 tipos de avión | Se cambia entero: no hay que tocarlo |
| `X-Plane 12/Output/UniversalEFB/mlw.csv` | La lista del piloto, vacía al principio | No se toca nunca |

Ninguna lista tiene todos los aviones, y salen modelos y variantes nuevos. Con la
suya, el piloto añade los que falten sin esperar a otra versión y sin perderlos al
actualizar. Es un texto que se abre con el Bloc de notas, y se lee sin internet.

**Cuál manda**, de más a menos: lo escrito en la casilla MLW de DISPATCH, la lista del
piloto y la lista oficial. Si el avión no está en ninguna, el EFB lo dice y no avisa
de sobrepeso hasta que se escriba el MLW.

**De dónde sale la lista oficial**: certificados de tipo y de ruido de EASA, tablas de
variantes de peso de Airbus y «Airplane reference code and approach speeds» y
«Reference Guide» de Boeing. El Cessna 175 es de una ficha de AOPA. De cada avión se
elige la variante de MTOW más parecido al de X-Plane. En DISPATCH se ve de dónde sale
y se puede corregir; lo escrito se guarda para ese tipo de avión, y al borrarlo vuelve
el de la lista.

**Añadir un avión**: se escribe una línea en `X-Plane 12/Output/UniversalEFB/mlw.csv`
con el Bloc de notas. El plugin crea ese fichero la primera vez, con las
instrucciones dentro, y no lo toca más, así que no se pierde al actualizar:

```
ICAO;MODELO;MTOW;MLW;FUENTE
E195;E195 AR;52290;45800;EASA
```

ICAO es el código que sale arriba a la derecha en el EFB, y los pesos van en kg. MTOW
y FUENTE pueden ir vacíos. Un avión con varias variantes lleva una línea para cada
una. Manda sobre la lista oficial, se vuelve a leer al abrir DISPATCH, y si una línea
no se entiende, DISPATCH dice cuál. Para que un avión vaya en la lista oficial de
todos, se añade con el mismo formato en `web/mlw.csv` y se pasa
`node tools/test-perf.mjs`.

- **En vuelo**, LANDING dice cuánto falta para el MLW o cuánto sobra, hasta qué FOB
  hay que bajar (MLW − ZFW) y cuánto se tarda en gastarlo al consumo medido en
  vuelo nivelado (kg por NM × GS, para que no cuente el tiempo acelerado).
- **En tierra**, DISPATCH compara el combustible previsto al llegar con el alternativo
  más la reserva final del OFP, y avisa si los vuelos grabados gastan más.

### Cómo se estima el combustible al llegar

- **En tierra**: FOB − rodaje que falta (TAXI, ver abajo) − combustible de la ruta.
  Manda el TRIP FUEL escrito a mano, si MANUAL está en uso; si no, el de SimBrief;
  y sin plan para ese aeropuerto, lo que gastó este avión en sus vuelos grabados.
  Debajo de los pesos pone de dónde sale. A menos de 5 NM del aeropuerto elegido se
  usa el FOB, porque ya ha llegado.
- **Subiendo**: FOB − lo que falta por gastar del combustible de la ruta desde el
  despegue. En el aire, los vuelos grabados van antes que SimBrief.
- **Desde el crucero**: FOB − consumo medido × distancia que queda. El consumo se
  mide en kg por NM, por lo que baja el combustible en crucero nivelado (mínimo
  5 NM, media de 40), así que vale para cualquier avión. Recién nivelado no cuenta
  hasta que deja de acelerar, porque gasta mucho más. No se mide por hora
  porque con el tiempo acelerado de X-Plane saldría multiplicado.
- **Distancia que queda, con la ruta en el FMS**: se suman los tramos que faltan en
  el FMS de X-Plane (`GET /api/route`) hasta la pista, con la STAR y la aproximación
  que estén metidas; la frustrada no cuenta. Hace falta que la ruta acabe en el
  aeropuerto elegido y que tenga algún punto de la llegada a menos de 15 NM. Así no
  se usa ni la ruta del OFP ni el rodeo medio. Funciona si el avión usa el FMS
  estándar de X-Plane; si lleva uno propio, la ruta sale vacía. Falta comprobarlo
  en el E195 de X-Crafts.
- **Distancia que queda, sin ruta en el FMS**: la ruta del OFP menos lo volado desde el despegue, que
  cuenta el plugin, y nunca menos que la línea recta. Sin OFP de ese destino,
  línea recta más un 10 %. Con vuelos grabados, la ruta total es como poco la
  línea recta más el rodeo medio de esos vuelos: en LEMD-LEBL el E195 vuela 346 y
  360 NM, y la ruta del OFP dice 299.
- **Descenso y llegada, con vuelos grabados**: desde el crucero se cuenta lo que
  gastaron las llegadas anteriores de este avión. Bajando, va dejando paso a lo que
  gasta este vuelo según se acerca a la pista.
- **Descenso y llegada, sin vuelos grabados**: se supone una llegada normal: el
  descenso (3,5 NM por cada 1000 ft) al 25 % del consumo de crucero, y las
  últimas 20 NM a 150 kt con el consumo por hora del crucero. Ya bajando, la
  parte anterior a esas 20 NM se cuenta con lo que se ha gastado de verdad en
  las últimas 10 NM. Si se va alto cerca del aeropuerto, se cuentan al menos
  3 NM por cada 1000 ft.
- **Comprobado con dos vuelos** LEMD-LEBL del E195 (24 y 27/12/2026), repetidos
  fila a fila y aprendiendo cada uno solo del otro. En tierra, el trip fuel sale a
  50-55 kg del real (2669 y 2723 kg); sin contar el rodeo se quedaba 160 y 290 kg
  corto, y SimBrief daba 2151 para el segundo. En el aire, el error del
  combustible al aterrizar queda casi siempre por debajo de 100 kg, con picos de
  300 al nivelar y de 230 en la aproximación.
- Un descenso acelerado gasta mucho menos (unos 800 kg en el vuelo del 23/12).
- Avisa si con esas cifras no llega el combustible.
- **Registro de vuelo**: el plugin guarda cada vuelo en
  `X-Plane 12/Output/UniversalEFB/flight_<fecha>_<avión>.csv`, una fila cada 5 s
  (posición, altitud, velocidades, combustible, peso, flaps, tren y NM que quedan
  en el FMS), desde el
  rodaje hasta un minuto después de parar. Parado con los motores en marcha
  también cuenta.

### Combustible de rodaje

TAXI, en DISPATCH, es lo que falta por gastar hasta la cabecera elegida en TAKEOFF:

    distancia a la cabecera × 1.4 ÷ 12 kt × consumo rodando + WAIT × consumo parado

- La distancia se mide en línea recta desde el avión. El 40 % por las curvas de las
  calles de rodaje es una suposición. En la cabecera vale 0.
- WAIT son los minutos de espera al ralentí, y es lo único que se teclea.
- Mientras se rueda baja solo, a la vez que el FOB, y no se cuenta dos veces.
- El consumo por minuto sale de los vuelos grabados: rodando y parado, a la salida y
  a la llegada. Sin vuelos, se usa el rodaje del OFP entre sus minutos.
- Si la pista elegida no está cerca del avión, vale el rodaje del OFP tal cual.
- La carrera de despegue no es rodaje: se suma al combustible de la ruta. En un E195
  son unos 65 kg, más que muchos rodajes.

### Aprender de los vuelos grabados

`web/flights.js` lee los CSV del avión cargado (`GET /api/flights?aircraft=E195` y
`GET /api/flight?name=…`) y saca la subida, el consumo de crucero y lo que quedaba
por gastar a cada 5 NM de la pista. Hace la media de los 5 últimos vuelos
completos. No cuentan los que tienen acelerado el descenso, porque el piloto
automático no vuela igual la llegada, ni los de menos de 50 NM, los que repostan
en vuelo o en los que se mueve el avión a otro sitio.
El rodaje se cuenta desde la última vez que se cargó o se quitó combustible, y sin
la carrera de despegue.

### Clima en vuelo

En vuelo, el clima «del simulador» es el que hay donde está el avión, no el del
destino: para el aterrizaje conviene escribir el del ATIS.

## Unidades, nombres y empuje

- Los botones **KG/LB** y **HPA/INHG** de la cabecera cambian las unidades de
  todas las pantallas. Por dentro (y entre tablets) todo va en kg y hPa, así
  que cada tablet puede usar sus propias unidades.
- La interfaz usa la nomenclatura de vuelo en inglés: OEW, Payload (pax +
  cargo), FOB, ZFW, TOW/LW, TORA/TODR, LDA/LDR, HW/TW/XW, PRESS ALT.
- El empuje se llama como en la cabina: Airbus FLEX o TOGA; Boeing TO, TO-1,
  TO-2 con o sin ATM (temperatura supuesta); E-Jets TO-1, TO-2, TO-3 con o sin
  FLEX; avionetas y turbohélices MAX PWR. TO-1/TO-2 restan un 10/20 % y en los
  E-Jets TO-2/TO-3 un 6/12 % (aproximado). FLEX/ATM nunca bajan más del 25 %
  del régimen elegido.
- **VFS** (velocidad de segmento final, flaps arriba): 1,59 veces la pérdida
  media entre limpio y aterrizaje al peso de despegue, y nunca menos de 1,25
  veces la limpia. El factor sale de un solo punto, el E195 a 43,1 t (195 kt).
  En turbohélices es 1,25 veces la pérdida limpia; en avionetas no sale.
- **E-Jets**: V1, VR, V2, VREF, VAPP y VAC están ajustadas con los datos de un
  E195 (flaps 1, 2, 4, 5 y FULL) y quedan a 2 kt o menos. La frustrada es con
  flaps 2 si se aterriza con 5, y con flaps 4 si se aterriza con FULL.
- **V1 en los E-Jets**: baja respecto a VR según el viento. En un E195 a 45,1 t y
  flaps 2, X-Crafts da 4 kt menos con 3 de cola, 2 con 1,5 de cara y nada con 10
  de cara; entre medias se va en línea recta, con 5 kt como mucho. SimBrief da
  siempre V1 = VR. Con más de 3 kt de cola no está contrastado.
- **VAC** (subida de aproximación, en la frustrada): 1,38 veces la pérdida con
  los flaps de la frustrada en los E-Jets. En el resto, 1,2 veces la pérdida con
  flaps intermedios, sin contrastar con ningún avión. Nunca menos que VREF. En aterrizaje también sale la VFS, al LW.
- **QNH en inHg**: en TAKEOFF y LANDING va sin punto (2992); 29.92 también vale.
- **CG (% MAC)** en despegue: siempre el del avión, que X-Plane 12 calcula con lo
  cargado (`cg_offset_z_mac`). Sale con los pesos y no se escribe a mano, para que
  no quede el de otro vuelo. Un CG adelantado sube un poco las velocidades
  (~1 % cada 10 % MAC respecto al 25 %). En Airbus da el THS (unos 2,5° UP con
  el CG al 17 % y 0 hacia el 31 %) y en el 737 las unidades de STAB TRIM (unas
  7,5 al 10 % y 3 al 30 %). Son aproximaciones lineales, no las tablas del
  fabricante. Avisa si el CG está fuera del 8–42 %.

## Varias tablets (comandante y copiloto)

Lo que se escribe en DISPATCH, TAKEOFF y LANDING (carga, combustible, cuál está en
uso, OFP, aeropuerto, pista, viento, flaps, empuje…) se comparte entre todas las
tablets conectadas: al cambiar algo en una, la otra se pone igual en menos de
un segundo. Cada tablet manda sus cambios al plugin por el WebSocket; el plugin
guarda el último de cada pantalla y lo reenvía a todas, también a las que se
conectan después.

Cada cambio del piloto lleva su hora. Al conectarse una tablet, reiniciarse
X-Plane o volver el wifi, se quedan en todas los datos que un piloto haya tocado
más tarde. Una tablet en la que no se ha escrito nada no manda los suyos, para
no borrar los de la otra. Un OFP aplicado en una tablet cuenta como aplicado en
todas: la segunda no lo vuelve a aplicar encima de lo que se haya cambiado.

La pestaña que tiene abierta cada tablet no se comparte: el comandante puede
estar en TAKEOFF y el copiloto en LIVE.

## Tamaño en la tablet

Las cinco pestañas llenan la pantalla sin desplazarse. La página busca sola la
letra más grande que cabe en cada pestaña y la vuelve a ajustar al girar la
tablet, al pasar a pantalla completa o al salir un aviso, pero nunca mientras se
escribe. Comprobado a 753 × 964 y 1129 × 588 px (tablet de 10" con la barra de
Chrome a la vista) y a 753 × 1110 y 1129 × 740 px (pantalla completa).

En apaisado hay tres columnas: pista y clima, pesos y configuración, y
resultados. Por debajo de 1000 px de ancho (tablet en vertical) el encabezado va
en dos filas, con las pestañas a todo lo ancho, los datos en dos columnas y los
resultados debajo. En un móvil va todo en una columna, con desplazamiento.

Con dos dedos se amplía la pestaña hasta cuatro veces, también a pantalla
completa, y con uno se mueve. La cabecera no se amplía, así que las pestañas
siguen a mano. Se vuelve al tamaño normal con el botón amarillo de abajo a la
derecha, juntando los dedos o cambiando de pestaña.

## Probar sin X-Plane

```
node tools/mock-server.mjs           # A330 parado en LEMD
node tools/mock-server.mjs --vuelo   # C172 volando, como en la fase 0
node tools/test-perf.mjs             # pruebas del cálculo
node tools/test-two-tablets.mjs      # dos tablets a la vez (necesita Playwright)
node tools/test-layout.mjs           # todo cabe en la tablet y se amplía (necesita Playwright)
```

El servidor de pruebas conoce LEMD, LEBL y LEPA, y también reparte los datos
entre varias pestañas del navegador como el plugin.

## Pendiente

- Comprobar en X-Plane 12 que el viento, la temperatura y el QNH coinciden con
  los del simulador (algunos datarefs cambiaron de nombre entre XP11 y XP12;
  el plugin prueba varios).
- MLW oficial de Concorde, L-1011, Citation Excel, Hawker 800, ERJ 145XR, DA40, PA-28
  y otros que aún no están en `web/mlw.csv`.
- Perfiles con datos reales para los aviones más usados.

## Posibles mejoras

- Volver a permitir corregir a mano, por avión, la velocidad de pérdida limpia,
  la de aterrizaje y el peso máximo, para aviones de terceros que traigan
  valores raros en Plane Maker. Se quitó para usar siempre los de Plane Maker;
  `aircraftModel()` en `web/perf.js` ya acepta esas correcciones.
- Tablas reales de compensador para más familias (777/787, E-Jets).
- Enviar los datos al FMS/MCDU, avión por avión, cuando sepamos cómo. De momento
  los teclea el piloto.
- Pestaña **MAP** para seguir el avión en el mapa de Little Navmap, usando el
  servidor web que trae (puerto 8965 por defecto) en el PC de X-Plane. Haría falta
  tener abierto Little Navmap, con su plugin Little Xpconnect. Falta probar si su
  página se deja abrir dentro de la nuestra.
