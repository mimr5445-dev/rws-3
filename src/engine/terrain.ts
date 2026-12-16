import * as THREE from "three";
import type { Road, Vec2, World } from "./types";

// ------------------------------------------------------------------ geo math (Web Mercator / WGS84)
export const EARTH_CIRC = 40075016.686;
export function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return { x: ((lon + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n };
}
export function tileToLonLat(x: number, y: number, z: number) {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return { lon, lat };
}
export const tileMeters = (lat: number, z: number) => (EARTH_CIRC * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** local ENU meters → lat/lon (small-area approximation, good to < 1 m over 10 km) */
export function localToLatLon(world: World, x: number, z: number) {
  const { lat, lon } = world.location;
  const mPerDegLat = 111320;
  return { lat: lat - z / mPerDegLat, lon: lon + x / (mPerDegLat * Math.cos((lat * Math.PI) / 180)) };
}

// ------------------------------------------------------------------ noise
function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
export function noise2(x: number, y: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, y: number, oct = 5) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) {
    s += a * noise2(x * f, y * f);
    f *= 2.03;
    a *= 0.5;
  }
  return s;
}

// ------------------------------------------------------------------ DEM tile access
type Sampler = (tx: number, ty: number) => number;

async function decodeTile(z: number, x: number, y: number): Promise<Float32Array> {
  const res = await fetch(`/api/terrain?z=${z}&x=${x}&y=${y}`);
  if (!res.ok) throw new Error("tile " + res.status);
  const bmp = await createImageBitmap(await res.blob());
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return out;
}

async function demSampler(z: number, cx: number, cy: number): Promise<Sampler> {
  const x0 = Math.floor(cx - 0.5), x1 = Math.floor(cx + 0.5), y0 = Math.floor(cy - 0.5), y1 = Math.floor(cy + 0.5);
  const tiles = new Map<string, Float32Array>();
  const jobs: Promise<void>[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push(decodeTile(z, x, y).then((t) => void tiles.set(`${x},${y}`, t)));
  await Promise.all(jobs);
  const px = (gx: number, gy: number) => {
    const tx = Math.floor(gx / 256), ty = Math.floor(gy / 256);
    const t = tiles.get(`${Math.min(Math.max(tx, x0), x1)},${Math.min(Math.max(ty, y0), y1)}`)!;
    const lx = Math.min(255, Math.max(0, gx - tx * 256)), ly = Math.min(255, Math.max(0, gy - ty * 256));
    return t[ly * 256 + lx];
  };
  return (tx, ty) => {
    const gx = tx * 256 - 0.5, gy = ty * 256 - 0.5;
    const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
    const a = px(ix, iy), b = px(ix + 1, iy), c = px(ix, iy + 1), d = px(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

function proceduralSampler(seedX: number, seedY: number, scale: number): Sampler {
  return (tx, ty) => {
    const x = (tx - seedX) * scale, y = (ty - seedY) * scale;
    const ridge = 1 - Math.abs(fbm(x * 3 + 11, y * 3 + 7) * 2 - 1);
    const valley = Math.min(1, Math.abs(y + Math.sin(x * 2) * 0.08) * 3);
    return 900 + ridge ** 3 * 380 * valley + fbm(x * 12, y * 12, 4) * 25;
  };
}

// ------------------------------------------------------------------ roads
export interface RoadPath {
  road: Road;
  pts: THREE.Vector3[]; // y unused (0)
  cum: number[];
  length: number;
}
export function densifyRoad(road: Road, step = 2): RoadPath {
  const curve = new THREE.CatmullRomCurve3(road.points.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, "centripetal");
  const len = curve.getLength();
  const n = Math.max(2, Math.ceil(len / step));
  const pts = curve.getSpacedPoints(n);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  return { road, pts, cum, length: cum[cum.length - 1] };
}
export function roadPointAt(rp: RoadPath, s: number): THREE.Vector3 {
  s = Math.max(0, Math.min(rp.length, s));
  let lo = 0, hi = rp.cum.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (rp.cum[m] < s) lo = m;
    else hi = m;
  }
  const t = (s - rp.cum[lo]) / Math.max(1e-6, rp.cum[hi] - rp.cum[lo]);
  return rp.pts[lo].clone().lerp(rp.pts[hi], t);
}
export function nearestOnRoad(rp: RoadPath, x: number, z: number) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < rp.pts.length; i++) {
    const dx = rp.pts[i].x - x, dz = rp.pts[i].z - z, d = dx * dx + dz * dz;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return { s: rp.cum[best], dist: Math.sqrt(bd), index: best };
}

// ------------------------------------------------------------------ terrain
export interface TerrainData {
  N: number;
  size: number;
  heights: Float32Array; // [iz*(N+1)+ix], meters relative to origin
  roadMask: Float32Array;
  source: "dem" | "procedural";
  baseElevation: number;
}

export class Terrain {
  group = new THREE.Group();
  data!: TerrainData;
  mesh!: THREE.Mesh;
  far?: THREE.Mesh;
  rocks?: THREE.InstancedMesh;
  roads: RoadPath[] = [];
  private detailTex: THREE.Texture;

  constructor() {
    this.detailTex = new THREE.TextureLoader().load("/assets/textures/terrain_detail.jpg");
    this.detailTex.wrapS = this.detailTex.wrapT = THREE.RepeatWrapping;
    this.detailTex.colorSpace = THREE.SRGBColorSpace;
    this.detailTex.anisotropy = 8;
  }

  async build(world: World, onStatus?: (s: string) => void) {
    const N = 256;
    const { lat, lon } = world.location;
    const z = Math.min(15, Math.max(10, world.zoom));
    const size = tileMeters(lat, z);
    const c = lonLatToTile(lon, lat, z);
    let sampler: Sampler;
    let source: TerrainData["source"] = "dem";
    onStatus?.(`Streaming DEM tiles z${z} @ ${lat.toFixed(4)}, ${lon.toFixed(4)}`);
    try {
      sampler = await demSampler(z, c.x, c.y);
    } catch {
      source = "procedural";
      sampler = proceduralSampler(c.x, c.y, 1);
    }
    const base = sampler(c.x, c.y);
    const hs = world.heightScale;
    const heights = new Float32Array((N + 1) * (N + 1));
    for (let iz = 0; iz <= N; iz++)
      for (let ix = 0; ix <= N; ix++) {
        const h = sampler(c.x - 0.5 + ix / N, c.y - 0.5 + iz / N);
        heights[iz * (N + 1) + ix] = ((source === "dem" && h < -1000 ? base : h) - base) * hs;
      }
    const roadMask = new Float32Array((N + 1) * (N + 1));
    this.data = { N, size, heights, roadMask, source, baseElevation: base };
    this.roads = world.roads.map((r) => densifyRoad(r));
    onStatus?.("Carving roads into heightfield");
    for (const rp of this.roads) this.carveRoad(rp);
    this.buildMesh(world);

    // horizon ring (zoom-3, 8x area) — visual LOD only
    onStatus?.("Streaming horizon LOD ring");
    try {
      const zf = z - 3;
      const cf = lonLatToTile(lon, lat, zf);
      const farSampler = source === "dem" ? await demSampler(zf, cf.x, cf.y) : proceduralSampler(c.x, c.y, 1);
      this.buildFar(world, farSampler, cf.x, cf.y, size * 8, base, source === "dem" ? 1 : 8);
    } catch {
      /* horizon optional */
    }
    this.scatterRocks();
  }

  private carveRoad(rp: RoadPath) {
    const { N, size, heights, roadMask } = this.data;
    const half = rp.road.width / 2, falloff = 14;
    const prof = rp.pts.map((p) => this.heightAt(p.x, p.z));
    for (let pass = 0; pass < 6; pass++) {
      const src = prof.slice();
      for (let i = 0; i < prof.length; i++) {
        let s = 0, n = 0;
        for (let k = -12; k <= 12; k++) {
          const j = Math.min(prof.length - 1, Math.max(0, i + k));
          s += src[j];
          n++;
        }
        prof[i] = s / n;
      }
    }
    const cell = size / N;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    rp.pts.forEach((p) => {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    });
    const R = half + falloff;
    const ix0 = Math.max(0, Math.floor((minX - R + size / 2) / cell)), ix1 = Math.min(N, Math.ceil((maxX + R + size / 2) / cell));
    const iz0 = Math.max(0, Math.floor((minZ - R + size / 2) / cell)), iz1 = Math.min(N, Math.ceil((maxZ + R + size / 2) / cell));
    for (let iz = iz0; iz <= iz1; iz++)
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = -size / 2 + ix * cell, z = -size / 2 + iz * cell;
        let bd = Infinity, bi = 0;
        for (let i = 0; i < rp.pts.length; i += 1) {
          const dx = rp.pts[i].x - x, dz = rp.pts[i].z - z, d = dx * dx + dz * dz;
          if (d < bd) { bd = d; bi = i; }
        }
        const d = Math.sqrt(bd);
        if (d > R) continue;
        const w = d <= half ? 1 : 1 - THREE.MathUtils.smoothstep(d, half, R);
        const k = iz * (N + 1) + ix;
        heights[k] = THREE.MathUtils.lerp(heights[k], prof[bi] - 0.04, w);
        roadMask[k] = Math.max(roadMask[k], 1 - THREE.MathUtils.smoothstep(d, half - 1.5, half + 2));
      }
  }

  private biomeTint(absH: number, slope: number, lat: number, road: number, n: number, out: THREE.Color) {
    const arid = Math.abs(lat) > 12 && Math.abs(lat) < 36;
    const ground = arid ? new THREE.Color(1.0, 0.93, 0.86) : new THREE.Color(0.62, 0.78, 0.45);
    const rock = arid ? new THREE.Color(0.78, 0.55, 0.46) : new THREE.Color(0.62, 0.6, 0.58);
    out.copy(ground).lerp(rock, THREE.MathUtils.smoothstep(slope, 0.35, 0.75));
    if (!arid && absH > 2600) out.lerp(new THREE.Color(1.6, 1.6, 1.7), THREE.MathUtils.smoothstep(absH, 2600, 3000) * (1 - THREE.MathUtils.smoothstep(slope, 0.6, 0.9)));
    out.multiplyScalar(0.88 + n * 0.24);
    if (road > 0) out.lerp(new THREE.Color(0.86, 0.78, 0.7), road * 0.85);
  }

  private buildMesh(world: World) {
    const { N, size, heights, roadMask, baseElevation } = this.data;
    const geo = new THREE.PlaneGeometry(size, size, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setY(i, heights[i]);
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const slope = 1 - nrm.getY(i);
      this.biomeTint(heights[i] / world.heightScale + baseElevation, slope * 2.2, world.location.lat, roadMask[i], fbm(pos.getX(i) * 0.02, pos.getZ(i) * 0.02, 3), c);
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const tex = this.detailTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(size / 9, size / 9);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex, roughness: 0.96, metalness: 0 });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
    this.mesh.name = "terrain";
    this.group.add(this.mesh);
  }

  private buildFar(world: World, sampler: Sampler, cx: number, cy: number, size: number, base: number, procScale: number) {
    const N = 160;
    const geo = new THREE.PlaneGeometry(size, size, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const inner = this.data.size / 2 - 6;
    const col = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const ix = i % (N + 1), iz = Math.floor(i / (N + 1));
      let h = (sampler(cx - 0.5 + (ix / N) * (procScale === 1 ? 1 : 1 / procScale), cy - 0.5 + (iz / N) * (procScale === 1 ? 1 : 1 / procScale)) - base) * world.heightScale;
      const x = pos.getX(i), z = pos.getZ(i);
      if (Math.abs(x) < inner && Math.abs(z) < inner) h -= 25; // hidden under the high-detail tile
      pos.setY(i, h);
      this.biomeTint(h / world.heightScale + base, 0.2, world.location.lat, 0, fbm(x * 0.004, z * 0.004, 3), c);
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const slope = (1 - nrm.getY(i)) * 2.2;
      this.biomeTint(pos.getY(i) / world.heightScale + base, slope, world.location.lat, 0, fbm(pos.getX(i) * 0.004, pos.getZ(i) * 0.004, 3), c);
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const tex = this.detailTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(size / 40, size / 40);
    this.far = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, map: tex, roughness: 1 }));
    this.far.receiveShadow = false;
    this.far.name = "terrain_far";
    this.group.add(this.far);
  }

  private scatterRocks() {
    const variants = 1;
    const geo = new THREE.IcosahedronGeometry(1, 3);
    const p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(p, i);
      const d = 0.75 + fbm(v.x * 1.7 + 3, v.y * 1.7 + v.z * 1.3, 4) * 0.6;
      v.multiplyScalar(d);
      v.y *= 0.65;
      p.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    const tex = this.detailTex.clone();
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.42, 0.28, 0.22), map: tex, roughness: 0.95, flatShading: false });
    const count = 420 * variants;
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3();
    let placed = 0;
    const lim = this.data.size / 2 - 10;
    for (let k = 0; k < count * 3 && placed < count; k++) {
      const x = (hash(k, 1.3) * 2 - 1) * lim, z = (hash(k, 7.1) * 2 - 1) * lim;
      if (this.roadDistance(x, z) < 12) continue;
      if (Math.abs(x) < 40 && Math.abs(z - 30) < 30) continue; // keep the camp clear
      const r = 0.3 + hash(k, 3.3) ** 3 * 3.2;
      t.set(x, this.heightAt(x, z) + r * 0.15, z);
      q.setFromEuler(new THREE.Euler(hash(k, 4) * 0.6, hash(k, 5) * 6.28, hash(k, 6) * 0.6));
      s.set(r * (0.8 + hash(k, 8) * 0.6), r, r * (0.8 + hash(k, 9) * 0.6));
      inst.setMatrixAt(placed++, m.compose(t, q, s));
    }
    inst.count = placed;
    inst.castShadow = inst.receiveShadow = true;
    this.rocks = inst;
    this.group.add(inst);
  }

  roadDistance(x: number, z: number) {
    let best = Infinity;
    for (const rp of this.roads) {
      for (let i = 0; i < rp.pts.length; i += 2) {
        const dx = rp.pts[i].x - x, dz = rp.pts[i].z - z;
        best = Math.min(best, dx * dx + dz * dz);
      }
    }
    return Math.sqrt(best);
  }

  heightAt(x: number, z: number): number {
    if (!this.data) return 0;
    const { N, size, heights } = this.data;
    const gx = THREE.MathUtils.clamp(((x + size / 2) / size) * N, 0, N - 1e-4);
    const gz = THREE.MathUtils.clamp(((z + size / 2) / size) * N, 0, N - 1e-4);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
    const r = N + 1;
    const a = heights[iz * r + ix], b = heights[iz * r + ix + 1], c = heights[(iz + 1) * r + ix], d = heights[(iz + 1) * r + ix + 1];
    // match the triangle split used by PlaneGeometry (a-c-b / c-d-b)
    if (fx + fz <= 1) return a + (b - a) * fx + (c - a) * fz;
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  }

  /** heightfield march for audio occlusion & camera collision */
  segmentBlocked(a: THREE.Vector3, b: THREE.Vector3, steps = 24): boolean {
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
      if (y < this.heightAt(x, z) - 0.3) return true;
    }
    return false;
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    this.group.clear();
  }
}

export type { Vec2 };
