# FALAK (فلك) — World · Simulation · Cinema Engine

## Core idea: the world is a pure function of (document, time)

Most engines mutate state every frame, which makes scrubbing, rewinding and deterministic export hard.
FALAK splits every subsystem into **authoring data** (the portable `falak.scene` JSON document) and
**evaluators** that map `(document, t) → state`:

| System | Strategy | Why |
|---|---|---|
| Characters | analytic evaluation of animation clips (crossfades, path motion, stride-matched playback) + procedural layers (look-at, lip-sync) | exact at any `t`, free LOD skipping |
| Physics | **baked**: Rapier WASM simulates the whole shot once (60 Hz), all transforms cached | O(1) seek, rewind, deterministic export |
| VFX | **compiled**: every particle's birth/velocity/drag/buoyancy known up-front, motion is closed-form in the vertex shader | zero CPU per frame, scrubbable explosions |
| Cameras | analytic rigs (static, orbit, chase w/ lag, tracking, close-up, crane keys, aerial, FPV) + analytic shake from events | identical in preview and export |
| Audio | continuous voices are functions of baked state (RPM/gear/Doppler/occlusion); one-shots fire from the unified event bus; music scheduled from timeline time | never drifts from picture |

Re-baking is automatic and debounced whenever physics-relevant data changes (~50–200 ms for a 30 s shot).

## Unified event bus
`fireEvents(a, b]` emits every clip start, **simulation-resolved** events (e.g. an explosion triggered when the
car enters a radius — resolved inside the bake), and physics impacts (Rapier contact-force events).
Audio, UI event monitor and speech subscribe to the same stream; VFX, camera shake and lights evaluate
the same resolved times analytically, so picture and sound stay locked on play, pause, seek and rate change.

## Modules (`src/engine`)
- `types.ts` — falak.scene v1 format (entities, tracks, clips, world, roads, env keys, geo bookmarks/annotations).
- `assets.ts` — glTF/Draco pipeline, cache, normalization, **Asset Analyzer** (classification, humanoid rig map,
  wheel/axle detection, forward-axis inference, joint suggestions: wheel/steer/axle/hinge/rotor/turret/slider/jaw/look),
  shared Mixamo clip library (retarget by bone names, rotation tracks only).
- `terrain.ts` — Web-Mercator geo math, Terrarium DEM streaming (AWS open data via `/api/terrain` proxy),
  2 LOD rings (1 km @ z15, 8 km horizon @ z12), road carving with smoothed profiles, biome shading, rock scattering,
  exact height queries matching mesh triangulation, occlusion ray-march. Procedural fallback when offline.
- `physics.ts` — generic `VehicleRig` from analyzer output (any wheeled glTF), Rapier raycast-vehicle, pure-pursuit
  autopilot, kinematic character proxies, rigid-body prop stacks, explosion impulses, impact events, bake + samplers.
- `evaluate.ts` — character/env/shot evaluation, text→viseme lip-sync, NOAA-style solar ephemeris.
- `vfx.ts` — particle compiler (explosion: flash/fireball/sparks/smoke/debris/shockwave dust; fire; smoke; wheel dust
  from baked contacts; impact puffs) + camera-wrapped rain volume.
- `audio.ts` — Web Audio HRTF spatializer, V8 engine synth, Doppler, occlusion low-pass, speed-of-sound delay,
  fire crackle, wind/rain ambience, procedural score with drama-driven intensity, imported sample clips, record bus.
- `cameras.ts`, `director.ts` — camera rigs and the AI Cinematographer (beat scoring, anticipation, reactions,
  180° rule, variety, pacing). Output is ordinary editable clips.
- `globe.ts` — planetary view (normal-mapped Earth, clouds, atmosphere, graticule, markers, pick, fly-to).
- `Engine.ts` — orchestration, PBR renderer (ACES, PMREM sky env, soft shadows following focus, bloom),
  LOD (animation throttling/culling, shadow distance), adaptive resolution, per-system CPU profiler, editor gizmos,
  thumbnails and MediaRecorder video export (picture + mixed audio).

## Persistence (`src/app/api`)
- `projects` — falak.scene JSON (jsonb) + thumbnail. `assets` — imported GLB/audio stored as bytea, served immutable.
- `terrain` — DEM tile proxy with in-memory cache.

## Android roadmap
The scene document, evaluators (`evaluate.ts`, `cameras.ts`, `director.ts`), and bake format contain no DOM
dependencies; the Android client can consume the same JSON and REST endpoints (projects/assets/terrain), stream
baked results, or run a native renderer (Filament/Vulkan) against the identical document. Heavy authoring stays in the studio.
