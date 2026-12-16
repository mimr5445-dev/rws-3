import * as THREE from "three";
import type { Clip, Vec3 } from "./types";

const SOUND_SPEED = 343;

interface Spatial {
  panner: PannerNode;
  occl: BiquadFilterNode;
  out: GainNode;
}
interface EngineVoice extends Spatial {
  o1: OscillatorNode;
  o2: OscillatorNode;
  o3: OscillatorNode;
  lp: BiquadFilterNode;
  lastDist: number;
}
interface LoopVoice extends Spatial {
  src: AudioBufferSourceNode;
}

export interface AudioFrame {
  t: number;
  playing: boolean;
  rate: number;
  listener: THREE.Camera;
  vehicles: { id: string; pos: THREE.Vector3; speed: number; throttle: number }[];
  loops: { id: string; type: "fire"; pos: THREE.Vector3; gain: number }[];
  wind: number;
  rain: number;
  occluded: (p: THREE.Vector3) => boolean;
  scoreClips: Clip[];
  intensityAt: (t: number) => number;
}

export class AudioSystem {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private bus = { music: null as GainNode | null, sfx: null as GainNode | null, amb: null as GainNode | null };
  private dest!: MediaStreamAudioDestinationNode;
  private noise!: AudioBuffer;
  private crackle!: AudioBuffer;
  private engines = new Map<string, EngineVoice>();
  private loops = new Map<string, LoopVoice>();
  private wind?: { g: GainNode; f: BiquadFilterNode };
  private rain?: GainNode;
  private scheduledUntil = -1;
  private musicNodes: AudioScheduledSourceNode[] = [];
  private samples = new Map<string, AudioBuffer>();
  private samplePlaying = new Map<string, AudioBufferSourceNode>();
  volume = 0.8;
  muted = false;

  get stream(): MediaStream | null {
    return this.dest?.stream ?? null;
  }
  get ready() {
    return !!this.ctx && this.ctx.state === "running";
  }

  async start() {
    if (!this.ctx) {
      const ctx = new AudioContext();
      this.ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(comp);
      comp.connect(ctx.destination);
      this.dest = ctx.createMediaStreamDestination();
      comp.connect(this.dest);
      for (const k of ["music", "sfx", "amb"] as const) {
        const g = ctx.createGain();
        g.connect(this.master);
        this.bus[k] = g;
      }
      this.bus.music!.gain.value = 0.55;
      this.noise = this.makeBuffer(3, () => Math.random() * 2 - 1);
      let env = 0;
      this.crackle = this.makeBuffer(4, () => {
        if (Math.random() < 0.0009) env = 0.6 + Math.random() * 0.4;
        env *= 0.992;
        return (Math.random() * 2 - 1) * (0.06 + env);
      });
      // ambience
      const wsrc = this.loopSource(this.noise);
      const wf = ctx.createBiquadFilter();
      wf.type = "lowpass";
      wf.frequency.value = 380;
      const wg = ctx.createGain();
      wg.gain.value = 0;
      wsrc.connect(wf).connect(wg).connect(this.bus.amb!);
      this.wind = { g: wg, f: wf };
      const rsrc = this.loopSource(this.noise);
      const rf = ctx.createBiquadFilter();
      rf.type = "highpass";
      rf.frequency.value = 1800;
      const rg = ctx.createGain();
      rg.gain.value = 0;
      rsrc.connect(rf).connect(rg).connect(this.bus.amb!);
      this.rain = rg;
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05);
  }

  private makeBuffer(sec: number, fn: (i: number) => number) {
    const ctx = this.ctx!;
    const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * sec), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = fn(i);
    return b;
  }
  private loopSource(buf: AudioBuffer) {
    const s = this.ctx!.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start();
    return s;
  }
  private spatial(pos: THREE.Vector3 | Vec3, bus: GainNode, ref = 6): Spatial {
    const ctx = this.ctx!;
    const panner = new PannerNode(ctx, { panningModel: "HRTF", distanceModel: "inverse", refDistance: ref, maxDistance: 4000, rolloffFactor: 1.1 });
    const p = Array.isArray(pos) ? pos : [pos.x, pos.y, pos.z];
    panner.positionX.value = p[0];
    panner.positionY.value = p[1];
    panner.positionZ.value = p[2];
    const occl = ctx.createBiquadFilter();
    occl.type = "lowpass";
    occl.frequency.value = 20000;
    const out = ctx.createGain();
    occl.connect(panner).connect(out).connect(bus);
    return { panner, occl, out };
  }

  // ------------------------------------------------------------------ continuous voices
  private engineVoice(id: string): EngineVoice {
    let v = this.engines.get(id);
    if (v) return v;
    const ctx = this.ctx!;
    const sp = this.spatial([0, 0, 0], this.bus.sfx!, 8);
    const o1 = new OscillatorNode(ctx, { type: "sawtooth", frequency: 40 });
    const o2 = new OscillatorNode(ctx, { type: "square", frequency: 20 });
    const o3 = new OscillatorNode(ctx, { type: "sine", frequency: 20 });
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * 2 - 1;
      curve[i] = Math.tanh(x * 2.4);
    }
    shaper.curve = curve;
    const lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 800, Q: 2 });
    const g1 = new GainNode(ctx, { gain: 0.35 }), g2 = new GainNode(ctx, { gain: 0.25 }), g3 = new GainNode(ctx, { gain: 0.6 });
    o1.connect(g1).connect(shaper);
    o2.connect(g2).connect(shaper);
    o3.connect(g3).connect(shaper);
    shaper.connect(lp).connect(sp.occl);
    sp.out.gain.value = 0;
    [o1, o2, o3].forEach((o) => o.start());
    v = { ...sp, o1, o2, o3, lp, lastDist: -1 };
    this.engines.set(id, v);
    return v;
  }

  private loopVoice(id: string, buf: AudioBuffer, freq: number): LoopVoice {
    let v = this.loops.get(id);
    if (v) return v;
    const sp = this.spatial([0, 0, 0], this.bus.sfx!, 4);
    const src = this.loopSource(buf);
    const bp = new BiquadFilterNode(this.ctx!, { type: "bandpass", frequency: freq, Q: 0.6 });
    src.connect(bp).connect(sp.occl);
    v = { ...sp, src };
    this.loops.set(id, v);
    return v;
  }

  /** gear model: RPM from road speed */
  static rpm(speed: number) {
    const gears = [0, 9, 17, 26, 36, 48, 70];
    const s = Math.abs(speed);
    let g = 0;
    while (g < gears.length - 2 && s > gears[g + 1]) g++;
    const u = (s - gears[g]) / (gears[g + 1] - gears[g]);
    return { rpm: 950 + Math.min(1, u) * 5600 * (g === 0 ? 0.9 : 0.75) + (g > 0 ? 1200 : 0), gear: g + 1 };
  }

  update(f: AudioFrame) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx, now = ctx.currentTime;
    const L = ctx.listener;
    const cp = f.listener.position;
    const fw = new THREE.Vector3(0, 0, -1).applyQuaternion(f.listener.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(f.listener.quaternion);
    if (L.positionX) {
      L.positionX.setTargetAtTime(cp.x, now, 0.02); L.positionY.setTargetAtTime(cp.y, now, 0.02); L.positionZ.setTargetAtTime(cp.z, now, 0.02);
      L.forwardX.setTargetAtTime(fw.x, now, 0.02); L.forwardY.setTargetAtTime(fw.y, now, 0.02); L.forwardZ.setTargetAtTime(fw.z, now, 0.02);
      L.upX.setTargetAtTime(up.x, now, 0.02); L.upY.setTargetAtTime(up.y, now, 0.02); L.upZ.setTargetAtTime(up.z, now, 0.02);
    }
    const active = f.playing ? 1 : 0;
    for (const v of f.vehicles) {
      const e = this.engineVoice(v.id);
      e.panner.positionX.setTargetAtTime(v.pos.x, now, 0.03);
      e.panner.positionY.setTargetAtTime(v.pos.y + 0.6, now, 0.03);
      e.panner.positionZ.setTargetAtTime(v.pos.z, now, 0.03);
      const dist = v.pos.distanceTo(cp);
      const vr = e.lastDist < 0 ? 0 : (e.lastDist - dist) * 60 * f.rate; // + approaching
      e.lastDist = dist;
      const doppler = THREE.MathUtils.clamp(SOUND_SPEED / (SOUND_SPEED - THREE.MathUtils.clamp(vr, -80, 80)), 0.7, 1.4);
      const { rpm } = AudioSystem.rpm(v.speed);
      const fire = (rpm / 60) * 4 * doppler; // V8: 4 firings / rev
      e.o1.frequency.setTargetAtTime(fire, now, 0.04);
      e.o2.frequency.setTargetAtTime(fire * 0.5, now, 0.04);
      e.o3.frequency.setTargetAtTime(fire * 0.25, now, 0.04);
      const load = Math.max(0, v.throttle);
      e.lp.frequency.setTargetAtTime(300 + load * 2600 + rpm * 0.25, now, 0.05);
      e.out.gain.setTargetAtTime(active * (0.18 + load * 0.35 + Math.min(1, Math.abs(v.speed) / 30) * 0.2), now, 0.06);
      e.occl.frequency.setTargetAtTime(f.occluded(v.pos) ? 650 : 20000, now, 0.15);
    }
    for (const lp of f.loops) {
      const v = this.loopVoice(lp.id, this.crackle, 1500);
      v.panner.positionX.value = lp.pos.x; v.panner.positionY.value = lp.pos.y; v.panner.positionZ.value = lp.pos.z;
      v.out.gain.setTargetAtTime(active * lp.gain, now, 0.1);
      v.occl.frequency.setTargetAtTime(f.occluded(lp.pos) ? 700 : 20000, now, 0.15);
    }
    const gust = 0.75 + 0.25 * Math.sin(f.t * 0.7) * Math.sin(f.t * 0.23 + 1);
    this.wind?.g.gain.setTargetAtTime(active * f.wind * 0.22 * gust, now, 0.3);
    this.wind?.f.frequency.setTargetAtTime(250 + f.wind * 500 * gust, now, 0.3);
    this.rain?.gain.setTargetAtTime(active * f.rain * 0.3, now, 0.3);
    if (f.playing) this.scheduleScore(f);
  }

  // ------------------------------------------------------------------ one-shots (event bus driven)
  explosion(pos: THREE.Vector3, power: number, listener: THREE.Vector3) {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const delay = pos.distanceTo(listener) / SOUND_SPEED;
    const t = ctx.currentTime + delay;
    const sp = this.spatial(pos, this.bus.sfx!, 25);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 4000 });
    lp.frequency.setValueAtTime(5000, t);
    lp.frequency.exponentialRampToValueAtTime(140, t + 2.6);
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(2.2 * power, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    src.connect(lp).connect(g).connect(sp.occl);
    src.start(t);
    src.stop(t + 3.6);
    const sub = new OscillatorNode(ctx, { type: "sine", frequency: 70 });
    sub.frequency.setValueAtTime(75, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + 1.2);
    const sg = new GainNode(ctx, { gain: 0 });
    sg.gain.setValueAtTime(2.5 * power, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 1.6);
    sub.connect(sg).connect(sp.occl);
    sub.start(t);
    sub.stop(t + 1.7);
  }

  impact(pos: THREE.Vector3 | Vec3, strength: number) {
    if (!this.ready) return;
    const ctx = this.ctx!, t = ctx.currentTime;
    const sp = this.spatial(pos, this.bus.sfx!, 5);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 260 + Math.random() * 300, Q: 1.4 });
    const g = new GainNode(ctx, { gain: 0.9 * strength + 0.15 });
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    src.connect(bp).connect(g).connect(sp.occl);
    src.start(t, Math.random() * 2);
    src.stop(t + 0.3);
    const th = new OscillatorNode(ctx, { type: "sine", frequency: 110 });
    th.frequency.exponentialRampToValueAtTime(45, t + 0.15);
    const tg = new GainNode(ctx, { gain: 0.6 * strength });
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    th.connect(tg).connect(sp.occl);
    th.start(t);
    th.stop(t + 0.22);
  }

  footstep(pos: THREE.Vector3, loud = 0.12) {
    if (!this.ready) return;
    const ctx = this.ctx!, t = ctx.currentTime;
    const sp = this.spatial(pos, this.bus.sfx!, 2);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 1400 + Math.random() * 600, Q: 0.9 });
    const g = new GainNode(ctx, { gain: loud });
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(bp).connect(g).connect(sp.occl);
    src.start(t, Math.random() * 2.5);
    src.stop(t + 0.1);
  }

  // ------------------------------------------------------------------ timeline-locked procedural score
  private scheduleScore(f: AudioFrame) {
    const ctx = this.ctx!;
    if (this.scheduledUntil < 0) this.scheduledUntil = f.t;
    const horizon = f.t + 0.3 * f.rate;
    for (const c of f.scoreClips) {
      if (c.kind !== "score") continue;
      const bpm = Number(c.params.bpm || 96), beat = 60 / bpm;
      const vol = Number(c.params.volume ?? 0.5);
      const from = Math.max(this.scheduledUntil, c.start), to = Math.min(horizon, c.start + c.duration);
      if (to <= from) continue;
      const firstBeat = Math.ceil((from - c.start) / (beat / 2) - 1e-6);
      for (let b = firstBeat; c.start + (b * beat) / 2 < to; b++) {
        const T = c.start + (b * beat) / 2;
        if (T < from - 1e-6) continue;
        const at = ctx.currentTime + (T - f.t) / f.rate;
        this.scoreEvent(b, beat, at, vol, f.intensityAt(T), T - c.start, c.duration);
      }
    }
    this.scheduledUntil = horizon;
  }

  private scoreEvent(halfBeat: number, beat: number, at: number, vol: number, intensity: number, local: number, dur: number) {
    const ctx = this.ctx!;
    const bus = this.bus.music!;
    const fade = Math.min(1, local / 2, (dur - local) / 2.5);
    if (fade <= 0) return;
    const prog = [[50, 57, 62, 65], [46, 53, 58, 62], [43, 50, 55, 58], [45, 52, 57, 61]]; // Dm  Bb  Gm  A
    const bar = Math.floor(halfBeat / 8);
    const chord = prog[bar % 4];
    const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
    const keep = (n: AudioScheduledSourceNode) => {
      this.musicNodes.push(n);
      n.onended = () => { this.musicNodes = this.musicNodes.filter((x) => x !== n); };
    };
    if (halfBeat % 8 === 0) {
      // pad
      for (const m of chord) for (const det of [-7, 7]) {
        const o = new OscillatorNode(ctx, { type: "sawtooth", frequency: hz(m), detune: det });
        const lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 700 + intensity * 1400 });
        const g = new GainNode(ctx, { gain: 0 });
        const len = beat * 4;
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(0.022 * vol * fade, at + 0.6);
        g.gain.linearRampToValueAtTime(0.0, at + len + 0.4);
        o.connect(lp).connect(g).connect(bus);
        o.start(at);
        o.stop(at + len + 0.5);
        keep(o);
      }
    }
    if (halfBeat % 2 === 0 && intensity > 0.25) {
      const o = new OscillatorNode(ctx, { type: "triangle", frequency: hz(chord[0] - 12) });
      const g = new GainNode(ctx, { gain: 0.16 * vol * fade * intensity });
      g.gain.setValueAtTime(0.16 * vol * fade * intensity, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + beat * 0.9);
      o.connect(g).connect(bus);
      o.start(at);
      o.stop(at + beat);
      keep(o);
    }
    if (intensity > 0.55 && halfBeat % 4 === 0) {
      const k = new OscillatorNode(ctx, { type: "sine", frequency: 120 });
      k.frequency.setValueAtTime(140, at);
      k.frequency.exponentialRampToValueAtTime(40, at + 0.18);
      const g = new GainNode(ctx, { gain: 0 });
      g.gain.setValueAtTime(0.5 * vol * fade, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      k.connect(g).connect(bus);
      k.start(at);
      k.stop(at + 0.32);
      keep(k);
    }
    if (intensity > 0.4) {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      const hp = new BiquadFilterNode(ctx, { type: "highpass", frequency: 7000 });
      const g = new GainNode(ctx, { gain: (halfBeat % 2 ? 0.035 : 0.06) * vol * fade * intensity });
      g.gain.setValueAtTime((halfBeat % 2 ? 0.035 : 0.06) * vol * fade * intensity, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
      s.connect(hp).connect(g).connect(bus);
      s.start(at, Math.random() * 2);
      s.stop(at + 0.07);
      keep(s);
    }
  }

  // ------------------------------------------------------------------ sample clips (imported audio)
  async loadSample(url: string) {
    if (!this.ctx) return null;
    if (this.samples.has(url)) return this.samples.get(url)!;
    const buf = await this.ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
    this.samples.set(url, buf);
    return buf;
  }
  async syncSamples(clips: Clip[], t: number, playing: boolean, rate: number) {
    if (!this.ready) return;
    for (const c of clips) {
      if (c.kind !== "sample" || !c.params.url) continue;
      const inside = t >= c.start && t < c.start + c.duration;
      const cur = this.samplePlaying.get(c.id);
      if (playing && inside && !cur) {
        const buf = await this.loadSample(String(c.params.url));
        if (!buf || this.samplePlaying.has(c.id)) continue;
        const s = this.ctx!.createBufferSource();
        s.buffer = buf;
        s.playbackRate.value = rate;
        const g = new GainNode(this.ctx!, { gain: Number(c.params.volume ?? 0.8) });
        s.connect(g).connect(this.bus.music!);
        s.start(0, Math.max(0, t - c.start) % buf.duration);
        this.samplePlaying.set(c.id, s);
      } else if ((!playing || !inside) && cur) {
        try { cur.stop(); } catch { /* already stopped */ }
        this.samplePlaying.delete(c.id);
      }
    }
  }

  /** called on pause / seek: everything scheduled ahead is invalid */
  flush() {
    this.scheduledUntil = -1;
    this.musicNodes.forEach((n) => { try { n.stop(); } catch { /* noop */ } });
    this.musicNodes = [];
    this.samplePlaying.forEach((s) => { try { s.stop(); } catch { /* noop */ } });
    this.samplePlaying.clear();
    this.engines.forEach((e) => { e.lastDist = -1; });
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
  }

  speak(text: string, duration: number, pitch = 1) {
    if (typeof window === "undefined" || !window.speechSynthesis || this.muted) return;
    const u = new SpeechSynthesisUtterance(text);
    const natural = text.length / 14;
    u.rate = THREE.MathUtils.clamp(natural / Math.max(0.5, duration), 0.7, 1.6);
    u.pitch = pitch;
    u.volume = this.volume;
    window.speechSynthesis.speak(u);
  }
}
