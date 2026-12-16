import type { Clip, EnvKey, Entity, Project, Track, TrackType } from "./types";
import { LOOPING_ACTIONS } from "./assets";

export const DEG = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};
export function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function tracksFor(p: Project, type: TrackType, targetId?: string): Track[] {
  return p.tracks.filter((t) => t.type === type && !t.muted && (targetId === undefined || t.targetId === targetId));
}
export function sortedClips(t: Track | undefined): Clip[] {
  return t ? [...t.clips].sort((a, b) => a.start - b.start) : [];
}
export function clipAt(clips: Clip[], t: number): Clip | undefined {
  let found: Clip | undefined;
  for (const c of clips) if (c.start <= t && t < c.start + c.duration) found = c;
  return found;
}

// ------------------------------------------------------------------ characters
export interface CharLayer {
  action: string;
  time: number; // seconds into the action (before speed scaling)
  weight: number;
  speed: number; // locomotion speed m/s (0 for in-place actions)
  loop: boolean;
}
export interface CharState {
  x: number;
  z: number;
  yaw: number; // radians, 0 = facing +z
  layers: CharLayer[];
  speed: number;
  speech: { text: string; u: number; open: number; expression: string; clipId: string } | null;
}

const FADE = 0.32;

export function evalCharacter(p: Project, e: Entity, t: number): CharState {
  const clips = sortedClips(tracksFor(p, "animation", e.id)[0]);
  let x = e.position[0], z = e.position[2], yaw = e.yaw * DEG;
  let speed = 0;
  for (const c of clips) {
    if (c.start > t) break;
    const to = c.params.to as [number, number] | undefined;
    const local = t - c.start;
    if (to) {
      const dx = to[0] - x, dz = to[1] - z, dist = Math.hypot(dx, dz);
      const target = dist > 0.05 ? Math.atan2(dx, dz) : yaw;
      if (local >= c.duration) {
        x = to[0];
        z = to[1];
        yaw = target;
      } else {
        const u = local / c.duration;
        x += dx * u;
        z += dz * u;
        yaw = lerpAngle(yaw, target, smooth(0, 0.45, local));
        speed = dist / c.duration;
      }
    } else if (typeof c.params.face === "number") {
      yaw = lerpAngle(yaw, c.params.face * DEG, smooth(0, 0.6, Math.min(local, c.duration)));
    }
  }
  const layers: CharLayer[] = [];
  const cur = clipAt(clips, t);
  const mk = (c: Clip, w: number): CharLayer => {
    const to = c.params.to as [number, number] | undefined;
    let sp = 0;
    if (to) {
      // recompute this clip's own travel speed
      let sx = e.position[0], sz = e.position[2];
      for (const k of clips) {
        if (k === c) break;
        if (k.params.to) [sx, sz] = k.params.to;
      }
      sp = Math.hypot(to[0] - sx, to[1] - sz) / c.duration;
    }
    return { action: c.kind, time: Math.max(0, t - c.start), weight: w, speed: sp, loop: LOOPING_ACTIONS.has(c.kind) };
  };
  if (cur) {
    const idx = clips.indexOf(cur);
    const prev = idx > 0 ? clips[idx - 1] : undefined;
    const w = prev && prev.start + prev.duration >= cur.start - 0.05 ? smooth(0, FADE, t - cur.start) : 1;
    if (prev && w < 1) layers.push(mk(prev, 1 - w));
    layers.push(mk(cur, w));
  } else {
    const last = [...clips].reverse().find((c) => c.start + c.duration <= t);
    if (last && !LOOPING_ACTIONS.has(last.kind)) {
      const w = smooth(0, FADE, t - (last.start + last.duration));
      layers.push({ ...mk(last, 1 - w), time: last.duration });
      layers.push({ action: "idle", time: t, weight: w, speed: 0, loop: true });
    } else if (last) layers.push({ ...mk(last, 1), speed: 0 });
    else layers.push({ action: "idle", time: t, weight: 1, speed: 0, loop: true });
  }
  // dialogue
  let speech: CharState["speech"] = null;
  const dclip = clipAt(sortedClips(tracksFor(p, "dialogue", e.id)[0]), t);
  if (dclip) {
    const u = (t - dclip.start) / dclip.duration;
    speech = { text: String(dclip.params.text || ""), u, open: visemeOpen(String(dclip.params.text || ""), u), expression: String(dclip.params.expression || ""), clipId: dclip.id };
  }
  return { x, z, yaw, layers, speed, speech };
}

/** Text-driven viseme estimation: vowels open the jaw, bilabials close it, punctuation rests. */
export function visemeOpen(text: string, u: number): number {
  if (!text) return 0;
  const n = text.length;
  const f = clamp(u, 0, 1) * n;
  const val = (ch: string | undefined) => {
    if (!ch) return 0;
    const c = ch.toLowerCase();
    if ("aeiouyاوي".includes(c)) return c === "a" || c === "ا" ? 1 : 0.75;
    if ("mbp".includes(c)) return 0.02;
    if (/[a-z\u0600-\u06ff]/.test(c)) return 0.35;
    return 0.04;
  };
  const i = Math.floor(f), fr = f - i;
  const a = val(text[i]), b = val(text[i + 1]);
  const env = Math.min(1, u * 12, (1 - u) * 10);
  return clamp((a + (b - a) * fr * fr * (3 - 2 * fr)) * env, 0, 1);
}

// ------------------------------------------------------------------ environment
export function evalEnv(p: Project, t: number): EnvKey {
  const keys = [...p.world.env].sort((a, b) => a.t - b.t);
  if (!keys.length) return { t, timeOfDay: 16, fog: 0.001, dust: 0.1, rain: 0, wind: 0.3, exposure: 1 };
  if (t <= keys[0].t) return { ...keys[0], t };
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t <= b.t) {
      const u = smooth(a.t, b.t, t);
      const l = (x: number, y: number) => x + (y - x) * u;
      return { t, timeOfDay: l(a.timeOfDay, b.timeOfDay), fog: l(a.fog, b.fog), dust: l(a.dust, b.dust), rain: l(a.rain, b.rain), wind: l(a.wind, b.wind), exposure: l(a.exposure, b.exposure) };
    }
  }
  return { ...keys[keys.length - 1], t };
}

/** Solar ephemeris (NOAA simplified): elevation/azimuth from lat, lon, date & local solar time. */
export function solarPosition(lat: number, dateISO: string, solarHours: number) {
  const d = new Date(dateISO + "T00:00:00Z");
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  const doy = Math.floor((d.getTime() - start) / 86400000);
  const decl = -23.44 * DEG * Math.cos(((2 * Math.PI) / 365) * (doy + 10));
  const ha = (solarHours - 12) * 15 * DEG;
  const la = lat * DEG;
  const sinEl = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
  const el = Math.asin(sinEl);
  const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(la)) / (Math.cos(el) * Math.cos(la) || 1e-6);
  let az = Math.acos(clamp(cosAz, -1, 1)); // from north
  if (ha > 0) az = 2 * Math.PI - az;
  return { elevation: el, azimuth: az };
}

// ------------------------------------------------------------------ shots
export function activeShot(p: Project, t: number) {
  const clips = sortedClips(tracksFor(p, "camera")[0]);
  const cur = clipAt(clips, t) ?? (clips.length && t >= clips[clips.length - 1].start ? clips[clips.length - 1] : clips[0]);
  if (!cur) return null;
  const idx = clips.indexOf(cur);
  const prev = idx > 0 ? clips[idx - 1] : undefined;
  const blend = Number(cur.params.blend || 0);
  const w = prev && blend > 0 ? smooth(0, blend, t - cur.start) : 1;
  return { clip: cur, prev, w };
}

/** Explosion / VFX burst times after event-trigger resolution by the physics bake. */
export function vfxTime(c: Clip, resolved: Record<string, number> | undefined) {
  return resolved?.[c.id] ?? c.start;
}
