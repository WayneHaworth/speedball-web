import { type Buttons } from './sync.ts';
import { unlock } from './audio.ts';

export function controlsFor(keys: Set<string>, player: number, local: boolean, pad?: Gamepad): Buttons {
  const buttons = pad?.buttons;
  const x = pad?.axes[0] || 0,
    z = pad?.axes[1] || 0;
  const len = Math.hypot(x, z);
  const stick = len > 0.19 ? (Math.min(1, len) - 0.19) / (0.81 * len) : 0;
  const key = (one: string, two: string) =>
    Number((player === 0 && keys.has(one)) || ((!local || player === 1) && keys.has(two)));
  return {
    x: key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft') + x * stick,
    z: key('KeyS', 'ArrowDown') - key('KeyW', 'ArrowUp') + z * stick,
    sprint: !!key('ShiftLeft', 'ShiftRight') || (buttons?.[7]?.value || 0) > 0.3,
    held: !!buttons?.[1]?.pressed || !!key('Space', 'Enter') || !!key('MouseLeft', 'NumpadEnter'),
    pressed: false,
  };
}

export function assignPads(pads: Gamepad[], local: boolean) {
  return local && pads.length === 1 ? [undefined, pads[0]] : pads.slice(0, local ? 2 : 1);
}

export function devices(local: () => boolean, shortcut: (code: string) => void) {
  const keys = new Set<string>();
  let taps = [false, false],
    actions = [false, false],
    restart = false,
    usingPad = false;
  function clear() {
    keys.clear();
    taps = [false, false];
    actions = [false, false];
    restart = false;
  }
  function press(code: string) {
    unlock();
    keys.add(code);
    if (code === 'Space' || code === 'MouseLeft') taps[0] = true;
    if (code === 'Enter' || code === 'NumpadEnter') taps[local() ? 1 : 0] = true;
    shortcut(code);
  }
  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') {
      if (e.code === 'Escape') shortcut(e.code);
      return;
    }
    if (e.target instanceof HTMLButtonElement && (e.code === 'Enter' || e.code === 'Space')) return;
    if (e.code === 'Space' || e.code.startsWith('Arrow') || e.code.endsWith('Enter')) e.preventDefault();
    if (!e.repeat) press(e.code);
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', clear);
  window.addEventListener('pointerdown', (e) => {
    if (e.target instanceof HTMLCanvasElement && e.button === 0) press('MouseLeft');
  });
  window.addEventListener('pointerup', (e) => {
    if (e.button === 0) keys.delete('MouseLeft');
  });
  document.addEventListener('click', (e) => {
    if (e.target instanceof HTMLButtonElement) e.target.blur();
  });
  function sample() {
    const pads = assignPads(
      Array.from(navigator.getGamepads?.() ?? []).filter(
        (g): g is Gamepad => !!g && g.mapping === 'standard',
      ),
      local(),
    );
    const reset = !!pads[0]?.buttons[12]?.pressed;
    if (reset && !restart) shortcut('KeyR');
    restart = reset;
    const states = [0, 1].map((i) => {
      const b = controlsFor(keys, i, local(), pads[i]);
      const down = !!pads[i]?.buttons[1]?.pressed;
      if (down && !actions[i]) taps[i] = true;
      actions[i] = down;
      return b;
    });
    const pad = pads[0];
    if (pad && (pad.buttons.some((b) => b.pressed) || Math.hypot(pad.axes[0], pad.axes[1]) > 0.19))
      usingPad = true;
    else if (keys.size || !pad) usingPad = false;
    if (usingPad || pads[1]?.buttons.some((b) => b.pressed)) unlock();
    return {
      pads,
      usingPad,
      read(i: number) {
        const pressed = taps[i];
        taps[i] = false;
        return { ...states[i], pressed };
      },
    };
  }
  return { clear, sample };
}
