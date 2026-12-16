export const PITCH_HALF_W = 13.5; // 27m wide
export const PITCH_HALF_L = 21.0; // 42m long (Z: -21 North goal to +21 South goal)
export const GOAL_HALF_W = 3.4;
export const GOAL_DEPTH = 2.8;
export const GOAL_HEIGHT = 3.2;
export const WALL_HEIGHT = 2.95;

export const BALL_RADIUS = 0.21;
export const BALL_GRAVITY = 28.0;
export const BALL_GROUND_DRAG = 0.985;
export const BALL_WALL_BOUNCE = 0.88;
export const BALL_FLOOR_BOUNCE = 0.55;

export const MATCH_LENGTH = 120.0;
export const TACKLE_HIT_RECOVER = 0.24;
export const TACKLE_WHIFF_RECOVER = 0.72;
export const TACKLE_COOLDOWN = 1.25;
export const PICKUP_RADIUS = 1.18;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface StarSpec {
  x: number;
  z: number;
  wallSide: -1 | 1;
}

// Centre each pad between the goal-width guide and Neo Court sideline.
// Their longitudinal positions line up with the inner pair of wall markers.
export const LANE_X = 6.8;
export const NEO_SIDELINE_X = PITCH_HALF_W - 1.2;
export const PAD_X = (LANE_X + NEO_SIDELINE_X) / 2;
export const PAD_Z = 6.5;
export const PAD_RADIUS = 1.08;
export const PAD_COOLDOWN = 8;
export const PAD_RESTORE = 0.45;
export const STAMINA_PADS = [-PAD_Z, PAD_Z].flatMap(z =>
  [-PAD_X, PAD_X].map(x => ({ x, z, radius: PAD_RADIUS })),
);

export const WALL_STARS: StarSpec[] = [
  { x: -PITCH_HALF_W + 0.15, z: -5.2, wallSide: -1 },
  { x: -PITCH_HALF_W + 0.15, z: 0.0, wallSide: -1 },
  { x: -PITCH_HALF_W + 0.15, z: 5.2, wallSide: -1 },
  { x: PITCH_HALF_W - 0.15, z: -5.2, wallSide: 1 },
  { x: PITCH_HALF_W - 0.15, z: 0.0, wallSide: 1 },
  { x: PITCH_HALF_W - 0.15, z: 5.2, wallSide: 1 },
];

export const WARP_POSITIONS: Vec3[] = [
  { x: -PITCH_HALF_W + 0.05, y: 1.15, z: 0.0 },
  { x: PITCH_HALF_W - 0.05, y: 1.15, z: 0.0 },
];

export type PlayerRole = 'forward' | 'left_wing' | 'right_wing' | 'keeper';
export type PlayerArchetype = 'brawler' | 'striker';

export interface ArchetypeStats {
  moveSpeed: number;
  carrySpeed: number;
  accel: number;
  turnSpeed: number;
  diveSpeed: number;
  diveDuration: number;
  diveHitRadius: number;
  tackleStunBase: number;
  tackleKnockback: number;
  tackleResistance: number;
  shotChargeTime: number;
  throwMinSpeed: number;
  throwMaxSpeed: number;
  aimMinLen: number;
  aimMaxLen: number;
  aimRicochet: boolean;
  shotSpreadDeg: number;
  /** Peak lateral Magnus curve angular speed (rad/s) during post-throw aftertouch */
  aftertouchCurve: number;
}

export const ARCHETYPE_STATS: Record<PlayerArchetype, ArchetypeStats> = {
  brawler: {
    moveSpeed: 6.5,
    carrySpeed: 6.0,
    accel: 24.0,
    turnSpeed: 10.5,
    diveSpeed: 14.6,
    diveDuration: 0.37,
    diveHitRadius: 1.26,
    tackleStunBase: 1.45,
    tackleKnockback: 10.5,
    tackleResistance: 0.62,
    shotChargeTime: 0.86,
    throwMinSpeed: 14.5,
    throwMaxSpeed: 24.5,
    aimMinLen: 3.2,
    aimMaxLen: 9.4,
    aimRicochet: false,
    shotSpreadDeg: 8.0,
    aftertouchCurve: 1.35,
  },
  striker: {
    moveSpeed: 8.9,
    carrySpeed: 8.3,
    accel: 42.0,
    turnSpeed: 16.0,
    diveSpeed: 12.8,
    diveDuration: 0.29,
    diveHitRadius: 0.88,
    tackleStunBase: 0.68,
    tackleKnockback: 5.5,
    tackleResistance: 1.32,
    shotChargeTime: 0.36,
    throwMinSpeed: 16.0,
    throwMaxSpeed: 29.5,
    aimMinLen: 5.6,
    aimMaxLen: 18.8,
    aimRicochet: true,
    shotSpreadDeg: 1.0,
    aftertouchCurve: 2.15,
  },
};

export interface RosterSlot {
  id: number;
  name: string;
  team: 0 | 1;
  role: PlayerRole;
  archetype: PlayerArchetype;
  homeX: number;
  homeZ: number;
}

export const ROSTER_4V4: RosterSlot[] = [
  { id: 0, name: 'Blue_Forward', team: 0, role: 'forward', archetype: 'brawler', homeX: 0.0, homeZ: 4.5 },
  { id: 1, name: 'Blue_LeftWing', team: 0, role: 'left_wing', archetype: 'striker', homeX: -6.8, homeZ: 6.2 },
  { id: 2, name: 'Blue_RightWing', team: 0, role: 'right_wing', archetype: 'striker', homeX: 6.8, homeZ: 6.2 },
  { id: 3, name: 'Blue_Keeper', team: 0, role: 'keeper', archetype: 'brawler', homeX: 0.0, homeZ: 18.2 },
  { id: 4, name: 'Red_Forward', team: 1, role: 'forward', archetype: 'brawler', homeX: 0.0, homeZ: -4.5 },
  { id: 5, name: 'Red_LeftWing', team: 1, role: 'left_wing', archetype: 'striker', homeX: -6.8, homeZ: -6.2 },
  { id: 6, name: 'Red_RightWing', team: 1, role: 'right_wing', archetype: 'striker', homeX: 6.8, homeZ: -6.2 },
  { id: 7, name: 'Red_Keeper', team: 1, role: 'keeper', archetype: 'brawler', homeX: 0.0, homeZ: -18.2 },
];
