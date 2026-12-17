import { Pit, STEP, type Input, type Impact } from './sim.ts';

export type Side = 1 | 2; // Red Heavy (versus) or Blue Runner (co-op)
export type Buttons = { x: number; z: number; sprint: boolean; held: boolean; pressed: boolean };
export const atRest: Buttons = { x: 0, z: 0, sprint: false, held: false, pressed: false };
export const active = (b: Buttons) => !!(b.x || b.z || b.pressed || b.held);
export function command(pit: Pit, id: number, b: Buttons): Input {
  return { x: b.x, z: b.z, sprint: b.sprint, ...pit.action(b.pressed, b.held, id) };
}

export type Packet = {
  type: 'input';
  epoch: number;
  seq: number;
  taps: number;
  x: number;
  z: number;
  sprint: boolean;
  held: boolean;
};
export function snapshot(pit: Pit, epoch: number, tick: number, ack: number) {
  return {
    type: 'state' as const,
    epoch,
    tick,
    ack,
    time: pit.time,
    freeze: pit.freeze,
    players: pit.players,
    ball: pit.ball,
    score: pit.score,
    tune: pit.tune,
  };
}
export type State = ReturnType<typeof snapshot>;
export type Message =
  | Packet
  | State
  | { type: 'events'; epoch: number; events: Impact[] }
  | { type: 'start'; epoch: number; side: Side }
  | { type: 'ready'; epoch: number };

// The sender repeats its cumulative tap count so a lost packet can't lose a tap.
// Consume the newest movement and at most one edge per simulation tick.
export class Inbox {
  ack = 0;
  private taps = 0;
  private pending = 0;
  private last = atRest;
  private age = 0;
  accept(packet: Packet) {
    if (
      !Number.isSafeInteger(packet.seq) ||
      packet.seq <= this.ack ||
      !Number.isSafeInteger(packet.taps) ||
      packet.taps < this.taps ||
      packet.taps > packet.seq ||
      !Number.isFinite(packet.x) ||
      !Number.isFinite(packet.z)
    )
      return;
    this.ack = packet.seq;
    this.pending = Math.min(3, this.pending + packet.taps - this.taps);
    this.taps = packet.taps;
    this.age = 0;
    const length = Math.max(1, Math.hypot(packet.x, packet.z));
    this.last = {
      x: packet.x / length,
      z: packet.z / length,
      held: packet.held === true,
      sprint: packet.sprint === true,
      pressed: false,
    };
  }
  consume(): Buttons {
    this.age += STEP;
    if (this.age > 0.25) return atRest;
    if (!this.pending) return this.last;
    this.pending--;
    return { ...this.last, pressed: true };
  }
}

// Snapshots are immutable wire copies. The guest advances only its own fighter,
// rewinds to each acknowledged state and replays outstanding controls at 120 Hz.
export class GuestFeed {
  readonly pit: Pit;
  private previous?: State;
  private latest?: State;
  private age = 0;
  private seq = 0;
  private taps = 0;
  private offset = { x: 0, z: 0 };
  private pending: { seq: number; b: Buttons }[] = [];
  constructor(
    readonly side: Side,
    readonly epoch: number,
  ) {
    this.pit = new Pit(undefined, true, side);
  }
  get ready() {
    return !!this.latest;
  }
  step(b: Buttons): Packet {
    if (b.pressed) this.taps++;
    this.seq++;
    this.pending.push({ seq: this.seq, b });
    if (this.pending.length > 120) this.pending.shift();
    this.pit.predict(command(this.pit, this.side, b));
    return {
      type: 'input',
      epoch: this.epoch,
      seq: this.seq,
      taps: this.taps,
      x: b.x,
      z: b.z,
      held: b.held,
      sprint: b.sprint,
    };
  }
  receive(s: State) {
    if (
      s.epoch !== this.epoch ||
      !Number.isSafeInteger(s.tick) ||
      (this.latest && s.tick <= this.latest.tick) ||
      !Array.isArray(s.players) ||
      s.players.length !== 4 ||
      !s.ball ||
      !s.tune ||
      !s.score
    )
      return;
    const p = this.pit,
      id = this.side;
    const old = p.players[id];
    this.previous = this.latest;
    this.latest = s;
    this.age = 0;
    p.time = s.time;
    p.freeze = s.freeze;
    p.tune = { ...s.tune };
    p.score = [...s.score];
    p.players = s.players.map((player) => ({ ...player }));
    p.ball = { ...s.ball };
    while (this.pending.length && this.pending[0].seq <= s.ack) this.pending.shift();
    for (const frame of this.pending) p.predict(command(p, id, frame.b));
    const local = p.players[id];
    const x = old.x + this.offset.x - local.x,
      z = old.z + this.offset.z - local.z;
    this.offset =
      this.previous && !local.down && !local.stun && Math.hypot(x, z) < 2.2 ? { x, z } : { x: 0, z: 0 };
  }

  // Only adjust the presentation. Never feed visual smoothing back into physics.
  render(dt: number, draw: (pit: Pit) => void) {
    const p = this.pit,
      a = this.previous,
      b = this.latest;
    const players = p.players,
      ball = p.ball;
    this.age += dt;
    if (a && b) {
      const alpha = Math.min(1, this.age / Math.min(0.08, (b.tick - a.tick) * STEP));
      const mix = (x: number, y: number) => x + (y - x) * alpha;
      const fade = Math.exp(-dt / 0.065);
      this.offset.x *= fade;
      this.offset.z *= fade;
      p.players = players.map((v, i) =>
        i === this.side
          ? { ...v, x: v.x + this.offset.x, z: v.z + this.offset.z }
          : { ...v, x: mix(a.players[i].x, v.x), z: mix(a.players[i].z, v.z) },
      );
      if (
        a.ball.owner < 0 &&
        ball.owner < 0 &&
        b.ball.owner < 0 &&
        !(ball.shooter === this.side && b.ball.lock > 0.08)
      ) {
        p.ball = { ...ball, x: mix(a.ball.x, ball.x), z: mix(a.ball.z, ball.z), y: mix(a.ball.y, ball.y) };
      }
    }
    try {
      draw(p);
    } finally {
      p.players = players;
      p.ball = ball;
    }
  }
}
