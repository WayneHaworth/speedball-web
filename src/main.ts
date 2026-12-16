import * as THREE from 'three';
import { PMREMGenerator, PostProcessing, WebGPURenderer } from 'three/webgpu';
import { emissive, mrt, output, pass } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoomClient } from './net/roomClient.ts';
import { ArenaScene } from './render/arenaScene.ts';
import { CameraRig } from './render/cameraRig.ts';
import { loadCharacterAssets, PlayerRigView } from './render/characterRig.ts';
import type { IndicatorStyle } from './render/playerIndicator.ts';
import { ROSTER_4V4 } from './sim/constants.ts';
import { GameSim, predictLocalPlayerStep, TUNING } from './sim/gameSim.ts';
import type { HumanInput, PlayerState, SimSnapshot } from './sim/types.ts';
import { GameHUD, type LocalPlayersMode } from './ui/hud.ts';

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

  // True MRT Selective Emissive-Only WebGPU Bloom:
  // Only genuine light emitters (holograms, team rings, goal/wall LEDs, dome eyes, sparks & blazing ball) write to
  // the `emissive` MRT target — painted pitch lines, floor highlights & walls get ZERO bloom!
  const postProcessing = new PostProcessing(renderer);
  const scenePass = pass(scene, cameraRig.camera);
  scenePass.setMRT(
    mrt({
      output,
      emissive,
    }),
  );
  const scenePassColor = scenePass.getTextureNode('output');
  const emissivePass = scenePass.getTextureNode('emissive');
  const bloomPass = bloom(emissivePass, 0.55, 0.45, 0.15);
  postProcessing.outputNode = scenePassColor.add(bloomPass);
  let bloomEnabled = true;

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
  let local2pMode: LocalPlayersMode = 'solo';
  let indicatorStyle: IndicatorStyle = 'chevron';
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
    onLocalPlayersChange: (mode) => {
      local2pMode = mode;
      if (mode === 'solo') {
        localSim.removeHuman('local2');
        hud.showBanner('1P SOLO MODE', '#59e0ff', 1.1);
      } else if (mode === 'versus') {
        localSim.setHumanTeam('local', 0);
        if (!localSim.humans.has('local2')) localSim.addHuman('local2', 1);
        else localSim.setHumanTeam('local2', 1);
        hud.showBanner('2P VERSUS — BLUE vs RED!', '#ffd15c', 1.6);
      } else {
        localSim.setHumanTeam('local', 0);
        if (!localSim.humans.has('local2')) localSim.addHuman('local2', 0);
        else localSim.setHumanTeam('local2', 0);
        hud.showBanner('2P CO-OP — TEAM BLUE!', '#5ceaff', 1.6);
      }
      hud.setLocalPlayersMode(local2pMode, lastDetectedPadCount);
    },
    onArenaThemeSelected: (theme) => {
      arena.setArenaTheme(theme);
    },
    onFloorStyleSelected: (style) => {
      arena.setFloorStyle(style);
    },
    onGroundingToggle: (key, enabled) => {
      if (key === 'keyShadow') arena.setKeyShadowEnabled(enabled);
      else if (key === 'bootContact') {
        PlayerRigView.setBootContactEnabled(enabled);
        arena.setBallContactShadowEnabled(enabled);
      } else if (key === 'charAo') PlayerRigView.setCharGroundAoEnabled(enabled);
      else if (key === 'floorAo') arena.setFloorContactAoEnabled(enabled);
      else if (key === 'footDust') arena.setFootDustEnabled(enabled);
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
      else if (key === 'bevel') arena.setBevelStrength(val);
      else if (key === 'rough') arena.setFloorRoughness(val);
      else if (key === 'tintVar') arena.setDeckTintVariation(val);
      else if (key === 'grime') arena.setDeckGrime(val);
      else if (key === 'grimeScale') arena.setDeckGrimeScale(1 / val);
      else if (key === 'grimeOpacity') arena.setDeckGrimeOpacity(val);
      else if (key === 'decals') arena.setDeckDecals(val);
      else if (key === 'decalOpacity') arena.setDeckDecalOpacity(val);
      else if (key === 'bloomStrength') bloomPass.strength.value = val;
      else if (key === 'bloomRadius') bloomPass.radius.value = val;
      else if (key === 'bloomThreshold') bloomPass.threshold.value = val;
      else if (key === 'rimStrength') PlayerRigView.setRimStrength(val);
      else if (key === 'rimPower') PlayerRigView.setRimPower(val);
    },
    onBloomToggle: (enabled) => {
      bloomEnabled = enabled;
    },
    onRimColorChange: (hexOrTeam) => {
      PlayerRigView.setRimColor(hexOrTeam);
    },
    onBallSpotColor: (val) => {
      if (val === 'team') arena.setBallSpotTeamAuto(true);
      else arena.setBallSpotColor(val);
    },
    onFloodTrackToggle: (enabled) => {
      arena.floodTrackBall = enabled;
    },
    onTuningChange: (key, val) => {
      if (key === 'deadzone') padDeadzone = val;
      else if (key === 'camLookAhead') cameraRig.lookAheadScale = val;
      else if (key === 'volleySmartAuto') TUNING.volleySmartAuto = val > 0.5;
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

  // Keyboard & Hybrid Mouse Aim input tracking (P1 + optional local P2!)
  const keys = new Set<string>();
  let primaryJustPressed = false;
  let switchJustPressed = false;
  let p2PrimaryJustPressed = false;
  let p2SwitchJustPressed = false;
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
      if (
        e.code === 'KeyE' ||
        e.code === 'ShiftLeft' ||
        (local2pMode === 'solo' && e.code === 'ShiftRight')
      ) {
        switchJustPressed = true;
        switchPressSeq++;
      }
      if (local2pMode !== 'solo') {
        if (e.code === 'Enter' || e.code === 'Numpad0' || e.code === 'ControlRight') {
          p2PrimaryJustPressed = true;
        }
        if (e.code === 'ShiftRight' || e.code === 'Slash' || e.code === 'Backslash') {
          p2SwitchJustPressed = true;
        }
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
    if (
      e.code === 'Space' ||
      (local2pMode !== 'solo' &&
        (e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight'))
    ) {
      e.preventDefault();
    }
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
  const human2PosVec = new THREE.Vector3();
  const mouseNdcVec = new THREE.Vector2();
  const camHumans: THREE.Vector3[] = [];

  // Surface any WebGPU device loss or uncaptured GPU error directly in the HUD instead of freezing silently
  renderer.onDeviceLost = (info) => {
    console.error('[WebGPU Device Lost]', info);
    hud.showBanner(`GPU RESET (${info.reason || 'device lost'}) — PRESS F5`, '#ff5252', 10.0);
  };
  const gpuDevice = (renderer.backend as { device?: GPUDevice })?.device;
  gpuDevice?.addEventListener('uncapturederror', (ev) => {
    console.error('[WebGPU Uncaptured Error]', (ev as GPUUncapturedErrorEvent).error);
  });

  // ---- Multi-Gamepad support (Xbox / PlayStation / standard Chrome pads) ----
  // Left stick: move & aftertouch. A/Cross or RT: shoot / pass / tackle. X/Square, LB or RB: switch player.
  // 1P Solo: Pad 1 + Keyboard all drive P1.
  // 2P Local + 1 Pad: P1 = WASD+Space, P2 = Pad 1 (or Arrows+Enter).
  // 2P Local + 2 Pads: P1 = Pad 1 (or WASD), P2 = Pad 2 (or Arrows).
  const prevPadButtonsByIdx = new Map<number, boolean[]>();
  let prevPadR3Pressed = false;
  const activatedNonStandardPads = new Set<number>();
  let lastDetectedPadCount = 0;
  const readStick = (x: number, y: number): [number, number] => {
    const m = Math.hypot(x, y);
    if (m < padDeadzone) return [0, 0];
    const scaled = Math.min(1, (m - padDeadzone) / (1 - padDeadzone));
    return [(x / m) * scaled, (y / m) * scaled];
  };
  window.addEventListener('gamepadconnected', (e) => {
    console.info('[pad] connected:', e.gamepad.index, e.gamepad.id, e.gamepad.mapping || '(non-standard mapping)');
  });
  function getActiveGamepads(): Gamepad[] {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const standard: Gamepad[] = [];
    const fallback: Gamepad[] = [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') {
        standard.push(p);
      } else {
        if (p.buttons.some((b) => b.pressed)) activatedNonStandardPads.add(p.index);
        if (activatedNonStandardPads.has(p.index)) fallback.push(p);
      }
    }
    const active = [...standard, ...fallback];
    if (active.length !== lastDetectedPadCount) {
      if (active.length > lastDetectedPadCount) {
        hud.showBanner(
          active.length >= 2 ? `${active.length} CONTROLLERS READY!` : 'CONTROLLER READY',
          '#59e0ff',
          1.3,
        );
      }
      lastDetectedPadCount = active.length;
      hud.setLocalPlayersMode(local2pMode, lastDetectedPadCount);
    }
    return active;
  }
  function pollPadState(gp: Gamepad | undefined): {
    lx: number;
    ly: number;
    primaryHeld: boolean;
    primaryPressed: boolean;
    switchPressed: boolean;
    volleyModHeld: boolean;
  } | null {
    if (!gp) return null;
    let prev = prevPadButtonsByIdx.get(gp.index);
    if (!prev) {
      prev = [];
      prevPadButtonsByIdx.set(gp.index, prev);
    }
    const pressed = (i: number) => !!gp.buttons[i]?.pressed;
    const edge = (i: number) => {
      const now = pressed(i);
      const was = prev![i] ?? false;
      prev![i] = now;
      return now && !was;
    };
    const primaryPressed = edge(0) || edge(7);
    const switchPressed = edge(2) || edge(4) || edge(5);
    const ltBtn = gp.buttons[6];
    const volleyModHeld = !!ltBtn?.pressed || (ltBtn?.value ?? 0) > 0.22;
    const [lx, ly] = readStick(gp.axes[0] ?? 0, gp.axes[1] ?? 0);
    return {
      lx,
      ly,
      primaryHeld: pressed(0) || pressed(7),
      primaryPressed,
      switchPressed,
      volleyModHeld,
    };
  }

  function buildLocalInputs(): { p1: HumanInput; p2?: HumanInput } {
    const pads = getActiveGamepads();
    const is2P = local2pMode !== 'solo' && !isGuest();

    // Auto-assign controllers cleanly:
    // - 1P Solo: Pad 0 -> P1
    // - 2P Local with 1 Pad: P1 uses WASD keyboard, P2 gets Pad 0 (+ Arrows fallback)
    // - 2P Local with 2+ Pads: Pad 0 -> P1, Pad 1 -> P2
    const p1Pad = !is2P || pads.length >= 2 ? pollPadState(pads[0]) : null;
    const p2Pad = is2P ? pollPadState(pads.length >= 2 ? pads[1] : pads[0]) : null;

    if (p1Pad?.primaryPressed) {
      primaryJustPressed = true;
      primaryPressSeq++;
    }
    if (p1Pad?.switchPressed) {
      switchJustPressed = true;
      switchPressSeq++;
    }
    if (p2Pad?.primaryPressed) p2PrimaryJustPressed = true;
    if (p2Pad?.switchPressed) p2SwitchJustPressed = true;

    const fwd = cameraRig.getForwardXZ();
    const right = cameraRig.getRightXZ();

    // Player 1 input
    const p1Kx =
      (keys.has('KeyD') || (!is2P && keys.has('ArrowRight')) ? 1 : 0) -
      (keys.has('KeyA') || (!is2P && keys.has('ArrowLeft')) ? 1 : 0);
    const p1Kz =
      (keys.has('KeyS') || (!is2P && keys.has('ArrowDown')) ? 1 : 0) -
      (keys.has('KeyW') || (!is2P && keys.has('ArrowUp')) ? 1 : 0);
    const p1Ix = Math.max(-1, Math.min(1, p1Kx + (p1Pad?.lx ?? 0)));
    const p1Iz = Math.max(-1, Math.min(1, p1Kz + (p1Pad?.ly ?? 0)));
    const p1MoveX = right.x * p1Ix + fwd.x * -p1Iz;
    const p1MoveZ = right.z * p1Ix + fwd.z * -p1Iz;

    let aimWorldX = 0;
    let aimWorldZ = 0;
    const aimFromTarget = useMouseAim && !cameraRig.isOrbiting();
    if (aimFromTarget) {
      mouseNdcVec.set(mouseNdcX, mouseNdcY);
      raycaster.setFromCamera(mouseNdcVec, cameraRig.camera);
      if (raycaster.ray.intersectPlane(aimPlane, aimHit)) {
        aimWorldX = aimHit.x;
        aimWorldZ = aimHit.z;
      }
    }

    const p1: HumanInput = {
      seq: ++clientInputSeq,
      primaryPressSeq,
      switchPressSeq,
      moveX: p1MoveX,
      moveZ: p1MoveZ,
      steerX: p1Ix,
      steerZ: p1Iz,
      primaryHeld: keys.has('Space') || !!p1Pad?.primaryHeld,
      primaryJustPressed,
      switchJustPressed,
      volleyModHeld: keys.has('KeyQ') || !!p1Pad?.volleyModHeld,
      useMouseAim: aimFromTarget,
      aimWorldX,
      aimWorldZ,
    };
    primaryJustPressed = false;
    switchJustPressed = false;

    if (!is2P) return { p1 };

    // Player 2 input (Arrows + Enter/Numpad0/RCtrl + RShift/Slash, OR assigned Gamepad!)
    const p2Kx = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
    const p2Kz = (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0);
    const p2Ix = Math.max(-1, Math.min(1, p2Kx + (p2Pad?.lx ?? 0)));
    const p2Iz = Math.max(-1, Math.min(1, p2Kz + (p2Pad?.ly ?? 0)));
    const p2MoveX = right.x * p2Ix + fwd.x * -p2Iz;
    const p2MoveZ = right.z * p2Ix + fwd.z * -p2Iz;

    const p2: HumanInput = {
      moveX: p2MoveX,
      moveZ: p2MoveZ,
      steerX: p2Ix,
      steerZ: p2Iz,
      primaryHeld:
        keys.has('Enter') || keys.has('Numpad0') || keys.has('ControlRight') || !!p2Pad?.primaryHeld,
      primaryJustPressed: p2PrimaryJustPressed,
      switchJustPressed: p2SwitchJustPressed,
      volleyModHeld: keys.has('Period') || keys.has('NumpadDecimal') || !!p2Pad?.volleyModHeld,
      useMouseAim: false,
      aimWorldX: 0,
      aimWorldZ: 0,
    };
    p2PrimaryJustPressed = false;
    p2SwitchJustPressed = false;

    return { p1, p2 };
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
    const rawDt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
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
        const { p1: inp } = buildLocalInputs();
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
      accumulator = Math.min(accumulator + dt, FIXED_DT * 4);
      while (accumulator >= FIXED_DT) {
        prevSnap = latestSnap;
        const { p1, p2 } = buildLocalInputs();
        const map = isHost() ? roomClient.consumeRemoteInputs() : new Map<string, HumanInput>();
        map.set('local', p1);
        if (p2) map.set('local2', p2);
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
      else if (ev.type === 'volley') {
        cameraRig.addShake(ev.heavy ? 0.55 : 0.28);
        hitStopTimer = ev.heavy ? 0.072 : 0.04;
      } else if (ev.type === 'tackle') {
        cameraRig.addShake(ev.heavy ? (ev.dislodged ? 0.78 : 0.48) : ev.dislodged ? 0.45 : 0.24);
        hitStopTimer = ev.heavy ? 0.065 : 0.045;
      }
    }

    const localClientId = isGuest() ? roomClient.status.clientId : 'local';
    const localPlayer =
      renderSnap.players.find((p) => p.controlledBy === localClientId) ?? renderSnap.players[0];
    const localP2Player =
      !isGuest() && local2pMode !== 'solo'
        ? renderSnap.players.find((p) => p.controlledBy === 'local2') ?? null
        : null;

    const badgeKey = `${localPlayer.role}:${localPlayer.archetype}`;
    if (badgeKey !== lastActiveBadgeKey) {
      lastActiveBadgeKey = badgeKey;
      hud.setActivePlayer(localPlayer.role, localPlayer.archetype);
    }

    // Update all 8 rigged character views using smoothly interpolated sub-frame poses!
    for (let i = 0; i < playerViews.length; i++) {
      const ps = renderSnap.players[i];
      if (!ps) continue;
      const isP1 = ps.id === localPlayer.id;
      const isP2 = localP2Player !== null && ps.id === localP2Player.id;
      const ringOverride = isP2 && local2pMode === 'coop' ? 0xffd84d : undefined;
      playerViews[i].update(
        dt,
        ps,
        isP1 || isP2,
        renderSnap.ball.carrierId === ps.id,
        renderSnap.players,
        ringOverride,
        indicatorStyle,
        (x, z, vx, vz, scale, count) => arena.spawnFootDust(x, z, vx, vz, scale, count),
      );
    }

    // Update Arena, Ball, Lighting, Sparks & Foreground Goal/Wall Cutaway Targets
    arena.setScoreboard(renderSnap.scoreBlue, renderSnap.scoreRed);
    arena.update(dt, renderSnap.ball, renderSnap.domeHits, renderSnap.starOwners, frameEvents, renderSnap.players, localPlayer.id);

    // Gamepad Right Stick camera orbit/pitch + D-Pad Up/Down zoom + R3 click reset (silky per-frame!)
    const activePads = getActiveGamepads();
    const camPad = activePads[0];
    if (camPad) {
      const [rx, ry] = readStick(camPad.axes[2] ?? 0, camPad.axes[3] ?? 0);
      const dUp = !!camPad.buttons[12]?.pressed;
      const dDown = !!camPad.buttons[13]?.pressed;
      const zoomDir = (dDown ? 1 : 0) - (dUp ? 1 : 0);
      if (rx !== 0 || ry !== 0 || zoomDir !== 0) {
        cameraRig.applyStickInput(rx, ry, zoomDir, rawDt);
      }
      const r3Now = !!camPad.buttons[11]?.pressed;
      if (r3Now && !prevPadR3Pressed) {
        cameraRig.resetView();
      }
      prevPadR3Pressed = r3Now;
    } else {
      prevPadR3Pressed = false;
    }

    // Update Broadcast Camera (ball-primary with directional look-ahead + subtle 1P/2P auto-zoom)
    cameraRig.matchMode = renderSnap.mode === 'match';
    ballPosVec.set(renderSnap.ball.x, renderSnap.ball.y, renderSnap.ball.z);
    ballVelVec.set(renderSnap.ball.vx, renderSnap.ball.vy, renderSnap.ball.vz);
    humanPosVec.set(localPlayer.x, 0, localPlayer.z);
    camHumans.length = 0;
    camHumans.push(humanPosVec);
    if (localP2Player) {
      human2PosVec.set(localP2Player.x, 0, localP2Player.z);
      camHumans.push(human2PosVec);
    }
    const carrier =
      renderSnap.ball.carrierId >= 0 ? renderSnap.players[renderSnap.ball.carrierId] : undefined;
    const isHumanCarrier =
      carrier && (carrier.id === localPlayer.id || carrier.id === localP2Player?.id);
    cameraRig.update(
      rawDt,
      ballPosVec,
      ballVelVec,
      camHumans,
      isHumanCarrier ? carrier.facingX : 0,
      isHumanCarrier ? carrier.facingZ : 0,
    );

    arena.updateStandVisibility(cameraRig.camera.position);

    // Update HUD
    hud.update(rawDt, renderSnap);

    if (bloomEnabled) {
      postProcessing.render();
    } else {
      renderer.render(scene, cameraRig.camera);
    }
  }

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Speedball WebGPU bootstrap failed:', err);
  const sub = document.getElementById('loading-sub');
  if (sub) sub.textContent = `Error: ${String(err)}`;
});
