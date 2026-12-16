import * as THREE from "three";
import type { Entity } from "./types";
import { DEG, smooth } from "./evaluate";
import { noise2 } from "./terrain";

export interface TargetPose {
  pos: THREE.Vector3; // ground-level root
  fwd: THREE.Vector3; // heading (horizontal)
  height: number; // subject height (for framing)
}
export interface CamPose {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  fov: number;
}
export interface CamContext {
  target: (id: string | undefined, t: number) => TargetPose | null;
  ground: (x: number, z: number) => number;
  shake: (t: number, pos: THREE.Vector3) => number;
}

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();

function look(pos: THREE.Vector3, at: THREE.Vector3): THREE.Quaternion {
  m4.lookAt(pos, at, UP);
  return new THREE.Quaternion().setFromRotationMatrix(m4);
}

export function evalCamera(e: Entity, t: number, ctx: CamContext): CamPose {
  const p = e.props;
  const fov = Number(p.fov || 50);
  const tp = ctx.target(p.targetId, t);
  const tgt = tp ? tp.pos.clone().add(new THREE.Vector3(0, tp.height * 0.55, 0)) : new THREE.Vector3(e.position[0], ctx.ground(e.position[0], e.position[2]), e.position[2]);
  let pos = new THREE.Vector3(e.position[0], ctx.ground(e.position[0], e.position[2]) + e.position[1], e.position[2]);
  let at = tgt.clone();
  if (!tp && Array.isArray(p.lookPos)) at = new THREE.Vector3(p.lookPos[0], ctx.ground(p.lookPos[0], p.lookPos[2]) + 1.5, p.lookPos[2]);
  const mode = p.mode || "static";
  if (mode === "orbit" || mode === "aerial") {
    const a = (e.yaw + Number(p.speed || 10) * t) * DEG;
    const r = Number(p.radius || 8);
    pos = tgt.clone().add(new THREE.Vector3(Math.sin(a) * r, Number(p.height || 2), Math.cos(a) * r));
  } else if (mode === "chase" && tp) {
    const lagged = ctx.target(p.targetId, Math.max(0, t - Number(p.lag ?? 0.25))) ?? tp;
    const f = lagged.fwd.clone().normalize();
    const left = new THREE.Vector3().crossVectors(UP, f).normalize();
    const o = (p.offset as number[]) || [-7, 2, 0];
    pos = tp.pos.clone().addScaledVector(f, o[0]).addScaledVector(UP, o[1]).addScaledVector(left, o[2]);
    at = tp.pos.clone().addScaledVector(f, 8).addScaledVector(UP, 1);
  } else if (mode === "tracking" && tp) {
    const f = tp.fwd.clone().normalize();
    const left = new THREE.Vector3().crossVectors(UP, f).normalize();
    const o = (p.offset as number[]) || [0, 1, 12];
    pos = tp.pos.clone().addScaledVector(f, o[0]).addScaledVector(UP, o[1]).addScaledVector(left, o[2]);
  } else if (mode === "closeup" && tp) {
    const head = tp.pos.clone().add(new THREE.Vector3(0, tp.height * 0.88, 0));
    const dir = tp.fwd.clone().applyAxisAngle(UP, Number(p.angle ?? 25) * DEG);
    pos = head.clone().addScaledVector(dir, Number(p.distance || 2.5)).add(new THREE.Vector3(0, -0.05, 0));
    at = head.clone().add(new THREE.Vector3(0, -0.08, 0));
  } else if (mode === "fpv" && tp) {
    const f = tp.fwd.clone().normalize();
    const left = new THREE.Vector3().crossVectors(UP, f).normalize();
    pos = tp.pos.clone().addScaledVector(f, -0.3).addScaledVector(UP, 1.05).addScaledVector(left, 0.36);
    at = pos.clone().addScaledVector(f, 20);
  } else if (mode === "crane") {
    const keys = ((p.keys as { t: number; pos: number[]; look: number[] }[]) || []).slice().sort((a, b) => a.t - b.t);
    if (keys.length) {
      let a = keys[0], b = keys[keys.length - 1];
      for (let i = 0; i < keys.length - 1; i++) if (t >= keys[i].t && t <= keys[i + 1].t) { a = keys[i]; b = keys[i + 1]; }
      const u = t <= keys[0].t ? 0 : t >= keys[keys.length - 1].t ? 1 : smooth(a.t, b.t, t);
      const A = t >= keys[keys.length - 1].t ? b : a;
      const g = (v: number[]) => new THREE.Vector3(v[0], ctx.ground(v[0], v[2]) + v[1], v[2]);
      pos = g(A.pos).lerp(g(b.pos), A === b ? 1 : u);
      at = g(A.look).lerp(g(b.look), A === b ? 1 : u);
      if (p.targetId && tp) at.lerp(tgt, 0.35);
    }
  }
  // terrain collision
  const gy = ctx.ground(pos.x, pos.z) + 0.6;
  if (pos.y < gy) pos.y = gy;
  // handheld + event shake
  const amp = Number(p.shake || 0) * 0.6 + ctx.shake(t, pos);
  if (amp > 0) {
    const s = 7.0;
    at.add(new THREE.Vector3(noise2(t * s, 1.7) - 0.5, noise2(t * s, 9.2) - 0.5, noise2(t * s, 4.4) - 0.5).multiplyScalar(amp * pos.distanceTo(at) * 0.06));
    pos.add(new THREE.Vector3(noise2(t * s * 0.7, 3.1) - 0.5, noise2(t * s * 0.7, 5.9) - 0.5, 0).multiplyScalar(amp * 0.25));
  }
  return { pos, quat: look(pos, at), fov };
}

export function blendPose(a: CamPose, b: CamPose, w: number): CamPose {
  return { pos: a.pos.clone().lerp(b.pos, w), quat: a.quat.clone().slerp(b.quat, w), fov: a.fov + (b.fov - a.fov) * w };
}
