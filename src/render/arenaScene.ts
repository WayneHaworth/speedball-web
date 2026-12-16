import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  cameraPosition,
  clamp,
  exp,
  float,
  max,
  mix,
  normalMap as tslNormalMap,
  positionWorld,
  smoothstep,
  texture as tslTexture,
  uniform,
  uv,
  vec2,
} from 'three/tsl';
import {
  BALL_RADIUS,
  BOUNCE_DOMES,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
  PITCH_HALF_W,
  WALL_HEIGHT,
} from '../sim/constants.ts';
import type { BallState, PlayerState, SimEvent } from '../sim/types.ts';
import { SHOW_LEGACY_STANDS, SMOG_DEFAULTS, STEEL_DEFAULTS } from './arenaDefaults.ts';
import { DeckFloor, type FloorStyle } from './deckFloor.ts';
import { HarborArena } from './harborArena.ts';
import {
  buildArmoredOpenCurbs,
  buildConceptBGlassRink,
  buildStadiumBowlAndGantries,
} from './stadiumBuilder.ts';
import {
  createChainLinkTexture,
  createContactShadowTexture,
  createHexForcefieldTexture,
  createLaserCurtainTexture,
  createLedRibbonTexture,
  createSoftSmokeTexture,
  getHoloDigitTexture,
} from './textures.ts';

export type GoalStyle = 'hex' | 'cage' | 'gate';
export type ArenaTheme = 'harbor' | 'rink' | 'open';

interface DomeVisual {
  group: THREE.Group;
  eyeMat: THREE.MeshStandardMaterial;
  holoSprite: THREE.Sprite;
  flash: number;
  lastHits: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

interface SmokePuff {
  mesh: THREE.Mesh;
  baseX: number;
  baseZ: number;
  baseY: number;
  phase: number;
  scale: number;
}

interface FootDustPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vz: number;
  life: number;
  maxLife: number;
  baseScale: number;
}

export class ArenaScene {
  readonly group = new THREE.Group();
  readonly ballMesh: THREE.Mesh;
  readonly ballGlow: THREE.PointLight;
  readonly ballMat: THREE.MeshStandardMaterial;
  readonly trailLine: THREE.Line;
  readonly ambientLight: THREE.HemisphereLight;
  readonly keyLight: THREE.DirectionalLight;

  private floodLights: { spot: THREE.SpotLight; target: THREE.Object3D; rest: THREE.Vector3; cur: THREE.Vector3 }[] = [];
  private ballSpot: THREE.SpotLight;
  private ballSpotTarget: THREE.Object3D;
  private ballSpotCur = new THREE.Vector3(0, 0, 0);
  private ballSpotBaseColor = new THREE.Color('#fff1dc');
  private ballSpotTeamAuto = false;
  private domes: DomeVisual[] = [];
  private indoorWallsGroup = new THREE.Group();
  private stadiumBowlGroup = new THREE.Group();
  private openPitchGroup = new THREE.Group();
  private harborArena!: HarborArena;
  private sceneRef: THREE.Scene;
  private apronMesh!: THREE.Mesh;
  private goalHexGroups: THREE.Group[] = [];
  private goalCageGroups: THREE.Group[] = [];
  private goalGateGroups: THREE.Group[] = [];
  private goalHexMats: THREE.MeshBasicMaterial[] = [];
  private goalGateMats: THREE.MeshBasicMaterial[] = [];
  private goalBeaconMats: THREE.MeshStandardMaterial[] = [];
  private goalFlashTimers: [number, number] = [0, 0];
  private goalStyle: GoalStyle = 'gate';
  private ledTex: THREE.CanvasTexture;
  private smokePuffs: SmokePuff[] = [];
  private smokeMat: THREE.MeshBasicMaterial;
  private smokeTex: THREE.CanvasTexture;
  private ballShadowMesh!: THREE.Mesh;
  private ballShadowStrength = uniform(0.75);
  private footDustEnabled = true;
  private footDust: FootDustPuff[] = [];
  private dustGeo = new THREE.PlaneGeometry(1, 1);
  private sparks: SparkParticle[] = [];
  private sparkGeo = new THREE.BoxGeometry(0.05, 0.05, 0.16);
  private trailPositions: THREE.Vector3[] = [];
  private trailMat: THREE.LineBasicMaterial;
  private spinSparkAccum = 0;
  private readonly maxTrailPts = 28;
  private readonly baseTrailColor = new THREE.Color(0xffa040);
  private readonly curveTrailColor = new THREE.Color(0x38f2ff);
  private readonly baseBallEmissive = new THREE.Color(0xff8424);
  private readonly curveBallEmissive = new THREE.Color(0x2ceeff);

  // Live lighting, smoke & floor POM/material tuning parameters
  floodTrackBall = true;
  smokeDensity = SMOG_DEFAULTS.density;
  smokeSpeed = SMOG_DEFAULTS.speed;
  smokeHeight = SMOG_DEFAULTS.height;
  private deck: DeckFloor;
  private pomDepthUniform = uniform(STEEL_DEFAULTS.pomDepth);
  private bevelStrengthUniform = uniform(STEEL_DEFAULTS.bevel);
  private cavityAoUniform = uniform(STEEL_DEFAULTS.cavityAo);
  private floorRoughScaleUniform = uniform(STEEL_DEFAULTS.roughScale);
  private smokeWindAngle = (338 * Math.PI) / 180;
  private time = 0;

  constructor(scene: THREE.Scene) {
    this.sceneRef = scene;
    scene.add(this.group);
    scene.background = new THREE.Color(0x0b1119);
    scene.fog = new THREE.FogExp2(0x182230, 0.0065);

    // 1. Lighting: Clean crisp stadium hemisphere + key + 3 pitch floodlights + Amber Orange ball tracker!
    this.ambientLight = new THREE.HemisphereLight(0x9db8dc, 0x2a3442, 0.90);
    this.group.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight(0xe6efff, 1.80);
    this.keyLight.position.set(10, 26, 12);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.left = -19;
    this.keyLight.shadow.camera.right = 19;
    this.keyLight.shadow.camera.top = 24;
    this.keyLight.shadow.camera.bottom = -24;
    this.keyLight.shadow.camera.near = 4;
    this.keyLight.shadow.camera.far = 62;
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.032;
    this.keyLight.shadow.radius = 2.2;
    this.group.add(this.keyLight);

    // Cool back/rim light from the far end so players read with a bright edge against the deck
    const rimLight = new THREE.DirectionalLight(0x8fc0ff, 1.10);
    rimLight.position.set(-8, 9, -26);
    this.group.add(rimLight);

    // 3 Pitch Stadium Floodlights (even architectural arena coverage; keyLight owns the crisp pitch shadow map!)
    const floodSpecs: [THREE.Vector3, THREE.Vector3, number, number, number][] = [
      [new THREE.Vector3(0, 19.5, 0), new THREE.Vector3(0, 0, 0), 520, (42 * Math.PI) / 180, 0xe4f0ff],
      [new THREE.Vector3(-9.5, 17.5, -13.0), new THREE.Vector3(0, 0, -14.0), 520, (42 * Math.PI) / 180, 0xdcebff],
      [new THREE.Vector3(9.5, 17.5, 13.0), new THREE.Vector3(0, 0, 14.0), 520, (42 * Math.PI) / 180, 0xdcebff],
    ];
    for (const [pos, rest, intensity, angle, col] of floodSpecs) {
      const spot = new THREE.SpotLight(col, intensity, 68, angle, 1.0, 1.35);
      spot.position.copy(pos);
      spot.castShadow = false;
      const target = new THREE.Object3D();
      target.position.copy(rest);
      this.group.add(target);
      spot.target = target;
      this.group.add(spot);
      this.floodLights.push({ spot, target, rest: rest.clone(), cur: rest.clone() });
    }

    // 4th Dedicated Hero Ball-Tracker Spotlight (tight punchy customizable tint beam locked onto the steel ball!)
    this.ballSpot = new THREE.SpotLight(this.ballSpotBaseColor.getHex(), 380, 72, (20 * Math.PI) / 180, 0.85, 1.25);
    this.ballSpot.position.set(0, 21.0, 2.0);
    this.ballSpot.castShadow = false;
    this.ballSpotTarget = new THREE.Object3D();
    this.group.add(this.ballSpotTarget);
    this.ballSpot.target = this.ballSpotTarget;
    this.group.add(this.ballSpot);

    // 2. Tiled high-res steel deck: panel atlas + per-panel variation + grime + SDF markings + 3D bolts + decals
    this.deck = new DeckFloor({
      pomDepth: this.pomDepthUniform,
      bevel: this.bevelStrengthUniform,
      cavityAo: this.cavityAoUniform,
      roughScale: this.floorRoughScaleUniform,
    });
    this.group.add(this.deck.group);

    // Outer dark steel apron (for indoor / open modes)
    this.apronMesh = new THREE.Mesh(
      new THREE.BoxGeometry(PITCH_HALF_W * 2 + 12, 0.6, PITCH_HALF_L * 2 + 14),
      new THREE.MeshStandardMaterial({ color: 0x141b26, metalness: 0.6, roughness: 0.55 }),
    );
    this.apronMesh.position.y = -0.31;
    this.apronMesh.receiveShadow = true;
    this.group.add(this.apronMesh);

    // 3. Three selectable Stadiums: Sunset Harbor (Blender modular wall kit), Glass Rink (Concept B), and Open Pitch!
    this.ledTex = createLedRibbonTexture();
    this.group.add(this.indoorWallsGroup);
    this.group.add(this.stadiumBowlGroup);
    this.group.add(this.openPitchGroup);
    this.buildWallsAndGoals();
    this.buildOpenPitchGoalsAndCurbs();
    if (SHOW_LEGACY_STANDS) buildStadiumBowlAndGantries(this.stadiumBowlGroup);
    this.harborArena = new HarborArena(this.group);
    this.setArenaTheme('harbor');

    // 4. 4 Treaded Bounce Domes + Holographic Pixel Score Counters
    this.buildBounceDomes();

    // (Wall Stars & Midfield Warp Portals removed to keep perimeter walls clean and unobstructed!)

    // 7. Grounded Low-Lying Drifting Stadium Smog (horizontal ground-hugging layers — never blocks camera!)
    const smokeTex = createSoftSmokeTexture();
    this.smokeTex = smokeTex;
    this.smokeMat = new THREE.MeshBasicMaterial({
      map: smokeTex,
      color: 0x9ac0e8,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });
    this.buildGroundSmog();

    // 8. Steel Ball + Fiery Comet Trail + Ball Point Light
    this.ballMat = new THREE.MeshStandardMaterial({
      color: 0x525c6b,
      metalness: 0.94,
      roughness: 0.16,
      emissive: new THREE.Color(0xff8424),
      emissiveIntensity: 0,
    });
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_RADIUS, 24, 18), this.ballMat);
    this.ballMesh.castShadow = true;
    this.group.add(this.ballMesh);

    // Dynamic height-responsive ground contact shadow under the steel ball (fog: false so it stays deep & crisp!)
    const ballShadowMat = new MeshBasicNodeMaterial({
      color: 0x020408,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    const bp = uv().sub(0.5).mul(2);
    const br2 = bp.dot(bp);
    ballShadowMat.opacityNode = exp(br2.mul(-3.8)).mul(smoothstep(1.0, 0.45, br2)).mul(this.ballShadowStrength);
    this.ballShadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ballShadowMat);
    this.ballShadowMesh.rotation.x = -Math.PI / 2;
    this.ballShadowMesh.position.y = 0.007;
    this.ballShadowMesh.renderOrder = 2;
    this.group.add(this.ballShadowMesh);

    this.ballGlow = new THREE.PointLight(0xff9e38, 0, 7.5, 1.5);
    this.group.add(this.ballGlow);

    const trailGeo = new THREE.BufferGeometry();
    const posArr = new Float32Array(this.maxTrailPts * 3);
    trailGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    this.trailMat = new THREE.LineBasicMaterial({
      color: 0xffa040,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    this.trailLine = new THREE.Line(trailGeo, this.trailMat);
    this.trailLine.frustumCulled = false;
    this.group.add(this.trailLine);
  }

  private buildWallsAndGoals(): void {
    buildConceptBGlassRink(this.indoorWallsGroup);
  }

  private buildOpenPitchGoalsAndCurbs(): void {
    // Sleek futuristic low armored touchline curbs + glowing cyber corner bollards (zero camera blocking!)
    buildArmoredOpenCurbs(this.openPitchGroup);

    const sideSegW = PITCH_HALF_W - GOAL_HALF_W;
    for (const endSign of [-1, 1]) {
      void sideSegW;

      // Heavy matte gunmetal armored goal arch + twin siren beacons (shared by Hex, Cage, and Gate styles!)
      const teamColor = endSign < 0 ? 0xff4545 : 0x3da2ff;
      const goalIdx = endSign < 0 ? 0 : 1; // 0 = Red end (-Z, scored by Blue), 1 = Blue end (+Z, scored by Red)
      const armorMat = new THREE.MeshStandardMaterial({
        color: 0x1a222e,
        metalness: 0.72,
        roughness: 0.56,
      });
      const darkTrimMat = new THREE.MeshStandardMaterial({
        color: 0x2a3648,
        metalness: 0.76,
        roughness: 0.44,
      });
      const accentMat = new THREE.MeshStandardMaterial({
        color: teamColor,
        emissive: new THREE.Color(teamColor),
        emissiveIntensity: 1.5,
        roughness: 0.3,
      });
      const beaconMat = new THREE.MeshStandardMaterial({
        color: teamColor,
        emissive: new THREE.Color(teamColor),
        emissiveIntensity: 1.4,
        roughness: 0.2,
      });
      this.goalBeaconMats[goalIdx] = beaconMat;

      const zFront = endSign * PITCH_HALF_L;
      const zBack = endSign * (PITCH_HALF_L + GOAL_DEPTH);

      // Chunky armored pylon posts + footplates + glowing inner jamb strips
      for (const sx of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, GOAL_HEIGHT + 0.16, 0.34), armorMat);
        post.position.set(sx * (GOAL_HALF_W + 0.14), (GOAL_HEIGHT + 0.16) * 0.5, zFront);
        post.castShadow = true;
        post.receiveShadow = true;
        this.openPitchGroup.add(post);

        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.52), darkTrimMat);
        foot.position.set(sx * (GOAL_HALF_W + 0.14), 0.07, zFront);
        this.openPitchGroup.add(foot);

        // Glowing vertical LED accent on inner jamb
        const jambGlow = new THREE.Mesh(new THREE.BoxGeometry(0.04, GOAL_HEIGHT - 0.3, 0.08), accentMat);
        jambGlow.position.set(sx * GOAL_HALF_W, GOAL_HEIGHT * 0.5, zFront);
        this.openPitchGroup.add(jambGlow);

        // Angled corner gusset plate joining upright to crossbar
        const gusset = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.24), darkTrimMat);
        gusset.position.set(sx * (GOAL_HALF_W - 0.06), GOAL_HEIGHT - 0.06, zFront);
        gusset.rotation.z = sx * (Math.PI / 4);
        this.openPitchGroup.add(gusset);

        // Twin Goal-Siren Beacon Strobe Domes mounted atop the gantry corners!
        const beaconBase = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.12, 12), darkTrimMat);
        beaconBase.position.set(sx * (GOAL_HALF_W + 0.06), GOAL_HEIGHT + 0.34, zFront);
        this.openPitchGroup.add(beaconBase);

        const beaconDome = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 12), beaconMat);
        beaconDome.position.set(sx * (GOAL_HALF_W + 0.06), GOAL_HEIGHT + 0.48, zFront);
        this.openPitchGroup.add(beaconDome);
      }

      // Heavy chamfered overhead armored gantry crossbar
      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.62, 0.32, 0.40), armorMat);
      crossbar.position.set(0, GOAL_HEIGHT + 0.14, zFront);
      crossbar.castShadow = true;
      this.openPitchGroup.add(crossbar);

      const crossbarTrim = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.2, 0.05, 0.44), accentMat);
      crossbarTrim.position.set(0, GOAL_HEIGHT + 0.02, zFront);
      this.openPitchGroup.add(crossbarTrim);

      // Subtle glowing goal-line strip flush on the deck
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(GOAL_HALF_W * 2, 0.03, 0.14),
        new THREE.MeshBasicMaterial({ color: teamColor }),
      );
      strip.position.set(0, 0.02, zFront);
      this.openPitchGroup.add(strip);

      // Helper to add armored rear cage frame (shared by Hex & Cage styles)
      const addRearStruts = (parent: THREE.Group) => {
        for (const sx of [-1, 1]) {
          const backPost = new THREE.Mesh(new THREE.BoxGeometry(0.14, GOAL_HEIGHT * 0.88, 0.14), darkTrimMat);
          backPost.position.set(sx * (GOAL_HALF_W + 0.06), GOAL_HEIGHT * 0.44, zBack);
          parent.add(backPost);

          const topBrace = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, GOAL_DEPTH), darkTrimMat);
          topBrace.position.set(sx * (GOAL_HALF_W + 0.06), GOAL_HEIGHT * 0.94, (zFront + zBack) * 0.5);
          parent.add(topBrace);

          const groundBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.10, GOAL_DEPTH), darkTrimMat);
          groundBar.position.set(sx * (GOAL_HALF_W + 0.06), 0.05, (zFront + zBack) * 0.5);
          parent.add(groundBar);
        }
        const rearTop = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.24, 0.14, 0.14), darkTrimMat);
        rearTop.position.set(0, GOAL_HEIGHT * 0.88, zBack);
        parent.add(rearTop);

        const rearBot = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.24, 0.10, 0.14), darkTrimMat);
        rearBot.position.set(0, 0.05, zBack);
        parent.add(rearBot);
      };

      // --- STYLE 1: ARMORED HEX-FORCEFIELD ENERGY GATE ---
      const hexGroup = new THREE.Group();
      addRearStruts(hexGroup);
      const hexTex = createHexForcefieldTexture();
      const hexMat = new THREE.MeshBasicMaterial({
        map: hexTex,
        color: teamColor,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.goalHexMats.push(hexMat);

      const hexBack = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_HALF_W * 2, GOAL_HEIGHT * 0.88), hexMat);
      hexBack.position.set(0, GOAL_HEIGHT * 0.44, zBack);
      hexGroup.add(hexBack);

      const hexRoof = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_HALF_W * 2, GOAL_DEPTH), hexMat);
      hexRoof.rotation.x = Math.PI / 2;
      hexRoof.position.set(0, GOAL_HEIGHT * 0.92, (zFront + zBack) * 0.5);
      hexGroup.add(hexRoof);

      for (const sx of [-1, 1]) {
        const hexSide = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HEIGHT * 0.90), hexMat);
        hexSide.rotation.y = Math.PI / 2;
        hexSide.position.set(sx * GOAL_HALF_W, GOAL_HEIGHT * 0.45, (zFront + zBack) * 0.5);
        hexGroup.add(hexSide);
      }
      this.openPitchGroup.add(hexGroup);
      this.goalHexGroups.push(hexGroup);

      // --- STYLE 2: INDUSTRIAL WELDED STEEL CHAIN-LINK CAGE ---
      const cageGroup = new THREE.Group();
      addRearStruts(cageGroup);
      const chainTex = createChainLinkTexture();
      const chainMat = new THREE.MeshStandardMaterial({
        map: chainTex,
        color: 0xaab8cc,
        metalness: 0.8,
        roughness: 0.42,
        transparent: true,
        alphaTest: 0.18,
        side: THREE.DoubleSide,
      });

      const cageBack = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_HALF_W * 2, GOAL_HEIGHT * 0.88), chainMat);
      cageBack.position.set(0, GOAL_HEIGHT * 0.44, zBack);
      cageGroup.add(cageBack);

      const cageRoof = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_HALF_W * 2, GOAL_DEPTH), chainMat);
      cageRoof.rotation.x = Math.PI / 2;
      cageRoof.position.set(0, GOAL_HEIGHT * 0.92, (zFront + zBack) * 0.5);
      cageGroup.add(cageRoof);

      for (const sx of [-1, 1]) {
        const cageSide = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HEIGHT * 0.90), chainMat);
        cageSide.rotation.y = Math.PI / 2;
        cageSide.position.set(sx * GOAL_HALF_W, GOAL_HEIGHT * 0.45, (zFront + zBack) * 0.5);
        cageGroup.add(cageSide);
      }
      this.openPitchGroup.add(cageGroup);
      this.goalCageGroups.push(cageGroup);

      // --- STYLE 3: OPEN INDUSTRIAL BLAST-GATE (LASER CURTAIN THRESHOLD) ---
      const gateGroup = new THREE.Group();
      const laserTex = createLaserCurtainTexture();
      const gateMat = new THREE.MeshBasicMaterial({
        map: laserTex,
        color: teamColor,
        transparent: true,
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.goalGateMats.push(gateMat);

      const laserPlane = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_HALF_W * 2, GOAL_HEIGHT), gateMat);
      laserPlane.position.set(0, GOAL_HEIGHT * 0.5, zFront);
      gateGroup.add(laserPlane);
      this.openPitchGroup.add(gateGroup);
      this.goalGateGroups.push(gateGroup);
    }
    this.setGoalStyle(this.goalStyle);
  }

  setArenaTheme(theme: ArenaTheme): void {
    const isHarbor = theme === 'harbor';
    const isRink = theme === 'rink';
    const isOpen = theme === 'open';

    this.harborArena.group.visible = isHarbor;
    this.indoorWallsGroup.visible = isRink;
    this.openPitchGroup.visible = isOpen;
    this.stadiumBowlGroup.visible = !isHarbor;
    this.apronMesh.visible = true;

    // Keep crisp moody nocturnal indoor stadium lighting across all 3 arenas!
    this.sceneRef.background = new THREE.Color(0x0b1119);
    this.sceneRef.fog = new THREE.FogExp2(0x182230, 0.0065);
    this.keyLight.color.setHex(isHarbor ? 0xfff0e0 : 0xe6efff);
    this.ambientLight.color.setHex(0x9db8dc);
  }

  updateStandVisibility(camera: THREE.Vector3): void {
    if (this.harborArena.group.visible) this.harborArena.grandstand?.updateVisibility(camera);
  }

  setScoreboard(scoreBlue: number, scoreRed: number): void {
    this.harborArena.updateScore(scoreBlue, scoreRed);
  }

  setGoalStyle(style: GoalStyle): void {
    this.goalStyle = style;
    for (const g of this.goalHexGroups) g.visible = style === 'hex';
    for (const g of this.goalCageGroups) g.visible = style === 'cage';
    for (const g of this.goalGateGroups) g.visible = style === 'gate';
  }

  private buildBounceDomes(): void {
    // Rubbery tyre-style bumpers (matte, dark) like the reference arena
    const drumMat = new THREE.MeshStandardMaterial({ color: 0x2a313b, metalness: 0.25, roughness: 0.72 });
    const lugMat = new THREE.MeshStandardMaterial({ color: 0x1b2028, metalness: 0.08, roughness: 0.9 });
    const grimeTex = createContactShadowTexture();
    const grimeMat = new THREE.MeshBasicMaterial({
      map: grimeTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      fog: false,
    });

    for (const d of BOUNCE_DOMES) {
      const g = new THREE.Group();
      g.position.set(d.x, 0, d.z);

      const drum = new THREE.Mesh(new THREE.CylinderGeometry(d.radius * 0.74, d.radius * 1.02, 0.92, 20), drumMat);
      drum.position.y = 0.46;
      drum.castShadow = true;
      drum.receiveShadow = true;
      g.add(drum);

      // Industrial angled rubber treads around perimeter
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * Math.PI * 2;
        const lug = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.54, 0.24), lugMat);
        lug.position.set(Math.cos(a) * (d.radius * 0.88), 0.42, Math.sin(a) * (d.radius * 0.88));
        lug.rotation.y = -a;
        lug.rotation.x = 0.22;
        g.add(lug);
      }

      // Glowing top eye disc
      const eyeMat = new THREE.MeshStandardMaterial({
        color: 0x9ce8ff,
        emissive: new THREE.Color(0x52c8ff),
        emissiveIntensity: 1.8,
        roughness: 0.2,
      });
      const eye = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.06, 16), eyeMat);
      eye.position.y = 0.94;
      g.add(eye);

      // Holographic pixel-matrix hit counter floating above dome
      const holoMat = new THREE.SpriteMaterial({
        map: getHoloDigitTexture(0),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const holo = new THREE.Sprite(holoMat);
      holo.position.y = 1.65;
      holo.scale.set(0.85, 1.05, 1);
      g.add(holo);

      // Ground grime shadow ring
      const grime = new THREE.Mesh(new THREE.PlaneGeometry(d.radius * 3.1, d.radius * 3.1), grimeMat);
      grime.rotation.x = -Math.PI / 2;
      grime.position.y = 0.012;
      g.add(grime);

      this.group.add(g);
      this.domes.push({ group: g, eyeMat, holoSprite: holo, flash: 0, lastHits: 0 });
    }
  }

  private buildGroundSmog(): void {
    // Low-lying horizontal drifting ground smog sheets (stays around boot/knee level, never blocks camera!)
    const planeGeo = new THREE.PlaneGeometry(1, 1);
    const cols = 4;
    const rows = 6;
    for (let ix = 0; ix < cols; ix++) {
      for (let iz = 0; iz < rows; iz++) {
        const bx = ((ix + 0.5) / cols - 0.5) * (PITCH_HALF_W * 1.85);
        const bz = ((iz + 0.5) / rows - 0.5) * (PITCH_HALF_L * 1.85);
        const mesh = new THREE.Mesh(planeGeo, this.smokeMat);
        mesh.rotation.x = -Math.PI / 2;
        const scale = 8.5 + ((ix * 7 + iz * 13) % 5) * 1.4;
        const baseY = 0.14 + ((ix + iz) % 3) * 0.22;
        mesh.scale.set(scale, scale, 1);
        mesh.position.set(bx, baseY, bz);
        this.group.add(mesh);
        this.smokePuffs.push({ mesh, baseX: bx, baseZ: bz, baseY, phase: (ix * 1.7 + iz * 2.3), scale });
      }
    }
  }

  spawnSparks(x: number, y: number, z: number, count: number, colorHex: number, speed = 8.5): void {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      blending: THREE.AdditiveBlending,
      transparent: true,
    });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.sparkGeo, mat);
      m.position.set(x, y, z);
      const a = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.85) * speed;
      this.group.add(m);
      this.sparks.push({
        mesh: m,
        vx: Math.cos(a) * spd,
        vy: 1.8 + Math.random() * 5.2,
        vz: Math.sin(a) * spd,
        life: 0.25 + Math.random() * 0.35,
        maxLife: 0.6,
      });
    }
  }

  spawnFootDust(x: number, z: number, vx = 0, vz = 0, scale = 0.42, count = 2): void {
    if (!this.footDustEnabled || this.footDust.length > 48) return;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.smokeTex,
        color: 0xaec4dc,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.dustGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = Math.random() * Math.PI * 2;
      const jitterX = (Math.random() - 0.5) * 0.14;
      const jitterZ = (Math.random() - 0.5) * 0.14;
      const s = scale * (0.75 + Math.random() * 0.45);
      mesh.position.set(x + jitterX, 0.025 + Math.random() * 0.02, z + jitterZ);
      mesh.scale.set(s, s, 1);
      mesh.renderOrder = 3;
      this.group.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const spread = 0.4 + Math.random() * 0.65;
      const maxLife = 0.24 + Math.random() * 0.14;
      this.footDust.push({
        mesh,
        mat,
        vx: vx * 0.22 + Math.cos(a) * spread,
        vz: vz * 0.22 + Math.sin(a) * spread,
        life: maxLife,
        maxLife,
        baseScale: s,
      });
    }
  }

  update(
    dt: number,
    ball: BallState,
    domeHits: number[],
    _starOwners: number[],
    events: SimEvent[],
    players: PlayerState[] = [],
  ): void {
    this.time += dt;

    // Update zero-cost analytic floor sky-occlusion under players & ball
    this.deck.setOccluders(players, ball);

    // Scroll stadium LED ribbon
    this.ledTex.offset.x = (this.time * 0.12) % 1;

    // Update Ball mesh + dynamic ground contact shadow + fiery comet trail when thrown fast
    this.ballMesh.position.set(ball.x, ball.y, ball.z);
    this.ballGlow.position.set(ball.x, ball.y + 0.15, ball.z);
    const ballAlt = Math.max(0, ball.y - BALL_RADIUS);
    const bScale = 0.72 + ballAlt * 0.42;
    this.ballShadowMesh.position.set(ball.x, 0.007, ball.z);
    this.ballShadowMesh.scale.set(bScale, bScale, 1);
    this.ballShadowStrength.value = 0.80 / (1 + ballAlt * 1.45);

    const hSpd = Math.hypot(ball.vx, ball.vz);
    const spinMag = Math.min(1, Math.abs(ball.aftertouchSpin));
    if (ball.carrierId < 0 && hSpd > 0.2) {
      const axis = new THREE.Vector3(ball.vz, 0, -ball.vx).normalize();
      this.ballMesh.rotateOnWorldAxis(axis, (hSpd / BALL_RADIUS) * dt);
      if (spinMag > 0.04) {
        this.ballMesh.rotateY(-ball.aftertouchSpin * 28.0 * dt);
      }
    }

    const heat = ball.carrierId < 0 ? Math.max(0, Math.min(1, (hSpd - 7.5) / 14.0)) : 0;
    const curveGlow = ball.carrierId < 0 ? Math.min(1, spinMag * 1.4) : 0;
    this.ballMat.emissive.copy(this.baseBallEmissive).lerp(this.curveBallEmissive, curveGlow);
    this.ballMat.emissiveIntensity = Math.max(heat * 2.8, curveGlow * 3.4);
    this.ballGlow.color.copy(this.baseTrailColor).lerp(this.curveTrailColor, curveGlow);
    this.ballGlow.intensity = Math.max(heat * 16, curveGlow * 20);
    this.trailMat.color.copy(this.baseTrailColor).lerp(this.curveTrailColor, curveGlow);

    // Emit crisp electric spin sparks peeling off the ball while actively curving with aftertouch!
    if (ball.carrierId < 0 && spinMag > 0.22 && hSpd > 5.5) {
      this.spinSparkAccum += dt;
      if (this.spinSparkAccum >= 0.035) {
        this.spinSparkAccum = 0;
        this.spawnSparks(ball.x, ball.y, ball.z, 2, 0x4ef6ff, 4.2);
      }
    } else {
      this.spinSparkAccum = 0;
    }

    const trailThreshold = ball.aftertouchTimer > 0 ? 5.5 : 7.5;
    if (ball.carrierId < 0 && hSpd > trailThreshold) {
      this.trailPositions.unshift(new THREE.Vector3(ball.x, ball.y, ball.z));
      if (this.trailPositions.length > this.maxTrailPts) this.trailPositions.pop();
    } else if (this.trailPositions.length > 0) {
      this.trailPositions.pop();
    }

    const posAttr = this.trailLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = this.trailPositions.length;
    this.trailLine.visible = count >= 2;
    if (count >= 2) {
      for (let i = 0; i < this.maxTrailPts; i++) {
        const pt = this.trailPositions[Math.min(i, count - 1)];
        posAttr.setXYZ(i, pt.x, pt.y, pt.z);
      }
      posAttr.needsUpdate = true;
    }

    // Pitch floodlights remain anchored across North/Center/South while the Hero Ball Spotlight locks 100% onto the ball!
    const ballPos = new THREE.Vector3(ball.x, 0, ball.z);
    if (this.floodTrackBall) {
      this.ballSpotCur.lerp(ballPos, Math.min(1, dt * 10.0));
    } else {
      this.ballSpotCur.lerp(new THREE.Vector3(0, 0, 0), Math.min(1, dt * 5.0));
    }
    this.ballSpotTarget.position.copy(this.ballSpotCur);
    this.ballSpotTarget.updateMatrixWorld();

    if (this.ballSpotTeamAuto) {
      const targetCol =
        ball.lastTouchTeam === 0
          ? new THREE.Color('#3db8ff')
          : ball.lastTouchTeam === 1
            ? new THREE.Color('#ff3d4a')
            : new THREE.Color('#ffbe48');
      this.ballSpot.color.lerp(targetCol, Math.min(1, dt * 7.0));
    } else {
      this.ballSpot.color.lerp(this.ballSpotBaseColor, Math.min(1, dt * 10.0));
    }

    // Update Bounce Domes holo counters & flash
    for (let i = 0; i < this.domes.length; i++) {
      const d = this.domes[i];
      if (domeHits[i] !== d.lastHits) {
        d.lastHits = domeHits[i];
        d.flash = 1.0;
        (d.holoSprite.material as THREE.SpriteMaterial).map = getHoloDigitTexture(domeHits[i]);
      }
      if (d.flash > 0) {
        d.flash = Math.max(0, d.flash - dt * 3.5);
        d.eyeMat.emissiveIntensity = 1.8 + d.flash * 5.0;
        const s = 1 + d.flash * 0.08;
        d.group.scale.set(s, 1 + d.flash * 0.04, s);
      }
    }

    // Grounded drifting smog
    this.smokeMat.opacity = this.smokeDensity * 0.22;
    const wx = Math.cos(this.smokeWindAngle) * this.smokeSpeed * 1.4;
    const wz = Math.sin(this.smokeWindAngle) * this.smokeSpeed * 1.4;
    for (const p of this.smokePuffs) {
      let x = p.baseX + ((this.time * wx + p.phase * 3) % (PITCH_HALF_W * 2));
      let z = p.baseZ + ((this.time * wz + p.phase * 3) % (PITCH_HALF_L * 2));
      if (x > PITCH_HALF_W) x -= PITCH_HALF_W * 2;
      if (x < -PITCH_HALF_W) x += PITCH_HALF_W * 2;
      if (z > PITCH_HALF_L) z -= PITCH_HALF_L * 2;
      if (z < -PITCH_HALF_L) z += PITCH_HALF_L * 2;
      p.mesh.position.set(x, p.baseY * this.smokeHeight, z);
      p.mesh.rotation.z = p.phase + this.time * 0.06 * this.smokeSpeed;
    }

    // Process simulation VFX events
    for (const ev of events) {
      if (ev.type === 'tackle' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(ev.x, ev.y ?? 1.0, ev.z, ev.heavy ? 24 : 14, ev.heavy ? 0xff9a2e : 0xffcc55, ev.heavy ? 11 : 8);
      } else if (ev.type === 'dome' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(ev.x, 1.25, ev.z, 18, 0x62d8ff, 9.5);
      } else if (ev.type === 'goal' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(ev.x, 1.4, ev.z, 40, ev.team === 0 ? 0x52d1ff : 0xff4848, 13);
        const goalIdx = ev.team === 0 ? 0 : 1;
        this.goalFlashTimers[goalIdx] = 1.4;
      } else if (ev.type === 'warp' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(ev.x, 1.15, ev.z, 22, 0x70e0ff, 10);
      } else if (ev.type === 'volley' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(
          ev.x,
          ev.y ?? 1.1,
          ev.z,
          ev.heavy ? 32 : 16,
          ev.heavy ? 0xffe44d : 0x52f6d0,
          ev.heavy ? 13.5 : 8.5,
        );
      }
    }

    // Animate hex forcefield shimmer, laser curtain scanlines, and goal-scored siren strobe!
    for (let gi = 0; gi < 2; gi++) {
      if (this.goalFlashTimers[gi] > 0) {
        this.goalFlashTimers[gi] = Math.max(0, this.goalFlashTimers[gi] - dt);
      }
      const fl = this.goalFlashTimers[gi];
      const strobe = fl > 0 ? 0.5 + 0.5 * Math.sin(this.time * 28.0) : 0;
      if (this.goalBeaconMats[gi]) {
        this.goalBeaconMats[gi].emissiveIntensity = 1.4 + strobe * 6.5;
      }
      if (this.goalHexMats[gi]) {
        this.goalHexMats[gi].opacity = 0.36 + 0.06 * Math.sin(this.time * 2.6 + gi) + strobe * 0.52;
      }
      if (this.goalGateMats[gi]) {
        const gTex = this.goalGateMats[gi].map;
        if (gTex) gTex.offset.y = (this.time * 0.35) % 1;
        this.goalGateMats[gi].opacity = 0.30 + 0.06 * Math.sin(this.time * 3.2 + gi) + strobe * 0.55;
      }
    }

    // Step active spark particles
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.life -= dt;
      if (sp.life <= 0) {
        this.group.remove(sp.mesh);
        this.sparks.splice(i, 1);
        continue;
      }
      sp.vy -= 18 * dt;
      sp.mesh.position.x += sp.vx * dt;
      sp.mesh.position.y = Math.max(0.03, sp.mesh.position.y + sp.vy * dt);
      sp.mesh.position.z += sp.vz * dt;
      const s = sp.life / sp.maxLife;
      sp.mesh.scale.setScalar(s);
    }

    // Step subtle footstep / dive-slide dust puffs
    for (let i = this.footDust.length - 1; i >= 0; i--) {
      const fp = this.footDust[i];
      fp.life -= dt;
      if (fp.life <= 0) {
        this.group.remove(fp.mesh);
        fp.mat.dispose();
        this.footDust.splice(i, 1);
        continue;
      }
      const t = 1 - fp.life / fp.maxLife;
      fp.mesh.position.x += fp.vx * dt;
      fp.mesh.position.z += fp.vz * dt;
      fp.mesh.position.y += 0.22 * dt;
      const sc = fp.baseScale * (1 + t * 1.35);
      fp.mesh.scale.set(sc, sc, 1);
      fp.mat.opacity = 0.22 * (1 - t) * (1 - t);
    }
  }

  setFloodEnergy(val: number): void {
    for (const fl of this.floodLights) {
      fl.spot.intensity = val;
    }
  }

  setFloodConeDeg(deg: number): void {
    const rad = (deg * Math.PI) / 180;
    for (const fl of this.floodLights) {
      fl.spot.angle = rad;
    }
  }

  setBallSpotEnergy(val: number): void {
    this.ballSpot.intensity = val;
  }

  setBallSpotConeDeg(deg: number): void {
    this.ballSpot.angle = (deg * Math.PI) / 180;
  }

  setBallSpotColor(hex: string): void {
    this.ballSpotTeamAuto = false;
    this.ballSpotBaseColor.set(hex);
  }

  setBallSpotTeamAuto(enabled: boolean): void {
    this.ballSpotTeamAuto = enabled;
  }

  setAmbientEnergy(val: number): void {
    this.ambientLight.intensity = val;
  }

  setKeyEnergy(val: number): void {
    this.keyLight.intensity = val;
  }

  setKeyShadowEnabled(enabled: boolean): void {
    this.keyLight.castShadow = enabled;
  }

  setBallContactShadowEnabled(enabled: boolean): void {
    this.ballShadowMesh.visible = enabled;
  }

  setFloorContactAoEnabled(enabled: boolean): void {
    this.deck.contactAoEnabled.value = enabled ? 1 : 0;
  }

  setFootDustEnabled(enabled: boolean): void {
    this.footDustEnabled = enabled;
    if (!enabled) {
      for (const fp of this.footDust) {
        this.group.remove(fp.mesh);
        fp.mat.dispose();
      }
      this.footDust.length = 0;
    }
  }

  setPomDepth(val: number): void {
    this.pomDepthUniform.value = val;
  }

  setDeckVariety(v: number): void {
    this.deck.setVariety(v);
  }

  setDeckTintVariation(v: number): void {
    this.deck.tintVar.value = v;
  }

  setDeckGrime(v: number): void {
    this.deck.grime.value = v;
  }

  setDeckGrimeOpacity(v: number): void {
    this.deck.grimeOpacity.value = v;
  }

  setDeckGrimeScale(v: number): void {
    this.deck.grimeScale.value = v;
  }

  setDeckDecals(n: number): void {
    this.deck.setDecalCount(n);
  }

  setDeckDecalOpacity(v: number): void {
    this.deck.setDecalOpacity(v);
  }

  setDeckBolts(scale: number): void {
    this.deck.setBoltScale(scale);
  }

  setTilePadding(gapPx: number): void {
    this.deck.rebake(gapPx);
  }

  setBevelStrength(val: number): void {
    this.bevelStrengthUniform.value = val;
  }

  setCavityAO(val: number): void {
    this.cavityAoUniform.value = val;
  }

  setFloorStyle(style: FloorStyle): void {
    this.deck.setStyle(style);
    const apronMat = this.apronMesh.material as THREE.MeshStandardMaterial;
    if (style === 'steel') {
      apronMat.color.setHex(0x141b26);
      apronMat.metalness = 0.6;
      apronMat.roughness = 0.55;
    } else if (style === 'vinyl') {
      apronMat.color.setHex(0x152234);
      apronMat.metalness = 0.05;
      apronMat.roughness = 0.48;
    } else if (style === 'composite') {
      apronMat.color.setHex(0x203044);
      apronMat.metalness = 0.1;
      apronMat.roughness = 0.54;
    } else {
      apronMat.color.setHex(0x10141f);
      apronMat.metalness = 0.06;
      apronMat.roughness = 0.44;
    }
  }

  setFloorRoughness(val: number): void {
    this.floorRoughScaleUniform.value = val;
  }

  setSmokeTint(hex: number): void {
    this.smokeMat.color.setHex(hex);
  }
}
