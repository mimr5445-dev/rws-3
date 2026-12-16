import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { Vec3 } from "./types";

export type AssetKind = "character" | "vehicle" | "prop" | "audio";

export interface AssetDef {
  id: string;
  name: string;
  kind: AssetKind;
  url: string;
  /** normalization: character height / vehicle length in meters */
  targetSize?: number;
  builtin: boolean;
  credit?: string;
  /** artist override applied after automatic facing detection (degrees about +Y) */
  yawOffset?: number;
}

export const BUILTIN_ASSETS: AssetDef[] = [
  { id: "soldier", name: "Vanguard Soldier", kind: "character", url: "/assets/models/Soldier.glb", targetSize: 1.8, builtin: true, credit: "Mixamo rig · three.js examples" },
  { id: "michelle", name: "Michelle", kind: "character", url: "/assets/models/Michelle.glb", targetSize: 1.7, builtin: true, credit: "Mixamo · three.js examples" },
  { id: "xbot", name: "X-Bot Mannequin", kind: "character", url: "/assets/models/Xbot.glb", targetSize: 1.8, builtin: true, credit: "Mixamo · three.js examples" },
  { id: "robot", name: "Robot Expressive", kind: "character", url: "/assets/models/RobotExpressive.glb", targetSize: 1.5, builtin: true, credit: "Tomás Laulhé (CC0)", yawOffset: 180 },
  { id: "brainstem", name: "BrainStem Robot", kind: "character", url: "/assets/models/BrainStem.glb", targetSize: 1.9, builtin: true, credit: "Keith Hunter · Khronos samples" },
  { id: "ferrari", name: "Ferrari 458 Italia", kind: "vehicle", url: "/assets/models/ferrari.glb", targetSize: 4.6, builtin: true, credit: "vicent091036 (CC-BY) · Draco compressed" },
  { id: "milktruck", name: "Cesium Milk Truck", kind: "vehicle", url: "/assets/models/CesiumMilkTruck.glb", targetSize: 5.8, builtin: true, credit: "Cesium · Khronos samples" },
];

const dracoLoader = new DRACOLoader().setDecoderPath("/draco/");
const loader = new GLTFLoader().setDRACOLoader(dracoLoader);
const gltfCache = new Map<string, Promise<GLTF>>();

export function loadGLTF(url: string): Promise<GLTF> {
  let p = gltfCache.get(url);
  if (!p) {
    p = loader.loadAsync(url);
    gltfCache.set(url, p);
    p.catch(() => gltfCache.delete(url));
  }
  return p;
}

export function parseGLTF(buffer: ArrayBuffer): Promise<GLTF> {
  return loader.parseAsync(buffer, "");
}

// ---------------------------------------------------------------------------------------------
// Asset analysis ("asset understanding")
// ---------------------------------------------------------------------------------------------

export interface WheelInfo {
  node: string;
  center: Vec3;
  radius: number;
  width: number;
  front: boolean;
  left: boolean;
  axle: boolean;
}

export interface RigSuggestion {
  node: string;
  joint: "wheel" | "steer" | "axle" | "hinge" | "rotor" | "turret" | "slider" | "look" | "jaw";
  pivot: Vec3;
  axis: Vec3;
  confidence: number;
  reason: string;
}

export interface AssetReport {
  triangles: number;
  vertices: number;
  meshes: number;
  materials: number;
  textures: number;
  bones: number;
  skinned: boolean;
  morphTargets: string[];
  animations: { name: string; duration: number; tracks: number }[];
  size: Vec3;
  classification: AssetKind;
  confidence: number;
  humanoid: { rig: "mixamo" | "generic"; mapped: Record<string, string> } | null;
  vehicle: { forward: Vec3; lateral: Vec3; wheels: WheelInfo[]; wheelbase: number; track: number } | null;
  suggestions: RigSuggestion[];
  warnings: string[];
  lodHint: string;
}

const HUMANOID_SLOTS: Record<string, RegExp> = {
  hips: /hips|pelvis/i,
  spine: /spine$|spine0?1?$|torso/i,
  chest: /spine2|chest|upperchest/i,
  neck: /neck/i,
  head: /^(mixamorig)?head$|^head$/i,
  leftUpperArm: /left.?arm$|arm\.l$|l.?upperarm/i,
  rightUpperArm: /right.?arm$|arm\.r$|r.?upperarm/i,
  leftHand: /left.?hand$|hand\.l$/i,
  rightHand: /right.?hand$|hand\.r$/i,
  leftUpLeg: /left.?up.?leg|leg\.l$|l.?thigh/i,
  rightUpLeg: /right.?up.?leg|leg\.r$|r.?thigh/i,
  leftFoot: /left.?foot$|foot\.l$/i,
  rightFoot: /right.?foot$|foot\.r$/i,
};

const v3 = (v: THREE.Vector3): Vec3 => [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)];

export function analyzeObject(root: THREE.Object3D, animations: THREE.AnimationClip[]): AssetReport {
  root.updateMatrixWorld(true);
  let triangles = 0, vertices = 0, meshes = 0, bones = 0, skinned = false;
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const morph = new Set<string>();
  const boneNames: string[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      meshes++;
      const g = m.geometry;
      const vc = g.attributes.position?.count ?? 0;
      vertices += vc;
      triangles += g.index ? g.index.count / 3 : vc / 3;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat) => {
        materials.add(mat);
        Object.values(mat).forEach((val) => {
          if (val && (val as THREE.Texture).isTexture) textures.add(val as THREE.Texture);
        });
      });
      if (m.morphTargetDictionary) Object.keys(m.morphTargetDictionary).forEach((k) => morph.add(k));
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) skinned = true;
    }
    if ((o as THREE.Bone).isBone) {
      bones++;
      boneNames.push(o.name);
    }
  });
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const warnings: string[] = [];
  const suggestions: RigSuggestion[] = [];

  // Humanoid detection
  let humanoid: AssetReport["humanoid"] = null;
  if (bones > 8) {
    const mapped: Record<string, string> = {};
    for (const [slot, re] of Object.entries(HUMANOID_SLOTS)) {
      const hit = boneNames.find((b) => re.test(b.replace(/^mixamorig[:_]?/i, "")) || re.test(b));
      if (hit) mapped[slot] = hit;
    }
    if (Object.keys(mapped).length >= 6) {
      humanoid = { rig: boneNames.some((b) => /mixamorig/i.test(b)) ? "mixamo" : "generic", mapped };
      if (mapped.head) suggestions.push({ node: mapped.head, joint: "look", pivot: [0, 0, 0], axis: [0, 1, 0], confidence: 0.95, reason: "Head bone → procedural look-at layer" });
    }
  }
  const jaw = boneNames.find((b) => /jaw/i.test(b));
  if (jaw) suggestions.push({ node: jaw, joint: "jaw", pivot: [0, 0, 0], axis: [1, 0, 0], confidence: 0.8, reason: "Jaw bone → lip-sync driver" });
  if (morph.size) {
    const m = [...morph].find((k) => /surpris|open|aa|jaw|mouth/i.test(k));
    if (m) suggestions.push({ node: m, joint: "jaw", pivot: [0, 0, 0], axis: [0, 0, 0], confidence: 0.7, reason: `Morph "${m}" → mouth-open viseme for lip-sync` });
  }

  // Mechanism detection: wheels / axles / hinges / rotors
  const wheelRe = /wheel|tire|tyre/i;
  const excludeRe = /steering|spare|wheelhouse|arch/i;
  const wheelNodes: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (!wheelRe.test(o.name) || excludeRe.test(o.name)) return;
    let p = o.parent;
    while (p) {
      if (wheelNodes.includes(p)) return;
      p = p.parent;
    }
    wheelNodes.push(o);
  });
  let vehicle: AssetReport["vehicle"] = null;
  if (wheelNodes.length >= 2) {
    const long = size.x > size.z ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const lat = long.x ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const raw = wheelNodes.map((n) => {
      const b = new THREE.Box3().setFromObject(n);
      const c = b.getCenter(new THREE.Vector3());
      const s = b.getSize(new THREE.Vector3());
      const latExtent = Math.abs(s.dot(lat));
      return { n, c, s, axle: latExtent > size.dot(lat) * 0.5 };
    });
    // front/rear: by name, else by position along the long axis
    const named = raw.map((w) => /(^|[_\s.-])f(l|r)?($|[_\s.-])|front/i.test(w.n.name));
    const namedRear = raw.map((w) => /(^|[_\s.-])r(l|r)($|[_\s.-])|rear|back/i.test(w.n.name));
    const proj = raw.map((w) => w.c.dot(long));
    const mid = (Math.max(...proj) + Math.min(...proj)) / 2;
    let frontSign = 1;
    const fIdx = named.findIndex(Boolean);
    if (fIdx >= 0) frontSign = Math.sign(proj[fIdx] - mid) || 1;
    else if (namedRear.some(Boolean)) frontSign = -Math.sign(proj[namedRear.findIndex(Boolean)] - mid) || 1;
    else frontSign = -1; // glTF convention: vehicles usually face -Z / +X; pick -long by default
    const forward = long.clone().multiplyScalar(frontSign);
    const lateral = new THREE.Vector3(0, 1, 0).cross(forward).normalize(); // points to the vehicle's left
    const wheels: WheelInfo[] = [];
    raw.forEach((w) => {
      const radius = w.s.y / 2;
      const front = Math.sign(w.c.dot(long) - mid) === frontSign;
      if (w.axle) {
        const half = Math.abs(w.s.dot(lat)) / 2 - radius * 0.35;
        [1, -1].forEach((sd) => {
          const c = w.c.clone().addScaledVector(lateral, half * sd);
          wheels.push({ node: w.n.name, center: v3(c), radius, width: radius * 0.7, front, left: sd > 0, axle: true });
        });
        suggestions.push({ node: w.n.name, joint: "axle", pivot: v3(w.c), axis: v3(lateral), confidence: 0.85, reason: "Spans vehicle width → solid axle (spins as one part)" });
      } else {
        const left = w.c.dot(lateral) > 0;
        wheels.push({ node: w.n.name, center: v3(w.c), radius, width: Math.min(w.s.x, w.s.z), front, left, axle: false });
        suggestions.push({ node: w.n.name, joint: "wheel", pivot: v3(w.c), axis: v3(lateral), confidence: 0.92, reason: `Name match + round bbox (r=${radius.toFixed(2)}m)` });
        if (front) suggestions.push({ node: w.n.name, joint: "steer", pivot: v3(w.c), axis: [0, 1, 0], confidence: 0.8, reason: "Front wheel → steering knuckle" });
      }
    });
    const fr = wheels.filter((w) => w.front), rr = wheels.filter((w) => !w.front);
    const avg = (ws: WheelInfo[]) => ws.reduce((a, w) => a + (w.center[0] * forward.x + w.center[2] * forward.z), 0) / Math.max(1, ws.length);
    const wheelbase = Math.abs(avg(fr) - avg(rr));
    const track = Math.abs(Math.max(...wheels.map((w) => w.center[0] * lateral.x + w.center[2] * lateral.z)) - Math.min(...wheels.map((w) => w.center[0] * lateral.x + w.center[2] * lateral.z)));
    vehicle = { forward: v3(forward), lateral: v3(lateral), wheels, wheelbase, track };
    if (wheels.length < 4) warnings.push(`Only ${wheels.length} wheel contact points detected — physics will add a stabilizer.`);
  }
  root.traverse((o) => {
    if (/door/i.test(o.name)) {
      const b = new THREE.Box3().setFromObject(o);
      suggestions.push({ node: o.name, joint: "hinge", pivot: v3(new THREE.Vector3(b.min.x, (b.min.y + b.max.y) / 2, b.max.z)), axis: [0, 1, 0], confidence: 0.6, reason: "Door → vertical hinge at front edge" });
    } else if (/rotor|propell|fan|blade/i.test(o.name)) {
      suggestions.push({ node: o.name, joint: "rotor", pivot: v3(new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3())), axis: [0, 1, 0], confidence: 0.7, reason: "Rotor/propeller → continuous spin" });
    } else if (/turret/i.test(o.name)) {
      suggestions.push({ node: o.name, joint: "turret", pivot: v3(new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3())), axis: [0, 1, 0], confidence: 0.75, reason: "Turret → yaw joint" });
    } else if (/piston|slider|hydraul/i.test(o.name)) {
      suggestions.push({ node: o.name, joint: "slider", pivot: [0, 0, 0], axis: [0, 1, 0], confidence: 0.55, reason: "Linear actuator → prismatic joint" });
    }
  });

  let classification: AssetKind = "prop";
  let confidence = 0.5;
  if (humanoid || (skinned && bones > 10)) {
    classification = "character";
    confidence = humanoid ? 0.95 : 0.7;
  } else if (vehicle && vehicle.wheels.length >= 3) {
    classification = "vehicle";
    confidence = 0.9;
  }
  if (triangles > 500000) warnings.push("Very dense mesh (>500k tris): consider decimated LODs for distant shots.");
  if (!animations.length && classification === "character") warnings.push("No embedded clips: humanoid clip library will be retargeted by bone names.");
  const lodHint = triangles > 150000 ? "Hero asset: full detail < 30 m, shadows off > 120 m" : "Light asset: single LOD sufficient";

  return {
    triangles: Math.round(triangles), vertices, meshes, materials: materials.size, textures: textures.size, bones, skinned,
    morphTargets: [...morph],
    animations: animations.map((a) => ({ name: a.name, duration: +a.duration.toFixed(2), tracks: a.tracks.length })),
    size: v3(size), classification, confidence, humanoid, vehicle, suggestions, warnings, lodHint,
  };
}

// ---------------------------------------------------------------------------------------------
// Instancing
// ---------------------------------------------------------------------------------------------

export interface LoadedAsset {
  def: AssetDef;
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  report: AssetReport;
  /** uniform scale applied to reach targetSize */
  normScale: number;
}

const reportCache = new Map<string, AssetReport>();

export async function instantiateAsset(def: AssetDef): Promise<LoadedAsset> {
  const gltf = await loadGLTF(def.url);
  const scene = SkeletonUtils.clone(gltf.scene);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) m.frustumCulled = false;
    }
  });
  let report = reportCache.get(def.url);
  if (!report) {
    report = analyzeObject(scene, gltf.animations);
    reportCache.set(def.url, report);
  }
  const s = report.size;
  const ref = def.kind === "vehicle" || report.classification === "vehicle" ? Math.max(s[0], s[2]) : s[1];
  const normScale = def.targetSize && ref > 0 ? def.targetSize / ref : 1;
  return { def, scene, animations: gltf.animations, report, normScale };
}

// ---------------------------------------------------------------------------------------------
// Humanoid action vocabulary & shared clip library (retarget-by-name for Mixamo-family rigs)
// ---------------------------------------------------------------------------------------------

export const ACTION_PATTERNS: Record<string, RegExp> = {
  idle: /^idle|idle$|^standing$/i,
  walk: /^walk(ing)?$/i,
  run: /^run(ning)?$/i,
  dance: /dance|samba/i,
  wave: /wave/i,
  agree: /agree|^yes$/i,
  no: /^no$|headshake/i,
  jump: /^jump$/i,
  punch: /punch/i,
  sit: /sitting|^sit$/i,
  sad: /sad/i,
  sneak: /sneak/i,
  thumbsup: /thumb/i,
  death: /death/i,
};

export const LOOPING_ACTIONS = new Set(["idle", "walk", "run", "dance", "sad", "sneak"]);

let libraryPromise: Promise<THREE.AnimationClip[]> | null = null;
/** Mixamo clip library shared by every Mixamo-family character (bone names are identical). */
export function humanoidClipLibrary(): Promise<THREE.AnimationClip[]> {
  if (!libraryPromise) {
    libraryPromise = Promise.all(["soldier", "xbot", "michelle"].map((id) => loadGLTF(BUILTIN_ASSETS.find((a) => a.id === id)!.url)))
      .then((gs) => gs.flatMap((g) => g.animations.filter((a) => !/tpose/i.test(a.name))));
  }
  return libraryPromise;
}

export function findActionClip(clips: THREE.AnimationClip[], action: string): THREE.AnimationClip | undefined {
  const re = ACTION_PATTERNS[action];
  return re ? clips.find((c) => re.test(c.name)) : undefined;
}
