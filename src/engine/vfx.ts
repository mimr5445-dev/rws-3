import * as THREE from "three";
import type { Project, Vec3 } from "./types";
import type { BakeResult, VehicleRig } from "./physics";
import { sampleFrames } from "./physics";
import type { Terrain } from "./terrain";
import { tracksFor, vfxTime } from "./evaluate";

function rng(seedStr: string) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface P {
  o: Vec3; v: Vec3; birth: number; life: number; s0: number; s1: number; cA: Vec3; cB: Vec3; grav: number; drag: number; alpha: number; seed: number; wind: number; turb: number;
}

class Batch {
  list: P[] = [];
  build(additive: boolean, mat: THREE.ShaderMaterial): THREE.Points {
    const n = this.list.length;
    const g = new THREE.BufferGeometry();
    const o = new Float32Array(n * 3), v = new Float32Array(n * 3), pr = new Float32Array(n * 4), ms = new Float32Array(n * 4), ca = new Float32Array(n * 3), cb = new Float32Array(n * 3), ex = new Float32Array(n * 2);
    this.list.forEach((p, i) => {
      o.set(p.o, i * 3); v.set(p.v, i * 3); ca.set(p.cA, i * 3); cb.set(p.cB, i * 3);
      pr.set([p.birth, p.life, p.s0, p.s1], i * 4); ms.set([p.grav, p.drag, p.alpha, p.seed], i * 4); ex.set([p.wind, p.turb], i * 2);
    });
    g.setAttribute("position", new THREE.BufferAttribute(o, 3));
    g.setAttribute("aVel", new THREE.BufferAttribute(v, 3));
    g.setAttribute("aParams", new THREE.BufferAttribute(pr, 4));
    g.setAttribute("aMisc", new THREE.BufferAttribute(ms, 4));
    g.setAttribute("aColA", new THREE.BufferAttribute(ca, 3));
    g.setAttribute("aColB", new THREE.BufferAttribute(cb, 3));
    g.setAttribute("aExtra", new THREE.BufferAttribute(ex, 2));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    pts.renderOrder = additive ? 11 : 10;
    return pts;
  }
}

const VERT = /* glsl */ `
uniform float uTime; uniform float uScale; uniform vec3 uWind;
attribute vec3 aVel; attribute vec4 aParams; attribute vec4 aMisc; attribute vec3 aColA; attribute vec3 aColB; attribute vec2 aExtra;
varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vU;
void main(){
  float age = uTime - aParams.x;
  float life = aParams.y;
  if (age < 0.0 || age > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float u = age / life;
  float k = max(aMisc.y, 0.001);
  float f = (1.0 - exp(-k * age)) / k;
  vec3 p = position + aVel * f + vec3(0.0, aMisc.x * 0.5 * age * age, 0.0) + uWind * age * aExtra.x;
  float s = aMisc.w * 6.2831;
  p += vec3(sin(age * 1.7 + s), sin(age * 1.1 + s * 2.0) * 0.4, cos(age * 1.3 + s)) * aExtra.y * age;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = mix(aParams.z, aParams.w, sqrt(u));
  gl_PointSize = clamp(size * uScale / max(0.1, -mv.z), 0.0, 900.0);
  vColor = mix(aColA, aColB, smoothstep(0.0, 1.0, u));
  vAlpha = aMisc.z * smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.55, 1.0, u));
  vSeed = aMisc.w; vU = u;
}`;

const FRAG = (additive: boolean) => /* glsl */ `
varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vU;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
void main(){
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  if (d > 1.0) discard;
  float puff = n(c * 4.0 + vSeed * 31.0 + vU * 1.5) * 0.6 + n(c * 9.0 - vSeed * 17.0) * 0.4;
  float a = (1.0 - smoothstep(0.25, 1.0, d)) * mix(0.55, 1.0, puff) * vAlpha;
  ${additive ? "gl_FragColor = vec4(vColor * a, a);" : "gl_FragColor = vec4(vColor * (0.75 + puff * 0.35), a);"}
}`;

export class VFXSystem {
  group = new THREE.Group();
  private addMat: THREE.ShaderMaterial;
  private alphaMat: THREE.ShaderMaterial;
  private rain: THREE.Points;
  private rainMat: THREE.ShaderMaterial;
  flashes: { t: number; pos: THREE.Vector3; power: number }[] = [];
  count = 0;

  constructor() {
    const uniforms = () => ({ uTime: { value: 0 }, uScale: { value: 600 }, uWind: { value: new THREE.Vector3(1, 0, 0.3) } });
    this.addMat = new THREE.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, fragmentShader: FRAG(true), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.alphaMat = new THREE.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, fragmentShader: FRAG(false), transparent: true, depthWrite: false, blending: THREE.NormalBlending });
    // weather volume (rain) — wraps around the camera analytically
    const RN = 14000;
    const rp = new Float32Array(RN * 3);
    for (let i = 0; i < RN; i++) rp.set([Math.random() * 80 - 40, Math.random() * 40, Math.random() * 80 - 40], i * 3);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute("position", new THREE.BufferAttribute(rp, 3));
    rg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uIntensity: { value: 0 }, uScale: { value: 600 }, uWind: { value: new THREE.Vector3() } },
      vertexShader: `uniform float uTime; uniform vec3 uCam; uniform float uScale; uniform vec3 uWind; varying float vA;
        void main(){ vec3 p = position; p.y = mod(p.y - uTime * 14.0, 40.0) - 12.0; p.xz += uWind.xz * (40.0 - p.y) * 0.08;
          p.xz = mod(p.xz - uCam.xz + 40.0, 80.0) - 40.0; p += vec3(uCam.x, uCam.y, uCam.z);
          vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(0.06 * uScale / -mv.z, 1.0, 6.0); vA = 1.0; }`,
      fragmentShader: `uniform float uIntensity; varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; if (abs(c.x) > 0.12) discard; gl_FragColor = vec4(0.75, 0.8, 0.9, 0.45 * uIntensity * (1.0 - abs(c.y) * 2.0)); }`,
      transparent: true, depthWrite: false,
    });
    this.rain = new THREE.Points(rg, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
  }

  compile(p: Project, bake: BakeResult | null, terrain: Terrain, rigs: Map<string, VehicleRig>, quality = 1) {
    this.group.traverse((o) => { if ((o as THREE.Points).isPoints && o !== this.rain) (o as THREE.Points).geometry.dispose(); });
    this.group.clear();
    const add = new Batch(), alpha = new Batch();
    this.flashes = [];
    const Q = (n: number) => Math.max(1, Math.round(n * quality));
    const ground = (pos: Vec3) => terrain.heightAt(pos[0], pos[2]) + (pos[1] || 0);
    const sph = (r: () => number, min: number, max: number, upBias = 0): Vec3 => {
      const th = r() * Math.PI * 2, ph = Math.acos(r() * 2 - 1), m = min + (max - min) * r();
      return [Math.sin(ph) * Math.cos(th) * m, Math.abs(Math.cos(ph)) * m * (0.4 + upBias) + upBias * m * 0.5, Math.sin(ph) * Math.sin(th) * m];
    };

    const fire = (key: string, pos: Vec3, start: number, end: number, size: number, rate: number) => {
      const r = rng(key);
      const y = ground(pos);
      const n = Q((end - start) * rate);
      for (let i = 0; i < n; i++) {
        const b = start + (i / n) * (end - start);
        const sz = size * (0.8 + r() * 0.6);
        add.list.push({ o: [pos[0] + (r() - 0.5) * 0.7 * size, y + 0.1, pos[2] + (r() - 0.5) * 0.7 * size], v: [(r() - 0.5) * 0.6, 1.8 + r() * 1.6 * size, (r() - 0.5) * 0.6], birth: b, life: 0.55 + r() * 0.6, s0: 1.3 * sz, s1: 0.25 * sz, cA: [3.2, 1.6, 0.45], cB: [1.4, 0.18, 0.02], grav: 1.2, drag: 0.8, alpha: 0.85, seed: r(), wind: 0.25, turb: 0.5 });
        if (i % 5 === 0) alpha.list.push({ o: [pos[0], y + 1.3 * size, pos[2]], v: [(r() - 0.5) * 0.5, 1.4 + r(), (r() - 0.5) * 0.5], birth: b, life: 4 + r() * 3, s0: 1 * size, s1: 6 * size, cA: [0.16, 0.14, 0.13], cB: [0.4, 0.38, 0.36], grav: 0.25, drag: 0.4, alpha: 0.35, seed: r(), wind: 1, turb: 0.4 });
        if (i % 7 === 0) add.list.push({ o: [pos[0], y + 0.5, pos[2]], v: [(r() - 0.5) * 1.5, 2.5 + r() * 2.5, (r() - 0.5) * 1.5], birth: b, life: 1.2 + r() * 1.5, s0: 0.08, s1: 0.04, cA: [4, 2, 0.6], cB: [2, 0.4, 0.05], grav: 0.4, drag: 0.6, alpha: 1, seed: r(), wind: 0.6, turb: 1.4 });
      }
    };
    const smoke = (key: string, pos: Vec3, start: number, end: number, size: number) => {
      const r = rng(key);
      const y = ground(pos);
      const n = Q((end - start) * 10);
      for (let i = 0; i < n; i++)
        alpha.list.push({ o: [pos[0] + (r() - 0.5) * size, y + 0.5, pos[2] + (r() - 0.5) * size], v: [(r() - 0.5), 2 + r() * 1.5, (r() - 0.5)], birth: start + (i / n) * (end - start), life: 6 + r() * 5, s0: 2 * size, s1: 13 * size, cA: [0.07, 0.065, 0.06], cB: [0.32, 0.3, 0.28], grav: 0.3, drag: 0.35, alpha: 0.55, seed: r(), wind: 1.4, turb: 0.5 });
    };
    const explosion = (key: string, pos: Vec3, t: number, power: number) => {
      const r = rng(key);
      const y = ground(pos) + 0.3;
      const o = (): Vec3 => [pos[0] + (r() - 0.5) * 1.5, y + r() * 1.2, pos[2] + (r() - 0.5) * 1.5];
      this.flashes.push({ t, pos: new THREE.Vector3(pos[0], y + 2, pos[2]), power });
      for (let i = 0; i < 6; i++) add.list.push({ o: o(), v: [0, 2, 0], birth: t, life: 0.22 + r() * 0.1, s0: 10 * power, s1: 16 * power, cA: [6, 5, 3.6], cB: [3, 1.2, 0.3], grav: 0, drag: 1, alpha: 1, seed: r(), wind: 0, turb: 0 });
      for (let i = 0; i < Q(90); i++) add.list.push({ o: o(), v: sph(r, 5 * power, 13 * power, 0.5), birth: t + r() * 0.12, life: 0.7 + r() * 0.8, s0: 2.5 * power, s1: 6.5 * power, cA: [4, 2.4, 0.8], cB: [1.0, 0.16, 0.03], grav: 2.5, drag: 3, alpha: 0.9, seed: r(), wind: 0.2, turb: 1 });
      for (let i = 0; i < Q(160); i++) add.list.push({ o: o(), v: sph(r, 12 * power, 34 * power, 0.7), birth: t + r() * 0.05, life: 0.8 + r() * 1.6, s0: 0.22, s1: 0.1, cA: [5, 3, 1.2], cB: [2, 0.4, 0.05], grav: -9.81, drag: 0.6, alpha: 1, seed: r(), wind: 0, turb: 0.2 });
      for (let i = 0; i < Q(110); i++) alpha.list.push({ o: o(), v: sph(r, 2 * power, 6 * power, 0.9), birth: t + 0.05 + r() * 1.4, life: 6 + r() * 5, s0: 3 * power, s1: 15 * power, cA: [0.05, 0.045, 0.04], cB: [0.3, 0.28, 0.26], grav: 0.7, drag: 0.9, alpha: 0.8, seed: r(), wind: 1, turb: 0.4 });
      for (let i = 0; i < Q(70); i++) alpha.list.push({ o: o(), v: sph(r, 9 * power, 24 * power, 0.9), birth: t, life: 1.8 + r() * 1.2, s0: 0.45, s1: 0.35, cA: [0.06, 0.05, 0.04], cB: [0.1, 0.08, 0.07], grav: -9.81, drag: 0.3, alpha: 1, seed: r(), wind: 0, turb: 0 });
      for (let i = 0; i < Q(70); i++) {
        const a = r() * Math.PI * 2, s = (8 + r() * 8) * power;
        alpha.list.push({ o: [pos[0], y - 0.2, pos[2]], v: [Math.cos(a) * s, 0.8 + r(), Math.sin(a) * s], birth: t + 0.03, life: 3 + r() * 2.5, s0: 2.5, s1: 9 * power, cA: [0.62, 0.48, 0.36], cB: [0.75, 0.62, 0.5], grav: 0.25, drag: 2, alpha: 0.5, seed: r(), wind: 0.8, turb: 0.3 });
      }
    };

    // timeline-authored VFX
    for (const tr of tracksFor(p, "vfx"))
      for (const c of tr.clips) {
        const pos = (c.params.position as Vec3) || [0, 0, 0];
        const size = Number(c.params.size || 1);
        const linked = c.params.linkTo ? bake?.resolved?.[String(c.params.linkTo)] : undefined;
        const t = linked !== undefined ? linked + Number(c.params.linkOffset || 0.1) : vfxTime(c, bake?.resolved);
        const end = Math.max(t + 0.5, c.start + c.duration + (linked !== undefined ? linked - c.start : 0));
        if (c.kind === "explosion") explosion(c.id, pos, t, Number(c.params.power || 1));
        else if (c.kind === "fire") fire(c.id, pos, t, end, size, 60);
        else if (c.kind === "smoke") smoke(c.id, pos, t, end, size);
        else if (c.kind === "sparks") {
          const r = rng(c.id), y = ground(pos);
          for (let i = 0; i < Q(c.duration * 80); i++) add.list.push({ o: [pos[0], y + 1, pos[2]], v: sph(r, 3, 9, 0.6), birth: t + (i / (c.duration * 80)) * c.duration, life: 0.5 + r() * 0.8, s0: 0.12, s1: 0.05, cA: [5, 3.5, 1.5], cB: [2.5, 0.6, 0.1], grav: -9.81, drag: 0.5, alpha: 1, seed: r(), wind: 0, turb: 0 });
        }
      }
    // emitter entities run for the whole shot
    for (const e of p.entities.filter((x) => x.kind === "emitter")) {
      const s = Number(e.props.size || 1) * e.scale;
      if (e.props.type === "fire") fire(e.id, e.position, -2, p.duration, s, Number(e.props.rate || 60));
      else if (e.props.type === "smoke") smoke(e.id, e.position, -8, p.duration, s);
    }
    // physics-driven: wheel dust & impact puffs
    if (bake) {
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), w = new THREE.Vector3(), back = new THREE.Vector3();
      for (const [id, vt] of bake.vehicles) {
        const rig = rigs.get(id);
        if (!rig) continue;
        const r = rng(id + "dust");
        for (let k = 0; k <= bake.steps; k += 2) {
          const sp = Math.abs(vt.speed[k]);
          if (sp < 2.5) continue;
          const t = k * bake.dt;
          sampleFrames(vt.frames, bake.dt, t, pos, q);
          back.set(-1, 0, 0).applyQuaternion(q);
          rig.wheels.forEach((wh, i) => {
            if (wh.front && r() < 0.6) return;
            if (!vt.contact[k * vt.nW + i] || r() > quality) return;
            w.set(wh.pos[0], 0.05, wh.pos[2]).applyQuaternion(q).add(pos);
            const amt = Math.min(1, sp / 18);
            alpha.list.push({ o: [w.x, w.y, w.z], v: [back.x * sp * 0.2 + (r() - 0.5) * 2, 0.6 + r() * 1.4, back.z * sp * 0.2 + (r() - 0.5) * 2], birth: t, life: 2.5 + r() * 2, s0: 0.8, s1: 4.5 + sp * 0.12, cA: [0.66, 0.5, 0.38], cB: [0.78, 0.66, 0.55], grav: 0.15, drag: 1.4, alpha: 0.32 * amt, seed: r(), wind: 1, turb: 0.4 });
          });
        }
      }
      for (const im of bake.impacts) {
        const r = rng("imp" + im.t + im.entityId);
        for (let i = 0; i < 6; i++) alpha.list.push({ o: im.pos, v: sph(r, 1, 2.5, 0.4), birth: im.t, life: 1.5 + r(), s0: 0.6, s1: 2.5, cA: [0.6, 0.48, 0.38], cB: [0.7, 0.6, 0.5], grav: 0.1, drag: 1.5, alpha: 0.3 * im.strength + 0.1, seed: r(), wind: 0.5, turb: 0.2 });
      }
    }
    this.group.add(alpha.build(false, this.alphaMat));
    this.group.add(add.build(true, this.addMat));
    this.group.add(this.rain);
    this.count = add.list.length + alpha.list.length;
  }

  update(t: number, cam: THREE.PerspectiveCamera, viewportH: number, wind: number, rain: number) {
    const scale = viewportH / (2 * Math.tan((cam.fov * Math.PI) / 360));
    const wv = new THREE.Vector3(1, 0, 0.35).multiplyScalar(0.5 + wind * 3);
    for (const m of [this.addMat, this.alphaMat]) {
      m.uniforms.uTime.value = t;
      m.uniforms.uScale.value = scale;
      m.uniforms.uWind.value.copy(wv);
    }
    this.rain.visible = rain > 0.01;
    this.rainMat.uniforms.uTime.value = t;
    this.rainMat.uniforms.uIntensity.value = rain;
    this.rainMat.uniforms.uScale.value = scale;
    this.rainMat.uniforms.uWind.value.copy(wv);
    this.rainMat.uniforms.uCam.value.copy(cam.position);
  }

  /** explosion light intensity at time t (analytic) */
  flashAt(t: number) {
    let best: { pos: THREE.Vector3; i: number } | null = null;
    for (const f of this.flashes) {
      const a = t - f.t;
      if (a < 0 || a > 2.5) continue;
      const i = f.power * 900 * Math.exp(-a * 3.2) * (1 + 0.25 * Math.sin(a * 40));
      if (!best || i > best.i) best = { pos: f.pos, i };
    }
    return best;
  }
}
