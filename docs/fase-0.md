# Fase 0: datos del avión en vivo en la tablet

Primer prototipo. El plugin lee unos pocos datos del simulador y los muestra en
vivo en una página web que se abre en la tablet por wifi.

Datos que muestra: avión (código ICAO), velocidad indicada, altitud, rumbo
magnético, velocidad vertical, velocidad sobre el suelo, peso total, posición y
si el avión está en tierra o en vuelo.

## Instalar en X-Plane 12 (Windows)

1. En GitHub, abre la pestaña **Actions**, entra en la última ejecución correcta
   de **Build plugin** y descarga `UniversalEFB-windows-R.V.bBBB` (abajo, en *Artifacts*).
2. Descomprime el zip. Dentro hay una carpeta `UniversalEFB`.
3. Copia esa carpeta en `X-Plane 12\Resources\plugins\`. Debe quedar así:

   ```
   X-Plane 12\Resources\plugins\UniversalEFB\win_x64\UniversalEFB.xpl
   X-Plane 12\Resources\plugins\UniversalEFB\web\index.html
   ```

4. Arranca X-Plane y empieza un vuelo. La primera vez, Windows puede preguntar
   si X-Plane puede usar la red: permite el acceso en **redes privadas**.

## Abrir la EFB en la tablet

1. La tablet tiene que estar en la misma wifi que el PC.
2. Busca la dirección en `X-Plane 12\Log.txt`, en una línea como esta:

   ```
   [UniversalEFB] open http://192.168.1.20:8320 on your tablet (same Wi-Fi)
   ```

3. Abre esa dirección en Chrome en la tablet. Arriba a la derecha verás
   **En vivo** en verde cuando llegan datos. El botón ⛶ pone la pantalla completa.

Si se cae la wifi, reinicias X-Plane o vuelves de otra aplicación de la tablet, la
página se reconecta sola en unos segundos.

## Probar sin X-Plane

Con Node.js instalado:

```
node tools/mock-server.mjs
```

Sirve la misma página con un vuelo simulado en `http://localhost:8320`.

## Compilar desde el código

Hace falta CMake 3.20 o superior y un compilador de C++17 (Visual Studio 2022 en
Windows, Xcode en Mac, GCC o Clang en Linux).

```
cmake -S plugin -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
cmake --install build --config Release --prefix dist
```

El SDK de X-Plane se descarga solo. Para usar una copia local, añade
`-DXPLANE_SDK_DIR=C:/ruta/al/SDK` al primer comando. El resultado queda en
`dist/UniversalEFB`.

## Versiones

Formato **R.V.BBB**: R es la release definitiva, V una actualización de esa
release (colores, diseño, correcciones) y BBB la versión de prueba interna
(beta). R.V se fija en `plugin/CMakeLists.txt`. BBB vuelve a 1 con cada R.V
nueva: la CI lo calcula como 1 + los commits desde que se cambió la línea de
la versión, así que cada cambio da una beta nueva. Las betas
llevan una `b` delante del número para no confundirlas con una versión
publicada: `2.1.b125` es la beta 125 de la release 2, actualización 1. Las
públicas van sin `b`: `2.0.0`, `2.1.0`.

La versión aparece en el nombre del zip, en `UniversalEFB/VERSION.txt`, en la
cabecera de la EFB y en `Log.txt` de X-Plane.

## Cómo funciona

- `plugin/src/sim_data.cpp` lee los datarefs en el hilo principal de X-Plane
  10 veces por segundo y guarda una copia protegida con un mutex.
- `plugin/src/server.cpp` arranca un servidor HTTP + WebSocket en el puerto
  8320 en un hilo aparte ([cpp-httplib](https://github.com/yhirose/cpp-httplib),
  licencia MIT). Sirve `web/`, `GET /api/state` (JSON) y `WS /ws`, que envía
  el estado 10 veces por segundo.
- `web/app.js` se conecta al WebSocket, pinta los datos y reintenta la conexión
  con espera creciente (hasta 5 s) si se corta o si dejan de llegar datos.

## Pendiente para las siguientes fases

- Descubrimiento automático del PC y código QR.
- Emparejamiento con código de 6 dígitos.
- Instalación como app (PWA). Chrome solo permite instalar una PWA servida por
  HTTPS o desde `localhost`, así que habrá que resolver cómo servirla con
  certificado en la red local.
- Ventana dentro del simulador.
