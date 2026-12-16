import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { Project, Vec3, Entity } from "./types";
import type { AssetReport } from "./assets";
import { Terrain, nearestOnRoad, roadPointAt } from "./terrain";
import { evalCharacter, sortedClips, tracksFor, clipAt, DEG } from "./evaluate";

let ready: Promise<void> | null = null;
export function initPhysics() {
  if (!ready) ready = RAPIER.init();
  return ready;
}

/** Generic vehicle rig in the physics frame (forward +X, up +Y, left −Z), derived from asset analysis. */
export interface VehicleRig {
  scale: number;
  modelToPhys: THREE.Quaternion; // rotates the model so its forward maps to +X
  half: Vec3;
  colliderCenter: Vec3;
  wheels: { node: string; pos: Vec3; radius: number; front: boolean; left: boolean; axle: boolean }[];
  wheelbase: number;
  rest: number;
}

export function buildVehicleRig(report: AssetReport, scale: number): VehicleRig | null {
  const v = report.vehicle;
  if (!v || v.wheels.length < 2) return null;
  const f = new THREE.Vector3(...v.forward).normalize();
  const l = new THREE.Vector3(...v.lateral).normalize();
  const modelToPhys = new THREE.Quaternion().setFromUnitVectors(f, new THREE.Vector3(1, 0, 0));
  const toPhys = (p: Vec3): Vec3 => {
    const pv = new THREE.Vector3(...p);
    return [pv.dot(f) * scale, p[1] * scale, -pv.dot(l) * scale];
  };
  const wheels = v.wheels.map((w) => ({ node: w.node, pos: toPhys(w.center), radius: w.radius * scale, front: w.front, left: w.left, axle: w.axle }));
  const sizeL = Math.max(report.size[0], report.size[2]) * scale;
  const sizeW = Math.min(report.size[0], report.size[2]) * scale;
  const H = report.size[1] * scale;
  const wy = wheels.reduce((a, w) => a + w.pos[1], 0) / wheels.length;
  const hh = H * 0.22;
  const cx = wheels.reduce((a, w) => a + w.pos[0], 0) / wheels.length;
  return {
    scale, modelToPhys,
    half: [sizeL * 0.47, hh, sizeW * 0.45],
    colliderCenter: [cx, wy + hh * 0.7, 0],
    wheels, wheelbase: v.wheelbase * scale, rest: 0.22 * Math.max(1, scale),
  };
}

export interface BodyTrack {
  key: string;
  entityId: string;
  shape: "box" | "cylinder";
  half: Vec3;
  frames: Float32Array; // (steps+1) * 7
}
export interface VehicleTrack {
  entityId: string;
  frames: Float32Array;
  steer: Float32Array;
  speed: Float32Array;
  throttle: Float32Array;
  spin: Float32Array; // (steps+1)*nW
  susp: Float32Array; // (steps+1)*nW
  contact: Uint8Array; // (steps+1)*nW
  nW: number;
}
export interface ImpactEvent {
  t: number;
  pos: Vec3;
  strength: number;
  entityId: string;
}
export interface BakeResult {
  dt: number;
  steps: number;
  bodies: BodyTrack[];
  vehicles: Map<string, VehicleTrack>;
  characters: Map<string, Float32Array>;
  impacts: ImpactEvent[];
  resolved: Record<string, number>;
  ms: number;
  bodyCount: number;
}

export function sampleFrames(frames: Float32Array, dt: number, t: number, pos: THREE.Vector3, quat: THREE.Quaternion) {
  const steps = frames.length / 7 - 1;
  const f = Math.min(Math.max(t / dt, 0), steps);
  const i = Math.min(Math.floor(f), steps - 1 < 0 ? 0 : steps - 1), u = Math.min(1, f - i);
  const a = i * 7, b = Math.min(steps, i + 1) * 7;
  pos.set(frames[a] + (frames[b] - frames[a]) * u, frames[a + 1] + (frames[b + 1] - frames[a + 1]) * u, frames[a + 2] + (frames[b + 2] - frames[a + 2]) * u);
  const qa = new THREE.Quaternion(frames[a + 3], frames[a + 4], frames[a + 5], frames[a + 6]);
  const qb = new THREE.Quaternion(frames[b + 3], frames[b + 4], frames[b + 5], frames[b + 6]);
  quat.copy(qa).slerp(qb, u);
}
export function sampleScalar(arr: Float32Array, dt: number, t: number, stride = 1, idx = 0) {
  const steps = arr.length / stride - 1;
  const f = Math.min(Math.max(t / dt, 0), steps);
  const i = Math.min(Math.floor(f), Math.max(0, steps - 1)), u = f - i;
  const a = arr[i * stride + idx], b = arr[Math.min(steps, i + 1) * stride + idx];
  return a + (b - a) * u;
}

function hash(n: number) {
  const s = Math.sin(n * 91.345) * 47453.5453;
  return s - Math.floor(s);
}

export function propLayout(e: Entity): { shape: "box" | "cylinder"; half: Vec3; local: Vec3 }[] {
  const size = Number(e.props.size || 1) * e.scale;
  const layers = Math.max(1, Math.min(6, Number(e.props.layers || 3)));
  const out: { shape: "box" | "cylinder"; half: Vec3; local: Vec3 }[] = [];
  if (e.props.shape === "barrels") {
    const r = 0.3 * size, h = 0.9 * size;
    for (let L = 0; L < layers; L++) {
      const n = layers - L + 1;
      for (let i = 0; i < n; i++) out.push({ shape: "cylinder", half: [r, h / 2, r], local: [(i - (n - 1) / 2) * r * 2.1, h / 2 + L * h * 1.001, (L % 2) * r * 0.2] });
    }
  } else if (e.props.shape === "crate") {
    out.push({ shape: "box", half: [size / 2, size / 2, size / 2], local: [0, size / 2, 0] });
  } else {
    for (let L = 0; L < layers; L++) {
      const n = layers - L;
      for (let d = 0; d < 2; d++)
        for (let i = 0; i < n; i++) out.push({ shape: "box", half: [size / 2, size / 2, size / 2], local: [(i - (n - 1) / 2) * size * 1.02, size / 2 + L * size * 1.0, (d - 0.5) * size * 1.02] });
    }
  }
  return out;
}

export interface BakeContext {
  project: Project;
  terrain: Terrain;
  rigs: Map<string, VehicleRig>;
}

export function bake(ctx: BakeContext): BakeResult {
  const t0 = performance.now();
  const { project: p, terrain, rigs } = ctx;
  const dt = 1 / 60;
  const steps = Math.ceil(p.duration / dt);
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;
  const events = new RAPIER.EventQueue(true);

  // terrain heightfield (rows ↔ Z, cols ↔ X, column-major)
  const { N, size, heights } = terrain.data;
  const hf = new Float32Array((N + 1) * (N + 1));
  for (let iz = 0; iz <= N; iz++) for (let ix = 0; ix <= N; ix++) hf[iz + ix * (N + 1)] = heights[iz * (N + 1) + ix];
  world.createCollider(RAPIER.ColliderDesc.heightfield(N, N, hf, { x: size, y: 1, z: size }).setFriction(0.9));

  const bodies: { key: string; entityId: string; body: RAPIER.RigidBody; shape: "box" | "cylinder"; half: Vec3; mass: number; frames: Float32Array; lastImpact: number }[] = [];
  const colliderOwner = new Map<number, number>();

  // ---- props
  for (const e of p.entities.filter((x) => x.kind === "prop")) {
    const yaw = e.yaw * DEG;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const ground = terrain.heightAt(e.position[0], e.position[2]) + e.position[1];
    const mass = Number(e.props.mass || 50);
    propLayout(e).forEach((it, k) => {
      const lp = new THREE.Vector3(...it.local).applyQuaternion(q);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(e.position[0] + lp.x, ground + lp.y + 0.02, e.position[2] + lp.z).setRotation(q).setLinearDamping(0.05).setAngularDamping(0.15).setCcdEnabled(true),
      );
      const cd = it.shape === "box" ? RAPIER.ColliderDesc.cuboid(...it.half) : RAPIER.ColliderDesc.cylinder(it.half[1], it.half[0]);
      cd.setMass(mass).setFriction(0.7).setRestitution(0.15).setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(mass * 70);
      const col = world.createCollider(cd, body);
      colliderOwner.set(col.handle, bodies.length);
      bodies.push({ key: `${e.id}#${k}`, entityId: e.id, body, shape: it.shape, half: it.half, mass, frames: new Float32Array((steps + 1) * 7), lastImpact: -1 });
    });
  }

  // ---- characters (kinematic proxies driven by the analytic animation evaluation)
  const chars = p.entities.filter((x) => x.kind === "character").map((e) => {
    const s = evalCharacter(p, e, 0);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(s.x, terrain.heightAt(s.x, s.z) + 0.9 * e.scale, s.z));
    world.createCollider(RAPIER.ColliderDesc.capsule(0.55 * e.scale, 0.28 * e.scale), body);
    return { e, body, frames: new Float32Array((steps + 1) * 3) };
  });

  // ---- vehicles
  const vehicles: { e: Entity; rig: VehicleRig; body: RAPIER.RigidBody; ctl: RAPIER.DynamicRayCastVehicleController; track: VehicleTrack; steer: number; clips: ReturnType<typeof sortedClips>; mass: number; power: number; maxSteer: number }[] = [];
  for (const e of p.entities.filter((x) => x.kind === "vehicle")) {
    const rig = rigs.get(e.id);
    if (!rig) continue;
    let x = e.position[0], z = e.position[2];
    let fx = Math.sin(e.yaw * DEG), fz = Math.cos(e.yaw * DEG);
    const rp = terrain.roads.find((r) => r.road.id === e.props.snapToRoad);
    if (rp) {
      const a = roadPointAt(rp, 4), b = roadPointAt(rp, 14);
      x = a.x; z = a.z;
      fx = b.x - a.x; fz = b.z - a.z;
      const l = Math.hypot(fx, fz); fx /= l; fz /= l;
    }
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-fz, fx));
    const mass = Number(e.props.mass || 1400);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, terrain.heightAt(x, z) + 0.25, z).setRotation(q).setCanSleep(false).setAngularDamping(0.4).setLinearDamping(0.02));
    const [hx, hy, hz] = rig.half;
    const I = (a: number, b: number) => (mass / 12) * (4 * a * a + 4 * b * b);
    const col = world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(...rig.colliderCenter).setMassProperties(mass, { x: rig.colliderCenter[0], y: rig.wheels[0].pos[1] * 0.6, z: 0 }, { x: I(hy, hz), y: I(hx, hz), z: I(hx, hy) }, { w: 1, x: 0, y: 0, z: 0 }).setFriction(0.5),
      body,
    );
    void col;
    const ctl = world.createVehicleController(body);
    const stiff = Number(e.props.stiffness || 34), fric = Number(e.props.friction || 2.4);
    rig.wheels.forEach((w, i) => {
      ctl.addWheel({ x: w.pos[0], y: w.pos[1] + rig.rest, z: w.pos[2] }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: -1 }, rig.rest, w.radius);
      ctl.setWheelSuspensionStiffness(i, stiff);
      ctl.setWheelFrictionSlip(i, fric);
      ctl.setWheelMaxSuspensionTravel(i, rig.rest * 1.2);
      ctl.setWheelMaxSuspensionForce(i, mass * 40);
    });
    const nW = rig.wheels.length;
    vehicles.push({
      e, rig, body, ctl, steer: 0, mass, power: Number(e.props.enginePower || 9000), maxSteer: Number(e.props.maxSteer || 32) * DEG,
      clips: sortedClips(tracksFor(p, "vehicle", e.id)[0]),
      track: { entityId: e.id, frames: new Float32Array((steps + 1) * 7), steer: new Float32Array(steps + 1), speed: new Float32Array(steps + 1), throttle: new Float32Array(steps + 1), spin: new Float32Array((steps + 1) * nW), susp: new Float32Array((steps + 1) * nW), contact: new Uint8Array((steps + 1) * nW), nW },
    });
  }

  // ---- explosions (with event-trigger resolution)
  const vfxClips = tracksFor(p, "vfx").flatMap((t) => t.clips).filter((c) => c.kind === "explosion");
  const resolved: Record<string, number> = {};
  const pending = vfxClips.map((c) => ({ c, fired: false, triggered: !c.params.triggerEntity }));
  const impacts: ImpactEvent[] = [];
  const spin = vehicles.map((v) => new Float32Array(v.rig.wheels.length));
  const fwd = new THREE.Vector3(), tmpQ = new THREE.Quaternion();

  // settle stacks before the shot starts
  for (let i = 0; i < 40; i++) {
    vehicles.forEach((v) => { v.ctl.updateVehicle(dt); for (let w = 0; w < v.rig.wheels.length; w++) v.ctl.setWheelBrake(w, v.mass * 0.05); });
    world.step();
  }
  bodies.forEach((b) => { b.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true); });

  const record = (k: number) => {
    for (const b of bodies) {
      const tr = b.body.translation(), r = b.body.rotation();
      b.frames.set([tr.x, tr.y, tr.z, r.x, r.y, r.z, r.w], k * 7);
    }
    vehicles.forEach((v, vi) => {
      const tr = v.body.translation(), r = v.body.rotation();
      v.track.frames.set([tr.x, tr.y, tr.z, r.x, r.y, r.z, r.w], k * 7);
      v.track.steer[k] = v.steer;
      v.track.speed[k] = v.ctl.currentVehicleSpeed();
      for (let w = 0; w < v.track.nW; w++) {
        v.track.spin[k * v.track.nW + w] = spin[vi][w];
        v.track.susp[k * v.track.nW + w] = v.ctl.wheelSuspensionLength(w) ?? v.rig.rest;
        v.track.contact[k * v.track.nW + w] = v.ctl.wheelIsInContact(w) ? 1 : 0;
      }
    });
    chars.forEach((c) => { const tr = c.body.translation(); c.frames.set([tr.x, tr.y, tr.z], k * 3); });
  };
  record(0);

  for (let k = 1; k <= steps; k++) {
    const t = k * dt;
    // characters
    for (const c of chars) {
      const s = evalCharacter(p, c.e, t);
      c.body.setNextKinematicTranslation({ x: s.x, y: terrain.heightAt(s.x, s.z) + 0.9 * c.e.scale, z: s.z });
    }
    // vehicles: autopilot / brakes
    vehicles.forEach((v, vi) => {
      const clip = clipAt(v.clips, t);
      const tr = v.body.translation();
      tmpQ.copy(v.body.rotation() as THREE.Quaternion);
      fwd.set(1, 0, 0).applyQuaternion(tmpQ);
      const speed = v.ctl.currentVehicleSpeed();
      let force = 0, brake = 0, steerT = 0;
      if (clip?.kind === "drive") {
        const rp = terrain.roads.find((r) => r.road.id === clip.params.roadId) ?? terrain.roads[0];
        const target = Number(clip.params.speed || 20);
        if (rp) {
          const near = nearestOnRoad(rp, tr.x, tr.z);
          const Ld = 7 + Math.abs(speed) * 0.55;
          const la = roadPointAt(rp, near.s + Ld);
          const dx = la.x - tr.x, dz = la.z - tr.z;
          const alpha = Math.atan2(fwd.z * dx - fwd.x * dz, fwd.x * dx + fwd.z * dz);
          steerT = Math.atan((2 * v.rig.wheelbase * Math.sin(alpha)) / Ld);
          if (near.s > rp.length - 15) steerT = 0;
        }
        const err = target - speed;
        force = THREE.MathUtils.clamp(err * v.mass * 0.9, -v.power * 0.3, v.power);
        if (err < -3) brake = v.mass * 0.012;
      } else if (clip?.kind === "brake") {
        brake = v.mass * 0.03;
      } else {
        brake = v.mass * 0.05;
      }
      const maxRate = 2.2 * dt;
      v.steer += THREE.MathUtils.clamp(THREE.MathUtils.clamp(steerT, -v.maxSteer, v.maxSteer) - v.steer, -maxRate, maxRate);
      const driven = v.rig.wheels.map((w, i) => (!w.front ? i : -1)).filter((i) => i >= 0);
      v.rig.wheels.forEach((w, i) => {
        v.ctl.setWheelSteering(i, w.front ? v.steer : 0);
        v.ctl.setWheelEngineForce(i, driven.includes(i) ? -force / driven.length : 0);
        v.ctl.setWheelBrake(i, brake);
        spin[vi][i] += (speed * dt) / w.radius;
      });
      v.track.throttle[k] = THREE.MathUtils.clamp(force / v.power, -1, 1);
      v.ctl.updateVehicle(dt);
    });
    // explosions
    for (const ex of pending) {
      if (ex.fired) continue;
      const pos = ex.c.params.position as Vec3;
      if (!ex.triggered && t >= ex.c.start - 6) {
        const trg = vehicles.find((v) => v.e.id === ex.c.params.triggerEntity)?.body ?? chars.find((c) => c.e.id === ex.c.params.triggerEntity)?.body;
        if (trg) {
          const tr = trg.translation();
          if (Math.hypot(tr.x - pos[0], tr.z - pos[2]) < Number(ex.c.params.triggerRadius || 15)) ex.triggered = true;
        } else ex.triggered = true;
        if (t > ex.c.start + 6) ex.triggered = true;
      }
      const due = ex.c.params.triggerEntity ? ex.triggered : t >= ex.c.start;
      if (due) {
        ex.fired = true;
        resolved[ex.c.id] = t;
        const power = Number(ex.c.params.power || 1);
        const R = 14 * power;
        const cy = terrain.heightAt(pos[0], pos[2]) + (pos[1] || 0);
        const apply = (body: RAPIER.RigidBody, mass: number, k2: number) => {
          const tr = body.translation();
          const d = new THREE.Vector3(tr.x - pos[0], tr.y - cy + 1.2, tr.z - pos[2]);
          const dist = d.length();
          if (dist > R) return;
          const fall = (1 - dist / R) ** 1.5;
          d.normalize();
          body.applyImpulse({ x: d.x * mass * 16 * power * fall, y: (d.y + 0.6) * mass * 14 * power * fall, z: d.z * mass * 16 * power * fall }, true);
          body.applyTorqueImpulse({ x: (hash(k2) - 0.5) * mass * 6 * fall, y: (hash(k2 + 1) - 0.5) * mass * 6 * fall, z: (hash(k2 + 2) - 0.5) * mass * 6 * fall }, true);
        };
        bodies.forEach((b, i) => apply(b.body, b.mass, i * 3.1));
        vehicles.forEach((v, i) => apply(v.body, v.mass * 0.25, 99 + i));
      }
    }
    world.step(events);
    events.drainContactForceEvents((ev) => {
      const owner = colliderOwner.get(ev.collider1()) ?? colliderOwner.get(ev.collider2());
      if (owner === undefined) return;
      const b = bodies[owner];
      if (t - b.lastImpact < 0.18) return;
      b.lastImpact = t;
      const tr = b.body.translation();
      impacts.push({ t, pos: [tr.x, tr.y - b.half[1], tr.z], strength: Math.min(1, ev.totalForceMagnitude() / (b.mass * 600)), entityId: b.entityId });
    });
    record(k);
  }
  for (const ex of pending) if (!ex.fired) resolved[ex.c.id] = ex.c.start;

  const out: BakeResult = {
    dt, steps,
    bodies: bodies.map((b) => ({ key: b.key, entityId: b.entityId, shape: b.shape, half: b.half, frames: b.frames })),
    vehicles: new Map(vehicles.map((v) => [v.e.id, v.track])),
    characters: new Map(chars.map((c) => [c.e.id, c.frames])),
    impacts, resolved, ms: performance.now() - t0, bodyCount: bodies.length + vehicles.length + chars.length,
  };
  events.free();
  world.free();
  return out;
}
