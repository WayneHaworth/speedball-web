import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  cameraPosition,
  clamp,
  float,
  max,
  mix,
  normalMap as tslNormalMap,
  positionWorld,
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
  WALL_STARS,
  WARP_POSITIONS,
} from '../sim/constants.ts';
import type { BallState, SimEvent } from '../sim/types.ts';
import {
  createContactShadowTexture,
  createLedRibbonTexture,
  createPitchTextures,
  createSoftSmokeTexture,
  createWarpPortalTexture,
  getHoloDigitTexture,
  type PitchTextures,
} from './textures.ts';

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
  private ballSpotBaseColor = new THREE.Color('#ff7a1a');
  private ballSpotTeamAuto = false;
  private domes: DomeVisual[] = [];
  private starMats: THREE.MeshStandardMaterial[] = [];
  private warpDiscs: THREE.Mesh[] = [];
  private ledTex: THREE.CanvasTexture;
  private smokePuffs: SmokePuff[] = [];
  private smokeMat: THREE.MeshBasicMaterial;
  private sparks: SparkParticle[] = [];
  private sparkGeo = new THREE.BoxGeometry(0.05, 0.05, 0.16);
  private trailPositions: THREE.Vector3[] = [];
  private readonly maxTrailPts = 18;

  // Live lighting, smoke & floor POM/material tuning parameters
  floodTrackBall = true;
  smokeDensity = 0.55;
  smokeSpeed = 1.0;
  smokeHeight = 0.72;
  private pitchTex: PitchTextures;
  private pomDepthUniform = uniform(0.04);
  private bevelStrengthUniform = uniform(0.10);
  private cavityAoUniform = uniform(0.0);
  private floorRoughScaleUniform = uniform(1.65);
  private smokeWindAngle = (338 * Math.PI) / 180;
  private time = 0;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    scene.background = new THREE.Color(0x05080f);
    scene.fog = new THREE.FogExp2(0x090f1a, 0.011);

    // 1. Lighting: Restrained dark-stadium hemisphere + soft key + 3 shadow-casting tracking floodlights!
    this.ambientLight = new THREE.HemisphereLight(0x5274a8, 0x101622, 0.75);
    this.group.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight(0xa8c6f0, 0.70);
    this.keyLight.position.set(10, 26, 12);
    this.group.add(this.keyLight);

    // 3 Pitch Stadium Floodlights (even architectural arena coverage)
    const floodSpecs: [THREE.Vector3, THREE.Vector3, number, number, number][] = [
      [new THREE.Vector3(0, 19.5, 0), new THREE.Vector3(0, 0, 0), 420, (34 * Math.PI) / 180, 0xd8ecff],
      [new THREE.Vector3(-9.5, 17.5, -13.0), new THREE.Vector3(0, 0, -14.0), 420, (34 * Math.PI) / 180, 0xcbe4ff],
      [new THREE.Vector3(9.5, 17.5, 13.0), new THREE.Vector3(0, 0, 14.0), 420, (34 * Math.PI) / 180, 0xcbe4ff],
    ];
    for (const [pos, rest, intensity, angle, col] of floodSpecs) {
      const spot = new THREE.SpotLight(col, intensity, 68, angle, 0.65, 1.35);
      spot.position.copy(pos);
      spot.castShadow = true;
      spot.shadow.mapSize.set(1024, 1024);
      spot.shadow.radius = 4;
      spot.shadow.bias = -0.0003;
      spot.shadow.camera.near = 4;
      spot.shadow.camera.far = 52;
      const target = new THREE.Object3D();
      target.position.copy(rest);
      this.group.add(target);
      spot.target = target;
      this.group.add(spot);
      this.floodLights.push({ spot, target, rest: rest.clone(), cur: rest.clone() });
    }

    // 4th Dedicated Hero Ball-Tracker Spotlight (tight punchy customizable tint beam locked onto the steel ball!)
    this.ballSpot = new THREE.SpotLight(this.ballSpotBaseColor.getHex(), 950, 72, (16 * Math.PI) / 180, 0.62, 1.25);
    this.ballSpot.position.set(0, 21.0, 2.0);
    this.ballSpot.castShadow = true;
    this.ballSpot.shadow.mapSize.set(2048, 2048);
    this.ballSpot.shadow.radius = 4;
    this.ballSpot.shadow.bias = -0.00025;
    this.ballSpot.shadow.camera.near = 4;
    this.ballSpot.shadow.camera.far = 56;
    this.ballSpotTarget = new THREE.Object3D();
    this.group.add(this.ballSpotTarget);
    this.ballSpot.target = this.ballSpotTarget;
    this.group.add(this.ballSpot);

    // 2. Gunmetal Steel Pitch Floor with True WebGPU Parallax Occlusion Mapping (POM) + Sobel Normal Map!
    this.pitchTex = createPitchTextures(1.4);
    const pitchTex = this.pitchTex;
    const floorGeo = new THREE.PlaneGeometry(PITCH_HALF_W * 2, PITCH_HALF_L * 2);

    // 12-step Steep Parallax Occlusion Mapping + linear refinement in TSL (compiles natively to WebGPU WGSL & WebGL2!)
    const pomDepthU = this.pomDepthUniform;
    const calcPomUV = Fn(() => {
      const baseUV = uv();
      const viewInto = positionWorld.sub(cameraPosition).normalize();
      const denom = max(viewInto.y.negate(), float(0.26));
      const maxDeltaUV = vec2(
        viewInto.x.div(denom.mul(float(PITCH_HALF_W * 2.0))),
        viewInto.z.negate().div(denom.mul(float(PITCH_HALF_L * 2.0))),
      ).mul(pomDepthU);

      const numLayers = float(12.0);
      const layerDepthStep = float(1.0).div(numLayers);
      const deltaUV = maxDeltaUV.div(numLayers);

      const curUV = baseUV.toVar();
      const curLayerDepth = float(0.0).toVar();
      const curMapDepth = float(1.0).sub(tslTexture(pitchTex.heightAoMap, curUV).r).toVar();

      Loop(12, () => {
        If(curLayerDepth.greaterThanEqual(curMapDepth), () => {
          Break();
        });
        curUV.addAssign(deltaUV);
        curLayerDepth.addAssign(layerDepthStep);
        curMapDepth.assign(float(1.0).sub(tslTexture(pitchTex.heightAoMap, curUV).r));
      });

      // Linear interpolation refinement between hit layer and previous layer for silky-smooth bevel walls!
      const prevUV = curUV.sub(deltaUV);
      const afterDepth = curMapDepth.sub(curLayerDepth);
      const beforeDepth = float(1.0)
        .sub(tslTexture(pitchTex.heightAoMap, prevUV).r)
        .sub(curLayerDepth.sub(layerDepthStep));
      const weight = clamp(afterDepth.div(afterDepth.sub(beforeDepth).add(float(0.0001))), float(0.0), float(1.0));
      return clamp(prevUV.mul(weight).add(curUV.mul(float(1.0).sub(weight))), vec2(0.001, 0.001), vec2(0.999, 0.999));
    });

    const pomUV = calcPomUV();
    const rawAO = tslTexture(pitchTex.heightAoMap, pomUV).g;
    const cavityAO = mix(float(1.0), rawAO, this.cavityAoUniform);

    const floorMat = new MeshStandardNodeMaterial();
    floorMat.colorNode = tslTexture(pitchTex.map, pomUV).rgb.mul(cavityAO);
    floorMat.normalNode = tslNormalMap(
      tslTexture(pitchTex.normalMap, pomUV),
      vec2(this.bevelStrengthUniform, this.bevelStrengthUniform),
    );
    floorMat.roughnessNode = clamp(
      tslTexture(pitchTex.roughnessMap, pomUV).r.mul(this.floorRoughScaleUniform),
      float(0.12),
      float(0.98),
    );
    floorMat.metalnessNode = tslTexture(pitchTex.metalnessMap, pomUV).r;

    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.group.add(floor);

    // Outer dark steel apron
    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(PITCH_HALF_W * 2 + 12, 0.6, PITCH_HALF_L * 2 + 14),
      new THREE.MeshStandardMaterial({ color: 0x090d14, metalness: 0.6, roughness: 0.55 }),
    );
    apron.position.y = -0.31;
    apron.receiveShadow = true;
    this.group.add(apron);

    // 3. Perimeter Armored Walls + Glowing LED Crowd Ribbon
    this.ledTex = createLedRibbonTexture();
    this.buildWallsAndGoals();

    // 4. 4 Treaded Bounce Domes + Holographic Pixel Score Counters
    this.buildBounceDomes();

    // 5. 6 Sidewall Score Stars
    this.buildWallStars();

    // 6. 2 Midfield Plasma Warp Portals
    this.buildWarpPortals();

    // 7. Grounded Low-Lying Drifting Stadium Smog (horizontal ground-hugging layers — never blocks camera!)
    const smokeTex = createSoftSmokeTexture();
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

    this.ballGlow = new THREE.PointLight(0xff9e38, 0, 7.5, 1.5);
    this.group.add(this.ballGlow);

    const trailGeo = new THREE.BufferGeometry();
    const posArr = new Float32Array(this.maxTrailPts * 3);
    trailGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    const trailMat = new THREE.LineBasicMaterial({
      color: 0xffa040,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    this.trailLine = new THREE.Line(trailGeo, trailMat);
    this.trailLine.frustumCulled = false;
    this.group.add(this.trailLine);
  }

  private buildWallsAndGoals(): void {
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x161f2c,
      metalness: 0.68,
      roughness: 0.42,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x26354a,
      metalness: 0.78,
      roughness: 0.34,
    });
    const ledMat = new THREE.MeshBasicMaterial({
      map: this.ledTex,
      color: 0x80c4ff,
    });

    // Sidewalls (X = +-PITCH_HALF_W)
    for (const side of [-1, 1]) {
      const w = new THREE.Mesh(new THREE.BoxGeometry(0.6, WALL_HEIGHT, PITCH_HALF_L * 2 + 1.2), wallMat);
      w.position.set(side * (PITCH_HALF_W + 0.3), WALL_HEIGHT * 0.5, 0);
      w.receiveShadow = true;
      this.group.add(w);

      // Curved lower steel cove kick-plate
      const cove = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, PITCH_HALF_L * 2, 8), trimMat);
      cove.rotation.x = Math.PI / 2;
      cove.position.set(side * (PITCH_HALF_W + 0.14), 0.18, 0);
      this.group.add(cove);

      // Glowing LED stadium ribbon above wall
      const led = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_L * 2, 0.72), ledMat);
      led.position.set(side * (PITCH_HALF_W - 0.02), WALL_HEIGHT + 0.55, 0);
      led.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      this.group.add(led);
    }

    // Endwalls flanking the goal mouths + armored goal recesses
    const sideSegW = PITCH_HALF_W - GOAL_HALF_W;
    for (const endSign of [-1, 1]) {
      const zWall = endSign * (PITCH_HALF_L + 0.3);
      for (const sx of [-1, 1]) {
        const seg = new THREE.Mesh(new THREE.BoxGeometry(sideSegW + 0.4, WALL_HEIGHT, 0.6), wallMat);
        seg.position.set(sx * (GOAL_HALF_W + sideSegW * 0.5 + 0.15), WALL_HEIGHT * 0.5, zWall);
        seg.receiveShadow = true;
        this.group.add(seg);
      }

      // LED ribbon along endwall
      const endLed = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_W * 2, 0.72), ledMat);
      endLed.position.set(0, WALL_HEIGHT + 0.55, endSign * (PITCH_HALF_L - 0.02));
      endLed.rotation.y = endSign > 0 ? Math.PI : 0;
      this.group.add(endLed);

      // Goal frame & dark recess
      const frameColor = endSign < 0 ? 0xff4242 : 0x3b9eff;
      const goalFrameMat = new THREE.MeshStandardMaterial({
        color: 0x111722,
        metalness: 0.85,
        roughness: 0.28,
      });
      const glowStripMat = new THREE.MeshBasicMaterial({ color: frameColor });

      // Crossbar
      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.8, 0.45, 0.65), goalFrameMat);
      crossbar.position.set(0, GOAL_HEIGHT + 0.15, endSign * (PITCH_HALF_L + 0.25));
      this.group.add(crossbar);

      // Glowing neon threshold strip
      const strip = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2, 0.06, 0.14), glowStripMat);
      strip.position.set(0, 0.04, endSign * (PITCH_HALF_L + 0.04));
      this.group.add(strip);

      // Goal recess back & side walls
      const back = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.4, GOAL_HEIGHT + 0.3, 0.35), goalFrameMat);
      back.position.set(0, GOAL_HEIGHT * 0.5, endSign * (PITCH_HALF_L + GOAL_DEPTH));
      this.group.add(back);

      for (const sx of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.35, GOAL_HEIGHT + 0.3, GOAL_DEPTH + 0.3), goalFrameMat);
        post.position.set(sx * (GOAL_HALF_W + 0.18), GOAL_HEIGHT * 0.5, endSign * (PITCH_HALF_L + GOAL_DEPTH * 0.5));
        this.group.add(post);
      }
    }
  }

  private buildBounceDomes(): void {
    const drumMat = new THREE.MeshStandardMaterial({ color: 0x19202b, metalness: 0.78, roughness: 0.36 });
    const lugMat = new THREE.MeshStandardMaterial({ color: 0x26303f, metalness: 0.72, roughness: 0.42 });
    const grimeTex = createContactShadowTexture();
    const grimeMat = new THREE.MeshBasicMaterial({
      map: grimeTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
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

  private buildWallStars(): void {
    const geo = new THREE.OctahedronGeometry(0.38, 0);
    for (const s of WALL_STARS) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x45556e,
        emissive: new THREE.Color(0x162234),
        emissiveIntensity: 0.8,
        metalness: 0.7,
        roughness: 0.25,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(s.x, 1.25, s.z);
      m.scale.set(0.35, 1.0, 1.0);
      this.group.add(m);
      this.starMats.push(mat);
    }
  }

  private buildWarpPortals(): void {
    const tex = createWarpPortalTexture();
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x20324a, metalness: 0.9, roughness: 0.2 });
    const discMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    for (const wp of WARP_POSITIONS) {
      const g = new THREE.Group();
      g.position.set(wp.x, wp.y, wp.z);
      g.rotation.y = wp.x < 0 ? Math.PI / 2 : -Math.PI / 2;

      const torus = new THREE.Mesh(new THREE.TorusGeometry(1.08, 0.12, 12, 28), ringMat);
      g.add(torus);

      const disc = new THREE.Mesh(new THREE.CircleGeometry(1.02, 24), discMat);
      g.add(disc);
      this.warpDiscs.push(disc);

      const light = new THREE.PointLight(0x4cb8ff, 12, 8.5, 1.6);
      light.position.z = 0.6;
      g.add(light);

      this.group.add(g);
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

  update(
    dt: number,
    ball: BallState,
    domeHits: number[],
    starOwners: number[],
    events: SimEvent[],
  ): void {
    this.time += dt;

    // Scroll stadium LED ribbon + rotate plasma warp discs
    this.ledTex.offset.x = (this.time * 0.12) % 1;
    for (const d of this.warpDiscs) {
      d.rotation.z = this.time * 1.1;
    }

    // Update Ball mesh + fiery comet trail when thrown fast
    this.ballMesh.position.set(ball.x, ball.y, ball.z);
    this.ballGlow.position.set(ball.x, ball.y + 0.15, ball.z);

    const hSpd = Math.hypot(ball.vx, ball.vz);
    if (ball.carrierId < 0 && hSpd > 0.2) {
      const axis = new THREE.Vector3(ball.vz, 0, -ball.vx).normalize();
      this.ballMesh.rotateOnWorldAxis(axis, (hSpd / BALL_RADIUS) * dt);
    }

    const heat = ball.carrierId < 0 ? Math.max(0, Math.min(1, (hSpd - 7.5) / 14.0)) : 0;
    this.ballMat.emissiveIntensity = heat * 2.8;
    this.ballGlow.intensity = heat * 16;

    if (ball.carrierId < 0 && hSpd > 7.5) {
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

    // Update Wall Star colors
    for (let i = 0; i < this.starMats.length; i++) {
      const owner = starOwners[i];
      if (owner === 0) {
        this.starMats[i].color.setHex(0x4cb8ff);
        this.starMats[i].emissive.setHex(0x2890ff);
        this.starMats[i].emissiveIntensity = 2.6;
      } else if (owner === 1) {
        this.starMats[i].color.setHex(0xff5252);
        this.starMats[i].emissive.setHex(0xff2828);
        this.starMats[i].emissiveIntensity = 2.6;
      } else {
        this.starMats[i].color.setHex(0x45556e);
        this.starMats[i].emissive.setHex(0x162234);
        this.starMats[i].emissiveIntensity = 0.8;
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
      } else if (ev.type === 'warp' && ev.x !== undefined && ev.z !== undefined) {
        this.spawnSparks(ev.x, 1.15, ev.z, 22, 0x70e0ff, 10);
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

  setPomDepth(val: number): void {
    this.pomDepthUniform.value = val;
  }

  setTilePadding(gapPx: number): void {
    this.pitchTex.rebake(gapPx);
  }

  setBevelStrength(val: number): void {
    this.bevelStrengthUniform.value = val;
  }

  setCavityAO(val: number): void {
    this.cavityAoUniform.value = val;
  }

  setFloorRoughness(val: number): void {
    this.floorRoughScaleUniform.value = val;
  }

  setSmokeTint(hex: number): void {
    this.smokeMat.color.setHex(hex);
  }
}
