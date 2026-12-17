import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { makeActor, shadow } from './actor.ts';
import { W, D, type Impact, type Pit } from './sim.ts';

function floorTexture() {
  const c = document.createElement('canvas');
  c.width = W * 256;
  c.height = D * 256;
  const ctx = c.getContext('2d')!;
  ctx.scale(128, 128);
  ctx.fillStyle = '#717781';
  ctx.fillRect(0, 0, 2 * W, 2 * D);
  ctx.translate(W, D);
  ctx.fillStyle = '#585f69';
  for (let i = -6; i <= 6; i += 2) ctx.fillRect(i, -D, 0.014, D * 2);
  for (let i = -3; i <= 3; i += 2) ctx.fillRect(-W, i, W * 2, 0.014);
  ctx.strokeStyle = '#c7cbd1';
  ctx.lineWidth = 0.043;
  ctx.beginPath();
  ctx.arc(0, 0, 1.65, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle;
  ctx.fillRect(-0.02, -D, 0.04, 2 * D);
  ctx.strokeRect(-W + 0.36, -D + 0.36, 2 * W - 0.72, 2 * D - 0.72);
  for (const sign of [-1, 1]) {
    for (let i = -5; i <= 5; i++) ctx.fillRect(i - 0.023, sign * (D - 0.36), 0.046, sign * -0.13);
    for (let i = -3; i <= 3; i++) ctx.fillRect(sign * (W - 0.36), i - 0.023, sign * -0.13, 0.046);
    for (const end of [-1, 1]) {
      ctx.save();
      ctx.translate(end * (W - 0.36), sign * (D - 0.36));
      ctx.scale(end, sign);
      ctx.fillStyle = '#f2b737';
      ctx.fillRect(-1.25, -0.055, 1.305, 0.11);
      ctx.fillRect(-0.055, -1.25, 0.11, 1.25);
      ctx.restore();
    }
  }
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Paint the count straight onto the two centre pads on the far wall.
function wallCounter(panel: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>, colour: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const digits = new T.Mesh(
    new T.PlaneGeometry(1.21, 1.2),
    new T.MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
    }),
  );
  digits.position.z = 0.18;
  panel.add(digits);
  let previous = -1;
  let pulse = 0;
  return (score: number, dt: number) => {
    if (score !== previous) {
      pulse = score > previous && previous >= 0 ? 1 : 0;
      ctx.clearRect(0, 0, 256, 256);
      ctx.fillStyle = colour;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 215px Arial, sans-serif';
      ctx.fillText(String(score), 128, 142, 235);
      map.needsUpdate = true;
      previous = score;
    }
    digits.scale.setScalar(1 + 0.32 * pulse);
    panel.material.emissive.set(colour).multiplyScalar(pulse * 0.35);
    pulse = Math.max(0, pulse - dt * 2.3);
  };
}

export async function makeView() {
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  document.body.prepend(renderer.domElement);
  const scene = new T.Scene();
  scene.background = new T.Color(0x14171d);
  const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 70);
  const eye = new T.Vector3(0, 15, 12);
  camera.position.copy(eye);
  camera.lookAt(0, 0.32, 0);
  function resize() {
    const ratio = innerWidth / innerHeight,
      h = Math.max(9.55, 15.55 / ratio);
    Object.assign(camera, { left: (-h * ratio) / 2, right: (h * ratio) / 2, top: h / 2, bottom: -h / 2 });
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  }
  resize();
  window.addEventListener('resize', resize);
  scene.add(new T.HemisphereLight(0xf4f8ff, 0xb2b0c3, 1.5));
  const key = new T.DirectionalLight(0xfff5ed, 2.15);
  key.position.set(-5, 11, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 28 });
  key.shadow.normalBias = 0.022;
  const edge = new T.DirectionalLight(0xb6ddff, 2.3);
  edge.position.set(1, 3, -6);
  scene.add(key, edge);
  const floor = new T.Mesh(
    new T.PlaneGeometry(W * 2, D * 2),
    new T.MeshStandardMaterial({ map: floorTexture(), roughness: 0.86 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const apron = new T.Mesh(
    new T.BoxGeometry(W * 2 + 1.1, 0.1, D * 2 + 1.1),
    new T.MeshStandardMaterial({ color: 0x191c23 }),
  );
  apron.position.y = -0.06;
  scene.add(apron);
  const panels: { mesh: T.Mesh; home: T.Vector3; normal: T.Vector3; kick: number }[] = [];
  const counters: ReturnType<typeof wallCounter>[] = [];
  for (const side of [-1, 1])
    for (const across of [true, false]) {
      const half = across ? W + 0.35 : D,
        count = across ? 10 : 6;
      const height = across && side > 0 ? 0.38 : 1.36;
      const geo = new RoundedBoxGeometry((half * 2) / count - 0.018, height, 0.35, 2, 0.047);
      for (let i = 0; i < count; i++) {
        const along = ((2 * (i + 0.5)) / count - 1) * half;
        const mesh = new T.Mesh(geo, new T.MeshStandardMaterial({ color: 0x414952, roughness: 0.72 }));
        const normal = new T.Vector3(across ? 0 : side, 0, across ? side : 0);
        mesh.position.set(
          across ? along : side * (W + 0.175),
          height / 2,
          across ? side * (D + 0.175) : along,
        );
        if (!across) mesh.rotation.y = Math.PI / 2;
        mesh.receiveShadow = true;
        mesh.castShadow = true;
        const stripe = new T.Mesh(
          new T.BoxGeometry((half * 2) / count - 0.11, 0.012, 0.062),
          new T.MeshStandardMaterial({
            color: i === 0 || i === count - 1 ? 0xffbb25 : 0xafb4ba,
          }),
        );
        stripe.position.y = height / 2;
        if (across && side < 0 && (i === 4 || i === 5)) {
          const colour = i === 4 ? '#48ceff' : '#ff5364';
          stripe.material.color.set(colour);
          counters.push(wallCounter(mesh, colour));
        }
        mesh.add(stripe);
        scene.add(mesh);
        panels.push({ mesh, home: mesh.position.clone(), normal, kick: 0 });
      }
    }

  const loader = new GLTFLoader();
  const [gltf, runner] = await Promise.all([
    loader.loadAsync('./assets/models/brawler_league.glb'),
    loader.loadAsync('./assets/models/runner_league.glb'),
  ]);
  const actors = [
    makeActor(scene, gltf, false),
    makeActor(scene, gltf, true),
    makeActor(scene, runner, false, true),
    makeActor(scene, runner, true, true),
  ];
  const ball = new T.Mesh(
    new T.SphereGeometry(0.208, 32, 24),
    new T.MeshStandardMaterial({
      color: 0xffb516,
      roughness: 0.37,
      emissive: 0x8f3900,
    }),
  );
  for (const axis of ['x', 'y', 'z'] as const) {
    const seam = new T.Mesh(
      new T.TorusGeometry(0.205, 0.013, 6, 48),
      new T.MeshBasicMaterial({ color: 0x321f0c }),
    );
    seam.rotation[axis] = Math.PI / 2;
    ball.add(seam);
  }
  ball.castShadow = true;
  const ballShadow = shadow(0.86);
  scene.add(ball, ballShadow);
  const flecks = Array.from({ length: 80 }, () => {
    const mesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial());
    scene.add(mesh);
    mesh.visible = false;
    return { mesh, v: new T.Vector3(), life: 0 };
  });
  let cursor = 0;
  const trail = Array.from({ length: 10 }, (_, i) => {
    const mesh = new T.Mesh(
      new T.SphereGeometry(0.19 - i * 0.013, 10, 6),
      new T.MeshBasicMaterial({
        color: 0xffba2d,
        transparent: true,
        opacity: 0.44 - i * 0.04,
        depthWrite: false,
      }),
    );
    scene.add(mesh);
    return mesh;
  });
  let kick = 0;
  const impulse = new T.Vector3();
  const savePulse = new T.Mesh(
    new T.RingGeometry(0.94, 1, 64),
    new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }),
  );
  savePulse.rotation.x = -Math.PI / 2;
  savePulse.visible = false;
  scene.add(savePulse);
  let pulseTime = 0;
  function effect(e: Impact, pit: Pit) {
    if (e.kind === 'save') {
      pulseTime = 0.36;
      savePulse.position.set(e.x, 0.035, e.z);
      return;
    }
    const hard = e.kind === 'hit' || e.kind === 'slam' || e.kind === 'strike';
    if (hard) {
      const index = pit.players.findIndex(
        (p) => (p.down || p.stun) && Math.hypot(p.x - e.x, p.z - e.z) < 0.8,
      );
      if (index >= 0) actors[index].flash();
    }
    if (e.kind === 'slam' || e.kind === 'bounce') {
      for (const panel of panels) {
        const d = Math.hypot(panel.home.x - e.x, panel.home.z - e.z);
        if (d < 1.65) panel.kick = Math.max(panel.kick, (1.65 - d) * e.strength * 0.22);
      }
    }
    if (e.kind === 'catch') return;
    const force = e.strength * (hard ? 1 : 0.23);
    impulse.set(e.dx, 0, e.dz).multiplyScalar(force);
    kick = Math.max(kick, force);
    const wall = e.kind === 'slam' || e.kind === 'bounce';
    for (let i = 0; i < (hard ? 25 : 6); i++) {
      const f = flecks[cursor++ % flecks.length];
      f.mesh.visible = true;
      const offset = e.kind === 'slam' ? 0.38 : hard ? -0.58 : 0;
      f.mesh.position.set(e.x + e.dx * offset, e.kind === 'rush' ? 0.15 : e.y, e.z + e.dz * offset);
      f.mesh.material.color.setHex(i % 3 === 0 ? 0xffb32e : i % 3 === 1 ? 0xffffff : 0x343841);
      const rand = () => Math.random() - 0.5;
      const sign = wall || !hard ? -1 : 1;
      f.v
        .set(sign * e.dx * 3 + rand() * 10, rand() * 7 + 2, sign * e.dz * 3 + rand() * 10)
        .multiplyScalar(0.4 + force);
      f.mesh.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), f.v.clone().normalize());
      f.life = 0.13 + Math.random() * 0.2;
    }
  }
  return (pit: Pit, dt: number, realDt: number, local = 0, second = -1) => {
    counters.forEach((update, i) => update(pit.score[i], realDt));
    for (const e of pit.events) effect(e, pit);
    pulseTime = pit.time ? Math.max(0, pulseTime - realDt) : 0;
    savePulse.visible = pulseTime > 0;
    savePulse.material.opacity = pulseTime / 0.36;
    savePulse.scale.setScalar(1.95 - pulseTime * 2.5);
    const b = pit.ball;
    actors.forEach((actor, i) => {
      actor.root.visible = !!pit.players[i];
      if (!actor.root.visible) return;
      const player = pit.players[i];
      const finisher = pit.doubles && pit.players.some((target) => pit.canFinish(player, target));
      actor.update(
        player,
        pit.time,
        dt,
        b.owner === i ? ball : null,
        finisher,
        i === local ? 0xffffff : i === second ? 0x70ffad : 0,
      );
    });
    if (b.owner < 0) {
      ball.position.set(b.x, b.y, b.z);
      ball.rotation.x += b.vz * dt * 3;
      ball.rotation.z -= b.vx * dt * 3;
    }
    ballShadow.visible = b.owner < 0;
    ballShadow.position.set(b.x, 0.011, b.z);
    ballShadow.material.opacity = 1 - b.y * 0.28;
    ball.material.emissive.setHex(b.scramble ? 0xffefac : 0x8f3900);
    trail.forEach((t, i) => {
      t.visible = b.live || b.scramble;
      if (!t.visible) return;
      t.material.color.setHex(
        b.scramble ? 0xfff6ce : b.banked ? 0xffd733 : pit.canStun ? 0xff9030 : 0xa7b7c9,
      );
      t.position.set(b.x - b.vx * 0.006 * i, b.y - b.vy * 0.006 * i, b.z - b.vz * 0.006 * i);
    });
    if (!pit.time) {
      kick = 0;
      flecks.forEach((f) => (f.life = 0));
      panels.forEach((p) => (p.kick = 0));
    }
    for (const f of flecks) {
      f.life -= realDt;
      f.mesh.visible = f.life > 0;
      if (!f.mesh.visible) continue;
      f.v.y -= 26 * realDt;
      f.mesh.position.addScaledVector(f.v, realDt);
      if (f.mesh.position.y < 0) f.life = 0;
      const s = Math.min(1, f.life * 9);
      f.mesh.scale.set(0.034 * s, 0.18 * s, 0.043 * s);
    }
    for (const p of panels) {
      p.mesh.position.copy(p.home).addScaledVector(p.normal, p.kick);
      p.kick *= Math.exp(-realDt * 13);
    }
    kick *= Math.exp(-realDt * 13);
    const amount = kick * pit.tune.shake;
    camera.position.copy(eye).addScaledVector(impulse, amount * 0.15);
    camera.position.y += (Math.random() - 0.5) * amount * 0.24;
    camera.zoom = 1 + amount * 0.024;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
}
