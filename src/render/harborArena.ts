import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../sim/constants.ts';

const ASSET_BASE = import.meta.env.BASE_URL;

function makeRng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Pure, buttery-smooth dusk Sunset Harbor sky & bay horizon gradient (no blurry painted
 * buildings — the city skyline, monorail bridge & cranes are crisp real 3D silhouettes with parallax!).
 */
function createSunsetHarborSkyTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const rng = makeRng(2088);

  const horizonY = H * 0.53;

  // 1. Smooth stylized dusk sky gradient (zenith twilight indigo -> lavender -> coral peach -> warm gold)
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  skyGrad.addColorStop(0.0, '#141e3e');
  skyGrad.addColorStop(0.32, '#273a6e');
  skyGrad.addColorStop(0.62, '#5c5890');
  skyGrad.addColorStop(0.82, '#c87c8a');
  skyGrad.addColorStop(0.94, '#f0a67c');
  skyGrad.addColorStop(1.0, '#ffd69a');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, W, horizonY);

  // Soft warm sunset glow centered directly behind the North goal
  const sunX = W * 0.5;
  const sunGlow = ctx.createRadialGradient(sunX, horizonY - 6, 8, sunX, horizonY - 6, 260);
  sunGlow.addColorStop(0.0, 'rgba(255, 228, 162, 0.90)');
  sunGlow.addColorStop(0.4, 'rgba(246, 158, 122, 0.42)');
  sunGlow.addColorStop(1.0, 'rgba(246, 158, 122, 0.0)');
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, W, horizonY);

  // Soft wispy pastel dusk clouds
  for (let i = 0; i < 22; i++) {
    const cx = rng() * W;
    const cy = horizonY - 30 - rng() * 115;
    const rw = 48 + rng() * 110;
    const rh = 6 + rng() * 12;
    ctx.fillStyle = `rgba(255, 212, 184, ${0.07 + rng() * 0.12})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. Smooth dusk harbor water horizon below
  const waterGrad = ctx.createLinearGradient(0, horizonY, 0, H);
  waterGrad.addColorStop(0.0, '#d89b88');
  waterGrad.addColorStop(0.14, '#5e6490');
  waterGrad.addColorStop(0.40, '#27375e');
  waterGrad.addColorStop(1.0, '#0d162a');
  ctx.fillStyle = waterGrad;
  ctx.fillRect(0, horizonY, W, H - horizonY);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Stylized colorful open-air harbor crowd seating texture (pairs with Image 2's sunny dusk palette!).
 */
function createHarborCrowdTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const rng = makeRng(5150);

  ctx.fillStyle = '#3b4559';
  ctx.fillRect(0, 0, W, H);

  const rows = 10;
  const rowH = H / rows;
  const shirtCols = ['#4573ad', '#ad4c58', '#b88f4c', '#9aa6ba', '#49828f', '#6b5e96', '#b8724e'];

  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    // Clean stylized twilight-lit concrete bleachers
    ctx.fillStyle = r % 2 === 0 ? '#4d586e' : '#434d61';
    ctx.fillRect(0, y, W, rowH * 0.64);
    ctx.fillStyle = '#252d3d';
    ctx.fillRect(0, y + rowH * 0.64, W, rowH * 0.36);

    for (let x = 10; x < W - 10; x += 12) {
      if (Math.abs(x - W * 0.5) < 20) continue;
      if (rng() < 0.20) continue;
      const jx = x + (rng() - 0.5) * 3.5;
      const jy = y + rowH * 0.52;
      ctx.fillStyle = shirtCols[Math.floor(rng() * shirtCols.length)];
      ctx.beginPath();
      ctx.ellipse(jx, jy + 2.5, 4.2, 4.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rng() > 0.4 ? '#c4a08a' : '#856452';
      ctx.beginPath();
      ctx.arc(jx, jy - 3.6, 2.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = '#4f596b';
  ctx.fillRect(W * 0.5 - 16, 0, 32, H);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Renders the diegetic physical `0 - 0` LED stadium scoreboard mounted above the North goal!
 */
function renderScoreboardCanvas(
  canvas: HTMLCanvasElement,
  scoreBlue: number,
  scoreRed: number,
): void {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0d1422';
  ctx.fillRect(0, 0, W, H);

  // Subtle LED dot-matrix background grid
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let y = 6; y < H; y += 8) {
    for (let x = 6; x < W; x += 8) {
      ctx.fillRect(x, y, 3, 3);
    }
  }

  ctx.font = '900 108px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Blue team score (left)
  ctx.shadowColor = '#38b6ff';
  ctx.shadowBlur = 18;
  ctx.fillStyle = '#5cd4ff';
  ctx.fillText(String(scoreBlue), W * 0.25, H * 0.54);

  // Center dash
  ctx.shadowBlur = 6;
  ctx.fillStyle = '#b4c6dc';
  ctx.fillText('-', W * 0.5, H * 0.50);

  // Red team score (right)
  ctx.shadowColor = '#ff4252';
  ctx.shadowBlur = 18;
  ctx.fillStyle = '#ff6370';
  ctx.fillText(String(scoreRed), W * 0.75, H * 0.54);
  ctx.shadowBlur = 0;
}

/**
 * Self-contained Sunset Harbor Waterfront Arena:
 * - Loads and tiles our Blender 5.1 sculpted modular White/Navy + Bevel-Cut Cyan Glass wall GLBs
 *   and stylized rounded white Goal Arch GLBs cleanly around the exact 27m x 42m pitch!
 * - Mounts a live diegetic `0 - 0` LED scoreboard above the North goal.
 * - Surrounds the arena with Image 2's open-air Sunset Harbor skyline dome + shimmering water
 *   + twin white sail-fabric canopy side grandstands!
 */
export class HarborArena {
  readonly group = new THREE.Group();
  private readonly scoreCanvas: HTMLCanvasElement;
  private readonly scoreTex: THREE.CanvasTexture;
  private lastBlue = -1;
  private lastRed = -1;

  constructor(parent: THREE.Group) {
    parent.add(this.group);
    this.group.visible = false;

    this.scoreCanvas = document.createElement('canvas');
    this.scoreCanvas.width = 512;
    this.scoreCanvas.height = 192;
    this.scoreTex = new THREE.CanvasTexture(this.scoreCanvas);
    this.scoreTex.colorSpace = THREE.SRGBColorSpace;
    this.updateScore(0, 0);

    this.buildSkyAndCanopyStands();
    this.buildPaintedHarborBackdrop();
    this.buildDiegeticGoalScoreboard();
    void this.loadBlenderWallKit();
  }

  updateScore(scoreBlue: number, scoreRed: number): void {
    if (scoreBlue === this.lastBlue && scoreRed === this.lastRed) return;
    this.lastBlue = scoreBlue;
    this.lastRed = scoreRed;
    renderScoreboardCanvas(this.scoreCanvas, scoreBlue, scoreRed);
    this.scoreTex.needsUpdate = true;
  }

  private buildSkyAndCanopyStands(): void {
    // 1. Open-air Sunset Harbor 360-degree sky & bay horizon dome (fog: false so the sunset glows vividly!)
    const skyTex = createSunsetHarborSkyTexture();
    const skyMat = new THREE.MeshBasicMaterial({
      map: skyTex,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(118, 48, 24), skyMat);
    // Rotate so u = 0.5 (sunset glow) sits right behind the North (-Z) goal!
    skyDome.rotation.y = Math.PI * 0.5;
    skyDome.position.y = 4.5;
    skyDome.renderOrder = -2;
    this.group.add(skyDome);

    // 2. Shimmering dusk bay water plane stretching out beyond the harbor pier
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x3b4d78,
      metalness: 0.55,
      roughness: 0.24,
    });
    const waterPlane = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), waterMat);
    waterPlane.rotation.x = -Math.PI * 0.5;
    waterPlane.position.y = -1.6;
    this.group.add(waterPlane);

    // 3. Pier concrete promenade apron around the stadium
    const pierMat = new THREE.MeshStandardMaterial({
      color: 0x263144,
      metalness: 0.30,
      roughness: 0.72,
    });
    const pier = new THREE.Mesh(new THREE.BoxGeometry(PITCH_HALF_W * 2 + 12, 1.4, PITCH_HALF_L * 2 + 8), pierMat);
    pier.position.y = -0.74;
    pier.receiveShadow = true;
    this.group.add(pier);

    // 4. Twin Open-Air White Sail-Fabric Canopy Side Grandstands (West & East only — North horizon stays 100% open!)
    const crowdTex = createHarborCrowdTexture();
    crowdTex.repeat.set(3.5, 1);
    const crowdMat = new THREE.MeshStandardMaterial({
      map: crowdTex,
      roughness: 0.85,
      metalness: 0.05,
    });
    const standBaseMat = new THREE.MeshStandardMaterial({
      color: 0x27354b,
      roughness: 0.62,
      metalness: 0.35,
    });
    const steelArchMat = new THREE.MeshStandardMaterial({
      color: 0x1e2c44,
      metalness: 0.68,
      roughness: 0.36,
    });
    // Warm sunlit sail-fabric canopy (catches the peach-gold sunset underneath!)
    const sailMat = new THREE.MeshStandardMaterial({
      color: 0xf4e4da,
      emissive: new THREE.Color(0xffb48a),
      emissiveIntensity: 0.14,
      roughness: 0.55,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff0d4 });

    for (const side of [-1, 1]) {
      const standGroup = new THREE.Group();
      const baseX = side * (PITCH_HALF_W + 2.35);
      standGroup.position.set(baseX, 0, 0);

      // Low retaining wall + raked stylized bleachers
      const retaining = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.5, 36.0), standBaseMat);
      retaining.position.set(side * 0.5, 0.75, 0);
      standGroup.add(retaining);

      const bleachers = new THREE.Mesh(new THREE.PlaneGeometry(36.0, 7.6), crowdMat);
      bleachers.position.set(side * 3.8, 4.1, 0);
      bleachers.rotation.order = 'YXZ';
      bleachers.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      bleachers.rotation.x = -0.82;
      standGroup.add(bleachers);

      // 3 Sculpted curved white sail-fabric roof bays cleanly arching OVER both West & East bleachers!
      const bayZs = [-11.8, 0.0, 11.8];
      for (const bz of bayZs) {
        // Build a symmetric curved awning slab (arched upward along X, clean on both left & right sides!)
        const sailGeo = new THREE.PlaneGeometry(7.6, 10.8, 12, 2);
        const posAttr = sailGeo.getAttribute('position') as THREE.BufferAttribute;
        for (let vi = 0; vi < posAttr.count; vi++) {
          const lx = posAttr.getX(vi); // -3.8 .. +3.8
          const u = lx / 3.8; // -1 .. +1
          // Graceful upward parabolic sail arch sloping slightly up toward the pitch edge!
          const archZ = Math.cos(u * Math.PI * 0.5) * 1.15 - side * u * 0.75;
          posAttr.setZ(vi, archZ);
        }
        sailGeo.computeVertexNormals();
        const sail = new THREE.Mesh(sailGeo, sailMat);
        sail.rotation.x = -Math.PI * 0.5;
        sail.position.set(side * 4.6, 9.6, bz);
        standGroup.add(sail);

        // Warm under-canopy light bars tucked neatly under the front edge of the awning
        const lightStrip = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 3.4), lampMat);
        lightStrip.position.set(side * 1.2, 9.8, bz);
        standGroup.add(lightStrip);
      }

      // Swept navy steel structural arch ribs supporting the sail canopies
      for (const rz of [-17.6, -5.9, 5.9, 17.6]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.55, 10.0, 0.55), steelArchMat);
        post.position.set(side * 7.8, 5.0, rz);
        post.rotation.z = side * 0.14;
        standGroup.add(post);

        const arm = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.42, 0.48), steelArchMat);
        arm.position.set(side * 4.5, 9.85, rz);
        arm.rotation.z = -side * 0.14;
        standGroup.add(arm);
      }

      this.group.add(standGroup);
    }
  }

  /**
   * Curved wide panoramic Sunset Harbor waterfront backdrop (painterly 16:9 vista wrapped cleanly
   * along a sweeping 115-degree arc behind the North bay — razor-sharp at native res, zero blocky boxes!).
   */
  private buildPaintedHarborBackdrop(): void {
    const texLoader = new THREE.TextureLoader();
    const skyTex = texLoader.load(`${ASSET_BASE}assets/textures/harbor_skyline.jpg`);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    skyTex.anisotropy = 8;

    // Gentle curved panoramic cyclorama cylinder spanning behind the North horizon (radius 92m, arc 118 deg)
    const radius = 92;
    const arcSpan = (118 * Math.PI) / 180;
    const cylHeight = 66;
    // CylinderGeometry theta=0 is +Z; center at PI (-Z, straight behind North goal!)
    const cylGeo = new THREE.CylinderGeometry(
      radius,
      radius,
      cylHeight,
      48,
      1,
      true,
      Math.PI - arcSpan * 0.5,
      arcSpan,
    );
    // Flip UVs horizontally on BackSide so the image reads left-to-right (monorail left, skyline/cranes right!)
    const uvAttr = cylGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setX(i, 1 - uvAttr.getX(i));
    }
    uvAttr.needsUpdate = true;

    const cylMat = new THREE.MeshBasicMaterial({
      map: skyTex,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    const backdrop = new THREE.Mesh(cylGeo, cylMat);
    // Position so the painted horizon (monorail bridge, skyline & cranes) sits cleanly behind the North goal!
    backdrop.position.set(0, 12.0, -4.0);
    backdrop.renderOrder = -1;
    this.group.add(backdrop);
  }

  private buildDiegeticGoalScoreboard(): void {
    // Sleek physical 0 - 0 LED stadium scoreboard perched cleanly above the North Goal Arch!
    const sb = new THREE.Group();
    sb.position.set(0, GOAL_HEIGHT + 1.55, -PITCH_HALF_L - 0.35);

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1d2636,
      metalness: 0.72,
      roughness: 0.38,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0xdce3ee,
      metalness: 0.18,
      roughness: 0.42,
    });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.75, 0.55), frameMat);
    sb.add(chassis);
    const outerRim = new THREE.Mesh(new THREE.BoxGeometry(4.85, 1.95, 0.36), trimMat);
    outerRim.position.z = -0.10;
    sb.add(outerRim);

    // Twin mounting struts down into the goal arch roof
    for (const sx of [-1.45, 1.45]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.85, 0.28), frameMat);
      strut.position.set(sx, -1.10, 0);
      sb.add(strut);
    }

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(4.25, 1.48),
      new THREE.MeshBasicMaterial({ map: this.scoreTex }),
    );
    screen.position.z = 0.29;
    sb.add(screen);

    this.group.add(sb);
  }

  private async loadBlenderWallKit(): Promise<void> {
    const loader = new GLTFLoader();
    try {
      const [straightGltf, cornerGltf, goalGltf] = await Promise.all([
        loader.loadAsync(`${ASSET_BASE}assets/models/wall_harbor_straight.glb`),
        loader.loadAsync(`${ASSET_BASE}assets/models/wall_harbor_corner.glb`),
        loader.loadAsync(`${ASSET_BASE}assets/models/goal_harbor.glb`),
      ]);

      const prepModel = (root: THREE.Object3D) => {
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            const mat = m.material as THREE.MeshStandardMaterial;
            if (mat && mat.name === 'HarborCyanGlass') {
              mat.transparent = true;
              mat.opacity = 0.26;
              mat.depthWrite = false;
              mat.side = THREE.DoubleSide;
              m.renderOrder = 4;
            } else {
              m.castShadow = true;
              m.receiveShadow = true;
            }
          }
        });
      };

      prepModel(straightGltf.scene);
      prepModel(cornerGltf.scene);
      prepModel(goalGltf.scene);

      // Helper to clone a wall piece cleanly
      const placeStraight = (x: number, z: number, rotY: number, scaleX = 1.0) => {
        const inst = straightGltf.scene.clone(true);
        inst.position.set(x, 0, z);
        inst.rotation.y = rotY;
        inst.scale.set(scaleX, 1, 1);
        this.group.add(inst);
      };

      const placeCorner = (x: number, z: number, rotY: number) => {
        const inst = cornerGltf.scene.clone(true);
        inst.position.set(x, 0, z);
        inst.rotation.y = rotY;
        this.group.add(inst);
      };

      // 1. Place all 4 Blender-sculpted 90-degree Corner Modules cleanly at the pitch corners!
      placeCorner(-PITCH_HALF_W, PITCH_HALF_L, 0); // South-West
      placeCorner(PITCH_HALF_W, PITCH_HALF_L, Math.PI * 0.5); // South-East
      placeCorner(PITCH_HALF_W, -PITCH_HALF_L, Math.PI); // North-East
      placeCorner(-PITCH_HALF_W, -PITCH_HALF_L, -Math.PI * 0.5); // North-West

      // 2. Tile 7 long 4.5m Straight Modules along West & East sidewalls (spans 33.0m between the two 4.5m corner legs -> 9 total bays matching 9 deck rows 1:1!)
      const sideSpan = PITCH_HALF_L * 2 - 9.0; // 33.0m
      const sideCount = 7;
      const sideStep = sideSpan / sideCount; // ~4.714m
      const sideScaleX = sideStep / 4.5; // 1.0476x exact snap!
      for (const side of [-1, 1]) {
        const rotY = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        for (let i = 0; i < sideCount; i++) {
          const z = -(PITCH_HALF_L - 4.5) + (i + 0.5) * sideStep;
          placeStraight(side * PITCH_HALF_W, z, rotY, sideScaleX);
        }
      }

      // 3. Tile 1 long Straight Module on each flank of both North & South Endwalls (2 total long bays per side of goal, exact Image 2 rhythm!)
      const flankStart = GOAL_HALF_W + 0.58; // 3.98m (flush against sculpted goal arch cheeks!)
      const flankEnd = PITCH_HALF_W - 4.5; // 9.00m (flush against 4.5m corner leg!)
      const flankSpan = flankEnd - flankStart; // 5.02m
      const flankScaleX = flankSpan / 4.5;
      for (const endSign of [-1, 1]) {
        const rotY = endSign < 0 ? Math.PI : 0;
        for (const sx of [-1, 1]) {
          placeStraight(sx * (flankStart + flankSpan * 0.5), endSign * PITCH_HALF_L, rotY, flankScaleX);
        }
      }

      // 4. Place Blender-sculpted Goal Arch at North (-Z = Red) & South (+Z = Blue)!
      const northGoal = goalGltf.scene.clone(true);
      northGoal.position.set(0, 0, -PITCH_HALF_L);
      northGoal.rotation.y = Math.PI;
      this.group.add(northGoal);

      // Clone South goal and recolor crimson accents -> Cobalt Blue for Brutal Deluxe's end!
      const southGoal = goalGltf.scene.clone(true);
      southGoal.position.set(0, 0, PITCH_HALF_L);
      southGoal.rotation.y = 0;
      southGoal.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          const orig = m.material as THREE.MeshStandardMaterial;
          if (!orig) return;
          if (orig.name === 'HarborBanner') {
            const bm = orig.clone();
            bm.color.setHex(0x2878e8);
            m.material = bm;
          } else if (orig.name === 'HarborGoalBack') {
            const sm = orig.clone();
            sm.color.setHex(0x13284a);
            m.material = sm;
          } else if (orig.name === 'HarborRedLED') {
            const lm = orig.clone();
            lm.color.setHex(0x38b6ff);
            lm.emissive.setHex(0x38b6ff);
            m.material = lm;
          }
        }
      });
      this.group.add(southGoal);
    } catch (err) {
      console.error('[HarborArena] Failed to load Blender wall kit GLBs:', err);
    }
  }
}
