// Gimmick module registry — the DEV-FACING feature list for modular gimmicks.
//
// Developers add or remove gimmick features by editing THIS list only:
// add a module file (default-exporting { id, create(scene) }), import it
// below and add it to GIMMICK_MODULES; to remove a feature from the game
// entirely, comment out its import and its entry below. Nothing else in
// the game needs to change.
//
// List order is NOT placement priority: the manager picks a module
// uniformly at random for each placement slot (chunkRandom per chunk), so
// reordering entries has no effect on gameplay. This registry is
// deliberately not exposed through any game-settings UI — code editing
// is the only switch, by design.
//
// Note: tunnels and corkscrew tubes have been removed; only loop, rails,
// ramps, speedramps, and springs remain.

import LoopModule from './loop.js';
import RailsModule from './rails.js';
import RampsModule from './ramps.js';
import SpringsModule from './springs.js';
import SpeedRampsModule from './speedramps.js';

export const GIMMICK_MODULES = [
  LoopModule,
  RailsModule,
  RampsModule,
  SpringsModule,
  SpeedRampsModule,
];
