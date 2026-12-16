import {
  ARCHETYPE_STATS,
  BALL_FLOOR_BOUNCE,
  BALL_GRAVITY,
  BALL_GROUND_DRAG,
  BALL_RADIUS,
  BALL_WALL_BOUNCE,
  BOUNCE_DOMES,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  MATCH_LENGTH,
  PICKUP_RADIUS,
  PITCH_HALF_L,
  PITCH_HALF_W,
  ROSTER_4V4,
  TACKLE_COOLDOWN,
  TACKLE_HIT_RECOVER,
  TACKLE_WHIFF_RECOVER,
  WALL_STARS,
} from './constants.ts';
import type {
  BallState,
  GameMode,
  HumanInput,
  PlayerState,
  SimEvent,
  SimSnapshot,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function moveToward(cur: number, target: number, maxDelta: number): number {
  if (Math.abs(target - cur) <= maxDelta) return target;
  return cur + Math.sign(target - cur) * maxDelta;
}

/**
 * Live-tunable gameplay feel (driven by the GAMEPLAY DIALS sliders in the HUD).
 * - chargeMoveScale: speed multiplier while charging a throw
 * - aimTurnRate: rad/s the throw aim swings toward the stick while charging
 * - chipKick: instant upward velocity on the first frame of pull-back (makes the loft respond immediately)
 * - chipLift: sustained upward accel while still pulling back (gravity is 28, so > 28 genuinely climbs)
 * - chipCeiling: chips stop climbing at this height (crossbar 3.2; outfield catch height ~1.9)
 * - aftertouchWindow: multiplier on how long after release aftertouch stays active
 * - curveStrength: multiplier on sideways aftertouch bend
 */
export const TUNING = {
  chargeMoveScale: 0.5,
  aimTurnRate: 30.0,
  chipKick: 25.0,
  chipLift: 0.0,
  chipCeiling: 4.5,
  aftertouchWindow: 1.0,
  curveStrength: 0.7,
  /** Speed multiplier on timed volleys (Perfect / Air volleys get an extra +8% kick on top!) */
  volleySpeedBoost: 1.22,
  /** When true, pressing Shoot near an incoming loose ball auto-buffers a volley even without holding LT */
  volleySmartAuto: true,
};

/**
 * Shared aim update while a human is charging a throw (used by both the authoritative sim and
 * client-side prediction so they never disagree). Movement stays normal camera-relative; the aim
 * follows the cursor (mouse aim) or swings quickly toward the held movement direction (keyboard).
 * With no movement input the aim holds where it is.
 */
export function updateChargeAim(p: PlayerState, dt: number, inp: HumanInput, mx: number, mz: number): void {
  if (inp.useMouseAim) {
    const tx = inp.aimWorldX - p.x;
    const tz = inp.aimWorldZ - p.z;
    const tl = Math.hypot(tx, tz);
    if (tl > 0.25) {
      p.aimX = tx / tl;
      p.aimZ = tz / tl;
    }
    return;
  }
  const ml = Math.hypot(mx, mz);
  if (ml < 0.25) return;
  const cur = Math.atan2(p.aimZ, p.aimX);
  const tgt = Math.atan2(mz / ml, mx / ml);
  let diff = tgt - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const maxStep = TUNING.aimTurnRate * dt;
  const ang = cur + Math.max(-maxStep, Math.min(maxStep, diff));
  p.aimX = Math.cos(ang);
  p.aimZ = Math.sin(ang);
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

export const QUICK_PASS_CHARGE_THRESHOLD = 0.35;

/**
 * Shared quick-pass target selector used by both simulation (`releaseThrow`)
 * and the floor aim preview so the visual arrow always matches the actual pass!
 */
export function findQuickPassTarget(
  players: PlayerState[],
  shooter: PlayerState,
  dirX: number,
  dirZ: number,
): PlayerState | null {
  const len = Math.hypot(dirX, dirZ);
  const tx = len > 0.01 ? dirX / len : shooter.facingX;
  const tz = len > 0.01 ? dirZ / len : shooter.facingZ;
  let bestMate: PlayerState | null = null;
  let bestDot = 0.78; // ~38.7 deg half-cone
  for (const mate of players) {
    if (mate.id !== shooter.id && mate.team === shooter.team && mate.stunTimer <= 0) {
      const dx = mate.x - shooter.x;
      const dz = mate.z - shooter.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.8 && d < 26.0) {
        const dot = (dx / d) * tx + (dz / d) * tz;
        if (dot > bestDot) {
          bestDot = dot;
          bestMate = mate;
        }
      }
    }
  }
  return bestMate;
}

export interface Raycast2DHit {
  didHit: boolean;
  t: number;
  nx: number;
  nz: number;
}

export function raycastPitch2D(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  maxT: number,
): Raycast2DHit {
  let bestT = maxT;
  let bestNx = 0;
  let bestNz = 0;
  let didHit = false;
  const hw = PITCH_HALF_W - BALL_RADIUS;
  const hl = PITCH_HALF_L - BALL_RADIUS;
  const gw = GOAL_HALF_W - BALL_RADIUS * 0.5;

  if (Math.abs(dx) > 0.0001) {
    for (const sx of [-1, 1]) {
      const tx = (sx * hw - ox) / dx;
      if (tx > 0.05 && tx < bestT) {
        bestT = tx;
        bestNx = -sx;
        bestNz = 0;
        didHit = true;
      }
    }
  }

  if (Math.abs(dz) > 0.0001) {
    for (const sz of [-1, 1]) {
      const tz = (sz * hl - oz) / dz;
      if (tz > 0.05 && tz < bestT) {
        const hx = ox + dx * tz;
        if (Math.abs(hx) >= gw) {
          bestT = tz;
          bestNx = 0;
          bestNz = -sz;
          didHit = true;
        }
      }
    }
  }

  for (const dome of BOUNCE_DOMES) {
    const r = dome.radius + BALL_RADIUS;
    const ocx = ox - dome.x;
    const ocz = oz - dome.z;
    const b = ocx * dx + ocz * dz;
    const disc = b * b - (ocx * ocx + ocz * ocz - r * r);
    if (disc > 0) {
      const td = -b - Math.sqrt(disc);
      if (td > 0.05 && td < bestT) {
        bestT = td;
        const hpx = ox + dx * td;
        const hpz = oz + dz * td;
        const len = Math.hypot(hpx - dome.x, hpz - dome.z) || 1;
        bestNx = (hpx - dome.x) / len;
        bestNz = (hpz - dome.z) / len;
        didHit = true;
      }
    }
  }

  return { didHit, t: bestT, nx: bestNx, nz: bestNz };
}

/**
 * Shared client-side prediction step for a human-controlled player.
 * Mirrors GameSim.stepPlayer + processHumanInput kinematics exactly (movement,
 * aiming/charging, dive launch/slide, dome collision, pitch clamping, facing/yaw)
 * so remote guests get 0ms local input response with minimal reconciliation error!
 */
export function predictLocalPlayerStep(
  p: PlayerState,
  hasBall: boolean,
  dt: number,
  inp: HumanInput,
): void {
  const stats = ARCHETYPE_STATS[p.archetype];

  if (p.throwAnimTimer > 0) p.throwAnimTimer = Math.max(0, p.throwAnimTimer - dt);
  if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
  if (p.pickupGraceTimer > 0) p.pickupGraceTimer = Math.max(0, p.pickupGraceTimer - dt);
  if (p.hitFlash > 0) p.hitFlash = Math.max(0, p.hitFlash - dt * 4.5);

  let desiredX = 0;
  let desiredZ = 0;

  if (p.stunTimer > 0) {
    p.stunTimer = Math.max(0, p.stunTimer - dt);
    p.vx = moveToward(p.vx, 0, 16.0 * dt);
    p.vz = moveToward(p.vz, 0, 16.0 * dt);
  } else if (p.tackleTimer > 0) {
    p.tackleTimer = Math.max(0, p.tackleTimer - dt);
    const tNorm = clamp(p.tackleTimer / Math.max(stats.diveDuration, 0.01), 0, 1);
    const diveSpd = lerp(stats.diveSpeed * 0.72, stats.diveSpeed, tNorm);
    p.vx = p.tackleDirX * diveSpd;
    p.vz = p.tackleDirZ * diveSpd;
    if (p.tackleTimer <= 0 && !p.tackleHitDone) {
      p.tackleWhiffed = true;
      p.tackleRecoverTimer = TACKLE_WHIFF_RECOVER;
    }
  } else if (p.tackleRecoverTimer > 0) {
    p.tackleRecoverTimer = Math.max(0, p.tackleRecoverTimer - dt);
    p.vx = moveToward(p.vx, 0, 15.5 * dt);
    p.vz = moveToward(p.vz, 0, 15.5 * dt);
    if (p.tackleRecoverTimer <= 0) p.tackleWhiffed = false;
  } else {
    let mx = inp.moveX;
    let mz = inp.moveZ;
    const mlen = Math.hypot(mx, mz);
    if (mlen > 1) {
      mx /= mlen;
      mz /= mlen;
    }

    if (hasBall) {
      if (inp.primaryHeld) {
        if (!p.isCharging) {
          p.isCharging = true;
          p.chargeRatio = 0;
          if (mlen > 0.25) {
            const ml = Math.hypot(mx, mz);
            p.aimX = mx / ml;
            p.aimZ = mz / ml;
          } else {
            p.aimX = p.facingX;
            p.aimZ = p.facingZ;
          }
        }
        p.chargeRatio = Math.min(1, p.chargeRatio + dt / stats.shotChargeTime);

        updateChargeAim(p, dt, inp, mx, mz);
        desiredX = mx;
        desiredZ = mz;
      } else if (p.isCharging) {
        p.isCharging = false;
        p.chargeRatio = 0;
        p.throwAnimTimer = 0.32;
        desiredX = mx;
        desiredZ = mz;
      } else {
        desiredX = mx;
        desiredZ = mz;
      }
      p.volleyStance = false;
      p.volleyBufferTimer = 0;
      p.volleyHoldTime = 0;
    } else {
      const wantsVolley = Boolean(inp.volleyModHeld);
      if (wantsVolley) {
        p.volleyStance = true;
        if (inp.primaryJustPressed) {
          p.volleyBufferTimer = 0.40;
          p.volleyHoldTime = 0;
          p.chargeRatio = 0;
          if (mlen > 0.25) {
            p.aimX = mx / mlen;
            p.aimZ = mz / mlen;
          } else {
            p.aimX = p.facingX;
            p.aimZ = p.facingZ;
          }
        }
        if (inp.primaryHeld) {
          p.isCharging = true;
          p.volleyBufferTimer = Math.max(p.volleyBufferTimer, 0.32);
          p.volleyHoldTime += dt;
          p.chargeRatio = Math.min(1, p.chargeRatio + dt / stats.shotChargeTime);
          updateChargeAim(p, dt, inp, mx, mz);
        } else {
          p.isCharging = false;
          if (p.volleyBufferTimer > 0) {
            p.volleyBufferTimer = Math.max(0, p.volleyBufferTimer - dt);
            p.volleyHoldTime += dt;
            if (mlen > 0.25) updateChargeAim(p, dt, inp, mx, mz);
            if (p.volleyBufferTimer <= 0) {
              p.chargeRatio = 0;
              p.volleyHoldTime = 0;
            }
          } else {
            p.chargeRatio = 0;
            p.volleyHoldTime = 0;
          }
        }
      } else {
        p.volleyStance = false;
        p.volleyBufferTimer = 0;
        p.volleyHoldTime = 0;
        p.isCharging = false;
        p.chargeRatio = 0;
        if (inp.primaryJustPressed && p.tackleCooldown <= 0) {
          const dx = mlen > 0.2 ? mx / mlen : p.facingX;
          const dz = mlen > 0.2 ? mz / mlen : p.facingZ;
          const dlen = Math.hypot(dx, dz);
          p.tackleDirX = dlen > 0.1 ? dx / dlen : p.facingX;
          p.tackleDirZ = dlen > 0.1 ? dz / dlen : p.facingZ;
          p.facingX = p.tackleDirX;
          p.facingZ = p.tackleDirZ;
          p.yaw = Math.atan2(-p.facingX, -p.facingZ);
          p.tackleTimer = stats.diveDuration;
          p.tackleCooldown = TACKLE_COOLDOWN;
          p.tackleHitDone = false;
          p.tackleWhiffed = false;
        }
      }
      desiredX = mx;
      desiredZ = mz;
    }

    let maxSpd = hasBall ? stats.carrySpeed : stats.moveSpeed;
    if (p.isCharging) maxSpd *= hasBall ? TUNING.chargeMoveScale : Math.min(0.85, TUNING.chargeMoveScale + 0.22);
    p.vx = moveToward(p.vx, desiredX * maxSpd, stats.accel * dt);
    p.vz = moveToward(p.vz, desiredZ * maxSpd, stats.accel * dt);
  }

  p.x += p.vx * dt;
  p.z += p.vz * dt;

  // Collide smoothly with Bounce Domes
  for (const dome of BOUNCE_DOMES) {
    const dx = p.x - dome.x;
    const dz = p.z - dome.z;
    const dist = Math.hypot(dx, dz);
    const minD = dome.radius + 0.52;
    if (dist < minD && dist > 0.0001) {
      const nx = dx / dist;
      const nz = dz / dist;
      p.x = dome.x + nx * minD;
      p.z = dome.z + nz * minD;
    }
  }

  // Clamp inside pitch bounds
  p.x = clamp(p.x, -PITCH_HALF_W + 0.65, PITCH_HALF_W - 0.65);
  p.z = clamp(p.z, -PITCH_HALF_L + 0.65, PITCH_HALF_L - 0.65);

  const hspeed = Math.hypot(p.vx, p.vz);
  if (p.isCharging && hasBall && Math.hypot(p.aimX, p.aimZ) > 0.01) {
    const len = Math.hypot(p.aimX, p.aimZ);
    p.facingX = p.aimX / len;
    p.facingZ = p.aimZ / len;
  } else if (hspeed > 0.6 && p.stunTimer <= 0) {
    p.facingX = p.vx / hspeed;
    p.facingZ = p.vz / hspeed;
  }
  const targetYaw = Math.atan2(-p.facingX, -p.facingZ);
  p.yaw = lerpAngle(p.yaw, targetYaw, Math.min(1, (p.isCharging ? 22.0 : stats.turnSpeed) * dt));
}

export interface HumanSession {
  clientId: string;
  team: 0 | 1;
  activePlayerId: number;
  autoSwitchCooldown: number;
}

export class GameSim {
  tick = 0;
  mode: GameMode = 'free_roam';
  scoreBlue = 0;
  scoreRed = 0;
  timeLeft = MATCH_LENGTH;
  multiplierTeam: -1 | 0 | 1 = -1;
  multiplierTimer = 0;
  kickoffPause = 0;
  nextKickoffTeam: -1 | 0 | 1 = -1;
  matchOver = false;

  domeHits: number[] = BOUNCE_DOMES.map(() => 0);
  starOwners: number[] = WALL_STARS.map(() => -1);
  teamPassCooldown: [number, number] = [0, 0];
  private lastThrowerId = -1;
  private throwerLockTimer = 0;
  private aftertouchClientId: string | null = null;
  private aftertouchMaxTime = 0;
  private aftertouchCurveRate = 0;
  private aftertouchPower = 0;
  private aftertouchChipped = false;

  ball: BallState = {
    x: 0,
    y: 0.8,
    z: 0.4,
    vx: 0,
    vy: 0,
    vz: 0,
    carrierId: -1,
    lastTouchTeam: -1,
    pickupLockTimer: 0.2,
    warpCooldown: 0,
    aftertouchTimer: 0,
    aftertouchSpin: 0,
    aftertouchLoft: 0,
  };

  players: PlayerState[] = [];
  humans = new Map<string, HumanSession>();
  private lastProcessedInputSeq = new Map<string, number>();
  private pendingEvents: SimEvent[] = [];

  constructor() {
    this.players = ROSTER_4V4.map((slot) => this.makePlayer(slot));
    this.enterFreeRoam();
  }

  private makePlayer(slot: (typeof ROSTER_4V4)[number]): PlayerState {
    const fz = slot.team === 0 ? -1 : 1;
    return {
      id: slot.id,
      name: slot.name,
      team: slot.team,
      role: slot.role,
      archetype: slot.archetype,
      x: slot.homeX,
      z: slot.homeZ,
      vx: 0,
      vz: 0,
      yaw: Math.atan2(0, -fz),
      facingX: 0,
      facingZ: fz,
      homeX: slot.homeX,
      homeZ: slot.homeZ,
      controlledBy: null,
      isCharging: false,
      chargeRatio: 0,
      aimX: 0,
      aimZ: fz,
      volleyStance: false,
      volleyBufferTimer: 0,
      volleyHoldTime: 0,
      throwAnimTimer: 0,
      tackleTimer: 0,
      tackleRecoverTimer: 0,
      tackleWhiffed: false,
      tackleCooldown: 0,
      tackleDirX: 0,
      tackleDirZ: fz,
      tackleHitDone: false,
      stunTimer: 0,
      stunHeavy: false,
      pickupGraceTimer: 0,
      hitFlash: 0,
      aiThinkTimer: 0,
      aiHoldTimer: 0,
      aiShotChargeTimer: 0,
      aiShotDirX: 0,
      aiShotDirZ: fz,
      aiStuckTimer: 0,
      aiLastX: slot.homeX,
      aiLastZ: slot.homeZ,
      aiDetourSide: slot.id % 2 === 0 ? 1 : -1,
    };
  }

  addHuman(clientId: string, preferredTeam?: 0 | 1): HumanSession {
    const existing = this.humans.get(clientId);
    if (existing) return existing;

    let blueCount = 0;
    let redCount = 0;
    for (const h of this.humans.values()) {
      if (h.team === 0) blueCount++;
      else redCount++;
    }
    const team: 0 | 1 = preferredTeam ?? (blueCount <= redCount ? 0 : 1);
    const activePlayerId = this.findAvailablePlayerOnTeam(team);
    const session: HumanSession = {
      clientId,
      team,
      activePlayerId,
      autoSwitchCooldown: 0.25,
    };
    this.humans.set(clientId, session);
    this.syncHumanAssignments();
    return session;
  }

  removeHuman(clientId: string): void {
    this.humans.delete(clientId);
    this.lastProcessedInputSeq.delete(clientId);
    this.syncHumanAssignments();
  }

  setHumanTeam(clientId: string, team: 0 | 1): void {
    const h = this.humans.get(clientId);
    if (!h) return;
    h.team = team;
    h.activePlayerId = this.findAvailablePlayerOnTeam(team, clientId);
    this.syncHumanAssignments();
  }

  private findAvailablePlayerOnTeam(team: 0 | 1, ignoreClientId?: string): number {
    const taken = new Set<number>();
    for (const h of this.humans.values()) {
      if (h.clientId !== ignoreClientId) taken.add(h.activePlayerId);
    }
    const teamPlayers = this.players.filter((p) => p.team === team);
    const freeField = teamPlayers.find((p) => p.role !== 'keeper' && !taken.has(p.id));
    if (freeField) return freeField.id;
    const freeAny = teamPlayers.find((p) => !taken.has(p.id));
    return freeAny ? freeAny.id : teamPlayers[0].id;
  }

  private clearAftertouch(): void {
    this.aftertouchClientId = null;
    this.aftertouchMaxTime = 0;
    this.aftertouchCurveRate = 0;
    this.aftertouchPower = 0;
    this.aftertouchChipped = false;
    this.ball.aftertouchTimer = 0;
  }

  private hasHumanOnTeam(team: 0 | 1): boolean {
    for (const h of this.humans.values()) {
      if (h.team === team) return true;
    }
    return false;
  }

  private syncHumanAssignments(): void {
    for (const p of this.players) {
      p.controlledBy = null;
    }
    for (const h of this.humans.values()) {
      const p = this.players[h.activePlayerId];
      if (p) {
        p.controlledBy = h.clientId;
      }
    }
  }

  enterFreeRoam(): void {
    this.mode = 'free_roam';
    this.matchOver = false;
    this.kickoffPause = 0;
    this.scoreBlue = 0;
    this.scoreRed = 0;
    this.multiplierTeam = -1;
    this.multiplierTimer = 0;
    this.domeHits.fill(0);
    this.starOwners.fill(-1);
    this.teamPassCooldown = [0, 0];
    this.lastThrowerId = -1;
    this.throwerLockTimer = 0;

    for (const p of this.players) {
      this.resetPlayerToHome(p);
    }

    // Side-by-side midfield inspection lineup (matches Godot Free Roam!)
    this.players[0].x = 0.0;
    this.players[0].z = 2.8;
    this.players[1].x = -3.2;
    this.players[1].z = 4.2;
    this.players[2].x = 5.8;
    this.players[2].z = 7.5;
    this.players[3].x = 0.0;
    this.players[3].z = 18.2;

    this.players[4].x = 2.8;
    this.players[4].z = -1.8;
    this.players[5].x = -2.6;
    this.players[5].z = -2.5;
    this.players[6].x = 5.8;
    this.players[6].z = -7.5;
    this.players[7].x = 0.0;
    this.players[7].z = -18.2;

    for (const h of this.humans.values()) {
      h.activePlayerId = this.findAvailablePlayerOnTeam(h.team, h.clientId);
    }
    this.syncHumanAssignments();

    this.ball = {
      x: 0.0,
      y: 0.8,
      z: 0.4,
      vx: 0,
      vy: 0,
      vz: 0,
      carrierId: -1,
      lastTouchTeam: -1,
      pickupLockTimer: 0.2,
      warpCooldown: 0,
      aftertouchTimer: 0,
      aftertouchSpin: 0,
      aftertouchLoft: 0,
    };
    this.clearAftertouch();

    this.pendingEvents.push({ type: 'banner', text: 'FREE ROAM', color: '#59e0ff' });
  }

  startNewMatch(): void {
    this.mode = 'match';
    this.scoreBlue = 0;
    this.scoreRed = 0;
    this.timeLeft = MATCH_LENGTH;
    this.multiplierTeam = -1;
    this.multiplierTimer = 0;
    this.kickoffPause = 0;
    this.nextKickoffTeam = -1;
    this.matchOver = false;
    this.domeHits.fill(0);
    this.starOwners.fill(-1);
    this.teamPassCooldown = [0, 0];
    this.lastThrowerId = -1;
    this.throwerLockTimer = 0;
    this.resetForKickoff(-1);
    this.pendingEvents.push({ type: 'banner', text: 'KICKOFF!', color: '#59d9ff' });
  }

  dropBallNearClient(clientId: string): void {
    const h = this.humans.get(clientId);
    const p = h ? this.players[h.activePlayerId] : this.players[0];
    if (!p) return;
    this.ball.carrierId = -1;
    this.ball.x = p.x + p.facingX * 1.8;
    this.ball.y = 0.9;
    this.ball.z = p.z + p.facingZ * 1.8;
    this.ball.vx = 0;
    this.ball.vy = 2.0;
    this.ball.vz = 0;
    this.ball.lastTouchTeam = -1;
    this.ball.pickupLockTimer = 0.15;
    this.lastThrowerId = -1;
    this.throwerLockTimer = 0;
    this.clearAftertouch();
    this.ball.aftertouchSpin = 0;
    this.ball.aftertouchLoft = 0;
  }

  private resetForKickoff(kickoffTeam: -1 | 0 | 1 = -1): void {
    this.lastThrowerId = -1;
    this.throwerLockTimer = 0;
    this.clearAftertouch();
    for (const p of this.players) {
      this.resetPlayerToHome(p);
    }

    const kickoffCarrier =
      kickoffTeam === 0 || kickoffTeam === 1
        ? this.players.find((p) => p.team === kickoffTeam && p.role === 'forward') ?? null
        : null;

    if (kickoffCarrier && (kickoffTeam === 0 || kickoffTeam === 1)) {
      // Conceding team restarts with the ball right at center spot; scoring team gives kickoff space!
      kickoffCarrier.x = 0;
      kickoffCarrier.z = kickoffTeam === 0 ? 0.9 : -0.9;
      kickoffCarrier.pickupGraceTimer = 0.65;
      kickoffCarrier.aiHoldTimer = 0.95;

      const oppTeam: 0 | 1 = kickoffTeam === 0 ? 1 : 0;
      const oppForward = this.players.find((p) => p.team === oppTeam && p.role === 'forward');
      if (oppForward) {
        oppForward.z = oppTeam === 0 ? 5.8 : -5.8;
      }

      this.ball = {
        x: kickoffCarrier.x,
        y: 1.12,
        z: kickoffCarrier.z,
        vx: 0,
        vy: 0,
        vz: 0,
        carrierId: kickoffCarrier.id,
        lastTouchTeam: kickoffTeam,
        pickupLockTimer: 0,
        warpCooldown: 0,
        aftertouchTimer: 0,
        aftertouchSpin: 0,
        aftertouchLoft: 0,
      };
    } else {
      // Opening tip-off: neutral contested center drop!
      this.ball = {
        x: 0,
        y: 3.5,
        z: 0,
        vx: randRange(-1.5, 1.5),
        vy: 7.5,
        vz: randRange(-1.5, 1.5),
        carrierId: -1,
        lastTouchTeam: -1,
        pickupLockTimer: 0.45,
        warpCooldown: 0,
        aftertouchTimer: 0,
        aftertouchSpin: 0,
        aftertouchLoft: 0,
      };
    }

    for (const h of this.humans.values()) {
      if (kickoffCarrier && h.team === kickoffCarrier.team) {
        h.activePlayerId = kickoffCarrier.id;
      } else {
        h.activePlayerId = this.findAvailablePlayerOnTeam(h.team, h.clientId);
      }
      h.autoSwitchCooldown = 0.35;
    }
    this.syncHumanAssignments();
  }

  private resetPlayerToHome(p: PlayerState): void {
    p.x = p.homeX;
    p.z = p.homeZ;
    p.vx = 0;
    p.vz = 0;
    p.isCharging = false;
    p.chargeRatio = 0;
    p.volleyStance = false;
    p.volleyBufferTimer = 0;
    p.volleyHoldTime = 0;
    p.tackleTimer = 0;
    p.tackleRecoverTimer = 0;
    p.tackleWhiffed = false;
    p.tackleCooldown = 0;
    p.stunTimer = 0;
    p.stunHeavy = false;
    p.pickupGraceTimer = 0;
    p.throwAnimTimer = 0;
    p.aiHoldTimer = 0;
    p.aiShotChargeTimer = 0;
    p.facingX = 0;
    p.facingZ = p.team === 0 ? -1 : 1;
    p.aimX = p.facingX;
    p.aimZ = p.facingZ;
    p.yaw = Math.atan2(-p.facingX, -p.facingZ);
    p.aiLastX = p.homeX;
    p.aiLastZ = p.homeZ;
  }

  step(dt: number, inputs: Map<string, HumanInput>): SimSnapshot {
    this.tick++;
    this.pendingEvents = [];

    this.teamPassCooldown[0] = Math.max(0, this.teamPassCooldown[0] - dt);
    this.teamPassCooldown[1] = Math.max(0, this.teamPassCooldown[1] - dt);
    if (this.throwerLockTimer > 0) {
      this.throwerLockTimer = Math.max(0, this.throwerLockTimer - dt);
      if (this.throwerLockTimer <= 0) this.lastThrowerId = -1;
    }

    if (this.mode === 'match') {
      if (this.multiplierTimer > 0) {
        this.multiplierTimer -= dt;
        if (this.multiplierTimer <= 0) this.multiplierTeam = -1;
      }

      if (this.kickoffPause > 0) {
        this.kickoffPause -= dt;
        if (this.kickoffPause <= 0 && !this.matchOver) {
          this.resetForKickoff(this.nextKickoffTeam);
          this.nextKickoffTeam = -1;
        }
      } else if (!this.matchOver) {
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        if (this.timeLeft <= 0) {
          this.matchOver = true;
          const winner =
            this.scoreBlue > this.scoreRed
              ? 'BRUTAL DELUXE WINS!'
              : this.scoreRed > this.scoreBlue
                ? 'REVOLVER WINS!'
                : 'OVERTIME DRAW!';
          this.pendingEvents.push({ type: 'banner', text: winner, color: '#ffe040' });
        }
      }
    }

    // Handle manual player switches, input acks & match auto-switching
    for (const h of this.humans.values()) {
      const inp = inputs.get(h.clientId);
      if (inp?.seq !== undefined) {
        const prevSeq = this.lastProcessedInputSeq.get(h.clientId) ?? 0;
        if (inp.seq > prevSeq) this.lastProcessedInputSeq.set(h.clientId, inp.seq);
      }
      if (inp?.switchJustPressed) {
        this.switchHumanPlayer(h);
      }
      if (this.mode === 'match' && !this.matchOver && this.kickoffPause <= 0) {
        this.updateAutoSwitch(h, dt);
      }
    }

    // Update every player
    for (const p of this.players) {
      this.stepPlayer(p, dt, p.controlledBy ? inputs.get(p.controlledBy) : undefined);
    }

    // Soft player-to-player body separation so players don't stack inside each other
    this.resolvePlayerSeparations();

    // Update steel ball physics + arena collisions + post-throw aftertouch curve
    this.stepBall(dt, inputs);

    return this.getSnapshot();
  }

  getSnapshot(): SimSnapshot {
    const lastInputSeq: Record<string, number> = {};
    for (const [id, seq] of this.lastProcessedInputSeq.entries()) {
      lastInputSeq[id] = seq;
    }
    return {
      tick: this.tick,
      mode: this.mode,
      scoreBlue: this.scoreBlue,
      scoreRed: this.scoreRed,
      timeLeft: this.timeLeft,
      multiplierTeam: this.multiplierTeam,
      multiplierTimer: this.multiplierTimer,
      kickoffPause: this.kickoffPause,
      matchOver: this.matchOver,
      domeHits: [...this.domeHits],
      starOwners: [...this.starOwners],
      ball: { ...this.ball },
      players: this.players.map((p) => ({ ...p })),
      events: this.pendingEvents,
      lastInputSeq,
    };
  }

  private switchHumanPlayer(h: HumanSession): void {
    const taken = new Set<number>();
    for (const other of this.humans.values()) {
      if (other.clientId !== h.clientId) taken.add(other.activePlayerId);
    }
    const candidates = this.players.filter(
      (p) => p.team === h.team && p.id !== h.activePlayerId && !taken.has(p.id),
    );
    if (candidates.length === 0) return;

    if (this.mode === 'free_roam') {
      // Cycle cleanly through your team in Free Roam so you can inspect Brawler & Striker easily!
      const teamAll = this.players.filter((p) => p.team === h.team && !taken.has(p.id));
      const idx = teamAll.findIndex((p) => p.id === h.activePlayerId);
      const next = teamAll[(idx + 1) % teamAll.length];
      if (next) {
        h.activePlayerId = next.id;
        this.syncHumanAssignments();
      }
      return;
    }

    let best = candidates[0];
    let bestD = Infinity;
    for (const p of candidates) {
      const d = Math.hypot(p.x - this.ball.x, p.z - this.ball.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    h.activePlayerId = best.id;
    h.autoSwitchCooldown = 0.4;
    this.syncHumanAssignments();
  }

  private updateAutoSwitch(h: HumanSession, dt: number): void {
    if (h.autoSwitchCooldown > 0) {
      h.autoSwitchCooldown = Math.max(0, h.autoSwitchCooldown - dt);
    }
    const cur = this.players[h.activePlayerId];
    if (!cur) return;

    const taken = new Set<number>();
    for (const other of this.humans.values()) {
      if (other.clientId !== h.clientId) taken.add(other.activePlayerId);
    }

    // 1. Instant switch if an uncontrolled teammate on our team grabs the ball!
    if (this.ball.carrierId >= 0) {
      const carrier = this.players[this.ball.carrierId];
      if (carrier && carrier.team === h.team && carrier.id !== cur.id && !taken.has(carrier.id)) {
        h.activePlayerId = carrier.id;
        h.autoSwitchCooldown = 0.35;
        this.syncHumanAssignments();
        return;
      }
    }

    if (
      this.ball.carrierId === cur.id ||
      cur.tackleTimer > 0 ||
      cur.isCharging ||
      cur.volleyStance ||
      h.autoSwitchCooldown > 0 ||
      (this.ball.aftertouchTimer > 0 && this.aftertouchClientId === h.clientId)
    ) {
      return;
    }

    // 2. Defending / loose ball: auto-switch to clearly closest non-keeper field teammate!
    const curD = Math.hypot(cur.x - this.ball.x, cur.z - this.ball.z);
    let best = cur;
    let bestD = curD;
    for (const p of this.players) {
      if (p.team !== h.team || p.role === 'keeper' || p.stunTimer > 0 || p.tackleRecoverTimer > 0) continue;
      if (taken.has(p.id)) continue;
      const d = Math.hypot(p.x - this.ball.x, p.z - this.ball.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best.id !== cur.id && bestD < curD - 2.4) {
      h.activePlayerId = best.id;
      h.autoSwitchCooldown = 0.55;
      this.syncHumanAssignments();
    }
  }

  private stepPlayer(p: PlayerState, dt: number, humanInput?: HumanInput): void {
    const stats = ARCHETYPE_STATS[p.archetype];
    const hasBall = this.ball.carrierId === p.id;

    if (p.throwAnimTimer > 0) p.throwAnimTimer = Math.max(0, p.throwAnimTimer - dt);
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
    if (p.pickupGraceTimer > 0) p.pickupGraceTimer = Math.max(0, p.pickupGraceTimer - dt);
    if (p.hitFlash > 0) p.hitFlash = Math.max(0, p.hitFlash - dt * 4.5);

    let desiredX = 0;
    let desiredZ = 0;

    if (p.stunTimer > 0) {
      p.stunTimer = Math.max(0, p.stunTimer - dt);
      p.vx = moveToward(p.vx, 0, 16.0 * dt);
      p.vz = moveToward(p.vz, 0, 16.0 * dt);
    } else if (p.tackleTimer > 0) {
      p.tackleTimer = Math.max(0, p.tackleTimer - dt);
      const tNorm = clamp(p.tackleTimer / Math.max(stats.diveDuration, 0.01), 0, 1);
      const diveSpd = lerp(stats.diveSpeed * 0.72, stats.diveSpeed, tNorm);
      p.vx = p.tackleDirX * diveSpd;
      p.vz = p.tackleDirZ * diveSpd;
      this.checkTackleHits(p);
      if (p.tackleTimer <= 0 && !p.tackleHitDone) {
        p.tackleWhiffed = true;
        p.tackleRecoverTimer = TACKLE_WHIFF_RECOVER;
      }
    } else if (p.tackleRecoverTimer > 0) {
      p.tackleRecoverTimer = Math.max(0, p.tackleRecoverTimer - dt);
      p.vx = moveToward(p.vx, 0, 15.5 * dt);
      p.vz = moveToward(p.vz, 0, 15.5 * dt);
      if (p.tackleRecoverTimer <= 0) p.tackleWhiffed = false;
    } else {
      if (p.controlledBy && humanInput) {
        const res = this.processHumanInput(p, dt, humanInput);
        desiredX = res.x;
        desiredZ = res.z;
      } else if (this.mode === 'match' && this.kickoffPause <= 0 && !this.matchOver) {
        const res = this.processAI(p, dt);
        desiredX = res.x;
        desiredZ = res.z;
      }

      let maxSpd = hasBall ? stats.carrySpeed : stats.moveSpeed;
      if (p.isCharging) {
        maxSpd *= hasBall ? TUNING.chargeMoveScale : Math.min(0.85, TUNING.chargeMoveScale + 0.22);
      }
      p.vx = moveToward(p.vx, desiredX * maxSpd, stats.accel * dt);
      p.vz = moveToward(p.vz, desiredZ * maxSpd, stats.accel * dt);
    }

    p.x += p.vx * dt;
    p.z += p.vz * dt;

    // Collide smoothly with Bounce Domes
    for (const dome of BOUNCE_DOMES) {
      const dx = p.x - dome.x;
      const dz = p.z - dome.z;
      const dist = Math.hypot(dx, dz);
      const minD = dome.radius + 0.52;
      if (dist < minD && dist > 0.0001) {
        const nx = dx / dist;
        const nz = dz / dist;
        p.x = dome.x + nx * minD;
        p.z = dome.z + nz * minD;
      }
    }

    // Clamp inside pitch bounds
    p.x = clamp(p.x, -PITCH_HALF_W + 0.65, PITCH_HALF_W - 0.65);
    p.z = clamp(p.z, -PITCH_HALF_L + 0.65, PITCH_HALF_L - 0.65);

    // Rotate facing smoothly toward aim or movement
    const hspeed = Math.hypot(p.vx, p.vz);
    if ((p.isCharging || p.volleyBufferTimer > 0) && Math.hypot(p.aimX, p.aimZ) > 0.01) {
      const len = Math.hypot(p.aimX, p.aimZ);
      p.facingX = p.aimX / len;
      p.facingZ = p.aimZ / len;
    } else if (hspeed > 0.6 && p.stunTimer <= 0) {
      p.facingX = p.vx / hspeed;
      p.facingZ = p.vz / hspeed;
    } else if (
      this.mode === 'free_roam' &&
      p.controlledBy === null &&
      p.stunTimer <= 0 &&
      this.hasHumanOnTeam(p.team)
    ) {
      // Uncontrolled teammates track the ball in Free Roam so they look ready to catch passes
      const bx = this.ball.x - p.x;
      const bz = this.ball.z - p.z;
      const bd = Math.hypot(bx, bz);
      if (bd > 0.5) {
        p.facingX = bx / bd;
        p.facingZ = bz / bd;
      }
    }
    const targetYaw = Math.atan2(-p.facingX, -p.facingZ);
    p.yaw = lerpAngle(p.yaw, targetYaw, Math.min(1, (p.isCharging ? 22.0 : stats.turnSpeed) * dt));

    // Attempt loose-ball pickup (including catching passes by teammates in Free Roam!)
    const freeRoamTeammateCatch =
      this.mode === 'free_roam' &&
      p.controlledBy === null &&
      this.ball.lastTouchTeam === p.team &&
      this.hasHumanOnTeam(p.team);
    const throwerLocked = this.throwerLockTimer > 0 && p.id === this.lastThrowerId;
    const canPick =
      (p.controlledBy !== null ||
        freeRoamTeammateCatch ||
        (this.mode === 'match' && this.kickoffPause <= 0 && !this.matchOver)) &&
      !throwerLocked &&
      p.stunTimer <= 0 &&
      p.tackleTimer <= 0 &&
      p.tackleRecoverTimer <= 0 &&
      this.ball.carrierId < 0 &&
      this.ball.pickupLockTimer <= 0;

    if (canPick) {
      const flatDist = Math.hypot(p.x - this.ball.x, p.z - this.ball.z);
      const volleyPrimed =
        p.controlledBy !== null &&
        (p.volleyBufferTimer > 0 || (p.volleyStance && Boolean(humanInput?.primaryHeld)));
      const catchR = volleyPrimed
        ? 1.62
        : freeRoamTeammateCatch
          ? 1.55
          : p.role === 'keeper'
            ? 1.48
            : PICKUP_RADIUS;
      const maxH = volleyPrimed ? 3.0 : freeRoamTeammateCatch || p.role === 'keeper' ? 2.4 : 1.9;
      if (flatDist < catchR && this.ball.y < maxH) {
        if (volleyPrimed) {
          this.executeVolley(p);
          return;
        }
        const prevThrowerId = this.lastThrowerId;
        this.ball.carrierId = p.id;
        this.ball.vx = 0;
        this.ball.vy = 0;
        this.ball.vz = 0;
        this.ball.lastTouchTeam = p.team;
        this.lastThrowerId = -1;
        this.throwerLockTimer = 0;
        this.clearAftertouch();
        this.ball.aftertouchSpin = 0;
        this.ball.aftertouchLoft = 0;
        p.pickupGraceTimer = 0.28;
        p.aiHoldTimer = p.role === 'keeper' ? 0.45 : randRange(0.95, 1.65);
        p.aiShotChargeTimer = 0;
        p.volleyStance = false;
        p.volleyBufferTimer = 0;
        p.volleyHoldTime = 0;

        // In Free Roam, immediately switch control to the teammate who caught your pass!
        if (freeRoamTeammateCatch) {
          let targetHuman: HumanSession | null = null;
          for (const h of this.humans.values()) {
            if (h.team !== p.team) continue;
            if (h.activePlayerId === prevThrowerId) {
              targetHuman = h;
              break;
            }
            if (!targetHuman) targetHuman = h;
          }
          if (targetHuman) {
            targetHuman.activePlayerId = p.id;
            targetHuman.autoSwitchCooldown = 0.25;
            this.syncHumanAssignments();
          }
        }
      }
    }
  }

  private resolvePlayerSeparations(): void {
    const minD = 0.88;
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d < minD && d > 0.0001) {
          const push = (minD - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;
        }
      }
    }
  }

  /** True when a loose ball is close or flying into player p's path (eligible for smart volley buffer) */
  private isBallIncomingForVolley(p: PlayerState): boolean {
    if (this.ball.carrierId >= 0 || this.ball.pickupLockTimer > 0) return false;
    if (this.throwerLockTimer > 0 && this.lastThrowerId === p.id) return false;
    const dx = p.x - this.ball.x;
    const dz = p.z - this.ball.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.5 && this.ball.y < 3.6) return true;
    const hSpd = Math.hypot(this.ball.vx, this.ball.vz);
    if (hSpd < 3.0 || dist > 11.5) return false;
    const bnx = this.ball.vx / hSpd;
    const bnz = this.ball.vz / hSpd;
    const along = dx * bnx + dz * bnz;
    if (along <= 0) return false;
    const tClosest = along / hSpd;
    if (tClosest > 0.65) return false;
    const cx = this.ball.x + this.ball.vx * tClosest - p.x;
    const cz = this.ball.z + this.ball.vz * tClosest - p.z;
    return Math.hypot(cx, cz) < 2.6;
  }

  private processHumanInput(
    p: PlayerState,
    dt: number,
    inp: HumanInput,
  ): { x: number; z: number } {
    const stats = ARCHETYPE_STATS[p.archetype];
    const hasBall = this.ball.carrierId === p.id;
    let mx = inp.moveX;
    let mz = inp.moveZ;
    const mlen = Math.hypot(mx, mz);
    if (mlen > 1) {
      mx /= mlen;
      mz /= mlen;
    }

    if (hasBall) {
      p.volleyStance = false;
      p.volleyBufferTimer = 0;
      p.volleyHoldTime = 0;
      if (inp.primaryHeld) {
        if (!p.isCharging) {
          p.isCharging = true;
          p.chargeRatio = 0;
          if (mlen > 0.25) {
            const ml = Math.hypot(mx, mz);
            p.aimX = mx / ml;
            p.aimZ = mz / ml;
          } else {
            p.aimX = p.facingX;
            p.aimZ = p.facingZ;
          }
        }
        p.chargeRatio = Math.min(1, p.chargeRatio + dt / stats.shotChargeTime);

        // Same controls as normal running, just slowed (TUNING.chargeMoveScale); aim follows movement or cursor
        updateChargeAim(p, dt, inp, mx, mz);
        return { x: mx, z: mz };
      } else if (p.isCharging) {
        this.releaseThrow(p, p.aimX, p.aimZ);
      }
    } else {
      // Volley Stance: either Left Trigger / Q gimmick override OR smart auto-detection on incoming loose balls
      const wantsOverride = Boolean(inp.volleyModHeld);
      const smartIncoming = TUNING.volleySmartAuto && this.isBallIncomingForVolley(p);
      const volleyMode = wantsOverride || smartIncoming || p.volleyBufferTimer > 0;

      if (volleyMode) {
        if (inp.primaryJustPressed) {
          p.volleyBufferTimer = 0.40;
          p.volleyHoldTime = 0;
          p.chargeRatio = 0;
          if (mlen > 0.25) {
            p.aimX = mx / mlen;
            p.aimZ = mz / mlen;
          } else {
            p.aimX = p.facingX;
            p.aimZ = p.facingZ;
          }
        }

        if (inp.primaryHeld && (wantsOverride || smartIncoming || p.isCharging || p.volleyBufferTimer > 0)) {
          p.isCharging = true;
          p.volleyBufferTimer = Math.max(p.volleyBufferTimer, 0.34);
          p.volleyHoldTime += dt;
          p.chargeRatio = Math.min(1, p.chargeRatio + dt / stats.shotChargeTime);
          updateChargeAim(p, dt, inp, mx, mz);
        } else {
          p.isCharging = false;
          if (p.volleyBufferTimer > 0) {
            p.volleyBufferTimer = Math.max(0, p.volleyBufferTimer - dt);
            p.volleyHoldTime += dt;
            if (mlen > 0.25) updateChargeAim(p, dt, inp, mx, mz);
            if (p.volleyBufferTimer <= 0) {
              p.chargeRatio = 0;
              p.volleyHoldTime = 0;
            }
          } else {
            p.chargeRatio = 0;
            p.volleyHoldTime = 0;
          }
        }

        p.volleyStance = wantsOverride || p.isCharging || p.volleyBufferTimer > 0;
      } else {
        p.volleyStance = false;
        p.volleyBufferTimer = 0;
        p.volleyHoldTime = 0;
        p.isCharging = false;
        p.chargeRatio = 0;
        if (inp.primaryJustPressed && p.tackleCooldown <= 0) {
          const dx = mlen > 0.2 ? mx / mlen : p.facingX;
          const dz = mlen > 0.2 ? mz / mlen : p.facingZ;
          this.startTackle(p, dx, dz);
        }
      }
    }

    return { x: mx, z: mz };
  }

  /** Instant one-touch pass or powered/perfect/air volley triggered on loose-ball arrival! */
  private executeVolley(p: PlayerState): void {
    const stats = ARCHETYPE_STATS[p.archetype];
    const dirLen = Math.hypot(p.aimX, p.aimZ);
    let tx = dirLen > 0.1 ? p.aimX / dirLen : p.facingX;
    let tz = dirLen > 0.1 ? p.aimZ / dirLen : p.facingZ;

    const rawCharge = p.chargeRatio;
    const isAir = this.ball.y >= 0.72;
    const isPerfect = p.volleyHoldTime <= 0.18;

    // Reset volley state cleanly
    p.isCharging = false;
    p.volleyStance = false;
    p.volleyBufferTimer = 0;
    p.volleyHoldTime = 0;
    p.chargeRatio = 0;
    p.throwAnimTimer = 0.34;
    p.facingX = tx;
    p.facingZ = tz;
    p.yaw = Math.atan2(-tx, -tz);

    // Quick-tap buffered volley near a teammate -> lightning-fast ONE-TOUCH PASS!
    let oneTouchMate: PlayerState | null = null;
    if (rawCharge < QUICK_PASS_CHARGE_THRESHOLD) {
      oneTouchMate = findQuickPassTarget(this.players, p, tx, tz);
    }

    if (oneTouchMate) {
      const dx = oneTouchMate.x - p.x;
      const dz = oneTouchMate.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      tx = dx / d;
      tz = dz / d;

      const passSpd = lerp(stats.throwMinSpeed, stats.throwMaxSpeed, 0.28) * 1.15;
      this.ball.carrierId = -1;
      this.ball.x = p.x + tx * 0.78;
      this.ball.y = Math.max(0.85, Math.min(1.6, this.ball.y));
      this.ball.z = p.z + tz * 0.78;
      this.ball.vx = tx * passSpd;
      this.ball.vy = 2.0;
      this.ball.vz = tz * passSpd;
      this.ball.lastTouchTeam = p.team;
      this.ball.pickupLockTimer = 0.04;
      this.lastThrowerId = p.id;
      this.throwerLockTimer = 0.28;
      this.clearAftertouch();
      this.ball.aftertouchSpin = 0;
      this.ball.aftertouchLoft = 0;

      // Switch human mid-flight to next receiver so they can chain tiki-taka one-touches!
      if (p.controlledBy && oneTouchMate.controlledBy === null) {
        const h = this.humans.get(p.controlledBy);
        if (h) {
          h.activePlayerId = oneTouchMate.id;
          h.autoSwitchCooldown = 0.25;
          this.syncHumanAssignments();
        }
      }

      this.pendingEvents.push({
        type: 'volley',
        team: p.team,
        x: p.x,
        y: this.ball.y,
        z: p.z,
        heavy: false,
        text: 'ONE-TOUCH!',
        color: '#4ef6c8',
      });
      return;
    }

    // Power / Perfect / Air Volley Strike!
    const effCharge = Math.max(rawCharge, isPerfect || isAir ? 0.78 : 0.48);
    if (stats.shotSpreadDeg > 0.1) {
      const effDeg = stats.shotSpreadDeg * (isPerfect ? 0.25 : 0.45);
      const jitter = (randRange(-effDeg, effDeg) * Math.PI) / 180;
      const c = Math.cos(jitter);
      const s = Math.sin(jitter);
      const rx = tx * c - tz * s;
      const rz = tx * s + tz * c;
      tx = rx;
      tz = rz;
    }

    const boost = isPerfect || isAir ? TUNING.volleySpeedBoost * 1.08 : TUNING.volleySpeedBoost;
    const spd = lerp(stats.throwMinSpeed, stats.throwMaxSpeed, effCharge) * boost;
    const loft = isAir ? 1.5 : lerp(2.0, 3.1, effCharge);

    this.ball.carrierId = -1;
    this.ball.x = p.x + tx * 0.82;
    this.ball.y = Math.max(0.85, Math.min(2.1, this.ball.y));
    this.ball.z = p.z + tz * 0.82;
    this.ball.vx = tx * spd;
    this.ball.vy = loft;
    this.ball.vz = tz * spd;
    this.ball.lastTouchTeam = p.team;
    this.ball.pickupLockTimer = 0.04;
    this.lastThrowerId = p.id;
    this.throwerLockTimer = 0.28;

    // Boosted post-volley aftertouch so you can whip curved thunderbolts into the corner!
    if (p.controlledBy !== null) {
      const power = lerp(0.75, 1.15, effCharge);
      this.aftertouchClientId = p.controlledBy;
      this.aftertouchMaxTime = lerp(0.68, 1.12, effCharge) * TUNING.aftertouchWindow;
      this.ball.aftertouchTimer = this.aftertouchMaxTime;
      this.aftertouchCurveRate = stats.aftertouchCurve * power * 1.28 * TUNING.curveStrength;
      this.aftertouchPower = power;
      this.aftertouchChipped = false;
      this.ball.aftertouchSpin = 0;
      this.ball.aftertouchLoft = 0;
    }

    const label =
      isAir && isPerfect
        ? 'PERFECT AIR VOLLEY!'
        : isAir
          ? 'AIR VOLLEY!'
          : isPerfect
            ? 'PERFECT VOLLEY!'
            : 'POWER VOLLEY!';
    this.pendingEvents.push({
      type: 'volley',
      team: p.team,
      x: p.x,
      y: this.ball.y,
      z: p.z,
      heavy: isPerfect || isAir || rawCharge >= 0.75,
      text: label,
      color: isPerfect || isAir ? '#ffe44d' : '#59f2ff',
    });
  }

  private releaseThrow(p: PlayerState, dirX: number, dirZ: number): void {
    const stats = ARCHETYPE_STATS[p.archetype];
    p.isCharging = false;
    let len = Math.hypot(dirX, dirZ);
    let tx = len > 0.1 ? dirX / len : p.facingX;
    let tz = len > 0.1 ? dirZ / len : p.facingZ;

    // Quick tap pass assist (<35% charge snaps toward open teammate in cone!)
    const charge = p.chargeRatio;
    let usedAutoPass = false;
    let autoPassMate: PlayerState | null = null;
    if (charge < QUICK_PASS_CHARGE_THRESHOLD) {
      const bestMate = findQuickPassTarget(this.players, p, tx, tz);
      if (bestMate) {
        const dx = bestMate.x - p.x;
        const dz = bestMate.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        tx = dx / d;
        tz = dz / d;
        usedAutoPass = true;
        autoPassMate = bestMate;
      }
    }

    // Apply archetype accuracy spread on charged shots (quick tap passes stay crisp!)
    if (charge >= QUICK_PASS_CHARGE_THRESHOLD && stats.shotSpreadDeg > 0.1) {
      const effDeg = lerp(stats.shotSpreadDeg, stats.shotSpreadDeg * 0.72, charge);
      const jitter = (randRange(-effDeg, effDeg) * Math.PI) / 180;
      const c = Math.cos(jitter);
      const s = Math.sin(jitter);
      const rx = tx * c - tz * s;
      const rz = tx * s + tz * c;
      tx = rx;
      tz = rz;
    }

    const spd = lerp(stats.throwMinSpeed, stats.throwMaxSpeed, charge);
    const loft = lerp(2.2, 3.6, charge);

    this.ball.carrierId = -1;
    this.ball.x = p.x + tx * 0.75;
    this.ball.y = 1.25;
    this.ball.z = p.z + tz * 0.75;
    this.ball.vx = tx * spd;
    this.ball.vy = loft;
    this.ball.vz = tz * spd;
    this.ball.lastTouchTeam = p.team;
    this.ball.pickupLockTimer = 0.04;
    this.lastThrowerId = p.id;
    this.throwerLockTimer = 0.28;

    // Enable post-throw Aftertouch on human shots & long/manual passes!
    // Quick auto-locked short passes stay crisp; charged shots & long passes can bend, dip, or loft in flight.
    if (p.controlledBy !== null && (charge >= QUICK_PASS_CHARGE_THRESHOLD || !usedAutoPass)) {
      const power = lerp(0.55, 1.0, clamp((charge - 0.15) / 0.85, 0, 1));
      this.aftertouchClientId = p.controlledBy;
      this.aftertouchMaxTime = lerp(0.55, 0.98, charge) * TUNING.aftertouchWindow;
      this.ball.aftertouchTimer = this.aftertouchMaxTime;
      this.aftertouchCurveRate = stats.aftertouchCurve * power * TUNING.curveStrength;
      this.aftertouchPower = power;
      this.aftertouchChipped = false;
      this.ball.aftertouchSpin = 0;
      this.ball.aftertouchLoft = 0;
    } else {
      this.clearAftertouch();
      this.ball.aftertouchSpin = 0;
      this.ball.aftertouchLoft = 0;
      // On a crisp quick pass (<35%, no aftertouch), switch control mid-flight to the target teammate
      // so even in 1P Solo / Free Roam you can immediately buffer a One-Touch Pass or Volley before it arrives!
      if (usedAutoPass && autoPassMate && p.controlledBy && autoPassMate.controlledBy === null) {
        const h = this.humans.get(p.controlledBy);
        if (h) {
          h.activePlayerId = autoPassMate.id;
          h.autoSwitchCooldown = 0.25;
          this.syncHumanAssignments();
        }
      }
    }

    p.chargeRatio = 0;
    p.throwAnimTimer = 0.32;
    this.pendingEvents.push({ type: 'throw', team: p.team, x: p.x, z: p.z });
  }

  private startTackle(p: PlayerState, dirX: number, dirZ: number): void {
    const stats = ARCHETYPE_STATS[p.archetype];
    const len = Math.hypot(dirX, dirZ);
    p.tackleDirX = len > 0.1 ? dirX / len : p.facingX;
    p.tackleDirZ = len > 0.1 ? dirZ / len : p.facingZ;
    p.facingX = p.tackleDirX;
    p.facingZ = p.tackleDirZ;
    p.yaw = Math.atan2(-p.facingX, -p.facingZ);
    p.tackleTimer = stats.diveDuration;
    p.tackleCooldown = TACKLE_COOLDOWN;
    p.tackleHitDone = false;
    p.tackleWhiffed = false;
  }

  private checkTackleHits(attacker: PlayerState): void {
    if (attacker.tackleHitDone) return;
    const stats = ARCHETYPE_STATS[attacker.archetype];
    for (const other of this.players) {
      if (other.id === attacker.id || other.team === attacker.team) continue;
      if (other.stunTimer > 0 || other.pickupGraceTimer > 0) continue;
      const d = Math.hypot(attacker.x - other.x, attacker.z - other.z);
      if (d < stats.diveHitRadius) {
        attacker.tackleHitDone = true;
        attacker.tackleTimer = 0;
        attacker.tackleWhiffed = false;
        attacker.tackleRecoverTimer = TACKLE_HIT_RECOVER;
        attacker.vx = attacker.tackleDirX * 4.2;
        attacker.vz = attacker.tackleDirZ * 4.2;

        const dislodged = this.ball.carrierId === other.id;
        const isBrawler = attacker.archetype === 'brawler';
        const oStats = ARCHETYPE_STATS[other.archetype];
        const heavy = dislodged || isBrawler;
        const rawStun = (heavy ? stats.tackleStunBase * 1.18 : stats.tackleStunBase) * oStats.tackleResistance;
        other.stunTimer = clamp(rawStun, 0.45, 1.85);
        other.stunHeavy = heavy || rawStun >= 1.05;
        other.isCharging = false;
        other.chargeRatio = 0;
        other.tackleTimer = 0;
        other.hitFlash = 1.0;
        const kb = stats.tackleKnockback * lerp(1.0, oStats.tackleResistance, 0.65);
        other.vx = attacker.tackleDirX * kb;
        other.vz = attacker.tackleDirZ * kb;

        if (dislodged) {
          const popSpd = isBrawler ? 11.2 : 7.2;
          const px = attacker.tackleDirX + randRange(-0.4, 0.4);
          const pz = attacker.tackleDirZ + randRange(-0.4, 0.4);
          const pl = Math.hypot(px, pz) || 1;
          this.ball.carrierId = -1;
          this.ball.x = other.x;
          this.ball.y = 1.2;
          this.ball.z = other.z;
          this.ball.vx = (px / pl) * popSpd;
          this.ball.vy = 4.5;
          this.ball.vz = (pz / pl) * popSpd;
          this.ball.pickupLockTimer = 0.35;
        }

        this.pendingEvents.push({
          type: 'tackle',
          team: attacker.team,
          x: (attacker.x + other.x) * 0.5,
          y: 1.05,
          z: (attacker.z + other.z) * 0.5,
          dirX: attacker.tackleDirX,
          dirZ: attacker.tackleDirZ,
          heavy: isBrawler,
          dislodged,
          text: dislodged || this.mode === 'free_roam' ? (isBrawler ? 'CRUSHING HIT!' : 'TAKEDOWN!') : undefined,
          color: isBrawler ? '#ff7a24' : '#f2b838',
        });
        return;
      }
    }
  }

  private processAI(p: PlayerState, dt: number): { x: number; z: number } {
    const stats = ARCHETYPE_STATS[p.archetype];
    p.aiThinkTimer -= dt;
    if (p.aiHoldTimer > 0) p.aiHoldTimer = Math.max(0, p.aiHoldTimer - dt);

    const attackGoalZ = p.team === 0 ? -PITCH_HALF_L : PITCH_HALF_L;
    const defendGoalZ = p.team === 0 ? PITCH_HALF_L : -PITCH_HALF_L;
    const hasBall = this.ball.carrierId === p.id;

    // CASE 0: Telegraphed AI Shot Charge
    if (p.aiShotChargeTimer > 0) {
      if (!hasBall) {
        p.aiShotChargeTimer = 0;
        p.isCharging = false;
        p.chargeRatio = 0;
      } else {
        p.isCharging = true;
        p.aimX = p.aiShotDirX;
        p.aimZ = p.aiShotDirZ;
        p.chargeRatio = Math.min(1, p.chargeRatio + dt / stats.shotChargeTime);
        p.aiShotChargeTimer -= dt;
        if (p.aiShotChargeTimer <= 0) {
          this.releaseThrow(p, p.aiShotDirX, p.aiShotDirZ);
          p.aiThinkTimer = randRange(0.7, 1.1);
        }
        return { x: p.aiShotDirX * 0.25, z: p.aiShotDirZ * 0.25 };
      }
    }

    // CASE 1: AI HAS THE BALL
    if (hasBall) {
      p.isCharging = false;
      const gx = 0 - p.x;
      const gz = attackGoalZ - p.z;
      const distGoal = Math.hypot(gx, gz);
      const fwdX = distGoal > 0.1 ? gx / distGoal : p.facingX;
      const fwdZ = distGoal > 0.1 ? gz / distGoal : p.facingZ;

      // 1A. Keeper outlets up-field
      if (p.role === 'keeper') {
        if (p.aiHoldTimer <= 0) {
          const outlet = this.findBestPassTarget(p, attackGoalZ, true);
          if (outlet) {
            const lx = outlet.x + outlet.vx * 0.25 - p.x;
            const lz = outlet.z + outlet.vz * 0.25 - p.z;
            const ll = Math.hypot(lx, lz) || 1;
            p.chargeRatio = 0.48;
            this.releaseThrow(p, lx / ll, lz / ll);
            this.teamPassCooldown[p.team] = 1.6;
            p.aiThinkTimer = 0.8;
            return { x: 0, z: 0 };
          }
          const cx = randRange(-0.35, 0.35);
          const cz = p.team === 0 ? -1 : 1;
          const cl = Math.hypot(cx, cz);
          p.chargeRatio = 0.65;
          this.releaseThrow(p, cx / cl, cz / cl);
          p.aiThinkTimer = 0.8;
          return { x: 0, z: 0 };
        }
        return { x: fwdX * 0.45, z: fwdZ * 0.45 };
      }

      // Measure frontal pressure & lateral evasion
      let frontalThreat = 999;
      let evadeX = 0;
      let evadeZ = 0;
      for (const other of this.players) {
        if (other.team !== p.team && other.stunTimer <= 0) {
          const ox = other.x - p.x;
          const oz = other.z - p.z;
          const od = Math.hypot(ox, oz);
          if (od < 6.0 && od > 0.01) {
            const nx = ox / od;
            const nz = oz / od;
            if (nx * fwdX + nz * fwdZ > 0.25 && od < frontalThreat) {
              frontalThreat = od;
            }
            const str = (p.archetype === 'striker' ? 1.35 : 0.7) * clamp(1 - od / 6.0, 0, 1);
            const side = fwdX * oz - fwdZ * ox > 0 ? -1 : 1;
            const px = -fwdZ * side;
            const pz = fwdX * side;
            evadeX += (px * 0.85 - nx * 0.35) * str;
            evadeZ += (pz * 0.85 - nz * 0.35) * str;
          }
        }
      }

      // 1B. Telegraphed charged shot in scoring range
      if (distGoal < 14.2 && p.aiHoldTimer <= 0.35 && p.aiThinkTimer <= 0) {
        const aimX = this.pickOpenGoalX(p, attackGoalZ);
        const sx = aimX - p.x;
        const sz = attackGoalZ - p.z;
        const sl = Math.hypot(sx, sz) || 1;
        p.aiShotDirX = sx / sl;
        p.aiShotDirZ = sz / sl;
        p.aiShotChargeTimer = randRange(0.28, 0.44);
        p.chargeRatio = 0.22;
        p.isCharging = true;
        p.aimX = p.aiShotDirX;
        p.aimZ = p.aiShotDirZ;
        return { x: 0, z: 0 };
      }

      // 1C. Purposeful passing ONLY after dribble hold & shared team pass cooldown
      const canPass = p.aiHoldTimer <= 0 && this.teamPassCooldown[p.team] <= 0 && p.aiThinkTimer <= 0;
      if (canPass) {
        const underHard = frontalThreat < 3.4;
        const mate = this.findBestPassTarget(p, attackGoalZ, underHard);
        if (mate && (underHard || Math.random() < dt * 0.85)) {
          const lx = mate.x + mate.vx * 0.22 - p.x;
          const lz = mate.z + mate.vz * 0.22 - p.z;
          const ld = Math.hypot(lx, lz);
          if (ld > 3.5) {
            p.chargeRatio = clamp((ld - 4.0) / 18.0, 0.25, 0.55);
            this.releaseThrow(p, lx / ld, lz / ld);
            this.teamPassCooldown[p.team] = 1.9;
            p.aiThinkTimer = 0.75;
            return { x: 0, z: 0 };
          }
        }
      }

      // 1D. Drive toward goal while weaving around defenders & domes
      const dx = fwdX * 1.35 + evadeX;
      const dz = fwdZ * 1.35 + evadeZ;
      const dl = Math.hypot(dx, dz) || 1;
      return this.steerAroundObstacles(p, dx / dl, dz / dl, dt);
    }

    // CASE 2: DEDICATED KEEPER AI
    if (p.role === 'keeper') {
      const creaseZ = defendGoalZ + (defendGoalZ > 0 ? -2.4 : 2.4);
      const ballInBox = Math.abs(this.ball.z - defendGoalZ) < 6.8 && Math.abs(this.ball.x) < 5.2;

      if (this.ball.carrierId < 0 && ballInBox) {
        const dx = this.ball.x - p.x;
        const dz = this.ball.z - p.z;
        const d = Math.hypot(dx, dz);
        return d > 0.2 ? this.steerAroundObstacles(p, dx / d, dz / d, dt) : { x: 0, z: 0 };
      }

      // If an opposing carrier marches right into the keeper's box, rush and tackle them!
      const oppCarrier = this.ball.carrierId >= 0 ? this.players[this.ball.carrierId] : null;
      if (oppCarrier && oppCarrier.team !== p.team && ballInBox) {
        const kx = oppCarrier.x - p.x;
        const kz = oppCarrier.z - p.z;
        const kd = Math.hypot(kx, kz);
        if (kd < 3.4 && oppCarrier.pickupGraceTimer <= 0.08 && p.tackleCooldown <= 0 && kd > 0.2) {
          this.startTackle(p, kx / kd, kz / kd);
          return { x: 0, z: 0 };
        }
        return kd > 0.25 ? this.steerAroundObstacles(p, kx / kd, kz / kd, dt) : { x: 0, z: 0 };
      }

      let targetX = clamp(this.ball.x * 0.72, -GOAL_HALF_W + 0.55, GOAL_HALF_W - 0.55);
      const bvz = this.ball.vz;
      const movingToward = (defendGoalZ > 0 && bvz > 5.0) || (defendGoalZ < 0 && bvz < -5.0);
      if (this.ball.carrierId < 0 && movingToward && Math.abs(bvz) > 0.5) {
        const tHit = (creaseZ - this.ball.z) / bvz;
        if (tHit > 0 && tHit < 1.2) {
          targetX = clamp(this.ball.x + this.ball.vx * tHit, -GOAL_HALF_W + 0.35, GOAL_HALF_W - 0.35);
          const dxHit = targetX - p.x;
          if (Math.abs(dxHit) > 1.25 && Math.abs(dxHit) < 3.6 && tHit < 0.45 && p.tackleCooldown <= 0) {
            this.startTackle(p, Math.sign(dxHit), 0);
          }
        }
      }

      const gx = targetX - p.x;
      const gz = creaseZ - p.z;
      const gd = Math.hypot(gx, gz);
      return gd > 0.35 ? { x: gx / gd, z: gz / gd } : { x: 0, z: 0 };
    }

    // CASE 3: FIELD CHASER & OPPORTUNISTIC CLOSE-RANGE TACKLES
    const amClosest = this.isClosestFieldTeammateToBall(p);
    const carrier = this.ball.carrierId >= 0 ? this.players[this.ball.carrierId] : null;
    const oppHasBall = carrier !== null && carrier.team !== p.team;

    if (oppHasBall && carrier) {
      const cx = carrier.x - p.x;
      const cz = carrier.z - p.z;
      const distC = Math.hypot(cx, cz);
      const diveRange = p.archetype === 'brawler' ? 4.4 : 3.6;
      const eligibleRange = amClosest ? diveRange : 2.3;
      if (
        distC < eligibleRange &&
        carrier.pickupGraceTimer <= 0.1 &&
        p.tackleCooldown <= 0 &&
        p.aiThinkTimer <= 0 &&
        (distC < 1.9 || !this.isBlockedByDome(p.x, p.z, carrier.x, carrier.z, 0.5))
      ) {
        // Lead slightly on moving carriers; aim straight at body when point-blank
        const leadT = distC < 1.8 ? 0.04 : 0.15;
        const lx = carrier.x + carrier.vx * leadT - p.x;
        const lz = carrier.z + carrier.vz * leadT - p.z;
        const ll = Math.hypot(lx, lz);
        if (ll > 0.1) {
          this.startTackle(p, lx / ll, lz / ll);
          p.aiThinkTimer = p.archetype === 'brawler' ? randRange(0.55, 0.95) : randRange(0.85, 1.35);
          return { x: 0, z: 0 };
        }
      }
    }

    if (amClosest && (carrier === null || oppHasBall)) {
      const dx = (carrier ? carrier.x : this.ball.x) - p.x;
      const dz = (carrier ? carrier.z : this.ball.z) - p.z;
      const distB = Math.hypot(dx, dz);
      return distB > 0.25 ? this.steerAroundObstacles(p, dx / distB, dz / distB, dt) : { x: 0, z: 0 };
    }

    // CASE 4: 3-LANE ATTACKING TRIANGLE / DEFENSIVE SHAPE
    let tx = p.homeX;
    let tz = p.homeZ;
    const ourTeamHas = carrier !== null && carrier.team === p.team;
    const pushDir = p.team === 0 ? -1 : 1;

    if (ourTeamHas) {
      const attackZ = clamp(this.ball.z + pushDir * 9.0, -PITCH_HALF_L + 4.8, PITCH_HALF_L - 4.8);
      if (p.role === 'left_wing') {
        tx = -8.4;
        tz = attackZ;
      } else if (p.role === 'right_wing') {
        tx = 8.4;
        tz = attackZ;
      } else {
        tx = this.ball.x > 0 ? -4.2 : 4.2;
        tz = clamp(this.ball.z + pushDir * 6.0, -PITCH_HALF_L + 6.0, PITCH_HALF_L - 6.0);
      }
    } else {
      const defZ = clamp(lerp(this.ball.z, defendGoalZ, 0.35), -PITCH_HALF_L + 5.5, PITCH_HALF_L - 5.5);
      if (p.role === 'left_wing') {
        tx = clamp(this.ball.x - 6.5, -10.5, -3.5);
        tz = defZ;
      } else if (p.role === 'right_wing') {
        tx = clamp(this.ball.x + 6.5, 3.5, 10.5);
        tz = defZ;
      } else {
        tx = clamp(this.ball.x * 0.45, -5.0, 5.0);
        tz = lerp(this.ball.z, defendGoalZ, 0.45);
      }
    }

    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    return d > 1.1 ? this.steerAroundObstacles(p, dx / d, dz / d, dt) : { x: 0, z: 0 };
  }

  private steerAroundObstacles(
    p: PlayerState,
    dirX: number,
    dirZ: number,
    dt: number,
  ): { x: number; z: number } {
    const moved = Math.hypot(p.x - p.aiLastX, p.z - p.aiLastZ);
    p.aiLastX = p.x;
    p.aiLastZ = p.z;
    if (moved < 0.03) {
      p.aiStuckTimer += dt;
      if (p.aiStuckTimer > 0.35) {
        p.aiDetourSide = -p.aiDetourSide;
        p.aiStuckTimer = 0;
      }
    } else {
      p.aiStuckTimer = Math.max(0, p.aiStuckTimer - dt * 2.0);
    }

    let sx = dirX;
    let sz = dirZ;

    for (const dome of BOUNCE_DOMES) {
      const avoidR = dome.radius + 1.15;
      const tcx = dome.x - p.x;
      const tcz = dome.z - p.z;
      const dist = Math.hypot(tcx, tcz);
      if (dist < avoidR + 3.2 && dist > 0.001) {
        const fproj = tcx * dirX + tcz * dirZ;
        if (fproj > -0.4) {
          const pdist = Math.abs(tcx * -dirZ + tcz * dirX);
          if (pdist < avoidR) {
            const cross = dirX * tcz - dirZ * tcx;
            let side = cross > 0 ? -1 : 1;
            if (Math.abs(cross) < 0.25) {
              side = (p.x > 0 ? -1 : 1) * p.aiDetourSide;
            }
            const tanX = -dirZ * side;
            const tanZ = dirX * side;
            const awayX = -tcx / dist;
            const awayZ = -tcz / dist;
            const urg = clamp(1 - (dist - avoidR) / 3.2, 0.25, 1.0);
            const avX = tanX * 1.45 + awayX * 0.85;
            const avZ = tanZ * 1.45 + awayZ * 0.85;
            const avL = Math.hypot(avX, avZ) || 1;
            sx += (avX / avL) * urg * 2.6;
            sz += (avZ / avL) * urg * 2.6;
          }
        }
      }
    }

    for (const other of this.players) {
      if (other.id === p.id || other.id === this.ball.carrierId) continue;
      const tox = other.x - p.x;
      const toz = other.z - p.z;
      const od = Math.hypot(tox, toz);
      if (od < 2.2 && od > 0.001) {
        const fproj = tox * dirX + toz * dirZ;
        if (fproj > 0) {
          const pdist = Math.abs(tox * -dirZ + toz * dirX);
          if (pdist < 1.15) {
            const side = dirX * toz - dirZ * tox > 0 ? -1 : 1;
            const tanX = -dirZ * side;
            const tanZ = dirX * side;
            const awayX = -tox / od;
            const awayZ = -toz / od;
            const u = clamp(1 - od / 2.2, 0.15, 1.0);
            sx += (tanX + awayX * 0.6) * u * 1.6;
            sz += (tanZ + awayZ * 0.6) * u * 1.6;
          }
        }
      }
    }

    const sl = Math.hypot(sx, sz);
    return sl > 0.001 ? { x: sx / sl, z: sz / sl } : { x: dirX, z: dirZ };
  }

  private findBestPassTarget(
    p: PlayerState,
    attackGoalZ: number,
    underPressure: boolean,
  ): PlayerState | null {
    let best: PlayerState | null = null;
    let bestScore = -Infinity;
    const myGoalDist = Math.abs(attackGoalZ - p.z);

    for (const mate of this.players) {
      if (mate.id === p.id || mate.team !== p.team || mate.stunTimer > 0 || mate.role === 'keeper') {
        continue;
      }
      const dist = Math.hypot(p.x - mate.x, p.z - mate.z);
      if (dist < 4.5 || dist > 23.0) continue;
      if (this.isBlockedByDome(p.x, p.z, mate.x, mate.z, 0.55)) continue;
      const progress = myGoalDist - Math.abs(attackGoalZ - mate.z);
      if (!underPressure && progress < 4.5) continue;
      if (underPressure && progress < -1.5) continue;

      let oppNear = 999;
      for (const opp of this.players) {
        if (opp.team !== p.team && opp.stunTimer <= 0) {
          oppNear = Math.min(oppNear, Math.hypot(mate.x - opp.x, mate.z - opp.z));
        }
      }
      if (oppNear < 2.1) continue;
      const score = progress * 1.4 + Math.min(oppNear, 8.0) * 0.6;
      if (score > bestScore) {
        bestScore = score;
        best = mate;
      }
    }
    return best;
  }

  private pickOpenGoalX(p: PlayerState, attackGoalZ: number): number {
    for (const cx of [-2.4, 0.0, 2.4]) {
      if (!this.isBlockedByDome(p.x, p.z, cx, attackGoalZ, 0.5)) {
        return cx + randRange(-0.45, 0.45);
      }
    }
    return randRange(-GOAL_HALF_W * 0.72, GOAL_HALF_W * 0.72);
  }

  private isBlockedByDome(ax: number, az: number, bx: number, bz: number, pad: number): boolean {
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    if (lenSq < 0.01) return false;
    for (const dome of BOUNCE_DOMES) {
      const t = clamp(((dome.x - ax) * abx + (dome.z - az) * abz) / lenSq, 0, 1);
      const cx = ax + abx * t;
      const cz = az + abz * t;
      if (Math.hypot(cx - dome.x, cz - dome.z) < dome.radius + pad) return true;
    }
    return false;
  }

  private isClosestFieldTeammateToBall(p: PlayerState): boolean {
    const myD2 = (p.x - this.ball.x) ** 2 + (p.z - this.ball.z) ** 2;
    for (const other of this.players) {
      if (
        other.id !== p.id &&
        other.team === p.team &&
        other.role !== 'keeper' &&
        other.stunTimer <= 0 &&
        other.tackleRecoverTimer <= 0
      ) {
        const od2 = (other.x - this.ball.x) ** 2 + (other.z - this.ball.z) ** 2;
        if (od2 < myD2 - 0.5) return false;
      }
    }
    return true;
  }

  private stepBall(dt: number, inputs: Map<string, HumanInput>): void {
    if (this.ball.pickupLockTimer > 0) {
      this.ball.pickupLockTimer = Math.max(0, this.ball.pickupLockTimer - dt);
    }
    if (this.ball.warpCooldown > 0) {
      this.ball.warpCooldown = Math.max(0, this.ball.warpCooldown - dt);
    }

    if (this.ball.carrierId >= 0) {
      const c = this.players[this.ball.carrierId];
      if (c) {
        // Ball rests right by carrier's right hand
        const rx = -c.facingZ;
        const rz = c.facingX;
        this.ball.x = c.x + c.facingX * 0.42 + rx * 0.34;
        this.ball.y = 1.12;
        this.ball.z = c.z + c.facingZ * 0.42 + rz * 0.34;
        this.ball.vx = c.vx;
        this.ball.vy = 0;
        this.ball.vz = c.vz;
        this.clearAftertouch();
        this.ball.aftertouchSpin = 0;
        this.ball.aftertouchLoft = 0;
        return;
      }
      this.ball.carrierId = -1;
    }

    // Post-throw Aftertouch: lateral Magnus banana curve + topspin dip / backspin loft!
    if (this.ball.aftertouchTimer > 0 && this.aftertouchClientId) {
      this.ball.aftertouchTimer = Math.max(0, this.ball.aftertouchTimer - dt);
      const inp = inputs.get(this.aftertouchClientId);
      const hSpd = Math.hypot(this.ball.vx, this.ball.vz);
      if (!inp || hSpd < 4.5 || this.ball.aftertouchTimer <= 0) {
        this.clearAftertouch();
      } else {
        const fwdX = this.ball.vx / hSpd;
        const fwdZ = this.ball.vz / hSpd;
        const rightX = -fwdZ;
        const rightZ = fwdX;
        let ix = inp.moveX;
        let iz = inp.moveZ;
        const ilen = Math.hypot(ix, iz);
        if (ilen > 1) {
          ix /= ilen;
          iz /= ilen;
        }
        const side = clamp(ix * rightX + iz * rightZ, -1, 1);
        const along = clamp(ix * fwdX + iz * fwdZ, -1, 1);
        const timeNorm = this.aftertouchMaxTime > 0 ? this.ball.aftertouchTimer / this.aftertouchMaxTime : 0;
        const fade = 0.35 + 0.65 * timeNorm;

        // Lateral curve rotates horizontal velocity cleanly without robbing shot speed
        if (Math.abs(side) > 0.05) {
          const ang = side * this.aftertouchCurveRate * fade * dt;
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          const nvx = this.ball.vx * c - this.ball.vz * s;
          const nvz = this.ball.vx * s + this.ball.vz * c;
          this.ball.vx = nvx;
          this.ball.vz = nvz;
        }

        // Forward = topspin driven dip; Pull-back = backspin float/chip loft
        if (along > 0.15) {
          this.ball.vy -= along * 11.5 * this.aftertouchPower * fade * dt;
          const boost = 2.2 * along * this.aftertouchPower * fade * dt;
          this.ball.vx += fwdX * boost;
          this.ball.vz += fwdZ * boost;
        } else if (along < -0.15) {
          // Sensible Soccer style chip: pulling back just after release lifts the ball decisively
          // (stronger than gravity, so it really climbs), capped below the crossbar so lobs can still score.
          if (!this.aftertouchChipped) {
            // First frame of pull-back: pop the ball up straight away
            this.aftertouchChipped = true;
            this.ball.vy = Math.max(this.ball.vy, 0) + -along * TUNING.chipKick * this.aftertouchPower * fade;
          }
          if (this.ball.y < TUNING.chipCeiling) {
            this.ball.vy += -along * TUNING.chipLift * this.aftertouchPower * fade * dt;
          } else if (this.ball.vy > 0) {
            this.ball.vy *= 0.6;
          }
          const airBrake = Math.max(0.85, 1 - 0.55 * -along * fade * dt);
          this.ball.vx *= airBrake;
          this.ball.vz *= airBrake;
        }

        this.ball.aftertouchSpin = lerp(this.ball.aftertouchSpin, side * this.aftertouchPower, Math.min(1, dt * 16));
        this.ball.aftertouchLoft = lerp(this.ball.aftertouchLoft, along * this.aftertouchPower, Math.min(1, dt * 14));
      }
    } else {
      this.ball.aftertouchSpin = moveToward(this.ball.aftertouchSpin, 0, dt * 3.8);
      this.ball.aftertouchLoft = moveToward(this.ball.aftertouchLoft, 0, dt * 3.8);
    }

    this.ball.vy -= BALL_GRAVITY * dt;
    this.ball.x += this.ball.vx * dt;
    this.ball.y += this.ball.vy * dt;
    this.ball.z += this.ball.vz * dt;

    if (this.ball.y < BALL_RADIUS) {
      this.ball.y = BALL_RADIUS;
      if (this.ball.vy < -1.8) {
        this.ball.vy = -this.ball.vy * BALL_FLOOR_BOUNCE;
      } else {
        this.ball.vy = 0;
      }
      const drag = Math.pow(BALL_GROUND_DRAG, dt * 60.0);
      this.ball.vx *= drag;
      this.ball.vz *= drag;
    }

    const hw = PITCH_HALF_W - BALL_RADIUS;
    const hl = PITCH_HALF_L - BALL_RADIUS;
    const gw = GOAL_HALF_W - BALL_RADIUS * 0.5;

    // 1. Goal detection
    if (Math.abs(this.ball.x) < gw && this.ball.y < GOAL_HEIGHT) {
      if (this.ball.z < -PITCH_HALF_L - 0.35) {
        this.onGoalScored(0);
        return;
      } else if (this.ball.z > PITCH_HALF_L + 0.35) {
        this.onGoalScored(1);
        return;
      }
    }

    // 2. Midfield Plasma Warp Tunnels
    if (this.ball.warpCooldown <= 0 && Math.abs(this.ball.z) < 1.35 && this.ball.y < 2.2) {
      if (this.ball.x <= -hw + 0.2 && this.ball.vx < -2.0) {
        this.clearAftertouch();
        this.ball.x = hw - 0.65;
        this.ball.vx = -Math.max(Math.abs(this.ball.vx), 19.0);
        this.ball.warpCooldown = 0.6;
        this.pendingEvents.push({
          type: 'warp',
          team: this.ball.lastTouchTeam,
          x: this.ball.x,
          y: this.ball.y,
          z: this.ball.z,
          text: 'WARP TUNNEL!',
          color: '#52d1ff',
        });
        return;
      } else if (this.ball.x >= hw - 0.2 && this.ball.vx > 2.0) {
        this.clearAftertouch();
        this.ball.x = -hw + 0.65;
        this.ball.vx = Math.max(Math.abs(this.ball.vx), 19.0);
        this.ball.warpCooldown = 0.6;
        this.pendingEvents.push({
          type: 'warp',
          team: this.ball.lastTouchTeam,
          x: this.ball.x,
          y: this.ball.y,
          z: this.ball.z,
          text: 'WARP TUNNEL!',
          color: '#52d1ff',
        });
        return;
      }
    }

    // 3. Sidewalls + Wall Stars
    if (this.ball.x < -hw) {
      this.ball.x = -hw;
      this.ball.vx = Math.abs(this.ball.vx) * BALL_WALL_BOUNCE;
      this.clearAftertouch();
      this.checkWallStars(-1);
    } else if (this.ball.x > hw) {
      this.ball.x = hw;
      this.ball.vx = -Math.abs(this.ball.vx) * BALL_WALL_BOUNCE;
      this.clearAftertouch();
      this.checkWallStars(1);
    }

    // 4. Endwalls outside goal mouth
    if (Math.abs(this.ball.x) >= gw || this.ball.y >= GOAL_HEIGHT) {
      if (this.ball.z < -hl) {
        this.ball.z = -hl;
        this.ball.vz = Math.abs(this.ball.vz) * BALL_WALL_BOUNCE;
        this.clearAftertouch();
      } else if (this.ball.z > hl) {
        this.ball.z = hl;
        this.ball.vz = -Math.abs(this.ball.vz) * BALL_WALL_BOUNCE;
        this.clearAftertouch();
      }
    }

    // 5. Corner bevels
    const cornerSum = Math.abs(this.ball.x) + Math.abs(this.ball.z);
    const maxSum = PITCH_HALF_W + PITCH_HALF_L - 2.35;
    if (cornerSum > maxSum) {
      const sx = Math.sign(this.ball.x) || 1;
      const sz = Math.sign(this.ball.z) || 1;
      const invSqrt2 = Math.SQRT1_2;
      const nx = -sx * invSqrt2;
      const nz = -sz * invSqrt2;
      const pen = (cornerSum - maxSum) * 0.72;
      this.ball.x += nx * pen;
      this.ball.z += nz * pen;
      const vn = this.ball.vx * nx + this.ball.vz * nz;
      if (vn < 0) {
        this.ball.vx -= (1 + BALL_WALL_BOUNCE) * vn * nx;
        this.ball.vz -= (1 + BALL_WALL_BOUNCE) * vn * nz;
        this.clearAftertouch();
      }
    }

    // 6. Bounce Domes
    for (let i = 0; i < BOUNCE_DOMES.length; i++) {
      const d = BOUNCE_DOMES[i];
      const r = d.radius + BALL_RADIUS;
      const dx = this.ball.x - d.x;
      const dz = this.ball.z - d.z;
      const dist = Math.hypot(dx, dz);
      if (dist < r && this.ball.y < 1.55) {
        this.clearAftertouch();
        const nx = dist > 0.001 ? dx / dist : 1;
        const nz = dist > 0.001 ? dz / dist : 0;
        this.ball.x = d.x + nx * (r + 0.05);
        this.ball.z = d.z + nz * (r + 0.05);
        const spd = clamp(Math.hypot(this.ball.vx, this.ball.vz) * 1.18, 17.5, 29.0);
        this.ball.vx = nx * spd;
        this.ball.vz = nz * spd;
        this.ball.vy = Math.max(this.ball.vy, 2.2);
        this.domeHits[i] = (this.domeHits[i] + 1) % 10;
        const touchTeam = this.ball.lastTouchTeam;
        const pts = touchTeam === 0 || touchTeam === 1 ? this.awardPoints(touchTeam, 2) : 0;
        this.pendingEvents.push({
          type: 'dome',
          index: i,
          team: this.ball.lastTouchTeam,
          x: d.x,
          y: 1.25,
          z: d.z,
          points: pts,
          text: pts > 0 ? `DOME! +${pts}` : undefined,
          color: '#ffc733',
        });
      }
    }
  }

  private checkWallStars(wallSide: -1 | 1): void {
    const team = this.ball.lastTouchTeam;
    if (team !== 0 && team !== 1) return;
    for (let i = 0; i < WALL_STARS.length; i++) {
      const s = WALL_STARS[i];
      if (s.wallSide === wallSide && Math.abs(this.ball.z - s.z) < 1.15) {
        if (this.starOwners[i] === team) return;
        this.starOwners[i] = team;
        const pts = this.awardPoints(team, 2);
        let count = 0;
        for (let j = 0; j < WALL_STARS.length; j++) {
          if (WALL_STARS[j].wallSide === wallSide && this.starOwners[j] === team) count++;
        }
        if (count >= 3) {
          this.multiplierTeam = team;
          this.multiplierTimer = 15.0;
          for (let j = 0; j < WALL_STARS.length; j++) {
            if (WALL_STARS[j].wallSide === wallSide) this.starOwners[j] = -1;
          }
          this.pendingEvents.push({
            type: 'multiplier',
            team,
            text: 'MULTIPLIER x2!',
            color: '#ffd11f',
          });
        } else {
          this.pendingEvents.push({
            type: 'star',
            index: i,
            team,
            points: pts,
            text: `STAR +${pts} (${count}/3)`,
            color: '#8ce6ff',
          });
        }
        return;
      }
    }
  }

  private awardPoints(team: 0 | 1, basePts: number): number {
    const pts = this.multiplierTeam === team && this.multiplierTimer > 0 ? basePts * 2 : basePts;
    if (team === 0) this.scoreBlue += pts;
    else this.scoreRed += pts;
    return pts;
  }

  private onGoalScored(scoringTeam: 0 | 1): void {
    this.clearAftertouch();
    this.ball.aftertouchSpin = 0;
    this.ball.aftertouchLoft = 0;
    const col = scoringTeam === 0 ? '#52d1ff' : '#ff5252';
    if (this.mode === 'free_roam') {
      this.pendingEvents.push({
        type: 'goal',
        team: scoringTeam,
        x: this.ball.x,
        y: this.ball.y,
        z: this.ball.z,
        text: 'GOAL!',
        color: col,
      });
      this.ball.carrierId = -1;
      this.ball.x = 0;
      this.ball.y = 1.5;
      this.ball.z = 0;
      this.ball.vx = 0;
      this.ball.vy = 2.0;
      this.ball.vz = 0;
      return;
    }

    if (this.kickoffPause > 0 || this.matchOver) return;
    const pts = this.awardPoints(scoringTeam, 10);
    const tname = scoringTeam === 0 ? 'BRUTAL DELUXE' : 'REVOLVER';
    this.kickoffPause = 1.65;
    this.nextKickoffTeam = scoringTeam === 0 ? 1 : 0; // Conceding team restarts with possession!
    this.ball.vx *= 0.25;
    this.ball.vy *= 0.25;
    this.ball.vz *= 0.25;
    this.pendingEvents.push({
      type: 'goal',
      team: scoringTeam,
      x: this.ball.x,
      y: this.ball.y,
      z: this.ball.z,
      points: pts,
      text: `GOAL! ${tname} +${pts}`,
      color: col,
    });
  }
}
