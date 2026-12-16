import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  clamp,
  color,
  dot,
  exp,
  float,
  mix,
  mrt,
  normalView,
  normalWorld,
  positionViewDirection,
  positionWorld,
  pow,
  smoothstep,
  uniform,
  uv,
  vec3,
} from 'three/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ARCHETYPE_STATS, type PlayerArchetype } from '../sim/constants.ts';
import {
  findQuickPassTarget,
  raycastPitch2D,
} from '../sim/gameSim.ts';
import type { PlayerState } from '../sim/types.ts';
import { padHeight } from './staminaPads.ts';
import { MovementInertia } from './movementInertia.ts';
import { FootPlant, runPlaybackRate } from './footPlant.ts';
import { GROUNDING_DEFAULTS } from './arenaDefaults.ts';
import { PlayerIndicator, type IndicatorStyle, type RingDisplay } from './playerIndicator.ts';
import { createContactShadowTexture, createTeamArmorTexture } from './textures.ts';

export type AnimKey = 'idle' | 'run' | 'throw' | 'dive' | 'knockdown' | 'hit';

/**
 * Aiming UI (floor aim lines, ricochet/spread previews, quick-pass target ring, overhead charge bar)
 * is hidden in normal play so it doesn't pull you out of the game. Debug only:
 * add ?debugAim to the URL, or press F8 to toggle at runtime.
 */
export const AIM_DEBUG = { show: new URLSearchParams(globalThis.location?.search).has('debugAim') };
globalThis.window?.addEventListener('keydown', (e) => {
  if (e.code === 'F8') {
    AIM_DEBUG.show = !AIM_DEBUG.show;
    console.info('[debug] aim UI', AIM_DEBUG.show ? 'on' : 'off');
  }
});

const ASSET_BASE = import.meta.env?.BASE_URL ?? '/';

const ANIM_URLS: Record<AnimKey, string> = {
  idle: `${ASSET_BASE}assets/animations/idle.fbx`,
  run: `${ASSET_BASE}assets/animations/run.fbx`,
  throw: `${ASSET_BASE}assets/animations/throw.fbx`,
  dive: `${ASSET_BASE}assets/animations/dive_tackle.fbx`,
  knockdown: `${ASSET_BASE}assets/animations/shoulder_hit.fbx`,
  hit: `${ASSET_BASE}assets/animations/reaction.fbx`,
};

function normBoneName(name: string): string {
  return name.replace(/^mixamorig:?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

export interface LoadedAssets {
  brawlerScene: THREE.Object3D;
  strikerScene: THREE.Object3D;
  brawlerClips: Partial<Record<AnimKey, THREE.AnimationClip>>;
  strikerClips: Partial<Record<AnimKey, THREE.AnimationClip>>;
  contactShadowTex: THREE.CanvasTexture;
}

/**
 * Exact Hierarchical World-Delta Retargeter (Mixamo/Tripo FBX -> Tripo Mixamo-rig GLB).
 * Preserves target GLB OrientationFix (-90 deg Y) and child bone rest positions so the
 * mesh can NEVER twist, collapse, or squash, while faithfully transferring full mocap!
 */
export function retargetFbxClip(
  targetRoot: THREE.Object3D,
  targetSkinned: THREE.SkinnedMesh,
  fbxGroup: THREE.Group,
  animKey: AnimKey,
): THREE.AnimationClip | null {
  const srcClip = fbxGroup.animations[0];
  if (!srcClip) return null;

  // 1. Collect source bones & record their true world-space REST quaternions (+Z forward)
  const prevRotY = fbxGroup.rotation.y;
  if (animKey === 'dive') {
    // Tripo's dive_tackle.fbx dives along +X; rotate -90 deg Y so it faces +Z like Mixamo!
    fbxGroup.rotation.y = -Math.PI * 0.5;
  } else {
    fbxGroup.rotation.y = 0;
  }
  fbxGroup.updateMatrixWorld(true);

  const srcBones: THREE.Bone[] = [];
  const srcByNorm = new Map<string, THREE.Bone>();
  fbxGroup.traverse((o) => {
    if ((o as THREE.Bone).isBone) {
      const b = o as THREE.Bone;
      srcBones.push(b);
      srcByNorm.set(normBoneName(b.name), b);
    }
  });
  if (srcBones.length === 0) return null;

  // Save clean rest transforms of every source bone before sampling
  const srcRestLocalPos = new Map<THREE.Bone, THREE.Vector3>();
  const srcRestLocalQuat = new Map<THREE.Bone, THREE.Quaternion>();
  const srcRestWorldQuat = new Map<THREE.Bone, THREE.Quaternion>();
  for (const sb of srcBones) {
    srcRestLocalPos.set(sb, sb.position.clone());
    srcRestLocalQuat.set(sb, sb.quaternion.clone());
    const wq = new THREE.Quaternion();
    sb.getWorldQuaternion(wq);
    srcRestWorldQuat.set(sb, wq);
  }

  const srcHips = srcByNorm.get('hips') ?? srcBones[0];
  const srcFoot = srcByNorm.get('leftfoot');
  const srcHipsRestW = new THREE.Vector3();
  const srcFootRestW = new THREE.Vector3();
  srcHips.getWorldPosition(srcHipsRestW);
  if (srcFoot) srcFoot.getWorldPosition(srcFootRestW);
  const srcFloorY = srcFoot ? srcFootRestW.y - Math.abs(srcHipsRestW.y - srcFootRestW.y) * 0.08 : 0;
  const srcHipHeightAboveFloor = Math.max(0.1, srcHipsRestW.y - srcFloorY);

  // 2. Record target GLB bones' true world-space REST quaternions (with OrientationFix intact!)
  targetRoot.rotation.y = 0;
  targetRoot.updateMatrixWorld(true);

  // Sort target bones top-down (parent before child) so hierarchical local conversion is exact
  const boneDepth = (b: THREE.Object3D): number => {
    let d = 0;
    let cur = b.parent;
    while (cur) {
      d++;
      cur = cur.parent;
    }
    return d;
  };
  const tgtBones = [...targetSkinned.skeleton.bones].sort((a, b) => boneDepth(a) - boneDepth(b));
  const tgtSet = new Set<THREE.Object3D>(tgtBones);
  const tgtHips = tgtBones.find((b) => normBoneName(b.name) === 'hips') ?? tgtBones[0];

  const tgtRestWorldQuat = new Map<THREE.Bone, THREE.Quaternion>();
  const tgtParentNonBoneWorldQuat = new Map<THREE.Bone, THREE.Quaternion>();
  for (const tb of tgtBones) {
    const wq = new THREE.Quaternion();
    tb.getWorldQuaternion(wq);
    tgtRestWorldQuat.set(tb, wq);

    if (tb.parent && !tgtSet.has(tb.parent)) {
      const pq = new THREE.Quaternion();
      tb.parent.getWorldQuaternion(pq);
      tgtParentNonBoneWorldQuat.set(tb, pq);
    }
  }

  // Compute exact 3D A-pose -> T-pose arm alignment quaternions directly from real bone vectors
  // (zero hardcoded angle guesses! Aligns both droop AND elbow sweep to Mixamo's exact T-pose!)
  const getBoneDirWorld = (bone: THREE.Bone, childNorm: string, map: Map<string, THREE.Bone>): THREE.Vector3 | null => {
    const child = map.get(childNorm);
    if (!child) return null;
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    bone.getWorldPosition(p0);
    child.getWorldPosition(p1);
    const v = p1.sub(p0);
    return v.lengthSq() > 1e-6 ? v.normalize() : null;
  };
  const tgtByNorm = new Map<string, THREE.Bone>();
  for (const tb of tgtBones) tgtByNorm.set(normBoneName(tb.name), tb);

  const armAlignMap = new Map<string, THREE.Quaternion>();
  if (animKey !== 'dive') {
    const pairs: [string, string][] = [
      ['leftarm', 'leftforearm'],
      ['leftforearm', 'lefthand'],
      ['rightarm', 'rightforearm'],
      ['rightforearm', 'righthand'],
    ];
    for (const [bNorm, childNorm] of pairs) {
      const tb = tgtByNorm.get(bNorm);
      const sb = srcByNorm.get(bNorm);
      if (tb && sb) {
        const tDir = getBoneDirWorld(tb, childNorm, tgtByNorm);
        const sDir = getBoneDirWorld(sb, childNorm, srcByNorm);
        if (tDir && sDir) {
          armAlignMap.set(bNorm, new THREE.Quaternion().setFromUnitVectors(tDir, sDir));
        }
      }
    }
    const lfAlign = armAlignMap.get('leftforearm');
    const rfAlign = armAlignMap.get('rightforearm');
    if (lfAlign) armAlignMap.set('lefthand', lfAlign);
    if (rfAlign) armAlignMap.set('righthand', rfAlign);
  }

  const restHipLocalPos = tgtHips.position.clone();
  // Build target parent-to-child local bone offset lengths so we can run exact FK for LeftFoot/RightFoot!
  const tgtLocalOffset = new Map<THREE.Bone, THREE.Vector3>();
  const tgtRestWorldPos = new Map<THREE.Bone, THREE.Vector3>();
  for (const tb of tgtBones) {
    tgtLocalOffset.set(tb, tb.position.clone());
    const wp = new THREE.Vector3();
    tb.getWorldPosition(wp);
    tgtRestWorldPos.set(tb, wp);
  }
  const tgtFootL = tgtByNorm.get('leftfoot');
  const tgtFootR = tgtByNorm.get('rightfoot');
  const restFootY = Math.min(
    tgtFootL ? tgtRestWorldPos.get(tgtFootL)!.y : 0,
    tgtFootR ? tgtRestWorldPos.get(tgtFootR)!.y : 0,
  );
  const tgtHipRestW = tgtRestWorldPos.get(tgtHips)!;
  const tgtLegH = Math.max(0.1, tgtHipRestW.y - restFootY);

  // Detect target Hips parent world matrix so world-space hip offsets convert cleanly into Hips local space
  const tgtHipsParentQ = tgtParentNonBoneWorldQuat.get(tgtHips) ?? new THREE.Quaternion();
  const invTgtHipsParentQ = tgtHipsParentQ.clone().invert();
  const tgtHipsParentScale = new THREE.Vector3(1, 1, 1);
  if (tgtHips.parent) tgtHips.parent.getWorldScale(tgtHipsParentScale);
  const invHipParentScale = 1.0 / Math.max(0.001, tgtHipsParentScale.y);

  // 3. Sample the source FBX clip at 30 FPS using a temporary AnimationMixer on fbxGroup
  const fps = 30;
  const duration = Math.max(0.1, srcClip.duration);
  const frameCount = Math.max(2, Math.ceil(duration * fps) + 1);
  const times = new Float32Array(frameCount);

  const mixer = new THREE.AnimationMixer(fbxGroup);
  const action = mixer.clipAction(srcClip);
  action.play();

  const quatBuffers = new Map<THREE.Bone, Float32Array>();
  for (const tb of tgtBones) {
    if (srcByNorm.has(normBoneName(tb.name))) {
      quatBuffers.set(tb, new Float32Array(frameCount * 4));
    }
  }
  const hipPosValues = new Float32Array(frameCount * 3);

  const tmpSrcWorldQ = new THREE.Quaternion();
  const tmpDeltaWorld = new THREE.Quaternion();
  const tmpTgtWorldQ = new THREE.Quaternion();
  const tmpLocalQ = new THREE.Quaternion();
  const tmpInvParentQ = new THREE.Quaternion();
  const tmpHipW = new THREE.Vector3();
  const tmpWorldOffset = new THREE.Vector3();
  const tmpLocalDelta = new THREE.Vector3();
  const tgtWorldAtFrame = new Map<THREE.Bone, THREE.Quaternion>();
  const fkWorldPos = new Map<THREE.Bone, THREE.Vector3>();
  const fkLocalScale = new Map<THREE.Bone, number>();
  for (const tb of tgtBones) {
    const sc = new THREE.Vector3(1, 1, 1);
    if (tb.parent) tb.parent.getWorldScale(sc);
    fkLocalScale.set(tb, sc.y);
  }

  // Record frame-0 & max standing source hip height directly from sampled keyframes
  // (guarantees exact unit consistency even when FBX rest pose differs from keyframe units like Tripo's dive_tackle.fbx!)
  const rawSrcHipPos: THREE.Vector3[] = [];
  let srcClipMaxY = -Infinity;
  let srcClipMinY = Infinity;
  for (let f = 0; f < frameCount; f++) {
    const t = Math.min(duration, f / fps);
    mixer.setTime(t);
    fbxGroup.updateMatrixWorld(true);
    const wp = new THREE.Vector3();
    srcHips.getWorldPosition(wp);
    rawSrcHipPos.push(wp);
    if (wp.y > srcClipMaxY) srcClipMaxY = wp.y;
    if (wp.y < srcClipMinY) srcClipMinY = wp.y;
  }
  const srcHipFrame0 = rawSrcHipPos[0] ?? new THREE.Vector3();
  const srcStandingY = Math.max(0.1, srcClipMaxY);
  const safeHipScale = tgtLegH / srcStandingY;

  // Store per-frame raw hip world deltas + FK foot positions so we can lock boots cleanly to the floor!
  const frameHipWorldDeltas: THREE.Vector3[] = [];
  const frameMinFootYs: number[] = [];
  const frameFootMidXZ: { x: number; z: number }[] = [];

  for (let f = 0; f < frameCount; f++) {
    const t = Math.min(duration, f / fps);
    times[f] = t;
    mixer.setTime(t);
    fbxGroup.updateMatrixWorld(true);
    tgtWorldAtFrame.clear();
    fkWorldPos.clear();

    tmpHipW.copy(rawSrcHipPos[f]);
    // Keep horizontal X/Z weight shift on stationary clips so feet stay planted;
    // lock X/Z in-place on locomotion clips (run/dive/knockdown) so the model never detaches from its collider!
    const keepHorizSway = animKey === 'idle' || animKey === 'throw' || animKey === 'hit';
    const dHipX = keepHorizSway ? Math.max(-0.35, Math.min(0.35, (tmpHipW.x - srcHipFrame0.x) * safeHipScale)) : 0;
    const dHipZ = keepHorizSway ? Math.max(-0.35, Math.min(0.35, (tmpHipW.z - srcHipFrame0.z) * safeHipScale)) : 0;
    // Unit-independent normalized vertical hip delta (hard-clamped so players can NEVER fly into the sky!)
    const hNorm = Math.max(0.16, Math.min(1.08, tmpHipW.y / srcStandingY));
    const dHipY = Math.max(-tgtLegH * 0.84, Math.min(tgtLegH * 0.12, (hNorm - 1.0) * tgtLegH));

    for (const tb of tgtBones) {
      const norm = normBoneName(tb.name);
      const sb = srcByNorm.get(norm);
      const restTgtW = tgtRestWorldQuat.get(tb)!;

      if (sb) {
        sb.getWorldQuaternion(tmpSrcWorldQ);
        const restSrcW = srcRestWorldQuat.get(sb)!;
        // Pure world-space animation delta: Q_src_world(t) * inv(Q_src_rest_world)
        tmpDeltaWorld.copy(restSrcW).invert().premultiply(tmpSrcWorldQ);
        tmpTgtWorldQ.copy(restTgtW);
        const armAlign = armAlignMap.get(norm);
        if (armAlign) {
          tmpTgtWorldQ.premultiply(armAlign);
        }
        tmpTgtWorldQ.premultiply(tmpDeltaWorld);
      } else {
        // Unmapped bone: inherit parent's world delta cleanly
        const parentB = tb.parent && tgtSet.has(tb.parent) ? (tb.parent as THREE.Bone) : null;
        if (parentB && tgtWorldAtFrame.has(parentB)) {
          const pCurW = tgtWorldAtFrame.get(parentB)!;
          const pRestW = tgtRestWorldQuat.get(parentB)!;
          tmpDeltaWorld.copy(pRestW).invert().premultiply(pCurW);
          tmpTgtWorldQ.copy(tmpDeltaWorld).multiply(restTgtW);
        } else {
          tmpTgtWorldQ.copy(restTgtW);
        }
      }

      const worldQ = tmpTgtWorldQ.clone();
      tgtWorldAtFrame.set(tb, worldQ);

      // Forward kinematics world position of this bone (using rest bone lengths + animated rotations!)
      const parentB = tb.parent && tgtSet.has(tb.parent) ? (tb.parent as THREE.Bone) : null;
      if (tb === tgtHips) {
        fkWorldPos.set(tb, new THREE.Vector3(tgtHipRestW.x + dHipX, tgtHipRestW.y + dHipY, tgtHipRestW.z + dHipZ));
      } else if (parentB && fkWorldPos.has(parentB)) {
        const pPos = fkWorldPos.get(parentB)!;
        const pRot = tgtWorldAtFrame.get(parentB)!;
        const pScale = fkLocalScale.get(tb) ?? 1.0;
        const off = tgtLocalOffset.get(tb)!.clone().multiplyScalar(pScale).applyQuaternion(pRot);
        fkWorldPos.set(tb, pPos.clone().add(off));
      } else {
        fkWorldPos.set(tb, tgtRestWorldPos.get(tb)!.clone());
      }

      const buf = quatBuffers.get(tb);
      if (buf) {
        if (parentB && tgtWorldAtFrame.has(parentB)) {
          tmpInvParentQ.copy(tgtWorldAtFrame.get(parentB)!).invert();
        } else {
          tmpInvParentQ.copy(tgtParentNonBoneWorldQuat.get(tb) ?? new THREE.Quaternion()).invert();
        }
        tmpLocalQ.copy(tmpInvParentQ).multiply(worldQ).normalize();
        buf[f * 4 + 0] = tmpLocalQ.x;
        buf[f * 4 + 1] = tmpLocalQ.y;
        buf[f * 4 + 2] = tmpLocalQ.z;
        buf[f * 4 + 3] = tmpLocalQ.w;
      }
    }

    const lfPos = tgtFootL && fkWorldPos.has(tgtFootL) ? fkWorldPos.get(tgtFootL)! : new THREE.Vector3(0, restFootY, 0);
    const rfPos = tgtFootR && fkWorldPos.has(tgtFootR) ? fkWorldPos.get(tgtFootR)! : new THREE.Vector3(0, restFootY, 0);
    frameMinFootYs.push(Math.min(lfPos.y, rfPos.y));
    frameFootMidXZ.push({ x: (lfPos.x + rfPos.x) * 0.5, z: (lfPos.z + rfPos.z) * 0.5 });
    frameHipWorldDeltas.push(new THREE.Vector3(dHipX, dHipY, dHipZ));
  }

  // Establish a coarse ankle reference before the post-blend sole correction.
  // - On idle: lock lowest foot Y to restFootY AND lock foot midpoint X/Z to frame 0 so boots NEVER sway or slide!
  // - On throw/hit: lock lowest foot Y to restFootY every frame
  // - On run: align the clip's lowest stance-phase foot to restFootY (keeps natural bounce without floating!)
  let clipLowestFootY = Infinity;
  for (const fy of frameMinFootYs) clipLowestFootY = Math.min(clipLowestFootY, fy);
  const runShiftY = Number.isFinite(clipLowestFootY) ? restFootY - clipLowestFootY : 0;
  const footMid0 = frameFootMidXZ[0] ?? { x: 0, z: 0 };

  for (let f = 0; f < frameCount; f++) {
    const hd = frameHipWorldDeltas[f];
    let groundFixX = 0;
    let groundFixY = 0;
    let groundFixZ = 0;
    if (animKey === 'idle') {
      groundFixY = restFootY - frameMinFootYs[f];
      groundFixX = footMid0.x - frameFootMidXZ[f].x;
      groundFixZ = footMid0.z - frameFootMidXZ[f].z;
    } else if (animKey === 'throw' || animKey === 'hit') {
      groundFixY = restFootY - frameMinFootYs[f];
    } else if (animKey === 'run') {
      groundFixY = runShiftY;
    }

    tmpWorldOffset.set(hd.x + groundFixX, hd.y + groundFixY, hd.z + groundFixZ);
    tmpLocalDelta.copy(tmpWorldOffset).applyQuaternion(invTgtHipsParentQ).multiplyScalar(invHipParentScale);
    hipPosValues[f * 3 + 0] = restHipLocalPos.x + tmpLocalDelta.x;
    hipPosValues[f * 3 + 1] = restHipLocalPos.y + tmpLocalDelta.y;
    hipPosValues[f * 3 + 2] = restHipLocalPos.z + tmpLocalDelta.z;
  }

  // Restore source FBX back to pristine rest transforms
  action.stop();
  mixer.uncacheRoot(fbxGroup);
  for (const sb of srcBones) {
    sb.position.copy(srcRestLocalPos.get(sb)!);
    sb.quaternion.copy(srcRestLocalQuat.get(sb)!);
  }
  fbxGroup.rotation.y = prevRotY;
  fbxGroup.updateMatrixWorld(true);

  const tracks: THREE.KeyframeTrack[] = [];
  tracks.push(new THREE.VectorKeyframeTrack(`.bones[${tgtHips.name}].position`, times, hipPosValues));
  for (const [tb, buf] of quatBuffers) {
    tracks.push(new THREE.QuaternionKeyframeTrack(`.bones[${tb.name}].quaternion`, times, buf));
  }

  return new THREE.AnimationClip(animKey, duration, tracks);
}

export function normalizeCharacterRoot(scene: THREE.Object3D, targetHeight: number): THREE.SkinnedMesh {
  scene.updateMatrixWorld(true);
  let skinned: THREE.SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !skinned) {
      skinned = o as THREE.SkinnedMesh;
    }
  });
  if (!skinned) {
    throw new Error('No SkinnedMesh found in character GLB');
  }
  const sm = skinned as THREE.SkinnedMesh;

  // Measure true standing height from Head -> LeftFoot bones (matches our Godot ProceduralRig!)
  const bones = sm.skeleton.bones;
  const headBone = bones.find((b) => normBoneName(b.name) === 'head');
  const footBone = bones.find((b) => normBoneName(b.name) === 'leftfoot');
  let rawHeight = 1.0;
  if (headBone && footBone) {
    const hw = new THREE.Vector3();
    const fw = new THREE.Vector3();
    headBone.getWorldPosition(hw);
    footBone.getWorldPosition(fw);
    const boneSpan = Math.max(0.15, Math.abs(hw.y - fw.y));
    rawHeight = boneSpan / 0.82;
  } else {
    const box = new THREE.Box3().setFromObject(scene);
    rawHeight = Math.max(0.2, box.max.y - box.min.y);
  }

  const scale = targetHeight / rawHeight;
  scene.scale.setScalar(scale);
  // Keep +Z forward during retargeting so target & Mixamo FBX share the exact same world facing!
  scene.rotation.y = 0;
  scene.updateMatrixWorld(true);

  // Place the EXACT lowest vertex of the boot mesh flush at Y = 0.0 (no ankle-ratio guesswork!)
  const posAttr = sm.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (posAttr && posAttr.count > 0) {
    sm.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    let minY = Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(sm.matrixWorld);
      if (v.y < minY) minY = v.y;
    }
    if (Number.isFinite(minY)) {
      scene.position.y -= minY;
    }
  } else {
    const box2 = new THREE.Box3().setFromObject(scene);
    scene.position.y -= box2.min.y;
  }
  scene.updateMatrixWorld(true);

  return sm;
}

export async function loadCharacterAssets(
  onProgress?: (msg: string) => void,
): Promise<LoadedAssets> {
  const gltfLoader = new GLTFLoader();
  const fbxLoader = new FBXLoader();

  onProgress?.('Loading Brawler & Striker 3D models...');
  const [brawlerGltf, strikerGltf] = await Promise.all([
    gltfLoader.loadAsync(`${ASSET_BASE}assets/models/speedball_brawler.glb`),
    gltfLoader.loadAsync(`${ASSET_BASE}assets/models/speedball_striker.glb`),
  ]);

  const brawlerSkinned = normalizeCharacterRoot(brawlerGltf.scene, 2.04);
  const strikerSkinned = normalizeCharacterRoot(strikerGltf.scene, 1.88);

  onProgress?.('Loading & retargeting mocap animations...');
  const animEntries = Object.entries(ANIM_URLS) as [AnimKey, string][];
  const loadedFbxs = await Promise.all(
    animEntries.map(async ([key, url]) => {
      const grp = await fbxLoader.loadAsync(url);
      return [key, grp] as [AnimKey, THREE.Group];
    }),
  );

  const brawlerClips: Partial<Record<AnimKey, THREE.AnimationClip>> = {};
  const strikerClips: Partial<Record<AnimKey, THREE.AnimationClip>> = {};

  for (const [key, fbx] of loadedFbxs) {
    try {
      const bc = retargetFbxClip(brawlerGltf.scene, brawlerSkinned, fbx, key);
      if (bc) brawlerClips[key] = bc;
    } catch (err) {
      console.warn(`Retarget brawler ${key} failed:`, err);
    }
    try {
      const sc = retargetFbxClip(strikerGltf.scene, strikerSkinned, fbx, key);
      if (sc) strikerClips[key] = sc;
    } catch (err) {
      console.warn(`Retarget striker ${key} failed:`, err);
    }
  }

  // NOW rotate both character templates 180 deg so local -Z is forward (matching gameplay yaw!)
  brawlerGltf.scene.rotation.y = Math.PI;
  strikerGltf.scene.rotation.y = Math.PI;
  brawlerGltf.scene.updateMatrixWorld(true);
  strikerGltf.scene.updateMatrixWorld(true);

  return {
    brawlerScene: brawlerGltf.scene,
    strikerScene: strikerGltf.scene,
    brawlerClips,
    strikerClips,
    contactShadowTex: createContactShadowTexture(),
  };
}

function makeContactShadowMat(
  sharpness: number,
  strengthUniform: ReturnType<typeof uniform<number>>,
): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    color: 0x020408,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const p = uv().sub(0.5).mul(2);
  const r2 = p.dot(p);
  mat.opacityNode = exp(r2.mul(-sharpness)).mul(smoothstep(1.0, 0.42, r2)).mul(strengthUniform);
  return mat;
}

export class PlayerRigView {
  readonly root = new THREE.Group();
  readonly id: number;
  readonly team: 0 | 1;
  readonly archetype: PlayerArchetype;

  private mixer: THREE.AnimationMixer;
  private actions: Partial<Record<AnimKey, THREE.AnimationAction>> = {};
  private currentAnim: AnimKey | '' = '';
  private oneshotLock = 0;
  private isPreviewing = false;

  private bodyMats: MeshStandardNodeMaterial[] = [];
  private indicator: PlayerIndicator;
  private chargeBg: THREE.Mesh;
  private chargeFill: THREE.Mesh;
  private aimGroup = new THREE.Group();
  private aimCenterLine: THREE.Line;
  private aimBounceLine: THREE.Line;
  private aimConeLeft: THREE.Line;
  private aimConeRight: THREE.Line;
  private passTargetRing: THREE.Mesh;

  // Shared live toggle & tuning uniforms for character boot AO + view-dependent Fresnel rim light!
  private static readonly charGroundAoEnabled = uniform(1);
  private static readonly rimStrength = uniform(GROUNDING_DEFAULTS.rimStrength);
  private static readonly rimPower = uniform(2.8);
  private static readonly rimTeamTint = uniform(1);
  private static readonly rimCustomColor = uniform(new THREE.Color('#a8d4ff'));
  private static bootContactEnabled = true;
  static plantedFootwork = true;
  static inertiaEnabled = true;

  private readonly hitFlashUniform = uniform(0);

  static setCharGroundAoEnabled(enabled: boolean): void {
    PlayerRigView.charGroundAoEnabled.value = enabled ? 1 : 0;
  }

  static setBootContactEnabled(enabled: boolean): void {
    PlayerRigView.bootContactEnabled = enabled;
  }

  static setRimStrength(val: number): void {
    PlayerRigView.rimStrength.value = val;
  }

  static setRimPower(val: number): void {
    PlayerRigView.rimPower.value = val;
  }

  static setRimColor(hexOrTeam: string | 'team'): void {
    if (hexOrTeam === 'team') {
      PlayerRigView.rimTeamTint.value = 1;
    } else {
      PlayerRigView.rimTeamTint.value = 0;
      PlayerRigView.rimCustomColor.value.set(hexOrTeam);
    }
  }

  // Bone-tracked per-boot contact AO & torso ambient pool (zero-cost grounding!)
  private contactGroup = new THREE.Group();
  private leftFootBone: THREE.Bone | null = null;
  private leftToeBone: THREE.Bone | null = null;
  private rightFootBone: THREE.Bone | null = null;
  private rightToeBone: THREE.Bone | null = null;
  private hipsBone: THREE.Bone | null = null;
  private readonly inertia: MovementInertia | null;
  private readonly planting: FootPlant | null;
  private readonly restFootY: number;
  private wasPlanted = true;
  private leftBootShadow: THREE.Mesh;
  private rightBootShadow: THREE.Mesh;
  private bodyShadow: THREE.Mesh;
  private leftBootStrength = uniform(0.84);
  private rightBootStrength = uniform(0.84);
  private bodyShadowStrength = uniform(0.40);
  private prevLeftAir = false;
  private prevRightAir = false;
  private slideDustAccum = 0;
  private readonly tmpFootW = new THREE.Vector3();
  private readonly tmpToeW = new THREE.Vector3();
  private readonly tmpHipsW = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    assets: LoadedAssets,
    id: number,
    team: 0 | 1,
    archetype: PlayerArchetype,
  ) {
    this.id = id;
    this.team = team;
    this.archetype = archetype;
    scene.add(this.root);

    const src = archetype === 'brawler' ? assets.brawlerScene : assets.strikerScene;
    const modelClone = SkeletonUtils.clone(src);
    this.root.add(modelClone);

    // Apply Team Blue / Revolver Crimson matte-armor PBR material with zero-cost boot-sole ground AO & underside AO!
    let clonedSkinned: THREE.SkinnedMesh | null = null;
    let spine: THREE.Bone | null = null, chest: THREE.Bone | null = null, neck: THREE.Bone | null = null;
    modelClone.traverse((obj) => {
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh && !clonedSkinned) {
        clonedSkinned = obj as THREE.SkinnedMesh;
      }
      if ((obj as THREE.Bone).isBone) {
        const b = obj as THREE.Bone;
        const n = normBoneName(b.name);
        if (n === 'leftfoot' && !this.leftFootBone) this.leftFootBone = b;
        else if (n === 'lefttoebase' && !this.leftToeBone) this.leftToeBone = b;
        else if (n === 'rightfoot' && !this.rightFootBone) this.rightFootBone = b;
        else if (n === 'righttoebase' && !this.rightToeBone) this.rightToeBone = b;
        else if (n === 'hips' && !this.hipsBone) this.hipsBone = b;
        else if (n === 'spine') spine = b;
        else if (n === 'spine2') chest = b;
        else if (n === 'neck') neck = b;
      }
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const origMat = mesh.material as THREE.MeshStandardMaterial;
        if (origMat && origMat.isMeshStandardMaterial) {
          const mat = new MeshStandardNodeMaterial();
          mat.name = origMat.name;
          mat.color.copy(origMat.color);
          mat.map = origMat.map ? createTeamArmorTexture(origMat.map, team === 1) : null;
          mat.normalMap = origMat.normalMap;
          if (origMat.normalScale) mat.normalScale.copy(origMat.normalScale);
          mat.roughnessMap = origMat.roughnessMap;
          mat.metalnessMap = origMat.metalnessMap;
          mat.aoMap = origMat.aoMap;
          mat.aoMapIntensity = origMat.aoMapIntensity;
          // Keep armor satin & bare skin matte (no wet plastic sheen!)
          mat.roughness = Math.max(0.5, origMat.roughness);
          mat.metalness = Math.min(0.4, origMat.metalness);
          mat.emissive = new THREE.Color(0xffffff);
          mat.emissiveIntensity = 0;

          // Zero-cost ground-contact AO on boot soles/ankles (0.0m -> 0.34m) + soft underside ambient occlusion
          const groundAo = smoothstep(0.0, 0.34, positionWorld.y).mul(0.56).add(0.44);
          const hemiAo = smoothstep(-0.65, 0.35, normalWorld.y).mul(0.24).add(0.76);
          mat.aoNode = mix(float(1), groundAo.mul(hemiAo), PlayerRigView.charGroundAoEnabled);

          // Tweakable upward-biased Fresnel rim light (keeps boot soles grounded while popping silhouettes!)
          const nDotV = clamp(dot(normalView.normalize(), positionViewDirection.normalize()), 0.0, 1.0);
          const fresnel = pow(float(1).sub(nDotV), PlayerRigView.rimPower);
          const upBias = smoothstep(-0.28, 0.58, normalWorld.y);
          const heightFade = smoothstep(0.14, 0.44, positionWorld.y);
          const teamRimCol = color(team === 0 ? 0x5cc6ff : 0xff664a);
          const rimCol = mix(PlayerRigView.rimCustomColor, teamRimCol, PlayerRigView.rimTeamTint);
          const rimGlow = rimCol.mul(fresnel.mul(upBias).mul(heightFade).mul(PlayerRigView.rimStrength));
          mat.emissiveNode = rimGlow.add(vec3(1, 1, 1).mul(this.hitFlashUniform));
          // Keep character silhouette rim crisp (zero blurry bloom halo around players!)
          mat.mrtNode = mrt({ emissive: vec3(0) });

          mesh.material = mat;
          this.bodyMats.push(mat);
        }
      }
    });

    // Bind retargeted animations directly onto the cloned SkinnedMesh (so .bones[...] binds cleanly!)
    this.root.updateMatrixWorld(true);
    this.inertia = this.hipsBone && spine && chest && neck
      ? new MovementInertia(archetype, this.hipsBone, spine, chest, neck) : null;
    this.planting = clonedSkinned ? FootPlant.create(clonedSkinned, this.leftFootBone, this.rightFootBone) : null;
    this.mixer = new THREE.AnimationMixer(clonedSkinned ?? modelClone);
    const clips = archetype === 'brawler' ? assets.brawlerClips : assets.strikerClips;
    for (const [k, clip] of Object.entries(clips) as [AnimKey, THREE.AnimationClip][]) {
      const act = this.mixer.clipAction(clip);
      if (k === 'idle' || k === 'run') {
        act.setLoop(THREE.LoopRepeat, Infinity);
      } else {
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
      }
      this.actions[k] = act;
    }
    this.playAnim('idle', 0.01, 1.0);
    this.mixer.update(0.016);
    this.root.updateMatrixWorld(true);

    // Original footwork measures lift relative to the idle ankle and toe bones.
    const restHeight = (bone: THREE.Bone | null) => bone?.getWorldPosition(this.tmpFootW).y ?? Infinity;
    this.restFootY = THREE.MathUtils.clamp(Math.min(
      restHeight(this.leftFootBone), restHeight(this.leftToeBone),
      restHeight(this.rightFootBone), restHeight(this.rightToeBone),
    ), 0.01, 0.24);

    // 1. Bone-tracked per-boot crisp contact AO decals + soft torso/stance ambient pool (fog: false!)
    scene.add(this.contactGroup);
    const quadGeo = new THREE.PlaneGeometry(1, 1);
    quadGeo.rotateX(-Math.PI / 2);

    this.bodyShadow = new THREE.Mesh(quadGeo, makeContactShadowMat(2.4, this.bodyShadowStrength));
    this.bodyShadow.position.y = 0.006;
    this.bodyShadow.renderOrder = 1;
    this.contactGroup.add(this.bodyShadow);

    this.leftBootShadow = new THREE.Mesh(quadGeo, makeContactShadowMat(3.6, this.leftBootStrength));
    this.leftBootShadow.position.y = 0.008;
    this.leftBootShadow.renderOrder = 3;
    this.contactGroup.add(this.leftBootShadow);

    this.rightBootShadow = new THREE.Mesh(quadGeo, makeContactShadowMat(3.6, this.rightBootStrength));
    this.rightBootShadow.position.y = 0.008;
    this.rightBootShadow.renderOrder = 3;
    this.contactGroup.add(this.rightBootShadow);

    // 2. Team floor ring & switchable high-visibility selected-player indicator (with Volley Stance pulse!)
    this.indicator = new PlayerIndicator(this.root, team, archetype);

    // 3. Overhead world-space shot charge meter
    this.chargeBg = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.12, 0.08),
      new THREE.MeshBasicMaterial({ color: 0x101622 }),
    );
    this.chargeBg.position.y = 2.38;
    this.chargeBg.visible = false;
    this.root.add(this.chargeBg);

    this.chargeFill = new THREE.Mesh(
      new THREE.BoxGeometry(1.02, 0.08, 0.1),
      new THREE.MeshBasicMaterial({ color: 0xffc820 }),
    );
    this.chargeFill.position.y = 2.38;
    this.chargeFill.visible = false;
    this.root.add(this.chargeFill);

    // 4. Diegetic floor aim arrow (Striker = long sniper + ricochet bounce; Brawler = short + spread cone!)
    scene.add(this.aimGroup);
    const makeLine = (col: number, op = 0.95) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const l = new THREE.Line(
        g,
        new THREE.LineBasicMaterial({
          color: col,
          transparent: true,
          opacity: op,
        }),
      );
      l.frustumCulled = false;
      l.visible = false;
      this.aimGroup.add(l);
      return l;
    };
    this.aimCenterLine = makeLine(0x4cebff, 0.95);
    this.aimBounceLine = makeLine(0xffd852, 0.85);
    this.aimConeLeft = makeLine(0xff9e38, 0.65);
    this.aimConeRight = makeLine(0xff9e38, 0.65);

    // Mint-green highlight ring rendered beneath the auto-aim quick-pass target (pass button only)
    this.passTargetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.84, 36),
      new THREE.MeshBasicMaterial({
        color: 0x3dffb8,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.passTargetRing.rotation.x = -Math.PI / 2;
    this.passTargetRing.position.y = 0.035;
    this.passTargetRing.visible = false;
    this.aimGroup.add(this.passTargetRing);
  }

  playPreview(anim: AnimKey): void {
    this.playAnim(anim, 0.1, 1.0, anim === 'dive' ? 0.92 : 0.0);
    if (anim === 'idle') {
      this.isPreviewing = false;
      this.oneshotLock = 0;
    } else {
      this.isPreviewing = true;
      this.oneshotLock = 2.0;
    }
  }

  cancelPreview(): void {
    this.isPreviewing = false;
    this.oneshotLock = 0;
  }

  private playAnim(key: AnimKey, fade = 0.12, speed = 1.0, seekSec = 0): void {
    const act = this.actions[key];
    if (!act) return;
    if (this.currentAnim === key && act.isRunning() && seekSec === 0) {
      act.timeScale = speed;
      return;
    }
    const prev = this.currentAnim ? this.actions[this.currentAnim] : undefined;
    act.reset();
    act.timeScale = speed;
    if (seekSec > 0) act.time = seekSec;
    act.play();
    if (prev && prev !== act) {
      prev.crossFadeTo(act, fade, false);
    }
    this.currentAnim = key;
  }

  update(
    dt: number,
    state: PlayerState,
    isLocalHuman: boolean,
    hasBall: boolean,
    allPlayers: PlayerState[] = [],
    selRingColorOverride?: number,
    indicatorStyle: IndicatorStyle = 'chevron',
    onFootDust?: (x: number, z: number, vx: number, vz: number, scale: number, count?: number) => void,
  ): void {
    this.root.position.set(state.x, padHeight(state.x, state.z), state.z);
    this.root.rotation.y = state.yaw;

    // Update thin team ring + high-visibility selected-player indicator & volley stance pulse
    this.indicator.update(dt, state, isLocalHuman, indicatorStyle, selRingColorOverride);

    // Hit flash feedback (drives per-player hitFlashUniform inside emissiveNode alongside Fresnel rim!)
    this.hitFlashUniform.value = state.hitFlash * 0.85;

    // Overhead charge bar (debug only, see AIM_DEBUG)
    const showCharge = AIM_DEBUG.show && state.isCharging && (hasBall || state.volleyStance);
    this.chargeBg.visible = showCharge;
    this.chargeFill.visible = showCharge;
    if (showCharge) {
      this.chargeFill.scale.x = Math.max(0.05, state.chargeRatio);
    }

    // Floor Aim Arrow (only for local human player while charging!)
    if (isLocalHuman && showCharge) {
      this.updateAimPreview(state, allPlayers);
    } else {
      this.aimCenterLine.visible = false;
      this.aimBounceLine.visible = false;
      this.aimConeLeft.visible = false;
      this.aimConeRight.visible = false;
      this.passTargetRing.visible = false;
    }

    // Drive mocap animations
    const hspeed = Math.hypot(state.vx, state.vz);
    if (hspeed > 0.45 && this.isPreviewing) {
      this.cancelPreview();
    }

    if (this.oneshotLock > 0) {
      this.oneshotLock = Math.max(0, this.oneshotLock - dt);
      if (this.oneshotLock <= 0) this.isPreviewing = false;
    }

    if (!this.isPreviewing) {
      if (state.stunTimer > 0) {
        this.playAnim(state.stunHeavy ? 'knockdown' : 'hit', 0.08, 1.35);
      } else if (state.tackleTimer > 0 || state.tackleWhiffed) {
        if (this.currentAnim !== 'dive') {
          this.playAnim('dive', 0.06, 1.6, 0.92);
        }
      } else if (state.throwAnimTimer > 0) {
        this.playAnim('throw', 0.08, 1.55);
      } else if (hspeed > 0.9) {
        const spdRatio = runPlaybackRate(this.archetype, hspeed, PlayerRigView.plantedFootwork);
        this.playAnim('run', 0.14, spdRatio);
      } else {
        this.playAnim('idle', 0.18, 1.0);
      }
    }

    this.planting?.restore();
    this.inertia?.restore();
    this.mixer.update(dt);
    this.updateGroundContacts(dt, state, hspeed, onFootDust);
  }

  setRingDisplay(display: RingDisplay, slim: boolean): void {
    this.indicator.setDisplay(display, slim);
  }

  private clipWeight(key: AnimKey): number {
    const action = this.actions[key];
    return action?.isScheduled() ? action.getEffectiveWeight() : 0;
  }

  private updateGroundContacts(
    dt: number,
    state: PlayerState,
    hspeed: number,
    onFootDust?: (x: number, z: number, vx: number, vz: number, scale: number, count?: number) => void,
  ): void {
    this.root.updateMatrixWorld(true);
    // Apply after blending so transitions use the actual displayed pose. Leave
    // dives and falls authored, including their crossfades back to standing.
    const unplanted = this.clipWeight('dive') + this.clipWeight('knockdown');
    const lock = this.currentAnim === 'run' && hspeed > 0.9 && dt > 0 && dt < 0.08;
    const planting = PlayerRigView.plantedFootwork ? this.planting : null;
    if (this.wasPlanted !== PlayerRigView.plantedFootwork) {
      // Discard previous stance anchors and pending dust without restarting the clip.
      this.wasPlanted = PlayerRigView.plantedFootwork;
      this.prevLeftAir = this.prevRightAir = false;
      if (!planting) this.planting?.apply(0, false, 0);
    }
    const locomotion = !this.isPreviewing && (this.currentAnim === 'idle' || this.currentAnim === 'run');
    const weight = THREE.MathUtils.clamp(1 - unplanted - this.clipWeight('hit') - this.clipWeight('throw'), 0, 1);
    const active = locomotion && !state.isCharging &&
      !state.volleyStance && state.tackleRecoverTimer <= 0;
    // Keep tracking velocity while off so a live comparison can switch mid-cut.
    const drop = this.inertia?.apply(dt, state, active, PlayerRigView.inertiaEnabled ? weight : 0, !!planting) ?? 0;
    planting?.apply(THREE.MathUtils.clamp(1 - unplanted, 0, 1), lock, this.clipWeight('run'), drop);
    this.contactGroup.visible = PlayerRigView.bootContactEnabled;
    const isBrawler = this.archetype === 'brawler';
    const isDivingOrDown = state.tackleTimer > 0 || state.stunTimer > 0;

    // 1. Soft torso/stance ambient shadow anchored under the Hips bone XZ
    let hipsX = state.x;
    let hipsZ = state.z;
    let hipsY = isBrawler ? 1.0 : 0.92;
    if (this.hipsBone) {
      this.hipsBone.getWorldPosition(this.tmpHipsW);
      hipsX = this.tmpHipsW.x;
      hipsZ = this.tmpHipsW.z;
      hipsY = Math.max(0.12, this.tmpHipsW.y);
    }
    const baseBodyW = isBrawler ? 1.65 : 1.28;
    const baseBodyL = isBrawler ? 1.48 : 1.18;
    const bodySpread = isDivingOrDown ? 1.32 : 1.0;
    this.bodyShadow.position.set(hipsX, padHeight(hipsX, hipsZ) + 0.006, hipsZ);
    this.bodyShadow.rotation.y = state.yaw;
    this.bodyShadow.scale.set(baseBodyW * bodySpread, 1, baseBodyL * bodySpread);
    this.bodyShadowStrength.value = isDivingOrDown ? 0.54 : Math.max(0.32, Math.min(0.46, 0.44 / (0.65 + hipsY * 0.4)));

    // 2. Per-boot bone-tracked crisp contact AO decals + subtle sprint/cut footstep dust!
    const bootW = isBrawler ? 0.58 : 0.43;
    const bootL = isBrawler ? 0.80 : 0.64;

    const placeBoot = (
      foot: THREE.Bone | null,
      toe: THREE.Bone | null,
      mesh: THREE.Mesh,
      strUniform: ReturnType<typeof uniform<number>>,
      sideSign: -1 | 1,
      wasAir: boolean,
    ): boolean => {
      let cx = state.x + Math.cos(state.yaw) * sideSign * (isBrawler ? 0.28 : 0.18);
      let cz = state.z - Math.sin(state.yaw) * sideSign * (isBrawler ? 0.28 : 0.18);
      let bootYaw = state.yaw;
      let lift = (sideSign < 0 ? planting?.left.lift : planting?.right.lift) ?? 0;

      if (foot) {
        foot.getWorldPosition(this.tmpFootW);
        if (toe) {
          toe.getWorldPosition(this.tmpToeW);
          cx = this.tmpFootW.x * 0.45 + this.tmpToeW.x * 0.55;
          cz = this.tmpFootW.z * 0.45 + this.tmpToeW.z * 0.55;
          const dx = this.tmpToeW.x - this.tmpFootW.x;
          const dz = this.tmpToeW.z - this.tmpFootW.z;
          if (dx * dx + dz * dz > 0.0004) {
            bootYaw = Math.atan2(dx, dz);
          }
        } else {
          cx = this.tmpFootW.x;
          cz = this.tmpFootW.z;
        }
        if (!planting) {
          const y = toe ? Math.min(this.tmpFootW.y, this.tmpToeW.y) : this.tmpFootW.y;
          lift = Math.max(0, y - this.restFootY - padHeight(cx, cz));
        }
      }

      const spread = 1.0 + Math.min(0.55, lift * 1.15);
      mesh.position.set(cx, padHeight(cx, cz) + 0.008, cz);
      mesh.rotation.y = bootYaw;
      mesh.scale.set(bootW * spread, 1, bootL * spread);
      strUniform.value = 0.86 / (1.0 + lift * 4.2);

      // Subtle tactile steel-dust puff when a running foot plants onto the floor!
      let isAir = wasAir;
      if (hspeed > 3.2 && !isDivingOrDown) {
        if (lift > 0.10) {
          isAir = true;
        } else if (wasAir && lift < 0.045) {
          isAir = false;
          onFootDust?.(cx, cz, -state.vx, -state.vz, isBrawler ? 0.46 : 0.34, 2);
        }
      } else {
        isAir = false;
      }
      return isAir;
    };

    this.prevLeftAir = placeBoot(
      this.leftFootBone,
      this.leftToeBone,
      this.leftBootShadow,
      this.leftBootStrength,
      -1,
      this.prevLeftAir,
    );
    this.prevRightAir = placeBoot(
      this.rightFootBone,
      this.rightToeBone,
      this.rightBootShadow,
      this.rightBootStrength,
      1,
      this.prevRightAir,
    );

    // Subtle ground scuff dust during dive-tackle slide
    if (state.tackleTimer > 0 && hspeed > 2.5) {
      this.slideDustAccum += dt;
      if (this.slideDustAccum >= 0.065) {
        this.slideDustAccum = 0;
        onFootDust?.(hipsX, hipsZ, -state.vx, -state.vz, isBrawler ? 0.62 : 0.48, 2);
      }
    } else {
      this.slideDustAccum = 0;
    }
  }

  private setLineSegment(line: THREE.Line, x0: number, z0: number, x1: number, z1: number, y = 0.085): void {
    const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.setXYZ(0, x0, y, z0);
    attr.setXYZ(1, x1, y, z1);
    attr.needsUpdate = true;
    line.visible = true;
  }

  private updateAimPreview(state: PlayerState, allPlayers: PlayerState[]): void {
    const stats = ARCHETYPE_STATS[this.archetype];
    const len = Math.hypot(state.aimX, state.aimZ);
    if (len < 0.01) return;
    const dx = state.aimX / len;
    const dz = state.aimZ / len;

    if (state.throwKind === 'pass') {
      const passTarget = findQuickPassTarget(allPlayers, state, dx, dz);
      if (passTarget) {
        const pdx = passTarget.x - state.x;
        const pdz = passTarget.z - state.z;
        const pd = Math.hypot(pdx, pdz) || 1;
        const ox = state.x + (pdx / pd) * 0.72;
        const oz = state.z + (pdz / pd) * 0.72;
        const ex = passTarget.x - (pdx / pd) * 0.78;
        const ez = passTarget.z - (pdz / pd) * 0.78;

        (this.aimCenterLine.material as THREE.LineBasicMaterial).color.setHex(0x3dffb8);
        this.setLineSegment(this.aimCenterLine, ox, oz, ex, ez, 0.09);
        this.aimBounceLine.visible = false;
        this.aimConeLeft.visible = false;
        this.aimConeRight.visible = false;

        this.passTargetRing.position.set(passTarget.x, 0.035, passTarget.z);
        const pulse = 1.0 + 0.08 * Math.sin(performance.now() * 0.014);
        this.passTargetRing.scale.setScalar(pulse);
        this.passTargetRing.visible = true;
        return;
      }
      // No teammate in pass cone: show raw quick-throw aim line without shot spread/ricochet
      this.passTargetRing.visible = false;
      const ox = state.x + dx * 0.72;
      const oz = state.z + dz * 0.72;
      const maxLen = stats.aimMinLen + (stats.aimMaxLen - stats.aimMinLen) * state.chargeRatio;
      const hit = raycastPitch2D(ox, oz, dx, dz, maxLen);
      (this.aimCenterLine.material as THREE.LineBasicMaterial).color.setHex(0x47ebff);
      this.setLineSegment(this.aimCenterLine, ox, oz, ox + dx * hit.t, oz + dz * hit.t, 0.09);
      this.aimBounceLine.visible = false;
      this.aimConeLeft.visible = false;
      this.aimConeRight.visible = false;
      return;
    }

    // Even a tapped shot uses the true aim line and archetype spread.
    this.passTargetRing.visible = false;
    const ox = state.x + dx * 0.72;
    const oz = state.z + dz * 0.72;
    const maxLen = stats.aimMinLen + (stats.aimMaxLen - stats.aimMinLen) * state.chargeRatio;

    const hit = raycastPitch2D(ox, oz, dx, dz, maxLen);
    const ex = ox + dx * hit.t;
    const ez = oz + dz * hit.t;

    const col = new THREE.Color(0x47ebff).lerp(new THREE.Color(0xff941f), state.chargeRatio);
    (this.aimCenterLine.material as THREE.LineBasicMaterial).color.copy(col);
    this.setLineSegment(this.aimCenterLine, ox, oz, ex, ez, 0.09);

    if (stats.aimRicochet) {
      // Agile Striker: crisp 1st-bounce bank-shot ricochet preview!
      this.aimConeLeft.visible = false;
      this.aimConeRight.visible = false;
      if (hit.didHit) {
        const dot = dx * hit.nx + dz * hit.nz;
        const rx = dx - 2 * dot * hit.nx;
        const rz = dz - 2 * dot * hit.nz;
        const rl = Math.hypot(rx, rz) || 1;
        const bLen = Math.max(2.2, Math.min(7.8, (maxLen - hit.t) * 0.72 + 2.4));
        this.setLineSegment(this.aimBounceLine, ex, ez, ex + (rx / rl) * bLen, ez + (rz / rl) * bLen, 0.09);
      } else {
        this.aimBounceLine.visible = false;
      }
    } else {
      // Heavy Brawler: shorter blunt arrow + visual spread-cone whiskers (no ricochet line!)
      this.aimBounceLine.visible = false;
      const spreadDeg = stats.shotSpreadDeg * (1 - 0.28 * state.chargeRatio);
      const rad = (spreadDeg * Math.PI) / 180;
      const lines = [this.aimConeLeft, this.aimConeRight];
      [-1, 1].forEach((side, idx) => {
        const a = side * rad;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const sdx = dx * c - dz * s;
        const sdz = dx * s + dz * c;
        const sh = raycastPitch2D(ox, oz, sdx, sdz, maxLen * 0.92);
        this.setLineSegment(lines[idx], ox, oz, ox + sdx * sh.t, oz + sdz * sh.t, 0.082);
      });
    }
  }
}
