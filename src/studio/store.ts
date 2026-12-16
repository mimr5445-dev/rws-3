"use client";
import { create } from "zustand";
import type { Engine, EngineEvent, EngineStats } from "@/engine/Engine";
import { cloneProject, createDemoProject, type Clip, type Entity, type Project, type Track } from "@/engine/types";
import type { AssetReport } from "@/engine/assets";

export const engineRef: { current: Engine | null } = { current: null };

export interface UploadedAsset {
  id: number;
  name: string;
  kind: string;
  mime: string;
  size: number;
  meta: { report?: AssetReport } | null;
}

interface State {
  project: Project;
  projectId: number | null;
  dirty: boolean;
  history: Project[];
  future: Project[];
  selectedId: string | null;
  selectedClip: { trackId: string; clipId: string } | null;
  time: number;
  playing: boolean;
  rate: number;
  loop: boolean;
  viewMode: "director" | "editor";
  mode: "scene" | "globe";
  stats: EngineStats | null;
  events: EngineEvent[];
  status: { text: string; busy: boolean };
  uploaded: UploadedAsset[];
  notes: string[];
  zoom: number; // timeline px per second

  set: (p: Partial<State>) => void;
  load: (p: Project, id: number | null) => void;
  update: (fn: (d: Project) => void) => void;
  undo: () => void;
  redo: () => void;
  patchEntity: (id: string, patch: Partial<Entity>, shift?: [number, number]) => void;
  patchEntityProps: (id: string, props: Record<string, unknown>) => void;
  addEntity: (e: Entity, tracks?: Track[]) => void;
  removeEntity: (id: string) => void;
  patchClip: (trackId: string, clipId: string, patch: Partial<Clip>) => void;
  removeClip: (trackId: string, clipId: string) => void;
  pushEvent: (e: EngineEvent) => void;
}

export const useStudio = create<State>((set, get) => ({
  project: createDemoProject(),
  projectId: null,
  dirty: false,
  history: [],
  future: [],
  selectedId: null,
  selectedClip: null,
  time: 0,
  playing: false,
  rate: 1,
  loop: true,
  viewMode: "director",
  mode: "scene",
  stats: null,
  events: [],
  status: { text: "Initializing engine…", busy: true },
  uploaded: [],
  notes: [],
  zoom: 38,

  set: (p) => set(p),
  load: (p, id) => set({ project: p, projectId: id, dirty: false, history: [], future: [], selectedId: null, selectedClip: null }),
  update: (fn) => {
    const cur = get().project;
    const next = cloneProject(cur);
    fn(next);
    set({ project: next, history: [...get().history.slice(-60), cur], future: [], dirty: true });
  },
  undo: () => {
    const h = get().history;
    if (!h.length) return;
    set({ project: h[h.length - 1], history: h.slice(0, -1), future: [get().project, ...get().future], dirty: true });
  },
  redo: () => {
    const f = get().future;
    if (!f.length) return;
    set({ project: f[0], future: f.slice(1), history: [...get().history, get().project], dirty: true });
  },
  patchEntity: (id, patch, shift) =>
    get().update((d) => {
      const e = d.entities.find((x) => x.id === id);
      if (!e) return;
      Object.assign(e, patch);
      if (shift)
        d.tracks.filter((t) => t.targetId === id).forEach((t) => t.clips.forEach((c) => {
          if (Array.isArray(c.params.to)) c.params.to = [+(c.params.to[0] + shift[0]).toFixed(2), +(c.params.to[1] + shift[1]).toFixed(2)];
        }));
    }),
  patchEntityProps: (id, props) =>
    get().update((d) => {
      const e = d.entities.find((x) => x.id === id);
      if (e) e.props = { ...e.props, ...props };
    }),
  addEntity: (e, tracks = []) =>
    get().update((d) => {
      d.entities.push(e);
      d.tracks.push(...tracks);
    }),
  removeEntity: (id) => {
    get().update((d) => {
      d.entities = d.entities.filter((e) => e.id !== id);
      d.tracks = d.tracks.filter((t) => t.targetId !== id);
      d.tracks.forEach((t) => { if (t.type === "camera") t.clips = t.clips.filter((c) => c.params.cameraId !== id); });
    });
    set({ selectedId: null });
  },
  patchClip: (trackId, clipId, patch) =>
    get().update((d) => {
      const c = d.tracks.find((t) => t.id === trackId)?.clips.find((x) => x.id === clipId);
      if (c) Object.assign(c, patch, patch.params ? { params: { ...c.params, ...patch.params } } : {});
    }),
  removeClip: (trackId, clipId) => {
    get().update((d) => {
      const t = d.tracks.find((x) => x.id === trackId);
      if (t) t.clips = t.clips.filter((c) => c.id !== clipId);
    });
    set({ selectedClip: null });
  },
  pushEvent: (e) => set({ events: [e, ...get().events].slice(0, 60) }),
}));
