import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { RoomClient } from './net/roomClient.ts';
import { ArenaScene } from './render/arenaScene.ts';
import { CameraRig } from './render/cameraRig.ts';
import { loadCharacterAssets, PlayerRigView } from './render/characterRig.ts';
import { ROSTER_4V4 } from './sim/constants.ts';
import { GameSim } from './sim/gameSim.ts';
import type { HumanInput, SimSnapshot } from './sim/types.ts';
import { GameHUD } from './ui/hud.ts';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;

  const scene = new THREE.Scene();
  const cameraRig = new CameraRig(canvas);

  // Initialize Three.js WebGPURenderer (uses native WebGPU on supported browsers, automatic WebGL2 fallback!)
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  await renderer.init();

  const backendName = (renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const localSim = new GameSim();
  localSim.addHuman('local', 0);

  const roomClient = new RoomClient();
  const isGuest = (): boolean => roomClient.status.connected && roomClient.status.role === 'guest';
  const isHost = (): boolean => roomClient.status.connected && roomClient.status.role === 'host';
  let prevSnap: SimSnapshot = localSim.getSnapshot();
  let latestSnap: SimSnapshot = localSim.getSnapshot();
  let netInterpTime = 0;
  let guestInputAccum = 0;
  const NET_SNAP_INTERVAL = 1 / 30;
  const GUEST_INPUT_INTERVAL = 1 / 45;
  let pendingOnlineEvents: SimSnapshot['events'] = [];
  let pendingHostBroadcastEvents: SimSnapshot['events'] = [];

  const lerpAngle = (a: number, b: number, t: number): number => {
    let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * t;
  };

  const buildInterpolatedSnap = (a: SimSnapshot, b: SimSnapshot, alpha: number): SimSnapshot => {
    const t = Math.max(0, Math.min(1, alpha));
    // Snap cleanly on big teleports (warp tunnel / kickoff reset) instead of streaking across the pitch!
    const ballJump = Math.hypot(b.ball.x - a.ball.x, b.ball.z - a.ball.z);
    const bt = ballJump > 6.0 ? 1.0 : t;
    return {
      ...b,
      ball: {
        ...b.ball,
        x: a.ball.x + (b.ball.x - a.ball.x) * bt,
        y: a.ball.y + (b.ball.y - a.ball.y) * bt,
        z: a.ball.z + (b.ball.z - a.ball.z) * bt,
      },
      players: b.players.map((pb, idx) => {
        const pa = a.players[idx];
        if (!pa || Math.hypot(pb.x - pa.x, pb.z - pa.z) > 4.0) return pb;
        return {
          ...pb,
          x: pa.x + (pb.x - pa.x) * t,
          z: pa.z + (pb.z - pa.z) * t,
          yaw: lerpAngle(pa.yaw, pb.yaw, t),
          chargeRatio: pa.chargeRatio + (pb.chargeRatio - pa.chargeRatio) * t,
        };
      }),
    };
  };

  const arena = new ArenaScene(scene);

  const hud = new GameHUD(hudRoot, {
    onModeSelected: (isMatch) => {
      if (isGuest()) {
        roomClient.sendMode(isMatch);
      } else {
        if (isMatch) localSim.startNewMatch();
        else localSim.enterFreeRoam();
      }
      cameraRig.matchMode = isMatch;
      cameraRig.resetView();
    },
    onArenaStyleSelected: (openPitch) => {
      arena.setOpenPitch(openPitch);
    },
    onGoalStyleSelected: (style) => {
      arena.setGoalStyle(style);
    },
    onDropBall: () => {
      if (isGuest()) roomClient.sendDropBall();
      else localSim.dropBallNearClient('local');
    },
    onPreviewAnim: (anim) => {
      const localId = isGuest() ? roomClient.status.clientId : 'local';
      const activeP = latestSnap.players.find((p) => p.controlledBy === localId) ?? latestSnap.players[0];
      const rig = playerViews.find((v) => v.id === activeP.id);
      rig?.playPreview(anim);
    },
    onLightingChange: (key, val) => {
      if (key === 'ambient') arena.setAmbientEnergy(val);
      else if (key === 'key') arena.setKeyEnergy(val);
      else if (key === 'flood') arena.setFloodEnergy(val);
      else if (key === 'ballSpot') arena.setBallSpotEnergy(val);
      else if (key === 'ballCone') arena.setBallSpotConeDeg(val);
      else if (key === 'pom') arena.setPomDepth(val);
      else if (key === 'tileGap') arena.setTilePadding(val);
      else if (key === 'bevel') arena.setBevelStrength(val);
      else if (key === 'ao') arena.setCavityAO(val);
      else if (key === 'rough') arena.setFloorRoughness(val);
    },
    onBallSpotColor: (val) => {
      if (val === 'team') arena.setBallSpotTeamAuto(true);
      else arena.setBallSpotColor(val);
    },
    onFloodTrackToggle: (enabled) => {
      arena.floodTrackBall = enabled;
    },
    onSmokeChange: (key, val) => {
      if (key === 'density') arena.smokeDensity = val;
      else if (key === 'speed') arena.smokeSpeed = val;
      else if (key === 'height') arena.smokeHeight = val;
    },
    onJoinRoom: (code) => roomClient.connect(code),
    onLeaveRoom: () => {
      roomClient.disconnect();
      prevSnap = localSim.getSnapshot();
      latestSnap = localSim.getSnapshot();
    },
    onSwitchTeam: (team) => {
      if (isGuest()) {
        roomClient.sendTeam(team);
      } else {
        localSim.setHumanTeam('local', team);
        roomClient.setLocalHostTeam(team);
      }
    },
  });

  hud.setBackendName(backendName);

  roomClient.onStatusChange = (st) => {
    hud.setRoomStatus(st);
  };
  roomClient.onSnapshot = (snap) => {
    prevSnap = latestSnap;
    latestSnap = snap;
    netInterpTime = 0;
    if (snap.events.length > 0) pendingOnlineEvents.push(...snap.events);
  };
  roomClient.onGuestJoin = (clientId, preferredTeam) => {
    const session = localSim.addHuman(clientId, preferredTeam);
    hud.showBanner('FRIEND JOINED ROOM!', '#62f2ba', 1.4);
    return session.team;
  };
  roomClient.onGuestLeave = (clientId) => {
    localSim.removeHuman(clientId);
  };
  roomClient.onGuestTeam = (clientId, team) => {
    localSim.setHumanTeam(clientId, team);
    return team;
  };
  roomClient.onGuestMode = (isMatch) => {
    if (isMatch) localSim.startNewMatch();
    else localSim.enterFreeRoam();
  };
  roomClient.onGuestDropBall = (clientId) => {
    localSim.dropBallNearClient(clientId);
  };

  // Load Tripo GLBs + Mixamo/Tripo FBX animations
  const assets = await loadCharacterAssets((msg) => hud.setLoading(msg));
  const playerViews: PlayerRigView[] = ROSTER_4V4.map(
    (slot) => new PlayerRigView(scene, assets, slot.id, slot.team, slot.archetype),
  );
  hud.setLoading(null);

  // Auto-join room if ?room= query parameter is present
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) {
    roomClient.connect(urlRoom);
  }

  // Keyboard & Hybrid Mouse Aim input tracking
  const keys = new Set<string>();
  let primaryJustPressed = false;
  let switchJustPressed = false;
  let useMouseAim = false;
  let mouseNdcX = 0;
  let mouseNdcY = 0;
  let lastMousePx = 0;
  let lastMousePy = 0;
  const raycaster = new THREE.Raycaster();
  const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.65);
  const aimHit = new THREE.Vector3();

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (!keys.has(e.code)) {
      if (e.code === 'Space') primaryJustPressed = true;
      if (e.code === 'KeyE' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        switchJustPressed = true;
      }
      if (e.code === 'KeyR') {
        if (isGuest()) {
          roomClient.sendMode(latestSnap.mode === 'match');
        } else if (localSim.mode === 'match') {
          localSim.startNewMatch();
        } else {
          localSim.enterFreeRoam();
        }
      }
    }
    keys.add(e.code);
    if (e.code === 'Space') e.preventDefault();
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'Space') useMouseAim = false;
  });

  window.addEventListener('pointermove', (e) => {
    mouseNdcX = (e.clientX / window.innerWidth) * 2 - 1;
    mouseNdcY = -(e.clientY / window.innerHeight) * 2 + 1;
    if (keys.has('Space') && !cameraRig.isOrbiting()) {
      if (Math.hypot(e.clientX - lastMousePx, e.clientY - lastMousePy) > 3.5) {
        useMouseAim = true;
      }
    }
    lastMousePx = e.clientX;
    lastMousePy = e.clientY;
  });

  window.addEventListener('resize', () => {
    cameraRig.resize(window.innerWidth, window.innerHeight);
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Main 60Hz fixed-step sim + render loop
  let lastTime = performance.now();
  let accumulator = 0;
  const FIXED_DT = 1 / 60;
  let hitStopTimer = 0;
  let lastActiveBadgeKey = '';

  const ballPosVec = new THREE.Vector3();
  const ballVelVec = new THREE.Vector3();
  const humanPosVec = new THREE.Vector3();

  function buildCurrentInput(): HumanInput {
    const ix = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const iz = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    const fwd = cameraRig.getForwardXZ();
    const right = cameraRig.getRightXZ();
    const moveX = right.x * ix + fwd.x * -iz;
    const moveZ = right.z * ix + fwd.z * -iz;

    let aimWorldX = 0;
    let aimWorldZ = 0;
    if (useMouseAim && !cameraRig.isOrbiting()) {
      raycaster.setFromCamera(new THREE.Vector2(mouseNdcX, mouseNdcY), cameraRig.camera);
      if (raycaster.ray.intersectPlane(aimPlane, aimHit)) {
        aimWorldX = aimHit.x;
        aimWorldZ = aimHit.z;
      }
    }

    const inp: HumanInput = {
      moveX,
      moveZ,
      steerX: ix,
      steerZ: iz,
      primaryHeld: keys.has('Space'),
      primaryJustPressed,
      switchJustPressed,
      useMouseAim: useMouseAim && !cameraRig.isOrbiting(),
      aimWorldX,
      aimWorldZ,
    };
    primaryJustPressed = false;
    switchJustPressed = false;
    return inp;
  }

  function animate(now: number): void {
    requestAnimationFrame(animate);
    const rawDt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    // Brief crunchy hit-stop on tackles (visual feel!)
    const timeScale = hitStopTimer > 0 ? 0.16 : 1.0;
    if (hitStopTimer > 0) hitStopTimer = Math.max(0, hitStopTimer - rawDt);
    const dt = rawDt * timeScale;

    let frameEvents: SimSnapshot['events'] = [];
    let renderAlpha = 1.0;

    if (isGuest()) {
      guestInputAccum += rawDt;
      if (guestInputAccum >= GUEST_INPUT_INTERVAL || primaryJustPressed || switchJustPressed) {
        guestInputAccum = 0;
        const inp = buildCurrentInput();
        roomClient.sendInput(inp);
      }
      netInterpTime += rawDt;
      renderAlpha = Math.min(1.0, netInterpTime / NET_SNAP_INTERVAL);
      if (pendingOnlineEvents.length > 0) {
        frameEvents = pendingOnlineEvents;
        pendingOnlineEvents = [];
      }
    } else {
      accumulator += dt;
      while (accumulator >= FIXED_DT) {
        prevSnap = latestSnap;
        const inp = buildCurrentInput();
        const map = isHost() ? roomClient.consumeRemoteInputs() : new Map<string, HumanInput>();
        map.set('local', inp);
        latestSnap = localSim.step(FIXED_DT, map);
        if (latestSnap.events.length > 0) {
          frameEvents.push(...latestSnap.events);
          if (isHost()) pendingHostBroadcastEvents.push(...latestSnap.events);
        }
        if (isHost() && localSim.tick % 2 === 0) {
          roomClient.broadcastSnapshot({
            ...latestSnap,
            events: pendingHostBroadcastEvents,
          });
          pendingHostBroadcastEvents = [];
        }
        accumulator -= FIXED_DT;
      }
      renderAlpha = accumulator / FIXED_DT;
    }

    const renderSnap = buildInterpolatedSnap(prevSnap, latestSnap, renderAlpha);

    // Trigger HUD banners, camera shake, and hit-stop from events
    for (const ev of frameEvents) {
      if (ev.text) hud.showBanner(ev.text, ev.color ?? '#ffe040', ev.type === 'goal' ? 1.8 : 1.0);
      if (ev.type === 'goal') cameraRig.addShake(0.95);
      else if (ev.type === 'dome') cameraRig.addShake(0.28);
      else if (ev.type === 'warp') cameraRig.addShake(0.35);
      else if (ev.type === 'tackle') {
        cameraRig.addShake(ev.heavy ? (ev.dislodged ? 0.78 : 0.48) : ev.dislodged ? 0.45 : 0.24);
        hitStopTimer = ev.heavy ? 0.065 : 0.045;
      }
    }

    const localClientId = isGuest() ? roomClient.status.clientId : 'local';
    const localPlayer =
      renderSnap.players.find((p) => p.controlledBy === localClientId) ?? renderSnap.players[0];

    const badgeKey = `${localPlayer.role}:${localPlayer.archetype}`;
    if (badgeKey !== lastActiveBadgeKey) {
      lastActiveBadgeKey = badgeKey;
      hud.setActivePlayer(localPlayer.role, localPlayer.archetype);
    }

    // Update all 8 rigged character views using smoothly interpolated sub-frame poses!
    for (let i = 0; i < playerViews.length; i++) {
      const ps = renderSnap.players[i];
      if (!ps) continue;
      playerViews[i].update(
        dt,
        ps,
        ps.id === localPlayer.id,
        renderSnap.ball.carrierId === ps.id,
        renderSnap.players,
      );
    }

    // Update Arena, Ball, Lighting, Smog & Sparks
    arena.update(dt, renderSnap.ball, renderSnap.domeHits, renderSnap.starOwners, frameEvents);

    // Update Broadcast Camera
    cameraRig.matchMode = renderSnap.mode === 'match';
    ballPosVec.set(renderSnap.ball.x, renderSnap.ball.y, renderSnap.ball.z);
    ballVelVec.set(renderSnap.ball.vx, renderSnap.ball.vy, renderSnap.ball.vz);
    humanPosVec.set(localPlayer.x, 0, localPlayer.z);
    cameraRig.update(rawDt, ballPosVec, ballVelVec, humanPosVec);

    // Update HUD
    hud.update(rawDt, renderSnap);

    renderer.render(scene, cameraRig.camera);
  }

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Speedball WebGPU bootstrap failed:', err);
  const sub = document.getElementById('loading-sub');
  if (sub) sub.textContent = `Error: ${String(err)}`;
});
