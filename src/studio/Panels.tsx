"use client";
import { useState, type ReactNode } from "react";
import { BUILTIN_ASSETS, type AssetDef } from "@/engine/assets";
import { AudioSystem } from "@/engine/audio";
import { sampleScalar } from "@/engine/physics";
import { ACTIONS, CAMERA_MODES, TRACK_SPECS, uid, type Entity, type Track, type Vec3 } from "@/engine/types";
import { engineRef, useStudio } from "./store";

const btn = "px-2 h-6 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] whitespace-nowrap";
const inp = "bg-black/40 border border-white/10 rounded px-1.5 h-6 w-full outline-none focus:border-amber-500/60 text-[11px] font-mono";

function Num({ value, onChange, step = 0.1, min, max }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return <input type="number" className={inp} value={Number.isFinite(value) ? +(+value).toFixed(3) : 0} step={step} min={min} max={max} onChange={(e) => onChange(parseFloat(e.target.value) || 0)} />;
}
function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex items-center gap-2 py-0.5"><span className="w-24 shrink-0 text-zinc-500 truncate">{label}</span><div className="flex-1 flex gap-1 min-w-0">{children}</div></div>;
}
function Sel({ value, options, onChange }: { value: string; options: (string | [string, string])[]; onChange: (v: string) => void }) {
  return (
    <select className={inp} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
    </select>
  );
}
function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="border-b border-white/5 px-3 py-2">
      <div className="flex items-center justify-between mb-1"><span className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">{title}</span>{right}</div>
      {children}
    </div>
  );
}

const KIND_ICON: Record<string, string> = { character: "🧍", vehicle: "🏎", prop: "📦", camera: "🎥", emitter: "🔥", light: "💡" };

function spawnPoint(): [number, number] {
  const e = engineRef.current;
  if (e?.viewMode === "editor") return [+e.orbit.target.x.toFixed(1), +e.orbit.target.z.toFixed(1)];
  return [Math.round(Math.random() * 10), 25 + Math.round(Math.random() * 10)];
}

export function addCharacter(assetId: string, name: string) {
  const [x, z] = spawnPoint();
  const id = uid("chr");
  const e: Entity = { id, name, kind: "character", assetId, position: [x, 0, z], yaw: 180, scale: 1, props: { lookAt: "camera" } };
  const tracks: Track[] = [
    { id: uid("trk"), type: "animation", name: `${name} · Anim`, targetId: id, clips: [{ id: uid("clip"), kind: "idle", start: 0, duration: useStudio.getState().project.duration, params: {} }] },
    { id: uid("trk"), type: "dialogue", name: `${name} · Dialogue`, targetId: id, clips: [] },
  ];
  useStudio.getState().addEntity(e, tracks);
  useStudio.setState({ selectedId: id });
}
export function addVehicle(assetId: string, name: string) {
  const st = useStudio.getState();
  const road = st.project.world.roads[0];
  const id = uid("veh");
  const [x, z] = spawnPoint();
  const e: Entity = { id, name, kind: "vehicle", assetId, position: [x, 0, z], yaw: 90, scale: 1, props: { snapToRoad: road?.id ?? "", mass: 1600, enginePower: 9000, maxSteer: 32, stiffness: 34, friction: 2.4, color: "#1d4ed8" } };
  const tracks: Track[] = [{ id: uid("trk"), type: "vehicle", name: `${name} · Drive`, targetId: id, clips: road ? [{ id: uid("clip"), kind: "drive", start: 1, duration: st.project.duration - 1, params: { roadId: road.id, speed: 18 } }] : [] }];
  st.addEntity(e, tracks);
  useStudio.setState({ selectedId: id });
}

// =================================================================== LEFT PANEL
export function LeftPanel({ onInspect, onFly }: { onInspect: (d: AssetDef) => void; onFly: (lat: number, lon: number, name?: string) => void }) {
  const [tab, setTab] = useState<"outliner" | "assets" | "world">("outliner");
  return (
    <div className="w-72 shrink-0 border-r border-white/10 bg-[#0e1118] flex flex-col min-h-0">
      <div className="flex border-b border-white/10">
        {(["outliner", "assets", "world"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`flex-1 h-8 capitalize text-[11px] ${tab === t ? "text-amber-400 border-b-2 border-amber-500 bg-white/5" : "text-zinc-400 hover:text-zinc-200"}`}>{t}</button>
        ))}
      </div>
      <div className="flex-1 overflow-auto">
        {tab === "outliner" && <Outliner />}
        {tab === "assets" && <Assets onInspect={onInspect} />}
        {tab === "world" && <WorldPanel onFly={onFly} />}
      </div>
    </div>
  );
}

function Outliner() {
  const project = useStudio((s) => s.project);
  const selectedId = useStudio((s) => s.selectedId);
  const groups = ["character", "vehicle", "prop", "camera", "emitter", "light"] as const;
  const add = (kind: string) => {
    const st = useStudio.getState();
    const [x, z] = spawnPoint();
    const id = uid(kind.slice(0, 3));
    const base = { id, position: [x, 0, z] as Vec3, yaw: 0, scale: 1 };
    if (kind === "crates") st.addEntity({ ...base, name: "Crate Stack", kind: "prop", props: { shape: "crateStack", size: 1, layers: 3, mass: 50 } });
    if (kind === "barrels") st.addEntity({ ...base, name: "Barrels", kind: "prop", props: { shape: "barrels", size: 1, layers: 2, mass: 80 } });
    if (kind === "fire") st.addEntity({ ...base, name: "Fire", kind: "emitter", props: { type: "fire", rate: 60, size: 1 } });
    if (kind === "smoke") st.addEntity({ ...base, name: "Smoke Column", kind: "emitter", props: { type: "smoke", size: 1.2 } });
    if (kind === "light") st.addEntity({ ...base, position: [x, 2, z], name: "Point Light", kind: "light", props: { color: "#ffd2a0", intensity: 40, distance: 40, flicker: 0 } });
    if (kind === "camera") {
      const e = engineRef.current;
      const cam = e?.activeCamera();
      const pos: Vec3 = cam ? [+cam.position.x.toFixed(2), +(cam.position.y - (e!.terrain.heightAt(cam.position.x, cam.position.z))).toFixed(2), +cam.position.z.toFixed(2)] : [x, 3, z];
      const look = e ? [+e.orbit.target.x.toFixed(2), 0, +e.orbit.target.z.toFixed(2)] : [0, 0, 0];
      st.addEntity({ ...base, position: pos, name: `Camera ${project.entities.filter((q) => q.kind === "camera").length + 1}`, kind: "camera", props: { mode: "static", fov: 45, shake: 0.03, lookPos: look } });
    }
    useStudio.setState({ selectedId: id });
  };
  return (
    <div>
      <Section title="Create">
        <div className="flex flex-wrap gap-1">
          <button className={btn} onClick={() => addCharacter("soldier", "Soldier")}>+ Soldier</button>
          <button className={btn} onClick={() => addCharacter("xbot", "X-Bot")}>+ X-Bot</button>
          <button className={btn} onClick={() => addCharacter("michelle", "Michelle")}>+ Michelle</button>
          <button className={btn} onClick={() => addCharacter("robot", "Robot")}>+ Robot</button>
          <button className={btn} onClick={() => addVehicle("ferrari", "Ferrari")}>+ Ferrari</button>
          <button className={btn} onClick={() => addVehicle("milktruck", "Milk Truck")}>+ Truck</button>
          <button className={btn} onClick={() => add("crates")}>+ Crates</button>
          <button className={btn} onClick={() => add("barrels")}>+ Barrels</button>
          <button className={btn} onClick={() => add("fire")}>+ Fire</button>
          <button className={btn} onClick={() => add("smoke")}>+ Smoke</button>
          <button className={btn} onClick={() => add("light")}>+ Light</button>
          <button className={btn} onClick={() => add("camera")}>+ Camera from view</button>
        </div>
      </Section>
      {groups.map((g) => {
        const list = project.entities.filter((e) => e.kind === g);
        if (!list.length) return null;
        return (
          <Section key={g} title={`${g}s (${list.length})`}>
            {list.map((e) => (
              <div key={e.id} onClick={() => useStudio.setState({ selectedId: e.id, selectedClip: null })} className={`flex items-center gap-2 px-2 py-1 rounded cursor-pointer ${selectedId === e.id ? "bg-amber-500/15 text-amber-300" : "hover:bg-white/5"}`}>
                <span>{KIND_ICON[e.kind]}</span><span className="truncate flex-1">{e.name}</span>
                {e.assetId && <span className="text-[9px] text-zinc-500">{e.assetId}</span>}
              </div>
            ))}
          </Section>
        );
      })}
    </div>
  );
}

function Assets({ onInspect }: { onInspect: (d: AssetDef) => void }) {
  const uploaded = useStudio((s) => s.uploaded);
  const card = (d: AssetDef, sub: string, extra?: ReactNode) => (
    <div key={d.id} className="rounded-lg border border-white/10 p-2 bg-white/[0.02] hover:border-amber-500/40">
      <div className="flex items-center gap-2"><span className="text-lg">{KIND_ICON[d.kind] ?? "🎵"}</span><div className="min-w-0 flex-1"><div className="font-semibold truncate">{d.name}</div><div className="text-[10px] text-zinc-500 truncate">{sub}</div></div></div>
      <div className="flex gap-1 mt-1.5">
        {d.kind !== "audio" && <button className={btn} onClick={() => onInspect(d)}>Inspect</button>}
        {d.kind === "character" && <button className={btn} onClick={() => addCharacter(d.id, d.name)}>+ Scene</button>}
        {d.kind === "vehicle" && <button className={btn} onClick={() => addVehicle(d.id, d.name)}>+ Scene</button>}
        {extra}
      </div>
    </div>
  );
  return (
    <div className="p-3 space-y-2">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">Built-in production assets</div>
      {BUILTIN_ASSETS.map((d) => card(d, d.credit ?? ""))}
      <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold pt-2">Imported (PostgreSQL)</div>
      {!uploaded.length && <div className="text-zinc-500 text-[11px]">Use “Import GLB / Audio” in the top bar. Models are analyzed (rig, wheels, skeleton, morphs) before import.</div>}
      {uploaded.map((a) =>
        card({ id: `db_${a.id}`, name: a.name.replace(/\.glb$/i, ""), kind: a.kind as AssetDef["kind"], url: `/api/assets/${a.id}`, targetSize: a.kind === "character" ? 1.8 : 4.5, builtin: false }, `${(a.size / 1024 / 1024).toFixed(2)} MB · ${a.kind}`,
          <button className={btn} onClick={async () => { await fetch(`/api/assets/${a.id}`, { method: "DELETE" }); useStudio.setState({ uploaded: uploaded.filter((x) => x.id !== a.id) }); }}>Delete</button>),
      )}
    </div>
  );
}

function WorldPanel({ onFly }: { onFly: (lat: number, lon: number, name?: string) => void }) {
  const world = useStudio((s) => s.project.world);
  const time = useStudio((s) => s.time);
  const update = useStudio((s) => s.update);
  const [loc, setLoc] = useState({ ...world.location });
  return (
    <div>
      <Section title="Geo location (WGS84)">
        <Row label="Name"><input className={inp} value={loc.name} onChange={(e) => setLoc({ ...loc, name: e.target.value })} /></Row>
        <Row label="Lat / Lon"><Num value={loc.lat} step={0.001} onChange={(v) => setLoc({ ...loc, lat: v })} /><Num value={loc.lon} step={0.001} onChange={(v) => setLoc({ ...loc, lon: v })} /></Row>
        <div className="flex gap-1 mt-1"><button className={btn} onClick={() => update((d) => { d.world.location = { ...loc }; })}>Apply & rebuild terrain</button><button className={btn} onClick={() => onFly(loc.lat, loc.lon, loc.name)}>Fly via globe</button></div>
        <Row label="Tile zoom"><Sel value={String(world.zoom)} options={[["13", "13 · 4.3 km"], ["14", "14 · 2.1 km"], ["15", "15 · 1.1 km"]]} onChange={(v) => update((d) => { d.world.zoom = +v; })} /></Row>
        <Row label="Height scale"><Num value={world.heightScale} step={0.1} onChange={(v) => update((d) => { d.world.heightScale = Math.max(0, v); })} /></Row>
        <Row label="Sea level (m)">
          <input type="checkbox" checked={world.seaLevel !== null} onChange={(e) => update((d) => { d.world.seaLevel = e.target.checked ? 0 : null; })} />
          {world.seaLevel !== null && <Num value={world.seaLevel} step={1} onChange={(v) => update((d) => { d.world.seaLevel = v; })} />}
        </Row>
        <Row label="Date (solar)"><input type="date" className={inp} value={world.date} onChange={(e) => update((d) => { d.world.date = e.target.value; })} /></Row>
      </Section>
      <Section title="Bookmarks">
        {world.bookmarks.map((b) => (
          <div key={b.name} className="flex items-center gap-1 py-0.5"><span className="flex-1 truncate">{b.name}</span><button className={btn} onClick={() => onFly(b.lat, b.lon, b.name)}>Go</button></div>
        ))}
        <button className={btn + " mt-1"} onClick={() => update((d) => { d.world.bookmarks.push({ ...d.world.location }); })}>+ Bookmark current</button>
      </Section>
      <Section title="Annotations / boundaries" right={<button className={btn} onClick={() => update((d) => { d.world.annotations.push({ id: uid("an"), label: "Marker", lat: d.world.location.lat, lon: d.world.location.lon, color: "#22d3ee" }); })}>+</button>}>
        {world.annotations.map((a, i) => (
          <div key={a.id} className="grid grid-cols-[1fr_60px_60px_24px_20px] gap-1 py-0.5 items-center">
            <input className={inp} value={a.label} onChange={(e) => update((d) => { d.world.annotations[i].label = e.target.value; })} />
            <Num value={a.lat} step={0.01} onChange={(v) => update((d) => { d.world.annotations[i].lat = v; })} />
            <Num value={a.lon} step={0.01} onChange={(v) => update((d) => { d.world.annotations[i].lon = v; })} />
            <input type="color" value={a.color} onChange={(e) => update((d) => { d.world.annotations[i].color = e.target.value; })} className="w-6 h-6 bg-transparent" />
            <button onClick={() => update((d) => { d.world.annotations.splice(i, 1); })} className="text-zinc-500 hover:text-red-400">✕</button>
          </div>
        ))}
      </Section>
      <Section title="Roads (carved into terrain)">
        {world.roads.map((r, i) => (
          <div key={r.id} className="space-y-1 mb-2">
            <Row label="Name"><input className={inp} value={r.name} onChange={(e) => update((d) => { d.world.roads[i].name = e.target.value; })} /></Row>
            <Row label="Width (m)"><Num value={r.width} step={0.5} onChange={(v) => update((d) => { d.world.roads[i].width = Math.max(3, v); })} /></Row>
            <textarea className={inp + " h-20 py-1"} defaultValue={r.points.map((p) => p.join(",")).join("; ")} onBlur={(e) => {
              const pts = e.target.value.split(";").map((s) => s.split(",").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)) as [number, number][];
              if (pts.length >= 2) update((d) => { d.world.roads[i].points = pts; });
            }} />
            <div className="text-[10px] text-zinc-500">Control points “x,z; x,z” in meters (East, South). Blur to apply.</div>
          </div>
        ))}
      </Section>
      <Section title="Environment keys (time of day, weather)" right={<button className={btn} onClick={() => update((d) => { const last = [...d.world.env].sort((a, b) => Math.abs(a.t - time) - Math.abs(b.t - time))[0]; d.world.env.push({ ...(last ?? { timeOfDay: 16, fog: 0.001, dust: 0.1, rain: 0, wind: 0.3, exposure: 1 }), t: +time.toFixed(2) }); })}>+ Key @ playhead</button>}>
        <div className="grid grid-cols-[38px_repeat(6,1fr)_14px] gap-0.5 text-[9px] text-zinc-500 mb-0.5"><span>t</span><span>hour</span><span>fog</span><span>dust</span><span>rain</span><span>wind</span><span>exp</span><span /></div>
        {[...world.env].map((k, i) => (
          <div key={i} className="grid grid-cols-[38px_repeat(6,1fr)_14px] gap-0.5 py-0.5">
            <Num value={k.t} step={0.5} onChange={(v) => update((d) => { d.world.env[i].t = v; })} />
            <Num value={k.timeOfDay} step={0.1} onChange={(v) => update((d) => { d.world.env[i].timeOfDay = v; })} />
            <Num value={k.fog} step={0.0002} onChange={(v) => update((d) => { d.world.env[i].fog = v; })} />
            <Num value={k.dust} step={0.05} onChange={(v) => update((d) => { d.world.env[i].dust = v; })} />
            <Num value={k.rain} step={0.1} onChange={(v) => update((d) => { d.world.env[i].rain = v; })} />
            <Num value={k.wind} step={0.1} onChange={(v) => update((d) => { d.world.env[i].wind = v; })} />
            <Num value={k.exposure} step={0.05} onChange={(v) => update((d) => { d.world.env[i].exposure = v; })} />
            <button onClick={() => update((d) => { d.world.env.splice(i, 1); })} className="text-zinc-500 hover:text-red-400">✕</button>
          </div>
        ))}
      </Section>
    </div>
  );
}

// =================================================================== INSPECTOR
export function Inspector() {
  const project = useStudio((s) => s.project);
  const selectedId = useStudio((s) => s.selectedId);
  const selectedClip = useStudio((s) => s.selectedClip);
  const time = useStudio((s) => s.time);
  const notes = useStudio((s) => s.notes);
  const st = useStudio.getState();
  const e = project.entities.find((x) => x.id === selectedId);
  const track = selectedClip ? project.tracks.find((t) => t.id === selectedClip.trackId) : undefined;
  const clip = track?.clips.find((c) => c.id === selectedClip?.clipId);
  const P = (k: string, v: unknown) => e && st.patchEntityProps(e.id, { [k]: v });
  const entOpts = (kinds?: string[]): [string, string][] => [["", "—"], ...project.entities.filter((x) => !kinds || kinds.includes(x.kind)).map((x) => [x.id, x.name] as [string, string])];
  const eng = engineRef.current;

  return (
    <div className="w-80 shrink-0 border-l border-white/10 bg-[#0e1118] overflow-auto">
      {clip && track && (
        <Section title={`Clip · ${TRACK_SPECS[track.type].label}`} right={<button className={btn} onClick={() => st.removeClip(track.id, clip.id)}>Delete</button>}>
          <Row label="Kind"><Sel value={clip.kind} options={TRACK_SPECS[track.type].kinds} onChange={(v) => st.patchClip(track.id, clip.id, { kind: v })} /></Row>
          <Row label="Start / Dur"><Num value={clip.start} onChange={(v) => st.patchClip(track.id, clip.id, { start: Math.max(0, v) })} /><Num value={clip.duration} onChange={(v) => st.patchClip(track.id, clip.id, { duration: Math.max(0.1, v) })} /></Row>
          {track.type === "animation" && (<>
            <Row label="Move to (x,z)">
              <input type="checkbox" checked={!!clip.params.to} onChange={(ev) => st.patchClip(track.id, clip.id, { params: { to: ev.target.checked ? [0, 0] : undefined } })} />
              {clip.params.to && <><Num value={clip.params.to[0]} onChange={(v) => st.patchClip(track.id, clip.id, { params: { to: [v, clip.params.to[1]] } })} /><Num value={clip.params.to[1]} onChange={(v) => st.patchClip(track.id, clip.id, { params: { to: [clip.params.to[0], v] } })} /></>}
            </Row>
            <Row label="Face (deg)"><Num value={clip.params.face ?? 0} step={5} onChange={(v) => st.patchClip(track.id, clip.id, { params: { face: v } })} /></Row>
          </>)}
          {track.type === "dialogue" && (<>
            <textarea className={inp + " h-16 py-1"} value={clip.params.text ?? ""} onChange={(ev) => st.patchClip(track.id, clip.id, { params: { text: ev.target.value } })} />
            <Row label="Expression"><Sel value={clip.params.expression ?? ""} options={["", "Surprised", "Angry", "Sad"]} onChange={(v) => st.patchClip(track.id, clip.id, { params: { expression: v } })} /></Row>
            <Row label="Voice pitch"><Num value={clip.params.pitch ?? 1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { pitch: v } })} /></Row>
            <div className="text-[10px] text-zinc-500">Lip-sync visemes are derived from the text and locked to the clip time; voice uses the browser speech engine.</div>
          </>)}
          {track.type === "vehicle" && clip.kind === "drive" && (<>
            <Row label="Road"><Sel value={clip.params.roadId ?? ""} options={project.world.roads.map((r) => [r.id, r.name] as [string, string])} onChange={(v) => st.patchClip(track.id, clip.id, { params: { roadId: v } })} /></Row>
            <Row label="Speed (m/s)"><Num value={clip.params.speed ?? 20} step={1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { speed: v } })} /></Row>
            <div className="text-[10px] text-zinc-500">≈ {((clip.params.speed ?? 20) * 3.6).toFixed(0)} km/h · pure-pursuit autopilot steers the physical vehicle.</div>
          </>)}
          {track.type === "vfx" && (<>
            <Row label="Position">{[0, 1, 2].map((i) => <Num key={i} value={(clip.params.position ?? [0, 0, 0])[i]} onChange={(v) => { const p = [...(clip.params.position ?? [0, 0, 0])]; p[i] = v; st.patchClip(track.id, clip.id, { params: { position: p } }); }} />)}</Row>
            {clip.kind === "explosion" && <Row label="Power"><Num value={clip.params.power ?? 1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { power: v } })} /></Row>}
            {clip.kind !== "explosion" && <Row label="Size"><Num value={clip.params.size ?? 1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { size: v } })} /></Row>}
            {clip.kind === "explosion" && <Row label="Trigger by"><Sel value={clip.params.triggerEntity ?? ""} options={entOpts(["vehicle", "character"])} onChange={(v) => st.patchClip(track.id, clip.id, { params: { triggerEntity: v || undefined } })} /></Row>}
            {clip.kind === "explosion" && clip.params.triggerEntity && <Row label="Radius (m)"><Num value={clip.params.triggerRadius ?? 15} step={1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { triggerRadius: v } })} /></Row>}
            {clip.kind !== "explosion" && <Row label="Link to event"><Sel value={clip.params.linkTo ?? ""} options={[["", "— (use clip time)"], ...project.tracks.flatMap((t) => t.clips.filter((c) => c.kind === "explosion").map((c) => [c.id, `explosion ${c.id}`] as [string, string]))]} onChange={(v) => st.patchClip(track.id, clip.id, { params: { linkTo: v || undefined } })} /></Row>}
            {eng?.bakeResult?.resolved[clip.id] !== undefined && <div className="text-[10px] text-emerald-400">⚡ resolved by simulation at {eng.bakeResult.resolved[clip.id].toFixed(2)}s</div>}
          </>)}
          {track.type === "camera" && (<>
            <Row label="Camera"><Sel value={clip.params.cameraId ?? ""} options={entOpts(["camera"])} onChange={(v) => st.patchClip(track.id, clip.id, { params: { cameraId: v } })} /></Row>
            <Row label="Blend (s)"><Num value={clip.params.blend ?? 0} onChange={(v) => st.patchClip(track.id, clip.id, { params: { blend: Math.max(0, v) } })} /></Row>
          </>)}
          {track.type === "audio" && clip.kind === "score" && (<>
            <Row label="BPM"><Num value={clip.params.bpm ?? 96} step={1} onChange={(v) => st.patchClip(track.id, clip.id, { params: { bpm: v } })} /></Row>
            <Row label="Volume"><Num value={clip.params.volume ?? 0.5} onChange={(v) => st.patchClip(track.id, clip.id, { params: { volume: v } })} /></Row>
            <div className="text-[10px] text-zinc-500">Procedural score; intensity follows the drama (drive → explosion).</div>
          </>)}
          {track.type === "audio" && clip.kind === "sample" && (<>
            <Row label="File"><span className="truncate text-zinc-300">{clip.params.name ?? clip.params.url}</span></Row>
            <Row label="Volume"><Num value={clip.params.volume ?? 0.8} onChange={(v) => st.patchClip(track.id, clip.id, { params: { volume: v } })} /></Row>
          </>)}
        </Section>
      )}
      {!e && !clip && (
        <Section title="Inspector">
          <div className="text-zinc-500 text-[11px] leading-relaxed">Select an entity (Outliner or click in Editor view) or a clip on the timeline.<br /><br />Every system reads the same document: animation, physics bake, VFX compile, audio and cameras are all functions of time — scrub anywhere and the world is exact.</div>
        </Section>
      )}
      {e && (<>
        <Section title={`${KIND_ICON[e.kind]} ${e.kind}`} right={<button className={btn} onClick={() => st.removeEntity(e.id)}>Delete</button>}>
          <Row label="Name"><input className={inp} value={e.name} onChange={(ev) => st.patchEntity(e.id, { name: ev.target.value })} /></Row>
          {e.assetId && <Row label="Asset"><span className="text-zinc-300">{e.assetId}</span></Row>}
          <Row label="Position">{[0, 1, 2].map((i) => <Num key={i} value={e.position[i]} onChange={(v) => { const p = [...e.position] as Vec3; p[i] = v; st.patchEntity(e.id, { position: p }); }} />)}</Row>
          <Row label="Yaw / Scale"><Num value={e.yaw} step={5} onChange={(v) => st.patchEntity(e.id, { yaw: v })} /><Num value={e.scale} step={0.05} onChange={(v) => st.patchEntity(e.id, { scale: Math.max(0.05, v) })} /></Row>
          <div className="flex gap-1 mt-1"><button className={btn} onClick={() => { eng?.frameSelected(); useStudio.setState({ viewMode: "editor" }); }}>Frame (F)</button></div>
        </Section>
        {e.kind === "character" && (
          <Section title="Character">
            <Row label="Look at"><Sel value={e.props.lookAt ?? "none"} options={[["none", "none"], ["camera", "active camera"], ...project.entities.filter((x) => x.id !== e.id && x.kind !== "camera").map((x) => [x.id, x.name] as [string, string])]} onChange={(v) => P("lookAt", v)} /></Row>
            <div className="text-[10px] text-zinc-500 mt-1">Action vocabulary (resolved per rig; Mixamo-family rigs share a retargeted clip library):</div>
            <div className="flex flex-wrap gap-1 mt-1">{ACTIONS.map((a) => <span key={a} className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 text-[10px]">{a}</span>)}</div>
            <button className={btn + " mt-2"} onClick={() => {
              const tr = project.tracks.find((t) => t.type === "dialogue" && t.targetId === e.id);
              st.update((d) => {
                let t = d.tracks.find((x) => x.id === tr?.id);
                if (!t) { t = { id: uid("trk"), type: "dialogue", name: `${e.name} · Dialogue`, targetId: e.id, clips: [] }; d.tracks.push(t); }
                t.clips.push({ id: uid("clip"), kind: "say", start: +time.toFixed(2), duration: 2.5, params: { text: "New line of dialogue.", expression: "", pitch: 1 } });
              });
            }}>+ Dialogue line @ playhead</button>
          </Section>
        )}
        {e.kind === "vehicle" && (
          <Section title="Vehicle dynamics">
            <Row label="Paint"><input type="color" value={e.props.color ?? "#a3121b"} onChange={(ev) => P("color", ev.target.value)} className="w-8 h-6 bg-transparent" /></Row>
            <Row label="Snap to road"><Sel value={e.props.snapToRoad ?? ""} options={[["", "— free"], ...project.world.roads.map((r) => [r.id, r.name] as [string, string])]} onChange={(v) => P("snapToRoad", v)} /></Row>
            <Row label="Mass (kg)"><Num value={e.props.mass ?? 1400} step={50} onChange={(v) => P("mass", v)} /></Row>
            <Row label="Engine (N)"><Num value={e.props.enginePower ?? 9000} step={250} onChange={(v) => P("enginePower", v)} /></Row>
            <Row label="Max steer °"><Num value={e.props.maxSteer ?? 32} step={1} onChange={(v) => P("maxSteer", v)} /></Row>
            <Row label="Suspension k"><Num value={e.props.stiffness ?? 34} step={1} onChange={(v) => P("stiffness", v)} /></Row>
            <Row label="Tyre friction"><Num value={e.props.friction ?? 2.4} step={0.1} onChange={(v) => P("friction", v)} /></Row>
            <VehicleTelemetry id={e.id} time={time} />
          </Section>
        )}
        {e.kind === "prop" && (
          <Section title="Rigid bodies">
            <Row label="Shape"><Sel value={e.props.shape ?? "crateStack"} options={["crateStack", "crate", "barrels"]} onChange={(v) => P("shape", v)} /></Row>
            <Row label="Size / Layers"><Num value={e.props.size ?? 1} onChange={(v) => P("size", v)} /><Num value={e.props.layers ?? 3} step={1} onChange={(v) => P("layers", Math.round(v))} /></Row>
            <Row label="Mass (kg)"><Num value={e.props.mass ?? 50} step={5} onChange={(v) => P("mass", v)} /></Row>
          </Section>
        )}
        {e.kind === "camera" && (
          <Section title="Camera rig">
            <Row label="Mode"><Sel value={e.props.mode ?? "static"} options={[...CAMERA_MODES]} onChange={(v) => P("mode", v)} /></Row>
            <Row label="Target"><Sel value={e.props.targetId ?? ""} options={entOpts(["character", "vehicle", "prop", "emitter"])} onChange={(v) => P("targetId", v || undefined)} /></Row>
            <Row label="FOV / Shake"><Num value={e.props.fov ?? 50} step={1} onChange={(v) => P("fov", v)} /><Num value={e.props.shake ?? 0} step={0.02} onChange={(v) => P("shake", v)} /></Row>
            {(e.props.mode === "orbit" || e.props.mode === "aerial") && <Row label="R / H / °/s"><Num value={e.props.radius ?? 8} onChange={(v) => P("radius", v)} /><Num value={e.props.height ?? 2} onChange={(v) => P("height", v)} /><Num value={e.props.speed ?? 10} onChange={(v) => P("speed", v)} /></Row>}
            {e.props.mode === "closeup" && <Row label="Dist / Angle"><Num value={e.props.distance ?? 2.5} onChange={(v) => P("distance", v)} /><Num value={e.props.angle ?? 25} step={5} onChange={(v) => P("angle", v)} /></Row>}
            {(e.props.mode === "chase" || e.props.mode === "tracking") && <Row label="Offset f/u/l">{[0, 1, 2].map((i) => <Num key={i} value={(e.props.offset ?? [-7, 2, 0])[i]} onChange={(v) => { const o = [...(e.props.offset ?? [-7, 2, 0])]; o[i] = v; P("offset", o); }} />)}</Row>}
            {e.props.mode === "chase" && <Row label="Lag (s)"><Num value={e.props.lag ?? 0.25} step={0.05} onChange={(v) => P("lag", v)} /></Row>}
            <div className="flex gap-1 mt-2 flex-wrap">
              <button className={btn} onClick={() => { if (eng) { eng.previewCam = eng.previewCam === e.id ? null : e.id; } useStudio.setState({ viewMode: "director" }); }}>{eng?.previewCam === e.id ? "Stop piloting" : "👁 Look through"}</button>
              <button className={btn} onClick={() => st.update((d) => {
                let tr = d.tracks.find((t) => t.type === "camera");
                if (!tr) { tr = { id: uid("trk"), type: "camera", name: "Camera Cuts", clips: [] }; d.tracks.unshift(tr); }
                const t0 = +time.toFixed(2);
                tr.clips = tr.clips.flatMap((c) => (c.start < t0 + 3 && c.start + c.duration > t0 ? (c.start < t0 ? [{ ...c, duration: +(t0 - c.start).toFixed(2) }] : []) : [c]));
                tr.clips.push({ id: uid("clip"), kind: "shot", start: t0, duration: 3, params: { cameraId: e.id, blend: 0 } });
              })}>+ Cut @ playhead</button>
            </div>
          </Section>
        )}
        {e.kind === "emitter" && (
          <Section title="Emitter">
            <Row label="Type"><Sel value={e.props.type ?? "fire"} options={["fire", "smoke"]} onChange={(v) => P("type", v)} /></Row>
            <Row label="Rate / Size"><Num value={e.props.rate ?? 60} step={5} onChange={(v) => P("rate", v)} /><Num value={e.props.size ?? 1} onChange={(v) => P("size", v)} /></Row>
          </Section>
        )}
        {e.kind === "light" && (
          <Section title="Light">
            <Row label="Color"><input type="color" value={e.props.color ?? "#ffffff"} onChange={(ev) => P("color", ev.target.value)} className="w-8 h-6 bg-transparent" /></Row>
            <Row label="Intensity"><Num value={e.props.intensity ?? 20} step={1} onChange={(v) => P("intensity", v)} /></Row>
            <Row label="Range / Flicker"><Num value={e.props.distance ?? 30} step={1} onChange={(v) => P("distance", v)} /><Num value={e.props.flicker ?? 0} step={0.1} onChange={(v) => P("flicker", v)} /></Row>
          </Section>
        )}
      </>)}
      {notes.length > 0 && (
        <Section title="AI Director notes" right={<button className={btn} onClick={() => useStudio.setState({ notes: [] })}>clear</button>}>
          <div className="space-y-0.5 text-[10.5px] text-zinc-400 font-mono">{notes.map((n, i) => <div key={i}>{n}</div>)}</div>
        </Section>
      )}
    </div>
  );
}

function VehicleTelemetry({ id, time }: { id: string; time: number }) {
  const eng = engineRef.current;
  const rig = eng?.rigs.get(id);
  const vt = eng?.bakeResult?.vehicles.get(id);
  if (!rig || !vt || !eng?.bakeResult) return <div className="text-[10px] text-zinc-500 mt-2">Rig/bake pending…</div>;
  const dt = eng.bakeResult.dt;
  const speed = sampleScalar(vt.speed, dt, time);
  const { rpm, gear } = AudioSystem.rpm(speed);
  const steer = sampleScalar(vt.steer, dt, time);
  return (
    <div className="mt-2 space-y-1">
      <div className="grid grid-cols-4 gap-1 text-center font-mono">
        {[["km/h", (Math.abs(speed) * 3.6).toFixed(0)], ["rpm", rpm.toFixed(0)], ["gear", String(gear)], ["steer°", ((steer * 180) / Math.PI).toFixed(1)]].map(([k, v]) => (
          <div key={k} className="rounded bg-black/40 py-1"><div className="text-amber-300 text-[13px]">{v}</div><div className="text-[9px] text-zinc-500">{k}</div></div>
        ))}
      </div>
      <div className="text-[10px] text-zinc-500">Auto-rigged wheels (physics frame, m):</div>
      {rig.wheels.map((w, i) => {
        const susp = sampleScalar(vt.susp, dt, time, vt.nW, i);
        const contact = vt.contact[Math.min(vt.contact.length / vt.nW - 1, Math.round(time / dt)) * vt.nW + i];
        return (
          <div key={i} className="flex gap-2 font-mono text-[10px]">
            <span className="w-16 truncate text-zinc-300">{w.node}</span><span className="text-zinc-500">{w.front ? "F" : "R"}{w.left ? "L" : "R"}</span><span>r={w.radius.toFixed(2)}</span>
            <span>susp {susp.toFixed(2)}</span><span className={contact ? "text-emerald-400" : "text-red-400"}>{contact ? "●" : "○"}</span>
          </div>
        );
      })}
    </div>
  );
}
