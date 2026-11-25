# Blue Burst — Room 01

Prototipo 2D estilo Sonic hecho con three.js. Una sola sala, viewpoint fijo, pensado para correrse en PCs poco potentes.

## Arranque

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # genera dist/
npm run preview  # sirve dist/
```

## Controles

- `Enter`: empezar / reintentar.
- `←` / `→` (o `A` / `D`): moverse con inercia. Mantén para entrar en boost.
- `Espacio` / `W` / `↑`: saltar. Pulsa dos veces seguidas para hacer doble salto.

## Modos de juego

- **ROOM 01**: gana llegando a la meta azul antes de que acaben los 60 s. Botón `ROOM 01`.
- **ENDLESS** (`Enter` desde el menú): no hay meta; el escenario se desplaza infinitamente y cada vez más rápido. Sobrevive: sumas puntos por distancia, anillos y enemigos; al morir se acaba la partida.

En ambos modos: salta sobre los enemigos para eliminarlos (spin attack), el contacto lateral te quita los anillos, los anillos valen 100 puntos y son escudo de un golpe, y las espinas matan. Al morir aparece un aviso rojo de **GAME OVER** con botón `REINTENTAR` (o `Enter`); en ROOM 01 agotar el tiempo muestra **TIME UP** en rojo. Los checkpoints siguen marcando el punto de partida, pero una muerte termina la partida.

## Performance

- Cámara ortográfica fija, `MeshBasicMaterial`, sin luces, sombras ni postprocesado.
- Backing store fijo de 960×540; DPR limitado a 1.25; `antialias:false`.
- Un único atlas de 200×81 px (22 frames) compartido por todos los sprites.
- Terreno en **1 draw call** (geometría merged con vertex colors); anillos y partículas en `InstancedMesh`; ~8 draw calls totales.
- Pool de partículas (48), fixed timestep de 60 Hz, cero asignaciones por frame en las loops calientes.
- Pausa automática cuando la pestaña está oculta.

## Assets

Sprite sheet: **"8 Color Full Game Sprite & Tiles"** de **Amaweks** (OpenGameArt, CC-BY 4.0). Ver `CREDITS.md`. El atlas se regenera con `python tools/build_atlas.py`.

No afiliado a Sega. Prototipo técnico no comercial.
