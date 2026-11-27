// Playable characters. Each keeps the base movement feel but has one signature ability.
// Stats are multipliers/overrides consumed by Player.
export const CHARACTERS = [
  {
    id: 'cobalt',
    name: 'SONIC',
    tagline: 'Velocidad pura',
    color: '#3fa9ff',
    prefix: 'hero_blue',
    maxSpeed: 450,
    boostSpeed: 660,
    accel: 1.1,
    jumpV: -730,
    airJumps: 1,
    shield: 0,
    fly: false,
    hint: 'Alcanza el boost antes que nadie.',
  },
  {
    id: 'verda',
    name: 'VERDA',
    tagline: 'Triple salto',
    color: '#5ce06b',
    prefix: 'hero_green',
    maxSpeed: 405,
    boostSpeed: 550,
    accel: 1.0,
    jumpV: -790,
    airJumps: 2,
    shield: 0,
    fly: false,
    hint: 'Dos saltos en el aire.',
  },
  {
    id: 'rubi',
    name: 'RUBI',
    tagline: 'Escudo inicial',
    color: '#ff5b6e',
    prefix: 'hero_red',
    maxSpeed: 410,
    boostSpeed: 550,
    accel: 1.0,
    jumpV: -730,
    airJumps: 1,
    shield: 1,
    fly: false,
    hint: 'Absorbe el primer golpe sin perder anillos.',
  },
  {
    id: 'aura',
    name: 'AURA',
    tagline: 'Vuelo',
    color: '#ffd85c',
    prefix: 'hero_yellow',
    maxSpeed: 395,
    boostSpeed: 520,
    accel: 0.95,
    jumpV: -730,
    airJumps: 1,
    shield: 0,
    fly: true,
    hint: 'Mantén Espacio en el aire para volar.',
  },
];

export const DEFAULT_CHARACTER = CHARACTERS[0];

export function getCharacter(id) {
  return CHARACTERS.find((c) => c.id === id) || DEFAULT_CHARACTER;
}
