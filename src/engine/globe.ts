import * as THREE from "three";
import type { GeoLocation, World } from "./types";

export function latLonToVec(lat: number, lon: number, r = 1) {
  const phi = ((lon + 180) * Math.PI) / 180, theta = ((90 - lat) * Math.PI) / 180;
  return new THREE.Vector3(-Math.cos(phi) * Math.sin(theta) * r, Math.cos(theta) * r, Math.sin(phi) * Math.sin(theta) * r);
}
export function vecToLatLon(v: THREE.Vector3) {
  const n = v.clone().normalize();
  const lat = 90 - (Math.acos(n.y) * 180) / Math.PI;
  let lon = (Math.atan2(n.z, -n.x) * 180) / Math.PI - 180;
  if (lon < -180) lon += 360;
  return { lat, lon };
}

function label(text: string, color: string) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 96;
  const g = c.getContext("2d")!;
  g.font = "600 40px ui-sans-serif, system-ui";
  g.fillStyle = "rgba(8,10,16,0.75)";
  const w = g.measureText(text).width + 40;
  g.beginPath();
  g.roundRect(0, 18, w, 60, 14);
  g.fill();
  g.fillStyle = color;
  g.fillText(text, 20, 62);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(0.32, 0.06, 1);
  s.center.set(0, 0.5);
  s.renderOrder = 20;
  return s;
}

export class Globe {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  earth: THREE.Mesh;
  clouds: THREE.Mesh;
  markers = new THREE.Group();
  private fly: { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number; done?: () => void } | null = null;

  constructor() {
    const tl = new THREE.TextureLoader();
    const map = tl.load("/assets/textures/earth_atmos_2048.jpg");
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const nrm = tl.load("/assets/textures/earth_normal_2048.jpg");
    this.earth = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 80), new THREE.MeshStandardMaterial({ map, normalMap: nrm, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 0.75, metalness: 0 }));
    this.scene.add(this.earth);
    const ctex = tl.load("/assets/textures/earth_clouds_1024.png");
    ctex.colorSpace = THREE.SRGBColorSpace;
    this.clouds = new THREE.Mesh(new THREE.SphereGeometry(1.008, 96, 48), new THREE.MeshStandardMaterial({ map: ctex, transparent: true, opacity: 0.75, depthWrite: false }));
    this.scene.add(this.clouds);
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.08, 96, 48),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
        vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.5); gl_FragColor = vec4(vec3(0.35, 0.6, 1.0) * f * 1.6, f); }`,
      }),
    );
    this.scene.add(atmo);
    // graticule (15°)
    const pts: number[] = [];
    for (let lat = -75; lat <= 75; lat += 15) for (let lon = -180; lon < 180; lon += 3) {
      const a = latLonToVec(lat, lon, 1.002), b = latLonToVec(lat, lon + 3, 1.002);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    for (let lon = -180; lon < 180; lon += 15) for (let lat = -84; lat < 84; lat += 3) {
      const a = latLonToVec(lat, lon, 1.002), b = latLonToVec(lat + 3, lon, 1.002);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    this.scene.add(new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: 0x6ea8ff, transparent: true, opacity: 0.12 })));
    // stars
    const sp = new Float32Array(6000 * 3);
    for (let i = 0; i < 6000; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(40 + Math.random() * 20);
      sp.set([v.x, v.y, v.z], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(sp, 3));
    this.scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.08, sizeAttenuation: true })));
    const sun = new THREE.DirectionalLight(0xffffff, 3.2);
    sun.position.set(5, 2, 3);
    this.scene.add(sun, new THREE.AmbientLight(0x334466, 0.6));
    this.scene.add(this.markers);
    this.scene.background = new THREE.Color(0x02030a);
    this.camera.position.set(0, 0.6, 3.2);
  }

  setMarkers(world: World) {
    this.markers.clear();
    const add = (g: GeoLocation, color: string, big: boolean) => {
      const p = latLonToVec(g.lat, g.lon, 1.003);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(big ? 0.012 : 0.008, 16, 8), new THREE.MeshBasicMaterial({ color }));
      dot.position.copy(p);
      const ring = new THREE.Mesh(new THREE.RingGeometry(big ? 0.018 : 0.012, big ? 0.024 : 0.016, 32), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.8 }));
      ring.position.copy(p);
      ring.lookAt(p.clone().multiplyScalar(2));
      const l = label(g.name, color);
      l.position.copy(latLonToVec(g.lat, g.lon, 1.03));
      this.markers.add(dot, ring, l);
    };
    world.bookmarks.forEach((b) => add(b, "#9ccaff", false));
    world.annotations.forEach((a) => add({ name: a.label, lat: a.lat, lon: a.lon }, a.color, false));
    add(world.location, "#f59e0b", true);
  }

  pick(ndc: THREE.Vector2) {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const hit = rc.intersectObject(this.earth)[0];
    return hit ? vecToLatLon(hit.point) : null;
  }

  focus(lat: number, lon: number, dist = 3) {
    this.camera.position.copy(latLonToVec(lat, lon, dist));
    this.camera.lookAt(0, 0, 0);
  }

  flyTo(lat: number, lon: number, done?: () => void) {
    this.fly = { from: this.camera.position.clone(), to: latLonToVec(lat, lon, 1.02), t: 0, dur: 2.4, done };
  }

  /** pull back from the current surface point to an orbital distance */
  flyOut(dist = 3) {
    const from = this.camera.position.clone();
    this.fly = { from, to: from.clone().normalize().multiplyScalar(dist), t: 0, dur: 2 };
  }

  get flying() {
    return !!this.fly;
  }

  update(dt: number) {
    this.clouds.rotation.y += dt * 0.004;
    if (this.fly) {
      const f = this.fly;
      f.t += dt;
      const u = Math.min(1, f.t / f.dur);
      const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      const a = f.from.clone().normalize(), b = f.to.clone().normalize();
      const q = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(a, b), Math.min(1, e * 1.4));
      const dir = a.applyQuaternion(q);
      const r = THREE.MathUtils.lerp(f.from.length(), f.to.length(), e * e);
      this.camera.position.copy(dir.multiplyScalar(r));
      this.camera.lookAt(0, 0, 0);
      if (u >= 1) {
        this.fly = null;
        f.done?.();
      }
    }
  }
}
