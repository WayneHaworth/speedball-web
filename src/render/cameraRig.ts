import * as THREE from 'three';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  // Classic steep vertical Speedball 2 overhead view (dead-straight centered, full pitch width & all 4 domes framed!)
  orbitYaw = 0.0;
  orbitPitch = 0.80; // ~46 deg broadcast angle (slightly lower so the arena walls read)
  distance = 20.5;
  matchMode = false;

  private focus = new THREE.Vector3(0, 0.6, 0.0);
  private shake = 0;
  private isDragging = false;
  private lastX = 0;
  private lastY = 0;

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
    humanPos: THREE.Vector3,
  ): void {
    const target = new THREE.Vector3();
    if (this.matchMode) {
      // Classic vertical Speedball 2 tracking: keeps pitch centered horizontally while tracking ball up/down!
      target.copy(ballPos).multiplyScalar(0.88).addScaledVector(humanPos, 0.12);
      target.x = Math.max(-4.5, Math.min(4.5, target.x * 0.45));
      target.z += Math.max(-3.5, Math.min(3.5, ballVel.z * 0.14));
      target.z = Math.max(-13.5, Math.min(13.5, target.z));
      target.y = 0.6;
    } else {
      target.set(humanPos.x * 0.35, 0.6, humanPos.z * 0.6);
    }

    this.focus.lerp(target, Math.min(1, dt * (this.matchMode ? 6.5 : 9.0)));

    const horiz = Math.cos(this.orbitPitch) * this.distance;
    const vert = Math.sin(this.orbitPitch) * this.distance;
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
