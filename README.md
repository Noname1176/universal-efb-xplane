# EFB Universal para X-Plane / Universal EFB for X-Plane

[Español](#español) · [English](#english)

> **Aviso / Disclaimer:** proyecto no oficial, sin afiliación con Laminar Research ni con X-Plane. *Unofficial project, not affiliated with Laminar Research or X-Plane.*

---

## Español

EFB (Electronic Flight Bag) moderna, de código abierto y gratuita para X-Plane 12.

### Funciones

- **Planificador de rutas**: crea y edita rutas con aerovías y SID/STAR, con importación de SimBrief y exportación `.fms`.
- **Performance de despegue y aterrizaje**: V1, VR, V2, flaps, empuje reducido y distancias de pista, usando el peso, el clima y la pista leídos del simulador.
- **Interfaz moderna** y usable en cualquier pantalla: dentro de la cabina (también en VR) o en una tablet Android conectada al PC por wifi.

### Cómo funciona

- Un **plugin para X-Plane** (C++, SDK XPLM) lee los datos del simulador, hace todos los cálculos y sirve la app por la red local (HTTP + WebSocket).
- La **app web** (React + TypeScript) se muestra dentro del simulador o en la tablet. En Android:
  - encuentra el PC automáticamente o escaneando un código QR,
  - se instala desde Chrome como app a pantalla completa (PWA),
  - se empareja con un código de 6 dígitos,
  - y se reconecta sola si se cae el wifi.

### Estructura

- `plugin/`: núcleo C++ del plugin.
- `web/`: interfaz de la EFB.
- `tools/`: utilidades de desarrollo (servidor de pruebas sin X-Plane).

### Estado

Fase 0: prototipo del puente de datos entre el simulador y la app. Instrucciones para probarlo en [docs/fase-0.md](docs/fase-0.md).

Cálculo aproximado de despegue y aterrizaje: [docs/despegue-aterrizaje.md](docs/despegue-aterrizaje.md).

### Licencia

[MIT](LICENSE). El proyecto se escribe desde cero; AviTab se usa solo como referencia de ideas, sin reutilizar su código.

### Aviso

Proyecto no oficial. No está afiliado, patrocinado ni aprobado por Laminar Research. X-Plane es una marca registrada de Laminar Research.

**No usar para navegación real.** Los cálculos de performance son aproximados y solo para simulación.

---

## English

A modern, free and open-source EFB (Electronic Flight Bag) for X-Plane 12.

### Features

- **Route planner**: build and edit routes with airways and SID/STAR, with SimBrief import and `.fms` export.
- **Takeoff and landing performance**: V1, VR, V2, flaps, reduced thrust and runway distances, using weight, weather and runway data read from the simulator.
- **Modern interface** that works on any screen: inside the cockpit (VR included) or on an Android tablet connected to the PC over Wi-Fi.

### How it works

- An **X-Plane plugin** (C++, XPLM SDK) reads simulator data, does all the calculations and serves the app over the local network (HTTP + WebSocket).
- The **web app** (React + TypeScript) is shown inside the simulator or on the tablet. On Android it:
  - finds the PC automatically or via a QR code,
  - installs from Chrome as a full-screen app (PWA),
  - pairs with a 6-digit code,
  - and reconnects on its own if Wi-Fi drops.

### Layout

- `plugin/`: C++ plugin core.
- `web/`: EFB user interface.
- `tools/`: development tools (mock server that runs without X-Plane).

### Status

Phase 0: prototype of the data bridge between the simulator and the app. How to try it (in Spanish): [docs/fase-0.md](docs/fase-0.md).

Approximate takeoff and landing performance (in Spanish): [docs/despegue-aterrizaje.md](docs/despegue-aterrizaje.md).

### License

[MIT](LICENSE). Written from scratch; AviTab is used only as a source of ideas, with none of its code reused.

### Disclaimer

Unofficial project. Not affiliated with, sponsored or endorsed by Laminar Research. X-Plane is a registered trademark of Laminar Research.

**Not for real-world navigation.** Performance calculations are approximate and for simulation only.
