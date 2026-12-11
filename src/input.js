// Unified keyboard / mouse-drag / touch-button input for BLUE BURST 3D.
// Steering (merged character + camera): W/ArrowUp run forward, S/ArrowDown
// brake/reverse, A/D + ArrowLeft/Right steer the character's facing. The
// camera trails behind heading automatically; Q/E and canvas drag only
// offset it temporarily. Enter (edge-triggered) starts/resumes click-less.
// Arrows and Space are preventDefaulted so the page never scrolls.

export function createInput(canvasEl) {
  if (!canvasEl) throw new TypeError('createInput: canvasEl is required');

  const held = new Set();
  const virtual = { left: false, right: false, fwd: false, back: false, jump: false, boost: false };

  // Press recency, so a new steer/throttle key takes effect on the very frame
  // it goes down instead of waiting for the opposite key's keyup. This is the
  // only state steering keeps: moveX/moveZ stay raw -1/0/+1 with no smoothing.
  let pressSeq = 0;
  const pressOrder = new Map();
  const virtualOrder = { left: 0, right: 0, fwd: 0, back: 0 };

  const keySeq = (code) => (held.has(code) ? pressOrder.get(code) || 0 : 0);

  let jumpQueued = false;
  let dashQueued = false;
  let muteQueued = false;
  let escapeQueued = false;
  let enterQueued = false;

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let dragX = 0;
  let dragY = 0;
  let wheelDelta = 0;

  const disposers = [];
  const on = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  };

  const isScrollKey = (code) => code === 'Space' || code.startsWith('Arrow');

  function clearAll() {
    held.clear();
    for (const key of Object.keys(virtual)) virtual[key] = false;
    for (const key of Object.keys(virtualOrder)) virtualOrder[key] = 0;
    pressOrder.clear();
    pressSeq = 0;
    jumpQueued = dashQueued = muteQueued = escapeQueued = enterQueued = false;
    dragging = false;
    dragX = 0;
    dragY = 0;
    wheelDelta = 0;
    for (const btn of touchButtons) btn.el.classList.remove('pressed');
  }

  function onKeyDown(e) {
    if (isScrollKey(e.code)) e.preventDefault();
    held.add(e.code);
    if (e.repeat) return;
    pressOrder.set(e.code, ++pressSeq);
    switch (e.code) {
      case 'Space':
        jumpQueued = true;
        break;
      case 'KeyF':
        dashQueued = true;
        break;
      case 'KeyM':
        muteQueued = true;
        break;
      case 'Escape':
        escapeQueued = true;
        break;
      case 'KeyEnter':
      case 'NumpadEnter':
        enterQueued = true;
        break;
    }
  }

  function onKeyUp(e) {
    if (isScrollKey(e.code)) e.preventDefault();
    held.delete(e.code);
    pressOrder.delete(e.code);
  }

  on(window, 'keydown', onKeyDown);
  on(window, 'keyup', onKeyUp);
  on(window, 'blur', clearAll);
  on(document, 'visibilitychange', () => {
    if (document.hidden) clearAll();
  });

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      canvasEl.setPointerCapture(e.pointerId);
    } catch {
      // Capture is a nicety; drags inside the canvas still work without it.
    }
  }

  function onPointerMove(e) {
    if (!dragging) return;
    dragX += e.clientX - lastX;
    dragY += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
  }

  function endDrag() {
    dragging = false;
  }

  on(canvasEl, 'pointerdown', onPointerDown);
  on(canvasEl, 'pointermove', onPointerMove);
  on(canvasEl, 'pointerup', endDrag);
  on(canvasEl, 'pointercancel', endDrag);
  on(canvasEl, 'lostpointercapture', endDrag);
  on(canvasEl, 'contextmenu', (e) => e.preventDefault());
  on(
    canvasEl,
    'wheel',
    (e) => {
      e.preventDefault();
      wheelDelta += e.deltaY;
    },
    { passive: false }
  );

  // On-screen buttons: [data-act="left|right|fwd|back|jump|boost"]
  const touchButtons = [];
  for (const el of document.querySelectorAll('[data-act]')) {
    const act = el.dataset.act;
    if (!(act in virtual)) continue;
    const ordered = act in virtualOrder; // steer/throttle buttons get recency

    const press = (e) => {
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Same as canvas: optional.
      }
      if (act === 'jump' && !virtual.jump) jumpQueued = true;
      virtual[act] = true;
      if (ordered) virtualOrder[act] = ++pressSeq;
      el.classList.add('pressed');
    };
    const release = () => {
      virtual[act] = false;
      if (ordered) virtualOrder[act] = 0;
      el.classList.remove('pressed');
    };

    on(el, 'pointerdown', press);
    on(el, 'pointerup', release);
    on(el, 'pointercancel', release);
    on(el, 'pointerleave', release);
    on(el, 'lostpointercapture', release);
    on(el, 'click', (e) => e.preventDefault());
    on(el, 'contextmenu', (e) => e.preventDefault());
    touchButtons.push({ el, act });
  }

  let disposed = false;

  return {
    // Steer: A/D, ArrowLeft/Right, or touch left/right (-1 left, +1 right). (Q/E orbit the camera.)
    // Most recent press wins, so releasing/changing direction is felt at once.
    get moveX() {
      const left = Math.max(keySeq('KeyA'), keySeq('ArrowLeft'), virtualOrder.left);
      const right = Math.max(keySeq('KeyD'), keySeq('ArrowRight'), virtualOrder.right);
      if (left === right) return 0; // neither side held
      return right > left ? 1 : -1;
    },

    // Throttle: W / ArrowUp / touch fwd = +1 (run), S / ArrowDown / touch back = -1 (brake/reverse).
    get moveZ() {
      const fwd = Math.max(keySeq('KeyW'), keySeq('ArrowUp'), virtualOrder.fwd);
      const back = Math.max(keySeq('KeyS'), keySeq('ArrowDown'), virtualOrder.back);
      if (fwd === back) return 0; // neither held
      return fwd > back ? 1 : -1;
    },

    get jumpHeld() {
      return held.has('Space') || virtual.jump;
    },

    get boostHeld() {
      return held.has('ShiftLeft') || held.has('ShiftRight') || virtual.boost;
    },

    get camLeft() {
      return held.has('KeyQ');
    },

    get camRight() {
      return held.has('KeyE');
    },

    consumeJumpPressed() {
      const was = jumpQueued;
      jumpQueued = false;
      return was;
    },

    consumeDashPressed() {
      const was = dashQueued;
      dashQueued = false;
      return was;
    },

    consumeMutePressed() {
      const was = muteQueued;
      muteQueued = false;
      return was;
    },

    consumeEscapePressed() {
      const was = escapeQueued;
      escapeQueued = false;
      return was;
    },

    consumeEnterPressed() {
      const was = enterQueued;
      enterQueued = false;
      return was;
    },

    consumeDrag() {
      const result = { dx: dragX, dy: dragY };
      dragX = 0;
      dragY = 0;
      return result;
    },

    consumeWheel() {
      const result = wheelDelta;
      wheelDelta = 0;
      return result;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearAll();
      for (const dispose of disposers) dispose();
      disposers.length = 0;
    },
  };
}
