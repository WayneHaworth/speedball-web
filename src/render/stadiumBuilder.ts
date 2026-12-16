import * as THREE from 'three';
import {
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../sim/constants.ts';

function makeRng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface PathSample {
  x: number;
  z: number;
  /** Outward unit normal in XZ */
  nx: number;
  nz: number;
  /** Arc length from start of polyline */
  s: number;
}

/**
 * Generates one smooth half-loop (West or East) of a rounded-rectangle hockey rink,
 * running from the North goal post around the curved corners & straightaway to the South goal post.
 */
function buildRinkSidePath(
  side: -1 | 1,
  hw: number,
  hl: number,
  cornerR: number,
  goalGapHalfW: number,
): PathSample[] {
  const pts: { x: number; z: number; nx: number; nz: number }[] = [];
  const push = (x: number, z: number, nx: number, nz: number) => {
    pts.push({ x, z, nx, nz });
  };

  const cX = side * (hw - cornerR);
  const cZN = -(hl - cornerR);
  const cZS = hl - cornerR;

  // 1. North end straight segment from goal post outward to North corner tangent
  const straightEndSteps = 6;
  const xStart = side * goalGapHalfW;
  const xCorner = side * (hw - cornerR);
  for (let i = 0; i <= straightEndSteps; i++) {
    const t = i / straightEndSteps;
    push(xStart + (xCorner - xStart) * t, -hl, 0, -1);
  }

  // 2. North curved corner arc (90 deg smooth hockey-rink radius)
  const arcSteps = 16;
  for (let i = 1; i <= arcSteps; i++) {
    const t = i / arcSteps;
    const ang = t * (Math.PI * 0.5); // 0 -> PI/2
    const nx = side * Math.sin(ang);
    const nz = -Math.cos(ang);
    push(cX + nx * cornerR, cZN + nz * cornerR, nx, nz);
  }

  // 3. Long straightaway along West/East touchline
  const sideSteps = 18;
  for (let i = 1; i <= sideSteps; i++) {
    const t = i / sideSteps;
    const z = cZN + (cZS - cZN) * t;
    push(side * hw, z, side, 0);
  }

  // 4. South curved corner arc
  for (let i = 1; i <= arcSteps; i++) {
    const t = i / arcSteps;
    const ang = t * (Math.PI * 0.5);
    const nx = side * Math.cos(ang);
    const nz = Math.sin(ang);
    push(cX + nx * cornerR, cZS + nz * cornerR, nx, nz);
  }

  // 5. South end straight segment inward to South goal post
  for (let i = 1; i <= straightEndSteps; i++) {
    const t = i / straightEndSteps;
    push(xCorner + (xStart - xCorner) * t, hl, 0, 1);
  }

  // If side === -1, reverse ordering so every swept triangle maintains consistent outward winding!
  if (side < 0) pts.reverse();

  // Compute cumulative arc length
  const out: PathSample[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    }
    out.push({ ...pts[i], s });
  }
  return out;
}

/**
 * Generates a full closed 360-degree rounded-stadium oval path (zero corner seams or gaps!).
 */
function buildClosedOvalPath(hw: number, hl: number, cornerR: number, arcSegs = 18): PathSample[] {
  const pts: { x: number; z: number; nx: number; nz: number }[] = [];
  const r = Math.min(cornerR, hw - 0.5, hl - 0.5);
  const cx = hw - r;
  const cz = hl - r;

  // Traverse clockwise in XZ (+X right, +Z down): North-East -> South-East -> South-West -> North-West
  const corners: { cx: number; cz: number; a0: number; a1: number }[] = [
    { cx: cx, cz: -cz, a0: -Math.PI * 0.5, a1: 0 }, // NE: (0,-1) -> (1,0)
    { cx: cx, cz: cz, a0: 0, a1: Math.PI * 0.5 }, // SE: (1,0) -> (0,1)
    { cx: -cx, cz: cz, a0: Math.PI * 0.5, a1: Math.PI }, // SW: (0,1) -> (-1,0)
    { cx: -cx, cz: -cz, a0: Math.PI, a1: Math.PI * 1.5 }, // NW: (-1,0) -> (0,-1)
  ];

  for (let c = 0; c < 4; c++) {
    const cur = corners[c];
    for (let i = 0; i <= arcSegs; i++) {
      const t = i / arcSegs;
      const a = cur.a0 + (cur.a1 - cur.a0) * t;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      pts.push({ x: cur.cx + nx * r, z: cur.cz + nz * r, nx, nz });
    }
  }

  const out: PathSample[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    out.push({ ...pts[i], s });
  }
  return out;
}

/**
 * Sweeps a 2D cross-section profile `[outwardOffset, heightY][]` smoothly along a PathSample[]
 * polyline (open or closed) to produce crisp curved stadium walls, glass panels, rails & seating bowls!
 */
function buildSweptProfileGeometry(
  path: PathSample[],
  profile: [number, number][],
  closed: boolean,
  uScale = 0.25,
): THREE.BufferGeometry {
  const nPath = path.length;
  const nProf = profile.length;
  const ringCount = closed ? nPath + 1 : nPath;

  // Profile arc length for clean V coordinates
  const profV: number[] = [0];
  let totalProfLen = 0;
  for (let j = 1; j < nProf; j++) {
    totalProfLen += Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]);
    profV.push(totalProfLen);
  }
  const invProf = totalProfLen > 0.0001 ? 1 / totalProfLen : 1;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const totalArc = path[nPath - 1].s + (closed ? Math.hypot(path[0].x - path[nPath - 1].x, path[0].z - path[nPath - 1].z) : 0);

  for (let i = 0; i < ringCount; i++) {
    const p = path[i % nPath];
    const u = (i === nPath ? totalArc : p.s) * uScale;
    for (let j = 0; j < nProf; j++) {
      const [out, y] = profile[j];
      positions.push(p.x + p.nx * out, y, p.z + p.nz * out);
      uvs.push(u, profV[j] * invProf);
    }
  }

  for (let i = 0; i < ringCount - 1; i++) {
    const r0 = i * nProf;
    const r1 = (i + 1) * nProf;
    for (let j = 0; j < nProf - 1; j++) {
      const a = r0 + j;
      const b = r1 + j;
      const c = r1 + j + 1;
      const d = r0 + j + 1;
      indices.push(a, b, c, a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sleek brushed titanium dasher-board PBR texture (matte dark silver/charcoal plates,
 * subtle horizontal machined seams, soft lower kick scuffs — ZERO loud neon!).
 */
function createDasherTextures(): { albedo: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const W = 512;
  const H = 256;
  const rng = makeRng(4411);

  const alb = document.createElement('canvas');
  alb.width = W;
  alb.height = H;
  const ctx = alb.getContext('2d')!;

  const rgh = document.createElement('canvas');
  rgh.width = W;
  rgh.height = H;
  const rctx = rgh.getContext('2d')!;

  // Smooth machined satin titanium gradient (darker kick skirt -> sleek slate mid -> brushed silver sill)
  const g = ctx.createLinearGradient(0, H, 0, 0);
  g.addColorStop(0.0, '#1f2631');
  g.addColorStop(0.22, '#2d3745');
  g.addColorStop(0.26, '#485466');
  g.addColorStop(0.68, '#536073');
  g.addColorStop(0.74, '#242c38');
  g.addColorStop(0.84, '#6a778a');
  g.addColorStop(1.0, '#4a5668');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  rctx.fillStyle = '#888888';
  rctx.fillRect(0, 0, W, H);

  // Subtle brushed metal horizontal streaks
  for (let i = 0; i < 420; i++) {
    const x = rng() * W;
    const y = rng() * H;
    const len = 30 + rng() * 140;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(215,230,245,0.035)' : 'rgba(10,14,22,0.045)';
    ctx.fillRect(x, y, len, 1.2);
    rctx.fillStyle = rng() > 0.5 ? 'rgba(110,110,110,0.14)' : 'rgba(170,170,170,0.14)';
    rctx.fillRect(x, y, len, 1.6);
  }

  // Crisp vertical panel joints
  for (const sx of [0, W * 0.5]) {
    ctx.fillStyle = 'rgba(12, 16, 24, 0.72)';
    ctx.fillRect(sx, 0, 3, H);
    ctx.fillStyle = 'rgba(205, 222, 240, 0.16)';
    ctx.fillRect(sx + 3, 0, 1.5, H);
  }

  // Subtle rubber/steel kick marks along bottom kick skirt
  for (let i = 0; i < 28; i++) {
    const sx = rng() * W;
    const sy = H * 0.76 + rng() * (H * 0.22);
    ctx.fillStyle = `rgba(12, 15, 20, ${0.08 + rng() * 0.10})`;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 8 + rng() * 16, 2.5 + rng() * 4, (rng() - 0.5) * 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const albedo = new THREE.CanvasTexture(alb);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = 8;

  const roughness = new THREE.CanvasTexture(rgh);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.ClampToEdgeWrapping;

  return { albedo, roughness };
}

/**
 * Desaturated, photographic atmospheric crowd & stepped bowl texture (Concept B look:
 * dark moody rows with soft naturalistic spectators fading smoothly into cool stadium mist —
 * ZERO cartoon rainbow dots!).
 */
function createPhotorealBowlTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const rng = makeRng(8842);

  // Atmospheric dark concrete seating background
  const bg = ctx.createLinearGradient(0, H, 0, 0);
  bg.addColorStop(0.0, '#101620');
  bg.addColorStop(0.6, '#151d2a');
  bg.addColorStop(1.0, '#0b1018');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const rows = 18;
  const rowH = H / rows;
  const palette = [
    [54, 62, 74],
    [68, 76, 88],
    [42, 50, 62],
    [82, 74, 68],
    [64, 82, 98],
    [94, 66, 66],
    [102, 96, 86],
    [48, 60, 72],
  ];

  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    // Depth-faded concrete riser step
    const shade = 0.72 + (1 - r / rows) * 0.28;
    ctx.fillStyle = `rgb(${Math.round(18 * shade)}, ${Math.round(24 * shade)}, ${Math.round(34 * shade)})`;
    ctx.fillRect(0, y, W, rowH * 0.62);
    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, y + rowH * 0.62, W, rowH * 0.38);

    // Dense, muted, realistically scaled seated crowd silhouettes (varied shoulders/heads)
    for (let x = 5; x < W - 5; x += 7) {
      // Clean wide concrete stair aisles spaced neatly
      const aisleMod = x % 256;
      if (aisleMod < 18 || aisleMod > 238) continue;
      if (rng() < 0.14) continue;
      const [cr, cg, cb] = palette[Math.floor(rng() * palette.length)];
      const lum = (0.55 + rng() * 0.55) * shade;
      const jx = x + (rng() - 0.5) * 2.4;
      const jy = y + rowH * 0.50 + (rng() - 0.5) * 2.2;

      // Jacket / torso
      ctx.fillStyle = `rgba(${Math.round(cr * lum)}, ${Math.round(cg * lum)}, ${Math.round(cb * lum)}, 0.88)`;
      ctx.beginPath();
      ctx.ellipse(jx, jy + 2, 3.2, 3.6, 0, 0, Math.PI * 2);
      ctx.fill();

      // Head
      const headL = (0.65 + rng() * 0.35) * shade;
      ctx.fillStyle = `rgba(${Math.round(108 * headL)}, ${Math.round(98 * headL)}, ${Math.round(94 * headL)}, 0.82)`;
      ctx.beginPath();
      ctx.arc(jx, jy - 2.6, 1.85, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle soft warm-white stair step ticks along aisles
    for (let ax = 0; ax < W; ax += 256) {
      ctx.fillStyle = 'rgba(185, 212, 240, 0.22)';
      ctx.fillRect(ax + 16, y + rowH * 0.55, 2, 2);
      if (ax > 0) ctx.fillRect(ax - 18, y + rowH * 0.55, 2, 2);
    }
  }

  // Soft vertical aisle shadows & subtle overhead vignette so top rows melt into stadium shadow
  for (let ax = 0; ax <= W; ax += 256) {
    ctx.fillStyle = 'rgba(12, 17, 25, 0.45)';
    ctx.fillRect(ax - 14, 0, 28, H);
  }
  const vig = ctx.createLinearGradient(0, 0, 0, H);
  vig.addColorStop(0.0, 'rgba(6, 10, 16, 0.72)');
  vig.addColorStop(0.28, 'rgba(6, 10, 16, 0.12)');
  vig.addColorStop(0.85, 'rgba(6, 10, 16, 0.10)');
  vig.addColorStop(1.0, 'rgba(6, 10, 16, 0.65)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Frosted glowing energy-glass texture for Concept B's sculpted goal pod side/back windows.
 */
function createGoalPodEnergyTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;

  const rad = ctx.createRadialGradient(S * 0.5, S * 0.5, S * 0.05, S * 0.5, S * 0.5, S * 0.62);
  rad.addColorStop(0.0, 'rgba(165, 225, 255, 0.42)');
  rad.addColorStop(0.55, 'rgba(92, 175, 240, 0.24)');
  rad.addColorStop(1.0, 'rgba(160, 220, 255, 0.58)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, S, S);

  // Subtle fine glass grid & frosted plasma wisps
  ctx.strokeStyle = 'rgba(200, 238, 255, 0.16)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= S; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, S);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(S, i);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(220, 245, 255, 0.65)';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, S - 8, S - 8);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds Concept B's sculpted rounded-trapezoid titanium & glowing glass goal pod,
 * recessed cleanly into the rounded hockey-rink end boards!
 */
function buildSculptedGoalPod(
  parent: THREE.Group,
  endSign: -1 | 1,
  silverMat: THREE.MeshStandardMaterial,
  darkMat: THREE.MeshStandardMaterial,
  energyTex: THREE.CanvasTexture,
): void {
  const pod = new THREE.Group();
  const zFront = endSign * PITCH_HALF_L;
  pod.position.set(0, 0, zFront);
  if (endSign < 0) pod.rotation.y = Math.PI; // Local +Z extends outward behind the goal line
  parent.add(pod);

  const gw = GOAL_HALF_W; // 3.4m half-width
  const gh = GOAL_HEIGHT; // 3.2m height
  const gd = GOAL_DEPTH; // 2.8m depth
  const accentHex = endSign < 0 ? 0xff7a82 : 0x7cd4ff;

  // 1. Sculpted beveled outer titanium portal arch (ExtrudeGeometry with real rounded corners & bevels!)
  const outerShape = new THREE.Shape();
  const oW = gw + 0.52;
  const oH = gh + 0.48;
  const rOut = 0.72;
  outerShape.moveTo(-oW, 0);
  outerShape.lineTo(-oW, oH - rOut);
  outerShape.quadraticCurveTo(-oW, oH, -oW + rOut, oH);
  outerShape.lineTo(oW - rOut, oH);
  outerShape.quadraticCurveTo(oW, oH, oW, oH - rOut);
  outerShape.lineTo(oW, 0);
  outerShape.lineTo(gw, 0);
  outerShape.lineTo(gw, gh - 0.35);
  outerShape.quadraticCurveTo(gw, gh, gw - 0.35, gh);
  outerShape.lineTo(-gw + 0.35, gh);
  outerShape.quadraticCurveTo(-gw, gh, -gw, gh - 0.35);
  outerShape.lineTo(-gw, 0);
  outerShape.closePath();

  const archGeo = new THREE.ExtrudeGeometry(outerShape, {
    depth: 0.62,
    bevelEnabled: true,
    bevelThickness: 0.11,
    bevelSize: 0.09,
    bevelSegments: 3,
    curveSegments: 14,
  });
  const frontArch = new THREE.Mesh(archGeo, silverMat);
  frontArch.position.z = -0.04;
  frontArch.castShadow = true;
  frontArch.receiveShadow = true;
  pod.add(frontArch);

  // Rear tapered matching titanium frame rib
  const rearArch = new THREE.Mesh(archGeo, darkMat);
  rearArch.scale.set(0.96, 0.90, 0.65);
  rearArch.position.set(0, 0, gd - 0.38);
  rearArch.castShadow = true;
  pod.add(rearArch);

  // 2. Sculpted outer side/roof structural ribs connecting front & rear frames
  for (const sx of [-1, 1]) {
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, gd), silverMat);
    topRail.position.set(sx * (gw + 0.14), gh + 0.10, gd * 0.5);
    topRail.rotation.x = 0.11;
    pod.add(topRail);

    const botRail = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.26, gd + 0.1), darkMat);
    botRail.position.set(sx * (gw + 0.16), 0.13, gd * 0.5);
    pod.add(botRail);
  }
  const roofCenter = new THREE.Mesh(new THREE.BoxGeometry(gw * 2 + 0.4, 0.18, gd * 0.92), darkMat);
  roofCenter.position.set(0, gh + 0.12, gd * 0.5);
  roofCenter.rotation.x = 0.10;
  pod.add(roofCenter);

  // 3. Glowing frosted energy-glass side windows & rear containment wall (signature Concept B pod look!)
  const energyMat = new THREE.MeshBasicMaterial({
    map: energyTex,
    color: accentHex,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const backWindow = new THREE.Mesh(new THREE.PlaneGeometry(gw * 1.9, gh * 0.86), energyMat);
  backWindow.position.set(0, gh * 0.45, gd - 0.14);
  pod.add(backWindow);

  for (const sx of [-1, 1]) {
    const sideWin = new THREE.Mesh(new THREE.PlaneGeometry(gd - 0.4, gh * 0.86), energyMat);
    sideWin.rotation.y = Math.PI * 0.5;
    sideWin.position.set(sx * (gw + 0.04), gh * 0.46, gd * 0.5);
    pod.add(sideWin);
  }

  // Subtle recessed interior inner rim light (refined cool white-ice, NOT harsh neon!)
  const rimMat = new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.85 });
  const threshold = new THREE.Mesh(new THREE.BoxGeometry(gw * 2, 0.04, 0.12), rimMat);
  threshold.position.set(0, 0.025, 0.04);
  pod.add(threshold);

  const topInnerGlow = new THREE.Mesh(new THREE.BoxGeometry(gw * 1.88, 0.05, 0.08), rimMat);
  topInnerGlow.position.set(0, gh - 0.03, 0.08);
  pod.add(topInnerGlow);
}

/**
 * Builds Concept B's sleek Hockey-Style Rounded Titanium + Tempered Glass Rink Perimeter
 * and sculpted armored goal pods!
 */
export function buildConceptBGlassRink(indoorWallsGroup: THREE.Group): void {
  const dasherTex = createDasherTextures();
  const dasherMat = new THREE.MeshStandardMaterial({
    map: dasherTex.albedo,
    roughnessMap: dasherTex.roughness,
    roughness: 0.62,
    metalness: 0.65,
    side: THREE.DoubleSide,
  });

  const brushedSilverMat = new THREE.MeshStandardMaterial({
    color: 0x8d99aa,
    metalness: 0.82,
    roughness: 0.28,
    side: THREE.DoubleSide,
  });

  const darkTitaniumMat = new THREE.MeshStandardMaterial({
    color: 0x222b38,
    metalness: 0.76,
    roughness: 0.42,
    side: THREE.DoubleSide,
  });

  // Crystal-clear curved tempered hockey glass — catches real RoomEnvironment IBL specular reflections!
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xc2def4,
    metalness: 0.28,
    roughness: 0.06,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const glassEdgeMat = new THREE.MeshBasicMaterial({
    color: 0xdcf0ff,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const coveLedMat = new THREE.MeshBasicMaterial({
    color: 0xd6eeff,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
  });

  const cornerR = 4.2;
  const goalGapHalfW = GOAL_HALF_W + 0.45;

  // Profile for the sleek low hockey dasher wall (0.0m -> 1.04m)
  const dasherProfile: [number, number][] = [
    [-0.22, 0.0], // inward kick skirt toe flush on steel deck
    [-0.08, 0.14], // curved kick bevel
    [0.0, 0.28],
    [0.02, 0.84], // sleek main dasher face
    [0.09, 0.88], // recessed LED cove pocket
    [0.09, 0.96],
    [0.0, 1.00], // brushed titanium top sill lip
    [0.44, 1.00], // top dasher ledge
    [0.52, 0.92], // outer rear bevel
    [0.56, 0.0], // outer rear wall down to service apron
  ];

  // Recessed soft white-ice architectural cove strip profile
  const coveLedProfile: [number, number][] = [
    [0.075, 0.885],
    [0.075, 0.945],
  ];

  // Curved tempered hockey glass profile (1.02m -> 2.66m)
  const glassProfile: [number, number][] = [
    [0.14, 1.02],
    [0.14, 2.66],
  ];

  // Subtle bright bevel edge along top & bottom of glass
  const glassTopEdgeProfile: [number, number][] = [
    [0.135, 2.58],
    [0.135, 2.64],
  ];

  // Continuous brushed-silver top glass frame handrail (2.64m -> 2.76m)
  const topRailProfile: [number, number][] = [
    [0.07, 2.64],
    [0.07, 2.75],
    [0.21, 2.75],
    [0.21, 2.64],
    [0.07, 2.64],
  ];

  const stanchionTransforms: { x: number; z: number; rotY: number }[] = [];

  for (const side of [-1, 1] as const) {
    const path = buildRinkSidePath(side, PITCH_HALF_W, PITCH_HALF_L, cornerR, goalGapHalfW);

    const dasherMesh = new THREE.Mesh(
      buildSweptProfileGeometry(path, dasherProfile, false, 0.24),
      dasherMat,
    );
    dasherMesh.receiveShadow = true;
    dasherMesh.castShadow = true;
    indoorWallsGroup.add(dasherMesh);

    const ledMesh = new THREE.Mesh(
      buildSweptProfileGeometry(path, coveLedProfile, false, 0.2),
      coveLedMat,
    );
    indoorWallsGroup.add(ledMesh);

    const glassMesh = new THREE.Mesh(
      buildSweptProfileGeometry(path, glassProfile, false, 0.2),
      glassMat,
    );
    glassMesh.renderOrder = 4;
    indoorWallsGroup.add(glassMesh);

    const edgeMesh = new THREE.Mesh(
      buildSweptProfileGeometry(path, glassTopEdgeProfile, false, 0.2),
      glassEdgeMat,
    );
    edgeMesh.renderOrder = 5;
    indoorWallsGroup.add(edgeMesh);

    const topRailMesh = new THREE.Mesh(
      buildSweptProfileGeometry(path, topRailProfile, false, 0.2),
      brushedSilverMat,
    );
    indoorWallsGroup.add(topRailMesh);

    // Place sleek brushed-aluminum glass stanchion posts evenly along the rounded rink curve!
    const totalLen = path[path.length - 1].s;
    const count = Math.max(10, Math.round(totalLen / 3.9));
    for (let k = 1; k < count; k++) {
      const targetS = (k / count) * totalLen;
      // Interpolate along path by arc length
      let p0 = path[0];
      let p1 = path[1];
      for (let i = 0; i < path.length - 1; i++) {
        if (path[i + 1].s >= targetS) {
          p0 = path[i];
          p1 = path[i + 1];
          break;
        }
      }
      const segLen = Math.max(0.0001, p1.s - p0.s);
      const frac = Math.max(0, Math.min(1, (targetS - p0.s) / segLen));
      const px = p0.x + (p1.x - p0.x) * frac;
      const pz = p0.z + (p1.z - p0.z) * frac;
      const nx = p0.nx + (p1.nx - p0.nx) * frac;
      const nz = p0.nz + (p1.nz - p0.nz) * frac;
      const nl = Math.hypot(nx, nz) || 1;
      const unx = nx / nl;
      const unz = nz / nl;
      // Skip right in front of the midfield warp portals (z ≈ 0)
      if (Math.abs(pz) < 1.35 && Math.abs(px) > PITCH_HALF_W - 0.5) continue;
      stanchionTransforms.push({
        x: px + unx * 0.16,
        z: pz + unz * 0.16,
        rotY: Math.atan2(unx, unz),
      });
    }
  }

  // Instanced brushed-silver glass stanchion posts + dark foot-clamps
  const postGeo = new THREE.BoxGeometry(0.11, 1.72, 0.16);
  const postInst = new THREE.InstancedMesh(postGeo, brushedSilverMat, stanchionTransforms.length);
  const footGeo = new THREE.BoxGeometry(0.20, 0.24, 0.28);
  const footInst = new THREE.InstancedMesh(footGeo, darkTitaniumMat, stanchionTransforms.length);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3(1, 1, 1);
  const pos = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);

  stanchionTransforms.forEach((st, i) => {
    q.setFromAxisAngle(yAxis, st.rotY);
    pos.set(st.x, 1.86, st.z);
    m4.compose(pos, q, sc);
    postInst.setMatrixAt(i, m4);

    pos.set(st.x, 1.06, st.z);
    m4.compose(pos, q, sc);
    footInst.setMatrixAt(i, m4);
  });
  postInst.instanceMatrix.needsUpdate = true;
  footInst.instanceMatrix.needsUpdate = true;
  indoorWallsGroup.add(postInst);
  indoorWallsGroup.add(footInst);

  // Sculpted Futuristic Armored Goal Pods recessed at both North & South ends!
  const energyTex = createGoalPodEnergyTexture();
  buildSculptedGoalPod(indoorWallsGroup, -1, brushedSilverMat, darkTitaniumMat, energyTex);
  buildSculptedGoalPod(indoorWallsGroup, 1, brushedSilverMat, darkTitaniumMat, energyTex);
}

/**
 * Builds Concept B's iconic 360-degree Smooth Rounded Oval Pro-League Stadium:
 * - Dark outer concourse apron surrounding the rink
 * - Seamless 360-degree curved lower & upper seating tiers (zero corner gaps!)
 * - Sculpted satin-pearl sweeping stadium structural arch ribs curving up into the dome
 * - 3 floating circular overhead stadium light halo rings
 */
export function buildStadiumBowlAndGantries(parentGroup: THREE.Group): void {
  const stadiumGroup = new THREE.Group();
  parentGroup.add(stadiumGroup);

  const crowdTex = createPhotorealBowlTexture();
  const lowerBowlMat = new THREE.MeshStandardMaterial({
    map: crowdTex,
    roughness: 0.90,
    metalness: 0.10,
    side: THREE.DoubleSide,
  });

  const upperCrowdTex = crowdTex.clone();
  upperCrowdTex.repeat.set(1.3, 1);
  upperCrowdTex.needsUpdate = true;
  const upperBowlMat = new THREE.MeshStandardMaterial({
    map: upperCrowdTex,
    roughness: 0.92,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });

  // Concept B's signature architectural palette: satin pearl-titanium ribs + deep slate concrete shell
  const archShellMat = new THREE.MeshStandardMaterial({
    color: 0x96a3b5,
    metalness: 0.64,
    roughness: 0.30,
  });
  const archCoreMat = new THREE.MeshStandardMaterial({
    color: 0x1a222e,
    metalness: 0.72,
    roughness: 0.46,
  });
  const fasciaMat = new THREE.MeshStandardMaterial({
    color: 0x455163,
    metalness: 0.58,
    roughness: 0.42,
    side: THREE.DoubleSide,
  });
  const concourseMat = new THREE.MeshStandardMaterial({
    color: 0x151c26,
    metalness: 0.55,
    roughness: 0.62,
    side: THREE.DoubleSide,
  });
  const domeRoofMat = new THREE.MeshStandardMaterial({
    color: 0x141b25,
    metalness: 0.50,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const softLightRingMat = new THREE.MeshBasicMaterial({
    color: 0xe6f3ff,
  });
  const softFasciaGlowMat = new THREE.MeshBasicMaterial({
    color: 0xb8d8f5,
    transparent: true,
    opacity: 0.38,
    side: THREE.DoubleSide,
  });

  // --- 1. CONTINUOUS 360-DEGREE SMOOTH ROUNDED OVAL BOWL (ZERO CORNER SEAMS!) ---
  const ovalPath = buildClosedOvalPath(PITCH_HALF_W + 4.8, PITCH_HALF_L + 5.2, 10.5, 16);

  // Outer dark service apron deck smoothly bridging pitch apron to lower bowl wall
  const apronProfile: [number, number][] = [
    [-4.8, -0.02],
    [0.0, -0.02],
    [0.2, 2.2], // low retaining concourse wall
    [1.6, 2.35],
  ];
  const apronMesh = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, apronProfile, true, 0.05),
    concourseMat,
  );
  apronMesh.receiveShadow = true;
  stadiumGroup.add(apronMesh);

  // Tier 1 continuous curved seating bowl (y: 2.3m -> 9.6m, raked smoothly outward)
  const tier1Profile: [number, number][] = [
    [1.4, 2.3],
    [10.2, 9.5],
  ];
  const tier1Mesh = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, tier1Profile, true, 0.065),
    lowerBowlMat,
  );
  stadiumGroup.add(tier1Mesh);

  // Sleek curved mid-bowl satin-silver concourse balcony fascia (y: 9.4m -> 11.4m)
  const fasciaProfile: [number, number][] = [
    [9.4, 9.4],
    [9.0, 10.2],
    [9.2, 11.2],
    [11.4, 11.4],
  ];
  const fasciaMesh = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, fasciaProfile, true, 0.06),
    fasciaMat,
  );
  stadiumGroup.add(fasciaMesh);

  // Subtle architectural cool-white under-balcony cove strip
  const fasciaGlowProfile: [number, number][] = [
    [9.15, 9.65],
    [9.05, 9.88],
  ];
  const fasciaGlow = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, fasciaGlowProfile, true, 0.05),
    softFasciaGlowMat,
  );
  stadiumGroup.add(fasciaGlow);

  // Tier 2 upper curved seating bowl (y: 11.4m -> 19.6m)
  const tier2Profile: [number, number][] = [
    [11.2, 11.4],
    [20.2, 19.4],
  ];
  const tier2Mesh = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, tier2Profile, true, 0.055),
    upperBowlMat,
  );
  stadiumGroup.add(tier2Mesh);

  // Upper structural stadium ring roof skirt curving inward overhead (y: 19.4m -> 26.0m)
  const roofSkirtProfile: [number, number][] = [
    [20.2, 19.4],
    [20.8, 22.8],
    [13.5, 27.5],
  ];
  const roofSkirt = new THREE.Mesh(
    buildSweptProfileGeometry(ovalPath, roofSkirtProfile, true, 0.04),
    domeRoofMat,
  );
  stadiumGroup.add(roofSkirt);

  // --- 2. ICONIC SWEEPING SCULPTED PEARL-SILVER ARCH RIBS (Concept B's hero silhouette!) ---
  const addCurvedArch = (points: THREE.Vector3[], radiusOuter: number, closed = false) => {
    const curve = new THREE.CatmullRomCurve3(points, closed, 'catmullrom', 0.45);
    const outerTube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, closed ? 72 : 44, radiusOuter, 12, closed),
      archShellMat,
    );
    stadiumGroup.add(outerTube);

    // Recessed darker inner rib core for rich architectural two-tone bevel depth!
    const innerPts = points.map((pt) => new THREE.Vector3(pt.x * 0.975, pt.y * 0.985, pt.z * 0.975));
    const innerCurve = new THREE.CatmullRomCurve3(innerPts, closed, 'catmullrom', 0.45);
    const innerTube = new THREE.Mesh(
      new THREE.TubeGeometry(innerCurve, closed ? 72 : 44, radiusOuter * 0.56, 10, closed),
      archCoreMat,
    );
    stadiumGroup.add(innerTube);
  };

  // A. 4 Massive Sweeping Transverse Dome Arches visibly hugging the front face of both seating tiers!
  const archZs = [-16.5, -5.5, 5.5, 16.5];
  for (const az of archZs) {
    const edgeX = PITCH_HALF_W + 5.2; // rises cleanly from the outer concourse retaining wall
    const midX = PITCH_HALF_W + 13.4; // hugs right along the front of the mid-bowl balcony fascia
    const upperX = PITCH_HALF_W + 19.6; // hugs the upper bowl rim
    const topX = PITCH_HALF_W + 9.5;
    addCurvedArch(
      [
        new THREE.Vector3(-edgeX, 1.8, az),
        new THREE.Vector3(-midX, 10.2, az),
        new THREE.Vector3(-upperX, 19.2, az),
        new THREE.Vector3(-topX, 24.8, az),
        new THREE.Vector3(0, 27.6, az),
        new THREE.Vector3(topX, 24.8, az),
        new THREE.Vector3(upperX, 19.2, az),
        new THREE.Vector3(midX, 10.2, az),
        new THREE.Vector3(edgeX, 1.8, az),
      ],
      0.86,
      false,
    );
  }

  // B. 2 Iconic Sculpted End-Zone Oval Portal Loops framing the North (-Z) and South (+Z) bowls!
  for (const endSign of [-1, 1]) {
    const zLow = endSign * (PITCH_HALF_L + 5.8);
    const zMid = endSign * (PITCH_HALF_L + 13.8);
    const zHigh = endSign * (PITCH_HALF_L + 20.5);
    addCurvedArch(
      [
        new THREE.Vector3(-12.5, 2.0, zLow),
        new THREE.Vector3(-16.5, 10.4, zMid),
        new THREE.Vector3(-12.0, 19.4, zHigh),
        new THREE.Vector3(0, 24.8, zMid + endSign * 4.5),
        new THREE.Vector3(12.0, 19.4, zHigh),
        new THREE.Vector3(16.5, 10.4, zMid),
        new THREE.Vector3(12.5, 2.0, zLow),
      ],
      0.95,
      false,
    );
  }

  // --- 3. THREE FLOATING CIRCULAR OVERHEAD STADIUM LIGHT HALO RINGS (Concept B signature!) ---
  const ringSpecs: { z: number; radius: number; y: number }[] = [
    { z: 0, radius: 7.4, y: 23.2 },
    { z: -13.5, radius: 5.2, y: 22.4 },
    { z: 13.5, radius: 5.2, y: 22.4 },
  ];
  for (const rs of ringSpecs) {
    const g = new THREE.Group();
    g.position.set(0, rs.y, rs.z);

    // Outer satin titanium structural ring
    const chassis = new THREE.Mesh(
      new THREE.TorusGeometry(rs.radius, 0.36, 12, 48),
      archShellMat,
    );
    chassis.rotation.x = Math.PI * 0.5;
    g.add(chassis);

    // Glowing cool-white inner stadium light diffuser ring facing down onto the pitch
    const lightTube = new THREE.Mesh(
      new THREE.TorusGeometry(rs.radius - 0.12, 0.14, 10, 48),
      softLightRingMat,
    );
    lightTube.rotation.x = Math.PI * 0.5;
    lightTube.position.y = -0.26;
    g.add(lightTube);

    stadiumGroup.add(g);
  }
}

/**
 * Sleek rounded low armored touchline curbs for Open Pitch mode (matching Concept B's refined titanium finish).
 */
export function buildArmoredOpenCurbs(openPitchGroup: THREE.Group): void {
  const curbMat = new THREE.MeshStandardMaterial({
    color: 0x263140,
    metalness: 0.72,
    roughness: 0.42,
    side: THREE.DoubleSide,
  });
  const trimMat = new THREE.MeshBasicMaterial({
    color: 0xcbe6ff,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
  });

  const curbProfile: [number, number][] = [
    [-0.12, 0.0],
    [0.0, 0.14],
    [0.32, 0.14],
    [0.42, 0.0],
  ];
  const trimProfile: [number, number][] = [
    [0.02, 0.155],
    [0.08, 0.155],
  ];

  for (const side of [-1, 1] as const) {
    const path = buildRinkSidePath(side, PITCH_HALF_W, PITCH_HALF_L, 4.2, GOAL_HALF_W + 0.35);
    const curb = new THREE.Mesh(buildSweptProfileGeometry(path, curbProfile, false, 0.2), curbMat);
    curb.receiveShadow = true;
    openPitchGroup.add(curb);

    const trim = new THREE.Mesh(buildSweptProfileGeometry(path, trimProfile, false, 0.2), trimMat);
    openPitchGroup.add(trim);
  }
}
