import { Pit, STEP, defaults, type Input, type Tuning } from './sim.ts';
import { muted, sound, toggleMute, unlock } from './audio.ts';
import { makeView } from './view.ts';

const panel = document.querySelector('aside')!;
const footer = document.querySelector('footer')!;
const tune = { ...defaults };
const controls: [keyof Tuning, string, number, number, number][] = [
  ['rush', 'Tackle speed', 10, 25, 0.5],
  ['shove', 'Knockback', 6, 26, 0.5],
  ['pop', 'Ball pop', 5, 16, 0.5],
  ['stun', 'Ball stun', 0.4, 2, 0.05],
  ['heavy', 'Heavy knockback', 1, 2.5, 0.05],
  ['pause', 'Hit pause', 0, 0.15, 0.005],
  ['recovery', 'Miss recovery', 0.75, 1.5, 0.05],
  ['throwSpeed', 'Throw speed', 18, 44, 1],
  ['shake', 'Camera kick', 0, 2, 0.1],
  ['bot', 'Opponent', 0, 1, 1],
];
const store = 'pit.tune.v1';
let saved: Partial<Tuning> = {};
try {
  saved = JSON.parse(localStorage.getItem(store) || '{}') || {};
} catch {}
const refresh: (() => void)[] = [];
function saveTuning() {
  try {
    localStorage.setItem(store, JSON.stringify(tune));
  } catch {}
}

function refreshTuning() {
  refresh.forEach((sync) => sync());
  saveTuning();
}

for (const [key, title, min, max, step] of controls) {
  const val = saved[key];
  if (typeof val === 'number' && val >= min && val <= max) tune[key] = val;
  const label = document.createElement('label');
  const field = document.createElement('input');
  const out = document.createElement('output');
  label.htmlFor = field.id = key;
  label.append(title, out);
  Object.assign(field, { type: 'range', min, max, step });
  function sync() {
    field.value = String(tune[key]);
    out.value =
      key === 'bot'
        ? tune.bot
          ? 'Active'
          : 'Dummy'
        : key === 'pause' || key === 'recovery' || key === 'stun'
          ? Math.round(tune[key] * 1000) + ' ms'
          : key === 'shake' || key === 'heavy'
            ? Math.round(tune[key] * 100) + '%'
            : tune[key] + ' m/s';
  }
  refresh.push(sync);
  field.oninput = () => {
    tune[key] = field.valueAsNumber;
    sync();
    saveTuning();
  };
  panel.querySelector('section')!.append(label, field);
}
refreshTuning();
document.querySelector('#randomize')!.addEventListener('click', () => {
  for (const [key, , min, max, step] of controls) {
    const steps = Math.round((max - min) / step);
    const index = Math.floor(Math.random() * (steps + 1));
    tune[key] = Number((min + index * step).toFixed(3));
  }
  refreshTuning();
});
document.querySelector('#restore')!.addEventListener('click', () => {
  Object.assign(tune, defaults);
  refreshTuning();
});
document.querySelector('#close')!.addEventListener('click', () => (panel.hidden = true));

let pit = new Pit(tune),
  started = false;
let pressed = false,
  lastAction = false,
  lastReset = false;
const held = new Set<string>();
function reset() {
  pit = new Pit(tune);
  started = pressed = false;
}
function press(code: string) {
  if (code === 'KeyM') {
    toggleMute();
    usingPad = undefined;
    unlock();
    return;
  }
  unlock();
  held.add(code);
  if (code === 'Space' || code === 'MouseLeft') pressed = true;
  if (code === 'KeyR') reset();
  if (code === 'KeyH') panel.hidden = !panel.hidden;
}
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  if (!e.repeat) press(e.code);
});
window.addEventListener('keyup', (e) => held.delete(e.code));
window.addEventListener('blur', () => {
  held.clear();
  pressed = false;
});
window.addEventListener('pointerdown', (e) => {
  if (e.target instanceof HTMLCanvasElement && e.button === 0) press('MouseLeft');
});
window.addEventListener('pointerup', (e) => {
  if (e.button === 0) held.delete('MouseLeft');
});

let usingPad: boolean | undefined;
function input(pad?: Gamepad) {
  const buttons = pad?.buttons;
  const action = !!buttons?.[1]?.pressed,
    restart = !!buttons?.[12]?.pressed;
  const x = pad?.axes[0] || 0,
    z = pad?.axes[1] || 0;
  const len = Math.hypot(x, z);
  const stick = len > 0.19 ? (len - 0.19) / (0.81 * len) : 0;
  if (restart && !lastReset) reset();
  if (action && !lastAction) pressed = true;
  lastAction = action;
  lastReset = restart;
  const padActive = !!(stick || buttons?.some((b) => b.pressed));
  if (padActive) unlock();
  const showPad = padActive || Boolean(usingPad && pad && !held.size);
  if (showPad !== usingPad) {
    usingPad = showPad;
    const keys = usingPad ? ['Left stick', 'RT', 'B', 'D-pad ↑'] : ['WASD', 'Shift', 'Space', 'R'];
    keys.push('H', 'M');
    footer.innerHTML = ['Move', 'Sprint', 'Throw / Tackle', 'Reset', 'Tune', muted ? 'Unmute' : 'Mute']
      .map((name, i) => '<span><b>' + keys[i] + '</b>' + name + '</span>')
      .join('');
  }
  const key = (a: string, b: string) => Number(held.has(a) || held.has(b));
  return {
    x: key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft') + x * stick,
    z: key('KeyS', 'ArrowDown') - key('KeyW', 'ArrowUp') + z * stick,
    sprint: !!key('ShiftLeft', 'ShiftRight') || (buttons?.[7]?.value || 0) > 0.3,
    actionHeld: action || held.has('Space') || held.has('MouseLeft'),
  };
}

async function boot() {
  const draw = await makeView();
  document.querySelector('#status')!.remove();
  let previous = performance.now(),
    bank = 0;
  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.max(0, Math.min(0.08, (now - previous) / 1000));
    previous = now;
    if (document.hidden) return;
    const pad = Array.from(navigator.getGamepads?.() ?? []).find(
      (g): g is Gamepad => !!g && g.mapping === 'standard',
    );
    const { actionHeld, ...movement } = input(pad);
    if (movement.x || movement.z || pressed) started = true;
    const before = pit.time;
    if (started) {
      bank += dt;
      while (bank >= STEP) {
        const cmd: Input = { ...movement, ...pit.action(pressed, actionHeld) };
        pit.tick(cmd);
        pressed = false;
        bank -= STEP;
      }
    } else bank = 0;
    for (const e of pit.events) {
      sound(e);
      if (e.kind === 'hit' || e.kind === 'slam' || e.kind === 'strike') {
        const strength = Math.min(1, e.strength);
        pad?.vibrationActuator
          ?.playEffect?.('dual-rumble', {
            duration: e.kind === 'slam' ? 180 : 115,
            strongMagnitude: strength,
            weakMagnitude: strength * 0.72,
          })
          .catch(() => {});
      }
    }
    draw(pit, pit.time - before, dt);
    pit.events.length = 0;
  }
  requestAnimationFrame(frame);
}
boot().catch((err) => {
  document.querySelector('#status')!.textContent = 'Could not load the pit. ' + err.message;
  console.error(err);
});
