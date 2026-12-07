import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { P2P } from "./net.js";

/* =========================================================
   기본 설정
   ========================================================= */
const IS_MOBILE = matchMedia("(pointer: coarse)").matches || Math.min(innerWidth, innerHeight) < 600;
const Q = {
  dpr: Math.min(devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2),
  shadow: IS_MOBILE ? 1024 : 2048,
  trees: IS_MOBILE ? 70 : 120,
  snow: IS_MOBILE ? 2200 : 5000,
};

const canvas = document.getElementById("c");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Q.dpr);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const FOG_COLOR = new THREE.Color(0x1b2b57);
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.016);

// 세로 화면일수록 시야각을 넓혀 양옆 캐릭터가 잘리지 않게
const fovFor = (aspect) => (aspect >= 1.2 ? 45 : Math.min(74, 45 + (1.2 - aspect) * 40));
const camera = new THREE.PerspectiveCamera(fovFor(innerWidth / innerHeight), innerWidth / innerHeight, 0.1, 500);
camera.position.set(1.5, 3.6, IS_MOBILE ? 13.2 : 12);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 2.0, 1.2);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.minDistance = 4.5;
controls.maxDistance = IS_MOBILE ? 13.5 : 13;   // 오두막·숲 안쪽에서만 돌도록
controls.minPolarAngle = 0.35;
controls.maxPolarAngle = Math.PI / 2 - 0.06;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.35;
controls.rotateSpeed = IS_MOBILE ? 0.7 : 0.6;
let idleTimer;
controls.addEventListener("start", () => { controls.autoRotate = false; clearTimeout(idleTimer); });
controls.addEventListener("end", () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => (controls.autoRotate = true), 9000); });

/* =========================================================
   로딩
   ========================================================= */
const manager = new THREE.LoadingManager();
const loadFill = document.getElementById("loadFill");
manager.onProgress = (_u, done, total) => (loadFill.style.width = ((done / total) * 100).toFixed(0) + "%");
const texLoader = new THREE.TextureLoader(manager);
const gltfLoader = new GLTFLoader(manager);
const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

function tex(name, { srgb = false, repeat = [1, 1] } = {}) {
  const t = texLoader.load(`./assets/tex/${name}.jpg`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = maxAniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function pbr(name, repeat, extra = {}) {
  return new THREE.MeshStandardMaterial({
    map: tex(`${name}_diff`, { srgb: true, repeat }),
    normalMap: tex(`${name}_nor`, { repeat }),
    roughness: 0.9,
    ...extra,
  });
}

/* =========================================================
   공용 텍스처 (캔버스로 만든 부드러운 빛 번짐)
   ========================================================= */
function glowTexture() {
  const s = 128, c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d");
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.25, "rgba(255,255,255,.55)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const GLOW = glowTexture();
function halo(color, scale, opacity = 0.5) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: GLOW, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  s.scale.setScalar(scale);
  return s;
}

/* =========================================================
   지형
   ========================================================= */
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function heightAt(x, z) {
  const r = Math.hypot(x, z);
  let h = 0.22 * Math.sin(x * 0.35 + 1.3) * Math.cos(z * 0.3) + 0.12 * Math.sin(x * 0.9 + 2) * Math.sin(z * 0.8);
  h *= 0.25 + 0.75 * smooth(5, 14, r);
  h += smooth(30, 75, r) * (7 + 4 * Math.sin(x * 0.07 + z * 0.05) + 2 * Math.cos(z * 0.11));
  return h;
}

// 걸을 때 충돌을 막는 원형 장애물 목록 {x, z, r}
const OBSTACLES = [];
let groundMesh;
const snowMat = pbr("snow_02", [36, 36], {
  color: 0xe9f0ff,
  roughnessMap: tex("snow_02_rough", { repeat: [36, 36] }),
  roughness: 1,
  normalScale: new THREE.Vector2(0.9, 0.9),
});
{
  const g = new THREE.PlaneGeometry(180, 180, IS_MOBILE ? 110 : 160, IS_MOBILE ? 110 : 160);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, heightAt(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();
  groundMesh = new THREE.Mesh(g, snowMat);
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);
}
// 눈 위에 쓸 매끈한 재질 (지붕/눈더미)
const snowSoft = pbr("snow_02", [2, 2], { color: 0xf3f7ff, roughness: 0.95, normalScale: new THREE.Vector2(0.6, 0.6) });

/* =========================================================
   하늘 · 별 · 달
   ========================================================= */
{
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(300, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x040817) }, mid: { value: new THREE.Color(0x13214a) }, bottom: { value: FOG_COLOR } },
      vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bottom; varying vec3 vP;
        void main(){ float h = vP.y; vec3 c = mix(bottom, mid, smoothstep(-0.02, 0.18, h)); c = mix(c, top, smoothstep(0.18, 0.75, h)); gl_FragColor = vec4(c,1.); }`,
    })
  );
  sky.renderOrder = -1;
  scene.add(sky);
}

const starMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
  uniforms: { uTime: { value: 0 }, uPR: { value: Q.dpr } },
  vertexShader: `attribute float aS; uniform float uTime; uniform float uPR; varying float vA;
    void main(){ vA = 0.55 + 0.45 * sin(uTime * (0.6 + aS) + aS * 40.0);
      gl_PointSize = (1.2 + aS * 2.2) * uPR; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
  fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5); gl_FragColor = vec4(vec3(1.,.97,.9), smoothstep(.5,.0,d) * vA); }`,
});
{
  const n = 900, pos = new Float32Array(n * 3), s = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const th = Math.random() * Math.PI * 2, y = 0.12 + Math.random() * 0.88, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(th) * r * 280, y * 280, Math.sin(th) * r * 280], i * 3);
    s[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aS", new THREE.BufferAttribute(s, 1));
  scene.add(new THREE.Points(g, starMat));
}
const MOON_POS = new THREE.Vector3(-90, 85, -170);
{
  const moon = new THREE.Mesh(new THREE.SphereGeometry(7, 32, 16), new THREE.MeshBasicMaterial({ color: 0xfff1d0, fog: false }));
  moon.position.copy(MOON_POS);
  scene.add(moon);
  const h = halo(0xbcd0ff, 90, 0.35); h.position.copy(MOON_POS); scene.add(h);
}

/* =========================================================
   조명 : 차가운 달빛 + 따뜻한 불빛
   ========================================================= */
scene.add(new THREE.HemisphereLight(0x8fa8e8, 0x2a3350, 0.9));
const moonLight = new THREE.DirectionalLight(0xb7c9ff, 1.6);
moonLight.position.set(-18, 26, -22);
moonLight.castShadow = true;
moonLight.shadow.mapSize.set(Q.shadow, Q.shadow);
Object.assign(moonLight.shadow.camera, { left: -28, right: 28, top: 28, bottom: -28, near: 1, far: 90 });
moonLight.shadow.bias = -0.0006;
moonLight.shadow.normalBias = 0.03;
scene.add(moonLight);

/* =========================================================
   침엽수 (눈 덮인 가지를 버텍스 색으로 표현)
   ========================================================= */
const hash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
function foliageGeometry({ layers = 4, height = 6, radius = 2.4, snow = 0.8, seg = 14 }) {
  const parts = [];
  const green = [new THREE.Color(0x1d5a36), new THREE.Color(0x15462a), new THREE.Color(0x2a6b40)];
  const white = new THREE.Color(0xeef4ff), tmp = new THREE.Color();
  const startY = height * 0.18, span = height - startY;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1 || 1);
    const r = radius * (1 - t * 0.68);
    const h = (span / layers) * 1.75;
    const cy = startY + (span / layers) * i + h / 2 - (span / layers) * 0.25;
    const g = new THREE.ConeGeometry(r, h, seg, 3);
    g.translate(0, cy, 0);
    const p = g.attributes.position, col = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const k = hash(Math.round(x * 50), Math.round(y * 50), Math.round(z * 50));
      const along = (y - (cy - h / 2)) / h;                // 0 = 가지 끝, 1 = 꼭대기
      const rr = Math.hypot(x, z);
      if (rr > 0.01 && along < 0.02) {                     // 가지 끝을 들쭉날쭉하게
        const f = 1 + (k - 0.5) * 0.35;
        p.setX(v, x * f); p.setZ(v, z * f); p.setY(v, y - k * h * 0.12);
      }
      const s = Math.min(1, Math.max(0, along * 1.6 - 0.25 + (k - 0.5) * 0.7)) * snow;
      tmp.copy(green[Math.floor(k * 3) % 3]).lerp(white, s);
      col.set([tmp.r, tmp.g, tmp.b], v * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    parts.push(g);
  }
  return mergeGeometries(parts);
}
const foliageMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true });
const barkMat = pbr("pine_bark", [1, 2], { color: 0xb8a090 });

// 오두막 5채 : 위에서 봤을 때 시계방향(서 → 북 → 동)으로 1~5번
const CABIN_RING = 19.5;
const CABINS = [165, 215, 270, 325, 15].map((deg, i) => {
  const a = (deg * Math.PI) / 180;
  return { num: i + 1, x: Math.cos(a) * CABIN_RING, z: Math.sin(a) * CABIN_RING };
});
const KEEP_CLEAR = [
  ...CABINS.map((c) => ({ x: c.x, z: c.z, r: 6.5 })),
  { x: 0, z: 0, r: 22 },        // 광장 + 걸을 수 있는 범위 + 카메라 궤도
];
{
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 1.6, 8);
  trunkGeo.translate(0, 0.8, 0);
  const folGeo = foliageGeometry({ layers: 4, height: 6, radius: 2.3, snow: 0.85 });
  const trunks = new THREE.InstancedMesh(trunkGeo, barkMat, Q.trees);
  const fols = new THREE.InstancedMesh(folGeo, foliageMat, Q.trees);
  trunks.castShadow = fols.castShadow = true;
  fols.receiveShadow = true;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pos = new THREE.Vector3();
  let placed = 0, guard = 0;
  while (placed < Q.trees && guard++ < 5000) {
    const a = Math.random() * Math.PI * 2;
    const r = 22.5 + Math.pow(Math.random(), 0.9) * 32;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (KEEP_CLEAR.some((c) => Math.hypot(x - c.x, z - c.z) < c.r)) continue;
    const sc = 0.7 + Math.random() * 0.7 + (r > 30 ? 0.4 : 0);
    pos.set(x, heightAt(x, z) - 0.15, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2);
    s.set(sc, sc * (0.9 + Math.random() * 0.3), sc);
    m.compose(pos, q, s);
    trunks.setMatrixAt(placed, m); fols.setMatrixAt(placed, m);
    placed++;
  }
  trunks.count = fols.count = placed;
  scene.add(trunks, fols);
}

/* =========================================================
   반짝이는 전구 (셰이더 포인트)
   ========================================================= */
const bulbMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: { uTime: { value: 0 }, uPR: { value: Q.dpr }, uSize: { value: 1 }, uWave: { value: 99 }, uPre: { value: 0.6 } },
  vertexShader: `attribute vec3 aColor; attribute float aPhase; uniform float uTime; uniform float uPR; uniform float uSize; uniform float uWave; uniform float uPre;
    varying vec3 vC; varying float vT;
    void main(){ vC = aColor; vT = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * (1.2 + aPhase) + aPhase * 30.0), 1.5);
      // 광장 트리 전구 : 엔딩에서 꼭대기부터 아래로 점등
      float tr = step(length(position.xz), 3.4) * step(position.y, 8.6);
      float lit = tr * smoothstep(uWave - 0.5, uWave + 0.5, position.y);
      float front = tr * exp(-pow((position.y - uWave) * 1.6, 2.0));
      vT = mix(vT * mix(1.0, uPre, tr), 1.25 + 0.35 * sin(uTime * 5.0 + position.y * 2.5 + aPhase * 6.0), lit) + front * 2.0;
      vec4 mv = modelViewMatrix * vec4(position, 1.);
      gl_PointSize = min(90., uSize * (1.0 + lit * 1.1 + front * 1.5) * uPR * 34.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec3 vC; varying float vT;
    void main(){ float d = length(gl_PointCoord - .5) * 2.; float core = smoothstep(.35, .0, d); float glow = pow(max(0., 1. - d), 2.2);
      gl_FragColor = vec4(vC * (glow * .9 + core * 1.4) * vT, 1.); }`,
});
const bulbPts = [];
const BULB_COLORS = [0xffb347, 0xff5a4e, 0x6fe08a, 0x6fb6ff, 0xfff0c8].map((c) => new THREE.Color(c));
function addBulb(v, color) { bulbPts.push({ p: v.clone(), c: color || BULB_COLORS[Math.floor(Math.random() * BULB_COLORS.length)] }); }
function buildBulbs() {
  const n = bulbPts.length, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), ph = new Float32Array(n);
  bulbPts.forEach((b, i) => { pos.set([b.p.x, b.p.y, b.p.z], i * 3); col.set([b.c.r, b.c.g, b.c.b], i * 3); ph[i] = Math.random(); });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  g.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
  const pts = new THREE.Points(g, bulbMat);
  pts.frustumCulled = false;
  scene.add(pts);
  // 작은 실제 전구알
  const inst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.045, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
  const m = new THREE.Matrix4();
  bulbPts.forEach((b, i) => { m.makeTranslation(b.p.x, b.p.y, b.p.z); inst.setMatrixAt(i, m); inst.setColorAt(i, b.c); });
  scene.add(inst);
}

/* =========================================================
   오두막
   ========================================================= */
const logMat = pbr("wood_trunk_wall", [1.6, 1], { color: 0xd8c2a8 });
const gableMat = pbr("wood_trunk_wall", [0.36, 0.36], { color: 0xd8c2a8 });
const roofWoodMat = pbr("wood_trunk_wall", [2, 0.4], { color: 0x8a6a55 });
const stoneMat = pbr("stacked_stone_wall", [0.8, 1.6], { color: 0xc9c2bc });
const doorMat = pbr("rough_pine_door", [1, 1], { color: 0xb08a6a });
const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a2818, roughness: 0.8 });
const windowMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffa24a, emissiveIntensity: 2.6 });
const wreathMat = new THREE.MeshStandardMaterial({ color: 0x1d5a35, roughness: 0.8 });
const redMat = new THREE.MeshStandardMaterial({ color: 0xc8283a, roughness: 0.5 });

const smokeEmitters = [];
const cabinLights = [];

function windowAt(group, x, y, z, rotY, w = 1, h = 0.9) {
  const g = new THREE.Group();
  g.position.set(x, y, z); g.rotation.y = rotY;
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, h), windowMat);
  g.add(glass);
  const t = 0.09;
  const bars = [[w + t * 2, t, 0, h / 2 + t / 2], [w + t * 2, t, 0, -h / 2 - t / 2], [t, h, -w / 2 - t / 2, 0], [t, h, w / 2 + t / 2, 0], [w, 0.05, 0, 0], [0.05, h, 0, 0]];
  bars.forEach(([bw, bh, bx, by]) => { const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.08), frameMat); b.position.set(bx, by, 0.03); g.add(b); });
  const sill = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.12, 0.25), snowSoft); sill.position.set(0, -h / 2 - 0.12, 0.1); g.add(sill);
  const hl = halo(0xff9a40, 2.6, 0.28); hl.position.z = 0.25; g.add(hl);
  group.add(g);
}

function buildCabin({ x, z, num }) {
  const W = 5, D = 4, H = 2.8, pitch = 0.62, rise = (W / 2) * Math.tan(pitch);
  const c = new THREE.Group();
  const y0 = heightAt(x, z) - 0.05;
  c.position.set(x, y0, z);
  c.rotation.y = Math.atan2(-x, -z);   // 정면(+z)이 광장을 보게

  const walls = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), logMat);
  walls.position.y = H / 2; walls.castShadow = walls.receiveShadow = true; c.add(walls);

  const tri = new THREE.Shape(); tri.moveTo(-W / 2, 0); tri.lineTo(W / 2, 0); tri.lineTo(0, rise); tri.closePath();
  const gable = new THREE.Mesh(new THREE.ExtrudeGeometry(tri, { depth: D, bevelEnabled: false }), gableMat);
  gable.position.set(0, H, -D / 2); gable.castShadow = true; c.add(gable);

  const slope = (W / 2) / Math.cos(pitch) + 0.55;
  [-1, 1].forEach((side) => {
    const pivot = new THREE.Group();
    pivot.position.set(0, H + rise, 0);
    pivot.rotation.z = -side * pitch;
    const wood = new THREE.Mesh(new THREE.BoxGeometry(slope, 0.16, D + 0.8), roofWoodMat);
    wood.position.set(side * slope / 2, 0.08, 0); wood.castShadow = true; pivot.add(wood);
    const snow = new THREE.Mesh(new THREE.BoxGeometry(slope + 0.05, 0.26, D + 0.9), snowSoft);
    snow.position.set(side * slope / 2, 0.29, 0); snow.castShadow = snow.receiveShadow = true; pivot.add(snow);
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, D + 0.9, 10), snowSoft);
    lip.rotation.x = Math.PI / 2; lip.position.set(side * (slope + 0.02), 0.22, 0); pivot.add(lip);
    c.add(pivot);
  });
  const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, D + 0.9, 12), snowSoft);
  ridge.rotation.x = Math.PI / 2; ridge.position.y = H + rise + 0.36; c.add(ridge);

  // 굴뚝
  const chX = W * 0.27, roofY = H + rise * (1 - chX / (W / 2)), chTop = roofY + 1.15;
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.75, chTop - H + 0.2, 0.75), stoneMat);
  chimney.position.set(chX, (chTop + H - 0.2) / 2, -D * 0.18); chimney.castShadow = true; c.add(chimney);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.16, 0.9), snowSoft);
  cap.position.set(chX, chTop + 0.08, -D * 0.18); c.add(cap);

  // 문 + 리스
  // 문은 오른쪽(창문 쪽) 경첩을 축으로 바깥으로 열림
  const hinge = new THREE.Group(); hinge.position.set(-0.55, 0, D / 2 + 0.04); c.add(hinge);
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.95, 0.1), doorMat);
  door.position.set(-0.5, 0.975, 0); door.castShadow = true; hinge.add(door);
  const wreath = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.07, 8, 20), wreathMat);
  wreath.position.set(-0.5, 1.45, 0.09); hinge.add(wreath);
  const bow = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), redMat);
  bow.position.set(-0.5, 1.24, 0.13); hinge.add(bow);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), M_KNOB);
  knob.position.set(-0.85, 0.95, 0.08); hinge.add(knob);
  // 문이 열리면 보이는 따뜻한 실내 빛
  const doorway = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.95), new THREE.MeshBasicMaterial({ color: 0xffb25c }));
  doorway.position.set(-1.05, 0.975, D / 2 + 0.012); doorway.visible = false; c.add(doorway);
  // 번호 팻말
  const sign = makeSign(num);
  sign.position.set(2.15, 0, D / 2 + 1.0); sign.rotation.y = -0.15; c.add(sign);
  const step = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.18, 0.7), snowSoft);
  step.position.set(-1.05, 0.05, D / 2 + 0.35); c.add(step);

  // 창문
  windowAt(c, 1.05, 1.45, D / 2 + 0.02, 0);
  windowAt(c, W / 2 + 0.02, 1.45, 0.2, Math.PI / 2, 1.2, 0.9);
  windowAt(c, -W / 2 - 0.02, 1.45, 0.2, -Math.PI / 2, 1.2, 0.9);

  // 눈더미
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), snowSoft);
    const side = i % 3, sgn = i < 3 ? -1 : 1;
    m.scale.set(0.9 + Math.random() * 0.6, 0.35 + Math.random() * 0.25, 0.6);
    if (side === 0) m.position.set(sgn * (W / 2 + 0.1), 0, (Math.random() - 0.5) * D);
    else m.position.set(sgn * (0.6 + Math.random() * 1.6), 0, side === 1 ? -D / 2 - 0.1 : -D / 2 - 0.1);
    m.receiveShadow = true; c.add(m);
  }

  scene.add(c);
  c.updateMatrixWorld(true);

  // 처마 전구 (정면 박공을 따라)
  const a = new THREE.Vector3(-W / 2 - 0.45, H - 0.25, D / 2 + 0.5), top = new THREE.Vector3(0, H + rise + 0.25, D / 2 + 0.5), b = new THREE.Vector3(W / 2 + 0.45, H - 0.25, D / 2 + 0.5);
  [[a, top], [top, b]].forEach(([p, q]) => {
    for (let i = 0; i <= 9; i++) {
      const t = i / 9, v = p.clone().lerp(q, t);
      v.y -= Math.sin(t * Math.PI) * 0.12;
      addBulb(c.localToWorld(v));
    }
  });

  // 따뜻한 불빛
  const light = new THREE.PointLight(0xff9440, 14, 11, 2);
  light.position.copy(c.localToWorld(new THREE.Vector3(0.3, 1.6, D / 2 + 1.3)));
  scene.add(light);
  cabinLights.push({ light, base: 14, seed: Math.random() * 10 });

  smokeEmitters.push(c.localToWorld(new THREE.Vector3(chX, chTop + 0.25, -D * 0.18)));

  const signW = c.localToWorld(new THREE.Vector3(2.15, 0, D / 2 + 1.0));
  OBSTACLES.push({ x: signW.x, z: signW.z, r: 0.3 });
  cabinObjs.push({
    num, group: c, x, z, yaw: c.rotation.y, hw: W / 2, hd: D / 2,
    hinge, doorway, light, sign,
    stand: c.localToWorld(new THREE.Vector3(-2.85, 0, D / 2 + 1.3)),    // 문 왼쪽 옆에 서는 자리
    giftAt: c.localToWorld(new THREE.Vector3(-1.27, 0.14, D / 2 + 0.75)), // 선물 상자 놓이는 자리 (계단 위)
    state: "closed",
  });
}
const M_KNOB = new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 0.9, roughness: 0.3 });
const cabinObjs = [];
function makeSign(num) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 1.3, 8), frameMat);
  post.position.y = 0.65; post.castShadow = true; g.add(post);
  const cv = document.createElement("canvas"); cv.width = 256; cv.height = 176;
  const x = cv.getContext("2d");
  const gr = x.createLinearGradient(0, 0, 0, 176); gr.addColorStop(0, "#8a5a36"); gr.addColorStop(1, "#6a4126");
  x.fillStyle = gr; x.fillRect(0, 0, 256, 176);
  x.strokeStyle = "rgba(0,0,0,.25)"; x.lineWidth = 3;
  for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo(0, i * 44); x.lineTo(256, i * 44 + 4); x.stroke(); }
  x.strokeStyle = "#f3d9a8"; x.lineWidth = 8; x.strokeRect(10, 10, 236, 156);
  x.fillStyle = "#fff6e8"; x.font = "bold 120px Georgia, serif"; x.textAlign = "center"; x.textBaseline = "middle";
  x.shadowColor = "rgba(0,0,0,.4)"; x.shadowBlur = 6; x.fillText(String(num), 128, 96);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
  const wood = new THREE.MeshStandardMaterial({ color: 0x6a4126, roughness: 0.85 });
  const face = new THREE.MeshStandardMaterial({ map: t, roughness: 0.8, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.18 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.55, 0.07), [wood, wood, wood, wood, face, wood]);
  board.position.set(0, 1.15, 0.06); board.castShadow = true; g.add(board);
  const snow = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.08, 0.14), snowSoft);
  snow.position.set(0, 1.46, 0.06); g.add(snow);
  return g;
}
CABINS.forEach(buildCabin);

/* =========================================================
   굴뚝 연기
   ========================================================= */
const smokeTex = (() => {
  const s = 128, c = document.createElement("canvas"); c.width = c.height = s;
  const g = c.getContext("2d");
  for (let i = 0; i < 6; i++) {
    const x = s / 2 + (Math.random() - 0.5) * 30, y = s / 2 + (Math.random() - 0.5) * 30, r = 30 + Math.random() * 25;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, "rgba(255,255,255,.5)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const smokePuffs = [];
smokeEmitters.forEach((origin) => {
  const N = IS_MOBILE ? 10 : 16;
  for (let i = 0; i < N; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, color: 0xc4cde6, transparent: true, depthWrite: false, opacity: 0 }));
    sp.material.rotation = Math.random() * Math.PI * 2;
    scene.add(sp);
    smokePuffs.push({ sp, origin, age: (i / N) * 5, life: 5, drift: Math.random() * 0.4 + 0.2, spin: (Math.random() - 0.5) * 0.4 });
  }
});
function updateSmoke(dt, t) {
  for (const p of smokePuffs) {
    p.age += dt;
    if (p.age > p.life) p.age -= p.life;
    const k = p.age / p.life;
    p.sp.position.set(
      p.origin.x + k * 2.2 * p.drift + Math.sin(t * 0.7 + p.drift * 10) * 0.25 * k,
      p.origin.y + k * 4.2,
      p.origin.z + k * 0.8 * p.drift
    );
    p.sp.scale.setScalar(0.5 + k * 2.4);
    p.sp.material.opacity = Math.sin(Math.PI * Math.min(1, k * 1.3)) * 0.55 * (1 - k * 0.4);
    p.sp.material.rotation += p.spin * dt;
  }
}

/* =========================================================
   광장 크리스마스트리
   ========================================================= */
let starMesh, starLight, starHalo;
{
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.42, 1.4, 10), barkMat);
  trunk.position.y = 0.7; trunk.castShadow = true; tree.add(trunk);
  const H = 7.2, R = 2.7;
  const fol = new THREE.Mesh(foliageGeometry({ layers: 5, height: H, radius: R, snow: 0.45, seg: 22 }), foliageMat);
  fol.castShadow = true; fol.receiveShadow = true; tree.add(fol);
  scene.add(tree);

  // 원뿔 표면 위치 근사
  const radiusAt = (y) => Math.max(0.15, R * (1 - (y - H * 0.18) / (H * 0.86)) * 0.98);
  // 나선형 전구
  const N = IS_MOBILE ? 150 : 220;
  for (let i = 0; i < N; i++) {
    const t = i / N, y = 1.15 + t * (H - 1.6), a = t * Math.PI * 2 * 8;
    const r = radiusAt(y) + 0.05;
    addBulb(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), BULB_COLORS[i % BULB_COLORS.length]);
  }
  // 오너먼트
  const ornGeo = new THREE.SphereGeometry(0.15, 16, 10);
  const ornMats = [0xc8283a, 0xd9a441, 0xe8e8f0, 0x2f5fbf].map((c) => new THREE.MeshStandardMaterial({ color: c, metalness: 0.85, roughness: 0.22 }));
  for (let i = 0; i < 44; i++) {
    const y = 1.3 + Math.random() * (H - 2.4), a = Math.random() * Math.PI * 2, r = radiusAt(y) - 0.05;
    const o = new THREE.Mesh(ornGeo, ornMats[i % ornMats.length]);
    o.position.set(Math.cos(a) * r, y - 0.08, Math.sin(a) * r);
    o.scale.setScalar(0.8 + Math.random() * 0.5);
    tree.add(o);
  }
  // 별
  const sh = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.2 : 0.48, a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    i ? sh.lineTo(Math.cos(a) * r, Math.sin(a) * r) : sh.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  starMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(sh, { depth: 0.12, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2 }),
    new THREE.MeshStandardMaterial({ color: 0xffd36b, emissive: 0xffb000, emissiveIntensity: 2.2, metalness: 0.3, roughness: 0.3 })
  );
  starMesh.geometry.center();
  starMesh.position.set(0, H + 0.45, 0);
  scene.add(starMesh);
  const sh2 = halo(0xffc060, 3.2, 0.7); sh2.position.copy(starMesh.position); scene.add(sh2); starHalo = sh2;
  starLight = new THREE.PointLight(0xffb45a, 10, 14, 2);
  starLight.position.set(0, H - 0.5, 1.5);
  scene.add(starLight);
  const glowLight = new THREE.PointLight(0xff8a3c, 9, 9, 2);
  glowLight.position.set(0, 2.4, 2.6);
  if (!IS_MOBILE) scene.add(glowLight);

  // 선물 상자
  const giftColors = [[0xc8283a, 0xf2d27a], [0x2f6fbf, 0xffffff], [0x2e8b57, 0xc8283a], [0xf2efe6, 0xc8283a], [0x7a3fa0, 0xf2d27a], [0xd9a441, 0x2e8b57]];
  const giftSpots = [[1.6, 1.4, 0.7], [-1.5, 1.6, 0.6], [0.5, 2.2, 0.5], [-0.6, 2.3, 0.45], [2.3, 0.1, 0.55], [-2.3, -0.3, 0.6], [1.2, -1.9, 0.5]];
  giftSpots.forEach(([gx, gz, s], i) => {
    const [cb, cr] = giftColors[i % giftColors.length];
    const g = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.8, s), new THREE.MeshStandardMaterial({ color: cb, roughness: 0.55 }));
    box.position.y = s * 0.4; box.castShadow = box.receiveShadow = true; g.add(box);
    const rm = new THREE.MeshStandardMaterial({ color: cr, roughness: 0.4, metalness: 0.2 });
    const r1 = new THREE.Mesh(new THREE.BoxGeometry(s * 1.02, s * 0.82, s * 0.16), rm); r1.position.y = s * 0.4; g.add(r1);
    const r2 = new THREE.Mesh(new THREE.BoxGeometry(s * 0.16, s * 0.82, s * 1.02), rm); r2.position.y = s * 0.4; g.add(r2);
    const b1 = new THREE.Mesh(new THREE.TorusGeometry(s * 0.14, s * 0.05, 6, 12), rm); b1.position.set(-s * 0.12, s * 0.86, 0); b1.rotation.y = 0.4; g.add(b1);
    const b2 = b1.clone(); b2.position.x = s * 0.12; b2.rotation.y = -0.4; g.add(b2);
    g.position.set(gx, heightAt(gx, gz), gz); g.rotation.y = Math.random() * 1.2 - 0.6;
    scene.add(g);
  });
}

/* =========================================================
   귀여운 캐릭터 : 산타 & 루돌프
   ========================================================= */
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
const M = {
  red: mat(0xd02a35, { roughness: 0.75 }),
  fur: mat(0xfbf8f2, { roughness: 0.95 }),
  skin: mat(0xffd2b3, { roughness: 0.55 }),
  black: mat(0x1d1a1f, { roughness: 0.35 }),
  eye: mat(0x16121a, { roughness: 0.1, metalness: 0.1 }),
  white: new THREE.MeshBasicMaterial({ color: 0xffffff }),
  cheek: mat(0xff8f9c, { roughness: 0.7, transparent: true, opacity: 0.7 }),
  gold: mat(0xf0c050, { metalness: 0.9, roughness: 0.25 }),
  green: mat(0x2b6b3f, { roughness: 0.8 }),
  brown: mat(0x8b5a3c, { roughness: 0.85 }),
  tan: mat(0xd7b08a, { roughness: 0.85 }),
  hoof: mat(0x3b2a20, { roughness: 0.6 }),
  antler: mat(0xc9a477, { roughness: 0.7 }),
  sack: mat(0x8a4b2f, { roughness: 0.95 }),
  nose: new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xff1a1a, emissiveIntensity: 2.5, roughness: 0.25 }),
};
function part(geo, material, x = 0, y = 0, z = 0, sx = 1, sy = sx, sz = sx) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z); m.scale.set(sx, sy, sz);
  m.castShadow = true;
  return m;
}
const S = (r, w = 24, h = 16) => new THREE.SphereGeometry(r, w, h);
function eyes(parent, y, z, dx, r = 0.055) {
  [-1, 1].forEach((s) => {
    parent.add(part(S(r, 16, 12), M.eye, s * dx, y, z, 1, 1.15, 0.8));
    parent.add(part(S(r * 0.35, 8, 6), M.white, s * dx + r * 0.3, y + r * 0.4, z + r * 0.6));
  });
}

function buildSanta() {
  const root = new THREE.Group(); root.userData.kind = "santa";
  const body = new THREE.Group(); root.add(body);
  // 부츠 + 다리 (엉덩이 피벗 : 걸을 때 앞뒤로 흔듦)
  const legs = [-1, 1].map((s) => {
    const hip = new THREE.Group(); hip.position.set(s * 0.18, 0.44, 0); body.add(hip);
    hip.add(part(S(0.2, 16, 12), M.black, 0, -0.34, 0.05, 0.9, 0.6, 1.3));
    hip.add(part(new THREE.CylinderGeometry(0.13, 0.13, 0.28, 14), M.red, 0, -0.14, 0));
    return hip;
  });
  // 몸통
  body.add(part(S(0.56), M.red, 0, 0.82, 0, 1, 0.95, 0.9));
  const hem = part(new THREE.TorusGeometry(0.46, 0.1, 10, 28), M.fur, 0, 0.42, 0, 1, 1, 0.9); hem.rotation.x = Math.PI / 2; body.add(hem);
  body.add(part(new THREE.CylinderGeometry(0.565, 0.565, 0.13, 32), M.black, 0, 0.74, 0, 1, 1, 0.9));
  body.add(part(new THREE.BoxGeometry(0.2, 0.17, 0.05), M.gold, 0, 0.74, 0.52));
  body.add(part(new THREE.BoxGeometry(0.1, 0.35, 0.05), M.fur, 0, 1.03, 0.47));
  // 팔 (어깨 피벗)
  const arms = [];
  [-1, 1].forEach((s) => {
    const pivot = new THREE.Group(); pivot.position.set(s * 0.5, 1.05, 0);
    const arm = part(new THREE.CapsuleGeometry(0.12, 0.3, 4, 12), M.red, 0, -0.22, 0); pivot.add(arm);
    const cuff = part(new THREE.TorusGeometry(0.11, 0.05, 8, 16), M.fur, 0, -0.43, 0); cuff.rotation.x = Math.PI / 2; pivot.add(cuff);
    pivot.add(part(S(0.13, 16, 12), M.green, 0, -0.53, 0));
    pivot.rotation.z = s * 0.45;
    body.add(pivot); arms.push(pivot);
  });
  // 머리
  const head = new THREE.Group(); head.position.y = 1.5; body.add(head);
  head.add(part(S(0.42, 32, 24), M.skin, 0, 0, 0));
  // 수염 (몽글몽글)
  const beard = [[0, -0.2, 0.2, 0.36], [-0.2, -0.12, 0.18, 0.22], [0.2, -0.12, 0.18, 0.22], [-0.12, -0.34, 0.2, 0.2], [0.12, -0.34, 0.2, 0.2], [0, -0.42, 0.16, 0.18], [-0.3, 0.0, 0.08, 0.15], [0.3, 0.0, 0.08, 0.15]];
  beard.forEach(([x, y, z, r]) => head.add(part(S(r, 16, 12), M.fur, x, y, z, 1, 1, 0.85)));
  [-1, 1].forEach((s) => {
    const m = part(S(0.13, 16, 12), M.fur, s * 0.12, -0.04, 0.38, 1.1, 0.55, 0.7); m.rotation.z = s * -0.35; head.add(m);
    const brow = part(new THREE.CapsuleGeometry(0.03, 0.1, 4, 8), M.fur, s * 0.15, 0.17, 0.37); brow.rotation.z = Math.PI / 2 + s * 0.25; head.add(brow);
    head.add(part(S(0.075, 12, 8), M.cheek, s * 0.25, 0.0, 0.32, 1, 0.65, 0.5));
  });
  head.add(part(S(0.075, 16, 12), mat(0xffa08a), 0, 0.04, 0.42));
  eyes(head, 0.08, 0.37, 0.14);
  // 모자
  const brim = part(new THREE.TorusGeometry(0.38, 0.11, 12, 32), M.fur, 0, 0.27, 0); brim.rotation.x = Math.PI / 2; head.add(brim);
  const hat = new THREE.Group(); hat.position.set(0, 0.32, 0); head.add(hat);
  hat.add(part(new THREE.CylinderGeometry(0.2, 0.38, 0.36, 24), M.red, 0, 0.18, 0));
  const tip = new THREE.Group(); tip.position.set(0, 0.34, 0); tip.rotation.z = -0.9; hat.add(tip);
  tip.add(part(new THREE.ConeGeometry(0.2, 0.5, 20), M.red, 0, 0.22, 0));
  tip.add(part(S(0.11, 16, 12), M.fur, 0, 0.48, 0));
  // 선물 자루
  // 선물 포대 : 왼쪽 어깨 위에서 손으로 주둥이를 잡고 등 뒤로 늘어뜨림
  const sack = new THREE.Group(); sack.position.set(-0.42, 1.42, -0.12); body.add(sack);
  const bag = part(S(0.42, 20, 14), M.sack, -0.12, 0.02, -0.5, 1.05, 1.15, 0.9); bag.rotation.x = 0.35; sack.add(bag);
  const neckS = part(new THREE.CylinderGeometry(0.08, 0.15, 0.32, 12), M.sack, 0.03, 0.02, -0.18); neckS.rotation.x = -1.15; sack.add(neckS);
  const tie = part(new THREE.TorusGeometry(0.09, 0.03, 6, 14), M.gold, 0, 0.06, -0.05); tie.rotation.x = 0.4; sack.add(tie);
  // 포대 밖으로 살짝 보이는 선물
  sack.add(part(new THREE.BoxGeometry(0.22, 0.2, 0.22), mat(0x2f6fbf), 0.06, 0.1, -0.4));
  sack.add(part(new THREE.BoxGeometry(0.18, 0.18, 0.18), mat(0xf2d27a), 0.2, 0.06, -0.52));
  // 왼팔은 위로 들어 포대 주둥이를 잡음
  arms[0].rotation.set(-0.35, 0, -2.75);
  return { root, body, head, arms, legs, hat: tip, sack };
}

function antlerGeo(side) {
  const pts = [[0, 0, 0], [side * 0.08, 0.18, -0.02], [side * 0.18, 0.34, -0.05], [side * 0.22, 0.5, -0.02]].map((p) => new THREE.Vector3(...p));
  const main = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.03, 6);
  const b1 = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[side * 0.1, 0.2, -0.02], [side * 0.02, 0.3, 0.02], [-side * 0.02, 0.38, 0.04]].map((p) => new THREE.Vector3(...p))), 8, 0.024, 6);
  const b2 = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[side * 0.18, 0.34, -0.05], [side * 0.3, 0.42, -0.04], [side * 0.36, 0.5, -0.02]].map((p) => new THREE.Vector3(...p))), 8, 0.022, 6);
  return mergeGeometries([main, b1, b2]);
}
function buildRudolph({ light = true } = {}) {
  const root = new THREE.Group(); root.userData.kind = "rudolph";
  const body = new THREE.Group(); root.add(body);
  // 다리 (엉덩이 피벗 : 걸을 때 흔듦)
  const legs = [[-0.18, 0.3], [0.18, 0.3], [-0.18, -0.32], [0.18, -0.32]].map(([x, z]) => {
    const hip = new THREE.Group(); hip.position.set(x, 0.55, z); body.add(hip);
    hip.add(part(new THREE.CylinderGeometry(0.075, 0.065, 0.5, 12), M.brown, 0, -0.25, 0));
    hip.add(part(new THREE.CylinderGeometry(0.08, 0.085, 0.1, 12), M.hoof, 0, -0.5, 0));
    return hip;
  });
  // 몸통
  const torso = part(new THREE.CapsuleGeometry(0.33, 0.55, 8, 20), M.brown, 0, 0.78, 0); torso.rotation.x = Math.PI / 2; body.add(torso);
  body.add(part(S(0.3, 20, 14), M.tan, 0, 0.66, 0.05, 0.85, 0.7, 1.4));
  body.add(part(S(0.1, 12, 8), M.fur, 0, 0.9, -0.62));
  const tail = body.children[body.children.length - 1];
  // 목 + 목도리 + 방울
  const neck = part(new THREE.CylinderGeometry(0.15, 0.2, 0.45, 14), M.brown, 0, 1.08, 0.38); neck.rotation.x = 0.45; body.add(neck);
  const scarf = part(new THREE.TorusGeometry(0.19, 0.07, 10, 24), M.red, 0, 1.0, 0.36); scarf.rotation.x = Math.PI / 2 + 0.45; body.add(scarf);
  body.add(part(S(0.07, 14, 10), M.gold, 0, 0.92, 0.55));
  // 머리
  const head = new THREE.Group(); head.position.set(0, 1.38, 0.55); body.add(head);
  head.add(part(S(0.3, 28, 20), M.brown, 0, 0, 0, 1, 0.95, 1.05));
  head.add(part(S(0.18, 20, 14), M.tan, 0, -0.08, 0.22, 1, 0.8, 0.9));
  const nose = part(S(0.09, 20, 14), M.nose, 0, -0.04, 0.39); head.add(nose);
  const noseHalo = halo(0xff3030, 0.9, 0.55); noseHalo.position.set(0, -0.04, 0.45); head.add(noseHalo);
  eyes(head, 0.08, 0.24, 0.12, 0.05);
  [-1, 1].forEach((s) => {
    head.add(part(S(0.06, 12, 8), M.cheek, s * 0.2, -0.04, 0.2, 1, 0.65, 0.5));
    const ear = part(new THREE.ConeGeometry(0.08, 0.22, 12), M.brown, s * 0.27, 0.13, -0.02, 1, 1, 0.5);
    ear.rotation.z = s * -1.1; head.add(ear);
    const ant = new THREE.Mesh(antlerGeo(s), M.antler); ant.position.set(s * 0.12, 0.22, -0.05); ant.castShadow = true; head.add(ant);
  });
  const noseLight = light ? new THREE.PointLight(0xff2a2a, 1.5, 3, 2) : null;
  if (noseLight) { noseLight.position.set(0, -0.04, 0.6); head.add(noseLight); }
  return { root, body, head, tail, legs, nose, noseLight, noseHalo };
}

const santa = buildSanta();
santa.root.position.set(2.4, heightAt(2.4, 4.2), 4.2);
santa.root.rotation.y = -0.35;
santa.root.scale.setScalar(1.4);
scene.add(santa.root);
OBSTACLES.push({ x: 0, z: 0, r: 3.0 });            // 크리스마스트리 + 선물 상자

const rudolph = buildRudolph();
rudolph.root.scale.setScalar(1.4);
scene.add(rudolph.root);

/* =========================================================
   CC0 스캔 모델 (Poly Haven) : 그루터기 · 바위 · 등불
   ========================================================= */
const lanternLights = [];
function prep(obj) { obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); return obj; }
gltfLoader.load("./assets/models/tree_stump_01/tree_stump_01.gltf", (g) => {
  const spots = [[-7.2, 0.5, 1.0, 0.4], [7.5, -1.4, 0.9, 2.1], [-6, -11, 1.1, 1]];
  spots.forEach(([x, z, s, r], i) => {
    const m = prep(i ? g.scene.clone() : g.scene);
    m.position.set(x, heightAt(x, z) - 0.12 * s, z); m.scale.setScalar(s); m.rotation.y = r;
    scene.add(m);
    OBSTACLES.push({ x, z, r: 0.75 * s });           // 그루터기(+등불)
    // 그루터기 위 소복한 눈
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.62, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), snowSoft);
    cap.scale.set(s, 0.22 * s, s); cap.position.set(x, m.position.y + 0.36 * s, z); cap.receiveShadow = true;
    scene.add(cap);
  });
  gltfLoader.load("./assets/models/wooden_lantern_01/wooden_lantern_01.gltf", (lg) => {
    lg.scene.traverse((o) => {
      if (o.isMesh && /glass/i.test(o.material.name)) {
        o.material = o.material.clone();
        o.material.emissive = new THREE.Color(0xffa040); o.material.emissiveIntensity = 3;
      }
    });
    prep(lg.scene);
    const places = [[-7.2, 0.5, 1.0], [7.5, -1.4, 0.9]];
    places.forEach(([x, z, s], i) => {
      const l = i ? lg.scene.clone() : lg.scene;
      const top = heightAt(x, z) - 0.12 * s + 0.38 * s + 0.05;
      l.position.set(x, top, z); l.scale.setScalar(1.7);
      scene.add(l);
      const h = halo(0xffa040, 1.8, 0.55); h.position.set(x, top + 0.3, z); scene.add(h);
      const pl = new THREE.PointLight(0xff9a3c, 5, 6, 2); pl.position.set(x, top + 0.4, z);
      if (!IS_MOBILE) scene.add(pl);
      lanternLights.push({ light: pl, halo: h, seed: Math.random() * 10 });
    });
  });
});
gltfLoader.load("./assets/models/rock_09/rock_09.gltf", (g) => {
  const rocks = [[-5, 6.5], [6, 7], [-9, -1.5], [9.5, 3], [-3.5, -8], [4.5, -9.5], [9, -8.5], [-12, 1], [3, 15], [-8, 14]];
  rocks.forEach(([x, z], i) => {
    const m = prep(i ? g.scene.clone() : g.scene);
    const s = 9 + Math.random() * 9;
    m.position.set(x, heightAt(x, z) - 0.08, z); m.scale.setScalar(s); m.rotation.y = Math.random() * 6.28;
    scene.add(m);
    OBSTACLES.push({ x, z, r: 0.065 * s });          // 바위
  });
});

/* 모든 전구 위치가 정해진 뒤 생성 */
buildBulbs();

/* =========================================================
   흩날리는 눈
   ========================================================= */
const SNOW_BOX = { w: 70, h: 26 };
const snowFallMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: { uTime: { value: 0 }, uPR: { value: Q.dpr }, uH: { value: SNOW_BOX.h }, uWind: { value: 0 } },
  vertexShader: `attribute float aSeed; attribute float aSpeed; uniform float uTime; uniform float uPR; uniform float uH; uniform float uWind;
    varying float vA;
    void main(){
      vec3 p = position;
      p.y = mod(p.y - uTime * aSpeed, uH);
      float sw = uTime * (0.4 + aSeed * 0.5) + aSeed * 6.2831;
      p.x += sin(sw) * (0.4 + aSeed * 0.6) + uWind * (uH - p.y) * 0.08;
      p.z += cos(sw * 0.8) * (0.4 + aSeed * 0.5);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      vA = smoothstep(0.0, 1.5, p.y) * smoothstep(uH, uH - 3.0, p.y);
      gl_PointSize = min(28.0, (0.9 + aSeed * 1.4) * uPR * 22.0 / -mv.z);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `varying float vA;
    void main(){ float d = length(gl_PointCoord - .5); float a = smoothstep(.5, .12, d);
      gl_FragColor = vec4(vec3(.93,.96,1.), a * .9 * vA); }`,
});
{
  const n = Q.snow, pos = new Float32Array(n * 3), seed = new Float32Array(n), spd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos.set([(Math.random() - 0.5) * SNOW_BOX.w, Math.random() * SNOW_BOX.h, (Math.random() - 0.5) * SNOW_BOX.w], i * 3);
    seed[i] = Math.random(); spd[i] = 0.6 + Math.random() * 0.9;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  g.setAttribute("aSpeed", new THREE.BufferAttribute(spd, 1));
  const pts = new THREE.Points(g, snowFallMat);
  pts.frustumCulled = false;
  scene.add(pts);
}

/* =========================================================
   걷기 : 방향키·WASD + 바닥 클릭/터치, 원형 장애물 충돌
   ========================================================= */
const WALK_RADIUS = 18.2;   // 광장 중심에서 걸을 수 있는 반지름 (오두막 문 앞까지, 숲은 못 들어감)
const AVATAR_R = 0.7;       // 산타 몸 반지름
const WALK_SPEED = 3.4;     // m/s
// 접속자끼리 겹치지 않도록 광장 앞쪽 반원 위의 무작위 지점에서 시작
const spawnA = Math.PI * (0.15 + Math.random() * 0.7), spawnR = 4.6 + Math.random() * 2;
const me = {
  x: Math.cos(spawnA) * spawnR, z: Math.sin(spawnA) * spawnR, yaw: 0,
  target: null, stuck: 0, walking: false,
  st: { walk: 0, phase: 0, jump: 0, knock: 0, bag: 0, kw: 0, bw: 0 },
  busy: false, faceYaw: null,
};
let following = false;      // 처음 움직이기 전까지 카메라는 광장을 봄

function spawnClear() { resolveCollision(me); santa.root.position.set(me.x, heightAt(me.x, me.z), me.z); }

// 오두막(회전된 직사각형) 밖으로 밀어냄
function pushOutOfCabins(p, R) {
  for (const c of cabinObjs) {
    const cs = Math.cos(c.yaw), sn = Math.sin(c.yaw), dx = p.x - c.x, dz = p.z - c.z;
    let lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
    const ex = c.hw + R, ez = c.hd + R;
    if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
      if (ex - Math.abs(lx) < ez - Math.abs(lz)) lx = Math.sign(lx || 1) * ex; else lz = Math.sign(lz || 1) * ez;
      p.x = c.x + lx * cs + lz * sn; p.z = c.z - lx * sn + lz * cs;
    }
  }
}
// extra : 추가로 피할 원 (예: 루돌프가 산타를 피함)
function resolveCollision(p, R = AVATAR_R, extra = null) {
  for (let it = 0; it < 3; it++) {
    for (const o of extra ? OBSTACLES.concat(extra) : OBSTACLES) {
      const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz), min = o.r + R;
      if (d < min) {
        const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
        p.x = o.x + nx * min; p.z = o.z + nz * min;
      }
    }
    pushOutOfCabins(p, R);
    const r = Math.hypot(p.x, p.z), max = WALK_RADIUS - R;
    if (r > max) { p.x *= max / r; p.z *= max / r; }
  }
  return p;
}
spawnClear();

const keys = new Set();
const KEYMAP = { KeyW: "f", ArrowUp: "f", KeyS: "b", ArrowDown: "b", KeyA: "l", ArrowLeft: "l", KeyD: "r", ArrowRight: "r" };
addEventListener("keydown", (e) => {
  const k = KEYMAP[e.code];
  if (e.target?.closest?.("textarea, input")) return;
  if (!k || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  keys.add(k); me.target = null; following = true;
});
addEventListener("keyup", (e) => { const k = KEYMAP[e.code]; if (k) keys.delete(k); });
addEventListener("blur", () => keys.clear());

// 목적지 표시 링
const marker = new THREE.Mesh(
  new THREE.RingGeometry(0.35, 0.5, 32),
  new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0, depthWrite: false, fog: false })
);
marker.rotation.x = -Math.PI / 2;
scene.add(marker);

const _fwd = new THREE.Vector3();
function updateWalk(dt) {
  let mx = 0, mz = 0, maxStep = WALK_SPEED * dt;
  if (me.busy) {
    // 노크·선물 담기 중에는 제자리에서 문 쪽을 바라봄
    if (me.faceYaw !== null) {
      let dy = me.faceYaw - me.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      me.yaw += dy * Math.min(1, dt * 8);
    }
  } else if (keys.size) {
    camera.getWorldDirection(_fwd); _fwd.y = 0; _fwd.normalize();
    const f = (keys.has("f") ? 1 : 0) - (keys.has("b") ? 1 : 0);
    const r = (keys.has("r") ? 1 : 0) - (keys.has("l") ? 1 : 0);
    mx = _fwd.x * f - _fwd.z * r; mz = _fwd.z * f + _fwd.x * r;
  } else if (me.target) {
    const dx = me.target.x - me.x, dz = me.target.z - me.z, d = Math.hypot(dx, dz);
    if (d < 0.12) me.target = null;
    else { mx = dx; mz = dz; maxStep = Math.min(maxStep, d); }
  }
  const len = Math.hypot(mx, mz);
  let moved = 0;
  if (len > 1e-4) {
    mx /= len; mz /= len;
    const p = resolveCollision({ x: me.x + mx * maxStep, z: me.z + mz * maxStep });
    moved = Math.hypot(p.x - me.x, p.z - me.z);
    me.x = p.x; me.z = p.z;
    // 바라보는 방향을 이동 방향으로 부드럽게
    let dy = Math.atan2(mx, mz) - me.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    me.yaw += dy * Math.min(1, dt * 12);
    // 클릭 이동 중 장애물에 막혀 거의 못 가면 멈춤
    if (me.target) { me.stuck = moved < maxStep * 0.15 ? me.stuck + dt : 0; if (me.stuck > 0.5) { me.target = null; me.stuck = 0; } }
  }
  const walking = moved / dt > 0.3;
  if (walking) { controls.autoRotate = false; clearTimeout(idleTimer); }
  else if (me.walking) { clearTimeout(idleTimer); idleTimer = setTimeout(() => (controls.autoRotate = true), 9000); }
  if (walking !== me.walking) { me.walking = walking; sendPos(true); }
  santa.root.position.set(me.x, heightAt(me.x, me.z), me.z);
  santa.root.rotation.y = me.yaw;
  marker.material.opacity = Math.max(0, marker.material.opacity - dt * (me.target ? 0.3 : 2));
}

// 카메라가 내 산타를 따라감 (오두막·숲을 뚫지 않게 반지름 제한)
const _goal = new THREE.Vector3(), _delta = new THREE.Vector3();
let camFocus = null, focusCabin = null;   // 오두막 앞에서는 문·산타·팻말이 한눈에 보이는 각도로
function updateFollow(dt) {
  if (camFocus) {
    const k = 1 - Math.exp(-dt * 2.5);
    camera.position.lerp(camFocus.pos, k);
    controls.target.lerp(camFocus.target, k);
    return;
  }
  if (!following) return;
  _goal.set(me.x, 2.0, me.z);
  _delta.subVectors(_goal, controls.target).multiplyScalar(1 - Math.exp(-dt * 4));
  controls.target.add(_delta);
  camera.position.add(_delta);
  clampCamera();
}
// 카메라가 숲이나 오두막 안으로 들어가지 않게
function clampCamera() {
  const p = camera.position, r = Math.hypot(p.x, p.z), max = 18.8;
  if (r > max) { p.x *= max / r; p.z *= max / r; }
  if (p.y < 6.2) pushOutOfCabins(p, 0.6);
}

/* =========================================================
   루돌프는 항상 산타 곁에 (산타의 오른쪽 뒤를 따라감)
   ========================================================= */
const RUD_R = 0.8;
function makeFollower(rud, sx, sz, syaw) {
  const f = { rud, x: sx, z: sz, yaw: syaw, walking: false, st: { walk: 0, phase: 0 } };
  placeBeside(f, sx, sz, syaw, true);
  return f;
}
function followGoal(sx, sz, syaw) {
  const lx = 1.45, lz = -0.9, cs = Math.cos(syaw), sn = Math.sin(syaw);
  return { x: sx + lx * cs + lz * sn, z: sz - lx * sn + lz * cs };
}
function placeBeside(f, sx, sz, syaw) {
  const g = resolveCollision(followGoal(sx, sz, syaw), RUD_R, [{ x: sx, z: sz, r: AVATAR_R }]);
  f.x = g.x; f.z = g.z; f.yaw = syaw;
  f.rud.root.position.set(f.x, heightAt(f.x, f.z), f.z); f.rud.root.rotation.y = f.yaw;
}
function updateFollower(f, sx, sz, syaw, dt, spot = null) {
  const g = spot || followGoal(sx, sz, syaw), dx = g.x - f.x, dz = g.z - f.z, d = Math.hypot(dx, dz);
  if (d > 10) { placeBeside(f, sx, sz, syaw); return; }       // 너무 멀어지면 곁으로 순간이동
  let moved = 0;
  if (d > 0.3) {
    const step = Math.min(Math.min(4.8, 1.5 + d * 2.2) * dt, d);
    const p = resolveCollision({ x: f.x + (dx / d) * step, z: f.z + (dz / d) * step }, RUD_R, [{ x: sx, z: sz, r: AVATAR_R }]);
    moved = Math.hypot(p.x - f.x, p.z - f.z);
    if (moved > 1e-4) {
      let dy = Math.atan2(p.x - f.x, p.z - f.z) - f.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      f.yaw += dy * Math.min(1, dt * 10);
    }
    f.x = p.x; f.z = p.z;
  } else {
    let dy = syaw - f.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); f.yaw += dy * Math.min(1, dt * 3);
  }
  f.walking = moved / dt > 0.3;
  f.rud.root.position.set(f.x, heightAt(f.x, f.z), f.z);
  f.rud.root.rotation.y = f.yaw;
}
function animateRudolph(f, t, dt, flash = 0) {
  const r = f.rud, st = f.st;
  st.walk += ((f.walking ? 1 : 0) - st.walk) * Math.min(1, dt * 8);
  st.phase += dt * 11 * st.walk;
  const w = st.walk, sw = Math.sin(st.phase);
  r.legs[0].rotation.x = r.legs[3].rotation.x = sw * 0.55 * w;
  r.legs[1].rotation.x = r.legs[2].rotation.x = -sw * 0.55 * w;
  r.body.position.y = Math.abs(Math.sin(t * 1.6)) * 0.02 * (1 - w) + Math.abs(sw) * 0.05 * w;
  r.head.rotation.x = Math.sin(t * 1.6) * 0.08 + flash * Math.sin(t * 20) * 0.08 + sw * 0.06 * w;
  r.head.rotation.z = Math.sin(t * 0.9) * 0.1 * (1 - w);
  r.tail.position.x = Math.sin(t * 8) * 0.04;
}

const myRudolph = makeFollower(rudolph, me.x, me.z, me.yaw);

/* =========================================================
   산타 동작 (내 산타와 다른 접속자 산타 공용)
   ========================================================= */
function animateSanta(s, st, t, dt, walking) {
  st.walk += ((walking ? 1 : 0) - st.walk) * Math.min(1, dt * 8);
  st.phase += dt * 9 * st.walk;
  const w = st.walk, sw = Math.sin(st.phase);
  const sj = st.jump > 0 ? Math.sin((1 - st.jump) * Math.PI) : 0;
  st.jump = Math.max(0, st.jump - dt * 1.8);
  s.body.position.y = Math.abs(Math.sin(t * 2.2)) * 0.03 * (1 - w) + Math.abs(sw) * 0.06 * w + sj * 0.55;
  s.body.scale.set(1 + Math.sin(t * 2.2) * 0.012, 1 - Math.sin(t * 2.2) * 0.012, 1);
  s.legs[0].rotation.x = sw * 0.6 * w;
  s.legs[1].rotation.x = -sw * 0.6 * w;
  // 오른팔 : 서 있을 땐 손 흔들기, 걸을 땐 앞뒤로 흔들기
  s.arms[1].rotation.z = (2.5 + Math.sin(t * 5) * 0.35) * (1 - w) + 0.4 * w;
  s.arms[1].rotation.x = -sw * 0.7 * w;
  // 노크 : 오른팔을 앞으로 들어 똑똑똑 (1.4초)
  st.kw = (st.kw || 0) + (((st.knock || 0) > 0 ? 1 : 0) - (st.kw || 0)) * Math.min(1, dt * 10);
  if (st.knock > 0) st.knock = Math.max(0, st.knock - dt / 1.4);
  if (st.kw > 0.001) {
    const kt = (1 - (st.knock || 0)) * 1.4, p = (kt - 0.3) / 0.35;
    const tap = p > 0 && p < 3 ? Math.max(0, Math.sin((p % 1) * Math.PI)) : 0;
    s.arms[1].rotation.z += (0.25 - s.arms[1].rotation.z) * st.kw;
    s.arms[1].rotation.x += (-1.35 - tap * 0.35 - s.arms[1].rotation.x) * st.kw;
  }
  // 포대에 담기 : 오른팔을 어깨 위로 넘김 (1초)
  st.bw = (st.bw || 0) + (((st.bag || 0) > 0 ? 1 : 0) - (st.bw || 0)) * Math.min(1, dt * 10);
  if (st.bag > 0) st.bag = Math.max(0, st.bag - dt / 1.0);
  if (st.bw > 0.001) {
    const reach = Math.sin((1 - (st.bag || 0)) * Math.PI);
    s.arms[1].rotation.z += (2.2 + reach * 0.6 - s.arms[1].rotation.z) * st.bw;
    s.arms[1].rotation.x += (0.5 * reach - s.arms[1].rotation.x) * st.bw;
    s.body.rotation.z = -0.08 * reach * st.bw;
  } else s.body.rotation.z = 0;
  // 왼팔은 계속 포대를 잡고 있음
  s.arms[0].rotation.z = -2.75 + Math.sin(t * 2.2) * 0.04;
  s.sack.rotation.x = Math.sin(t * 2.2) * 0.04 - sj * 0.25 + Math.abs(sw) * 0.12 * w;
  s.head.rotation.z = Math.sin(t * 1.3) * 0.07;
  s.head.rotation.y = Math.sin(t * 0.7) * 0.15 * (1 - w);
  s.hat.rotation.z = -0.9 + Math.sin(t * 2.6) * 0.08 + sw * 0.1 * w;
}

/* =========================================================
   다른 접속자 화면 동기화 : WebRTC DataChannel 로 내 위치 전송
   ========================================================= */
const remotes = new Map(); // id -> { s, x, z, yaw, tx, tz, tyaw, mv, lastT, seen, st }
const peerBadge = document.getElementById("peers");
function nameTag(text) {
  const c = document.createElement("canvas"); c.width = 256; c.height = 64;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(10,18,44,.7)"; g.beginPath(); g.roundRect(8, 8, 240, 48, 24); g.fill();
  g.fillStyle = "#fff6e8"; g.font = "bold 26px system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 128, 33);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set(1.0, 0.25, 1); sp.position.y = 2.95;
  return sp;
}
function removeRemote(id) {
  const r = remotes.get(id);
  if (!r) return;
  scene.remove(r.s.root);
  scene.remove(r.rud.rud.root);
  remotes.delete(id);
}
const net = new P2P({
  onPeerOpen: (id) => sendPos(true, id),
  onPeerClose: removeRemote,
  onMessage: (id, m) => {
    if (m.type !== "pos" || typeof m.x !== "number" || typeof m.z !== "number") return;
    let r = remotes.get(id);
    if (!r) {
      const s = buildSanta();
      s.root.scale.setScalar(1.4);
      s.root.userData.kind = "remote";
      s.root.add(nameTag(`친구 ${id.slice(0, 4)}`));
      scene.add(s.root);
      const rd = buildRudolph({ light: false });   // 조명 수를 늘리지 않게 코 조명은 생략
      rd.root.scale.setScalar(1.4); rd.root.userData.kind = "remote";
      scene.add(rd.root);
      r = { s, x: m.x, z: m.z, yaw: m.ry, lastT: 0, st: { walk: 0, phase: 0, jump: 0 }, rud: makeFollower(rd, m.x, m.z, m.ry) };
      remotes.set(id, r);
    }
    if (m.t <= r.lastT) return;          // 늦게 도착한 옛 메시지는 버림
    const p = resolveBounds({ x: m.x, z: m.z });
    Object.assign(r, { tx: p.x, tz: p.z, tyaw: m.ry, mv: !!m.mv, lastT: m.t, seen: performance.now() });
  },
});
function resolveBounds(p) { const r = Math.hypot(p.x, p.z); if (r > WALK_RADIUS) { p.x *= WALK_RADIUS / r; p.z *= WALK_RADIUS / r; } return p; }
// 혼자 쓰는 버전 : 다른 접속자 연결은 시작하지 않음
// if (location.protocol.startsWith("http")) net.start();
// 개발자 도구에서 위치를 확인할 수 있게 (검증용)
window.__village = { me, remotes, net, camera, controls, get rudolph() { return { x: myRudolph.x, z: myRudolph.z }; }, get focus() { return focusCabin?.num ?? null; }, obstacles: OBSTACLES, _skipGifts() { cabinObjs.forEach((c) => (c.state = "done")); collected = CABINS.length; startGuide(); }, get ending() { return ending; }, get cabins() { return cabinObjs.map((c) => ({ num: c.num, state: c.state, stand: { x: c.stand.x, z: c.stand.z } })); } };

let sendClock = 0, lastSent = 0;
function sendPos(force = false, to = null) {
  const now = performance.now();
  const msg = { type: "pos", id: net.id, x: +me.x.toFixed(3), z: +me.z.toFixed(3), ry: +me.yaw.toFixed(3), mv: me.walking ? 1 : 0, t: Date.now() };
  if (to) { net.sendTo(to, msg); return; }
  if (!force && (!me.walking || now - lastSent < 100)) return; // 걷는 중에만 초당 10번
  lastSent = now;
  net.broadcast(msg);
}
// 서 있을 때도 1초마다 생존 신호 (탭이 뒤로 가 화면 갱신이 멈춰도 타이머는 돎)
setInterval(() => { if (!me.walking) sendPos(true); }, 1000);
function updateRemotes(t, dt) {
  const k = 1 - Math.exp(-dt * 10), now = performance.now();
  for (const [id, r] of remotes) {
    if (now - r.seen > 5000) { removeRemote(id); continue; }
    r.x += (r.tx - r.x) * k; r.z += (r.tz - r.z) * k;
    let dy = r.tyaw - r.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); r.yaw += dy * k;
    r.s.root.position.set(r.x, heightAt(r.x, r.z), r.z);
    r.s.root.rotation.y = r.yaw;
    animateSanta(r.s, r.st, t, dt, r.mv);
    updateFollower(r.rud, r.x, r.z, r.yaw, dt);
    animateRudolph(r.rud, t, dt);
  }
  sendClock += dt;
  if (sendClock > 1) { sendClock = 0; peerBadge.textContent = `🎅 접속자 ${net.openCount + 1}명`; }
}

/* =========================================================
   터치 / 클릭 상호작용
   ========================================================= */
const toastEl = document.getElementById("toast");
let toastT;
function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 1800); }
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
let downAt = null;
const anim = { noseFlash: 0 };
canvas.addEventListener("pointerdown", (e) => (downAt = { x: e.clientX, y: e.clientY, t: performance.now() }));
canvas.addEventListener("pointerup", (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8 || performance.now() - downAt.t > 450) return;
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects([santa.root, rudolph.root], true)[0];
  if (hit) {
    let o = hit.object; while (o && !o.userData.kind) o = o.parent;
    if (o?.userData.kind === "santa") { me.st.jump = 1; toast("호호호! 메리 크리스마스 🎅"); }
    if (o?.userData.kind === "rudolph") { anim.noseFlash = 1; toast("루돌프 코가 반짝! ✨"); }
    return;
  }
  // 바닥을 누르면 그 지점(갈 수 있는 가장 가까운 곳)으로 걸어감
  const g = !me.busy && groundMesh && ray.intersectObject(groundMesh, false)[0];
  if (!g) return;
  const p = resolveCollision({ x: g.point.x, z: g.point.z });
  me.target = p; me.stuck = 0; following = true;
  marker.position.set(p.x, heightAt(p.x, p.z) + 0.04, p.z);
  marker.material.opacity = 0.9;
});

/* =========================================================
   오두막 선물 이벤트 : 문 앞 → 노크 → 문 열림 → 선물 상자 → 선물 → 포대에 쏙
   ========================================================= */
const GIFTS = {
  1: { label: "🎂", build: () => giftCake(), box: 0xc8283a, ribbon: 0xf2d27a },
  2: { label: "🧸", build: () => giftBear(), box: 0x2f6fbf, ribbon: 0xffffff },
  3: { label: "🧦👕", build: () => giftSocksShirt(), box: 0x2e8b57, ribbon: 0xc8283a },
  4: { label: "🎒", build: () => giftBag(), box: 0x7a3fa0, ribbon: 0xf2d27a },
  5: { label: "👟", build: () => giftShoes(), box: 0xd9a441, ribbon: 0x2e8b57 },
};

const BOX_SCALE = 1.65, ITEM_SCALE = 2.3;   // 선물 상자 · 선물 크기

/* ---------- 짧은 애니메이션 도우미 ---------- */
const tweens = [];
function tween(dur, update, done) { tweens.push({ t: 0, dur, update, done }); }
function after(sec, fn) { tween(sec, null, fn); }
function updateTweens(dt) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const k = Math.min(1, tw.t / tw.dur);
    tw.update?.(k);
    if (k >= 1) { tweens.splice(i, 1); tw.done?.(); }
  }
}
const easeOut = (k) => 1 - Math.pow(1 - k, 3);
const easeBack = (k) => { const c = 1.7; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); };

/* ---------- 효과음 (WebAudio, 파일 없음) ---------- */
let actx = null;
function audio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
  if (actx.state === "suspended") actx.resume();
  return actx;
}
function knockSound() {
  const c = audio(); if (!c) return;
  const t = c.currentTime, len = 0.09, buf = c.createBuffer(1, c.sampleRate * len, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 6);
  const src = c.createBufferSource(); src.buffer = buf;
  const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 700;
  const o = c.createOscillator(); o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.08);
  const g = c.createGain(); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
  src.connect(lp).connect(g); o.connect(g); g.connect(c.destination);
  src.start(t); o.start(t); o.stop(t + 0.13);
}
function chime(notes = [0, 4, 7, 12], gap = 0.09, vol = 0.12) {
  const c = audio(); if (!c) return;
  notes.forEach((n, i) => {
    const t = c.currentTime + i * gap, f = 880 * Math.pow(2, n / 12);
    const o = c.createOscillator(), g = c.createGain();
    o.type = "sine"; o.frequency.value = f;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 1);
  });
}
function whoosh() {
  const c = audio(); if (!c) return;
  const t = c.currentTime, len = 0.45, buf = c.createBuffer(1, c.sampleRate * len, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.sin((i / d.length) * Math.PI);
  const src = c.createBufferSource(); src.buffer = buf;
  const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 2;
  bp.frequency.setValueAtTime(600, t); bp.frequency.exponentialRampToValueAtTime(2400, t + len);
  const g = c.createGain(); g.gain.value = 0.25;
  src.connect(bp).connect(g).connect(c.destination); src.start(t);
}

/* ---------- 음악 (전부 코드로 합성, 파일 없음 · 곡은 모두 저작권이 끝난 전래 캐롤) ---------- */
let musicBus = null, reverb = null, bgmGain = null, bgmOn = false, musicMuted = false;
const BGM_VOL = 0.5;
function musicOut() {
  const c = audio(); if (!c) return null;
  if (!musicBus) {
    musicBus = c.createGain(); musicBus.connect(c.destination);
    // 넓은 홀 울림
    reverb = c.createConvolver();
    const len = Math.floor(c.sampleRate * 2.6), ir = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); }
    reverb.buffer = ir;
    const wet = c.createGain(); wet.gain.value = 0.32; reverb.connect(wet).connect(musicBus);
    bgmGain = c.createGain(); bgmGain.gain.value = 0; bgmGain.connect(musicBus); bgmGain.connect(reverb);
  }
  return c;
}
function setMusicMuted(m) {
  musicMuted = m;
  const c = musicOut(); if (!c) return;
  musicBus.gain.cancelScheduledValues(c.currentTime);
  musicBus.gain.setTargetAtTime(m ? 0 : 1, c.currentTime, 0.15);
}
// 악기
function bellNote(c, dest, f, t, dur, vol) {
  [[1, "sine", vol], [2, "triangle", vol * 0.25], [3.01, "sine", vol * 0.07]].forEach(([m, type, v]) => {
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = f * m;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.5, dur * 1.6));
    o.connect(g).connect(dest); o.start(t); o.stop(t + Math.max(0.5, dur * 1.6) + 0.05);
  });
}
function brassNote(c, dest, f, t, dur, vol) {
  const g = c.createGain(), lp = c.createBiquadFilter();
  lp.type = "lowpass"; lp.frequency.setValueAtTime(700, t); lp.frequency.linearRampToValueAtTime(2400, t + 0.08); lp.frequency.linearRampToValueAtTime(1600, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.05);
  g.gain.setValueAtTime(vol, t + dur * 0.8); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.15);
  [-7, 7].forEach((det) => { const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det; o.connect(lp); o.start(t); o.stop(t + dur + 0.2); });
  lp.connect(g).connect(dest);
}
function padChord(c, dest, freqs, t, dur, vol) {   // 현악 패드
  const g = c.createGain(), lp = c.createBiquadFilter();
  lp.type = "lowpass"; lp.frequency.value = 1400;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.35);
  g.gain.setValueAtTime(vol, t + dur); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.6);
  freqs.forEach((f) => [-10, 10].forEach((det) => { const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det; o.connect(lp); o.start(t); o.stop(t + dur + 0.7); }));
  lp.connect(g).connect(dest);
}
function noiseHit(c, dest, t, len, hp, vol, pow = 3) {
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * len), c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, pow);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = "highpass"; f.frequency.value = hp;
  const g = c.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(dest); src.start(t);
}
function timpani(c, dest, t, f, vol) {
  const o = c.createOscillator(), g = c.createGain();
  o.frequency.setValueAtTime(f * 1.3, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.08);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
  o.connect(g).connect(dest); o.start(t); o.stop(t + 1.5);
  noiseHit(c, dest, t, 0.08, 200, vol * 0.4, 4);
}

/* 배경 캐롤 : Jingle Bells (오르골 + 베이스 + 썰매 방울, 계속 반복) */
function scheduleBgm(t0) {
  const c = actx, dest = bgmGain;
  const B = 493.88, C = 523.25, D = 587.33, G = 392, A = 440;
  const v1 = [[B,1],[B,1],[B,2], [B,1],[B,1],[B,2], [B,1],[D,1],[G,1.5],[A,.5], [B,4],
    [C,1],[C,1],[C,1.5],[C,.5], [C,1],[B,1],[B,1],[B,.5],[B,.5]];
  const mel = [...v1, [B,1],[A,1],[A,1],[B,1], [A,2],[D,2], ...v1, [D,1],[D,1],[C,1],[A,1], [G,4]];
  const roots = [98, 98, 98, 98, 130.81, 98, 110, 146.83, 98, 98, 98, 98, 130.81, 98, 146.83, 98];
  const CH = { 98: [196, 246.94, 293.66], 130.81: [196, 261.63, 329.63], 110: [220, 277.18, 329.63], 146.83: [220, 293.66, 369.99] };
  const beat = 0.32;
  let t = t0;
  mel.forEach(([f, len]) => { bellNote(c, dest, f * 2, t, len * beat, 0.16); t += len * beat; });
  roots.forEach((r, bar) => {
    const tb = t0 + bar * 4 * beat;
    bellNote(c, dest, r, tb, beat * 1.8, 0.16); bellNote(c, dest, r * 1.5, tb + 2 * beat, beat * 1.8, 0.11);
    padChord(c, dest, CH[r], tb, beat * 3.6, 0.012);
    for (let k = 0; k < 4; k++) noiseHit(c, dest, tb + k * beat, 0.1, 6500, k % 2 ? 0.07 : 0.035);
  });
  return t0 + 64 * beat;
}
let bgmTimer = null;
function startBgm() {
  const c = musicOut(); if (!c || bgmOn) return;
  bgmOn = true;
  const loop = (t0) => {
    const end = scheduleBgm(t0);
    bgmTimer = setTimeout(() => loop(end), Math.max(0, (end - c.currentTime - 2) * 1000));
  };
  loop(c.currentTime + 0.3);
  bgmGain.gain.setTargetAtTime(BGM_VOL, c.currentTime, 0.8);
}
function duckBgm(down) {
  const c = actx; if (!c || !bgmGain) return;
  bgmGain.gain.cancelScheduledValues(c.currentTime);
  bgmGain.gain.setTargetAtTime(down ? 0 : BGM_VOL, c.currentTime, down ? 0.4 : 1.5);
}

/* 드론쇼 캐롤 : Joy to the World (금관 + 현악 + 팀파니 + 심벌, 웅장하게) */
function grandCarol() {
  const c = musicOut(); if (!c) return 0;
  const out = c.createGain(); out.gain.value = 0.55; out.connect(musicBus); out.connect(reverb);
  const D5 = 587.33, Cs5 = 554.37, B4 = 493.88, A4 = 440, G4 = 392, Fs4 = 369.99, E4 = 329.63, D4 = 293.66;
  const mel = [[D5,1],[Cs5,.75],[B4,.25],[A4,1.5],[G4,.5],[Fs4,1],[E4,1],[D4,1.5],[A4,.5],[B4,1.5],[B4,.5],[Cs5,1.5],[Cs5,.5],[D5,2.5],
    [D5,.5],[D5,.5],[Cs5,.5],[B4,.5],[A4,.75],[G4,.25],[Fs4,1], [D5,.5],[D5,.5],[Cs5,.5],[B4,.5],[A4,.75],[G4,.25],[Fs4,1],
    [E4,1],[A4,1],[D5,4]];
  const Dc = [146.83, 220, 293.66, 369.99], Gc = [196, 246.94, 293.66, 392], Ac = [220, 277.18, 329.63, 440];
  const chords = [[0,4,Dc],[4,1,Gc],[5,1,Ac],[6,2,Dc],[8,2,Gc],[10,2,Ac],[12,4,Dc],[16,1,Dc],[17,1,Gc],[18,2,Dc],[20,1,Dc],[21,1,Gc],[22,2,Dc],[24,2,Ac],[26,4,Dc]];
  const ROOT = new Map([[Dc, 73.42], [Gc, 98], [Ac, 110]]);
  const beat = 0.55, t0 = c.currentTime + 0.1;
  let t = t0;
  mel.forEach(([f, len]) => {
    brassNote(c, out, f, t, len * beat * 0.95, 0.05);
    brassNote(c, out, f / 2, t, len * beat * 0.95, 0.04);
    bellNote(c, out, f * 2, t, len * beat, 0.05);
    t += len * beat;
  });
  chords.forEach(([b, len, ch]) => {
    const tb = t0 + b * beat;
    padChord(c, out, ch, tb, len * beat, 0.02);
    brassNote(c, out, ROOT.get(ch), tb, len * beat * 0.9, 0.05);
    timpani(c, out, tb, ROOT.get(ch), 0.5);
  });
  noiseHit(c, out, t0, 2.8, 3500, 0.35, 2);                       // 시작 심벌
  noiseHit(c, out, t0 + 26 * beat, 3.5, 3500, 0.4, 2);            // 마지막 심벌
  for (let k = 0; k < 6; k++) timpani(c, out, t0 + 26 * beat + k * 0.09, 73.42, 0.25);   // 팀파니 롤
  return (t - t0) + 1.5;
}

/* ---------- 선물 상자 ---------- */
function makeGiftBox(color, ribbon) {
  const g = new THREE.Group(), s = 0.6;
  const bm = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
  const rm = new THREE.MeshStandardMaterial({ color: ribbon, roughness: 0.35, metalness: 0.25 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.75, s), bm); base.position.y = s * 0.375; g.add(base);
  [[s * 1.01, s * 0.76, s * 0.14], [s * 0.14, s * 0.76, s * 1.01]].forEach(([a, b, c]) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(a, b, c), rm); r.position.y = s * 0.375; g.add(r);
  });
  const lid = new THREE.Group(); lid.position.y = s * 0.75; g.add(lid);
  const top = new THREE.Mesh(new THREE.BoxGeometry(s * 1.08, s * 0.16, s * 1.08), bm); top.position.y = s * 0.08; lid.add(top);
  [[s * 1.09, s * 0.17, s * 0.14], [s * 0.14, s * 0.17, s * 1.09]].forEach(([a, b, c]) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(a, b, c), rm); r.position.y = s * 0.08; lid.add(r);
  });
  [-1, 1].forEach((k) => {
    const loop = new THREE.Mesh(new THREE.TorusGeometry(s * 0.14, s * 0.045, 8, 16), rm);
    loop.position.set(k * s * 0.13, s * 0.27, 0); loop.rotation.y = k * 0.5; lid.add(loop);
  });
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return { group: g, lid };
}

/* ---------- 선물 5종 (코드로 만든 작은 3D 모델) ---------- */
const sm = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
function giftCake() {
  const g = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.03, 32), sm(0xf5f5f5, { roughness: 0.3 })); plate.position.y = 0.015; g.add(plate);
  const t1 = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 32), sm(0xffc2d1)); t1.position.y = 0.15; g.add(t1);
  const ic1 = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.035, 8, 32), sm(0xfffaf0)); ic1.rotation.x = Math.PI / 2; ic1.position.y = 0.27; g.add(ic1);
  const t2 = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.2, 32), sm(0xfffaf0)); t2.position.y = 0.37; g.add(t2);
  const ic2 = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.03, 8, 28), sm(0xffc2d1)); ic2.rotation.x = Math.PI / 2; ic2.position.y = 0.47; g.add(ic2);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2, b = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), sm(0xd61f3c, { roughness: 0.3 }));
    b.position.set(Math.cos(a) * 0.29, 0.3, Math.sin(a) * 0.29); g.add(b);
  }
  [[-0.08, 0], [0.08, 0]].forEach(([x, z], i) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.16, 8), sm(i ? 0x6fb6ff : 0xffd36b)); c.position.set(x, 0.55, z); g.add(c);
    const f = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffc04a }));
    f.scale.y = 1.6; f.position.set(x, 0.66, z); g.add(f);
  });
  return g;
}
function giftBear() {
  const g = new THREE.Group(), fur = sm(0xb07a4a, { roughness: 0.95 }), light = sm(0xe8c49a, { roughness: 0.95 }), dark = sm(0x1d1a1f, { roughness: 0.2 });
  const add = (geo, m, x, y, z, sx = 1, sy = sx, sz = sx) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.scale.set(sx, sy, sz); g.add(o); return o; };
  add(new THREE.SphereGeometry(0.22, 20, 16), fur, 0, 0.25, 0, 1, 1.05, 0.9);
  add(new THREE.SphereGeometry(0.13, 16, 12), light, 0, 0.23, 0.13, 1, 1.1, 0.5);
  add(new THREE.SphereGeometry(0.19, 20, 16), fur, 0, 0.6, 0);
  add(new THREE.SphereGeometry(0.08, 14, 10), light, 0, 0.56, 0.16, 1, 0.8, 0.8);
  add(new THREE.SphereGeometry(0.03, 10, 8), dark, 0, 0.59, 0.23);
  [-1, 1].forEach((s) => {
    add(new THREE.SphereGeometry(0.07, 14, 10), fur, s * 0.15, 0.76, -0.02);
    add(new THREE.SphereGeometry(0.04, 10, 8), light, s * 0.15, 0.76, 0.03, 1, 1, 0.5);
    add(new THREE.SphereGeometry(0.025, 10, 8), dark, s * 0.07, 0.65, 0.16);
    add(new THREE.SphereGeometry(0.08, 14, 10), fur, s * 0.21, 0.33, 0.06, 0.8, 1.2, 0.8);
    add(new THREE.SphereGeometry(0.09, 14, 10), fur, s * 0.12, 0.07, 0.1, 0.9, 0.8, 1.2);
  });
  [-1, 1].forEach((s) => { const b = add(new THREE.ConeGeometry(0.05, 0.08, 10), sm(0xd61f3c), s * 0.045, 0.44, 0.15); b.rotation.z = s * Math.PI / 2; });
  return g;
}
function giftSocksShirt() {
  const g = new THREE.Group();
  // 티셔츠
  const sh = new THREE.Shape();
  sh.moveTo(-0.2, 0); sh.lineTo(0.2, 0); sh.lineTo(0.2, 0.36); sh.lineTo(0.34, 0.28); sh.lineTo(0.42, 0.42); sh.lineTo(0.22, 0.56);
  sh.quadraticCurveTo(0, 0.48, -0.22, 0.56); sh.lineTo(-0.42, 0.42); sh.lineTo(-0.34, 0.28); sh.lineTo(-0.2, 0.36); sh.closePath();
  const shirt = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.06, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2 }), sm(0x2f4f8f, { roughness: 0.9 }));
  shirt.position.set(0, 0.05, -0.08); g.add(shirt);
  const heart = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), sm(0xff6f8f)); heart.scale.set(1, 1, 0.3); heart.position.set(0, 0.36, 0); g.add(heart);
  // 양말 한 켤레
  [-1, 1].forEach((s) => {
    const sock = new THREE.Group();
    const red = sm(0xd02a35, { roughness: 0.9 }), white = sm(0xfbf8f2, { roughness: 0.95 });
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.22, 4, 12), red); leg.position.y = 0.2; sock.add(leg);
    const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.12, 4, 12), red); foot.rotation.x = Math.PI / 2; foot.position.set(0, 0.06, 0.07); sock.add(foot);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.06, 16), white); cuff.position.y = 0.34; sock.add(cuff);
    [0.16, 0.24].forEach((y) => { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.025, 16), white); st.position.y = y; sock.add(st); });
    sock.position.set(s * 0.22, 0, 0.12); sock.rotation.y = s * -0.3;
    g.add(sock);
  });
  return g;
}
function giftBag() {   // 🎒 백팩
  const g = new THREE.Group();
  const main = sm(0xd94848, { roughness: 0.75 }), dark = sm(0x8a2332, { roughness: 0.75 }), gold = sm(0xf0c050, { metalness: 0.85, roughness: 0.3 });
  const add = (geo, m, x, y, z, sx = 1, sy = sx, sz = sx) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.scale.set(sx, sy, sz); g.add(o); return o; };
  add(new THREE.CapsuleGeometry(0.2, 0.22, 6, 18), main, 0, 0.31, 0, 1, 1, 0.62);              // 몸통
  add(new THREE.CapsuleGeometry(0.135, 0.05, 6, 16), dark, 0, 0.2, 0.1, 1, 1, 0.5);              // 앞주머니
  add(new THREE.BoxGeometry(0.22, 0.014, 0.014), gold, 0, 0.29, 0.168);                           // 앞주머니 지퍼
  add(new THREE.BoxGeometry(0.03, 0.05, 0.012), gold, 0.08, 0.27, 0.172);                         // 지퍼 손잡이
  const zip = add(new THREE.TorusGeometry(0.19, 0.008, 6, 24, Math.PI), gold, 0, 0.44, 0.0, 1, 0.9, 1);   // 윗지퍼
  zip.rotation.y = Math.PI / 2;
  const handle = add(new THREE.TorusGeometry(0.055, 0.014, 8, 16, Math.PI), dark, 0, 0.62, -0.02); handle.rotation.y = 0;
  [-1, 1].forEach((k) => {
    add(new THREE.CapsuleGeometry(0.06, 0.08, 4, 10), dark, k * 0.19, 0.2, 0, 0.7, 1, 0.9);      // 옆주머니
    add(new THREE.BoxGeometry(0.055, 0.44, 0.03), dark, k * 0.09, 0.32, -0.14);                   // 어깨끈
  });
  g.scale.setScalar(1.15);
  return g;
}
function giftShoes() {
  const g = new THREE.Group();
  [-1, 1].forEach((s) => {
    const shoe = new THREE.Group();
    const sole = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.24, 4, 12), sm(0xffffff, { roughness: 0.5 }));
    sole.rotation.x = Math.PI / 2; sole.scale.set(1.15, 1, 0.45); sole.position.y = 0.04; shoe.add(sole);
    const upper = new THREE.Mesh(new THREE.SphereGeometry(0.12, 18, 12), sm(0x3a6fd8, { roughness: 0.6 }));
    upper.scale.set(0.85, 0.75, 1.6); upper.position.set(0, 0.1, -0.01); shoe.add(upper);
    const toe = new THREE.Mesh(new THREE.SphereGeometry(0.08, 14, 10), sm(0xffffff, { roughness: 0.5 })); toe.scale.set(1.1, 0.7, 1); toe.position.set(0, 0.07, 0.15); shoe.add(toe);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.02, 8, 16), sm(0xffffff)); collar.rotation.x = Math.PI / 2; collar.position.set(0, 0.18, -0.08); shoe.add(collar);
    for (let i = 0; i < 3; i++) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.012, 0.012), sm(0xffffff)); l.position.set(0, 0.17 - i * 0.015, 0.02 + i * 0.04); l.rotation.x = -0.5; shoe.add(l); }
    shoe.position.set(s * 0.14, 0, 0); shoe.rotation.y = s * 0.15;
    g.add(shoe);
  });
  g.scale.setScalar(1.25);
  return g;
}

/* ---------- 질문 카드 UI ---------- */
const askEl = document.getElementById("ask"), askTitle = document.getElementById("askTitle"), askText = document.getElementById("askText"), askBtn = document.getElementById("askBtn");
let askKey = null, askAction = null;
function showAsk(key, title, text, btn, action, big = false) {
  if (askKey === key) return;
  askKey = key; askAction = action;
  askTitle.textContent = title; askText.textContent = text;
  askText.classList.toggle("big", big);
  askBtn.textContent = btn || ""; askBtn.hidden = !btn;
  askEl.classList.remove("show"); void askEl.offsetWidth; askEl.classList.add("show");
}
function hideAsk() { if (askKey === null) return; askKey = null; askAction = null; askEl.classList.remove("show"); }
askBtn.addEventListener("click", () => { const a = askAction; hideAsk(); a?.(); });

/* ---------- 흐름 ---------- */
let collected = 0;
function faceTowards(x, z) { me.faceYaw = Math.atan2(x - me.x, z - me.z); }

function knockAndOpen(c) {
  me.busy = true; me.target = null; keys.clear();
  // 상자가 놓일 자리와 겹치지 않게 산타가 문 옆 정해진 자리로 살짝 이동
  const sx = me.x, sz = me.z;
  tween(0.35, (k) => { const e = easeOut(k); me.x = sx + (c.stand.x - sx) * e; me.z = sz + (c.stand.z - sz) * e; });
  faceTowards(c.giftAt.x, c.giftAt.z);
  me.st.knock = 1;
  [0.35, 0.7, 1.05].forEach((s) => after(s, knockSound));
  after(1.5, () => {
    c.doorway.visible = true;
    chime([0, 7, 12], 0.12, 0.08);
    tween(0.9, (k) => { c.hinge.rotation.y = 1.75 * easeOut(k); c.boost = k; });
    // 문 안쪽에서 선물 상자가 나타남
    const box = makeGiftBox(GIFTS[c.num].box, GIFTS[c.num].ribbon);
    box.group.position.copy(c.giftAt); box.group.rotation.y = c.yaw;
    box.group.scale.setScalar(0.001);
    scene.add(box.group);
    c.box = box;
    c.boxObstacle = { x: c.giftAt.x, z: c.giftAt.z, r: 0.85 };
    OBSTACLES.push(c.boxObstacle);
    after(0.5, () => tween(0.5, (k) => box.group.scale.setScalar(Math.max(0.001, BOX_SCALE * easeBack(k)))));
    after(1.1, () => { c.state = "open"; me.busy = false; me.faceYaw = null; });
  });
  c.state = "knocking";
}

function unwrap(c) {
  me.busy = true; me.target = null; keys.clear();
  faceTowards(c.giftAt.x, c.giftAt.z);
  c.state = "unwrapping";
  const { lid, group } = c.box;
  chime([0, 4, 7, 12, 16], 0.08, 0.1);
  tween(0.7, (k) => {
    lid.position.y = 0.45 + easeOut(k) * 0.9;
    lid.rotation.x = -k * 1.3; lid.rotation.z = k * 0.6;
    lid.scale.setScalar(1 - k * 0.6);
  }, () => (lid.visible = false));
  // 선물이 상자에서 솟아오름
  const item = GIFTS[c.num].build();
  item.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  const start = c.giftAt.clone().add(new THREE.Vector3(0, 0.5, 0));
  item.position.copy(start); item.scale.setScalar(0.001);
  scene.add(item);
  const sparkle = halo(0xffe08a, 0.1, 0.9); sparkle.position.copy(start).add(new THREE.Vector3(0, 0.5, 0)); scene.add(sparkle);
  after(0.3, () => tween(0.8, (k) => {
    const e = easeBack(k);
    item.scale.setScalar(Math.max(0.001, e * ITEM_SCALE));
    item.position.y = start.y + easeOut(k) * 0.9;
    item.rotation.y = k * Math.PI * 2;
    sparkle.scale.setScalar(0.1 + k * 5); sparkle.material.opacity = 0.9 * (1 - k);
  }, () => { scene.remove(sparkle); showAsk("reveal", "선물이 나왔어요!", GIFTS[c.num].label, null, null, true); }));
  // 잠시 보여준 뒤 산타가 포대에 담음
  after(2.4, () => {
    hideAsk();
    me.st.bag = 1;
    whoosh();
    const from = item.position.clone(), to = new THREE.Vector3();
    const s0 = item.scale.x;
    tween(0.95, (k) => {
      santa.sack.children[0].getWorldPosition(to); to.y += 0.25;
      const mid = from.clone().lerp(to, 0.5); mid.y = Math.max(from.y, to.y) + 1.1;
      const a = from.clone().lerp(mid, k), b = mid.clone().lerp(to, k);
      item.position.copy(a.lerp(b, k));
      item.scale.setScalar(Math.max(0.001, s0 * (1 - k * 0.92)));
      item.rotation.y += 0.2;
    }, () => {
      scene.remove(item);
      collected++;
      // 포대가 불룩해짐
      const grow = 1 + collected * 0.06;
      tween(0.35, (k) => santa.sack.scale.setScalar(grow + Math.sin(k * Math.PI) * 0.18));
      chime([12, 7], 0.1, 0.08);
      // 빈 상자는 사라짐
      tween(0.5, (k) => group.scale.setScalar(Math.max(0.001, BOX_SCALE * (1 - k))), () => {
        scene.remove(group);
        OBSTACLES.splice(OBSTACLES.indexOf(c.boxObstacle), 1);
      });
      c.state = "done";
      c.sign.children[1].material[4].emissiveIntensity = 0.55;
      me.busy = false; me.faceYaw = null;
      if (collected === CABINS.length) {
        toast("🎉 선물 5개를 모두 모았어요!");
        chime([0, 4, 7, 12, 16, 19, 24], 0.1, 0.12);
        after(2.2, startGuide);
      } else toast(`🎁 선물 ${collected} / ${CABINS.length}`);
    });
  });
}

function updateCabins(dt) {
  // 열린 문 안쪽 불빛 강조
  for (const c of cabinObjs) if (c.boost) cabinLightsByCabin(c, c.boost);
  if (me.busy) return;
  let near = null, best = 1.9;
  for (const c of cabinObjs) {
    const d = Math.hypot(me.x - c.stand.x, me.z - c.stand.z);
    if (d < best) { best = d; near = c; }
  }
  // 문 앞 2.6m 안이면 카메라를 오두막 쪽으로
  let focusC = null;
  for (const c of cabinObjs) if (Math.hypot(me.x - c.stand.x, me.z - c.stand.z) < 2.6) focusC = c;
  if (endingCam()) return;
  setFocus(focusC);
  if (!near) { if (askKey !== "reveal") hideAsk(); return; }
  if (near.state === "closed") showAsk(`door${near.num}`, `${near.num}번 오두막`, "문을 열어보시겠습니까?", "🚪 문 열기", () => knockAndOpen(near));
  else if (near.state === "open") showAsk(`box${near.num}`, `${near.num}번 오두막`, "선물 상자가 놓여 있어요", "🎁 선물 상자 열어보기", () => unwrap(near));
  else if (near.state === "done") showAsk(`done${near.num}`, `${near.num}번 오두막`, `${GIFTS[near.num].label} ✓`, null, null, true);
}
// 오두막 앞에서 사용자가 직접 화면을 돌리면 그 오두막을 떠날 때까지 자동 카메라를 멈춤
let focusReleased = null;
controls.addEventListener("start", () => { if (focusCabin) { focusReleased = focusCabin; camFocus = null; following = true; } });
function setFocus(c) {
  focusCabin = c;
  if (c !== focusReleased) focusReleased = null;
  if (!c || c === focusReleased) { if (camFocus) { camFocus = null; following = true; } return; }
  if (!c.cam) {
    const D = c.hd * 2;
    c.cam = {
      // 정면 앞에서 문 · 선물 상자 · 산타 · 루돌프 · 팻말이 한눈에 보이게
      pos: c.group.localToWorld(new THREE.Vector3(0.1, 3.1, D / 2 + 7.8)),
      target: c.group.localToWorld(new THREE.Vector3(-1.6, 1.0, D / 2 + 0.8)),
    };
    // 루돌프는 문을 가리지 않게 카메라 반대편(창문 앞)으로 비켜섬
    const rs = c.group.localToWorld(new THREE.Vector3(-4.1, 0, D / 2 + 2.5));
    c.rudSpot = { x: rs.x, z: rs.z };
  }
  camFocus = c.cam;
}
function cabinLightsByCabin(c, k) {
  const entry = cabinLights.find((l) => l.light === c.light);
  if (entry) entry.base = 14 + k * 10;
}

/* =========================================================
   엔딩 : 선물 5개 → 트리 앞 안내 → MAKE A WISH → 편지가 별로 슈웅
          → 별이 빛나며 트리 점등 → 빵빠레 → "생일 축하해 진우야!" 드론쇼
   ========================================================= */
const WISH_SPOT = { x: 0, z: 4.3 };       // 트리 정면 (산타가 설 자리)
const endFx = { star: 1, spin: true };
let ending = 0;                            // 0 평소 · 1 트리로 안내 · 2 소원 카드 · 3 연출 중 · 4 끝
let endCam = null, endReleased = false;
const hintEl = document.getElementById("hint");
const wishEl = document.getElementById("wish"), wishText = document.getElementById("wishText"), wishBtn = document.getElementById("wishBtn");

function endingCam() { return !!endCam && !endReleased; }
const CAM_LIMITS = { maxDistance: controls.maxDistance, maxPolarAngle: controls.maxPolarAngle };
function setEndCam(cam) {
  endCam = cam; endReleased = false; camFocus = cam; controls.enabled = ending !== 3;
  // 연출 카메라는 아래에서 올려다보거나 멀리 빠지므로 궤도 제한을 잠시 풂
  controls.maxDistance = 40; controls.maxPolarAngle = Math.PI * 0.92;
}
function releaseEndCam(forget = false) {
  if (forget) endCam = null; else endReleased = true;
  camFocus = null; following = true;
  Object.assign(controls, CAM_LIMITS);
}
controls.addEventListener("start", () => { if (endCam && !endReleased) releaseEndCam(); });

/* ---------- 1. 트리 앞으로 안내 : 발밑 화살표 + 트리 앞 빛기둥 ---------- */
const guide = new THREE.Group(); guide.visible = false; scene.add(guide);
const arrow = (() => {
  const sh = new THREE.Shape();
  sh.moveTo(0, 0.62); sh.lineTo(0.42, 0.12); sh.lineTo(0.17, 0.12); sh.lineTo(0.17, -0.45);
  sh.lineTo(-0.17, -0.45); sh.lineTo(-0.17, 0.12); sh.lineTo(-0.42, 0.12); sh.closePath();
  const m = new THREE.Mesh(new THREE.ShapeGeometry(sh), new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.95, depthWrite: false, fog: false, side: THREE.DoubleSide }));
  m.rotation.x = -Math.PI / 2;            // 바닥에 눕힘 (모양의 +y가 진행 방향 -z)
  const holder = new THREE.Group(); holder.add(m);
  const glow = halo(0xffc060, 1.8, 0.55); glow.position.y = 0.1; holder.add(glow);
  return holder;
})();
scene.add(arrow); arrow.visible = false;
{
  // 트리 앞 바닥 링 + 위로 뻗는 빛기둥
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 1.0, 48), new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.85, depthWrite: false, fog: false, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; guide.add(ring); guide.userData.ring = ring;
  const c = document.createElement("canvas"); c.width = 4; c.height = 128;
  const g = c.getContext("2d"), gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, "rgba(255,210,120,0)"); gr.addColorStop(1, "rgba(255,210,120,0.9)");
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.95, 7, 32, 1, true), new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(c), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide, opacity: 0.55,
  }));
  beam.position.y = 3.5; guide.add(beam); guide.userData.beam = beam;
  guide.position.set(WISH_SPOT.x, heightAt(WISH_SPOT.x, WISH_SPOT.z) + 0.05, WISH_SPOT.z);
}
function startGuide() {
  if (ending) return;
  ending = 1;
  guide.visible = true;
  hintEl.textContent = "✨ 반짝이는 화살표를 따라 트리 앞으로 가 봐";
  toast("🎄 이제 트리 앞으로 가 봐!");
}

/* ---------- 2. 소원 카드 ---------- */
function openWish() {
  ending = 2;
  wishEl.classList.add("show");
  setEndCam({ pos: new THREE.Vector3(0, 2.4, 10.8), target: new THREE.Vector3(0, 4.2, 0) });
  me.faceYaw = Math.PI;
}
function closeWish() {
  ending = 1;
  wishEl.classList.remove("show");
  wishText.blur();
  releaseEndCam(true);
}
wishText.addEventListener("input", () => { wishBtn.disabled = !wishText.value.trim(); });
wishBtn.addEventListener("click", () => {
  const msg = wishText.value.trim();
  if (!msg || ending !== 2) return;
  wishEl.classList.remove("show");
  wishText.blur();
  playFinale(msg);
});

/* ---------- 3. 편지지 ---------- */
function letterMesh(msg) {
  const W = 256, H = 320, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#fff8ec"; g.fillRect(0, 0, W, H);
  g.strokeStyle = "#e9cfb0"; g.lineWidth = 2;
  for (let y = 86; y < H - 20; y += 34) { g.beginPath(); g.moveTo(22, y); g.lineTo(W - 22, y); g.stroke(); }
  g.strokeStyle = "#c8283a"; g.lineWidth = 8; g.strokeRect(8, 8, W - 16, H - 16);
  g.fillStyle = "#c8283a"; g.font = "italic 700 30px Georgia, serif"; g.textAlign = "center"; g.fillText("My Wish ⭐", W / 2, 56);
  g.fillStyle = "#3a2a4a"; g.font = "600 21px 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
  // 글자 단위 줄바꿈
  const lines = []; let cur = "";
  for (const ch of [...msg]) {
    if (ch === "\n") { lines.push(cur); cur = ""; continue; }
    if (g.measureText(cur + ch).width > W - 56) { lines.push(cur); cur = ch.trim() ? ch : ""; } else cur += ch;
  }
  if (cur) lines.push(cur);
  lines.slice(0, 6).forEach((l, i) => g.fillText(l, W / 2, 80 + i * 34));
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.25), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: false, transparent: true }));
  return m;
}

/* ---------- 4. 빵빠레 파티클 (종이 꽃가루 + 불꽃) ---------- */
const FX_N = IS_MOBILE ? 900 : 1800;
const fx = {
  pos: new Float32Array(FX_N * 3), vel: new Float32Array(FX_N * 3), col: new Float32Array(FX_N * 3),
  info: new Float32Array(FX_N * 3),   // seed, alpha, kind(0 꽃가루, 1 불꽃)
  life: new Float32Array(FX_N), next: 0,
};
fx.pos.fill(-999);
const fxGeo = new THREE.BufferGeometry();
fxGeo.setAttribute("position", new THREE.BufferAttribute(fx.pos, 3));
fxGeo.setAttribute("aColor", new THREE.BufferAttribute(fx.col, 3));
fxGeo.setAttribute("aInfo", new THREE.BufferAttribute(fx.info, 3));
const fxMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: { uTime: { value: 0 }, uPR: { value: Q.dpr } },
  vertexShader: `attribute vec3 aColor; attribute vec3 aInfo; uniform float uTime; uniform float uPR;
    varying vec3 vC; varying float vA; varying float vK; varying float vS;
    void main(){ vC = aColor; vA = aInfo.y; vK = aInfo.z; vS = aInfo.x;
      vec4 mv = modelViewMatrix * vec4(position, 1.);
      gl_PointSize = min(64., (vK > .5 ? 1.6 : 1.0) * uPR * 70.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `uniform float uTime; varying vec3 vC; varying float vA; varying float vK; varying float vS;
    void main(){
      vec2 q = gl_PointCoord - .5;
      if (vK > .5) { float d = length(q) * 2.; float a = pow(max(0., 1. - d), 2.); gl_FragColor = vec4(vC * (1.2 + (1. - d) * 1.5), a * vA); return; }
      float an = vS * 40. + uTime * (3. + vS * 4.); float cs = cos(an), sn = sin(an);
      q = mat2(cs, -sn, sn, cs) * q;
      float w = .1 + .32 * abs(sin(uTime * (6. + vS * 6.) + vS * 20.));
      if (abs(q.x) > w || abs(q.y) > .2) discard;
      gl_FragColor = vec4(vC, vA);
    }`,
});
const fxPts = new THREE.Points(fxGeo, fxMat); fxPts.frustumCulled = false; scene.add(fxPts);
const CONFETTI = [0xff4d6d, 0xffd36b, 0x6fe08a, 0x6fb6ff, 0xffffff, 0xc77dff, 0xff9a3c].map((c) => new THREE.Color(c));
function emit(x, y, z, vx, vy, vz, color, kind, life) {
  const i = fx.next; fx.next = (fx.next + 1) % FX_N;
  fx.pos.set([x, y, z], i * 3); fx.vel.set([vx, vy, vz], i * 3); fx.col.set([color.r, color.g, color.b], i * 3);
  fx.info.set([Math.random(), 1, kind], i * 3); fx.life[i] = life;
}
// 바닥에서 위로 '빵!' 터지는 꽃가루 대포
function popper(x, z, aimX, aimZ, n = IS_MOBILE ? 110 : 200) {
  const y = heightAt(x, z) + 0.4;
  for (let i = 0; i < n; i++) {
    const sp = 7 + Math.random() * 6, a = Math.random() * Math.PI * 2, spread = Math.random() * 0.42;
    const dx = aimX * 0.35 + Math.cos(a) * spread, dz = aimZ * 0.35 + Math.sin(a) * spread, dy = 1;
    const l = Math.hypot(dx, dy, dz);
    emit(x, y, z, dx / l * sp, dy / l * sp, dz / l * sp, CONFETTI[i % CONFETTI.length], 0, 4.5 + Math.random() * 2);
  }
}
// 하늘에서 터지는 불꽃
function firework(x, y, z, color, n = IS_MOBILE ? 90 : 160) {
  const c = new THREE.Color(color);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u), sp = 4 + Math.random() * 1.5;
    emit(x, y, z, Math.cos(a) * r * sp, u * sp, Math.sin(a) * r * sp, i % 4 ? c : CONFETTI[4], 1, 1.4 + Math.random() * 0.8);
  }
  const h = halo(color, 0.5, 1); h.position.set(x, y, z); scene.add(h);
  tween(0.7, (k) => { h.scale.setScalar(0.5 + k * 9); h.material.opacity = 1 - k; }, () => scene.remove(h));
}
let fxActive = false;
function updateFx(dt, t) {
  fxMat.uniforms.uTime.value = t;
  if (!fxActive) return;
  const P = fx.pos, V = fx.vel, I = fx.info;
  for (let i = 0; i < FX_N; i++) {
    if (fx.life[i] <= 0) continue;
    fx.life[i] -= dt;
    const j = i * 3, spark = I[j + 2] > 0.5;
    const drag = Math.exp(-dt * (spark ? 1.6 : 2.2));
    V[j] *= drag; V[j + 2] *= drag; V[j + 1] = V[j + 1] * drag - (spark ? 2.2 : 3.2) * dt;
    if (!spark && V[j + 1] < -1.1) V[j + 1] = -1.1;            // 종이는 하늘하늘 떨어짐
    P[j] += V[j] * dt + (spark ? 0 : Math.sin(t * 3 + I[j] * 30) * 0.6 * dt);
    P[j + 1] += V[j + 1] * dt; P[j + 2] += V[j + 2] * dt;
    const gy = spark ? -99 : heightAt(P[j], P[j + 2]) + 0.03;
    if (P[j + 1] < gy) { P[j + 1] = gy; V[j] = V[j + 1] = V[j + 2] = 0; }
    I[j + 1] = Math.min(1, fx.life[i] / (spark ? 0.6 : 1.2));
    if (fx.life[i] <= 0) { I[j + 1] = 0; P[j + 1] = -999; }
  }
  fxGeo.attributes.position.needsUpdate = true;
  fxGeo.attributes.aInfo.needsUpdate = true;
  fxGeo.attributes.aColor.needsUpdate = true;
}

/* ---------- 5. 효과음 : 빵빠레 · 펑 ---------- */
function brass(freq, at, dur, vol = 0.09) {
  const c = audio(); if (!c) return;
  const t = c.currentTime + at, g = c.createGain(), lp = c.createBiquadFilter();
  lp.type = "lowpass"; lp.frequency.setValueAtTime(900, t); lp.frequency.linearRampToValueAtTime(2600, t + 0.06);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
  g.gain.setValueAtTime(vol, t + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  [-6, 6].forEach((det) => {
    const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = freq; o.detune.value = det;
    o.connect(lp); o.start(t); o.stop(t + dur + 0.05);
  });
  lp.connect(g).connect(c.destination);
}
function fanfare() {
  const G4 = 392, C5 = 523.3, E5 = 659.3, G5 = 784;
  brass(G4, 0, 0.13); brass(G4, 0.15, 0.13); brass(G4, 0.3, 0.13); brass(C5, 0.45, 0.55);
  brass(E5, 1.02, 0.16); brass(C5, 1.2, 0.16);
  [C5, E5, G5].forEach((f) => brass(f, 1.4, 1.5, 0.07));
}
function pop(at = 0) {
  const c = audio(); if (!c) return;
  const t = c.currentTime + at, len = 0.25, buf = c.createBuffer(1, c.sampleRate * len, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 4);
  const src = c.createBufferSource(); src.buffer = buf;
  const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 500;
  const g = c.createGain(); g.gain.value = 0.5;
  src.connect(hp).connect(g).connect(c.destination); src.start(t);
}


/* ---------- 6. 드론쇼 : "생일 축하해 / 진우야!" ---------- */
let drones = null;
function textPoints(lines, maxN) {
  const W = 1024, H = 512, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
  // 필기체 (기기에 있는 손글씨 글꼴 순서대로 사용)
  const font = (px) => `700 ${px}px 'Snell Roundhand', 'Apple Chancery', 'Segoe Script', 'Brush Script MT', 'Dancing Script', cursive`;
  let px = 175; g.font = font(px);
  const widest = Math.max(...lines.map((l) => g.measureText(l).width));
  px = Math.min(Math.floor(H / (lines.length * 0.9)), Math.floor(px * (W * 0.94) / widest)); g.font = font(px);
  g.strokeStyle = "#fff"; g.lineWidth = Math.max(3, px * 0.045); g.lineJoin = "round";   // 가는 획도 드론이 채울 수 있게 굵게
  lines.forEach((l, i) => { const y = H / 2 + (i - (lines.length - 1) / 2) * px * 0.86; g.strokeText(l, W / 2, y); g.fillText(l, W / 2, y); });
  const data = g.getImageData(0, 0, W, H).data;
  let pts = [], step;
  for (step = 4; step < 20; step++) {
    pts = [];
    for (let y = 0; y < H; y += step) for (let x = (y / step) % 2 ? step / 2 : 0; x < W; x += step) if (data[(y * W + (x | 0)) * 4 + 3] > 140) pts.push([x / W - 0.5, 0.5 - y / H]);
    if (pts.length <= maxN) break;
  }
  return { pts, spacing: step / W };
}
function startDrones() {
  // 세로 화면에서는 3줄로 나눠 글자를 크게
  const lines = camera.aspect < 1.2 ? ["2nd B-day", "with", "songsari ❣"] : ["2nd B-day", "with songsari ❣"];
  const { pts, spacing } = textPoints(lines, 3200);
  // 화면 가로에 맞춰 글자판 크기 결정 (세로 모바일에서도 잘리지 않게)
  const C = new THREE.Vector3(0, 14.6, -3), dist = camera.position.distanceTo(C) || 20;
  const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
  const width = Math.min(14, 2 * dist * Math.tan(hHalf) * 0.72);
  const n = pts.length, tgt = new Float32Array(n * 3), start = new Float32Array(n * 3), del = new Float32Array(n), seed = new Float32Array(n);
  pts.forEach(([u, v], i) => {
    tgt.set([C.x + u * width, C.y + v * width, C.z], i * 3);
    let sx, sz;
    do { sx = (Math.random() - 0.5) * 26; sz = -14 + Math.random() * 15; } while (Math.hypot(sx, sz) < 4);
    start.set([sx, heightAt(sx, sz) + 0.3, sz], i * 3);
    del[i] = (u + 0.5) * 1.4 + Math.random() * 0.9;
    seed[i] = Math.random();
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(tgt, 3));
  g.setAttribute("aStart", new THREE.BufferAttribute(start, 3));
  g.setAttribute("aDelay", new THREE.BufferAttribute(del, 1));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uT: { value: 0 }, uTime: { value: 0 }, uFocal: { value: 800 }, uFly: { value: 3.6 }, uSz: { value: spacing * width * 1.15 } },
    vertexShader: `attribute vec3 aStart; attribute float aDelay; attribute float aSeed; uniform float uT; uniform float uTime; uniform float uFocal; uniform float uFly; uniform float uSz;
      varying vec3 vC; varying float vA;
      void main(){
        float k = clamp((uT - aDelay) / uFly, 0., 1.);
        float e = k < .5 ? 4. * k * k * k : 1. - pow(-2. * k + 2., 3.) / 2.;
        vec3 p = mix(aStart, position, e);
        p.y += sin(k * 3.14159) * (2.5 + aSeed * 2.);
        p += vec3(sin(uTime * 1.1 + aSeed * 40.), cos(uTime * .9 + aSeed * 30.), 0.) * .05 * k;
        float formed = smoothstep(.92, 1., k);
        vec3 gold = vec3(1., .78, .42), pink = vec3(1., .42, .66), ice = vec3(.65, .82, 1.);
        vec3 show = mix(gold, pink, .5 + .5 * sin(position.x * .55 - uTime * 2.2));
        vC = mix(ice, show, formed) * (.85 + .25 * sin(uTime * 7. + aSeed * 60.));
        vA = k > 0. ? 1. : .45;
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        gl_PointSize = clamp(uFocal * uSz * (k > 0. ? 1. : .6) / -mv.z, 2., 48.);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5) * 2.; float core = smoothstep(.45, 0., d); float glow = pow(max(0., 1. - d), 2.);
        gl_FragColor = vec4(vC * (glow * .8 + core * 1.3), vA); }`,
  });
  const p = new THREE.Points(g, m); p.frustumCulled = false; scene.add(p);
  drones = { mesh: p, mat: m, t: 0 };
  // 드론이 뜨는 소리 (부드러운 상승 화음)
  duckBgm(true);
  const len = grandCarol();
  after(len + 1, () => duckBgm(false));   // 웅장한 캐롤이 끝나면 배경 캐롤이 다시
}

/* ---------- 7. 전체 연출 ---------- */
function playFinale(msg) {
  ending = 3;
  guide.visible = false; arrow.visible = false;
  me.busy = true; me.target = null; keys.clear(); me.faceYaw = Math.PI;
  hintEl.textContent = "💌 소원이 별에게 날아가는 중…";
  setEndCam({ pos: new THREE.Vector3(0, 3.3, 12.8), target: new THREE.Vector3(0, 5.1, 0) });

  // 편지지가 산타 앞에서 나타나 트리를 감아 돌며 별로 슈웅
  const letter = letterMesh(msg);
  const p0 = new THREE.Vector3(me.x, 1.7, me.z - 0.5);
  letter.position.copy(p0); letter.scale.setScalar(0.001); scene.add(letter);
  tween(0.5, (k) => letter.scale.setScalar(Math.max(0.001, easeBack(k))));
  me.st.bag = 1;
  const starPos = starMesh.position.clone();
  const a0 = Math.atan2(p0.z, p0.x), r0 = Math.hypot(p0.x, p0.z);
  const trail = [];
  after(0.9, () => {
    whoosh();
    let last = 0;
    tween(3.0, (k) => {
      const e = k * k * (3 - 2 * k);
      const a = a0 + e * Math.PI * 2.6, r = (r0 + 0.4) * (1 - e) + 0.0 * e;
      letter.position.set(Math.cos(a) * r, p0.y + (starPos.y - p0.y) * Math.pow(e, 0.85), Math.sin(a) * r);
      letter.rotation.set(Math.sin(k * 20) * 0.35, -a + Math.PI / 2, Math.cos(k * 16) * 0.3);
      letter.scale.setScalar(Math.max(0.05, 1 - e * 0.85));
      if (k - last > 0.03) {               // 반짝이 꼬리
        last = k;
        const s = halo(0xffe7a8, 0.45, 0.8); s.position.copy(letter.position); scene.add(s); trail.push(s);
        tween(0.8, (q) => { s.material.opacity = 0.8 * (1 - q); s.scale.setScalar(0.45 * (1 - q * 0.6)); }, () => scene.remove(s));
      }
      if (k > 0.55 && k < 0.57) whoosh();
    }, () => {
      scene.remove(letter);
      starBurst();
    });
  });
}
function starBurst() {
  endFx.spin = false;
  // 별 안으로 쏙 → 별이 크게 빛남
  chime([12, 16, 19, 24, 28], 0.07, 0.1);
  const flash = halo(0xfff4d0, 0.5, 1); flash.position.copy(starMesh.position); scene.add(flash);
  tween(1.1, (k) => { flash.scale.setScalar(0.5 + easeOut(k) * 14); flash.material.opacity = 1 - k; }, () => scene.remove(flash));
  const baseHalo = starHalo.scale.x;
  tween(1.2, (k) => {
    const pulse = Math.sin(k * Math.PI);
    starMesh.scale.setScalar(1 + pulse * 0.9 + k * 0.35);
    starMesh.material.emissiveIntensity = 2.2 + pulse * 9 + k * 2;
    starHalo.scale.setScalar(baseHalo * (1 + pulse * 1.6 + k * 0.6));
    endFx.star = 1 + pulse * 3 + k * 0.8;
  });
  // 트리 전체 점등 : 꼭대기에서 아래로
  after(0.7, () => {
    chime([0, 4, 7, 11, 12, 16, 19, 23, 24], 0.08, 0.06);
    const glow = halo(0xffb060, 1, 0); glow.position.set(0, 3.8, 0); scene.add(glow);
    tween(2.0, (k) => {
      bulbMat.uniforms.uWave.value = 8.8 - k * 10;
      glow.scale.setScalar(4 + k * 8); glow.material.opacity = 0.32 * k;
    });
    after(2.1, finaleParty);
  });
}
function finaleParty() {
  // 빵빠레! 트리 둘레에서 꽃가루 대포 + 하늘 불꽃
  hintEl.textContent = "🎉";
  fxActive = true;
  duckBgm(true);
  fanfare();
  me.st.jump = 1;
  const N = 8;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + 0.2, x = Math.cos(a) * 4.2, z = Math.sin(a) * 4.2;
    after(i * 0.08 + (i % 2) * 0.3, () => { popper(x, z, Math.cos(a), Math.sin(a)); pop(); });
  }
  const fw = [[-4, 10, -2, 0xff4d6d], [4.5, 11, -1, 0xffd36b], [0, 12.5, -4, 0x6fb6ff], [-6, 12, -5, 0xc77dff], [6, 9.5, -4, 0x6fe08a]];
  fw.forEach(([x, y, z, c], i) => after(0.6 + i * 0.35, () => { firework(x, y, z, c); pop(); }));
  // 카메라를 뒤로 빼며 드론쇼
  after(2.6, () => {
    setEndCam({ pos: new THREE.Vector3(0, 3.6, 17.6), target: new THREE.Vector3(0, 10.6, -2) });
    document.querySelector(".title").style.opacity = "0";   // 드론 글씨가 가리지 않게 제목은 잠시 숨김
    after(1.0, () => {
      startDrones();
      after(6.8, () => {
        ending = 4;
        controls.enabled = true;
        me.busy = false; me.faceYaw = null;
        hintEl.textContent = "🎂 Happy birthday, 진우! 🎂";
        // 마지막 축하 불꽃 한 번 더
        [[-5, 17.5, -4, 0xffd36b], [5, 17, -4, 0xff4d6d], [0, 18.5, -5, 0xffffff]].forEach(([x, y, z, c], i) => after(i * 0.3, () => { firework(x, y, z, c); pop(); }));
      });
    });
  });
}

/* ---------- 매 프레임 ---------- */
const _ad = new THREE.Vector3();
function updateEnding(dt, t) {
  updateFx(dt, t);
  if (drones) {
    drones.t += dt; drones.mat.uniforms.uT.value = drones.t; drones.mat.uniforms.uTime.value = t;
    drones.mat.uniforms.uFocal.value = renderer.domElement.height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  }
  if (!ending) return;
  const d = Math.hypot(me.x - WISH_SPOT.x, me.z - WISH_SPOT.z);
  if (ending === 1 || ending === 2) {
    // 트리 앞 빛기둥 · 링 출렁임
    const ring = guide.userData.ring, beam = guide.userData.beam, pulse = 0.5 + 0.5 * Math.sin(t * 3);
    ring.scale.setScalar(1 + pulse * 0.15); ring.material.opacity = 0.55 + pulse * 0.4;
    beam.material.opacity = 0.35 + pulse * 0.25;
    // 발밑 화살표 : 산타 앞쪽에서 트리 앞을 가리킴
    arrow.visible = ending === 1 && d > 2.2;
    if (arrow.visible) {
      _ad.set(WISH_SPOT.x - me.x, 0, WISH_SPOT.z - me.z).normalize();
      const ax = me.x + _ad.x * 1.5, az = me.z + _ad.z * 1.5;
      arrow.position.set(ax, heightAt(ax, az) + 0.12 + Math.abs(Math.sin(t * 4)) * 0.12, az);
      arrow.rotation.y = Math.atan2(-_ad.x, -_ad.z);
    }
  }
  if (ending === 1 && d < 1.4 && !me.busy) openWish();
  else if (ending === 2 && d > 2.2) closeWish();
  else if (ending === 2 && endReleased && d < 1.4 && !wishEl.classList.contains("show")) wishEl.classList.add("show");
  if (ending === 4 && me.walking && endCam) { releaseEndCam(true); document.querySelector(".title").style.opacity = ""; }
}

/* =========================================================
   애니메이션 루프
   ========================================================= */
const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;

  starMat.uniforms.uTime.value = t;
  bulbMat.uniforms.uTime.value = t;
  snowFallMat.uniforms.uTime.value = t;
  snowFallMat.uniforms.uWind.value = Math.sin(t * 0.13) * 0.6;
  updateSmoke(dt, t);

  // 불빛이 살짝 일렁임
  for (const c of cabinLights) c.light.intensity = c.base * (0.9 + 0.1 * Math.sin(t * 3.1 + c.seed) * Math.sin(t * 1.7 + c.seed * 2));
  for (const l of lanternLights) { const f = 0.85 + 0.15 * Math.sin(t * 7 + l.seed) * Math.sin(t * 3.3 + l.seed); l.light.intensity = 5 * f; l.halo.material.opacity = 0.5 * f; }
  windowMat.emissiveIntensity = 2.5 + Math.sin(t * 2.3) * 0.15;
  if (starMesh) { starMesh.rotation.y = endFx.spin ? t * 0.6 : 0; starLight.intensity = (10 + Math.sin(t * 2) * 2) * endFx.star; }

  // 내 산타 걷기 + 다른 접속자
  updateWalk(dt);
  animateSanta(santa, me.st, t, dt, me.walking);
  sendPos();
  updateRemotes(t, dt);
  updateTweens(dt);
  updateCabins(dt);
  updateEnding(dt, t);

  // 루돌프 : 내 산타를 따라다님 + 고개 끄덕 + 꼬리 + 코 반짝
  anim.noseFlash = Math.max(0, anim.noseFlash - dt * 0.8);
  updateFollower(myRudolph, me.x, me.z, me.yaw, dt, focusCabin?.rudSpot);
  animateRudolph(myRudolph, t, dt, anim.noseFlash);
  const pulse = 0.5 + 0.5 * Math.sin(t * 3);
  M.nose.emissiveIntensity = 1.8 + pulse * 1.2 + anim.noseFlash * 6;
  rudolph.noseLight.intensity = 1 + pulse * 1.2 + anim.noseFlash * 10;
  rudolph.noseHalo.material.opacity = 0.4 + pulse * 0.25 + anim.noseFlash * 0.4;
  rudolph.noseHalo.scale.setScalar(0.8 + pulse * 0.25 + anim.noseFlash * 1.4);

  updateFollow(dt);
  clampCamera();
  controls.update();
  renderer.render(scene, camera);
}

function onResize() {
  camera.aspect = innerWidth / innerHeight;
  camera.fov = fovFor(camera.aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener("resize", onResize);

manager.onLoad = () => {
  document.getElementById("loader").classList.add("hide");
  document.body.classList.add("ready");
  setTimeout(() => document.getElementById("intro").classList.add("show"), 700);
};
document.getElementById("introBtn").addEventListener("click", () => {
  document.getElementById("intro").classList.remove("show");
  audio();   // 첫 터치로 효과음 준비
  startBgm();
  document.getElementById("musicBtn").hidden = false;
  canvas.focus();
});
manager.onError = (url) => console.warn("불러오기 실패:", url);
renderer.setAnimationLoop(frame);

// 🎵 버튼 : 음악 끄기 / 켜기
document.getElementById("musicBtn").addEventListener("click", (e) => {
  setMusicMuted(!musicMuted);
  e.currentTarget.classList.toggle("off", musicMuted);
  e.currentTarget.textContent = musicMuted ? "🔇" : "🎵";
});
