import type { Fighter, Input, Pit, Point } from './sim.ts';

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const idle: Input = { x: 0, z: 0, smash: false, throw: false, sprint: false };
const busy = (p: Fighter) => p.down || p.stun || p.recovery || p.dash || p.wind || p.follow;

function towards(p: Fighter, to: Point, speed = 1): Input {
  const d = distance(p, to);
  if (d < 0.02) return idle;
  return { ...idle, x: ((to.x - p.x) * speed) / d, z: ((to.z - p.z) * speed) / d };
}

export function onCourse(attacker: Fighter, victim: Fighter) {
  const x = victim.x - attacker.x,
    z = victim.z - attacker.z;
  return (
    !!attacker.dash &&
    x * attacker.dx + z * attacker.dz > 0 &&
    Math.abs(x * attacker.dz - z * attacker.dx) < 1.42
  );
}

// No-stick targeting and the bots share the same priorities. A deliberate
// direction still lets the player pick a different target or bank a shot.
export function targetFor(pit: Pit, p: Fighter, stick?: Point) {
  const mate = pit.players[p.id ^ 2];
  const options = pit.players.filter((o) => o.team !== p.team);
  const length = stick ? Math.hypot(stick.x, stick.z) : 0;
  function cost(o: Fighter) {
    const d = distance(p, o);
    const dot = stick && length ? ((o.x - p.x) * stick.x + (o.z - p.z) * stick.z) / (length * d || 1) : 0;
    const save = pit.canFinish(o, mate) && onCourse(o, mate);
    if (o.stun && !pit.canFinish(p, o)) return 200;
    return (
      d +
      (o.down ? 100 : o.immunity ? 20 : 0) -
      (save ? 40 : o.stun ? 25 : pit.ball.owner === o.id ? 4 : 0) -
      (dot > 0.85 ? 35 : 0)
    );
  }
  return cost(options[0]) <= cost(options[1]) ? options[0] : options[1];
}

function guard(p: Fighter, mate: Fighter, threat: Fighter, rush: number): Input {
  // Read the attack after a short delay. Intersect the observed line rather
  // than aiming at the point the incoming player has already left.
  const approach = towards(mate, threat);
  const incoming = onCourse(threat, mate);
  const speed = incoming ? Math.hypot(threat.vx, threat.vz) : 0;
  const timeToHit = (distance(mate, threat) - 1.32) / (speed || 1);
  const front = { x: mate.x + approach.x * 1.65, z: mate.z + approach.z * 1.65 };
  if (incoming) {
    for (let t = 0; t < Math.min(threat.dash, timeToHit); t += 1 / 120) {
      const lead = speed * t * 0.91;
      const intercept = { x: threat.x + threat.dx * lead, z: threat.z + threat.dz * lead };
      if (distance(p, intercept) < 1.15 + rush * 1.12 * t) {
        return { ...towards(p, intercept), smash: true };
      }
    }
  }
  // If the finisher hasn't slid yet, protect the lane. A defender can
  // commit early and miss if the opponent cuts away.
  if (
    !incoming &&
    distance(p, threat) < 3.35 &&
    !threat.immunity &&
    !threat.follow &&
    (threat.vx * approach.x + threat.vz * approach.z < -1 || distance(mate, threat) < 3.8)
  ) {
    return { ...towards(p, threat), smash: true };
  }
  return { ...towards(p, front, Math.min(1, distance(p, front) * 1.4)), sprint: true };
}

// Return undefined when the normal ball-carrier or pressing logic should run.
export function teamMove(pit: Pit, p: Fighter, target: Fighter): Input | undefined {
  const mate = pit.players[p.id ^ 2],
    ball = pit.ball;
  const carrier = pit.players[ball.owner];
  const foes = pit.players.filter((o) => o.team !== p.team);
  if (mate.stun && !p.charge) {
    const age = mate.stunLength - mate.stun;
    if (age < (p.id >= 2 ? 0.105 : 0.15)) return idle;
    const danger = foes.find((o) => pit.canFinish(o, mate) && !o.down && !o.stun && !o.recovery);
    if (danger && distance(danger, mate) < 7.5) return guard(p, mate, danger, pit.tune.rush);
  }
  if (pit.canFinish(p, target) && !p.charge) {
    const d = distance(p, target);
    if (target.stunLength - target.stun < 0.14) return idle;
    const inRange = d < 0.29 * pit.tune.rush + 1;
    return { ...towards(p, target), sprint: !inRange, smash: inRange };
  }
  if (carrier === p || p.charge) return undefined;

  if (!carrier) {
    const lead = distance(mate, ball) - distance(p, ball);
    if (
      busy(mate) ||
      lead > (mate.id === 0 || mate.id === pit.guestId ? 0.65 : 0) ||
      (lead === 0 && p.id < mate.id)
    ) {
      return { ...towards(p, ball), sprint: distance(p, ball) > 4 };
    }
  } else if (carrier.team !== p.team) {
    const pressure =
      distance(p, carrier) <= distance(mate, carrier) + (mate.id === 0 || mate.id === pit.guestId ? 0.65 : 0);
    if (pressure || busy(mate) || p.tell) return undefined;
    // Cover the near shoulder of the pressing player, leaving their lane open.
    const line = towards(mate, carrier);
    const side = Math.sign((p.z - mate.z) * line.x - (p.x - mate.x) * line.z) || 1;
    const cover = {
      x: mate.x + line.x * 1.25 - side * line.z * 2,
      z: mate.z + line.z * 1.25 + side * line.x * 2,
    };
    return towards(p, cover, Math.min(0.92, distance(p, cover) * 0.9));
  }

  // Stay on the open side, ready to finish a stun or cover the second attacker.
  const focus = carrier === mate ? mate : carrier || ball;
  const lane = focus.z > 0.4 ? -1 : focus.z < -0.4 ? 1 : p.id >= 2 ? 1 : -1;
  const anchor = { x: focus.x * 0.42 + (p.team === 0 ? -0.58 : 0.58), z: lane * 2.36 };
  return towards(p, anchor, Math.min(0.82, distance(p, anchor) * 0.85));
}
