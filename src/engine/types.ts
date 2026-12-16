/**
 * FALAK Scene Format (falak.scene v1)
 * -----------------------------------
 * A portable, renderer-agnostic JSON document. Everything in the world is a pure function of
 * (document, time): characters/cameras are evaluated analytically, physics is baked from it
 * deterministically, VFX are compiled from it. The same document can be consumed by the web
 * studio, a headless renderer, or the future Android client.
 *
 * Coordinate frame: local ENU tangent plane at world.location — x = East, y = Up, z = South (meters).
 */

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export type EntityKind = "character" | "vehicle" | "prop" | "camera" | "emitter" | "light";

export interface Entity {
  id: string;
  name: string;
  kind: EntityKind;
  assetId?: string;
  /** x, z are world meters; y is offset above terrain (entities are ground-snapped). */
  position: Vec3;
  /** heading in degrees (0 = facing +z / south, 90 = facing +x / east) */
  yaw: number;
  scale: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  props: Record<string, any>;
}

export type TrackType = "camera" | "animation" | "dialogue" | "vehicle" | "vfx" | "audio";

export interface Clip {
  id: string;
  kind: string;
  start: number;
  duration: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: Record<string, any>;
}

export interface Track {
  id: string;
  type: TrackType;
  name: string;
  targetId?: string;
  muted?: boolean;
  clips: Clip[];
}

export interface Road {
  id: string;
  name: string;
  width: number;
  points: Vec2[];
}

export interface EnvKey {
  t: number;
  timeOfDay: number; // local solar hours
  fog: number; // exp2 density
  dust: number; // 0..1 airborne dust / haze
  rain: number; // 0..1
  wind: number; // 0..1
  exposure: number;
}

export interface GeoLocation {
  name: string;
  lat: number;
  lon: number;
}

export interface World {
  location: GeoLocation;
  /** slippy-map zoom of the local high-detail terrain tile (15 ≈ 1 km) */
  zoom: number;
  heightScale: number;
  seaLevel: number | null;
  date: string; // ISO date used for the solar ephemeris
  roads: Road[];
  env: EnvKey[];
  bookmarks: GeoLocation[];
  annotations: { id: string; label: string; lat: number; lon: number; color: string }[];
}

export interface Project {
  format: "falak.scene";
  version: 1;
  name: string;
  duration: number;
  fps: number;
  world: World;
  entities: Entity[];
  tracks: Track[];
}

export const uid = (p = "id") => `${p}_${Math.random().toString(36).slice(2, 9)}`;

export const ACTIONS = ["idle", "walk", "run", "dance", "wave", "agree", "no", "jump", "punch", "sit", "sad", "sneak", "thumbsup", "death"] as const;

export const TRACK_SPECS: Record<TrackType, { label: string; color: string; kinds: string[] }> = {
  camera: { label: "Camera Cuts", color: "#f59e0b", kinds: ["shot"] },
  animation: { label: "Animation", color: "#22d3ee", kinds: [...ACTIONS] },
  dialogue: { label: "Dialogue", color: "#a78bfa", kinds: ["say"] },
  vehicle: { label: "Drive", color: "#34d399", kinds: ["drive", "brake", "hold"] },
  vfx: { label: "VFX", color: "#fb7185", kinds: ["explosion", "fire", "smoke", "sparks"] },
  audio: { label: "Audio", color: "#60a5fa", kinds: ["score", "sample"] },
};

export const CAMERA_MODES = ["static", "orbit", "chase", "tracking", "closeup", "crane", "aerial", "fpv"] as const;

export function defaultEnv(t: number, timeOfDay = 17): EnvKey {
  return { t, timeOfDay, fog: 0.0011, dust: 0.15, rain: 0, wind: 0.3, exposure: 1 };
}

export function cloneProject(p: Project): Project {
  return JSON.parse(JSON.stringify(p));
}

/** Demo production: "Ambush at Wadi Rum" — exercises every subsystem in one coherent scene. */
export function createDemoProject(): Project {
  const road: Road = {
    id: "road_main",
    name: "Desert Track",
    width: 10,
    points: [
      [-300, 70], [-220, 52], [-150, 36], [-90, 20], [-40, 8], [0, 0], [45, -8], [100, -22], [160, -46], [220, -84], [270, -130], [300, -175],
    ],
  };
  return {
    format: "falak.scene",
    version: 1,
    name: "Ambush at Wadi Rum",
    duration: 30,
    fps: 30,
    world: {
      location: { name: "Wadi Rum, Jordan", lat: 29.5765, lon: 35.4206 },
      zoom: 15,
      heightScale: 1,
      seaLevel: null,
      date: "2025-10-21",
      roads: [road],
      env: [
        { t: 0, timeOfDay: 16.6, fog: 0.0009, dust: 0.12, rain: 0, wind: 0.25, exposure: 1 },
        { t: 30, timeOfDay: 17.35, fog: 0.0016, dust: 0.45, rain: 0, wind: 0.6, exposure: 1.1 },
      ],
      bookmarks: [
        { name: "Wadi Rum, Jordan", lat: 29.5765, lon: 35.4206 },
        { name: "Musandam Fjords, Oman", lat: 26.195, lon: 56.245 },
        { name: "Grand Canyon, USA", lat: 36.0977, lon: -112.0962 },
        { name: "Matterhorn, Alps", lat: 45.9763, lon: 7.6586 },
        { name: "Petra, Jordan", lat: 30.3285, lon: 35.4444 },
        { name: "Atlas Mountains, Morocco", lat: 31.0596, lon: -7.9156 },
      ],
      annotations: [
        { id: "an_1", label: "Operation Area", lat: 29.5765, lon: 35.4206, color: "#f59e0b" },
      ],
    },
    entities: [
      { id: "car", name: "Ferrari 458 Italia", kind: "vehicle", assetId: "ferrari", position: [-300, 0, 70], yaw: 0, scale: 1, props: { snapToRoad: "road_main", mass: 1450, enginePower: 9000, maxSteer: 32, stiffness: 34, friction: 2.4, color: "#a3121b" } },
      { id: "soldier", name: "Vanguard Soldier", kind: "character", assetId: "soldier", position: [-8, 0, 36], yaw: 160, scale: 1, props: { lookAt: "car" } },
      { id: "michelle", name: "Michelle", kind: "character", assetId: "michelle", position: [16, 0, 31], yaw: 220, scale: 1, props: { lookAt: "none" } },
      { id: "robot", name: "Unit R-7", kind: "character", assetId: "robot", position: [5, 0, 29], yaw: 200, scale: 1, props: { lookAt: "camera" } },
      { id: "crates_road", name: "Supply Crates (road)", kind: "prop", position: [62, 0, -11], yaw: 15, scale: 1, props: { shape: "crateStack", size: 1.1, layers: 3, mass: 60 } },
      { id: "crates_ambush", name: "Ammo Crates (ambush)", kind: "prop", position: [30, 0, 12], yaw: -20, scale: 1, props: { shape: "crateStack", size: 1.0, layers: 3, mass: 45 } },
      { id: "barrels", name: "Fuel Barrels", kind: "prop", position: [-26, 0, 14], yaw: 0, scale: 1, props: { shape: "barrels", size: 1, layers: 2, mass: 80 } },
      { id: "campfire", name: "Campfire", kind: "emitter", position: [10, 0, 34], yaw: 0, scale: 1, props: { type: "fire", rate: 70, size: 1 } },
      { id: "camplight", name: "Fire Light", kind: "light", position: [10, 1.2, 34], yaw: 0, scale: 1, props: { color: "#ff8a3d", intensity: 30, distance: 30, flicker: 0.5 } },
      { id: "cam_crane", name: "Crane Establishing", kind: "camera", position: [-40, 60, 90], yaw: 0, scale: 1, props: { mode: "crane", targetId: "robot", fov: 40, shake: 0, keys: [{ t: 0, pos: [-85, 24, 105], look: [10, 6, 10] }, { t: 4.5, pos: [-10, 4.5, 48], look: [6, 1.4, 30] }] } },
      { id: "cam_robot", name: "R-7 Close-up", kind: "camera", position: [0, 2, 25], yaw: 0, scale: 1, props: { mode: "closeup", targetId: "robot", fov: 30, distance: 2.8, angle: 25, shake: 0.08 } },
      { id: "cam_chase", name: "Chase Cam", kind: "camera", position: [0, 3, 0], yaw: 0, scale: 1, props: { mode: "chase", targetId: "car", fov: 58, offset: [-7.5, 2.2, 0], lag: 0.25, shake: 0.12 } },
      { id: "cam_track", name: "Low Tracking", kind: "camera", position: [0, 1, 0], yaw: 0, scale: 1, props: { mode: "tracking", targetId: "car", fov: 35, offset: [0, 0.8, 14], shake: 0.05 } },
      { id: "cam_wide", name: "Ambush Wide", kind: "camera", position: [12, 6, 48], yaw: 0, scale: 1, props: { mode: "static", targetId: "crates_ambush", fov: 42, shake: 0.03 } },
      { id: "cam_orbit", name: "Soldier Orbit", kind: "camera", position: [0, 2, 0], yaw: 0, scale: 1, props: { mode: "orbit", targetId: "soldier", fov: 45, radius: 6, height: 2, speed: 18, shake: 0.06 } },
      { id: "cam_aerial", name: "Aerial Finale", kind: "camera", position: [0, 40, 0], yaw: 0, scale: 1, props: { mode: "aerial", targetId: "car", fov: 50, radius: 45, height: 30, speed: 8, shake: 0 } },
    ],
    tracks: [
      {
        id: "trk_cam", type: "camera", name: "Camera Cuts", clips: [
          { id: "c1", kind: "shot", start: 0, duration: 4.5, params: { cameraId: "cam_crane", blend: 0 } },
          { id: "c2", kind: "shot", start: 4.5, duration: 3, params: { cameraId: "cam_robot", blend: 0 } },
          { id: "c3", kind: "shot", start: 7.5, duration: 5, params: { cameraId: "cam_chase", blend: 0 } },
          { id: "c4", kind: "shot", start: 12.5, duration: 3.5, params: { cameraId: "cam_track", blend: 0 } },
          { id: "c5", kind: "shot", start: 16, duration: 4.5, params: { cameraId: "cam_wide", blend: 0 } },
          { id: "c6", kind: "shot", start: 20.5, duration: 3.5, params: { cameraId: "cam_orbit", blend: 0 } },
          { id: "c7", kind: "shot", start: 24, duration: 6, params: { cameraId: "cam_aerial", blend: 1.2 } },
        ],
      },
      {
        id: "trk_car", type: "vehicle", name: "Ferrari · Drive", targetId: "car", clips: [
          { id: "v1", kind: "hold", start: 0, duration: 2, params: {} },
          { id: "v2", kind: "drive", start: 2, duration: 23, params: { roadId: "road_main", speed: 26 } },
          { id: "v3", kind: "brake", start: 25, duration: 5, params: {} },
        ],
      },
      {
        id: "trk_soldier", type: "animation", name: "Soldier · Anim", targetId: "soldier", clips: [
          { id: "s1", kind: "idle", start: 0, duration: 2, params: {} },
          { id: "s2", kind: "walk", start: 2, duration: 5, params: { to: [0, 23] } },
          { id: "s3", kind: "idle", start: 7, duration: 3, params: {} },
          { id: "s4", kind: "agree", start: 10, duration: 2.5, params: {} },
          { id: "s5", kind: "idle", start: 12.5, duration: 4.5, params: {} },
          { id: "s6", kind: "run", start: 17, duration: 5, params: { to: [-14, 52] } },
          { id: "s7", kind: "idle", start: 22, duration: 8, params: {} },
        ],
      },
      {
        id: "trk_michelle", type: "animation", name: "Michelle · Anim", targetId: "michelle", clips: [
          { id: "m1", kind: "dance", start: 0, duration: 17, params: {} },
          { id: "m2", kind: "run", start: 17, duration: 4, params: { to: [26, 52] } },
          { id: "m3", kind: "idle", start: 21, duration: 9, params: {} },
        ],
      },
      {
        id: "trk_robot", type: "animation", name: "R-7 · Anim", targetId: "robot", clips: [
          { id: "r1", kind: "idle", start: 0, duration: 7.5, params: {} },
          { id: "r2", kind: "wave", start: 7.5, duration: 2.5, params: {} },
          { id: "r3", kind: "idle", start: 10, duration: 6.5, params: {} },
          { id: "r4", kind: "jump", start: 16.5, duration: 1.2, params: {} },
          { id: "r5", kind: "thumbsup", start: 22, duration: 2.5, params: {} },
          { id: "r6", kind: "idle", start: 24.5, duration: 5.5, params: {} },
        ],
      },
      {
        id: "trk_robot_vo", type: "dialogue", name: "R-7 · Dialogue", targetId: "robot", clips: [
          { id: "d1", kind: "say", start: 4.6, duration: 2.8, params: { text: "Contact on the road. Here it comes!", expression: "Surprised", pitch: 0.7 } },
          { id: "d2", kind: "say", start: 22, duration: 2.4, params: { text: "Target neutralized. Good work.", expression: "", pitch: 0.7 } },
        ],
      },
      {
        id: "trk_vfx", type: "vfx", name: "VFX · Blast", clips: [
          { id: "x1", kind: "explosion", start: 15.5, duration: 4, params: { position: [33, 0, 10], power: 1.4, triggerEntity: "car", triggerRadius: 30 } },
        ],
      },
      {
        id: "trk_vfx2", type: "vfx", name: "VFX · Aftermath", clips: [
          { id: "x2", kind: "smoke", start: 16, duration: 14, params: { position: [33, 0, 10], size: 1.6, linkTo: "x1" } },
          { id: "x3", kind: "fire", start: 16, duration: 14, params: { position: [33, 0, 10], size: 0.9, linkTo: "x1" } },
        ],
      },
      {
        id: "trk_audio", type: "audio", name: "Score & Sound", clips: [
          { id: "a1", kind: "score", start: 0, duration: 30, params: { mood: "tension", bpm: 96, volume: 0.5 } },
        ],
      },
    ],
  };
}
