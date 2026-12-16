import * as THREE from 'three';
import {
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
  PITCH_HALF_W,
  WALL_HEIGHT,
} from '../sim/constants.ts';
import { DECK_COLS, DECK_ROWS } from './deckTextures.ts';

function makeRng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export interface WallPBRTextures {
  albedo: THREE.CanvasTexture;
  normal: THREE.DataTexture;
  roughness: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

/**
 * Generates sleek futuristic 2099 cyber-sport arena bulkhead PBR textures
 * (albedo + Sobel normal + roughness + subtle emissive accent seams):
 * chamfered dark titanium armor plates, recessed hexagonal cooling cells,
 * scuffed lower impact bumper, and crisp thin sci-fi light channels.
 */
export function createWallBulkheadTextures(): WallPBRTextures {
  const W = 512;
  const H = 512;
  const rng = makeRng(2099);

  const albCanvas = document.createElement('canvas');
  albCanvas.width = W;
  albCanvas.height = H;
  const aCtx = albCanvas.getContext('2d')!;

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = W;
  rghCanvas.height = H;
  const rCtx = rghCanvas.getContext('2d')!;

  const emiCanvas = document.createElement('canvas');
  emiCanvas.width = W;
  emiCanvas.height = H;
  const eCtx = emiCanvas.getContext('2d')!;

  const hBuf = new Float32Array(W * H);
  const setH = (x0: number, y0: number, w: number, h: number, val: number) => {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(W, Math.ceil(x0 + w));
    const iy1 = Math.min(H, Math.ceil(y0 + h));
    for (let y = iy0; y < iy1; y++) {
      const row = y * W;
      for (let x = ix0; x < ix1; x++) hBuf[row + x] = val;
    }
  };
  const addH = (x0: number, y0: number, w: number, h: number, delta: number) => {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(W, Math.ceil(x0 + w));
    const iy1 = Math.min(H, Math.ceil(y0 + h));
    for (let y = iy0; y < iy1; y++) {
      const row = y * W;
      for (let x = ix0; x < ix1; x++) hBuf[row + x] = Math.max(0, Math.min(1, hBuf[row + x] + delta));
    }
  };

  // Base dark titanium gunmetal (harmonizes with the steel deck)
  hBuf.fill(0.72);
  const bgGrad = aCtx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0.0, '#1e2736');
  bgGrad.addColorStop(0.16, '#2d394b');
  bgGrad.addColorStop(0.72, '#273242');
  bgGrad.addColorStop(0.75, '#171e29');
  bgGrad.addColorStop(1.0, '#212b3a');
  aCtx.fillStyle = bgGrad;
  aCtx.fillRect(0, 0, W, H);

  rCtx.fillStyle = '#a6a6a6'; // satin-matte anodized titanium (~0.65)
  rCtx.fillRect(0, 0, W, H);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, W, H);

  // Subtle anisotropic brushed titanium grain
  for (let i = 0; i < 520; i++) {
    const y = rng() * H;
    const x = rng() * W;
    const len = 36 + rng() * 140;
    const bright = rng() > 0.5;
    aCtx.fillStyle = bright ? 'rgba(170,210,255,0.035)' : 'rgba(8,12,20,0.05)';
    aCtx.fillRect(x, y, len, 1.2);
    rCtx.fillStyle = bright ? 'rgba(135,135,135,0.14)' : 'rgba(195,195,195,0.14)';
    rCtx.fillRect(x, y, len, 1.8);
  }

  // Sleek vertical bay seam + chamfered center split
  for (const sx of [0, W * 0.5 - 2, W - 4]) {
    aCtx.fillStyle = '#0d131d';
    aCtx.fillRect(sx, 0, 4, H);
    aCtx.fillStyle = 'rgba(140, 195, 255, 0.14)';
    aCtx.fillRect(sx + 4, 0, 2, H);
    setH(sx, 0, 4, H, 0.10);
    addH(sx + 4, 0, 3, H, 0.08);
  }

  // Horizontal futuristic panel grooves (upper light channel, mid armor split, lower kick-bumper)
  for (const hs of [
    { y: 42, h: 6 },
    { y: 214, h: 5 },
    { y: 378, h: 8 },
  ]) {
    aCtx.fillStyle = '#0c121b';
    aCtx.fillRect(0, hs.y, W, hs.h);
    aCtx.fillStyle = 'rgba(145, 200, 255, 0.16)';
    aCtx.fillRect(0, hs.y + hs.h, W, 2);
    setH(0, hs.y, W, hs.h, 0.12);
    addH(0, hs.y + hs.h, W, 4, 0.10);
  }

  // Chamfered sci-fi armor inset plates (angled corners!) in upper & lower half-bays
  const drawChamferPlate = (x: number, y: number, w: number, h: number, ch: number) => {
    aCtx.save();
    aCtx.beginPath();
    aCtx.moveTo(x + ch, y);
    aCtx.lineTo(x + w - ch, y);
    aCtx.lineTo(x + w, y + ch);
    aCtx.lineTo(x + w, y + h - ch);
    aCtx.lineTo(x + w - ch, y + h);
    aCtx.lineTo(x + ch, y + h);
    aCtx.lineTo(x, y + h - ch);
    aCtx.lineTo(x, y + ch);
    aCtx.closePath();
    aCtx.fillStyle = '#324055';
    aCtx.fill();
    aCtx.lineWidth = 3.5;
    aCtx.strokeStyle = '#0e1520';
    aCtx.stroke();
    aCtx.restore();
    setH(x + 4, y + 4, w - 8, h - 8, 0.84);
    setH(x, y, w, 3, 0.20);
    setH(x, y + h - 3, w, 3, 0.20);
    setH(x, y, 3, h, 0.20);
    setH(x + w - 3, y, 3, h, 0.20);
  };

  drawChamferPlate(22, 68, W * 0.5 - 44, 126, 18);
  drawChamferPlate(W * 0.5 + 22, 68, W * 0.5 - 44, 126, 18);
  drawChamferPlate(22, 236, W * 0.5 - 44, 122, 16);
  drawChamferPlate(W * 0.5 + 22, 236, W * 0.5 - 44, 122, 16);

  // Subtle recessed hex-cell tech pattern inside right-top chamfer panel
  aCtx.save();
  aCtx.strokeStyle = 'rgba(14, 22, 34, 0.65)';
  aCtx.lineWidth = 2;
  const hx0 = W * 0.5 + 46;
  const hy0 = 88;
  const rHex = 13;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 7; col++) {
      const cx = hx0 + col * (rHex * 1.78) + (row % 2) * (rHex * 0.89);
      const cy = hy0 + row * (rHex * 1.54);
      if (cx > W - 46 || cy > 176) continue;
      aCtx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + Math.PI / 6;
        const px = cx + Math.cos(ang) * rHex;
        const py = cy + Math.sin(ang) * rHex;
        if (k === 0) aCtx.moveTo(px, py);
        else aCtx.lineTo(px, py);
      }
      aCtx.closePath();
      aCtx.stroke();
      setH(cx - 8, cy - 8, 16, 16, 0.56);
    }
  }
  aCtx.restore();

  // Crisp glowing sci-fi light channels (subtle segmented LED bars baked into emissive map!)
  eCtx.fillStyle = '#4ad4ff';
  // Thin upper accent strip segments
  eCtx.fillRect(36, 20, W * 0.5 - 72, 5);
  eCtx.fillRect(W * 0.5 + 36, 20, W * 0.5 - 72, 5);
  // Subtle lower tech-channel pulse dashes right above kick-plate
  eCtx.fillStyle = '#38a8ff';
  for (let x = 28; x < W - 28; x += 64) {
    eCtx.fillRect(x, 368, 34, 4);
  }
  // Tiny corner tech status pips on chamfer panels
  eCtx.fillStyle = '#7ce8ff';
  eCtx.fillRect(42, 82, 16, 4);
  eCtx.fillRect(W * 0.5 + 42, 250, 16, 4);

  // Also paint bright backing in albedo where emissive strips sit
  aCtx.fillStyle = '#70d8ff';
  aCtx.fillRect(36, 20, W * 0.5 - 72, 5);
  aCtx.fillRect(W * 0.5 + 36, 20, W * 0.5 - 72, 5);

  // Scuffed lower kinetic kick-plate (y: 386..508) so ball impacts still feel physical & grounded!
  for (let i = 0; i < 36; i++) {
    const sx = rng() * W;
    const sy = 392 + rng() * 112;
    const r = 6 + rng() * 16;
    aCtx.fillStyle = `rgba(10, 14, 22, ${0.09 + rng() * 0.12})`;
    aCtx.beginPath();
    aCtx.ellipse(sx, sy, r * 1.7, r * 0.5, (rng() - 0.5) * 0.25, 0, Math.PI * 2);
    aCtx.fill();
    rCtx.fillStyle = `rgba(225, 225, 225, ${0.14 + rng() * 0.16})`;
    rCtx.beginPath();
    rCtx.ellipse(sx, sy, r * 1.5, r * 0.45, 0, 0, Math.PI * 2);
    rCtx.fill();
  }

  // Bake 3x3 Sobel normal map from hBuf
  const nData = new Uint8Array(W * H * 4);
  const strength = 3.4;
  const sampleH = (x: number, y: number) => hBuf[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);
      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);
      const idx = (y * W + x) * 4;
      nData[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      nData[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      nData[idx + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      nData[idx + 3] = 255;
    }
  }

  const albedo = new THREE.CanvasTexture(albCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = 8;

  const normal = new THREE.DataTexture(nData, W, H, THREE.RGBAFormat);
  normal.wrapS = THREE.RepeatWrapping;
  normal.wrapT = THREE.ClampToEdgeWrapping;
  normal.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(rghCanvas);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.ClampToEdgeWrapping;

  const emissive = new THREE.CanvasTexture(emiCanvas);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.wrapS = THREE.RepeatWrapping;
  emissive.wrapT = THREE.ClampToEdgeWrapping;

  return { albedo, normal, roughness, emissive };
}

/**
 * Translucent futuristic plasma energy-barrier texture with fine diagonal hex/scanline weave.
 */
function createEnergyBarrierTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.0, 'rgba(95, 215, 255, 0.34)');
  grad.addColorStop(0.12, 'rgba(70, 175, 255, 0.14)');
  grad.addColorStop(0.85, 'rgba(60, 155, 245, 0.12)');
  grad.addColorStop(1.0, 'rgba(95, 215, 255, 0.38)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle horizontal energy scanlines
  ctx.fillStyle = 'rgba(130, 225, 255, 0.16)';
  for (let y = 0; y < H; y += 8) {
    ctx.fillRect(0, y, W, 1.5);
  }
  // Fine diagonal tech lattice
  ctx.strokeStyle = 'rgba(110, 215, 255, 0.12)';
  ctx.lineWidth = 1;
  for (let x = -H; x < W + H; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + H * 0.6, H);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Sleek Neo-Coliseum tiered crowd stands with glowing cyber-aisle strips & sparse visor/jersey lights.
 */
function createFuturisticStandsTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const rng = makeRng(3088);

  ctx.fillStyle = '#090e17';
  ctx.fillRect(0, 0, W, H);

  const rows = 10;
  const rowH = H / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    ctx.fillStyle = r % 2 === 0 ? '#0e1624' : '#121c2e';
    ctx.fillRect(0, y, W, rowH * 0.68);
    ctx.fillStyle = '#060a11';
    ctx.fillRect(0, y + rowH * 0.68, W, rowH * 0.32);

    // Subtle crisp LED stair-edge guide line on every 3rd tier
    if (r % 3 === 0) {
      ctx.fillStyle = 'rgba(72, 184, 255, 0.18)';
      ctx.fillRect(0, y + rowH * 0.66, W, 1.5);
    }

    for (let x = 6; x < W - 6; x += 9) {
      if (Math.abs(x - W * 0.25) < 15 || Math.abs(x - W * 0.75) < 15) continue;
      if (rng() < 0.24) continue;
      const jx = x + (rng() - 0.5) * 3;
      const jy = y + rowH * 0.52 + (rng() - 0.5) * 2;
      const roll = rng();
      if (roll < 0.10) ctx.fillStyle = 'rgba(64, 212, 255, 0.62)';
      else if (roll < 0.18) ctx.fillStyle = 'rgba(255, 76, 92, 0.58)';
      else if (roll < 0.22) ctx.fillStyle = 'rgba(255, 214, 102, 0.50)';
      else ctx.fillStyle = `rgba(${24 + Math.floor(rng() * 20)}, ${36 + Math.floor(rng() * 26)}, ${56 + Math.floor(rng() * 34)}, 0.85)`;
      ctx.fillRect(jx - 3, jy - 2, 6, 4.5);
      ctx.beginPath();
      ctx.arc(jx, jy - 4.2, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const ax of [W * 0.25 - 14, W * 0.25 + 13, W * 0.75 - 14, W * 0.75 + 13]) {
      ctx.fillStyle = 'rgba(92, 224, 255, 0.65)';
      ctx.fillRect(ax, y + rowH * 0.42, 2.5, 3.2);
    }
  }

  for (const ax of [W * 0.25, W * 0.75]) {
    ctx.fillStyle = 'rgba(14, 22, 36, 0.55)';
    ctx.fillRect(ax - 11, 0, 22, H);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds sleek futuristic 2099 armored perimeter walls, angled cyber-buttresses with
 * integrated vertical light slits, chamfered bank-shot corners, recessed split-team LED
 * fascia, and translucent energy-barrier rink glass.
 */
export function buildArmoredIndoorWalls(
  indoorWallsGroup: THREE.Group,
  ledTex: THREE.CanvasTexture,
  wallTex: WallPBRTextures,
): void {
  const cellW = (PITCH_HALF_W * 2) / DECK_COLS;
  const cellL = (PITCH_HALF_L * 2) / DECK_ROWS;

  const makeWallMat = (repeatX: number, emissiveHex: number): THREE.MeshStandardMaterial => {
    const alb = wallTex.albedo.clone();
    alb.repeat.set(repeatX, 1);
    alb.needsUpdate = true;
    const nrm = wallTex.normal.clone();
    nrm.repeat.set(repeatX, 1);
    nrm.needsUpdate = true;
    const rgh = wallTex.roughness.clone();
    rgh.repeat.set(repeatX, 1);
    rgh.needsUpdate = true;
    const emi = wallTex.emissive.clone();
    emi.repeat.set(repeatX, 1);
    emi.needsUpdate = true;
    return new THREE.MeshStandardMaterial({
      map: alb,
      normalMap: nrm,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: rgh,
      roughness: 0.78,
      metalness: 0.58,
      emissiveMap: emi,
      emissive: new THREE.Color(emissiveHex),
      emissiveIntensity: 1.15,
    });
  };

  const sideWallBlueMat = makeWallMat(DECK_ROWS * 0.5, 0x48c8ff);
  const sideWallRedMat = makeWallMat(DECK_ROWS * 0.5, 0xff5268);
  const endWallRedMat = makeWallMat((PITCH_HALF_W - GOAL_HALF_W) / cellW, 0xff5268);
  const endWallBlueMat = makeWallMat((PITCH_HALF_W - GOAL_HALF_W) / cellW, 0x48c8ff);
  const cornerRedMat = makeWallMat(0.8, 0xff5268);
  const cornerBlueMat = makeWallMat(0.8, 0x48c8ff);

  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0x161f2d,
    metalness: 0.78,
    roughness: 0.40,
  });
  const copingMat = new THREE.MeshStandardMaterial({
    color: 0x263448,
    metalness: 0.75,
    roughness: 0.34,
  });
  const kickCoveMat = new THREE.MeshStandardMaterial({
    color: 0x1e2838,
    metalness: 0.68,
    roughness: 0.48,
    side: THREE.DoubleSide,
  });
  const railBarMat = new THREE.MeshStandardMaterial({
    color: 0x52657f,
    metalness: 0.84,
    roughness: 0.28,
  });

  const barrierTex = createEnergyBarrierTexture();
  const makeBarrierMat = (repX: number, tintHex: number) => {
    const t = barrierTex.clone();
    t.repeat.set(repX, 1);
    t.needsUpdate = true;
    return new THREE.MeshBasicMaterial({
      map: t,
      color: tintHex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  };
  const sideBarrierBlueMat = makeBarrierMat(7, 0x4cc8ff);
  const sideBarrierRedMat = makeBarrierMat(7, 0xff5468);
  const northBarrierMat = makeBarrierMat(8, 0xff5468);

  const ledBlueMat = new THREE.MeshBasicMaterial({ map: ledTex, color: 0x4ed4ff });
  const ledRedMat = new THREE.MeshBasicMaterial({ map: ledTex, color: 0xff4d64 });
  const slitBlueMat = new THREE.MeshBasicMaterial({ color: 0x4ee0ff });
  const slitRedMat = new THREE.MeshBasicMaterial({ color: 0xff5268 });

  // --- 1. SIDEWALLS (split cleanly into North-Red & South-Blue arena halves!) ---
  for (const side of [-1, 1]) {
    const faceX = side * PITCH_HALF_W;

    for (const halfSign of [-1, 1]) {
      const isNorth = halfSign < 0;
      const halfZ = halfSign * (PITCH_HALF_L * 0.5);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, WALL_HEIGHT, PITCH_HALF_L + 0.7),
        isNorth ? sideWallRedMat : sideWallBlueMat,
      );
      wall.position.set(faceX + side * 0.375, WALL_HEIGHT * 0.5, halfZ);
      wall.receiveShadow = true;
      indoorWallsGroup.add(wall);

      // Recessed scrolling LED fascia channel
      const ledHalf = new THREE.Mesh(
        new THREE.PlaneGeometry(PITCH_HALF_L - 0.15, 0.56),
        isNorth ? ledRedMat : ledBlueMat,
      );
      ledHalf.position.set(faceX + side * 0.14, WALL_HEIGHT + 0.60, halfZ);
      ledHalf.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      indoorWallsGroup.add(ledHalf);

      // Translucent futuristic energy-barrier shield rising above the fascia
      const barrier = new THREE.Mesh(
        new THREE.PlaneGeometry(PITCH_HALF_L - 0.2, 1.35),
        isNorth ? sideBarrierRedMat : sideBarrierBlueMat,
      );
      barrier.position.set(faceX + side * 0.24, WALL_HEIGHT + 1.82, halfZ);
      barrier.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      indoorWallsGroup.add(barrier);
    }

    // Tight sleek beveled kick-cove along deck junction
    const coveR = 0.42;
    const cove = new THREE.Mesh(
      new THREE.CylinderGeometry(
        coveR,
        coveR,
        PITCH_HALF_L * 2 - 4.4,
        10,
        1,
        true,
        side > 0 ? 0 : -Math.PI / 2,
        Math.PI / 2,
      ),
      kickCoveMat,
    );
    cove.rotation.x = Math.PI / 2;
    cove.position.set(faceX - side * coveR, coveR, 0);
    cove.receiveShadow = true;
    indoorWallsGroup.add(cove);

    // Metallic kinetic rail + recessed LED housing frame + sleek upper titanium handrail
    const kickRail = new THREE.Mesh(
      new THREE.BoxGeometry(0.10, 0.10, PITCH_HALF_L * 2 - 4.6),
      railBarMat,
    );
    kickRail.position.set(faceX - side * 0.04, 0.60, 0);
    indoorWallsGroup.add(kickRail);

    const coping = new THREE.Mesh(
      new THREE.BoxGeometry(0.96, 0.18, PITCH_HALF_L * 2 + 1.6),
      copingMat,
    );
    coping.position.set(faceX + side * 0.44, WALL_HEIGHT + 0.09, 0);
    indoorWallsGroup.add(coping);

    const housingBack = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.86, PITCH_HALF_L * 2 + 1.2),
      titaniumMat,
    );
    housingBack.position.set(faceX + side * 0.44, WALL_HEIGHT + 0.60, 0);
    indoorWallsGroup.add(housingBack);

    const housingCap = new THREE.Mesh(
      new THREE.BoxGeometry(0.84, 0.14, PITCH_HALF_L * 2 + 1.4),
      copingMat,
    );
    housingCap.position.set(faceX + side * 0.42, WALL_HEIGHT + 1.08, 0);
    indoorWallsGroup.add(housingCap);

    const topRail = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.10, PITCH_HALF_L * 2 + 0.8),
      railBarMat,
    );
    topRail.position.set(faceX + side * 0.24, WALL_HEIGHT + 2.52, 0);
    indoorWallsGroup.add(topRail);
  }

  // --- 2. SWEPT CYBER-BUTTRESS PYLONS WITH INTEGRATED VERTICAL LIGHT SLITS ---
  const ribPositions: { x: number; z: number; rotY: number; isNorth: boolean; tallShield: boolean }[] = [];
  for (const side of [-1, 1]) {
    for (let r = 0; r <= DECK_ROWS; r++) {
      const z = -PITCH_HALF_L + r * cellL;
      if (Math.abs(z) < 1.5 || Math.abs(z) > PITCH_HALF_L - 2.3) continue;
      ribPositions.push({
        x: side * (PITCH_HALF_W + 0.05),
        z,
        rotY: side > 0 ? Math.PI : 0,
        isNorth: z < 0,
        tallShield: true,
      });
    }
  }
  for (const endSign of [-1, 1]) {
    for (let c = 1; c < DECK_COLS; c++) {
      const x = -PITCH_HALF_W + c * cellW;
      if (Math.abs(x) < GOAL_HALF_W + 0.6 || Math.abs(x) > PITCH_HALF_W - 2.3) continue;
      ribPositions.push({
        x,
        z: endSign * (PITCH_HALF_L + 0.05),
        rotY: endSign > 0 ? Math.PI / 2 : -Math.PI / 2,
        isNorth: endSign < 0,
        tallShield: endSign < 0,
      });
    }
  }

  const ribGeo = new THREE.BoxGeometry(0.28, WALL_HEIGHT + 0.06, 0.34);
  const ribInst = new THREE.InstancedMesh(ribGeo, titaniumMat, ribPositions.length);
  ribInst.castShadow = true;
  ribInst.receiveShadow = true;

  const shieldPylonGeo = new THREE.BoxGeometry(0.14, 1.44, 0.16);
  const shieldPylons = ribPositions.filter((rp) => rp.tallShield);
  const shieldPylonInst = new THREE.InstancedMesh(shieldPylonGeo, copingMat, shieldPylons.length);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3(1, 1, 1);
  const pos = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);

  ribPositions.forEach((rp, i) => {
    const hScale = !rp.tallShield && rp.z > PITCH_HALF_L - 0.5 ? 0.46 : 1.0;
    pos.set(rp.x, (WALL_HEIGHT * hScale) * 0.5, rp.z);
    q.setFromAxisAngle(yAxis, rp.rotY);
    sc.set(1, hScale, 1);
    m4.compose(pos, q, sc);
    ribInst.setMatrixAt(i, m4);

    // Sleek glowing vertical LED slit inlaid on the inner face of each full-height buttress!
    if (hScale > 0.8) {
      const slit = new THREE.Mesh(
        new THREE.BoxGeometry(0.05, 1.65, 0.06),
        rp.isNorth ? slitRedMat : slitBlueMat,
      );
      const inX = Math.abs(rp.x) >= PITCH_HALF_W - 0.2 ? -Math.sign(rp.x) * 0.15 : 0;
      const inZ = Math.abs(rp.z) >= PITCH_HALF_L - 0.2 ? -Math.sign(rp.z) * 0.15 : 0;
      slit.position.set(rp.x + inX, 1.65, rp.z + inZ);
      indoorWallsGroup.add(slit);
    }
  });
  ribInst.instanceMatrix.needsUpdate = true;
  indoorWallsGroup.add(ribInst);

  sc.set(1, 1, 1);
  shieldPylons.forEach((rp, i) => {
    const outX = Math.abs(rp.x) >= PITCH_HALF_W - 0.2 ? Math.sign(rp.x) * 0.20 : 0;
    const outZ = Math.abs(rp.z) >= PITCH_HALF_L - 0.2 ? Math.sign(rp.z) * 0.20 : 0;
    pos.set(rp.x + outX, WALL_HEIGHT + 1.82, rp.z + outZ);
    q.setFromAxisAngle(yAxis, rp.rotY);
    m4.compose(pos, q, sc);
    shieldPylonInst.setMatrixAt(i, m4);
  });
  shieldPylonInst.instanceMatrix.needsUpdate = true;
  indoorWallsGroup.add(shieldPylonInst);

  // --- 3. 45-DEGREE FUTURISTIC BANK-SHOT CORNER BULKHEADS (matches physics bevel 2.35m) ---
  const bevelLen = 2.35 * Math.SQRT2 + 0.25;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const isNorth = sz < 0;
      const cH = isNorth ? WALL_HEIGHT : 1.45;
      const cx = sx * (PITCH_HALF_W - 2.35 * 0.5);
      const cz = sz * (PITCH_HALF_L - 2.35 * 0.5);
      const rotY = Math.atan2(-sx, -sz);

      const cornerSlab = new THREE.Mesh(
        new THREE.BoxGeometry(bevelLen, cH, 0.72),
        isNorth ? cornerRedMat : cornerBlueMat,
      );
      cornerSlab.position.set(cx + sx * 0.26, cH * 0.5, cz + sz * 0.26);
      cornerSlab.rotation.y = rotY;
      cornerSlab.receiveShadow = true;
      indoorWallsGroup.add(cornerSlab);

      const cornerCap = new THREE.Mesh(
        new THREE.BoxGeometry(bevelLen + 0.16, 0.18, 0.88),
        copingMat,
      );
      cornerCap.position.set(cx + sx * 0.26, cH + 0.09, cz + sz * 0.26);
      cornerCap.rotation.y = rotY;
      indoorWallsGroup.add(cornerCap);

      // Glowing cyber-chevron trim strip across corner bounce plate
      const cornerGlow = new THREE.Mesh(
        new THREE.BoxGeometry(bevelLen - 0.5, 0.06, 0.06),
        isNorth ? slitRedMat : slitBlueMat,
      );
      cornerGlow.position.set(cx - sx * 0.02, cH * 0.65, cz - sz * 0.02);
      cornerGlow.rotation.y = rotY;
      indoorWallsGroup.add(cornerGlow);
    }
  }

  // --- 4. ENDWALLS & ARMORED SCI-FI GOAL RECESSES ---
  const sideSegW = PITCH_HALF_W - GOAL_HALF_W;
  for (const endSign of [-1, 1]) {
    const faceZ = endSign * PITCH_HALF_L;
    const isNorth = endSign < 0;
    const endH = isNorth ? WALL_HEIGHT : 1.35; // Keep near South wall low so broadcast camera stays 100% clear!

    for (const sx of [-1, 1]) {
      const segX = sx * (GOAL_HALF_W + sideSegW * 0.5 + 0.15);
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(sideSegW + 0.5, endH, 0.75),
        isNorth ? endWallRedMat : endWallBlueMat,
      );
      seg.position.set(segX, endH * 0.5, faceZ + endSign * 0.375);
      seg.receiveShadow = true;
      indoorWallsGroup.add(seg);

      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(sideSegW + 0.6, 0.18, 0.92),
        copingMat,
      );
      cap.position.set(segX, endH + 0.09, faceZ + endSign * 0.40);
      indoorWallsGroup.add(cap);
    }

    if (isNorth) {
      const endHousing = new THREE.Mesh(
        new THREE.BoxGeometry(PITCH_HALF_W * 2 + 1.2, 0.86, 0.55),
        titaniumMat,
      );
      endHousing.position.set(0, WALL_HEIGHT + 0.60, faceZ - 0.44);
      indoorWallsGroup.add(endHousing);

      const endCap = new THREE.Mesh(
        new THREE.BoxGeometry(PITCH_HALF_W * 2 + 1.4, 0.14, 0.84),
        copingMat,
      );
      endCap.position.set(0, WALL_HEIGHT + 1.08, faceZ - 0.42);
      indoorWallsGroup.add(endCap);

      const endLed = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_W * 2 - 0.6, 0.56), ledRedMat);
      endLed.position.set(0, WALL_HEIGHT + 0.60, faceZ - 0.14);
      indoorWallsGroup.add(endLed);

      const endBarrier = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_W * 2, 1.35), northBarrierMat);
      endBarrier.position.set(0, WALL_HEIGHT + 1.82, faceZ - 0.24);
      indoorWallsGroup.add(endBarrier);

      const endRail = new THREE.Mesh(
        new THREE.BoxGeometry(PITCH_HALF_W * 2 + 0.8, 0.10, 0.14),
        railBarMat,
      );
      endRail.position.set(0, WALL_HEIGHT + 2.52, faceZ - 0.24);
      indoorWallsGroup.add(endRail);
    } else {
      const lowLed = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_W * 2 - 1.2, 0.20), ledBlueMat);
      lowLed.position.set(0, endH - 0.16, faceZ - 0.02);
      lowLed.rotation.y = Math.PI;
      indoorWallsGroup.add(lowLed);
    }

    // Sci-Fi Armored Goal Recess
    const frameColor = isNorth ? 0xff455a : 0x3dc4ff;
    const goalFrameMat = new THREE.MeshStandardMaterial({
      color: 0x151e2c,
      metalness: 0.82,
      roughness: 0.30,
    });
    const glowStripMat = new THREE.MeshBasicMaterial({ color: frameColor });

    const crossbar = new THREE.Mesh(
      new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.9, 0.42, 0.78),
      goalFrameMat,
    );
    crossbar.position.set(0, GOAL_HEIGHT + 0.14, faceZ + endSign * 0.36);
    indoorWallsGroup.add(crossbar);

    const crossbarGlow = new THREE.Mesh(
      new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.2, 0.07, 0.12),
      glowStripMat,
    );
    crossbarGlow.position.set(0, GOAL_HEIGHT - 0.04, faceZ + endSign * 0.02);
    indoorWallsGroup.add(crossbarGlow);

    const strip = new THREE.Mesh(new THREE.BoxGeometry(GOAL_HALF_W * 2, 0.05, 0.16), glowStripMat);
    strip.position.set(0, 0.03, faceZ + endSign * 0.04);
    indoorWallsGroup.add(strip);

    const back = new THREE.Mesh(
      new THREE.BoxGeometry(GOAL_HALF_W * 2 + 0.4, GOAL_HEIGHT + 0.3, 0.40),
      titaniumMat,
    );
    back.position.set(0, GOAL_HEIGHT * 0.5, endSign * (PITCH_HALF_L + GOAL_DEPTH));
    indoorWallsGroup.add(back);

    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, GOAL_HEIGHT + 0.3, GOAL_DEPTH + 0.4),
        goalFrameMat,
      );
      post.position.set(sx * (GOAL_HALF_W + 0.21), GOAL_HEIGHT * 0.5, endSign * (PITCH_HALF_L + GOAL_DEPTH * 0.5));
      indoorWallsGroup.add(post);

      const jambLed = new THREE.Mesh(new THREE.BoxGeometry(0.06, GOAL_HEIGHT - 0.16, 0.09), glowStripMat);
      jambLed.position.set(sx * GOAL_HALF_W, GOAL_HEIGHT * 0.5, faceZ + endSign * 0.04);
      indoorWallsGroup.add(jambLed);
    }
  }
}

/**
 * Builds the futuristic 2099 Neo-Coliseum surround: stepped titanium spectator tiers with
 * glowing architectural rim lights, swept-forward blade floodlight pylons with plasma lamp
 * bars, and a glowing holographic North arena arch! Visible in BOTH Indoor Walls & Open Pitch.
 */
export function buildStadiumBowlAndGantries(parentGroup: THREE.Group): void {
  const bowlGroup = new THREE.Group();
  parentGroup.add(bowlGroup);

  const crowdTex = createFuturisticStandsTexture();
  const makeCrowdMat = (repX: number): THREE.MeshStandardMaterial => {
    const t = crowdTex.clone();
    t.repeat.set(repX, 1);
    t.needsUpdate = true;
    return new THREE.MeshStandardMaterial({
      map: t,
      roughness: 0.88,
      metalness: 0.20,
    });
  };

  const titaniumDeckMat = new THREE.MeshStandardMaterial({
    color: 0x111926,
    roughness: 0.65,
    metalness: 0.55,
  });
  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0x192434,
    metalness: 0.80,
    roughness: 0.34,
  });
  const accentBlueMat = new THREE.MeshBasicMaterial({
    color: 0x3ec8ff,
    transparent: true,
    opacity: 0.72,
  });
  const accentRedMat = new THREE.MeshBasicMaterial({
    color: 0xff4860,
    transparent: true,
    opacity: 0.70,
  });
  const plasmaLampMat = new THREE.MeshBasicMaterial({ color: 0xe8f6ff });
  const sideCrowdMat = makeCrowdMat(5);
  const northCrowdMat = makeCrowdMat(3.5);

  // --- 1. TIERED NEO-COLISEUM STANDS (West -X & East +X) ---
  for (const side of [-1, 1]) {
    const startX = side * (PITCH_HALF_W + 2.5);

    const lowerWall = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 3.6, PITCH_HALF_L * 2 + 12),
      titaniumDeckMat,
    );
    lowerWall.position.set(startX, 1.8, -2.0);
    bowlGroup.add(lowerWall);

    // Tier 1 angled raked seating deck
    const tier1 = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_HALF_L * 2 + 12, 9.5),
      sideCrowdMat,
    );
    tier1.position.set(startX + side * 4.4, 6.2, -2.0);
    tier1.rotation.order = 'YXZ';
    tier1.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    tier1.rotation.x = -0.78;
    bowlGroup.add(tier1);

    // Mid-deck cantilevered futuristic skybox fascia with dual neon trim rails!
    const balcony = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 1.35, PITCH_HALF_L * 2 + 14),
      titaniumDeckMat,
    );
    balcony.position.set(startX + side * 8.6, 10.1, -2.0);
    bowlGroup.add(balcony);

    for (const halfSign of [-1, 1]) {
      const mat = halfSign < 0 ? accentRedMat : accentBlueMat;
      const stripTop = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, PITCH_HALF_L + 5.2), mat);
      stripTop.position.set(startX + side * 7.45, 10.55, halfSign * (PITCH_HALF_L * 0.5 + 1.5) - 1.5);
      bowlGroup.add(stripTop);

      const stripBot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, PITCH_HALF_L + 5.2), mat);
      stripBot.position.set(startX + side * 7.45, 9.62, halfSign * (PITCH_HALF_L * 0.5 + 1.5) - 1.5);
      bowlGroup.add(stripBot);
    }

    // Tier 2 upper bowl fading cleanly into the stadium atmosphere
    const tier2 = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_HALF_L * 2 + 16, 11.5),
      sideCrowdMat,
    );
    tier2.position.set(startX + side * 12.8, 14.3, -2.0);
    tier2.rotation.order = 'YXZ';
    tier2.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    tier2.rotation.x = -0.82;
    bowlGroup.add(tier2);
  }

  // --- 2. NORTH END GRANDSTAND + FUTURISTIC SKY-ARCH BACKDROP (behind Red goal -Z!) ---
  const northStartZ = -(PITCH_HALF_L + 3.8);
  const northWall = new THREE.Mesh(
    new THREE.BoxGeometry(PITCH_HALF_W * 2 + 18, 3.8, 1.6),
    titaniumDeckMat,
  );
  northWall.position.set(0, 1.9, northStartZ);
  bowlGroup.add(northWall);

  const northTier1 = new THREE.Mesh(
    new THREE.PlaneGeometry(PITCH_HALF_W * 2 + 18, 10.0),
    northCrowdMat,
  );
  northTier1.position.set(0, 6.6, northStartZ - 4.6);
  northTier1.rotation.x = -0.78;
  bowlGroup.add(northTier1);

  const northBalcony = new THREE.Mesh(
    new THREE.BoxGeometry(PITCH_HALF_W * 2 + 22, 1.45, 2.2),
    titaniumDeckMat,
  );
  northBalcony.position.set(0, 10.6, northStartZ - 8.8);
  bowlGroup.add(northBalcony);

  const northStrip1 = new THREE.Mesh(new THREE.BoxGeometry(PITCH_HALF_W * 2 + 16, 0.14, 0.14), accentRedMat);
  northStrip1.position.set(0, 11.05, northStartZ - 7.65);
  bowlGroup.add(northStrip1);

  const northStrip2 = new THREE.Mesh(new THREE.BoxGeometry(PITCH_HALF_W * 2 + 16, 0.08, 0.14), accentBlueMat);
  northStrip2.position.set(0, 10.15, northStartZ - 7.65);
  bowlGroup.add(northStrip2);

  const northTier2 = new THREE.Mesh(
    new THREE.PlaneGeometry(PITCH_HALF_W * 2 + 24, 11.5),
    northCrowdMat,
  );
  northTier2.position.set(0, 14.8, northStartZ - 13.0);
  northTier2.rotation.x = -0.82;
  bowlGroup.add(northTier2);

  // Sweeping futuristic coliseum sky-arch framing the North end
  const archSpan = PITCH_HALF_W * 2 + 10;
  const archBeam = new THREE.Mesh(new THREE.BoxGeometry(archSpan, 0.85, 1.4), bladeMat);
  archBeam.position.set(0, 19.6, northStartZ - 8.2);
  bowlGroup.add(archBeam);

  const archGlow = new THREE.Mesh(new THREE.BoxGeometry(archSpan - 4, 0.14, 0.18), accentBlueMat);
  archGlow.position.set(0, 19.12, northStartZ - 7.45);
  bowlGroup.add(archGlow);

  // --- 3. 6 SWEPT-BLADE FUTURISTIC FLOODLIGHT PYLONS (sleek sci-fi masts!) ---
  const towerZs = [-15.5, 0.0, 15.5];
  for (const side of [-1, 1]) {
    for (const tz of towerZs) {
      const pylon = new THREE.Group();
      const baseX = side * (PITCH_HALF_W + 6.8);
      pylon.position.set(baseX, 0, tz);
      const isNorth = tz < 0;

      // Sleek tapered swept-inward titanium blade mast
      const mast = new THREE.Mesh(new THREE.BoxGeometry(0.65, 19.2, 1.35), bladeMat);
      mast.position.set(-side * 1.1, 9.6, 0);
      mast.rotation.z = side * 0.14;
      pylon.add(mast);

      // Glowing vertical accent blade edge facing the arena!
      const mastAccent = new THREE.Mesh(
        new THREE.BoxGeometry(0.10, 14.5, 0.16),
        isNorth ? accentRedMat : accentBlueMat,
      );
      mastAccent.position.set(-side * 1.45, 9.8, 0);
      mastAccent.rotation.z = side * 0.14;
      pylon.add(mastAccent);

      // Sleek cantilevered aero-wing floodlight canopy leaning over the pitch
      const wing = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.42, 2.2), bladeMat);
      wing.position.set(-side * 4.5, 18.7, 0);
      wing.rotation.z = side * 0.20;
      pylon.add(wing);

      // Continuous razor-sharp plasma floodlight bar aimed onto the steel deck
      const lampBar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 3.6), plasmaLampMat);
      lampBar.position.set(-side * 6.4, 18.0, 0);
      lampBar.rotation.z = side * 0.55;
      pylon.add(lampBar);

      const lampRim = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.10, 3.9),
        isNorth ? accentRedMat : accentBlueMat,
      );
      lampRim.position.set(-side * 6.55, 17.85, 0);
      lampRim.rotation.z = side * 0.55;
      pylon.add(lampRim);

      bowlGroup.add(pylon);
    }
  }
}

/**
 * Sleek futuristic low armored touchline curbs + glowing cyber corner bollards for Open Pitch.
 */
export function buildArmoredOpenCurbs(openPitchGroup: THREE.Group): void {
  const curbMat = new THREE.MeshStandardMaterial({
    color: 0x182230,
    metalness: 0.78,
    roughness: 0.42,
  });
  const clampMat = new THREE.MeshStandardMaterial({
    color: 0x2b394e,
    metalness: 0.80,
    roughness: 0.34,
  });
  const railRedMat = new THREE.MeshBasicMaterial({ color: 0xff4860, transparent: true, opacity: 0.72 });
  const railBlueMat = new THREE.MeshBasicMaterial({ color: 0x3ec8ff, transparent: true, opacity: 0.72 });

  for (const side of [-1, 1]) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, PITCH_HALF_L * 2 + 0.8), curbMat);
    curb.position.set(side * (PITCH_HALF_W + 0.23), 0.08, 0);
    curb.receiveShadow = true;
    openPitchGroup.add(curb);

    for (const halfSign of [-1, 1]) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.04, PITCH_HALF_L - 0.15),
        halfSign < 0 ? railRedMat : railBlueMat,
      );
      rail.position.set(side * (PITCH_HALF_W + 0.04), 0.17, halfSign * (PITCH_HALF_L * 0.5));
      openPitchGroup.add(rail);
    }

    const cellL = (PITCH_HALF_L * 2) / DECK_ROWS;
    for (let r = 0; r <= DECK_ROWS; r++) {
      const z = -PITCH_HALF_L + r * cellL;
      if (Math.abs(z) < 1.3) continue;
      const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.22, 0.32), clampMat);
      clamp.position.set(side * (PITCH_HALF_W + 0.26), 0.11, z);
      openPitchGroup.add(clamp);
    }
  }

  const sideSegW = PITCH_HALF_W - GOAL_HALF_W;
  for (const endSign of [-1, 1]) {
    const isNorth = endSign < 0;
    for (const sx of [-1, 1]) {
      const endCurb = new THREE.Mesh(new THREE.BoxGeometry(sideSegW + 0.46, 0.16, 0.46), curbMat);
      endCurb.position.set(sx * (GOAL_HALF_W + sideSegW * 0.5 + 0.23), 0.08, endSign * (PITCH_HALF_L + 0.23));
      endCurb.receiveShadow = true;
      openPitchGroup.add(endCurb);

      const endGlow = new THREE.Mesh(
        new THREE.BoxGeometry(sideSegW - 0.2, 0.04, 0.06),
        isNorth ? railRedMat : railBlueMat,
      );
      endGlow.position.set(sx * (GOAL_HALF_W + sideSegW * 0.5), 0.17, endSign * (PITCH_HALF_L + 0.04));
      openPitchGroup.add(endGlow);

      // Sleek cyber corner bollard pylon with glowing top accent
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.46, 0.58), clampMat);
      pylon.position.set(sx * (PITCH_HALF_W + 0.30), 0.23, endSign * (PITCH_HALF_L + 0.30));
      pylon.rotation.y = Math.PI / 4;
      openPitchGroup.add(pylon);

      const pylonCap = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.05, 0.46),
        isNorth ? railRedMat : railBlueMat,
      );
      pylonCap.position.set(sx * (PITCH_HALF_W + 0.30), 0.48, endSign * (PITCH_HALF_L + 0.30));
      pylonCap.rotation.y = Math.PI / 4;
      openPitchGroup.add(pylonCap);
    }
  }
}
