# Créditos

Sprite sheet: **"8 Color Full Game Sprite & Tiles"** by **Amaweks**, from
OpenGameArt.org — licensed **CC-BY 4.0** (https://creativecommons.org/licenses/by/4.0/).

Only the ring and enemy sprites from that sheet are used. They are cropped into
`assets/atlas.png` by `tools/build_atlas.py`; magenta is converted to transparency.

Sonic sprites: **Sonic the Hedgehog customs** by **Akitsumi & Cestar**
("SPRITES BY AKITSUMI&CESTAR — FREE TO USE [CREDITS IF OPTIONAL IF USED]"),
supplied by the user as `assets/sonic_sheet.png`. They replace the generated
blue-character frames.

The other three playable characters (Verda, Rubi and Aura) and the power-up
icons are original pixel art generated deterministically by
`tools/gen_characters.py` / `tools/build_atlas.py`. Cobalt's generated art was
replaced by the Sonic sheet above.

This prototype is an unofficial, non-commercial tech demo and is not affiliated
with Sega.

Engine: three.js (MIT).
