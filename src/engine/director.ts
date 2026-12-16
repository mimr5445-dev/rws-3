/**
 * AI Cinematographer
 * Reads the semantic content of the timeline (dialogue, explosions, vehicle drives, gestures,
 * locomotion), scores dramatic beats, and plans a shot list with classic film grammar:
 * establishing → coverage, anticipation before impacts, reaction shots, 180° rule for dialogue,
 * shot-type variety and pacing that tightens with intensity. Output is ordinary, editable data.
 */
import type { Clip, Entity, Project } from "./types";
import { tracksFor, vfxTime } from "./evaluate";

interface Beat {
  t: number;
  dur: number;
  kind: "dialogue" | "explosion" | "vehicle" | "gesture" | "move";
  subject?: string;
  pos?: [number, number, number];
  importance: number;
  label: string;
}

export interface DirectorResult {
  cameras: Entity[];
  clips: Clip[];
  notes: string[];
}

export function planShots(p: Project, resolved: Record<string, number> = {}): DirectorResult {
  const ent = (id?: string) => p.entities.find((e) => e.id === id);
  const beats: Beat[] = [];
  for (const tr of tracksFor(p, "dialogue")) for (const c of tr.clips) beats.push({ t: c.start, dur: c.duration, kind: "dialogue", subject: tr.targetId, importance: 0.9, label: `"${String(c.params.text).slice(0, 28)}…"` });
  for (const tr of tracksFor(p, "vfx")) for (const c of tr.clips) if (c.kind === "explosion") beats.push({ t: vfxTime(c, resolved), dur: 3, kind: "explosion", pos: c.params.position, importance: 1, label: "explosion" });
  for (const tr of tracksFor(p, "vehicle")) for (const c of tr.clips) if (c.kind === "drive") beats.push({ t: c.start, dur: c.duration, kind: "vehicle", subject: tr.targetId, importance: 0.65, label: `${ent(tr.targetId)?.name} drives` });
  for (const tr of tracksFor(p, "animation"))
    for (const c of tr.clips) {
      if (c.kind === "idle") continue;
      const move = c.kind === "walk" || c.kind === "run";
      beats.push({ t: c.start, dur: c.duration, kind: move ? "move" : "gesture", subject: tr.targetId, importance: move ? (c.kind === "run" ? 0.6 : 0.4) : 0.55, label: `${ent(tr.targetId)?.name} ${c.kind}` });
    }
  beats.sort((a, b) => a.t - b.t);

  const cams = new Map<string, Entity>();
  const notes: string[] = [];
  const cam = (key: string, name: string, props: Entity["props"], position: [number, number, number] = [0, 2, 0]): string => {
    const id = `ai_${key}`;
    if (!cams.has(id)) cams.set(id, { id, name: `AI · ${name}`, kind: "camera", position, yaw: 0, scale: 1, props: { shake: 0.05, ...props } });
    return id;
  };
  const chars = p.entities.filter((e) => e.kind === "character");
  const centroid = chars.reduce((a, e) => [a[0] + e.position[0] / chars.length, a[1] + e.position[2] / chars.length], [0, 0]);
  const clips: Clip[] = [];
  let cursor = 0, n = 0, lastKind = "", lastSubject = "";
  const push = (cameraId: string, dur: number, why: string, blend = 0) => {
    dur = Math.max(1.2, Math.min(dur, p.duration - cursor));
    if (dur <= 0.05) return;
    clips.push({ id: `ai_clip_${n++}`, kind: "shot", start: +cursor.toFixed(2), duration: +dur.toFixed(2), params: { cameraId, blend } });
    notes.push(`${cursor.toFixed(1)}s ${cams.get(cameraId)?.name.replace("AI · ", "")}: ${why}`);
    cursor += dur;
  };

  // 1. establishing
  const firstImportant = beats.find((b) => b.importance >= 0.6)?.t ?? 4;
  const estId = cam("establish", "Establishing Crane", { mode: "crane", targetId: chars[0]?.id, fov: 42, keys: [{ t: 0, pos: [centroid[0] - 70, 65, centroid[1] + 80], look: [centroid[0], 0, centroid[1]] }, { t: Math.max(3, Math.min(5, firstImportant)), pos: [centroid[0] - 14, 7, centroid[1] + 20], look: [centroid[0], 1.5, centroid[1]] }] });
  push(estId, Math.max(3, Math.min(5, firstImportant)), "open wide to establish geography and characters");

  const sideOf = new Map<string, number>();
  while (cursor < p.duration - 0.5) {
    // explosion anticipation has priority
    const boom = beats.find((b) => b.kind === "explosion" && b.t > cursor && b.t - cursor < 2.2);
    if (boom && boom.pos) {
      const id = cam(`wide_${boom.t.toFixed(0)}`, "Impact Wide", { mode: "static", fov: 40, targetId: undefined, shake: 0.04 }, [boom.pos[0] + 26, 7, boom.pos[2] + 30]);
      cams.get(id)!.props.lookPos = boom.pos;
      cams.get(id)!.props.targetId = p.entities.filter((e) => e.kind === "prop").sort((a, b) => Math.hypot(a.position[0] - boom.pos![0], a.position[2] - boom.pos![2]) - Math.hypot(b.position[0] - boom.pos![0], b.position[2] - boom.pos![2]))[0]?.id;
      push(id, boom.t - cursor + 2.6, "anticipate the blast in a wide, hold through the impact");
      const near = chars.slice().sort((a, b) => Math.hypot(a.position[0] - boom.pos![0], a.position[2] - boom.pos![2]) - Math.hypot(b.position[0] - boom.pos![0], b.position[2] - boom.pos![2]))[0];
      if (near && cursor < p.duration - 1) push(cam(`react_${near.id}`, `Reaction ${near.name}`, { mode: "closeup", targetId: near.id, fov: 32, distance: 3, angle: -30, shake: 0.18 }), 2.2, `reaction shot on ${near.name}`);
      lastKind = "explosion";
      continue;
    }
    const active = beats.filter((b) => b.t <= cursor + 0.6 && b.t + b.dur > cursor + 0.3 && b.kind !== "explosion");
    active.sort((a, b) => b.importance - (b.subject === lastSubject ? 0.2 : 0) - (a.importance - (a.subject === lastSubject ? 0.2 : 0)));
    const b = active[0];
    if (!b) {
      const id = cam("aerial", "Aerial Orbit", { mode: "aerial", targetId: chars[0]?.id ?? p.entities[0]?.id, radius: 40, height: 26, speed: 9, fov: 48 });
      push(id, 4, "no dominant beat → slow aerial to breathe", 1);
      lastKind = "aerial";
      continue;
    }
    const subj = ent(b.subject);
    // pacing: never let a shot run over the start of a more important beat
    const preempt = beats.find((x) => x.t > cursor + 1.2 && x.importance > b.importance);
    const cap = (d: number) => (preempt ? Math.min(d, preempt.t - cursor - (preempt.kind === "explosion" ? 2.2 : 0.15)) : d);
    const pushCapped = (id: string, d: number, why: string, blend = 0) => push(id, Math.max(1.2, cap(d)), why, blend);
    if (b.kind === "dialogue" && subj) {
      const other = chars.filter((c) => c.id !== subj.id).sort((a, c) => Math.hypot(a.position[0] - subj.position[0], a.position[2] - subj.position[2]) - Math.hypot(c.position[0] - subj.position[0], c.position[2] - subj.position[2]))[0];
      const key = [subj.id, other?.id].sort().join("|");
      if (!sideOf.has(key)) sideOf.set(key, 1);
      const angle = 28 * sideOf.get(key)! * (subj.id < (other?.id ?? "") ? 1 : -1);
      push(cam(`cu_${subj.id}`, `CU ${subj.name}`, { mode: "closeup", targetId: subj.id, fov: 30, distance: 2.6, angle, shake: 0.06 }), b.t + b.dur - cursor + 0.25, `close-up on speaker, ${Math.abs(angle)}° off-axis on the same side of the line (180° rule)`);
    } else if (b.kind === "vehicle" && subj) {
      const variants = [
        { key: "chase", name: `Chase ${subj.name}`, props: { mode: "chase", offset: [-7.5, 2.2, 0], lag: 0.25, fov: 58, shake: 0.12 }, why: "chase cam sells speed" },
        { key: "track", name: `Low Track ${subj.name}`, props: { mode: "tracking", offset: [0, 0.7, 13], fov: 34, shake: 0.05 }, why: "long-lens low tracking for parallax" },
        { key: "front", name: `Front Bumper ${subj.name}`, props: { mode: "chase", offset: [9, 0.9, 1.5], lag: 0, fov: 45, shake: 0.1 }, why: "frontal angle to show the driver line" },
        { key: "fpv", name: `Hood Cam ${subj.name}`, props: { mode: "fpv", fov: 70, shake: 0.15 }, why: "subjective POV raises tension" },
      ];
      const v = variants[(lastKind === "vehicle" ? n : n + 1) % variants.length];
      push(cam(`${v.key}_${subj.id}`, v.name, { ...v.props, targetId: subj.id }), 3.4, v.why);
    } else if (subj) {
      const orbit = b.kind === "move" && b.importance > 0.5;
      push(cam(`${orbit ? "orbit" : "med"}_${subj.id}`, `${orbit ? "Orbit" : "Medium"} ${subj.name}`, orbit ? { mode: "orbit", targetId: subj.id, radius: 6, height: 1.8, speed: 20, fov: 45 } : { mode: "closeup", targetId: subj.id, fov: 38, distance: 4.5, angle: 35 }), Math.min(3.5, b.t + b.dur - cursor + 0.3), b.label);
    }
    lastKind = b.kind;
    lastSubject = b.subject ?? "";
  }
  return { cameras: [...cams.values()], clips, notes };
}
