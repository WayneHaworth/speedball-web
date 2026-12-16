import * as THREE from 'three';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  // Classic steep vertical Speedball 2 overhead view (dead-straight centered, full pitch width & all 4 domes framed!)
  orbitYaw = 0.0;
  orbitPitch = 0.80; // ~46 deg broadcast angle (slightly lower so the arena walls read)
  distance = 20.5;
  matchMode = false;

  private focus = new THREE.Vector3(0, 0.6, 0.0);
  private autoZoomOffset = 0;
  private shake = 0;
  private isDragging = false;
  private lastX = 0;
  private lastY = 0;
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpHumanMid = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.2, 160);

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        this.isDragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      } else if (e.button === 1) {
        e.preventDefault();
        this.resetView();
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.orbitYaw -= dx * 0.0055;
      this.orbitPitch = Math.max(0.16, Math.min(1.32, this.orbitPitch + dy * 0.0055));
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.isDragging = false;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.distance = Math.max(4.2, Math.min(34.0, this.distance + e.deltaY * 0.012));
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyC' && !(e.target instanceof HTMLInputElement)) {
        this.resetView();
      }
    });
  }

  isOrbiting(): boolean {
    return this.isDragging;
  }

  resetView(): void {
    this.orbitYaw = 0.0;
    this.orbitPitch = 0.80;
    this.distance = this.matchMode ? 21.5 : 20.5;
    this.autoZoomOffset = 0;
  }

  addShake(amount: number): void {
    this.shake = Math.min(1.2, this.shake + amount);
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  update(
    dt: number,
    ballPos: THREE.Vector3,
    ballVel: THREE.Vector3,
    humanPositions: THREE.Vector3[],
    carrierFacingZ = 0,
  ): void {
    // 1. Compute centroid of controlled human player(s) (1P or 2P couch!)
    const humanMid = this.tmpHumanMid.set(0, 0, 0);
    if (humanPositions.length > 0) {
      for (const hp of humanPositions) humanMid.add(hp);
      humanMid.multiplyScalar(1 / humanPositions.length);
    } else {
      humanMid.copy(ballPos);
    }

    // 2. If zoomed way in (<12m in Free Roam for model inspection), follow player directly with zero auto-pullback!
    const inspectZoom = !this.matchMode && this.distance < 12.0;
    const target = this.tmpTarget;
    if (inspectZoom) {
      target.set(humanMid.x * 0.65, 0.7, humanMid.z * 0.85);
    } else {
      // Ball-primary broadcast anchor (82% ball in Match, 76% ball in Free Roam) + player framing blend
      const ballWeight = this.matchMode ? 0.82 : 0.76;
      target.copy(ballPos).multiplyScalar(ballWeight).addScaledVector(humanMid, 1 - ballWeight);

      // Directional look-ahead: velocity lead on loose ball/passes, or subtle forward bias when dribbling
      const vSpd = Math.hypot(ballVel.x, ballVel.z);
      if (vSpd > 2.2) {
        target.x += Math.max(-1.6, Math.min(1.6, ballVel.x * 0.08));
        target.z += Math.max(-3.8, Math.min(3.8, ballVel.z * 0.16));
      } else if (Math.abs(carrierFacingZ) > 0.1) {
        target.z += carrierFacingZ * 1.6;
      }

      // Rock-steady horizontal damping + pitch end-line clamps
      target.x = Math.max(-4.8, Math.min(4.8, target.x * 0.42));
      target.z = Math.max(-14.2, Math.min(14.2, target.z));
      target.y = 0.6;
    }

    // 3. Subtle Dynamic Auto-Zoom: smoothly pulls back when ball & controlled player(s) spread apart
    let maxSpread = 0;
    for (const hp of humanPositions) {
      const dx = (hp.x - ballPos.x) * 0.75;
      const dz = (hp.z - ballPos.z) * 1.15;
      maxSpread = Math.max(maxSpread, Math.hypot(dx, dz));
    }
    if (humanPositions.length >= 2) {
      const dx = (humanPositions[0].x - humanPositions[1].x) * 0.75;
      const dz = (humanPositions[0].z - humanPositions[1].z) * 1.15;
      maxSpread = Math.max(maxSpread, Math.hypot(dx, dz));
    }

    const zoomInfluence = Math.max(0, Math.min(1, (this.distance - 10.0) / 8.0));
    const desiredExtra = Math.max(0, Math.min(6.0, (maxSpread - 7.5) * 0.36)) * zoomInfluence;
    const zoomRate = desiredExtra > this.autoZoomOffset ? 2.8 : 1.7;
    this.autoZoomOffset += (desiredExtra - this.autoZoomOffset) * Math.min(1, dt * zoomRate);

    this.focus.lerp(target, Math.min(1, dt * (this.matchMode ? 6.2 : 7.0)));

    const effDist = this.distance + this.autoZoomOffset;
    const horiz = Math.cos(this.orbitPitch) * effDist;
    const vert = Math.sin(this.orbitPitch) * effDist;
    const cx = this.focus.x + Math.sin(this.orbitYaw) * horiz;
    const cy = this.focus.y + vert;
    const cz = this.focus.z + Math.cos(this.orbitYaw) * horiz;

    this.camera.position.set(cx, cy, cz);

    if (this.shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 0.65;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.45;
      this.shake = Math.max(0, this.shake - dt * 2.8);
    }

    this.camera.lookAt(this.focus);
  }

  getForwardXZ(): { x: number; z: number } {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    const l = Math.hypot(dir.x, dir.z) || 1;
    return { x: dir.x / l, z: dir.z / l };
  }

  getRightXZ(): { x: number; z: number } {
    const f = this.getForwardXZ();
    return { x: -f.z, z: f.x };
  }
}
