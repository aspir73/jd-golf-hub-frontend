// JD Golf 3D 라운드 - 지도 모듈. 그래픽(threeEngine)과 실사(vworldEngine)가 같은 함수 이름을 쓴다.
// 거리 계산에는 저장된 공개 고도(calc.gridH)만 쓰고, 브이월드 지형은 그릴 때만 쓴다.
// 브이월드 타일·지형·모델은 저장하거나 내보내지 않는다.
import { GRID, gridH, bpt, near, nb, at, fw, segD, clamp } from './calc.js';

const { sin, cos, hypot, atan2, PI, max, min, abs, floor, random } = Math;
const { F0, GW, ST } = GRID;

/* ================= 그래픽 엔진 (three.js r128) ================= */
export function threeEngine(st, THREE) {
  const R = new THREE.WebGLRenderer({ antialias: true });
  R.setPixelRatio(min(devicePixelRatio || 1, 2));
  R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap; R.shadowMap.autoUpdate = false;
  st.prepend(R.domElement);
  const sc = new THREE.Scene(), cm = new THREE.PerspectiveCamera(46, 1, 1, 2600), dyn = new THREE.Group();
  let grp, ball, line, H;
  sc.add(dyn);
  {
    const c = document.createElement('canvas'); c.width = 4; c.height = 512;
    const g = c.getContext('2d'), q = g.createLinearGradient(0, 0, 0, 512);
    [[0, '#4f9bd0'], [0.34, '#a4cfe4'], [0.52, '#e6efe4'], [1, '#e6efe4']].forEach((a) => q.addColorStop(...a));
    g.fillStyle = q; g.fillRect(0, 0, 4, 512); sc.background = new THREE.CanvasTexture(c);
  }
  sc.fog = new THREE.Fog(0xd3e4df, 380, 1500);
  sc.add(new THREE.HemisphereLight(0xe4f2ff, 0x5d7446, 0.62));
  const sun = new THREE.DirectionalLight(0xfff0cf, 0.72);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0012; sc.add(sun, sun.target);
  const wipe = (g) => { g.traverse((o) => { o.geometry && o.geometry.dispose(); if (o.material) { o.material.map && o.material.map.dispose(); o.material.dispose(); } }); g.clear(); };
  const lam = (c, o) => new THREE.MeshLambertMaterial({ color: c, ...o });
  const gh = (x, f) => gridH(H, x, f);
  const V = (x, f, y = 0) => new THREE.Vector3(x, gh(x, f) + y, -f);
  const hzOf = (k) => H.hz.filter((h) => h.k === k);

  const texture = () => {
    const W = 1024, HT = 2048, c = document.createElement('canvas'); c.width = W; c.height = HT;
    const g = c.getContext('2d'), LF = (H.NF - 1) * ST, X = (x) => ((x + GW / 2) / GW) * W, Y = (f) => HT - ((f - F0) / LF) * HT;
    const path = (p) => { g.beginPath(); p.forEach((q, i) => g[i ? 'lineTo' : 'moveTo'](X(q[0]), Y(q[1]))); };
    const poly = (p) => { path(p); g.closePath(); };
    const bl = (b, k) => Array.from({ length: 60 }, (_, i) => bpt(b, (i / 60) * 2 * PI, k));
    g.fillStyle = '#4b7a3a'; g.fillRect(0, 0, W, HT);
    const side = (k, add = 0) => {
      const a = [], b = [];
      for (let s = 0; s <= H.L; s += 3) {
        const q = at(H, s), r = at(H, s + 1.5), z = at(H, s - 1.5), dx = r[0] - z[0], df = r[1] - z[1], l = hypot(dx, df) || 1, w = typeof k === 'number' ? k : k(s) + add;
        if (w > 0) { a.push([q[0] + (df / l) * w, q[1] - (dx / l) * w]); b.unshift([q[0] - (df / l) * w, q[1] + (dx / l) * w]); }
      }
      return a.concat(b);
    };
    g.lineJoin = g.lineCap = 'round'; poly(side(H.ob - 14)); g.fillStyle = '#5f9345'; g.fill();
    const strip = (l, w) => {
      const o = [];
      l.forEach((p, i) => { const a = l[max(0, i - 1)], b = l[min(l.length - 1, i + 1)], dx = b[0] - a[0], df = b[1] - a[1], q = hypot(dx, df) || 1; o.push([p[0] + (df / q) * w, p[1] - (dx / q) * w]); });
      l.slice().reverse().forEach((p, j) => { const i = l.length - 1 - j, a = l[max(0, i - 1)], b = l[min(l.length - 1, i + 1)], dx = b[0] - a[0], df = b[1] - a[1], q = hypot(dx, df) || 1; o.push([p[0] - (df / q) * w, p[1] + (dx / q) * w]); });
      return o;
    };
    H.oth.forEach((o) => { g.fillStyle = '#5f9345'; poly(strip(o.l, 27)); g.fill(); });
    H.oth.forEach((o) => { g.fillStyle = '#74a953'; poly(strip(o.l, 13)); g.fill(); g.fillStyle = '#93c96c'; poly(bl({ x: o.g[0], f: o.g[1], a: o.r[2], b: o.r[3], r: H.th, s: 1 }, 1)); g.fill(); });
    for (let i = 0; i < 42000; i++) { g.fillStyle = i % 2 ? 'rgba(25,60,20,.13)' : 'rgba(190,215,120,.10)'; const r = 1 + random() * 2.4; g.fillRect(random() * W, random() * HT, r, r); }
    poly(side((s) => fw(H, s), 4)); g.fillStyle = '#6ba34a'; g.fill();
    g.save(); poly(side((s) => fw(H, s))); g.clip(); g.fillStyle = '#84bf58'; g.fillRect(0, 0, W, HT); g.fillStyle = '#75b14e';
    for (let s = H.fs; s < H.L; s += 16) {
      const a = at(H, s), b = at(H, s + 8), an = atan2(b[0] - a[0], b[1] - a[1]), w = 50, p = (q, k) => [q[0] + cos(an) * w * k, q[1] - sin(an) * w * k];
      poly([p(a, -1), p(a, 1), p(b, 1), p(b, -1)]); g.fill();
    }
    g.restore();
    g.fillStyle = '#8ccb60'; g.fillRect(X(-4.5), Y(8), (9 / GW) * W, (12 / LF) * HT);
    poly(bl(H.green, 1.28)); g.fillStyle = '#7dbb55'; g.fill();
    g.save(); poly(bl(H.green, 1)); g.clip(); g.fillStyle = '#a3dd78'; g.fillRect(0, 0, W, HT); g.fillStyle = '#98d46e';
    for (let x = -150; x < 150; x += 5) g.fillRect(X(x), 0, (2.5 / GW) * W, HT);
    g.restore();
    hzOf('water').forEach((b) => { poly(bl(b, 1.12)); g.fillStyle = '#8a8a5a'; g.fill(); poly(bl(b, 1)); g.fillStyle = '#2f5a55'; g.fill(); });
    hzOf('sand').forEach((b) => { poly(bl(b, 1.1)); g.fillStyle = '#4f8038'; g.fill(); poly(bl(b, 1)); g.fillStyle = '#ead9a6'; g.fill(); });
    const t = new THREE.CanvasTexture(c); t.anisotropy = R.capabilities.getMaxAnisotropy(); return t;
  };

  return {
    V, h: gh, el: R.domElement, real: false,
    setHole(h) { H = h; },
    size(w, h) { R.setSize(w, h, false); cm.aspect = w / h; cm.fov = w / h < 0.9 ? 54 : 44; cm.updateProjectionMatrix(); },
    build() {
      if (grp) { wipe(grp); sc.remove(grp); }
      grp = new THREE.Group(); sc.add(grp);
      const NX = H.NX, NF = H.NF, Z = H.Hz;
      const g = new THREE.PlaneGeometry(GW, (NF - 1) * ST, NX - 1, NF - 1), P = g.attributes.position;
      for (let k = 0; k < P.count; k++) { const i = k % NX, j = NF - 1 - floor(k / NX); P.setXYZ(k, i * ST - GW / 2, Z[j * NX + i], -(F0 + j * ST)); }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, lam(0xffffff, { map: texture() })); m.receiveShadow = true; grp.add(m);
      hzOf('water').forEach((w) => {
        const q = new THREE.ShapeGeometry(new THREE.Shape(Array.from({ length: 64 }, (_, i) => new THREE.Vector2(...bpt(w, (i / 64) * 2 * PI, 1.02)))));
        q.rotateX(-PI / 2);
        const e = new THREE.Mesh(q, new THREE.MeshPhongMaterial({ color: 0x2f86b5, specular: 0xbfe6ff, shininess: 60 })); e.position.y = w.y; grp.add(e);
      });
      // 나무(그래픽 지도 장식 - 위치는 추정이라 확률 계산에는 쓰지 않는다)
      const T = [], r = ((s) => () => (s = (s * 16807) % 2147483647) / 2147483647)(H.idx * 91 + 13);
      for (let n = 0; n < 9000 && T.length < 850; n++) {
        const x = (r() - 0.5) * GW * 0.99, f = F0 + r() * (NF - 2) * ST, [d] = near(H, x, f), a = abs(d), w = H.ob - 13;
        if (a < w - 8 || (a < w && r() > 0.12) || hypot(x, f) < 24 || (f < -20 && a < 20) || nb(H.green, x, f) < 2.1 || H.hz.some((b) => nb(b, x, f) < 1.4) || H.oth.some((o) => segD(o.l, x, f) < 23 || hypot(x - o.l[0][0], f - o.l[0][1]) < 16)) continue;
        T.push([x, f, 0.7 + r() * 0.7, r()]);
      }
      const pine = T.filter((t) => t[3] < 0.6), oak = T.filter((t) => t[3] >= 0.6), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), C = new THREE.Color();
      const inst = (geo, list, fn, cols) => {
        if (!list.length) return;
        const e = new THREE.InstancedMesh(geo, lam(0xffffff), list.length);
        list.forEach((t, i) => {
          const [y, sx, sy] = fn(t);
          Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t[3] * 40);
          M.compose(new THREE.Vector3(t[0], gh(t[0], t[1]) + y, -t[1]), Q, new THREE.Vector3(sx, sy, sx));
          e.setMatrixAt(i, M); e.setColorAt(i, C.set(cols[floor(t[3] * 997) % cols.length]));
        });
        e.castShadow = true; grp.add(e);
      };
      const pc = ['#2c5b38', '#34683d', '#264f33'];
      inst(new THREE.ConeGeometry(2.7, 7, 7), pine, (t) => [4.6 * t[2], t[2], t[2]], pc);
      inst(new THREE.ConeGeometry(1.9, 6, 7), pine, (t) => [8.6 * t[2], t[2], t[2]], pc);
      inst(new THREE.CylinderGeometry(0.35, 0.5, 3, 5), T, () => [1.2, 1, 1], ['#6b5138']);
      inst(new THREE.IcosahedronGeometry(3.4, 1), oak, (t) => [5 * t[2], t[2], t[2] * 1.05], ['#5e8f3c', '#719f45', '#4f8139', '#8aa748']);
      const mid = H.L / 2;
      [[430, 70, '#7fa283', 1], [640, 125, '#9dbbaa', 2], [900, 190, '#b7cdc6', 3]].forEach(([rr, ht, col, sd]) => {
        const p = [], ix = [];
        for (let i = 0; i <= 120; i++) {
          const a = (i / 120) * 2 * PI, y = ht * (0.5 + 0.22 * sin(a * 5 + sd + H.idx) + 0.16 * sin(a * 11 + sd * 3) + 0.09 * sin(a * 23 + sd));
          p.push(sin(a) * rr * 0.8, -60, -mid - cos(a) * rr * 1.05, sin(a) * rr * 0.8, y, -mid - cos(a) * rr * 1.05);
          if (i < 120) ix.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
        }
        const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); q.setIndex(ix);
        grp.add(new THREE.Mesh(q, new THREE.MeshBasicMaterial({ color: col, side: 2, fog: false })));
      });
      const base = new THREE.Mesh(new THREE.CircleGeometry(900, 40), new THREE.MeshBasicMaterial({ color: 0x7fa283 }));
      base.rotation.x = -PI / 2; base.position.set(0, -10, -mid); grp.add(base);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 9, 6), lam(0xffffff)); pole.position.copy(V(H.px, H.pf, 4.5));
      const fs = new THREE.Shape(); fs.moveTo(0, 0); fs.lineTo(4.6, -1.5); fs.lineTo(0, -3);
      const flag = new THREE.Mesh(new THREE.ShapeGeometry(fs), new THREE.MeshBasicMaterial({ color: 0xe0412b, side: 2 })); flag.position.copy(V(H.px, H.pf, 9));
      grp.add(pole, flag);
      [-3.2, 3.2].forEach((x) => { const b = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), lam(0xffffff)); b.position.copy(V(x, 1, 0.3)); grp.add(b); });
      sun.position.set(-190, 230, -mid + 190); sun.target.position.set(0, 0, -mid);
      const o = sun.shadow.camera, k = H.L * 0.62 + 60;
      Object.assign(o, { left: -k, right: k, top: k * 0.85, bottom: -k * 0.85, near: 10, far: 900 });
      o.updateProjectionMatrix(); sun.target.updateMatrixWorld(); R.shadowMap.needsUpdate = true;
    },
    clear() { wipe(dyn); line = null; },
    tube(p, r, c, o = 1) { dyn.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(p), max(12, p.length * 2), r, 6), new THREE.MeshBasicMaterial({ color: c, transparent: o < 1, opacity: o, fog: false }))); },
    dot(x, f, r, c) { const d = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), new THREE.MeshBasicMaterial({ color: c })); d.position.copy(V(x, f, 0.5)); dyn.add(d); },
    ball(x, f, far) {
      ball = new THREE.Mesh(new THREE.SphereGeometry(0.55 * far + 0.22, 16, 12), new THREE.MeshPhongMaterial({ color: 0xffffff, emissive: 0x555555 }));
      ball.position.copy(V(x, f, 0.6)); dyn.add(ball);
      const r = new THREE.Mesh(new THREE.RingGeometry(1.5 * far + 0.5, 1.9 * far + 0.75, 32), new THREE.MeshBasicMaterial({ color: 0xcdf23c, side: 2 }));
      r.rotation.x = -PI / 2; r.position.copy(V(x, f, 0.3)); dyn.add(r);
    },
    disc(pt, o) {
      const P = [], I = [], RN = 5, TN = 40, q = (t, k) => { const v = V(...pt(t, k), 0.45); P.push(v.x, v.y, v.z); };
      q(0, 0);
      for (let r = 1; r <= RN; r++) for (let i = 0; i < TN; i++) q((i / TN) * 2 * PI, r / RN);
      for (let i = 0; i < TN; i++) I.push(0, 1 + i, 1 + ((i + 1) % TN));
      for (let r = 0; r < RN - 1; r++) for (let i = 0; i < TN; i++) { const a = 1 + r * TN + i, b = 1 + r * TN + ((i + 1) % TN); I.push(a, a + TN, b, b, a + TN, b + TN); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I);
      dyn.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xd8f660, transparent: true, opacity: o, side: 2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 })));
    },
    move(v, tr) {
      ball.position.copy(v);
      if (!line) { line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xcdf23c })); dyn.add(line); }
      line.geometry.dispose(); line.geometry = new THREE.BufferGeometry().setFromPoints(tr);
    },
    render(C) {
      const c = C.d * cos(C.p);
      cm.position.set(C.t.x - sin(C.y) * c, C.t.y + C.d * sin(C.p), C.t.z + cos(C.y) * c);
      cm.position.y = max(cm.position.y, gh(clamp(cm.position.x, -149, 149), -cm.position.z) + 3);
      cm.lookAt(C.t); cm.updateMatrixWorld(); R.render(sc, cm);
    },
    project(v, W, Hh) { const q = v.clone().project(cm); return q.z < 1 ? [((q.x + 1) / 2) * W, ((1 - q.y) / 2) * Hh] : null; },
    ray(px, py, W, Hh) {
      const v = new THREE.Vector3((px / W) * 2 - 1, 1 - (py / Hh) * 2, 0.5).unproject(cm).sub(cm.position).normalize(), o = cm.position.clone();
      for (let i = 0; i < 1400; i++) { o.addScaledVector(v, 1); if (abs(o.x) < 150 && -o.z > F0 && -o.z < F0 + (H.NF - 1) * ST && o.y <= gh(o.x, -o.z)) return { x: o.x, f: -o.z }; }
      return null;
    },
  };
}

/* ================= 실사 엔진 (브이월드 WebGL 3.0, Cesium) ================= */
export function vworldEngine(st, v, Cs, THREE, touchEl) {
  touchEl.hidden = false;
  const fix = [], dyn = [];
  const col = (c, a = 1) => Cs.Color.fromCssColorString(typeof c === 'number' ? '#' + c.toString(16).padStart(6, '0') : c).withAlpha(a);
  const add = (l, o) => { const e = v.entities.add(o); l.push(e); return e; };
  let H;
  v.scene.screenSpaceCameraController.enableInputs = false;
  v.scene.globe.depthTestAgainstTerrain = true;
  const gh = (x, f) => { const g = v.scene.globe.getHeight(Cs.Cartographic.fromDegrees(...H.ll(x, f))); return g === undefined ? gridH(H, x, f) + H.y0 : g; };
  const car = (q) => Cs.Cartesian3.fromDegrees(...H.ll(q.x, -q.z), q.y);
  const gnd = (x, f) => Cs.Cartesian3.fromDegrees(...H.ll(x, f));
  const V = (x, f, y = 0) => new THREE.Vector3(x, gh(x, f) + y, -f);
  const blob = (b, k = 1) => Array.from({ length: 49 }, (_, i) => gnd(...bpt(b, (i / 48) * 2 * PI, k)));
  let ballE, trail = null;
  const flag = (() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 128;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.strokeStyle = '#10291e'; g.fillRect(8, 4, 6, 122); g.strokeRect(8, 4, 6, 122);
    g.fillStyle = '#e0412b'; g.beginPath(); g.moveTo(14, 6); g.lineTo(62, 24); g.lineTo(14, 42); g.fill(); return c;
  })();
  const G = {
    V, h: gh, el: touchEl, real: true, onReady: null,
    setHole(h) { H = h; },
    size() {},
    build() {
      fix.splice(0).forEach((e) => v.entities.remove(e));
      const cg = Cs.HeightReference.CLAMP_TO_GROUND, ln = (p, c, w, a) => add(fix, { polyline: { positions: p, width: w, material: col(c, a), clampToGround: true } });
      ln(blob(H.green), '#d6ff7a', 3, 0.95);
      H.hz.filter((b) => b.k === 'sand').forEach((b) => ln(blob(b), '#ffe9a8', 3, 0.95));
      H.hz.filter((b) => b.k === 'water').forEach((b) => ln(blob(b), '#49b6ff', 3, 0.95));
      ln(H.cl.map((p) => gnd(...p)), '#ffffff', 2, 0.35);
      add(fix, { position: gnd(H.px, H.pf), billboard: { image: flag, width: 32, height: 64, verticalOrigin: Cs.VerticalOrigin.BOTTOM, pixelOffset: new Cs.Cartesian2(5, 0), heightReference: cg, disableDepthTestDistance: Infinity, scaleByDistance: new Cs.NearFarScalar(60, 1.5, 600, 0.7) } });
      // 지형 조각이 늦게 오므로 로딩이 끝나면 공과 깃발 높이를 다시 맞춘다
      let armed = true;
      G.offTiles && G.offTiles();
      G.offTiles = v.scene.globe.tileLoadProgressEvent.addEventListener((n) => { if (n === 0 && armed) { armed = false; setTimeout(() => { armed = true; G.onReady && G.onReady(); }, 400); } });
    },
    clear() { dyn.splice(0).forEach((e) => v.entities.remove(e)); trail = null; },
    tube(p, r, c, o = 1) { add(dyn, { polyline: { positions: p.map(car), width: r > 0.5 ? 4 : c === 0xffffff ? 3 : 5, material: col(c, o), depthFailMaterial: col(c, o * 0.45) } }); },
    dot(x, f, r, c) { add(dyn, { position: gnd(x, f), point: { pixelSize: 11, color: col(c), outlineColor: col('#10291e'), outlineWidth: 2, heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Infinity } }); },
    ball(x, f) { ballE = add(dyn, { position: car(V(x, f, 0.6)), point: { pixelSize: 15, color: col('#ffffff'), outlineColor: col('#cdf23c'), outlineWidth: 4, disableDepthTestDistance: Infinity } }); },
    disc(pt, o) { add(dyn, { polygon: { hierarchy: Array.from({ length: 40 }, (_, i) => gnd(...pt((i / 40) * 2 * PI, 1))), material: col('#d8f660', o), classificationType: Cs.ClassificationType.TERRAIN } }); },
    move(q, tr) {
      ballE.position = car(q);
      if (!trail) { trail = []; add(dyn, { polyline: { positions: new Cs.CallbackProperty(() => trail, false), width: 4, material: col('#cdf23c') } }); }
      trail = tr.map(car);
    },
    render(C) {
      const t = Cs.Cartesian3.fromDegrees(...H.ll(C.t.x, -C.t.z), C.t.y);
      let p = C.p;
      for (let i = 0; i < 12; i++) { const c = C.d * cos(p), x = C.t.x - sin(C.y) * c, f = -C.t.z - cos(C.y) * c; if (C.t.y + C.d * sin(p) > gh(x, f) + 4) break; p += 0.06; }
      v.camera.lookAt(t, new Cs.HeadingPitchRange(H.th + C.y, -min(p, 1.55), C.d));
      v.camera.lookAtTransform(Cs.Matrix4.IDENTITY);
      v.scene.requestRender && v.scene.requestRender();
    },
    project(q) {
      const fn = Cs.SceneTransforms.worldToWindowCoordinates || Cs.SceneTransforms.wgs84ToWindowCoordinates, w = car(q);
      const d = Cs.Cartesian3.subtract(w, v.camera.positionWC, new Cs.Cartesian3());
      if (Cs.Cartesian3.dot(d, v.camera.directionWC) <= 0) return null;
      const s = fn(v.scene, w); return s ? [s.x, s.y] : null;
    },
    ray(px, py) {
      const p = v.scene.globe.pick(v.camera.getPickRay(new Cs.Cartesian2(px, py)), v.scene);
      if (!p) return null;
      const g = Cs.Cartographic.fromCartesian(p), q = H.loc([(g.longitude * 180) / PI, (g.latitude * 180) / PI]);
      return { x: q[0], f: q[1] };
    },
  };
  return G;
}
