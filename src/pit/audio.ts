import type { Impact } from './sim.ts';

let audio: AudioContext | undefined;
let master: GainNode | undefined;
let noise: AudioBuffer;
export let muted = false;
try {
  muted = localStorage.getItem('pit.muted') === 'true';
} catch {}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 1, master.context.currentTime, 0.003);
  try {
    localStorage.setItem('pit.muted', String(muted));
  } catch {}
}

export function unlock() {
  if (muted) return;
  if (!audio) {
    audio = new AudioContext();
    master = audio.createGain();
    master.connect(audio.destination);
    noise = audio.createBuffer(1, audio.sampleRate * 0.35, audio.sampleRate);
    const a = noise.getChannelData(0);
    for (let i = 0; i < a.length; i++) a[i] = Math.random() * 2 - 1;
  }
  if (audio.state === 'suspended') void audio.resume();
}

// A soft body thump and a separate sharp crack for the boards.
export function sound(e: Impact) {
  const ctx = audio;
  if (muted || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  function envelope(level: number, duration: number) {
    const gain = ctx!.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level * e.strength, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    gain.connect(master!);
    return gain;
  }
  function boom(start: number, end: number, volume: number, seconds: number) {
    const osc = ctx!.createOscillator();
    osc.frequency.setValueAtTime(start, t);
    osc.frequency.exponentialRampToValueAtTime(end, t + seconds * 0.46);
    osc.connect(envelope(volume, seconds));
    osc.start(t);
    osc.stop(t + seconds);
  }
  function crack(freq: number, volume: number, seconds: number) {
    const src = ctx!.createBufferSource(),
      filter = ctx!.createBiquadFilter();
    src.buffer = noise;
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, t);
    filter.frequency.exponentialRampToValueAtTime(freq * 0.25, t + seconds);
    src.connect(filter).connect(envelope(volume, seconds));
    src.start(t);
    src.stop(t + seconds);
  }
  switch (e.kind) {
    case 'save':
      boom(480, 960, 0.14, 0.32);
      break;
    case 'eject':
      boom(270, 820, 0.12, 0.38);
      crack(950, 0.32, 0.3);
      break;
    case 'strike':
      boom(320, 95, 0.35, 0.16);
      boom(1090, 920, 0.095, 0.38);
      crack(3300, 0.51, 0.12);
      break;
    case 'hit':
      if (e.strength > 1.3) boom(95, 33, 0.26, 0.46);
      boom(182, 41, 0.52, 0.31);
      boom(340, 86, 0.21, 0.105);
      crack(2100, 0.66, 0.16);
      break;
    case 'slam':
      boom(123, 35, 0.51, 0.38);
      boom(470, 120, 0.19, 0.24);
      crack(3900, 0.67, 0.29);
      break;
    case 'rush':
      crack(730, 0.42, 0.24);
      break;
    case 'launch':
      boom(284, 64, 0.25, 0.16);
      crack(1400, 0.48, 0.21);
      break;
    case 'catch':
      boom(148, 78, 0.35, 0.12);
      crack(1000, 0.33, 0.09);
      break;
    case 'bounce':
      boom(207, 68, 0.4, 0.17);
      crack(3200, 0.32, 0.09);
      break;
  }
}
