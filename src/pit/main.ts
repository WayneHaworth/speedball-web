import { devices } from './input.ts';
import { Match } from './match.ts';
import { online, roomCode } from './room.ts';
import type { Side } from './sync.ts';
import { defaults, type Tuning } from './sim.ts';
import { muted, sound, toggleMute, unlock } from './audio.ts';
import { makeView } from './view.ts';

const panel = document.querySelector('aside')!;
const footer = document.querySelector('footer')!;
const rumble = panel.querySelector<HTMLInputElement>('#rumble')!;
let actuators: GamepadHapticActuator[] = [];
try {
  rumble.checked = localStorage.getItem('pit.rumble') !== 'false';
} catch {}
rumble.onchange = () => {
  if (!rumble.checked) for (const a of actuators) a.reset?.().catch(() => {});
  try {
    localStorage.setItem('pit.rumble', String(rumble.checked));
  } catch {}
};

const tune = { ...defaults };
const controls: [Exclude<keyof Tuning, 'requireBank'>, string, number, number, number][] = [
  ['rush', 'Tackle speed', 10, 25, 0.5],
  ['shove', 'Knockback', 6, 26, 0.5],
  ['pop', 'Ball pop', 5, 16, 0.5],
  ['stun', 'Ball stun', 0.4, 2, 0.05],
  ['heavy', 'Heavy knockback', 1, 2.5, 0.05],
  ['pause', 'Screen freeze', 0, 0.15, 0.001],
  ['recovery', 'Miss recovery', 0.75, 1.5, 0.05],
  ['throwSpeed', 'Throw speed', 18, 44, 1],
  ['shake', 'Camera kick', 0, 2, 0.1],
  ['bot', 'AI players', 0, 1, 1],
];
const store = 'pit.tune.v2';
let saved: Partial<Tuning> = {};
try {
  const current = localStorage.getItem(store);
  saved = JSON.parse(current || localStorage.getItem('pit.tune.v1') || '{}') || {};
  // Old saves included automatically randomized freeze times.
  if (!current) delete saved.pause;
} catch {}
const requireBank = panel.querySelector<HTMLInputElement>('#requireBank')!;
tune.requireBank = saved.requireBank === true;
requireBank.onchange = () => {
  tune.requireBank = requireBank.checked;
  saveTuning();
};
let display = tune;
const refresh: (() => void)[] = [() => (requireBank.checked = display.requireBank)];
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
    const val = key === 'bot' && field.disabled ? 1 : display[key];
    field.value = String(val);
    out.value =
      key === 'bot'
        ? val
          ? 'Active'
          : 'Dummy'
        : key === 'pause' || key === 'recovery' || key === 'stun'
          ? Math.round(val * 1000) + ' ms'
          : key === 'shake' || key === 'heavy'
            ? Math.round(val * 100) + '%'
            : val + ' m/s';
  }
  refresh.push(sync);
  field.oninput = () => {
    tune[key] = field.valueAsNumber;
    sync();
    saveTuning();
  };
  if (key === 'pause') {
    for (const preset of panel.querySelectorAll<HTMLButtonElement>('[data-pause]')) {
      const seconds = Number(preset.dataset.pause);
      const mark = () => preset.setAttribute('aria-pressed', String(display.pause === seconds));
      preset.onclick = () => {
        tune.pause = seconds;
        refreshTuning();
      };
      refresh.push(mark);
      field.addEventListener('input', mark);
    }
  }
  const group = key === 'pause' ? '#contact' : 'section';
  panel.querySelector(group)!.append(label, field);
}
refreshTuning();
document.querySelector('#randomize')!.addEventListener('click', () => {
  for (const [key, , min, max, step] of controls) {
    if (key === 'bot' || key === 'pause') continue;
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

const $ = (id: string) => document.getElementById(id)!;
const doubles = panel.querySelector<HTMLInputElement>('#doubles')!;
try {
  doubles.checked = localStorage.getItem('pit.doubles') !== 'false';
} catch {}
let soloDoubles = doubles.checked;
const friends = $('friends'),
  code = $('code') as HTMLInputElement;
let side: Side = 2;
let match = new Match('solo', side, tune, soloDoubles);
let link: ReturnType<typeof online> | undefined;
let latency = '';
const device = devices(() => match.role === 'local', shortcut);
const mode = (s: Side) => (s === 2 ? 'Co-op' : 'Versus');
function select(s: Side) {
  side = s;
  $('coop').setAttribute('aria-pressed', String(s === 2));
  $('versus').setAttribute('aria-pressed', String(s === 1));
  $('lineup').textContent =
    s === 2
      ? 'Blue Heavy + Blue Runner. One stuns, the other tackles to score.'
      : 'Blue Heavy vs Red Heavy. Your Runner can set up a stun or finish your hit.';
}
function menu(show: boolean) {
  friends.hidden = !show;
  if (show) panel.hidden = true;
  code.blur();
}
function label() {
  const { role, side } = match;
  const title =
    role === 'solo'
      ? soloDoubles
        ? '2v2'
        : '1v1'
      : mode(side) + (role === 'local' ? ' · Same PC' : ' · Online');
  document.title = 'The Pit · ' + title;
  $('play').textContent = role === 'solo' ? (link ? 'Online lobby' : 'Play together') : title + latency;
}
function switchMatch(next: Match) {
  device.clear();
  match = next;
  latency = '';
  const solo = match.role === 'solo',
    guest = match.role === 'guest';
  doubles.checked = solo ? soloDoubles : true;
  doubles.disabled = !solo;
  for (const field of panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')) {
    if (field !== rumble && field.id !== 'close' && field !== doubles)
      field.disabled = guest || (!solo && field.id === 'bot');
  }
  panel.hidden = true;
  $('choose').hidden = !solo;
  $('leave').hidden = solo;
  $('leave').textContent = 'Leave match';
  $('invite').textContent = '';
  $('copy').hidden = true;
  $('notice').textContent = '';
  display = guest ? match.pit.tune : tune;
  refresh.forEach((f) => f());
  label();
}
function leave(reason = '') {
  link?.close();
  link = undefined;
  switchMatch(new Match('solo', side, tune, soloDoubles));
  $('notice').textContent = reason;
  menu(!!reason);
}
function connect(host: boolean) {
  const pin = host ? roomCode() : code.value.trim().toUpperCase();
  if (!/^[A-Z2-9]{7}$/.test(pin)) {
    $('notice').textContent = 'Enter the seven characters from your host.';
    return;
  }
  unlock();
  code.blur();
  $('choose').hidden = true;
  $('leave').hidden = false;
  $('leave').textContent = 'Cancel';
  $('notice').textContent = host ? 'Creating room…' : 'Connecting…';
  link = online(host, pin, {
    waiting() {
      $('invite').textContent = pin;
      $('copy').textContent = 'Copy invite link';
      $('copy').hidden = false;
      $('notice').textContent = mode(side) + ' · Waiting for a friend. Share this code or the invite link.';
    },
    connected() {
      switchMatch(new Match(host ? 'host' : 'guest', side, tune, true, (m) => link?.send(m)));
      if (host) {
        match.reset();
        $('notice').textContent =
          mode(side) + ' · You’re the blue Heavy. Keep this tab active while hosting.';
      } else $('notice').textContent = 'Waiting for host…';
      menu(false);
    },
    message(m) {
      match.receive(m);
      if (!host && m.type === 'start') {
        device.clear();
        $('notice').textContent =
          mode(match.side) +
          ' · You’re the ' +
          (match.side === 2 ? 'blue Runner' : 'red Heavy') +
          '. The host controls tuning and resets.';
        label();
      }
    },
    ping(ms) {
      latency = ' · ' + ms + ' ms';
      label();
    },
    ended: leave,
  });
  label();
}
$('play').onclick = () => menu(true);
$('hide').onclick = () => menu(false);
$('coop').onclick = () => select(2);
$('versus').onclick = () => select(1);
$('local').onclick = () => {
  unlock();
  switchMatch(new Match('local', side, tune, true));
  $('notice').textContent =
    mode(side) +
    ' · P1 is the blue Heavy. P2 is the ' +
    (side === 2 ? 'blue Runner.' : 'red Heavy.') +
    ' Press B on each controller to wake it up. Left stick moves, RT sprints and B throws or tackles.';
  menu(false);
};
$('host').onclick = () => connect(true);
$('connect').onsubmit = (e) => {
  e.preventDefault();
  connect(false);
};
$('leave').onclick = () => leave();
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href.split('#')[0] + '#join=' + $('invite').textContent);
    $('copy').textContent = 'Link copied';
  } catch {
    $('copy').textContent = 'Share the code above';
  }
};
function changeMode(two: boolean) {
  if (match.role !== 'solo' || link || two === soloDoubles) return;
  soloDoubles = two;
  try {
    localStorage.setItem('pit.doubles', String(two));
  } catch {}
  const open = !panel.hidden;
  switchMatch(new Match('solo', side, tune, two));
  panel.hidden = !open;
}
doubles.onchange = () => changeMode(doubles.checked);
function shortcut(key: string) {
  if (key === 'Digit1' || key === 'Digit2') changeMode(key === 'Digit2');
  if (key === 'KeyM') {
    toggleMute();
    unlock();
  }
  if (key === 'KeyR') {
    match.reset();
    device.clear();
  }
  if (key === 'KeyH') {
    menu(false);
    panel.hidden = !panel.hidden;
  }
  if (key === 'Escape') {
    menu(false);
    panel.hidden = true;
  }
  if (key === 'KeyO') menu(friends.hidden);
}
select(side);
label();
const invite = new URLSearchParams(location.hash.slice(1)).get('join');
if (invite && /^[A-Z2-9]{7}$/i.test(invite)) {
  code.value = invite;
  menu(true);
  $('notice').textContent = 'Press Join to play in your friend’s mode.';
}
window.addEventListener('pagehide', () => link?.close());

let hint = '';
function hints(pad: boolean, count: number) {
  const { role, side } = match;
  const key = [role, side, pad, count, soloDoubles, muted].join();
  if (hint === key) return;
  hint = key;
  const entries: string[][] = [];
  if (role === 'local') {
    entries.push(
      ['P1 · White', count === 2 ? 'Pad 1' : 'WASD / L Shift / Space'],
      ['P2 · Mint', count ? (count === 1 ? 'Pad' : 'Pad 2') : 'Arrows / R Shift / Enter'],
    );
    if (count) entries.push(['RT', 'Sprint'], ['B', 'Throw / Tackle']);
    else entries.push(['Shift', 'Sprint'], ['Space / Enter', 'Throw / Tackle']);
  } else {
    if (role === 'guest') entries.push(['You', side === 2 ? 'Blue Runner' : 'Red Heavy']);
    if (role === 'host') entries.push(['You', 'Blue Heavy']);
    entries.push(
      [pad ? 'Left stick' : 'WASD', 'Move'],
      [pad ? 'RT' : 'Shift', 'Sprint'],
      [pad ? 'B' : 'Space', 'Throw / Tackle'],
    );
  }
  if (role !== 'guest') entries.push([pad ? 'D-pad ↑' : 'R', 'Reset']);
  entries.push(['H', role === 'guest' ? 'Settings' : 'Tune'], ['M', muted ? 'Unmute' : 'Mute']);
  if (role === 'solo') entries.push(['1 / 2', soloDoubles ? '2v2' : '1v1']);
  footer.innerHTML = entries.map(([k, v]) => '<span><b>' + k + '</b>' + v + '</span>').join('');
}
async function boot() {
  const draw = await makeView();
  $('status').remove();
  let previous = performance.now();
  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.max(0, Math.min(0.08, (now - previous) / 1000));
    previous = now;
    if (document.hidden) return;
    const { pads, read, usingPad } = device.sample();
    hints(usingPad, pads.filter(Boolean).length);
    const elapsed = match.advance(dt, read);
    if (match.role === 'guest' && !panel.hidden && display !== match.pit.tune) {
      display = match.pit.tune;
      refresh.forEach((f) => f());
    }
    for (const e of match.pit.events) {
      sound(e);
      if (rumble.checked && ['hit', 'slam', 'strike'].includes(e.kind)) {
        const strength = Math.min(1, e.strength);
        actuators = pads.flatMap((p) => (p?.vibrationActuator ? [p.vibrationActuator] : []));
        for (const actuator of actuators)
          actuator
            .playEffect?.('dual-rumble', {
              duration: e.kind === 'slam' ? 180 : 115,
              strongMagnitude: strength,
              weakMagnitude: strength * 0.72,
            })
            .catch(() => {});
      }
    }
    match.render(dt, (pit) =>
      draw(
        pit,
        elapsed,
        dt,
        match.role === 'guest' ? match.side : 0,
        match.role === 'local' ? match.side : -1,
      ),
    );
  }
  requestAnimationFrame(frame);
}
boot().catch((err) => {
  $('status').textContent = 'Could not load the pit. ' + err.message;
  console.error(err);
});
