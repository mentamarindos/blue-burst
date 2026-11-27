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
- `Esc`: pausar / reanudar. En el modal, `↑`/`↓` (o `←`/`→`) eligen entre `REANUDAR` y `TERMINAR JUEGO`, y `Enter` confirma. `TERMINAR JUEGO` vuelve al menú principal para elegir personaje.
- `←` / `→` (o `A` / `D`): moverse con inercia. Mantén para entrar en boost.
- `Espacio` / `W` / `↑`: saltar. Pulsa dos veces seguidas para hacer doble salto.

## Personajes

Elige en el menú antes de empezar:

| Personaje | Habilidad |
|---|---|
| **SONIC** | Máxima velocidad y boost más rápido (660 px/s). Usa el sprite sheet aportado por el usuario. |
| **VERDA** | Salto más alto y **triple salto** (dos impulsos en el aire). |
| **RUBI** | **Escudo inicial**: absorbe el primer golpe sin perder anillos. |
| **AURA** | **Vuelo**: mantén `Espacio` en el aire (combustible que se recarga al tocar suelo). |

Cada uno tiene un **diseño pixel-art propio y silueta distinta** (no son variantes de color). Todos conservan el doble salto y la inercia. Pulsa `Enter` para lanzar endless con el personaje seleccionado.

Los cuatro personajes se generan de forma determinista con `python tools/gen_characters.py`; `python tools/build_atlas.py` los regenera y empaqueta junto al resto de sprites en un único atlas.

## Power-ups y vidas

Repartidos por la sala (y duplicados en endless): **escudo** (inmunidad 5 s), **1UP** (vida extra), **alas** (vuelo 7 s), **imán** (atrae anillos 7 s) y **rayo** (velocidad 5 s). Cada uno da 250 puntos.

Empiezas con **3 vidas**. Al morir pierdes una y vuelves a empezar el tipo de partida con el mismo personaje (y la misma puntuación); al agotar las vidas aparece **GAME OVER** en rojo.

## Modos de juego

- **ROOM 01**: gana llegando a la meta azul antes de que acaben los 60 s. Botón `ROOM 01`.
- **ENDLESS** (`Enter` desde el menú): no hay meta; el escenario se desplaza infinitamente y cada vez más rápido. Sobrevive: sumas puntos por distancia, anillos y enemigos; al morir se acaba la partida.

En ambos modos: salta sobre los enemigos para eliminarlos (spin attack), el contacto lateral te quita los anillos, los anillos valen 100 puntos y las espinas matan. Al agotar las vidas aparece un aviso rojo de **GAME OVER** con botón `REINTENTAR` (o `Enter`); en ROOM 01 agotar el tiempo muestra **TIME UP** en rojo.

## Performance

- Cámara ortográfica fija, `MeshBasicMaterial`, sin luces, sombras ni postprocesado.
- Fondo con parallax de 4 capas (colinas, nubes, árboles y arbustos) en `InstancedMesh`; se desplaza según el avance del personaje o del scrolling infinito.
- Backing store fijo de 960×540; DPR limitado a 1.25; `antialias:false`.
- Un único atlas de 200×81 px (22 frames) compartido por todos los sprites.
- Terreno en **1 draw call** (geometría merged con vertex colors); anillos y partículas en `InstancedMesh`; ~8 draw calls totales.
- Pool de partículas (48), fixed timestep de 60 Hz, cero asignaciones por frame en las loops calientes.
- Pausa automática cuando la pestaña está oculta.

## Assets

Anillos y enemigos: **"8 Color Full Game Sprite & Tiles"** de **Amaweks** (OpenGameArt, CC-BY 4.0). Los cuatro personajes y los iconos de power-up son arte original generado por código. Ver `CREDITS.md`. El atlas se regenera con `python tools/build_atlas.py`.

No afiliado a Sega. Prototipo técnico no comercial.
