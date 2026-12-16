import * as THREE from 'three';
import { PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoomClient } from './net/roomClient.ts';
import { ArenaScene } from './render/arenaScene.ts';
import { CameraRig } from './render/cameraRig.ts';
import { loadCharacterAssets, PlayerRigView } from './render/characterRig.ts';
import { ROSTER_4V4 } from './sim/constants.ts';
import { GameSim, predictLocalPlayerStep, TUNING } from './sim/gameSim.ts';
import type { HumanInput, PlayerState, SimSnapshot } from './sim/types.ts';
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
  // Neutral tone mapping keeps team colours clean and highlights soft (closer to a modern UE broadcast look than ACES)
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  await renderer.init();

  // Image-based ambient light: without an environment map every metal surface (deck, walls, armour) only
  // lights up inside spotlight pools and falls to black elsewhere. A blurred studio room gives soft, even
  // reflections everywhere, which is most of the "reference" look.
  const pmrem = new PMREMGenerator(renderer);
  const envRT = await pmrem.fromSceneAsync(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.42;
  pmrem.dispose();

  const backendName = (renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  let padDeadzone = 0.18;
  const localSim = new GameSim();
  localSim.addHuman('local', 0);

  const roomClient = new RoomClient();
  const isGuest = (): boolean => roomClient.status.connected && roomClient.status.role === 'guest';
  const isHost = (): boolean => roomClient.status.connected && roomClient.status.role === 'host';
  let prevSnap: SimSnapshot = localSim.getSnapshot();
  let latestSnap: SimSnapshot = localSim.getSnapshot();
  let netInterpTime = 0;
  const NET_SNAP_INTERVAL = 1 / 60;
  let pendingOnlineEvents: SimSnapshot['events'] = [];

  // Guest Client-Side Prediction & Reconciliation state (0ms local input feel!)
  let clientInputSeq = 0;
  let primaryPressSeq = 0;
  let switchPressSeq = 0;
  let guestSimAccum = 0;
  let predictedPlayer: PlayerState | null = null;
  let prevPredictedPlayer: PlayerState | null = null;
  let predErrX = 0;
  let predErrZ = 0;
  const pendingInputs: { seq: number; input: HumanInput }[] = [];

  const resetGuestPrediction = (): void => {
    predictedPlayer = null;
    prevPredictedPlayer = null;
    predErrX = 0;
    predErrZ = 0;
    guestSimAccum = 0;
    pendingInputs.length = 0;
  };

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
    onFpsCapToggle: () => {
      fpsCap = fpsCap > 0 ? 0 : 120;
      nextFrameAt = 0;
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
      else if (key === 'variety') arena.setDeckVariety(val);
      else if (key === 'tintVar') arena.setDeckTintVariation(val);
      else if (key === 'grime') arena.setDeckGrime(val);
      else if (key === 'grimeScale') arena.setDeckGrimeScale(1 / val);
      else if (key === 'grimeOpacity') arena.setDeckGrimeOpacity(val);
      else if (key === 'decals') arena.setDeckDecals(val);
      else if (key === 'decalOpacity') arena.setDeckDecalOpacity(val);
      else if (key === 'bolts') arena.setDeckBolts(val);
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
    onTuningChange: (key, val) => {
      if (key === 'deadzone') padDeadzone = val;
      else TUNING[key] = val;
    },
    onJoinRoom: (code) => roomClient.connect(code),
    onLeaveRoom: () => {
      roomClient.disconnect();
      resetGuestPrediction();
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
    if (!st.connected || st.role !== 'guest') {
      resetGuestPrediction();
    }
  };
  roomClient.onEvents = (evs) => {
    if (evs.length > 0) pendingOnlineEvents.push(...evs);
  };
  roomClient.onSnapshot = (snap) => {
    prevSnap = latestSnap;
    latestSnap = snap;
    netInterpTime = 0;
    if (snap.events.length > 0) pendingOnlineEvents.push(...snap.events);

    // Reconcile guest's locally predicted player against Host's authoritative snapshot
    if (isGuest()) {
      const cid = roomClient.status.clientId;
      const authP = snap.players.find((p) => p.controlledBy === cid);
      if (!authP) {
        resetGuestPrediction();
        return;
      }
      const ackSeq = snap.lastInputSeq?.[cid] ?? 0;
      while (pendingInputs.length > 0 && pendingInputs[0].seq <= ackSeq) {
        pendingInputs.shift();
      }

      const rec: PlayerState = { ...authP };
      let hasBall = snap.ball.carrierId === authP.id;
      for (const entry of pendingInputs) {
        const wasCharging = rec.isCharging;
        predictLocalPlayerStep(rec, hasBall, FIXED_DT, entry.input);
        if (hasBall && wasCharging && !rec.isCharging) {
          hasBall = false;
        }
      }

      if (!predictedPlayer || predictedPlayer.id !== authP.id) {
        predictedPlayer = rec;
        prevPredictedPlayer = { ...rec };
        predErrX = 0;
        predErrZ = 0;
      } else {
        const visX = predictedPlayer.x + predErrX;
        const visZ = predictedPlayer.z + predErrZ;
        const errX = visX - rec.x;
        const errZ = visZ - rec.z;
        const errDist = Math.hypot(errX, errZ);
        if (errDist > 3.5) {
          predErrX = 0;
          predErrZ = 0;
          prevPredictedPlayer = { ...rec };
        } else if (errDist > 0.015) {
          predErrX = errX;
          predErrZ = errZ;
        }
        predictedPlayer = rec;
      }
    }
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
      if (e.code === 'Space') {
        primaryJustPressed = true;
        primaryPressSeq++;
      }
      if (e.code === 'KeyE' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        switchJustPressed = true;
        switchPressSeq++;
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
  // Frame cap: render at most fpsCap times a second (default 120; ?fps=0 uncaps, ?fps=60 etc. to change).
  // Uses a running schedule rather than "skip if < 16.7ms" so 144 Hz screens still land close to 60, not 48.
  const fpsParam = new URLSearchParams(window.location.search).get('fps');
  let fpsCap = fpsParam !== null && !Number.isNaN(Number(fpsParam)) ? Number(fpsParam) : 120;
  let nextFrameAt = 0;
  // FPS readout: count rendered frames over half-second windows
  let fpsWindowStart = performance.now();
  let fpsFrames = 0;
  let accumulator = 0;
  const FIXED_DT = 1 / 60;
  let hitStopTimer = 0;
  let lastActiveBadgeKey = '';

  const ballPosVec = new THREE.Vector3();
  const ballVelVec = new THREE.Vector3();
  const humanPosVec = new THREE.Vector3();

  // ---- Gamepad (standard mapping: Xbox / PlayStation / most pads in Chrome) ----
  // Left stick: move (analog).  A/Cross or RT: shoot / pass / tackle (hold to charge).
  // X/Square, LB or RB: switch player.  (Right stick deliberately unused: one-stick play keeps it fast.)
  // (padDeadzone is declared near the top of bootstrap so the HUD dial can change it)
  const prevPadButtons: boolean[] = [];
  const readStick = (x: number, y: number): [number, number] => {
    const m = Math.hypot(x, y);
    if (m < padDeadzone) return [0, 0];
    const scaled = Math.min(1, (m - padDeadzone) / (1 - padDeadzone));
    return [(x / m) * scaled, (y / m) * scaled];
  };
  let lastActivePadIndex = -1;
  let announcedPadIndex = -1;
  window.addEventListener('gamepadconnected', (e) => {
    console.info('[pad] connected:', e.gamepad.index, e.gamepad.id, e.gamepad.mapping || '(non-standard mapping)');
  });
  function pollGamepad(): { lx: number; ly: number; primary: boolean } | null {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    // Other HID devices (racing wheels, pedals, flight sticks) also appear as gamepads, often in slot 0,
    // and their resting axes can read as a full stick push. Prefer a pad with the browser's "standard"
    // controller layout; otherwise use whichever device last had a button pressed.
    let gp: Gamepad | null = null;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      if (p.buttons.some((b) => b.pressed)) lastActivePadIndex = p.index;
      if (!gp && p.mapping === 'standard') gp = p;
    }
    if (!gp && lastActivePadIndex >= 0) {
      const p = pads[lastActivePadIndex];
      if (p && p.connected) gp = p;
    }
    if (!gp) return null;
    if (gp.index !== announcedPadIndex) {
      announcedPadIndex = gp.index;
      hud.showBanner('CONTROLLER READY', '#59e0ff', 1.2);
      console.info('[pad] using', gp.index, gp.id, gp.mapping || '(non-standard mapping)');
    }
    const pressed = (i: number) => !!gp!.buttons[i]?.pressed;
    const edge = (i: number) => {
      const now = pressed(i);
      const was = prevPadButtons[i] ?? false;
      prevPadButtons[i] = now;
      return now && !was;
    };
    const shootA = edge(0);
    const shootRT = edge(7);
    if (shootA || shootRT) {
      primaryJustPressed = true;
      primaryPressSeq++;
    }
    const swX = edge(2);
    const swLB = edge(4);
    const swRB = edge(5);
    if (swX || swLB || swRB) {
      switchJustPressed = true;
      switchPressSeq++;
    }
    const [lx, ly] = readStick(gp.axes[0] ?? 0, gp.axes[1] ?? 0);
    return { lx, ly, primary: pressed(0) || pressed(7) };
  }

  function buildCurrentInput(): HumanInput {
    const pad = pollGamepad();
    const kx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const kz = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    // Stick down = +1, same convention as the S key
    const ix = Math.max(-1, Math.min(1, kx + (pad?.lx ?? 0)));
    const iz = Math.max(-1, Math.min(1, kz + (pad?.ly ?? 0)));
    const fwd = cameraRig.getForwardXZ();
    const right = cameraRig.getRightXZ();
    const moveX = right.x * ix + fwd.x * -iz;
    const moveZ = right.z * ix + fwd.z * -iz;

    let aimWorldX = 0;
    let aimWorldZ = 0;
    const aimFromTarget = useMouseAim && !cameraRig.isOrbiting();
    if (aimFromTarget) {
      raycaster.setFromCamera(new THREE.Vector2(mouseNdcX, mouseNdcY), cameraRig.camera);
      if (raycaster.ray.intersectPlane(aimPlane, aimHit)) {
        aimWorldX = aimHit.x;
        aimWorldZ = aimHit.z;
      }
    }

    const inp: HumanInput = {
      seq: ++clientInputSeq,
      primaryPressSeq,
      switchPressSeq,
      moveX,
      moveZ,
      steerX: ix,
      steerZ: iz,
      primaryHeld: keys.has('Space') || !!pad?.primary,
      primaryJustPressed,
      switchJustPressed,
      useMouseAim: aimFromTarget,
      aimWorldX,
      aimWorldZ,
    };
    primaryJustPressed = false;
    switchJustPressed = false;
    return inp;
  }

  function animate(now: number): void {
    requestAnimationFrame(animate);
    const frameInterval = fpsCap > 0 ? 1000 / fpsCap : 0;
    if (frameInterval > 0) {
      if (now < nextFrameAt - 1) return;
      // Advance the schedule; if we fell far behind (tab was hidden), resync instead of bursting
      nextFrameAt = Math.max(nextFrameAt + frameInterval, now - frameInterval);
    }
    fpsFrames++;
    if (now - fpsWindowStart >= 500) {
      const elapsed = now - fpsWindowStart;
      hud.setFps((fpsFrames * 1000) / elapsed, elapsed / fpsFrames, fpsCap);
      fpsWindowStart = now;
      fpsFrames = 0;
    }
    const rawDt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    // Brief crunchy hit-stop on tackles (visual feel!)
    const timeScale = hitStopTimer > 0 ? 0.16 : 1.0;
    if (hitStopTimer > 0) hitStopTimer = Math.max(0, hitStopTimer - rawDt);
    const dt = rawDt * timeScale;

    let frameEvents: SimSnapshot['events'] = [];
    let renderAlpha = 1.0;

    if (isGuest()) {
      // 60Hz local client-side prediction + 60Hz unreliable UDP input streaming!
      guestSimAccum += rawDt;
      if (guestSimAccum > FIXED_DT * 4) guestSimAccum = FIXED_DT * 4;
      while (guestSimAccum >= FIXED_DT) {
        const inp = buildCurrentInput();
        roomClient.sendInput(inp);
        pendingInputs.push({ seq: inp.seq ?? 0, input: inp });
        if (pendingInputs.length > 48) pendingInputs.shift();

        if (predictedPlayer) {
          prevPredictedPlayer = { ...predictedPlayer };
          const hasBall = latestSnap.ball.carrierId === predictedPlayer.id && predictedPlayer.throwAnimTimer <= 0;
          predictLocalPlayerStep(predictedPlayer, hasBall, FIXED_DT, inp);
        }
        guestSimAccum -= FIXED_DT;
      }

      // Smoothly bleed away any tiny reconciliation offset (~70ms exponential decay)
      const errDecay = Math.exp(-rawDt * 18.0);
      predErrX *= errDecay;
      predErrZ *= errDecay;
      if (Math.abs(predErrX) < 0.002) predErrX = 0;
      if (Math.abs(predErrZ) < 0.002) predErrZ = 0;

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
        }
        if (isHost()) {
          // 60Hz authoritative broadcast over unreliable UDP channel (+ reliable events)
          roomClient.broadcastSnapshot(latestSnap);
        }
        accumulator -= FIXED_DT;
      }
      renderAlpha = accumulator / FIXED_DT;
    }

    const renderSnap = buildInterpolatedSnap(prevSnap, latestSnap, renderAlpha);

    // Splice Guest's 0ms sub-frame predicted player (+ carried ball in hand!) into renderSnap
    if (isGuest() && predictedPlayer) {
      const pa = prevPredictedPlayer ?? predictedPlayer;
      const pb = predictedPlayer;
      const gt = Math.max(0, Math.min(1, guestSimAccum / FIXED_DT));
      const predView: PlayerState = {
        ...pb,
        x: pa.x + (pb.x - pa.x) * gt + predErrX,
        z: pa.z + (pb.z - pa.z) * gt + predErrZ,
        yaw: lerpAngle(pa.yaw, pb.yaw, gt),
        chargeRatio: pa.chargeRatio + (pb.chargeRatio - pa.chargeRatio) * gt,
      };
      const idx = renderSnap.players.findIndex((p) => p.id === pb.id);
      if (idx >= 0) {
        renderSnap.players[idx] = predView;
      }
      if (renderSnap.ball.carrierId === pb.id && pb.throwAnimTimer <= 0) {
        const rx = -predView.facingZ;
        const rz = predView.facingX;
        renderSnap.ball.x = predView.x + predView.facingX * 0.42 + rx * 0.34;
        renderSnap.ball.y = 1.12;
        renderSnap.ball.z = predView.z + predView.facingZ * 0.42 + rz * 0.34;
      }
    }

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
