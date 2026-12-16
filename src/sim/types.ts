import type { PlayerArchetype, PlayerRole } from './constants.ts';

export type GameMode = 'free_roam' | 'match';

export type PlayerAnimState = 'idle' | 'run' | 'throw' | 'dive' | 'knockdown' | 'hit';

export interface HumanInput {
  /** Monotonic input sequence number for client-side prediction & reconciliation */
  seq?: number;
  /** Monotonic edge counters so tap presses survive unreliable UDP packet loss */
  primaryPressSeq?: number;
  shootPressSeq?: number;
  switchPressSeq?: number;
  /** World-space movement vector (already rotated by player's camera yaw) */
  moveX: number;
  moveZ: number;
  /** Raw keyboard axes (-1..1). Kept for network compatibility; no longer used for aiming. */
  steerX: number;
  steerZ: number;
  primaryHeld: boolean;
  primaryJustPressed: boolean;
  /** Independent of primary (pass/dive), including taps shorter than one tick. */
  shootHeld?: boolean;
  shootJustPressed?: boolean;
  switchJustPressed: boolean;
  /** RB (R1) or Shift: burst sprint (drains stamina; redlining triggers winded fatigue penalty) */
  sprintHeld?: boolean;
  /** Left Trigger (LT/L2) or Q / Period: forces Volley / One-Touch stance instead of Dive Tackle */
  volleyModHeld?: boolean;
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
  /** Latched until release or buffered volley contact, independent of charge power. */
  throwKind: 'pass' | 'shot' | null;
  chargeRatio: number;
  aimX: number;
  aimZ: number;
  /** True while holding LT volley stance or actively buffering/pre-charging a volley */
  volleyStance: boolean;
  /** Countdown (s) for a buffered volley/one-touch tap before the ball arrives */
  volleyBufferTimer: number;
  /** How long the volley button has been held/buffered (short = Perfect Volley sweet spot!) */
  volleyHoldTime: number;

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

  // Burst Sprint & Fatigue Debt (Pro Soccer Online style)
  stamina: number; // 0..1
  isSprinting: boolean;
  exhaustTimer: number; // >0 when winded/fatigued after burning out stamina
  sprintRegenDelayTimer: number;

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
  type: 'goal' | 'dome' | 'star' | 'multiplier' | 'warp' | 'tackle' | 'throw' | 'volley' | 'banner';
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
