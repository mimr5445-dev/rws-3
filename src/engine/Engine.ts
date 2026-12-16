import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { Water } from "three/examples/jsm/objects/Water.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Entity, Project, Vec3 } from "./types";
import { BUILTIN_ASSETS, instantiateAsset, humanoidClipLibrary, findActionClip, type AssetDef, type LoadedAsset, ACTION_PATTERNS } from "./assets";
import { Terrain } from "./terrain";
import { bake, buildVehicleRig, initPhysics, propLayout, sampleFrames, sampleScalar, type BakeResult, type VehicleRig } from "./physics";
import { VFXSystem } from "./vfx";
import { AudioSystem } from "./audio";
import { evalCamera, blendPose, type TargetPose, type CamPose } from "./cameras";
import { evalCharacter, evalEnv, activeShot, solarPosition, tracksFor, vfxTime, DEG } from "./evaluate";
import { Globe } from "./globe";
import { noise2 } from "./terrain";

export interface EngineEvent {
  type: string;
  t: number;
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
}
export interface EngineStats {
  fps: number;
  frameMs: number;
  cpu: Record<string, number>;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  particles: number;
  bodies: number;
  bakeMs: number;
  pixelRatio: number;
  lod: { full: number; reduced: number; culled: number };
  terrain: string;
}
export interface EngineCallbacks {
  onTime?: (t: number, playing: boolean) => void;
  onStats?: (s: EngineStats) => void;
  onEvent?: (e: EngineEvent) => void;
  onStatus?: (s: string, busy: boolean) => void;
  onSelect?: (id: string | null) => void;
  onEntityEdit?: (id: string, patch: Partial<Entity>, shiftPath?: [number, number]) => void;
  onGlobePick?: (lat: number, lon: number) => void;
  onBake?: (b: BakeResult) => void;
  onRecordingDone?: (url: string) => void;
}

type Listener = (e: EngineEvent) => void;
class EventBus {
  private map = new Map<string, Listener[]>();
  on(type: string, fn: Listener) {
    this.map.set(type, [...(this.map.get(type) || []), fn]);
  }
  emit(e: EngineEvent) {
    (this.map.get(e.type) || []).forEach((f) => f(e));
    (this.map.get("*") || []).forEach((f) => f(e));
  }
}

interface BaseInst { e: Entity; root: THREE.Group; sig: string }
interface CharInst extends BaseInst {
  kind: "character";
  asset: LoadedAsset;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  head?: THREE.Object3D;
  morphs: THREE.Mesh[];
  height: number;
  phase: Map<string, number>;
  frame: number;
}
interface VehInst extends BaseInst {
  kind: "vehicle";
  rig: VehicleRig;
  wheels: { pivot: THREE.Object3D; baseQ: THREE.Quaternion; baseY: number; idx: number[]; front: boolean; axisL: THREE.Vector3; axisU: THREE.Vector3 }[];
}
interface PropInst extends BaseInst { kind: "prop"; meshes: THREE.Mesh[] }
interface MiscInst extends BaseInst { kind: "camera" | "emitter" | "light"; light?: THREE.PointLight }
type Inst = CharInst | VehInst | PropInst | MiscInst;

const UP = new THREE.Vector3(0, 1, 0);

export class Engine {
  renderer!: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  editorCam = new THREE.PerspectiveCamera(50, 1, 0.3, 14000);
  shotCam = new THREE.PerspectiveCamera(50, 1, 0.3, 14000);
  orbit!: OrbitControls;
  gizmo!: TransformControls;
  composer!: EffectComposer;
  private renderPass!: RenderPass;
  private bloom!: UnrealBloomPass;
  private sky = new Sky();
  private envSky = new Sky();
  private envScene = new THREE.Scene();
  private pmrem!: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envKey = "";
  private envTimer = 0;
  private sun = new THREE.DirectionalLight(0xffffff, 3);
  private hemi = new THREE.HemisphereLight(0xbfd8ff, 0x8a6a50, 0.6);
  private flash = new THREE.PointLight(0xffa050, 0, 140, 1.6);
  private water: Water | null = null;
  private selBox = new THREE.BoxHelper(new THREE.Object3D(), 0xf59e0b);
  terrain = new Terrain();
  vfx = new VFXSystem();
  audio = new AudioSystem();
  globe = new Globe();
  bus = new EventBus();
  cb: EngineCallbacks = {};

  project!: Project;
  assets = new Map<string, AssetDef>(BUILTIN_ASSETS.map((a) => [a.id, a]));
  private inst = new Map<string, Inst>();
  rigs = new Map<string, VehicleRig>();
  bakeResult: BakeResult | null = null;
  time = 0;
  playing = false;
  rate = 1;
  loop = true;
  viewMode: "director" | "editor" = "director";
  mode: "scene" | "globe" = "scene";
  previewCam: string | null = null;
  selected: string | null = null;
  quality = 1;
  private container!: HTMLElement;
  private raf = 0;
  private last = 0;
  private worldSig = "";
  private bakeSig = "";
  private bakeTimer: ReturnType<typeof setTimeout> | null = null;
  private applying: Promise<void> = Promise.resolve();
  private pending: Project | null = null;
  private recorder: MediaRecorder | null = null;
  private statAcc = { frames: 0, ms: 0, t: 0, cpu: {} as Record<string, number> };
  private lastStats: EngineStats | null = null;
  private lod = { full: 0, reduced: 0, culled: 0 };
  private disposed = false;
  private dragging = false;
  private camTarget = new THREE.Vector3();
  private sunDir = new THREE.Vector3(0, 1, 0);

  async init(container: HTMLElement) {
    this.container = container;
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
    r.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = false;
    container.appendChild(r.domElement);
    r.domElement.style.display = "block";
    this.renderer = r;
    this.pmrem = new THREE.PMREMGenerator(r);

    this.sky.scale.setScalar(6000);
    this.scene.add(this.sky);
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -70;
    sc.right = sc.top = 70;
    sc.near = 1;
    sc.far = 600;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target, this.hemi, this.flash);
    this.scene.add(this.terrain.group, this.vfx.group);
    this.selBox.visible = false;
    this.scene.add(this.selBox);
    this.scene.fog = new THREE.FogExp2(0xc8a888, 0.001);

    this.editorCam.position.set(-30, 25, 70);
    this.orbit = new OrbitControls(this.editorCam, r.domElement);
    this.orbit.target.set(10, 0, 20);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.gizmo = new TransformControls(this.editorCam, r.domElement);
    this.gizmo.addEventListener("dragging-changed", (ev) => {
      this.orbit.enabled = !ev.value;
      this.dragging = !!ev.value;
      if (!ev.value) this.commitGizmo();
    });
    this.scene.add(this.gizmo.getHelper());

    this.composer = new EffectComposer(r);
    this.renderPass = new RenderPass(this.scene, this.shotCam);
    // threshold is in linear HDR (pre-tonemap): sunlit surfaces reach ~2.5, fire/explosion sprites 3–6
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.5, 0.5, 3.0);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.bindPointer();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.wireEvents();
    await initPhysics();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loopFn);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.audio.flush();
    this.audio.ctx?.close();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize() {
    const w = this.container.clientWidth, h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    for (const c of [this.editorCam, this.shotCam, this.globe.camera]) {
      c.aspect = w / h;
      c.updateProjectionMatrix();
    }
  }

  private status(s: string, busy = true) {
    this.cb.onStatus?.(s, busy);
  }

  // ------------------------------------------------------------------ event bus wiring
  private wireEvents() {
    this.bus.on("vfx.explosion", (e) => this.audio.explosion(new THREE.Vector3(...(e.data.pos as Vec3)), e.data.power, this.activeCamera().position));
    this.bus.on("physics.impact", (e) => this.audio.impact(e.data.pos, e.data.strength));
    this.bus.on("character.footstep", (e) => this.audio.footstep(new THREE.Vector3(...(e.data.pos as Vec3)), e.data.loud));
    this.bus.on("dialogue.say", (e) => { if (Math.abs(this.rate - 1) < 0.05) this.audio.speak(e.data.text, e.data.duration, e.data.pitch); });
    this.bus.on("*", (e) => this.cb.onEvent?.(e));
  }

  private fireEvents(a: number, b: number) {
    const p = this.project;
    const res = this.bakeResult?.resolved;
    for (const tr of p.tracks) {
      if (tr.muted) continue;
      for (const c of tr.clips) {
        let t = c.start;
        if (tr.type === "vfx") t = c.params.linkTo && res?.[c.params.linkTo] !== undefined ? res[c.params.linkTo] + Number(c.params.linkOffset || 0.1) : vfxTime(c, res);
        if (t > a && t <= b) {
          const name = p.entities.find((x) => x.id === tr.targetId)?.name ?? tr.name;
          const data: Record<string, unknown> = { ...c.params, duration: c.duration, targetId: tr.targetId, clipId: c.id };
          if (c.kind === "explosion") {
            const pos = c.params.position as Vec3;
            data.pos = [pos[0], this.terrain.heightAt(pos[0], pos[2]) + 1, pos[2]];
            data.power = Number(c.params.power || 1);
          }
          this.bus.emit({ type: `${tr.type}.${c.kind}`, t, label: `${name} · ${c.kind}${c.params.text ? ` “${c.params.text}”` : ""}`, data });
        }
      }
    }
    for (const im of this.bakeResult?.impacts ?? []) if (im.t > a && im.t <= b) this.bus.emit({ type: "physics.impact", t: im.t, label: `impact ${im.entityId} (${(im.strength * 100).toFixed(0)}%)`, data: im });
  }

  // ------------------------------------------------------------------ project application
  registerAssets(defs: AssetDef[]) {
    defs.forEach((d) => this.assets.set(d.id, d));
  }

  setProject(p: Project) {
    this.pending = p;
    this.applying = this.applying.then(async () => {
      if (!this.pending || this.disposed) return;
      const next = this.pending;
      this.pending = null;
      try {
        await this.apply(next);
      } catch (err) {
        console.error(err);
        this.status(`Error: ${(err as Error).message}`, false);
      }
    });
    return this.applying;
  }

  private async apply(p: Project) {
    this.project = p;
    const w = p.world;
    const worldSig = JSON.stringify([w.location.lat, w.location.lon, w.zoom, w.heightScale, w.roads]);
    let force = false;
    if (worldSig !== this.worldSig) {
      this.worldSig = worldSig;
      this.status("Building terrain from elevation data…");
      const t = new Terrain();
      await t.build(w, (s) => this.status(s));
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
      this.terrain = t;
      this.scene.add(t.group);
      force = true;
    }
    this.updateWater();
    this.globe.setMarkers(w);
    await this.syncInstances(p);
    const bakeSig = JSON.stringify([p.duration, p.entities.filter((e) => e.kind !== "camera" && e.kind !== "light"), p.tracks.filter((t) => t.type === "vehicle" || t.type === "animation" || t.type === "vfx"), worldSig]);
    if (force || bakeSig !== this.bakeSig || !this.bakeResult) {
      this.bakeSig = bakeSig;
      this.scheduleBake(force ? 0 : 250);
    } else this.status("Ready", false);
  }

  private updateWater() {
    const sl = this.project.world.seaLevel;
    if (sl === null || sl === undefined) {
      if (this.water) {
        this.scene.remove(this.water);
        this.water = null;
      }
      return;
    }
    if (!this.water) {
      const tex = new THREE.TextureLoader().load("/assets/textures/waternormals.jpg", (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; });
      this.water = new Water(new THREE.PlaneGeometry(20000, 20000), { textureWidth: 512, textureHeight: 512, waterNormals: tex, sunDirection: new THREE.Vector3(0, 1, 0), sunColor: 0xffffff, waterColor: 0x0b3b4a, distortionScale: 3.2, fog: true });
      this.water.rotation.x = -Math.PI / 2;
      this.scene.add(this.water);
    }
    this.water.position.y = (sl - this.terrain.data.baseElevation) * this.project.world.heightScale;
  }

  scheduleBake(delay = 250) {
    if (this.bakeTimer) clearTimeout(this.bakeTimer);
    this.bakeTimer = setTimeout(() => this.runBake(), delay);
  }

  private runBake() {
    if (!this.project || !this.terrain.data) return;
    this.status("Baking physics simulation…");
    setTimeout(() => {
      try {
        this.bakeResult = bake({ project: this.project, terrain: this.terrain, rigs: this.rigs });
        this.vfx.compile(this.project, this.bakeResult, this.terrain, this.rigs, this.quality);
        this.cb.onBake?.(this.bakeResult);
        this.status(`Ready · baked ${this.bakeResult.steps} steps × ${this.bakeResult.bodyCount} bodies in ${this.bakeResult.ms.toFixed(0)} ms`, false);
      } catch (err) {
        console.error(err);
        this.status(`Bake failed: ${(err as Error).message}`, false);
      }
    }, 16);
  }

  private sigOf(e: Entity) {
    return JSON.stringify([e.kind, e.assetId, e.scale, e.kind === "prop" ? e.props : e.kind === "vehicle" ? e.props.color : e.kind === "emitter" ? e.props.type : e.kind === "light" ? e.props : 0]);
  }

  private async syncInstances(p: Project) {
    const ids = new Set(p.entities.map((e) => e.id));
    for (const [id, ins] of this.inst) {
      const e = p.entities.find((x) => x.id === id);
      if (!ids.has(id) || !e || this.sigOf(e) !== ins.sig) {
        this.scene.remove(ins.root);
        this.inst.delete(id);
        this.rigs.delete(id);
        if (this.selected === id) this.select(null);
      } else ins.e = e;
    }
    const jobs = p.entities.filter((e) => !this.inst.has(e.id)).map((e) => this.createInstance(e).catch((err) => console.error("instance", e.id, err)));
    if (jobs.length) this.status(`Loading ${jobs.length} assets…`);
    await Promise.all(jobs);
  }

  private async createInstance(e: Entity) {
    const root = new THREE.Group();
    root.userData.entityId = e.id;
    const sig = this.sigOf(e);
    if (e.kind === "character" || e.kind === "vehicle") {
      const def = this.assets.get(e.assetId || "");
      if (!def) throw new Error(`asset ${e.assetId} missing`);
      const asset = await instantiateAsset(def);
      const model = asset.scene;
      if (e.kind === "character") {
        model.scale.setScalar(asset.normScale * e.scale);
        // auto-facing: derive the rig's forward from its hip bones (forward = left × up) and align it to +Z
        const map = asset.report.humanoid?.mapped;
        if (map?.leftUpLeg && map?.rightUpLeg) {
          model.updateMatrixWorld(true);
          let lb: THREE.Object3D | undefined, rb: THREE.Object3D | undefined;
          model.traverse((o) => { if ((o as THREE.Bone).isBone) { if (o.name === map.leftUpLeg) lb = lb ?? o; if (o.name === map.rightUpLeg) rb = rb ?? o; } });
          if (lb && rb) {
            const lat = lb.getWorldPosition(new THREE.Vector3()).sub(rb.getWorldPosition(new THREE.Vector3())).setY(0);
            if (lat.lengthSq() > 1e-8) {
              const fwd = lat.normalize().cross(UP).normalize();
              model.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(fwd, new THREE.Vector3(0, 0, 1)));
            }
          }
        }
        if (def.yawOffset) model.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, def.yawOffset * DEG));
        root.add(model);
        const mixer = new THREE.AnimationMixer(model);
        let clips = asset.animations;
        if (asset.report.humanoid?.rig === "mixamo") {
          const lib = await humanoidClipLibrary();
          const extra = Object.keys(ACTION_PATTERNS).filter((a) => !findActionClip(clips, a)).map((a) => findActionClip(lib, a)).filter(Boolean) as THREE.AnimationClip[];
          clips = [...clips, ...extra.map((c) => { const k = c.clone(); k.tracks = k.tracks.filter((t) => t.name.endsWith(".quaternion")); return k; })];
        }
        const actions = new Map<string, THREE.AnimationAction>();
        for (const a of Object.keys(ACTION_PATTERNS)) {
          const c = findActionClip(clips, a);
          if (!c) continue;
          const act = mixer.clipAction(c);
          act.play();
          act.setEffectiveWeight(0);
          actions.set(a, act);
        }
        let head: THREE.Object3D | undefined;
        const hn = asset.report.humanoid?.mapped.head;
        model.traverse((o) => { if ((o as THREE.Bone).isBone && (o.name === hn || (!hn && /head$/i.test(o.name)))) head = head ?? o; });
        const morphs: THREE.Mesh[] = [];
        model.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.morphTargetDictionary) morphs.push(m); });
        this.inst.set(e.id, { kind: "character", e, root, sig, asset, mixer, actions, head, morphs, height: (def.targetSize || 1.8) * e.scale, phase: new Map(), frame: 0 });
      } else {
        const rig = buildVehicleRig(asset.report, asset.normScale * e.scale);
        if (!rig) throw new Error("no wheels detected");
        this.rigs.set(e.id, rig);
        const visual = new THREE.Group();
        visual.quaternion.copy(rig.modelToPhys);
        visual.scale.setScalar(rig.scale);
        visual.add(model);
        root.add(visual);
        this.dressVehicle(model, e, asset);
        model.updateMatrixWorld(true);
        const lateral = new THREE.Vector3(...asset.report.vehicle!.lateral);
        const wheels: VehInst["wheels"] = [];
        const byNode = new Map<string, number[]>();
        rig.wheels.forEach((w, i) => byNode.set(w.node, [...(byNode.get(w.node) || []), i]));
        for (const [name, idx] of byNode) {
          const node = model.getObjectByName(name);
          if (!node || !node.parent) continue;
          const parent = node.parent;
          const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
          const pivot = new THREE.Group();
          parent.add(pivot);
          pivot.position.copy(parent.worldToLocal(c.clone()));
          pivot.updateMatrixWorld(true);
          pivot.attach(node);
          const pq = parent.getWorldQuaternion(new THREE.Quaternion()).invert();
          wheels.push({ pivot, baseQ: pivot.quaternion.clone(), baseY: pivot.position.y, idx, front: rig.wheels[idx[0]].front && !rig.wheels[idx[0]].axle, axisL: lateral.clone().applyQuaternion(pq).normalize(), axisU: UP.clone().applyQuaternion(pq).normalize() });
        }
        this.inst.set(e.id, { kind: "vehicle", e, root, sig, rig, wheels });
      }
    } else if (e.kind === "prop") {
      const meshes: THREE.Mesh[] = [];
      const crateTex = new THREE.TextureLoader().load("/assets/textures/crate.jpg");
      crateTex.colorSpace = THREE.SRGBColorSpace;
      const crateMat = new THREE.MeshStandardMaterial({ map: crateTex, roughness: 0.85 });
      const barrelMat = new THREE.MeshStandardMaterial({ color: 0x8c1d12, roughness: 0.45, metalness: 0.6 });
      for (const it of propLayout(e)) {
        const g = it.shape === "box" ? new THREE.BoxGeometry(it.half[0] * 2, it.half[1] * 2, it.half[2] * 2) : new THREE.CylinderGeometry(it.half[0], it.half[0], it.half[1] * 2, 24);
        const m = new THREE.Mesh(g, it.shape === "box" ? crateMat : barrelMat);
        m.castShadow = m.receiveShadow = true;
        m.userData.entityId = e.id;
        meshes.push(m);
        this.scene.add(m);
      }
      this.inst.set(e.id, { kind: "prop", e, root, sig, meshes });
      root.userData.meshes = meshes;
    } else {
      let light: THREE.PointLight | undefined;
      if (e.kind === "light") {
        light = new THREE.PointLight(new THREE.Color(e.props.color || "#ffffff"), Number(e.props.intensity || 20), Number(e.props.distance || 30), 2);
        root.add(light);
      }
      if (e.kind === "emitter" && e.props.type === "fire") {
        const stoneMat = new THREE.MeshStandardMaterial({ color: 0x5a4a40, roughness: 1 });
        for (let i = 0; i < 9; i++) {
          const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.18, 0), stoneMat);
          const a = (i / 9) * Math.PI * 2;
          s.position.set(Math.cos(a) * 0.65, 0.08, Math.sin(a) * 0.65);
          s.castShadow = true;
          root.add(s);
        }
        const logMat = new THREE.MeshStandardMaterial({ color: 0x2b1a10, roughness: 0.9, emissive: 0x3a1000, emissiveIntensity: 0.6 });
        for (let i = 0; i < 4; i++) {
          const l = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.9, 8), logMat);
          l.rotation.set(Math.PI / 2.6, (i / 4) * Math.PI * 2, 0);
          l.position.y = 0.18;
          root.add(l);
        }
      }
      const helper = new THREE.Group();
      helper.name = "editorHelper";
      if (e.kind === "camera") {
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.7), new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true }));
        const lens = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.5, 4, 1, true), new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true }));
        lens.rotation.x = Math.PI / 2;
        lens.position.z = -0.55;
        helper.add(body, lens);
      } else {
        helper.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.3), new THREE.MeshBasicMaterial({ color: e.kind === "light" ? 0xffd27a : 0xff6b6b, wireframe: true })));
        helper.position.y = 1.5;
      }
      root.add(helper);
      this.inst.set(e.id, { kind: e.kind as MiscInst["kind"], e, root, sig, light });
    }
    if (e.kind !== "prop") this.scene.add(root);
  }

  private dressVehicle(model: THREE.Object3D, e: Entity, asset: LoadedAsset) {
    const paint = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(e.props.color || "#a3121b"), metalness: 0.9, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.03 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.35 });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x111418, metalness: 0.2, roughness: 0.02, transparent: true, opacity: 0.45 });
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (/^body$|paint/i.test(m.name)) m.material = paint;
      else if (/glass|window|windshield/i.test(m.name)) m.material = glass;
      else if (/^rim_|^trim$/i.test(m.name)) m.material = chrome;
    });
    if (asset.def.id === "ferrari" || asset.report.size) {
      const ao = new THREE.TextureLoader().load("/assets/textures/ferrari_ao.png");
      const s = asset.report.size;
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(s[0] * 1.12, s[2] * 1.12), new THREE.MeshBasicMaterial({ map: ao, blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, premultipliedAlpha: true, depthWrite: false }));
      plane.rotation.x = -Math.PI / 2;
      if (s[0] > s[2]) plane.rotation.z = Math.PI / 2, plane.scale.set(s[2] / s[0], s[0] / s[2], 1);
      plane.position.y = 0.02;
      plane.renderOrder = 2;
      model.add(plane);
    }
  }

  // ------------------------------------------------------------------ transport
  play() {
    if (this.time >= this.project.duration - 0.01) this.seek(0);
    this.playing = true;
    this.audio.start().catch(() => undefined);
    this.audio.flush();
  }
  pause() {
    this.playing = false;
    this.audio.flush();
  }
  seek(t: number) {
    this.time = THREE.MathUtils.clamp(t, 0, this.project?.duration ?? 0);
    this.audio.flush();
    this.cb.onTime?.(this.time, this.playing);
  }
  setRate(r: number) {
    this.rate = r;
    this.audio.flush();
  }

  // ------------------------------------------------------------------ evaluation helpers
  targetPose = (id: string | undefined, t: number): TargetPose | null => {
    if (!id) return null;
    const ins = this.inst.get(id);
    const e = this.project.entities.find((x) => x.id === id);
    if (!e) return null;
    if (e.kind === "vehicle" && this.bakeResult?.vehicles.get(id)) {
      const pos = new THREE.Vector3(), q = new THREE.Quaternion();
      sampleFrames(this.bakeResult.vehicles.get(id)!.frames, this.bakeResult.dt, t, pos, q);
      const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(q).setY(0).normalize();
      return { pos, fwd, height: 1.25 };
    }
    if (e.kind === "character") {
      const s = evalCharacter(this.project, e, t);
      return { pos: new THREE.Vector3(s.x, this.terrain.heightAt(s.x, s.z), s.z), fwd: new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw)), height: ins?.kind === "character" ? ins.height : 1.8 };
    }
    if (e.kind === "prop" && this.bakeResult) {
      const b = this.bakeResult.bodies.find((x) => x.entityId === id);
      if (b) {
        const pos = new THREE.Vector3(), q = new THREE.Quaternion();
        sampleFrames(b.frames, this.bakeResult.dt, Math.min(t, 0.01), pos, q);
        return { pos, fwd: new THREE.Vector3(0, 0, 1), height: 1.5 };
      }
    }
    return { pos: new THREE.Vector3(e.position[0], this.terrain.heightAt(e.position[0], e.position[2]) + e.position[1], e.position[2]), fwd: new THREE.Vector3(Math.sin(e.yaw * DEG), 0, Math.cos(e.yaw * DEG)), height: 1.5 };
  };

  private shakeAt = (t: number, pos: THREE.Vector3) => {
    let s = 0;
    for (const f of this.vfx.flashes) {
      const a = t - f.t;
      if (a < 0 || a > 3) continue;
      s += f.power * 1.4 * Math.exp(-a * 2.6) * Math.min(1, 35 / Math.max(1, pos.distanceTo(f.pos)));
    }
    return s;
  };

  cameraPose(id: string, t: number): CamPose | null {
    const e = this.project.entities.find((x) => x.id === id && x.kind === "camera");
    if (!e) return null;
    return evalCamera(e, t, { target: this.targetPose, ground: (x, z) => this.terrain.heightAt(x, z), shake: this.shakeAt });
  }

  activeCamera(): THREE.PerspectiveCamera {
    return this.viewMode === "editor" ? this.editorCam : this.shotCam;
  }

  private updateShotCamera(t: number) {
    let pose: CamPose | null = null;
    if (this.previewCam) pose = this.cameraPose(this.previewCam, t);
    else {
      const s = activeShot(this.project, t);
      if (s) {
        pose = this.cameraPose(String(s.clip.params.cameraId), t);
        if (pose && s.prev && s.w < 1) {
          const pp = this.cameraPose(String(s.prev.params.cameraId), t);
          if (pp) pose = blendPose(pp, pose, s.w);
        }
      }
    }
    if (!pose) {
      pose = { pos: this.editorCam.position.clone(), quat: this.editorCam.quaternion.clone(), fov: 50 };
    }
    this.shotCam.position.copy(pose.pos);
    this.shotCam.quaternion.copy(pose.quat);
    if (this.shotCam.fov !== pose.fov) {
      this.shotCam.fov = pose.fov;
      this.shotCam.updateProjectionMatrix();
    }
  }

  // ------------------------------------------------------------------ per-frame evaluation
  private evaluate(t: number, cam: THREE.PerspectiveCamera, prevT: number) {
    const p = this.project;
    const b = this.bakeResult;
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    this.lod = { full: 0, reduced: 0, culled: 0 };
    const recording = !!this.recorder;
    for (const ins of this.inst.values()) {
      if (this.dragging && this.selected === ins.e.id) continue;
      const e = ins.e;
      if (ins.kind === "character") {
        const s = evalCharacter(p, e, t);
        const gy = this.terrain.heightAt(s.x, s.z) + e.position[1];
        ins.root.position.set(s.x, gy, s.z);
        ins.root.rotation.y = s.yaw;
        const dist = cam.position.distanceTo(ins.root.position);
        const visible = frustum.intersectsSphere(new THREE.Sphere(ins.root.position.clone().setY(gy + ins.height / 2), ins.height));
        ins.frame++;
        const reduced = dist > 70 && !recording;
        if (!visible && !recording && this.playing) { this.lod.culled++; continue; }
        if (reduced && ins.frame % 3 !== 0 && this.playing) { this.lod.reduced++; continue; }
        if (reduced) this.lod.reduced++;
        else this.lod.full++;
        ins.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = dist < 120; });
        this.animateCharacter(ins, s, t, prevT, cam);
      } else if (ins.kind === "vehicle" && b) {
        const vt = b.vehicles.get(e.id);
        if (!vt) continue;
        sampleFrames(vt.frames, b.dt, t, ins.root.position, ins.root.quaternion);
        const steer = sampleScalar(vt.steer, b.dt, t);
        for (const w of ins.wheels) {
          const i = w.idx[0];
          const spin = sampleScalar(vt.spin, b.dt, t, vt.nW, i);
          const susp = sampleScalar(vt.susp, b.dt, t, vt.nW, i);
          const q = new THREE.Quaternion();
          if (w.front) q.setFromAxisAngle(w.axisU, steer);
          q.multiply(new THREE.Quaternion().setFromAxisAngle(w.axisL, spin)).multiply(w.baseQ);
          w.pivot.quaternion.copy(q);
          w.pivot.position.y = w.baseY + (ins.rig.rest - susp) / ins.rig.scale;
        }
      } else if (ins.kind === "prop") {
        const bodies = b?.bodies.filter((x) => x.entityId === e.id) ?? [];
        if (bodies.length === ins.meshes.length) {
          bodies.forEach((bd, i) => sampleFrames(bd.frames, b!.dt, t, ins.meshes[i].position, ins.meshes[i].quaternion));
        } else {
          const q = new THREE.Quaternion().setFromAxisAngle(UP, e.yaw * DEG);
          const g = this.terrain.heightAt(e.position[0], e.position[2]);
          propLayout(e).forEach((it, i) => {
            const lp = new THREE.Vector3(...it.local).applyQuaternion(q);
            ins.meshes[i]?.position.set(e.position[0] + lp.x, g + lp.y, e.position[2] + lp.z);
            ins.meshes[i]?.quaternion.copy(q);
          });
        }
      } else if (ins.kind !== "vehicle") {
        ins.root.position.set(e.position[0], this.terrain.heightAt(e.position[0], e.position[2]) + e.position[1], e.position[2]);
        ins.root.rotation.y = e.yaw * DEG;
        const helper = ins.root.getObjectByName("editorHelper");
        if (helper) helper.visible = this.viewMode === "editor" && !recording;
        if (ins.kind === "camera") {
          const pose = this.cameraPose(e.id, t);
          if (pose) {
            ins.root.position.copy(pose.pos);
            ins.root.quaternion.copy(pose.quat);
          }
        }
        if (ins.light) ins.light.intensity = Number(e.props.intensity || 20) * (1 + Number(e.props.flicker || 0) * (noise2(t * 9, 3.3) - 0.5));
      }
    }
    const fl = this.vfx.flashAt(t);
    this.flash.intensity = fl ? fl.i : 0;
    if (fl) this.flash.position.copy(fl.pos);
  }

  private animateCharacter(ins: CharInst, s: ReturnType<typeof evalCharacter>, t: number, prevT: number, cam: THREE.Camera) {
    ins.actions.forEach((a) => a.setEffectiveWeight(0));
    const scale = ins.height / 1.8;
    for (const L of s.layers) {
      const act = ins.actions.get(L.action) ?? ins.actions.get("idle");
      if (!act) continue;
      const dur = act.getClip().duration || 1;
      const natural = L.action === "run" ? 3.9 * scale : L.action === "walk" ? 1.35 * scale : 0;
      const ts = natural > 0 && L.speed > 0 ? THREE.MathUtils.clamp(L.speed / natural, 0.5, 2.2) : 1;
      let lt = L.time * ts;
      lt = L.loop ? lt % dur : Math.min(lt, dur - 1e-3);
      act.time = lt;
      act.setEffectiveWeight(act.getEffectiveWeight() + L.weight);
      act.setLoop(L.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      act.clampWhenFinished = true;
      // footstep events from gait phase (two contacts per cycle)
      if ((L.action === "walk" || L.action === "run") && L.weight > 0.5 && this.playing && t > prevT) {
        const ph = lt / dur;
        const last = ins.phase.get(L.action) ?? ph;
        const crossed = (a: number, b2: number, x: number) => (a < x && b2 >= x) || (b2 < a && (x > a || x <= b2));
        if (crossed(last, ph, 0.02) || crossed(last, ph, 0.52)) {
          const pos = ins.root.position;
          this.bus.emit({ type: "character.footstep", t, label: `${ins.e.name} footstep`, data: { pos: [pos.x, pos.y, pos.z], loud: L.action === "run" ? 0.2 : 0.1 } });
        }
        ins.phase.set(L.action, ph);
      }
    }
    ins.mixer.update(0);
    // procedural look-at layer
    const look = ins.e.props.lookAt;
    if (ins.head && look && look !== "none") {
      ins.root.updateMatrixWorld(true);
      let target: THREE.Vector3 | null = null;
      if (look === "camera") target = cam.position.clone();
      else {
        const tp = this.targetPose(look, t);
        if (tp) target = tp.pos.clone().add(new THREE.Vector3(0, tp.height * 0.6, 0));
      }
      if (target) {
        const hp = ins.head.getWorldPosition(new THREE.Vector3());
        const fwd = new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw));
        const dir = target.sub(hp).normalize();
        const ang = fwd.angleTo(dir);
        if (ang < 1.9) {
          const lim = Math.min(1, 0.95 / Math.max(ang, 1e-3));
          const dq = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(fwd, dir), lim * 0.85);
          const hw = ins.head.getWorldQuaternion(new THREE.Quaternion());
          const pw = ins.head.parent!.getWorldQuaternion(new THREE.Quaternion());
          ins.head.quaternion.copy(pw.invert().multiply(dq.multiply(hw)));
        }
      }
    }
    // facial: expressions + lip sync
    const sp = s.speech;
    for (const m of ins.morphs) {
      const dict = m.morphTargetDictionary!, inf = m.morphTargetInfluences!;
      for (const k of Object.keys(dict)) inf[dict[k]] = 0;
      if (sp) {
        if (sp.expression && dict[sp.expression] !== undefined) inf[dict[sp.expression]] = 0.35;
        const mouth = Object.keys(dict).find((k) => /surpris|open|jaw|mouth|aa/i.test(k));
        if (mouth) inf[dict[mouth]] = Math.max(inf[dict[mouth]], sp.open * 0.9);
      }
    }
    if (sp && ins.head && !ins.morphs.length) ins.head.rotateX(-sp.open * 0.1);
  }

  private updateEnvironment(t: number, focus: THREE.Vector3) {
    const env = evalEnv(this.project, t);
    const w = this.project.world;
    const { elevation, azimuth } = solarPosition(w.location.lat, w.date, env.timeOfDay);
    const dir = new THREE.Vector3(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), -Math.cos(azimuth) * Math.cos(elevation));
    this.sunDir.copy(dir);
    for (const s of [this.sky, this.envSky]) {
      const u = s.material.uniforms;
      u.sunPosition.value.copy(dir);
      u.turbidity.value = 2 + env.dust * 9;
      u.rayleigh.value = 1.2 + env.dust * 1.5 + env.rain * 2;
      u.mieCoefficient.value = 0.004 + env.dust * 0.018;
      u.mieDirectionalG.value = 0.82;
    }
    const sinEl = Math.sin(elevation);
    const day = THREE.MathUtils.smoothstep(sinEl, -0.08, 0.3);
    const warm = new THREE.Color(1, 0.62, 0.36), white = new THREE.Color(1, 0.96, 0.9);
    this.sun.color.copy(warm).lerp(white, THREE.MathUtils.smoothstep(sinEl, 0.05, 0.5));
    this.sun.intensity = 3.4 * day * (1 - env.rain * 0.7) * (1 - env.dust * 0.35);
    this.hemi.intensity = 0.25 + day * 0.55;
    this.sun.position.copy(focus).addScaledVector(dir, 250);
    this.sun.target.position.copy(focus);
    const fogC = new THREE.Color(0.72, 0.52, 0.38).lerp(new THREE.Color(0.7, 0.76, 0.85), THREE.MathUtils.smoothstep(sinEl, 0.1, 0.6)).lerp(new THREE.Color(0.68, 0.52, 0.36), env.dust * 0.5).multiplyScalar(0.25 + day * 0.75);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(fogC);
    fog.density = env.fog * (1 + env.dust * 1.6 + env.rain * 1.5);
    this.renderer.toneMappingExposure = env.exposure * (0.45 + day * 0.4);
    if (this.water) {
      const u = this.water.material.uniforms;
      u.time.value = t;
      u.sunDirection.value.copy(dir);
    }
    const key = `${elevation.toFixed(2)}|${azimuth.toFixed(2)}|${env.dust.toFixed(2)}`;
    if (key !== this.envKey && performance.now() - this.envTimer > 400) {
      this.envKey = key;
      this.envTimer = performance.now();
      const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 2000);
      this.scene.environment = rt.texture;
      this.envRT?.dispose();
      this.envRT = rt;
    }
    return env;
  }

  private loopFn = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loopFn);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const r = this.renderer;
    r.info.reset();
    const cpu: Record<string, number> = {};
    const tick = (k: string, t0: number) => { cpu[k] = (cpu[k] || 0) + performance.now() - t0; };
    if (this.mode === "globe") {
      const t0 = performance.now();
      this.globe.update(dt);
      r.toneMappingExposure = 1;
      r.render(this.globe.scene, this.globe.camera);
      tick("render", t0);
      this.stats(dt, cpu);
      return;
    }
    if (!this.project || !this.terrain.data) return;
    const prevT = this.time;
    if (this.playing) {
      this.time += dt * this.rate;
      if (this.time >= this.project.duration) {
        if (this.recorder) {
          this.time = this.project.duration;
          this.stopRecording();
        } else if (this.loop) {
          this.fireEvents(prevT, this.project.duration);
          this.time = 0;
          this.audio.flush();
        } else {
          this.time = this.project.duration;
          this.pause();
        }
      }
      if (this.time > prevT) this.fireEvents(prevT, this.time);
      this.cb.onTime?.(this.time, this.playing);
    }
    const t = this.time;
    let t0 = performance.now();
    if (this.viewMode === "editor") this.orbit.update();
    this.updateShotCamera(t);
    const cam = this.activeCamera();
    cam.updateMatrixWorld();
    tick("camera", t0);
    t0 = performance.now();
    this.evaluate(t, cam, prevT);
    tick("animation", t0);
    t0 = performance.now();
    const focus = cam.position.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), 35);
    focus.y = this.terrain.heightAt(focus.x, focus.z);
    this.camTarget.copy(focus);
    const env = this.updateEnvironment(t, focus);
    this.vfx.update(t, cam, r.domElement.height / r.getPixelRatio() * r.getPixelRatio(), env.wind, env.rain);
    tick("environment+vfx", t0);
    t0 = performance.now();
    this.updateAudio(t, cam, env);
    tick("audio", t0);
    if (this.selected) {
      const ins = this.inst.get(this.selected);
      const obj = ins?.kind === "prop" ? ins.meshes[0] : ins?.root;
      if (obj && this.viewMode === "editor") {
        this.selBox.setFromObject(obj);
        this.selBox.visible = true;
      } else this.selBox.visible = false;
    }
    t0 = performance.now();
    this.renderPass.camera = cam;
    this.gizmo.getHelper().visible = this.viewMode === "editor";
    this.composer.render();
    tick("render", t0);
    this.stats(dt, cpu);
  };

  private updateAudio(t: number, cam: THREE.Camera, env: ReturnType<typeof evalEnv>) {
    if (!this.audio.ctx) return;
    const b = this.bakeResult;
    const vehicles = [...(b?.vehicles ?? [])].map(([id, vt]) => {
      const pos = new THREE.Vector3(), q = new THREE.Quaternion();
      sampleFrames(vt.frames, b!.dt, t, pos, q);
      return { id, pos, speed: sampleScalar(vt.speed, b!.dt, t), throttle: sampleScalar(vt.throttle, b!.dt, t) };
    });
    const loops = this.project.entities.filter((e) => e.kind === "emitter" && e.props.type === "fire").map((e) => ({ id: e.id, type: "fire" as const, pos: new THREE.Vector3(e.position[0], this.terrain.heightAt(e.position[0], e.position[2]) + 0.5, e.position[2]), gain: 0.5 }));
    for (const tr of tracksFor(this.project, "vfx"))
      for (const c of tr.clips) {
        if (c.kind !== "fire") continue;
        const st = c.params.linkTo && b?.resolved[c.params.linkTo] !== undefined ? b.resolved[c.params.linkTo] : c.start;
        const pos = c.params.position as Vec3;
        loops.push({ id: c.id, type: "fire", pos: new THREE.Vector3(pos[0], this.terrain.heightAt(pos[0], pos[2]) + 1, pos[2]), gain: t >= st && t < st + c.duration ? 0.9 : 0 });
      }
    const scoreClips = tracksFor(this.project, "audio").flatMap((x) => x.clips);
    const boom = Object.values(b?.resolved ?? {})[0];
    const drive = tracksFor(this.project, "vehicle").flatMap((x) => x.clips).find((c) => c.kind === "drive")?.start ?? 1e9;
    this.audio.update({
      t, playing: this.playing, rate: this.rate, listener: cam, vehicles, loops, wind: env.wind, rain: env.rain,
      occluded: (pp) => this.terrain.segmentBlocked(cam.position, pp),
      scoreClips,
      intensityAt: (T) => (boom !== undefined && T >= boom ? Math.max(0.6, 1 - (T - boom) * 0.03) : T >= drive ? 0.5 + Math.min(0.3, (T - drive) * 0.03) : 0.2),
    });
    this.audio.syncSamples(scoreClips, t, this.playing, this.rate);
  }

  private stats(dt: number, cpu: Record<string, number>) {
    const a = this.statAcc;
    a.frames++;
    a.ms += dt * 1000;
    a.t += dt;
    for (const k in cpu) a.cpu[k] = (a.cpu[k] || 0) + cpu[k];
    if (a.t < 0.5) return;
    const frameMs = a.ms / a.frames;
    const info = this.renderer.info;
    const pr = this.renderer.getPixelRatio();
    // adaptive resolution
    if (!this.recorder) {
      if (frameMs > 26 && pr > 0.6) this.setPixelRatio(pr - 0.1);
      else if (frameMs < 15 && pr < Math.min(1.5, window.devicePixelRatio)) this.setPixelRatio(pr + 0.1);
    }
    const c: Record<string, number> = {};
    for (const k in a.cpu) c[k] = +(a.cpu[k] / a.frames).toFixed(2);
    this.lastStats = {
      fps: Math.round(a.frames / a.t), frameMs: +frameMs.toFixed(1), cpu: c, drawCalls: info.render.calls, triangles: info.render.triangles,
      geometries: info.memory.geometries, textures: info.memory.textures, particles: this.vfx.count, bodies: this.bakeResult?.bodyCount ?? 0, bakeMs: Math.round(this.bakeResult?.ms ?? 0),
      pixelRatio: +pr.toFixed(2), lod: this.lod, terrain: this.terrain.data ? `${this.terrain.data.source.toUpperCase()} ${this.terrain.data.size.toFixed(0)}m · base ${this.terrain.data.baseElevation.toFixed(0)}m` : "-",
    };
    this.cb.onStats?.(this.lastStats);
    this.statAcc = { frames: 0, ms: 0, t: 0, cpu: {} };
  }

  private setPixelRatio(pr: number) {
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    this.resize();
  }

  // ------------------------------------------------------------------ editor interaction
  private bindPointer() {
    const el = this.renderer.domElement;
    let down = { x: 0, y: 0 };
    el.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener("pointerup", (e) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || this.dragging) return;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      if (this.mode === "globe") {
        const ll = this.globe.pick(ndc);
        if (ll) this.cb.onGlobePick?.(ll.lat, ll.lon);
        return;
      }
      if (this.viewMode !== "editor") return;
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndc, this.editorCam);
      const objs: THREE.Object3D[] = [];
      this.inst.forEach((i) => (i.kind === "prop" ? objs.push(...i.meshes) : objs.push(i.root)));
      const hit = rc.intersectObjects(objs, true)[0];
      let o: THREE.Object3D | null = hit?.object ?? null;
      while (o && !o.userData.entityId) o = o.parent;
      const id = (o?.userData.entityId as string) ?? null;
      this.select(id);
      this.cb.onSelect?.(id);
    });
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.key === "w") this.gizmo.setMode("translate");
      if (e.key === "e") this.gizmo.setMode("rotate");
    });
  }

  select(id: string | null) {
    this.selected = id;
    this.gizmo.detach();
    this.selBox.visible = false;
    if (!id) return;
    const ins = this.inst.get(id);
    if (!ins) return;
    const e = ins.e;
    if (e.kind === "vehicle" && e.props.snapToRoad) return; // road-locked
    if (ins.kind === "prop") {
      const g = ins.root;
      g.position.set(e.position[0], this.terrain.heightAt(e.position[0], e.position[2]), e.position[2]);
      g.rotation.y = e.yaw * DEG;
      if (!g.parent) this.scene.add(g);
    }
    if (e.kind === "camera" && e.props.mode !== "static") return;
    this.gizmo.attach(ins.root);
    this.gizmo.showY = e.kind === "camera" || e.kind === "light";
  }

  private commitGizmo() {
    const id = this.selected;
    const ins = id ? this.inst.get(id) : null;
    if (!ins || !id) return;
    const p = ins.root.position;
    const e = ins.e;
    const ground = this.terrain.heightAt(p.x, p.z);
    const yaw = +((ins.root.rotation.y / DEG) % 360).toFixed(1);
    if (e.kind === "character") {
      const s = evalCharacter(this.project, e, this.time);
      const dx = p.x - s.x, dz = p.z - s.z;
      this.cb.onEntityEdit?.(id, { position: [+(e.position[0] + dx).toFixed(2), e.position[1], +(e.position[2] + dz).toFixed(2)] }, [dx, dz]);
    } else {
      this.cb.onEntityEdit?.(id, { position: [+p.x.toFixed(2), e.kind === "camera" || e.kind === "light" ? +(p.y - ground).toFixed(2) : e.position[1], +p.z.toFixed(2)], yaw });
    }
  }

  frameSelected() {
    if (!this.selected) return;
    const tp = this.targetPose(this.selected, this.time);
    if (!tp) return;
    this.viewMode = "editor";
    this.orbit.target.copy(tp.pos);
    this.editorCam.position.copy(tp.pos).add(new THREE.Vector3(8, 5, 8));
  }

  /** Editor camera jumps to the current director shot (so you can tweak from there). */
  copyShotToEditor() {
    this.editorCam.position.copy(this.shotCam.position);
    this.editorCam.quaternion.copy(this.shotCam.quaternion);
    this.orbit.target.copy(this.camTarget);
  }

  // ------------------------------------------------------------------ globe
  enterGlobe() {
    this.mode = "globe";
    const { lat, lon } = this.project.world.location;
    this.globe.focus(lat, lon, 1.05);
    this.globe.flyOut(3);
  }
  flyToAndEnter(lat: number, lon: number, done: () => void) {
    this.globe.flyTo(lat, lon, () => {
      this.mode = "scene";
      done();
    });
  }
  globeOrbit(dx: number, dy: number) {
    const c = this.globe.camera;
    const sph = new THREE.Spherical().setFromVector3(c.position);
    sph.theta -= dx * 0.005;
    sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.005, 0.15, Math.PI - 0.15);
    c.position.setFromSpherical(sph);
    c.lookAt(0, 0, 0);
  }
  globeZoom(d: number) {
    const c = this.globe.camera;
    c.position.multiplyScalar(THREE.MathUtils.clamp(1 + d * 0.001, 0.9, 1.1));
    if (c.position.length() < 1.15) c.position.setLength(1.15);
    if (c.position.length() > 8) c.position.setLength(8);
  }

  // ------------------------------------------------------------------ output
  captureThumbnail(): string {
    this.composer.render();
    const src = this.renderer.domElement;
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 180;
    c.getContext("2d")!.drawImage(src, 0, 0, 320, 180);
    return c.toDataURL("image/jpeg", 0.72);
  }

  async startRecording(fps = 30) {
    await this.audio.start();
    const vs = this.renderer.domElement.captureStream(fps);
    const tracks = [...vs.getVideoTracks(), ...(this.audio.stream?.getAudioTracks() ?? [])];
    const stream = new MediaStream(tracks);
    const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const url = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
      this.cb.onRecordingDone?.(url);
    };
    this.viewMode = "director";
    this.previewCam = null;
    this.selBox.visible = false;
    this.seek(0);
    this.recorder = rec;
    rec.start(250);
    this.play();
  }
  stopRecording() {
    const r = this.recorder;
    this.recorder = null;
    this.pause();
    if (r && r.state !== "inactive") r.stop();
  }
  get recording() {
    return !!this.recorder;
  }
}
