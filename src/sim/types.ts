import type { PlayerArchetype, PlayerRole } from './constants.ts';

export type GameMode = 'free_roam' | 'match';

export type PlayerAnimState = 'idle' | 'run' | 'throw' | 'dive' | 'knockdown' | 'hit';

export interface HumanInput {
  /** Monotonic input sequence number for client-side prediction & reconciliation */
  seq?: number;
  /** Monotonic edge counters so tap presses survive unreliable UDP packet loss */
  primaryPressSeq?: number;
  switchPressSeq?: number;
  /** World-space movement vector (already rotated by player's camera yaw) */
  moveX: number;
  moveZ: number;
  /** Raw keyboard axes (-1..1). Kept for network compatibility; no longer used for aiming. */
  steerX: number;
  steerZ: number;
  primaryHeld: boolean;
  primaryJustPressed: boolean;
  switchJustPressed: boolean;
  /** Optional world-space cursor aim target on pitch when mouse aiming */
  useMouseAim: boolean;
  aimWorldX: number;
  aimWorldZ: number;
}

export interface PlayerState {
  id: number;
  name: string;
  team: 0 | 1;
  role: PlayerRole;
  archetype: PlayerArchetype;
  x: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number; // Facing angle in radians (atan2(-dirX, -dirZ))
  facingX: number;
  facingZ: number;
  homeX: number;
  homeZ: number;

  controlledBy: string | null; // human clientId or null (AI)
  isCharging: boolean;
  chargeRatio: number;
  aimX: number;
  aimZ: number;

  throwAnimTimer: number;
  tackleTimer: number;
  tackleRecoverTimer: number;
  tackleWhiffed: boolean;
  tackleCooldown: number;
  tackleDirX: number;
  tackleDirZ: number;
  tackleHitDone: boolean;
  stunTimer: number;
  stunHeavy: boolean;
  pickupGraceTimer: number;
  hitFlash: number;

  // AI internal timers
  aiThinkTimer: number;
  aiHoldTimer: number;
  aiShotChargeTimer: number;
  aiShotDirX: number;
  aiShotDirZ: number;
  aiStuckTimer: number;
  aiLastX: number;
  aiLastZ: number;
  aiDetourSide: number;
}

export interface BallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  carrierId: number; // -1 if loose
  lastTouchTeam: -1 | 0 | 1;
  pickupLockTimer: number;
  warpCooldown: number;
  /** Remaining post-throw aftertouch steering window (seconds) */
  aftertouchTimer: number;
  /** Signed lateral curve intensity (-1 left .. +1 right) for spin/trail VFX */
  aftertouchSpin: number;
  /** Signed topspin dip (+1) vs backspin loft (-1) intensity */
  aftertouchLoft: number;
}

export interface SimEvent {
  type: 'goal' | 'dome' | 'star' | 'multiplier' | 'warp' | 'tackle' | 'throw' | 'banner';
  team?: number;
  index?: number;
  x?: number;
  y?: number;
  z?: number;
  dirX?: number;
  dirZ?: number;
  heavy?: boolean;
  dislodged?: boolean;
  points?: number;
  text?: string;
  color?: string;
}

export interface SimSnapshot {
  tick: number;
  mode: GameMode;
  scoreBlue: number;
  scoreRed: number;
  timeLeft: number;
  multiplierTeam: -1 | 0 | 1;
  multiplierTimer: number;
  kickoffPause: number;
  matchOver: boolean;
  domeHits: number[];
  starOwners: number[];
  ball: BallState;
  players: PlayerState[];
  events: SimEvent[];
  /** Latest input sequence processed by host per connected human clientId */
  lastInputSeq?: Record<string, number>;
}
