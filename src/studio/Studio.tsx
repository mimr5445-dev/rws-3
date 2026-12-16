"use client";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { Engine } from "@/engine/Engine";
import { analyzeObject, parseGLTF, instantiateAsset, type AssetDef, type AssetReport, BUILTIN_ASSETS } from "@/engine/assets";
import { createDemoProject, uid, type Project } from "@/engine/types";
import { planShots } from "@/engine/director";
import { engineRef, useStudio, type UploadedAsset } from "./store";
import { LeftPanel, Inspector } from "./Panels";
import { Timeline } from "./Timeline";

export const btn = "px-2.5 h-7 rounded-md bg-white/5 hover:bg-white/10 border border-white/10 text-[12px] text-zinc-200 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap";
export const btnAccent = "px-3 h-7 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-semibold text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap";

export function uploadedToDef(a: UploadedAsset): AssetDef {
  return { id: `db_${a.id}`, name: a.name.replace(/\.glb$/i, ""), kind: a.kind as AssetDef["kind"], url: `/api/assets/${a.id}`, targetSize: a.kind === "character" ? 1.8 : a.kind === "vehicle" ? 4.5 : undefined, builtin: false };
}

export async function refreshUploaded() {
  const r = await fetch("/api/assets");
  if (!r.ok) return;
  const list = (await r.json()) as UploadedAsset[];
  useStudio.getState().set({ uploaded: list });
  engineRef.current?.registerAssets(list.filter((a) => a.kind !== "audio").map(uploadedToDef));
}

// ------------------------------------------------------------------ asset preview (inspector)
export function AssetPreview({ object, report }: { object: THREE.Object3D; report: AssetReport }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio));
    r.setSize(el.clientWidth, el.clientHeight);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(r.domElement);
    const scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(r);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    const holder = new THREE.Group();
    const obj = object.clone(true);
    holder.add(obj);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3()).length();
    const center = box.getCenter(new THREE.Vector3());
    obj.position.sub(center);
    report.suggestions.filter((s) => s.joint !== "look" && s.joint !== "jaw").forEach((s) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(size * 0.015), new THREE.MeshBasicMaterial({ color: s.joint === "steer" ? 0x22d3ee : 0xf59e0b, depthTest: false }));
      m.position.set(...s.pivot).sub(center);
      m.renderOrder = 5;
      const ax = new THREE.ArrowHelper(new THREE.Vector3(...s.axis).normalize(), m.position, size * 0.12, s.joint === "steer" ? 0x22d3ee : 0xf59e0b);
      holder.add(m, ax);
    });
    let skel: THREE.SkeletonHelper | null = null;
    if (report.bones) {
      skel = new THREE.SkeletonHelper(obj);
      (skel.material as THREE.LineBasicMaterial).depthTest = false;
      scene.add(skel);
    }
    scene.add(holder, new THREE.GridHelper(size * 1.5, 20, 0x444444, 0x222222));
    const cam = new THREE.PerspectiveCamera(40, el.clientWidth / el.clientHeight, size / 100, size * 20);
    cam.position.set(size * 0.9, size * 0.5, size * 0.9);
    cam.lookAt(0, 0, 0);
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      holder.rotation.y += 0.006;
      if (skel) skel.rotation.y = holder.rotation.y, skel.position.copy(holder.position);
      r.render(scene, cam);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      r.dispose();
      el.innerHTML = "";
    };
  }, [object, report]);
  return <div ref={ref} className="w-full h-full" />;
}

function ReportView({ report }: { report: AssetReport }) {
  const kv = (k: string, v: string | number) => (
    <div className="flex justify-between border-b border-white/5 py-0.5"><span className="text-zinc-500">{k}</span><span className="font-mono">{v}</span></div>
  );
  return (
    <div className="text-[11px] space-y-2">
      <div className="flex items-center gap-2">
        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold uppercase">{report.classification}</span>
        <span className="text-zinc-400">confidence {(report.confidence * 100).toFixed(0)}%</span>
        {report.humanoid && <span className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300">humanoid · {report.humanoid.rig}</span>}
      </div>
      <div className="grid grid-cols-2 gap-x-4">
        {kv("Triangles", report.triangles.toLocaleString())}
        {kv("Vertices", report.vertices.toLocaleString())}
        {kv("Meshes", report.meshes)}
        {kv("Materials", report.materials)}
        {kv("Textures", report.textures)}
        {kv("Bones", report.bones)}
        {kv("Size (m)", report.size.map((v) => v.toFixed(2)).join(" × "))}
        {kv("Morph targets", report.morphTargets.length)}
      </div>
      {report.animations.length > 0 && <div><div className="text-zinc-500 mb-1">Animation clips</div><div className="flex flex-wrap gap-1">{report.animations.map((a) => <span key={a.name} className="px-1.5 py-0.5 rounded bg-white/5 font-mono">{a.name} {a.duration}s</span>)}</div></div>}
      {report.morphTargets.length > 0 && <div><div className="text-zinc-500 mb-1">Morph targets</div><div className="flex flex-wrap gap-1">{report.morphTargets.map((m) => <span key={m} className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 font-mono">{m}</span>)}</div></div>}
      {report.suggestions.length > 0 && (
        <div>
          <div className="text-zinc-500 mb-1">Rig suggestions (auto-detected)</div>
          <div className="max-h-40 overflow-auto space-y-0.5">
            {report.suggestions.map((s, i) => (
              <div key={i} className="flex gap-2 items-baseline"><span className={`px-1.5 rounded text-[10px] uppercase ${s.joint === "steer" ? "bg-cyan-500/20 text-cyan-300" : "bg-amber-500/20 text-amber-300"}`}>{s.joint}</span><span className="font-mono text-zinc-300">{s.node}</span><span className="text-zinc-500 truncate">{s.reason}</span></div>
            ))}
          </div>
        </div>
      )}
      {report.vehicle && kv("Wheelbase / track", `${report.vehicle.wheelbase.toFixed(2)} / ${report.vehicle.track.toFixed(2)} m`)}
      {report.warnings.map((w) => <div key={w} className="text-amber-400">⚠ {w}</div>)}
      <div className="text-zinc-500">LOD: {report.lodHint}</div>
    </div>
  );
}

interface InspectState { name: string; object: THREE.Object3D; report: AssetReport; file?: File; def?: AssetDef; kind: string }

export default function Studio() {
  const viewport = useRef<HTMLDivElement>(null);
  const s = useStudio();
  const [openList, setOpenList] = useState<{ id: number; name: string; thumbnail: string | null; updatedAt: string }[] | null>(null);
  const [inspect, setInspect] = useState<InspectState | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [globePick, setGlobePick] = useState<{ lat: number; lon: number } | null>(null);
  const [showPerf, setShowPerf] = useState(true);
  const [letterbox, setLetterbox] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 2600); };

  // engine bootstrap
  useEffect(() => {
    const eng = new Engine();
    engineRef.current = eng;
    // automation / remote-control hook (testing, scripting, future companion apps)
    (window as unknown as { falak: unknown }).falak = { engine: eng, store: useStudio };
    let lastT = 0;
    eng.cb = {
      onTime: (t, playing) => {
        const now = performance.now();
        if (now - lastT > 33 || !playing) { lastT = now; useStudio.setState({ time: t, playing }); }
      },
      onStats: (st) => useStudio.setState({ stats: st }),
      onEvent: (e) => { if (e.type !== "character.footstep") useStudio.getState().pushEvent(e); },
      onStatus: (text, busy) => useStudio.setState({ status: { text, busy } }),
      onSelect: (id) => useStudio.setState({ selectedId: id, selectedClip: null }),
      onEntityEdit: (id, patch, shift) => useStudio.getState().patchEntity(id, patch, shift),
      onGlobePick: (lat, lon) => setGlobePick({ lat, lon }),
      onRecordingDone: (url) => { setVideo(url); useStudio.setState({ playing: false }); },
    };
    eng.init(viewport.current!).then(async () => {
      await refreshUploaded().catch(() => undefined);
      eng.setProject(useStudio.getState().project);
    });
    return () => { eng.dispose(); engineRef.current = null; };
  }, []);

  useEffect(() => { if (engineRef.current?.renderer) engineRef.current.setProject(s.project); }, [s.project]);
  useEffect(() => { const e = engineRef.current; if (e) { e.viewMode = s.viewMode; } }, [s.viewMode]);
  useEffect(() => { const e = engineRef.current; if (e) e.select(s.selectedId); }, [s.selectedId]);

  const togglePlay = () => {
    const e = engineRef.current;
    if (!e) return;
    if (e.playing) e.pause(); else e.play();
    useStudio.setState({ playing: e.playing });
  };

  const save = async (asNew = false) => {
    const e = engineRef.current;
    const st = useStudio.getState();
    const thumbnail = e?.captureThumbnail();
    const body = JSON.stringify({ name: st.project.name, data: st.project, thumbnail });
    const r = st.projectId && !asNew
      ? await fetch(`/api/projects/${st.projectId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body })
      : await fetch("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (r.ok) {
      const row = await r.json();
      useStudio.setState({ projectId: row.id, dirty: false });
      flash(`Saved “${row.name}” (#${row.id})`);
    } else flash("Save failed");
  };

  const openProjects = async () => setOpenList(await (await fetch("/api/projects")).json());
  const openProject = async (id: number) => {
    const row = await (await fetch(`/api/projects/${id}`)).json();
    engineRef.current?.pause();
    engineRef.current?.seek(0);
    useStudio.getState().load(row.data as Project, row.id);
    setOpenList(null);
    flash(`Opened “${row.name}”`);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const st = useStudio.getState();
      if (ev.code === "Space") { ev.preventDefault(); togglePlay(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === "z") { ev.preventDefault(); st.undo(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === "y") { ev.preventDefault(); st.redo(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === "s") { ev.preventDefault(); save(); }
      else if (ev.key === "Delete" && st.selectedClip) st.removeClip(st.selectedClip.trackId, st.selectedClip.clipId);
      else if (ev.key === "f") engineRef.current?.frameSelected(), useStudio.setState({ viewMode: "editor" });
      else if (ev.key === "Tab") { ev.preventDefault(); useStudio.setState({ viewMode: st.viewMode === "director" ? "editor" : "director" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- asset import
  const onFile = async (f: File) => {
    if (/\.(mp3|wav|ogg|m4a)$/i.test(f.name)) {
      const fd = new FormData();
      fd.append("file", f);
      fd.append("kind", "audio");
      const row = await (await fetch("/api/assets", { method: "POST", body: fd })).json();
      await refreshUploaded();
      const st = useStudio.getState();
      st.update((d) => {
        let tr = d.tracks.find((t) => t.type === "audio");
        if (!tr) { tr = { id: uid("trk"), type: "audio", name: "Audio", clips: [] }; d.tracks.push(tr); }
        tr.clips.push({ id: uid("clip"), kind: "sample", start: +st.time.toFixed(2), duration: 10, params: { url: `/api/assets/${row.id}`, volume: 0.8, name: f.name } });
      });
      flash(`Imported audio “${f.name}” → audio track`);
      return;
    }
    useStudio.setState({ status: { text: `Analyzing ${f.name}…`, busy: true } });
    try {
      const gltf = await parseGLTF(await f.arrayBuffer());
      const report = analyzeObject(gltf.scene, gltf.animations);
      setInspect({ name: f.name, object: gltf.scene, report, file: f, kind: report.classification });
      useStudio.setState({ status: { text: "Ready", busy: false } });
    } catch (err) {
      flash(`Import failed: ${(err as Error).message}`);
    }
  };
  const inspectBuiltin = async (def: AssetDef) => {
    const la = await instantiateAsset(def);
    setInspect({ name: def.name, object: la.scene, report: la.report, def, kind: def.kind });
  };
  const confirmImport = async () => {
    if (!inspect?.file) return;
    const fd = new FormData();
    fd.append("file", inspect.file);
    fd.append("kind", inspect.kind);
    fd.append("meta", JSON.stringify({ report: inspect.report }));
    const r = await fetch("/api/assets", { method: "POST", body: fd });
    if (r.ok) { await refreshUploaded(); flash(`“${inspect.name}” imported as ${inspect.kind}`); setInspect(null); }
    else flash("Upload failed");
  };

  const runDirector = () => {
    const e = engineRef.current;
    const res = planShots(useStudio.getState().project, e?.bakeResult?.resolved);
    useStudio.getState().update((d) => {
      d.entities = d.entities.filter((x) => !x.id.startsWith("ai_")).concat(res.cameras);
      let tr = d.tracks.find((t) => t.type === "camera");
      if (!tr) { tr = { id: uid("trk"), type: "camera", name: "Camera Cuts", clips: [] }; d.tracks.unshift(tr); }
      tr.clips = res.clips;
    });
    useStudio.setState({ notes: res.notes, viewMode: "director" });
    if (e) e.previewCam = null;
    flash(`AI Director planned ${res.clips.length} shots (Ctrl+Z to revert)`);
  };

  const enterGlobe = () => {
    engineRef.current?.pause();
    engineRef.current?.enterGlobe();
    useStudio.setState({ mode: "globe", playing: false });
  };
  const flyTo = (lat: number, lon: number, name?: string) => {
    const e = engineRef.current;
    if (!e) return;
    setGlobePick(null);
    e.flyToAndEnter(lat, lon, () => {
      useStudio.getState().update((d) => { d.world.location = { name: name || `${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat: +lat.toFixed(5), lon: +lon.toFixed(5) }; });
      useStudio.setState({ mode: "scene" });
    });
  };

  // globe drag/zoom
  const drag = useRef<{ x: number; y: number } | null>(null);
  const st = s.stats;
  const shot = (() => {
    const p = s.project;
    const e = engineRef.current;
    if (e?.previewCam) return p.entities.find((x) => x.id === e.previewCam)?.name + " (preview)";
    const tr = p.tracks.find((t) => t.type === "camera");
    const c = tr?.clips.find((c) => s.time >= c.start && s.time < c.start + c.duration);
    return p.entities.find((x) => x.id === c?.params.cameraId)?.name ?? "—";
  })();

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0a0c11] text-zinc-200 text-[12px] select-none overflow-hidden">
      {/* top bar */}
      <div className="h-12 shrink-0 flex items-center gap-2 px-3 border-b border-white/10 bg-[#0e1118]">
        <div className="flex items-center gap-2 pr-3 border-r border-white/10">
          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-amber-400 via-orange-500 to-rose-600 shadow-[0_0_18px_rgba(245,158,11,0.5)] grid place-items-center text-black font-black text-[13px]">ف</div>
          <div className="leading-tight"><div className="font-black tracking-[0.25em] text-[13px]">FALAK</div><div className="text-[9px] text-zinc-500 tracking-wider">WORLD · SIM · CINEMA</div></div>
        </div>
        <input value={s.project.name} onChange={(e) => s.update((d) => { d.name = e.target.value; })} className="bg-transparent border border-transparent hover:border-white/10 focus:border-amber-500/50 rounded px-2 h-7 w-56 outline-none font-semibold" />
        {s.dirty && <span className="text-amber-400 text-[10px]">● unsaved</span>}
        <button className={btn} onClick={() => { engineRef.current?.seek(0); s.load(createDemoProject(), null); }}>New Demo</button>
        <button className={btn} onClick={openProjects}>Open</button>
        <button className={btn} onClick={() => save()}>Save</button>
        <button className={btn} onClick={() => save(true)}>Save As</button>
        <div className="w-px h-6 bg-white/10 mx-1" />
        <button className={btn} onClick={() => fileRef.current?.click()}>⤓ Import GLB / Audio</button>
        <input ref={fileRef} type="file" accept=".glb,.mp3,.wav,.ogg,.m4a" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
        <button className={btn} onClick={s.undo} disabled={!s.history.length}>↶</button>
        <button className={btn} onClick={s.redo} disabled={!s.future.length}>↷</button>
        <div className="flex-1" />
        <div className="flex rounded-md overflow-hidden border border-white/10">
          {(["director", "editor"] as const).map((m) => (
            <button key={m} onClick={() => { useStudio.setState({ viewMode: m, mode: "scene" }); if (engineRef.current) { engineRef.current.mode = "scene"; if (m === "editor" && s.viewMode === "director") engineRef.current.copyShotToEditor(); } }} className={`px-3 h-7 capitalize ${s.viewMode === m && s.mode === "scene" ? "bg-amber-500 text-black font-semibold" : "bg-white/5 hover:bg-white/10"}`}>{m === "director" ? "🎬 Director" : "🛠 Editor"}</button>
          ))}
          <button onClick={enterGlobe} className={`px-3 h-7 ${s.mode === "globe" ? "bg-sky-500 text-black font-semibold" : "bg-white/5 hover:bg-white/10"}`}>🌍 Globe</button>
        </div>
        <button className={btn} onClick={runDirector} title="Plan shots automatically from the timeline">✨ AI Director</button>
        <button className={btnAccent} onClick={() => { if (engineRef.current?.recording) engineRef.current.stopRecording(); else engineRef.current?.startRecording(); useStudio.setState({ viewMode: "director" }); }}>{engineRef.current?.recording ? "■ Stop" : "● Export Video"}</button>
      </div>

      <div className="flex-1 flex min-h-0">
        <LeftPanel onInspect={inspectBuiltin} onFly={flyTo} />
        {/* viewport */}
        <div className="flex-1 relative min-w-0 bg-black"
          onPointerDown={(e) => { if (s.mode === "globe") drag.current = { x: e.clientX, y: e.clientY }; }}
          onPointerMove={(e) => { if (s.mode === "globe" && drag.current) { engineRef.current?.globeOrbit(e.clientX - drag.current.x, e.clientY - drag.current.y); drag.current = { x: e.clientX, y: e.clientY }; } }}
          onPointerUp={() => { drag.current = null; }}
          onWheel={(e) => { if (s.mode === "globe") engineRef.current?.globeZoom(e.deltaY); }}>
          <div ref={viewport} className="absolute inset-0" />
          {s.mode === "scene" && s.viewMode === "director" && letterbox && (<>
            <div className="absolute left-0 right-0 top-0 h-[7%] bg-black pointer-events-none" />
            <div className="absolute left-0 right-0 bottom-0 h-[7%] bg-black pointer-events-none" />
          </>)}
          {s.mode === "scene" && (
            <div className="absolute top-3 right-3 flex flex-col items-end gap-1 pointer-events-none">
              <div className="px-2 py-1 rounded bg-black/60 backdrop-blur text-[11px]"><span className="text-amber-400">{s.viewMode === "director" ? "🎥 " + shot : "Free editor camera · W move · E rotate · F frame · Tab toggle"}</span></div>
              {engineRef.current?.recording && <div className="px-2 py-1 rounded bg-red-600 text-white font-bold animate-pulse">● REC {s.time.toFixed(1)}s</div>}
            </div>
          )}
          {s.mode === "scene" && (
            <div className="absolute top-3 left-3 flex gap-1">
              <button className={btn + " bg-black/50"} onClick={() => setShowPerf(!showPerf)}>📈 Profiler</button>
              <button className={btn + " bg-black/50"} onClick={() => setLetterbox(!letterbox)}>▭ 2.39:1</button>
              <button className={btn + " bg-black/50"} onClick={() => { engineRef.current?.audio.start(); flash("Spatial audio enabled"); }}>🔊 Audio</button>
            </div>
          )}
          {showPerf && st && s.mode === "scene" && (
            <div className="absolute top-12 left-3 w-60 rounded-lg bg-black/70 backdrop-blur border border-white/10 p-2 font-mono text-[10.5px] pointer-events-none">
              <div className="flex justify-between"><span className={st.fps >= 50 ? "text-emerald-400" : st.fps >= 30 ? "text-amber-400" : "text-red-400"}>{st.fps} FPS</span><span>{st.frameMs} ms</span><span>×{st.pixelRatio}</span></div>
              {Object.entries(st.cpu).map(([k, v]) => (
                <div key={k} className="flex items-center gap-1"><span className="w-24 text-zinc-400 truncate">{k}</span><div className="flex-1 h-1.5 bg-white/5 rounded"><div className="h-full bg-amber-500 rounded" style={{ width: `${Math.min(100, (v / 16.6) * 100)}%` }} /></div><span className="w-10 text-right">{v.toFixed(2)}</span></div>
              ))}
              <div className="grid grid-cols-2 gap-x-2 mt-1 text-zinc-300">
                <span>draws {st.drawCalls}</span><span>tris {(st.triangles / 1000).toFixed(0)}k</span>
                <span>geo {st.geometries}</span><span>tex {st.textures}</span>
                <span>particles {st.particles}</span><span>bodies {st.bodies}</span>
                <span>bake {st.bakeMs}ms</span><span>LOD {st.lod.full}/{st.lod.reduced}/{st.lod.culled}</span>
              </div>
              <div className="text-zinc-500 mt-1 truncate">{st.terrain}</div>
            </div>
          )}
          {s.mode === "scene" && (
            <div className="absolute bottom-[8%] left-3 w-80 max-h-48 overflow-hidden pointer-events-none">
              {s.events.slice(0, 7).map((e, i) => (
                <div key={i} className="text-[10.5px] font-mono px-2 py-0.5 mb-0.5 rounded bg-black/55 backdrop-blur flex gap-2" style={{ opacity: 1 - i * 0.12 }}>
                  <span className="text-zinc-500">{e.t.toFixed(2)}s</span>
                  <span className={e.type.startsWith("vfx") ? "text-rose-400" : e.type.startsWith("physics") ? "text-emerald-400" : e.type.startsWith("dialogue") ? "text-violet-400" : e.type.startsWith("camera") ? "text-amber-400" : "text-cyan-400"}>{e.type}</span>
                  <span className="truncate text-zinc-300">{e.label}</span>
                </div>
              ))}
            </div>
          )}
          {s.mode === "globe" && (
            <div className="absolute inset-x-0 top-3 flex justify-center pointer-events-none">
              <div className="px-4 py-2 rounded-xl bg-black/60 backdrop-blur border border-sky-500/30 text-center pointer-events-auto">
                <div className="text-sky-300 font-semibold">Planetary view — drag to orbit, scroll to zoom, click Earth to pick a location</div>
                <div className="text-zinc-400 text-[11px]">Current: {s.project.world.location.name} ({s.project.world.location.lat.toFixed(3)}, {s.project.world.location.lon.toFixed(3)})</div>
                {globePick && (
                  <div className="mt-2 flex items-center gap-2 justify-center">
                    <span className="font-mono">{globePick.lat.toFixed(4)}, {globePick.lon.toFixed(4)}</span>
                    <button className={btnAccent} onClick={() => flyTo(globePick.lat, globePick.lon)}>Fly in & build terrain</button>
                  </div>
                )}
                <div className="mt-2 flex gap-1 flex-wrap justify-center">
                  {s.project.world.bookmarks.map((b) => <button key={b.name} className={btn} onClick={() => flyTo(b.lat, b.lon, b.name)}>{b.name}</button>)}
                  <button className={btn} onClick={() => { if (engineRef.current) engineRef.current.mode = "scene"; useStudio.setState({ mode: "scene" }); }}>↩ Back to scene</button>
                </div>
              </div>
            </div>
          )}
          {s.status.busy && (
            <div className="absolute inset-x-0 bottom-[9%] flex justify-center pointer-events-none">
              <div className="px-3 py-1.5 rounded-full bg-black/70 border border-amber-500/30 text-amber-300 text-[11px] flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />{s.status.text}</div>
            </div>
          )}
          {toast && <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-emerald-600/90 text-white text-[12px] shadow-lg">{toast}</div>}
        </div>
        <Inspector />
      </div>
      <Timeline onTogglePlay={togglePlay} />
      <div className="h-6 shrink-0 px-3 flex items-center gap-4 text-[10.5px] text-zinc-500 border-t border-white/10 bg-[#0e1118]">
        <span className={s.status.busy ? "text-amber-400" : "text-emerald-400"}>● {s.status.text}</span>
        <span>{s.project.entities.length} entities · {s.project.tracks.length} tracks</span>
        <span>{s.project.world.location.name}</span>
        <span className="flex-1" />
        <span>Space play · Tab view · Ctrl+S save · Ctrl+Z undo · Del clip</span>
      </div>

      {/* modals */}
      {openList && (
        <div className="fixed inset-0 bg-black/70 grid place-items-center z-50" onClick={() => setOpenList(null)}>
          <div className="w-[760px] max-h-[80vh] overflow-auto rounded-xl bg-[#11141c] border border-white/10 p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between mb-3"><div className="font-semibold text-[14px]">Open project</div><button className={btn} onClick={() => setOpenList(null)}>✕</button></div>
            {!openList.length && <div className="text-zinc-500 py-10 text-center">No saved projects yet — press Save to store this one in PostgreSQL.</div>}
            <div className="grid grid-cols-3 gap-3">
              {openList.map((p) => (
                <div key={p.id} className="rounded-lg border border-white/10 overflow-hidden hover:border-amber-500/60 cursor-pointer group" onClick={() => openProject(p.id)}>
                  {p.thumbnail ? <img src={p.thumbnail} alt="" className="w-full aspect-video object-cover" /> : <div className="w-full aspect-video bg-white/5" />}
                  <div className="p-2 flex justify-between items-center">
                    <div><div className="font-semibold">{p.name}</div><div className="text-[10px] text-zinc-500">#{p.id} · {new Date(p.updatedAt).toLocaleString()}</div></div>
                    <button className="text-zinc-500 hover:text-red-400 opacity-0 group-hover:opacity-100" onClick={async (e) => { e.stopPropagation(); await fetch(`/api/projects/${p.id}`, { method: "DELETE" }); openProjects(); }}>🗑</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {inspect && (
        <div className="fixed inset-0 bg-black/70 grid place-items-center z-50" onClick={() => setInspect(null)}>
          <div className="w-[980px] h-[600px] rounded-xl bg-[#11141c] border border-white/10 flex overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex-1 relative bg-gradient-to-b from-[#1a1f2b] to-[#0b0d12]">
              <AssetPreview object={inspect.object} report={inspect.report} />
              <div className="absolute top-2 left-2 text-[10px] text-zinc-400 bg-black/50 px-2 py-1 rounded">● amber: wheel/axle pivots + spin axes · ● cyan: steering axes · lines: skeleton</div>
            </div>
            <div className="w-[400px] p-4 overflow-auto border-l border-white/10 space-y-3">
              <div className="flex justify-between items-start"><div><div className="text-[10px] text-zinc-500 uppercase tracking-wider">Asset Analyzer</div><div className="font-semibold text-[14px]">{inspect.name}</div></div><button className={btn} onClick={() => setInspect(null)}>✕</button></div>
              <ReportView report={inspect.report} />
              {inspect.file && (
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="flex items-center gap-2"><span className="text-zinc-400">Import as</span>
                    <select value={inspect.kind} onChange={(e) => setInspect({ ...inspect, kind: e.target.value })} className="bg-black/40 border border-white/10 rounded px-2 h-7">
                      <option value="character">character</option><option value="vehicle">vehicle</option><option value="prop">prop</option>
                    </select>
                  </div>
                  <button className={btnAccent} onClick={confirmImport}>Import into library</button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {video && (
        <div className="fixed inset-0 bg-black/80 grid place-items-center z-50">
          <div className="w-[860px] rounded-xl bg-[#11141c] border border-white/10 p-4 space-y-3">
            <div className="flex justify-between"><div className="font-semibold text-[14px]">Render complete</div><button className={btn} onClick={() => setVideo(null)}>✕</button></div>
            <video src={video} controls autoPlay className="w-full rounded-lg bg-black" />
            <a href={video} download={`${s.project.name.replace(/\s+/g, "_")}.webm`} className={btnAccent}>⤓ Download WebM</a>
          </div>
        </div>
      )}
    </div>
  );
}

export { BUILTIN_ASSETS };
