// Metres, seconds. No renderer, input device or match-state dependencies.
export const W = 7,
  D = 4.5,
  STEP = 1 / 120;
export const defaults = {
  rush: 17,
  shove: 15,
  pop: 10,
  stun: 1,
  heavy: 1.65,
  pause: 0.066,
  recovery: 0.95,
  throwSpeed: 31,
  shake: 1,
  bot: 1,
};
export type Tuning = typeof defaults;
export interface Input {
  x: number;
  z: number;
  sprint: boolean;
  smash: boolean;
  throw: boolean;
}
export const neutral: Input = { x: 0, z: 0, sprint: false, smash: false, throw: false };
const cap = (v: number, max: number) => Math.max(-max, Math.min(v, max));
const decay = (s: number) => Math.max(0, s - STEP);
export type Point = { x: number; z: number };
export function unit(x: number, z: number) {
  const length = Math.hypot(x, z) || 1;
  return { x: x / length, z: z / length };
}
export type Impact = Point & {
  kind: 'rush' | 'hit' | 'slam' | 'launch' | 'strike' | 'bounce' | 'catch';
  strength: number;
  y: number;
  dx: number;
  dz: number;
};

function fighter(id: number) {
  const side = id ? 1 : -1;
  return {
    id,
    x: 3 * side,
    z: 0,
    vx: 0,
    vz: 0,
    dx: -side,
    dz: 0,
    dash: 0,
    slide: false,
    stun: 0,
    stunLength: 0,
    wrecked: false,
    recovery: 0,
    down: 0,
    downLength: 0,
    immunity: 0,
    recoil: 0,
    charge: 0,
    wind: 0,
    follow: 0,
    tell: 0,
    momentum: 0,
    queued: 0,
    primed: 0,
  };
}
export type Fighter = ReturnType<typeof fighter>;

export class Pit {
  players = [fighter(0), fighter(1)];
  score = [0, 0];
  ball = { x: -3, y: 1.34, z: 0, vx: 0, vy: 0, vz: 0, owner: 0, shooter: -1, lock: 0, live: false };
  events: Impact[] = [];
  time = 0;
  freeze = 0;
  private think = 0.38;
  private botAim = { x: -1, z: 0 };
  private holdingThrow = false;
  constructor(public tune: Tuning = { ...defaults }) {}

  // Decide once per press. A rebound or an automatic release must never
  // turn a held button into a new action.
  action(pressed: boolean, held: boolean): Pick<Input, 'throw' | 'smash'> {
    const [you, opponent] = this.players;
    if (pressed) {
      this.holdingThrow = this.ball.owner === 0 && !opponent.stun && !you.wind && !you.charge;
    }
    const smash = pressed && !this.holdingThrow;
    const throwing = this.holdingThrow && (pressed || held);
    if (!held || this.ball.owner !== 0 || you.wind) this.holdingThrow = false;
    return { smash, throw: throwing };
  }

  private emit(kind: Impact['kind'], pos: Point, strength: number, dx: number, dz: number, y = 1) {
    this.events.push({ kind, x: pos.x, z: pos.z, strength, dx, dz, y });
  }

  private brain(): Input {
    const [you, bot] = this.players,
      b = this.ball;
    if (!this.tune.bot) {
      bot.tell = 0;
      return neutral;
    }
    if (bot.down || bot.stun || bot.dash || bot.recovery || bot.wind || bot.follow) return neutral;
    this.think = decay(this.think);
    const dist = Math.hypot(you.x - bot.x, you.z - bot.z);
    const chase = unit(you.x - bot.x, you.z - bot.z);
    // Finish the stun instead of chasing the rebound. Use the same slide as Blue.
    if (you.stun > 0) {
      const inRange = dist < 0.29 * this.tune.rush + 1;
      return { ...neutral, ...chase, sprint: !inRange, smash: inRange };
    }
    if (b.owner < 0) {
      bot.tell = 0;
      return { ...neutral, ...unit(b.x - bot.x, b.z - bot.z) };
    }
    if (bot.tell > 0) {
      bot.tell = decay(bot.tell);
      return bot.tell ? neutral : { ...neutral, ...this.botAim, smash: true };
    }
    if (b.owner === 1) {
      // Find throwing distance while the opponent gets up. Commit before release
      // so a sidestep can still beat the throw.
      if (!bot.charge) {
        if (dist > 6.5) return { ...neutral, ...chase };
        if (this.think > 0 || you.immunity > 0) {
          if (dist < 3.8) return { ...neutral, x: -chase.x * 0.7, z: -chase.z * 0.7 };
          return neutral;
        }
      }
      if (bot.charge < 0.23) this.botAim = chase;
      return { ...neutral, ...this.botAim, throw: bot.charge < 0.39 };
    }
    if (!this.think && dist < 3.85 && !you.immunity) {
      bot.tell = 0.28;
      this.botAim = chase;
      this.think = 1.45;
      return neutral;
    }
    return { ...neutral, x: chase.x * 0.8, z: chase.z * 0.8 };
  }

  private aim(p: Fighter, input: Input, assist: number) {
    const other = this.players[1 - p.id];
    const aim = unit(other.x - p.x, other.z - p.z);
    const dir = unit(input.x, input.z);
    return (!dir.x && !dir.z) || (p.id === 0 && aim.x * dir.x + aim.z * dir.z > assist) ? aim : dir;
  }

  private move(p: Fighter, input: Input) {
    const b = this.ball;
    p.immunity = decay(p.immunity);
    p.recoil = decay(p.recoil);
    p.down = decay(p.down);
    p.stun = decay(p.stun);
    p.recovery = decay(p.recovery);
    p.follow = decay(p.follow);
    if (!p.dash && !p.recovery) p.slide = false;
    // Accept the follow-up through the entire throwing motion.
    if (input.smash) p.queued = this.tackleBuffer(p);
    if (input.throw && b.owner === p.id && !p.wind) p.primed = 0.105;
    p.queued = decay(p.queued);
    p.primed = decay(p.primed);
    const active = !p.down && !p.stun && !p.dash && !p.recovery && !p.wind && !p.follow;
    if (active && p.queued && !p.charge) {
      const dir = this.aim(p, input, 0.88);
      p.momentum = Math.max(0, p.vx * dir.x + p.vz * dir.z) / 9;
      p.dx = dir.x;
      p.dz = dir.z;
      p.slide = this.players[1 - p.id].stun > 0;
      p.dash = p.slide ? 0.33 : 0.245;
      p.queued = 0;
      p.tell = 0;
      this.emit('rush', p, 0.55, p.dx, p.dz);
    } else if (active && b.owner === p.id && (p.primed || p.charge)) {
      const dir = this.aim(p, input, 0.95);
      p.dx = dir.x;
      p.dz = dir.z;
      p.charge = Math.min(0.5, p.charge + STEP);
      if (!input.throw || p.charge >= 0.5) {
        p.wind = 0.115;
        p.primed = 0;
      }
    }
    if (p.wind) {
      p.wind = decay(p.wind);
      if (!p.wind && b.owner === p.id) {
        const power = p.charge / 0.5;
        const speed = this.tune.throwSpeed * (0.59 + 0.41 * power);
        Object.assign(b, {
          owner: -1,
          shooter: p.id,
          live: true,
          lock: 0.135,
          x: cap(p.x + p.dx * 0.78, W - 0.2),
          z: cap(p.z + p.dz * 0.78, D - 0.2),
          y: 1.37,
          vx: p.dx * speed,
          vz: p.dz * speed,
          vy: 1.55,
        });
        this.emit('launch', p, 0.5 + power * 0.5, p.dx, p.dz, 1.4);
        p.vx -= p.dx * 2.8;
        p.vz -= p.dz * 2.8;
        p.charge = 0;
        p.follow = 0.235;
      }
    }
    if (p.dash) {
      const v = this.tune.rush * (0.65 + (0.55 * p.dash) / 0.245 + p.momentum * 0.24);
      p.vx = p.dx * v;
      p.vz = p.dz * v;
    } else if (p.down || p.stun || p.recovery || p.follow) {
      const decayRate = p.down ? 2.05 : p.stun ? 9 : p.follow ? 7 : 10;
      p.vx *= Math.exp(-STEP * decayRate);
      p.vz *= Math.exp(-STEP * decayRate);
    } else {
      const mag = Math.min(1, Math.hypot(input.x, input.z));
      const dir = unit(input.x, input.z);
      const speed = (p.charge ? 2.65 : input.sprint ? 9.2 : 6.3) * mag;
      const ax = dir.x * speed - p.vx,
        az = dir.z * speed - p.vz;
      const t = Math.min(1, ((mag ? 42 : 55) * STEP) / (Math.hypot(ax, az) || 1));
      p.vx += ax * t;
      p.vz += az * t;
      if (mag && !p.charge && !p.tell) {
        p.dx = dir.x;
        p.dz = dir.z;
      }
      if (p.tell) {
        p.dx = this.botAim.x;
        p.dz = this.botAim.z;
      }
    }
    p.x += p.vx * STEP;
    p.z += p.vz * STEP;
  }

  private tackleBuffer(p: Fighter) {
    return p.charge ? (p.wind || 0.115) + 0.3 : p.follow + 0.115;
  }

  private interrupt(p: Fighter, dx: number, dz: number) {
    p.recoil = p.dash = p.recovery = p.charge = p.wind = p.follow = p.primed = p.tell = p.queued = 0;
    p.slide = false;
    p.dx = -dx;
    p.dz = -dz;
    if (p.id) this.think = 0.42;
  }

  private stagger(p: Fighter, dx: number, dz: number, speed: number) {
    this.interrupt(p, dx, dz);
    const power = Math.min(1, speed / 30);
    p.stunLength = p.stun = this.tune.stun * (0.62 + 0.55 * power);
    p.vx = dx * (2 + 3 * power);
    p.vz = dz * (2 + 3 * power);
    this.emit('strike', p, 0.45 + 0.35 * power, dx, dz, 1.4);
    this.freeze = this.tune.pause * 0.65;
  }

  private tackle(p: Fighter, dx: number, dz: number, force: number) {
    const b = this.ball;
    p.wrecked = b.owner === p.id || p.stun > 0;
    this.interrupt(p, dx, dz);
    p.stun = 0;
    const base = Math.min(1.3, force / 15);
    const strength = base * (p.wrecked ? 1.42 : 1);
    const speed = force * (p.wrecked ? this.tune.heavy : 1);
    p.downLength = p.down = 0.46 + 0.36 * base + (p.wrecked ? 0.52 : 0);
    p.vx = dx * speed;
    p.vz = dz * speed;
    p.immunity = p.down + 0.24;
    this.emit('hit', p, strength, dx, dz, 1.25);
    this.freeze = this.tune.pause * strength;
    if (b.owner === p.id) {
      // Spill diagonally into open space, clear of both the slide and the tackler.
      const side = p.z * dx - p.x * dz > 0 ? -1 : 1;
      const speed = this.tune.pop * (0.5 + 0.5 * base);
      Object.assign(b, {
        owner: -1,
        shooter: -1,
        lock: 0.48,
        live: false,
        x: p.x,
        z: p.z,
        y: 1.23,
        vx: speed * (0.6 * dx - side * 0.8 * dz),
        vz: speed * (0.6 * dz + side * 0.8 * dx),
        vy: 4.1 + speed * 0.2,
      });
    }
  }

  private collide() {
    const [a, b] = this.players;
    const x = b.x - a.x,
      z = b.z - a.z,
      d = Math.hypot(x, z);
    if (d > 1.32) return;
    const nx = d ? x / d : 1,
      nz = d ? z / d : 0;
    // A simultaneous clash favours the player with the longer run-up.
    const first = b.dash && b.momentum > a.momentum && a.dash ? b : a;
    for (const p of [first, this.players[1 - first.id]]) {
      const target = this.players[1 - p.id],
        sign = p === a ? 1 : -1;
      const direct = (nx * p.dx + nz * p.dz) * sign;
      if (!p.dash || target.immunity || direct < 0.34) continue;
      const power = (0.8 + 0.2 * direct + 0.32 * p.momentum) * this.tune.shove;
      const dir = unit(p.dx * 0.62 + nx * sign * 0.38, p.dz * 0.62 + nz * sign * 0.38);
      if (target.stun > 0) this.score[p.id]++;
      this.tackle(target, dir.x, dir.z, power);
      p.dash = 0;
      p.recovery = 0.145;
      p.recoil = 0.17;
      p.vx = dir.x * 4.4;
      p.vz = dir.z * 4.4;
      return;
    }
    if (d < 1.02 && !a.down && !b.down) {
      const push = (1.02 - d) * 0.5;
      a.x -= nx * push;
      a.z -= nz * push;
      b.x += nx * push;
      b.z += nz * push;
    }
  }

  private walls(p: Fighter) {
    const x = cap(p.x, W - 0.55),
      z = cap(p.z, D - 0.55);
    const nx = Math.sign(p.x - x),
      nz = Math.sign(p.z - z);
    const speed = p.vx * nx + p.vz * nz;
    p.x = x;
    p.z = z;
    if (speed > 4 && p.down && !p.recoil) {
      p.recoil = 0.16;
      p.downLength += 0.16;
      p.down += 0.16;
      p.immunity += 0.16;
      const strength = Math.min(p.wrecked ? 1.65 : 1.3, speed / 12);
      this.emit('slam', p, strength, nx, nz);
      this.freeze = Math.max(this.freeze, this.tune.pause * strength * 0.88);
    }
    if (nx && nx * p.vx > 0) p.vx *= p.down ? -0.43 : 0;
    if (nz && nz * p.vz > 0) p.vz *= p.down ? -0.43 : 0;
    if (p.dash && (speed > 3 || p.dash <= STEP)) {
      if (speed > 3) this.emit('bounce', p, 0.53, nx, nz);
      p.dash = 0;
      p.recovery = this.tune.recovery;
      p.vx *= 0.32;
      p.vz *= 0.32;
    } else p.dash = decay(p.dash);
  }

  private flight() {
    const b = this.ball;
    if (b.owner >= 0) {
      const p = this.players[b.owner];
      b.x = p.x;
      b.z = p.z;
      b.y = 1.28;
      return;
    }
    b.lock = decay(b.lock);
    b.x += b.vx * STEP;
    b.z += b.vz * STEP;
    b.vy -= 19 * STEP;
    b.y += b.vy * STEP;
    if (b.y < 0.2) {
      if (b.vy < -3) this.emit('bounce', b, 0.25, 0, 0, 0.2);
      b.y = 0.2;
      b.vy = b.vy < -1 ? -b.vy * 0.53 : 0;
    }
    const nx = Math.abs(b.x) > W - 0.2 ? Math.sign(b.x) : 0;
    const nz = Math.abs(b.z) > D - 0.2 ? Math.sign(b.z) : 0;
    if (nx || nz) {
      b.x = cap(b.x, W - 0.2);
      b.z = cap(b.z, D - 0.2);
      if (nx) b.vx *= -0.81;
      if (nz) b.vz *= -0.81;
      if (Math.hypot(b.vx, b.vz) > 4) this.emit('bounce', b, 0.57, nx, nz, b.y);
    }
    const damping = Math.exp(-(b.y <= 0.2 ? 2.55 : 0.42) * STEP);
    b.vx *= damping;
    b.vz *= damping;
    const v = Math.hypot(b.vx, b.vz);
    if (v < 10 || (b.y < 0.32 && b.vy > 0)) b.live = false;
    for (const p of this.players) {
      if (p.down || p.stun || Math.hypot(b.x - p.x, b.z - p.z) > (b.live ? 0.78 : 1.02))
        continue;
      if (b.live && b.shooter !== p.id && !p.immunity) {
        const dir = unit(b.vx, b.vz);
        this.stagger(p, dir.x, dir.z, v);
        b.live = false;
        b.vx *= -0.24;
        b.vz *= -0.24;
        b.vy = 3.4;
        b.lock = 0.2;
        break;
      }
      // A miss leaves you open to a strike and unable to scoop up the ball.
      if (!b.lock && !p.dash && (!p.recovery || p.recoil) && b.y < 1.92) {
        b.owner = p.id;
        b.live = false;
        b.shooter = -1;
        if (p.id) this.think = 0.56;
        this.emit('catch', p, 0.4, 0, 0);
        break;
      }
    }
  }

  tick(human: Input) {
    if (this.freeze > 0) {
      this.freeze = decay(this.freeze);
      if (human.smash) this.players[0].queued = this.tackleBuffer(this.players[0]);
      if (human.throw && this.ball.owner === 0) this.players[0].primed = 0.1;
      return;
    }
    this.time += STEP;
    const bot = this.brain();
    this.move(this.players[0], human);
    this.move(this.players[1], bot);
    this.collide();
    for (const p of this.players) this.walls(p);
    this.flight();
  }
}
