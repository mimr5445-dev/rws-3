"use client";
import { useEffect, useRef, useState } from "react";
import { TRACK_SPECS, uid, type Clip, type Track, type TrackType } from "@/engine/types";
import { engineRef, useStudio } from "./store";

const LABEL_W = 190;
const ROW_H = 30;
const btn = "px-2 h-6 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] whitespace-nowrap";

const fmt = (t: number) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}`;

function defaultParams(track: Track, kind: string, project: ReturnType<typeof useStudio.getState>["project"]) {
  if (track.type === "camera") return { cameraId: project.entities.find((e) => e.kind === "camera")?.id ?? "", blend: 0 };
  if (track.type === "vehicle" && kind === "drive") return { roadId: project.world.roads[0]?.id ?? "", speed: 20 };
  if (track.type === "dialogue") return { text: "New line.", expression: "", pitch: 1 };
  if (track.type === "vfx") return { position: [0, 0, 20], power: 1, size: 1 };
  if (track.type === "audio") return { bpm: 96, volume: 0.5, mood: "tension" };
  return {};
}

export function Timeline({ onTogglePlay }: { onTogglePlay: () => void }) {
  const project = useStudio((s) => s.project);
  const time = useStudio((s) => s.time);
  const playing = useStudio((s) => s.playing);
  const zoom = useStudio((s) => s.zoom);
  const rate = useStudio((s) => s.rate);
  const loop = useStudio((s) => s.loop);
  const selectedClip = useStudio((s) => s.selectedClip);
  const st = useStudio.getState();
  const [drag, setDrag] = useState<{ trackId: string; clipId: string; start: number; duration: number } | null>(null);
  const [newTrack, setNewTrack] = useState<{ type: TrackType; target: string }>({ type: "animation", target: "" });
  const scrubbing = useRef(false);
  const lanes = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    const prev = e.cb.onBake;
    e.cb.onBake = (b) => { prev?.(b); force((n) => n + 1); };
  }, []);
  const bake = engineRef.current?.bakeResult;
  const W = project.duration * zoom;

  const seekFromEvent = (clientX: number) => {
    const el = lanes.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const t = Math.max(0, Math.min(project.duration, (clientX - r.left - LABEL_W + el.scrollLeft) / zoom));
    engineRef.current?.seek(t);
    useStudio.setState({ time: t });
  };
  useEffect(() => {
    const move = (e: PointerEvent) => { if (scrubbing.current) seekFromEvent(e.clientX); };
    const up = () => { scrubbing.current = false; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  });

  const startClipDrag = (e: React.PointerEvent, track: Track, clip: Clip, mode: "move" | "resize") => {
    e.stopPropagation();
    const x0 = e.clientX;
    const s0 = clip.start, d0 = clip.duration;
    let cur = { trackId: track.id, clipId: clip.id, start: s0, duration: d0 };
    useStudio.setState({ selectedClip: { trackId: track.id, clipId: clip.id }, selectedId: track.targetId ?? null });
    const move = (ev: PointerEvent) => {
      const dt = Math.round(((ev.clientX - x0) / zoom) * 20) / 20;
      cur = mode === "move" ? { ...cur, start: Math.max(0, +(s0 + dt).toFixed(2)) } : { ...cur, duration: Math.max(0.2, +(d0 + dt).toFixed(2)) };
      setDrag(cur);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (cur.start !== s0 || cur.duration !== d0) st.patchClip(track.id, clip.id, { start: cur.start, duration: cur.duration });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const addClip = (track: Track, at: number) => {
    const kind = TRACK_SPECS[track.type].kinds[0];
    const id = uid("clip");
    st.update((d) => {
      d.tracks.find((t) => t.id === track.id)?.clips.push({ id, kind, start: +at.toFixed(2), duration: track.type === "camera" ? 3 : 2.5, params: defaultParams(track, kind, d) });
    });
    useStudio.setState({ selectedClip: { trackId: track.id, clipId: id } });
  };

  const ticks: number[] = [];
  const step = zoom > 60 ? 0.5 : zoom > 25 ? 1 : 2;
  for (let t = 0; t <= project.duration + 1e-6; t += step) ticks.push(+t.toFixed(2));

  return (
    <div className="h-[290px] shrink-0 border-t border-white/10 bg-[#0c0f15] flex flex-col">
      {/* transport */}
      <div className="h-9 flex items-center gap-2 px-3 border-b border-white/10">
        <button className={btn} onClick={() => { engineRef.current?.seek(0); useStudio.setState({ time: 0 }); }}>⏮</button>
        <button className={btn} onClick={() => engineRef.current?.seek(Math.max(0, time - 1 / project.fps))}>◀︎|</button>
        <button onClick={onTogglePlay} className="w-9 h-7 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-bold">{playing ? "❚❚" : "▶"}</button>
        <button className={btn} onClick={() => engineRef.current?.seek(Math.min(project.duration, time + 1 / project.fps))}>|▶︎</button>
        <button className={btn} onClick={() => { engineRef.current?.seek(project.duration); useStudio.setState({ time: project.duration }); }}>⏭</button>
        <div className="font-mono text-[13px] text-amber-300 w-28 text-center bg-black/40 rounded py-0.5">{fmt(time)}</div>
        <span className="text-zinc-500">/</span>
        <input type="number" className="w-14 bg-black/40 border border-white/10 rounded px-1 h-6 font-mono text-[11px]" value={project.duration} onChange={(e) => st.update((d) => { d.duration = Math.max(1, +e.target.value || 1); })} />
        <span className="text-zinc-500">s</span>
        <select className="bg-black/40 border border-white/10 rounded h-6 text-[11px]" value={rate} onChange={(e) => { const r = +e.target.value; engineRef.current?.setRate(r); useStudio.setState({ rate: r }); }}>
          {[0.1, 0.25, 0.5, 1, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
        <button className={`${btn} ${loop ? "text-amber-300" : ""}`} onClick={() => { const l = !loop; if (engineRef.current) engineRef.current.loop = l; useStudio.setState({ loop: l }); }}>⟲ Loop</button>
        <div className="flex items-center gap-1 ml-2"><span className="text-zinc-500">zoom</span><input type="range" min={12} max={120} value={zoom} onChange={(e) => useStudio.setState({ zoom: +e.target.value })} /></div>
        <div className="flex-1" />
        <select className="bg-black/40 border border-white/10 rounded h-6 text-[11px]" value={newTrack.type} onChange={(e) => setNewTrack({ ...newTrack, type: e.target.value as TrackType })}>
          {(Object.keys(TRACK_SPECS) as TrackType[]).map((t) => <option key={t} value={t}>{TRACK_SPECS[t].label}</option>)}
        </select>
        {["animation", "dialogue", "vehicle"].includes(newTrack.type) && (
          <select className="bg-black/40 border border-white/10 rounded h-6 text-[11px] max-w-32" value={newTrack.target} onChange={(e) => setNewTrack({ ...newTrack, target: e.target.value })}>
            <option value="">target…</option>
            {project.entities.filter((e) => (newTrack.type === "vehicle" ? e.kind === "vehicle" : e.kind === "character")).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        )}
        <button className={btn} onClick={() => {
          const needs = ["animation", "dialogue", "vehicle"].includes(newTrack.type);
          if (needs && !newTrack.target) return;
          const tgt = project.entities.find((e) => e.id === newTrack.target);
          st.update((d) => { d.tracks.push({ id: uid("trk"), type: newTrack.type, name: `${tgt ? tgt.name + " · " : ""}${TRACK_SPECS[newTrack.type].label}`, targetId: needs ? newTrack.target : undefined, clips: [] }); });
        }}>+ Track</button>
      </div>
      {/* lanes */}
      <div ref={lanes} className="flex-1 overflow-auto relative">
        <div style={{ width: LABEL_W + W + 60 }} className="relative">
          {/* ruler */}
          <div className="h-6 sticky top-0 z-20 flex bg-[#0c0f15] border-b border-white/10">
            <div style={{ width: LABEL_W }} className="sticky left-0 z-30 bg-[#0c0f15] border-r border-white/10 px-2 text-[10px] text-zinc-500 flex items-center">{project.fps} fps · {project.tracks.length} tracks</div>
            <div className="relative flex-1 cursor-ew-resize" onPointerDown={(e) => { scrubbing.current = true; seekFromEvent(e.clientX); }}>
              {ticks.map((t) => (
                <div key={t} className="absolute top-0 h-full border-l border-white/10" style={{ left: t * zoom }}>
                  {Number.isInteger(t) && <span className="absolute left-1 top-0.5 text-[9px] text-zinc-500 font-mono">{t}s</span>}
                </div>
              ))}
            </div>
          </div>
          {/* tracks */}
          {project.tracks.map((track) => {
            const spec = TRACK_SPECS[track.type];
            return (
              <div key={track.id} className="flex border-b border-white/5" style={{ height: ROW_H }}>
                <div style={{ width: LABEL_W }} className="sticky left-0 z-10 bg-[#10141c] border-r border-white/10 flex items-center gap-1.5 px-2 group">
                  <span className="w-1.5 h-4 rounded" style={{ background: spec.color }} />
                  <span className={`truncate flex-1 text-[11px] ${track.muted ? "text-zinc-600 line-through" : "text-zinc-300"}`}>{track.name}</span>
                  <button title="mute" className="text-[10px] text-zinc-500 hover:text-zinc-200" onClick={() => st.update((d) => { const t = d.tracks.find((x) => x.id === track.id); if (t) t.muted = !t.muted; })}>{track.muted ? "M" : "◉"}</button>
                  <button title="add clip at playhead" className="text-zinc-500 hover:text-amber-300" onClick={() => addClip(track, time)}>＋</button>
                  <button title="delete track" className="text-zinc-600 hover:text-red-400 opacity-0 group-hover:opacity-100" onClick={() => st.update((d) => { d.tracks = d.tracks.filter((x) => x.id !== track.id); })}>✕</button>
                </div>
                <div className="relative flex-1" onPointerDown={(e) => { scrubbing.current = true; seekFromEvent(e.clientX); }} onDoubleClick={(e) => { const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect(); addClip(track, (e.clientX - r.left) / zoom); }}>
                  {track.clips.map((c) => {
                    const d = drag && drag.clipId === c.id ? drag : c;
                    const resolved = track.type === "vfx" ? (c.params.linkTo ? bake?.resolved[c.params.linkTo] : bake?.resolved[c.id]) : undefined;
                    const sel = selectedClip?.clipId === c.id;
                    const camName = track.type === "camera" ? project.entities.find((e) => e.id === c.params.cameraId)?.name : undefined;
                    return (
                      <div key={c.id} onPointerDown={(e) => startClipDrag(e, track, c, "move")}
                        className={`absolute top-1 bottom-1 rounded-md px-1.5 overflow-hidden cursor-grab text-[10px] leading-[20px] text-black/85 font-semibold ${sel ? "ring-2 ring-white" : ""}`}
                        style={{ left: d.start * zoom, width: Math.max(6, d.duration * zoom - 1), background: `linear-gradient(180deg, ${spec.color}, ${spec.color}cc)`, opacity: track.muted ? 0.35 : 1 }}
                        title={`${c.kind} ${c.start.toFixed(2)}s → ${(c.start + c.duration).toFixed(2)}s`}>
                        <span className="truncate block">{camName ?? c.kind}{c.params.text ? ` “${c.params.text}”` : ""}{c.params.speed ? ` ${c.params.speed}m/s` : ""}{c.params.to ? " →" : ""}</span>
                        {resolved !== undefined && Math.abs(resolved - c.start) > 0.05 && <span className="absolute top-0 h-full w-0.5 bg-white" style={{ left: (resolved - c.start) * zoom }} title={`⚡ simulation fired at ${resolved.toFixed(2)}s`} />}
                        <div onPointerDown={(e) => startClipDrag(e, track, c, "resize")} className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-black/20 hover:bg-black/40" />
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {/* environment keys */}
          <div className="flex border-b border-white/5" style={{ height: ROW_H }}>
            <div style={{ width: LABEL_W }} className="sticky left-0 z-10 bg-[#10141c] border-r border-white/10 flex items-center gap-1.5 px-2"><span className="w-1.5 h-4 rounded bg-yellow-300" /><span className="text-[11px] text-zinc-300">Environment (sun · weather)</span></div>
            <div className="relative flex-1" onPointerDown={(e) => { scrubbing.current = true; seekFromEvent(e.clientX); }}>
              {project.world.env.map((k, i) => (
                <div key={i} className="absolute top-1/2 w-3 h-3 -ml-1.5 -mt-1.5 rotate-45 bg-yellow-300 border border-black cursor-pointer" style={{ left: k.t * zoom }} title={`t=${k.t}s · ${k.timeOfDay.toFixed(2)}h · dust ${k.dust} · rain ${k.rain}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    const x0 = e.clientX, t0 = k.t;
                    let nt = t0;
                    const move = (ev: PointerEvent) => { nt = Math.max(0, Math.min(project.duration, +(t0 + (ev.clientX - x0) / zoom).toFixed(2))); (e.target as HTMLDivElement).style.left = `${nt * zoom}px`; };
                    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); if (nt !== t0) st.update((d) => { d.world.env[i].t = nt; }); };
                    window.addEventListener("pointermove", move);
                    window.addEventListener("pointerup", up);
                  }} />
              ))}
            </div>
          </div>
          {/* simulation lane */}
          <div className="flex border-b border-white/5" style={{ height: ROW_H }}>
            <div style={{ width: LABEL_W }} className="sticky left-0 z-10 bg-[#10141c] border-r border-white/10 flex items-center gap-1.5 px-2"><span className="w-1.5 h-4 rounded bg-emerald-400" /><span className="text-[11px] text-zinc-300">Simulation (baked)</span><span className="text-[9px] text-zinc-500 ml-auto">{bake ? `${bake.impacts.length} hits` : "…"}</span></div>
            <div className="relative flex-1" onPointerDown={(e) => { scrubbing.current = true; seekFromEvent(e.clientX); }}>
              {bake && <div className="absolute inset-y-2 left-0 rounded bg-emerald-500/10 border border-emerald-500/20" style={{ width: bake.steps * bake.dt * zoom }} />}
              {bake?.impacts.map((im, i) => <div key={i} className="absolute bottom-1 w-0.5 bg-emerald-400" style={{ left: im.t * zoom, height: 4 + im.strength * 16 }} title={`impact ${im.entityId} @${im.t.toFixed(2)}s`} />)}
              {bake && Object.entries(bake.resolved).map(([id, t]) => <div key={id} className="absolute top-0.5 text-[11px] -ml-1.5" style={{ left: t * zoom }} title={`event ${id} fired at ${t.toFixed(2)}s`}>⚡</div>)}
            </div>
          </div>
          {/* playhead */}
          <div className="absolute top-0 bottom-0 w-px bg-amber-400 z-20 pointer-events-none" style={{ left: LABEL_W + time * zoom }}>
            <div className="w-2.5 h-2.5 bg-amber-400 rotate-45 -ml-[5px] -mt-0.5" />
          </div>
        </div>
      </div>
    </div>
  );
}
