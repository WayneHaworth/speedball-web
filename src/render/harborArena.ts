import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  GOAL_HALF_W,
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
 * Clean, understated stylized indoor crowd texture for the compact 5-row terraced stands.
 */
function createIndoorCrowdRowTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 64;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const rng = makeRng(6210);

  ctx.clearRect(0, 0, W, H);
  const shirtCols = ['#3d72b8', '#b8424d', '#c49648', '#8d9cb2', '#4a7f8c', '#6a5b94', '#38465c'];

  for (let x = 14; x < W - 14; x += 20) {
    // Clean aisle gap in center
    if (Math.abs(x - W * 0.5) < 26) continue;
    if (rng() < 0.16) continue;
    const jx = x + (rng() - 0.5) * 5;
    const jy = H * 0.62 + (rng() - 0.5) * 4;

    // Stylized seated torso/shoulders
    ctx.fillStyle = shirtCols[Math.floor(rng() * shirtCols.length)];
    ctx.beginPath();
    ctx.ellipse(jx, jy + 8, 7.5, 11.5, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(jx - 7.5, jy + 8, 15, H - (jy + 8));

    // Stylized head
    ctx.fillStyle = rng() > 0.4 ? '#c49e88' : '#85624e';
    ctx.beginPath();
    ctx.arc(jx, jy - 8, 5.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

interface GlassNode {
  x: number;
  z: number;
  nx: number;
  nz: number;
  h: number;
}

/**
 * Builds ONE continuous, ultra-transparent angled cyan energy glass ribbon + razor-sharp glowing
 * top rim along one half of the arena perimeter (North Goal -> Corner -> Sidewall -> Corner -> South Goal).
 * Sweeps cleanly UP taller in front of the side grandstands and steps cleanly down across the ends!
 */
function buildContinuousGlassHalf(parent: THREE.Group, side: -1 | 1): void {
  const baseY = 2.02; // Sits directly in the top glass channel of our 2.05m Blender parapet!
  const outBase = 0.84; // Aligns cleanly with the outer glass track on the broad 1.15m parapet shelf!
  const flareTan = Math.tan((16 * Math.PI) / 180);

  const gx = side * (GOAL_HALF_W + 1.06); // starts flush at the sculpted white goal arch cheek
  const ex = side * (PITCH_HALF_W + outBase);
  const ezN = -(PITCH_HALF_L + outBase);
  const ezS = PITCH_HALF_L + outBase;

  const hEnd = 1.08; // Sleek lower height across the North & South ends
  const hSide = 1.95; // Taller sweeping height shielding the compact side grandstands!

  // Ordered points from North Goal -> NE/NW corner -> along sidewall -> SE/SW corner -> South Goal
  const nodes: GlassNode[] = [
    { x: gx, z: ezN, nx: 0, nz: -1, h: hEnd },
    { x: side * (PITCH_HALF_W - 2.6), z: ezN, nx: 0, nz: -1, h: hEnd },
    // Smooth diagonal step-up right around the corner!
    { x: ex, z: ezN, nx: side * Math.SQRT1_2, nz: -Math.SQRT1_2, h: hSide * 0.82 },
    { x: ex, z: -(PITCH_HALF_L - 3.6), nx: side, nz: 0, h: hSide },
    { x: ex, z: 0, nx: side, nz: 0, h: hSide },
    { x: ex, z: PITCH_HALF_L - 3.6, nx: side, nz: 0, h: hSide },
    { x: ex, z: ezS, nx: side * Math.SQRT1_2, nz: Math.SQRT1_2, h: hSide * 0.82 },
    { x: side * (PITCH_HALF_W - 2.6), z: ezS, nx: 0, nz: 1, h: hEnd },
    { x: gx, z: ezS, nx: 0, nz: 1, h: hEnd },
  ];

  // Build smooth quad-strip glass pane geometry
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const topEdgePts: THREE.Vector3[] = [];
  const botEdgePts: THREE.Vector3[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const flare = n.h * flareTan;
    const bx = n.x;
    const by = baseY;
    const bz = n.z;
    const tx = n.x + n.nx * flare;
    const ty = baseY + n.h;
    const tz = n.z + n.nz * flare;

    positions.push(bx, by, bz, tx, ty, tz);
    uvs.push(i / (nodes.length - 1), 0, i / (nodes.length - 1), 1);
    botEdgePts.push(new THREE.Vector3(bx, by + 0.03, bz));
    topEdgePts.push(new THREE.Vector3(tx, ty, tz));
  }

  for (let i = 0; i < nodes.length - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, d, a, d, b);
  }

  const glassGeo = new THREE.BufferGeometry();
  glassGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  glassGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  glassGeo.setIndex(indices);
  glassGeo.computeVertexNormals();

  // Ultra-clear tinted cyan energy glass (~11% opacity — crisp & airy, NEVER milky!)
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x62d4ff,
    emissive: new THREE.Color(0x1f88c8),
    emissiveIntensity: 0.25,
    metalness: 0.15,
    roughness: 0.06,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.renderOrder = 4;
  parent.add(glassMesh);

  // Razor-sharp continuous glowing cyan top rim tube + subtle bottom edge line!
  const rimMat = new THREE.MeshBasicMaterial({ color: 0x70ecff });
  const rimSoftMat = new THREE.MeshBasicMaterial({
    color: 0x52d8ff,
    transparent: true,
    opacity: 0.55,
  });

  for (let i = 0; i < topEdgePts.length - 1; i++) {
    const p0 = topEdgePts[i];
    const p1 = topEdgePts[i + 1];
    const segLen = p0.distanceTo(p1);
    if (segLen < 0.05) continue;
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, segLen, 8), rimMat);
    tube.position.copy(p0).add(p1).multiplyScalar(0.5);
    tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p1.clone().sub(p0).normalize());
    parent.add(tube);

    const b0 = botEdgePts[i];
    const b1 = botEdgePts[i + 1];
    const bLen = b0.distanceTo(b1);
    const bTube = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, bLen, 6), rimSoftMat);
    bTube.position.copy(b0).add(b1).multiplyScalar(0.5);
    bTube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b1.clone().sub(b0).normalize());
    parent.add(bTube);
  }

  // Crisp glowing cyan vertical edge posts at the goal cheek ends and corner transitions!
  for (const idx of [0, 2, 6, 8]) {
    const b = botEdgePts[idx];
    const t = topEdgePts[idx];
    const len = b.distanceTo(t);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, len, 8), rimMat);
    post.position.copy(b).add(t).multiplyScalar(0.5);
    post.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), t.clone().sub(b).normalize());
    parent.add(post);
  }
}

/**
 * Pro Indoor Arena:
 * - Monumental 2.05m-tall, 8.5m-long Blender 5.1 sculpted pearl-white & cobalt-navy parapet walls
 * - ONE continuous ultra-clear 16-deg angled cyan energy glass ribbon with razor-sharp glowing top edge
 * - Clean sculpted rounded pearl-white Goal Arches with flush front-mounted crimson/blue banners (no boxy scoreboard!)
 * - Compact 5-row 3D-stepped terraced indoor grandstands + sculpted curved arch canopies + vaulted indoor stadium roof!
 */
export class HarborArena {
  readonly group = new THREE.Group();

  constructor(parent: THREE.Group) {
    parent.add(this.group);
    this.group.visible = false;

    this.buildContinuousGlass();
    this.buildCompactIndoorStadium();
    void this.loadBlenderWallKit();
  }

  // Retained for clean ArenaScene API compatibility (no boxy scoreboard blocking the goal arch!)
  updateScore(_scoreBlue: number, _scoreRed: number): void {
    // Score is cleanly displayed on the sleek HUD scoreboard while keeping the sculpted Goal Arch pure!
  }

  private buildContinuousGlass(): void {
    buildContinuousGlassHalf(this.group, -1);
    buildContinuousGlassHalf(this.group, 1);
  }

  private buildCompactIndoorStadium(): void {
    const crowdRowTex = createIndoorCrowdRowTexture();
    crowdRowTex.repeat.set(4.5, 1);
    const crowdCardMat = new THREE.MeshStandardMaterial({
      map: crowdRowTex,
      transparent: true,
      alphaTest: 0.35,
      roughness: 0.85,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });

    const stepMat = new THREE.MeshStandardMaterial({
      color: 0x263144,
      roughness: 0.72,
      metalness: 0.25,
    });
    const riserMat = new THREE.MeshStandardMaterial({
      color: 0x161e2c,
      roughness: 0.78,
      metalness: 0.30,
    });
    const archMat = new THREE.MeshStandardMaterial({
      color: 0x1a263b,
      metalness: 0.72,
      roughness: 0.36,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xd8e0ec,
      emissive: new THREE.Color(0x98b4dc),
      emissiveIntensity: 0.08,
      roughness: 0.48,
      metalness: 0.14,
      side: THREE.DoubleSide,
    });
    const wallShellMat = new THREE.MeshStandardMaterial({
      color: 0x111927,
      roughness: 0.82,
      metalness: 0.35,
    });
    const trussMat = new THREE.MeshStandardMaterial({
      color: 0x172030,
      metalness: 0.68,
      roughness: 0.46,
    });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xeef6ff });
    const accentBlueMat = new THREE.MeshBasicMaterial({ color: 0x42b8ff, transparent: true, opacity: 0.55 });
    const accentRedMat = new THREE.MeshBasicMaterial({ color: 0xff4a5c, transparent: true, opacity: 0.55 });

    // --- 1. COMPACT 5-ROW 3D-STEPPED TERRACED SIDE GRANDSTANDS + SCULPTED CURVED ARCH CANOPIES ---
    const rows = 5;
    const stepDepth = 1.15;
    const stepRise = 0.72;
    const standLen = 36.0;

    for (const side of [-1, 1]) {
      const stand = new THREE.Group();
      const baseX = side * (PITCH_HALF_W + 1.55);
      stand.position.set(baseX, 0, 0);

      // Real 3D concrete terraced seating steps (compact 5 rows nestled right behind the 2.05m parapet!)
      for (let r = 0; r < rows; r++) {
        const rx = side * (0.75 + r * stepDepth);
        const ry = 2.05 + r * stepRise;

        const tread = new THREE.Mesh(new THREE.BoxGeometry(stepDepth + 0.08, 0.16, standLen), stepMat);
        tread.position.set(rx, ry, 0);
        tread.receiveShadow = true;
        stand.add(tread);

        const riser = new THREE.Mesh(new THREE.BoxGeometry(0.14, stepRise, standLen), riserMat);
        riser.position.set(rx - side * (stepDepth * 0.48), ry - stepRise * 0.5, 0);
        stand.add(riser);

        // Stylized crowd silhouettes seated cleanly ON each real 3D concrete step!
        const rowCard = new THREE.Mesh(new THREE.PlaneGeometry(standLen - 1.2, 0.88), crowdCardMat);
        rowCard.position.set(rx + side * 0.05, ry + 0.46, 0);
        rowCard.rotation.y = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
        stand.add(rowCard);
      }

      // Upper concourse walkway & dark architectural stadium outer backdrop wall behind the 5 rows
      const backX = side * (0.75 + rows * stepDepth + 0.9);
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(1.4, 18.0, PITCH_HALF_L * 2 + 24), wallShellMat);
      backWall.position.set(backX + side * 1.4, 9.0, 0);
      stand.add(backWall);

      const upperWalk = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.35, PITCH_HALF_L * 2 + 20), stepMat);
      upperWalk.position.set(backX - side * 0.2, 2.05 + rows * stepRise, 0);
      stand.add(upperWalk);

      // Sleek curved indoor architectural canopy bays + sculpted dark-navy arch ribs (concept signature!)
      const bayZs = [-12.0, 0.0, 12.0];
      for (const bz of bayZs) {
        const canopyGeo = new THREE.PlaneGeometry(7.2, 11.4, 12, 2);
        const pAttr = canopyGeo.getAttribute('position') as THREE.BufferAttribute;
        for (let vi = 0; vi < pAttr.count; vi++) {
          const lx = pAttr.getX(vi);
          const u = lx / 3.6;
          const archZ = Math.cos(u * Math.PI * 0.5) * 1.25 - side * u * 0.65;
          pAttr.setZ(vi, archZ);
        }
        canopyGeo.computeVertexNormals();
        const canopy = new THREE.Mesh(canopyGeo, canopyMat);
        canopy.rotation.x = -Math.PI * 0.5;
        canopy.position.set(side * 4.4, 9.2, bz);
        stand.add(canopy);

        // Recessed twin warm-white LED stadium light pods tucked cleanly under the canopy front lip
        for (const lz of [-2.8, 2.8]) {
          const pod = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 2.8), lampMat);
          pod.position.set(side * 1.35, 9.25, bz + lz);
          stand.add(pod);
        }
      }

      // Sculpted curved dark-navy arch rib frames supporting the canopy bays!
      for (const rz of [-18.0, -6.0, 6.0, 18.0]) {
        const archPts = [
          new THREE.Vector3(side * 7.8, 5.4, rz),
          new THREE.Vector3(side * 7.4, 9.2, rz),
          new THREE.Vector3(side * 4.2, 10.6, rz),
          new THREE.Vector3(side * 0.7, 9.5, rz),
        ];
        const curve = new THREE.CatmullRomCurve3(archPts);
        const rib = new THREE.Mesh(new THREE.TubeGeometry(curve, 20, 0.34, 8, false), archMat);
        stand.add(rib);
      }

      this.group.add(stand);
    }

    // --- 2. NORTH END COMPACT TERRACED INDOOR STAND + ARCHITECTURAL BACKDROP WALL (NO SUNSET SKY!) ---
    const northCrowdTex = createIndoorCrowdRowTexture();
    northCrowdTex.repeat.set(3.2, 1);
    const northCrowdMat = new THREE.MeshStandardMaterial({
      map: northCrowdTex,
      transparent: true,
      alphaTest: 0.35,
      roughness: 0.85,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });

    const northStand = new THREE.Group();
    const northBaseZ = -(PITCH_HALF_L + 3.2);
    northStand.position.set(0, 0, northBaseZ);

    const northW = PITCH_HALF_W * 2 + 12;
    for (let r = 0; r < rows; r++) {
      const rz = -(0.6 + r * stepDepth);
      const ry = 2.3 + r * stepRise;
      const tread = new THREE.Mesh(new THREE.BoxGeometry(northW, 0.16, stepDepth + 0.08), stepMat);
      tread.position.set(0, ry, rz);
      northStand.add(tread);

      const riser = new THREE.Mesh(new THREE.BoxGeometry(northW, stepRise, 0.14), riserMat);
      riser.position.set(0, ry - stepRise * 0.5, rz + stepDepth * 0.48);
      northStand.add(riser);

      const card = new THREE.Mesh(new THREE.PlaneGeometry(northW - 2.0, 0.88), northCrowdMat);
      card.position.set(0, ry + 0.46, rz - 0.05);
      northStand.add(card);
    }

    // Clean dark architectural indoor arena end-wall + upper concourse fascia ribbon behind North stands
    const northBackZ = -(0.6 + rows * stepDepth + 2.2);
    const northBackWall = new THREE.Mesh(new THREE.BoxGeometry(northW + 10, 22.0, 1.8), wallShellMat);
    northBackWall.position.set(0, 11.0, northBackZ);
    northStand.add(northBackWall);

    const northFascia = new THREE.Mesh(new THREE.BoxGeometry(northW + 4, 1.35, 0.9), archMat);
    northFascia.position.set(0, 8.8, northBackZ + 1.0);
    northStand.add(northFascia);

    const northAccent = new THREE.Mesh(new THREE.BoxGeometry(northW - 4, 0.12, 0.12), accentRedMat);
    northAccent.position.set(0, 8.2, northBackZ + 1.48);
    northStand.add(northAccent);

    // Subtle North overhead floodlight bank
    for (const lx of [-10.0, 0.0, 10.0]) {
      const bank = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.9, 0.5), trussMat);
      bank.position.set(lx, 14.2, northBackZ + 2.4);
      bank.rotation.x = 0.45;
      northStand.add(bank);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 0.55), lampMat);
      face.position.set(lx, 14.08, northBackZ + 2.66);
      face.rotation.x = 0.45;
      northStand.add(face);
    }
    this.group.add(northStand);

    // Subtle dark South back wall well behind the broadcast camera (so 360-deg orbit stays enclosed!)
    const southBackWall = new THREE.Mesh(new THREE.BoxGeometry(northW + 14, 22.0, 1.8), wallShellMat);
    southBackWall.position.set(0, 11.0, PITCH_HALF_L + 15.0);
    this.group.add(southBackWall);

    const southAccent = new THREE.Mesh(new THREE.BoxGeometry(northW - 4, 0.12, 0.12), accentBlueMat);
    southAccent.position.set(0, 8.2, PITCH_HALF_L + 14.05);
    this.group.add(southAccent);

    // --- 3. VAULTED INDOOR STADIUM ROOF TRUSSES & OVERHEAD LIGHT GIRDERS ---
    for (const tz of [-16.0, -5.5, 5.5, 16.0]) {
      const girder = new THREE.Mesh(new THREE.BoxGeometry(PITCH_HALF_W * 2 + 18, 0.75, 0.85), trussMat);
      girder.position.set(0, 21.8, tz);
      this.group.add(girder);
    }
    for (const tx of [-12.0, 12.0]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.65, PITCH_HALF_L * 2 + 20), trussMat);
      rail.position.set(tx, 22.3, 0);
      this.group.add(rail);
    }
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
            m.castShadow = true;
            m.receiveShadow = true;
          }
        });
      };

      prepModel(straightGltf.scene);
      prepModel(cornerGltf.scene);
      prepModel(goalGltf.scene);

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

      // 1. Place all 4 Monumental 90-degree Corner Modules (4.5m leg each way)
      placeCorner(-PITCH_HALF_W, PITCH_HALF_L, 0); // South-West
      placeCorner(PITCH_HALF_W, PITCH_HALF_L, Math.PI * 0.5); // South-East
      placeCorner(PITCH_HALF_W, -PITCH_HALF_L, Math.PI); // North-East
      placeCorner(-PITCH_HALF_W, -PITCH_HALF_L, -Math.PI * 0.5); // North-West

      // 2. Tile ONLY 4 LONG 8.25m Straight Modules along each sidewall (clean, grand, monumental!)
      const sideSpan = PITCH_HALF_L * 2 - 9.0; // 33.0m between the two 4.5m corner legs
      const sideCount = 4;
      const sideStep = sideSpan / sideCount; // 8.25m per sweeping bay!
      const sideScaleX = sideStep / 8.5; // ~0.9706x exact snap!
      for (const side of [-1, 1]) {
        const rotY = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        for (let i = 0; i < sideCount; i++) {
          const z = -(PITCH_HALF_L - 4.5) + (i + 0.5) * sideStep;
          placeStraight(side * PITCH_HALF_W, z, rotY, sideScaleX);
        }
      }

      // 3. Tile 1 clean bay on each flank between the broad Goal Arch cheek (4.42m) and Corner leg (9.00m)
      const flankStart = GOAL_HALF_W + 1.02; // 4.42m
      const flankEnd = PITCH_HALF_W - 4.5; // 9.00m
      const flankSpan = flankEnd - flankStart; // 4.58m
      const flankScaleX = flankSpan / 8.5;
      for (const endSign of [-1, 1]) {
        const rotY = endSign < 0 ? Math.PI : 0;
        for (const sx of [-1, 1]) {
          placeStraight(sx * (flankStart + flankSpan * 0.5), endSign * PITCH_HALF_L, rotY, flankScaleX);
        }
      }

      // 4. Place Monumental Sculpted White Goal Arches with FLUSH front-mounted crimson/blue banners!
      const northGoal = goalGltf.scene.clone(true);
      northGoal.position.set(0, 0, -PITCH_HALF_L);
      northGoal.rotation.y = Math.PI;
      this.group.add(northGoal);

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
      console.error('[ProArena] Failed to load Blender wall kit GLBs:', err);
    }
  }
}
