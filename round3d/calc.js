// JD Golf 3D 라운드 - 계산 모듈. 지도·화면을 모르는 순수 함수만 둔다(테스트: tests/round3d.test.mjs).
// 시제품 jdgolf-yangpyeong-3d.html의 계산을 그대로 옮겼다. 저장은 위경도, 미터 좌표(x: 오른쪽+, f: 그린 방향+)는 계산할 때만 쓴다.
const { sin, cos, hypot, atan2, PI, max, min, abs, exp, log, round, floor } = Math;

export const D2R = PI / 180;
export const clamp = (v, a, b) => max(a, min(b, v));
export const ss = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
export const mix = (a, b, t) => a + (b - a) * t;
export const wrapA = (a) => ((a + PI) % (2 * PI) + 2 * PI) % (2 * PI) - PI;

/** 90타 안팎 골퍼를 가정한 근사값 - 한 곳에 모은다(요구사항 "계산 규칙"). */
export const COEF = {
  elevFactor: 0.9,          // 실제로 칠 거리 = 핀까지 + 고저차 × 0.9 + 바람 보정
  headWind: 0.011,          // 맞바람 1m/s마다 거리의 1.1%
  crossWind: 0.007,         // 옆바람 1m/s마다 거리의 0.7% 밀림
  lieMul: { tee: 1, fair: 1, rough: 0.93, woods: 0.78, sand: 0.84, green: 1 },
  side: { DR: 0.066, wood: 0.06, other: 0.052, add: 0.8 },   // 좌우 오차(1σ)
  long: { pct: 0.043, add: 1.4 },                            // 앞뒤 오차(1σ)
  samples: 48,
  expect: { base: 2.32, perM: 0.0078, rough: 0.22, sand: 0.42, woods: 0.6, nearBonus: 0.12 },
  putt: { a: 1.22, b: 0.34 },
  aim: { from: -12, to: 12, step: 2 },
};

export const LIE_KO = { tee: '티', fair: '페어웨이', rough: '러프', woods: '숲', sand: '벙커', water: '물', ob: 'OB', green: '그린' };
const F0 = -60, GW = 300, ST = 2;
export const GRID = { F0, GW, ST };

/* ================= 좌표 ================= */
export function makeGeo(lat0) {
  return { KX: 111320 * cos(lat0 * D2R), KY: 111000, lat0 };
}

/* 중심선 곡선(Catmull-Rom, centripetal) - 시제품의 THREE.CatmullRomCurve3.getSpacedPoints와 같은 방식 */
function catmull(pts) {
  const n = pts.length;
  if (n < 2) return () => pts[0];
  return (t) => {
    const p = (n - 1) * t;
    let i = floor(p), w = p - i;
    if (i >= n - 1) { i = n - 2; w = 1; }
    const P1 = pts[i], P2 = pts[i + 1];
    const P0 = i > 0 ? pts[i - 1] : [2 * P1[0] - P2[0], 2 * P1[1] - P2[1]];
    const P3 = i + 2 < n ? pts[i + 2] : [2 * P2[0] - P1[0], 2 * P2[1] - P1[1]];
    const dt = (a, b) => { const d = ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.25; return d; };
    let d0 = dt(P0, P1), d1 = dt(P1, P2), d2 = dt(P2, P3);
    if (d1 < 1e-4) d1 = 1;
    if (d0 < 1e-4) d0 = d1;
    if (d2 < 1e-4) d2 = d1;
    return [0, 1].map((k) => {
      const x0 = P0[k], x1 = P1[k], x2 = P2[k], x3 = P3[k];
      let t1 = (x1 - x0) / d0 - (x2 - x0) / (d0 + d1) + (x2 - x1) / d1;
      let t2 = (x2 - x1) / d1 - (x3 - x1) / (d1 + d2) + (x3 - x2) / d2;
      t1 *= d1; t2 *= d1;
      const c2 = -3 * x1 + 3 * x2 - 2 * t1 - t2, c3 = 2 * x1 - 2 * x2 + t1 + t2;
      return x1 + t1 * w + c2 * w * w + c3 * w * w * w;
    });
  };
}
function spaced(pts, count) {
  const f = catmull(pts), N = 200, acc = [0], P = [f(0)];
  for (let i = 1; i <= N; i++) { const q = f(i / N); acc.push(acc[i - 1] + hypot(q[0] - P[i - 1][0], q[1] - P[i - 1][1])); P.push(q); }
  const L = acc[N], out = [];
  for (let i = 0; i <= count; i++) {
    const target = (i / count) * L;
    let j = 0;
    while (j < N - 1 && acc[j + 1] < target) j++;
    const seg = acc[j + 1] - acc[j], u = seg ? (target - acc[j]) / seg : 0;
    out.push(f((j + u) / N));
  }
  return { pts: out, L };
}

/* ================= 코스와 홀 ================= */
/** data: GET /api/course3d/:id 응답 { course, holes, overrides } */
export function makeCourse(data) {
  // 홀은 idx 자리에 둔다(직접 그리는 중인 코스는 빈 자리가 있다). list는 있는 홀만
  const list = data.holes.filter((h) => h.line?.length);
  const holes = [];
  list.forEach((h, i) => { holes[h.idx ?? i] = h; });
  const lat0 = data.course.lat0 ?? list.reduce((t, h) => t + h.line[0][1], 0) / list.length;
  const geo = makeGeo(lat0);
  const lon0 = list[0].line[0][0];
  const toM = (lon, lat) => [(lon - lon0) * geo.KX, (lat - lat0) * geo.KY];
  const ALLV = list.flatMap((h) => h.line.map((p) => [...toM(p[0], p[1]), p[2]]));
  const elevAt = (lon, lat) => {
    const [x, y] = toM(lon, lat);
    let a = 0, b = 0;
    for (const p of ALLV) { const w = exp(-((x - p[0]) ** 2 + (y - p[1]) ** 2) / 2450) + 1e-6; a += w * p[2]; b += w; }
    return a / b;
  };
  return { ...data.course, geo, lon0, lat0, toM, ALLV, elevAt, holes, subCourses: data.course.subCourses };
}

/** 직접 지정한 티가 있으면 중심선 첫 점을 바꾸고, 티보다 뒤에 남는 점은 뺀다 */
export function teeLine(course, line, tee) {
  if (!tee) return line;
  const { KX, KY } = course.geo, g = line[line.length - 1];
  const m = (p) => hypot((p[0] - g[0]) * KX, (p[1] - g[1]) * KY), d = m(tee);
  return [[tee[0], tee[1], course.elevAt(tee[0], tee[1])], ...line.slice(1).filter((p, i, q) => i === q.length - 1 || m(p) < d - 25)];
}

/** 홀 하나의 계산용 모델. tee: [lon,lat] | null, hazards: [{k, lon, lat, a, b, s}] */
export function buildHole(course, idx, no, tee = null, hazards = []) {
  const src = course.holes[idx], { KX, KY } = course.geo;
  const v = teeLine(course, src.line, tee), a = v[0];
  const E = (p) => [(p[0] - a[0]) * KX, (p[1] - a[1]) * KY];
  const e = E(src.green), th = atan2(e[0], e[1]), c = cos(th), n = sin(th);
  const loc = (p) => { const [x, y] = E(p); return [x * c - y * n, x * n + y * c]; };
  const ll = (x, f) => [a[0] + (x * c + f * n) / KX, a[1] + (-x * n + f * c) / KY];
  const line = v.map(loc);
  const { pts: cl, L } = spaced(line, 44);
  const g = loc(src.green);
  const H = {
    idx, no, par: src.par, card: src.card, sub: src.sub, th, loc, ll, cl, L, w: 16,
    fs: src.par === 3 ? L - 30 : 75, ob: 46, tee: tee || null,
    green: { x: g[0], f: g[1], a: src.green[2], b: src.green[3], r: th, s: idx * 1.7 },
    px: g[0], pf: g[1],
    obt: src.obTee != null ? src.obTee : src.par > 3 ? min(205, L * 0.56) : 0,
    obtEstimated: src.obTee == null,
  };
  H.oth = course.holes.map((o, i) => (i === idx ? null : { l: o.line.map(loc), g: loc(o.green), r: o.green }))
    .filter((o) => o && o.l.some((p) => abs(p[0]) < 230 && p[1] > -130 && p[1] < L + 170));
  const [ax, ay] = course.toM(a[0], a[1]);
  H.pts = course.ALLV.map((p) => { const x = p[0] - ax, y = p[1] - ay; return [x * c - y * n, x * n + y * c, p[2]]; })
    .filter((p) => abs(p[0]) < 260 && p[1] > -160 && p[1] < L + 200);
  H.y0 = min(...H.pts.map((p) => p[2]));
  let z = v.map((p) => p[2]);
  z = z.map((val, i) => (val * 2 + (z[i - 1] ?? val) + (z[i + 1] ?? val)) / 4);
  let d = 0;
  H.prof = line.map((p, i) => { if (i) d += hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]); return [d, z[i]]; });
  H.hz = hazards.map((h) => { const [x, f] = loc([h.lon, h.lat]); return { k: h.k === 'water' ? 'water' : 'sand', x, f, a: h.a, b: h.b ?? h.a * 1.15, r: 0, s: h.s ?? 0 }; });
  return H;
}

/** 지도에서 누른 자리(미터)를 벙커·연못 저장값(위경도)으로 */
export function hazardToLL(H, h) {
  const [lon, lat] = H.ll(h.x, h.f);
  return { k: h.k, lon: +lon.toFixed(7), lat: +lat.toFixed(7), a: h.a, b: h.b, s: h.s };
}

/* ================= 모양 ================= */
const rad = (b, t) => 1 + 0.09 * sin(2 * t + b.s) + 0.06 * sin(3 * t + b.s * 2);
export const nb = (b, x, f) => {
  const dx = x - b.x, df = f - b.f, c = cos(b.r), s = sin(b.r), u = (dx * c + df * s) / b.a, v = (-dx * s + df * c) / b.b;
  return hypot(u, v) / rad(b, atan2(v, u));
};
export const bpt = (b, t, k = 1) => {
  const q = rad(b, t) * k, u = cos(t) * q * b.a, v = sin(t) * q * b.b, c = cos(b.r), s = sin(b.r);
  return [b.x + u * c - v * s, b.f + u * s + v * c];
};
export const segD = (l, x, f) => {
  let m = 1e9;
  for (let i = 0; i < l.length - 1; i++) {
    const a = l[i], b = l[i + 1], ex = b[0] - a[0], ef = b[1] - a[1], t = clamp(((x - a[0]) * ex + (f - a[1]) * ef) / (ex * ex + ef * ef), 0, 1);
    m = min(m, hypot(x - a[0] - ex * t, f - a[1] - ef * t));
  }
  return m;
};
/** 중심선까지 거리(왼쪽 −, 오른쪽 +)와 중심선 위 위치(티에서 m) */
export const near = (H, x, f) => {
  let bd = 1e9, bs = 0, sg = 1;
  const C = H.cl, seg = H.L / (C.length - 1);
  for (let i = 0; i < C.length - 1; i++) {
    const a = C[i], b = C[i + 1], ex = b[0] - a[0], ef = b[1] - a[1], t = clamp(((x - a[0]) * ex + (f - a[1]) * ef) / (ex * ex + ef * ef), 0, 1);
    const dx = x - a[0] - ex * t, df = f - a[1] - ef * t, d = dx * dx + df * df;
    if (d < bd) { bd = d; bs = (i + t) * seg; sg = ex * df - ef * dx > 0 ? -1 : 1; }
  }
  return [bd ** 0.5 * sg, bs];
};
export const at = (H, s) => {
  const C = H.cl, k = clamp(s / H.L, 0, 1) * (C.length - 1), i = min(floor(k), C.length - 2), t = k - i;
  return [mix(C[i][0], C[i + 1][0], t), mix(C[i][1], C[i + 1][1], t)];
};
export const fw = (H, s) => (s < H.fs ? 0 : (H.w + 2.4 * sin(s * 0.045) + 1.6 * sin(s * 0.11)) * ss(H.fs - 1, H.fs + 14, s) * (1 - 0.35 * ss(H.L - 45, H.L - 5, s)));
export const lieAt = (H, x, f) => {
  if (nb(H.green, x, f) < 1) return 'green';
  for (const b of H.hz) if (nb(b, x, f) < 1) return b.k;
  const [d, s] = near(H, x, f), a = abs(d);
  if (a > H.ob) { for (const o of H.oth) if (segD(o.l, x, f) < 22) return 'rough'; return 'ob'; }
  if (nb(H.green, x, f) < 1.28 || a < fw(H, s)) return 'fair';
  if (hypot(x, f) < 7) return 'tee';
  return a > H.ob - 14 ? 'woods' : 'rough';
};

/* ================= 고도(저장된 공개 고도 자료만 사용) ================= */
const kern = (H, x, f) => {
  let a = 0, b = 0;
  for (const p of H.pts) { const d = (x - p[0]) ** 2 + (f - p[1]) ** 2, w = exp(-d / 2450) + 2e-3 / (1 + d / 900); a += w * p[2]; b += w; }
  return a / b;
};
export const rawH = (H, x, f) => {
  const [d, s] = near(H, x, f), P = H.prof;
  let y = P[P.length - 1][1];
  const k = (s / H.L) * P[P.length - 1][0];
  for (let i = 0; i < P.length - 1; i++) if (k <= P[i + 1][0]) { y = mix(P[i][1], P[i + 1][1], ss(P[i][0] - 20, P[i + 1][0] + 20, k)); break; }
  return mix(y, kern(H, x, f), ss(14, 62, abs(d))) - H.y0 + sin(x * 0.083 + 1.7) * sin(f * 0.071) * 0.35 * ss(5, 26, hypot(x, f));
};
const fullH = (H, x, f) => {
  let y = rawH(H, x, f);
  const n = nb(H.green, x, f);
  if (n < 2) y = mix(H.gy, y, ss(1.1, 2, n));
  for (const w of H.hz) {
    const m = nb(w, x, f);
    if (w.k === 'water') { if (m < 1.6) y = m > 1 ? mix(w.y + 0.25, y, ss(1, 1.6, m)) : w.y + 0.25 - 2.4 * ss(1, 0.6, m); }
    else if (m < 1) y -= 1.05 * ss(1, 0.55, m);
  }
  return y;
};
/** 지형 격자를 만든다(홀을 열 때, 벙커·연못을 바꿀 때) */
export function buildGrid(H) {
  H.NX = GW / ST + 1;
  H.NF = round((max(H.L, H.pf) + 190) / ST);
  H.gy = rawH(H, H.green.x, H.green.f) + 0.6;
  H.hz.forEach((w) => {
    if (w.k !== 'water') return;
    let m = 1e9;
    for (let i = 0; i < 24; i++) m = min(m, rawH(H, ...bpt(w, (i / 24) * 2 * PI, 1.1)));
    w.y = min(m, rawH(H, w.x, w.f)) - 0.6;
  });
  H.Hz = new Float32Array(H.NX * H.NF);
  for (let j = 0; j < H.NF; j++) for (let i = 0; i < H.NX; i++) H.Hz[j * H.NX + i] = fullH(H, i * ST - GW / 2, F0 + j * ST);
  return H;
}
export const gridH = (H, x, f) => {
  const u = clamp((x + GW / 2) / ST, 0, H.NX - 1.001), v = clamp((f - F0) / ST, 0, H.NF - 1.001), i = floor(u), j = floor(v), a = u - i, b = v - j, k = j * H.NX + i, Z = H.Hz;
  return mix(mix(Z[k], Z[k + 1], a), mix(Z[k + H.NX], Z[k + H.NX + 1], a), b);
};

/* ================= 클럽 ================= */
/** 기존 설정의 클럽 거리(settings.clubBag)와 같은 이름을 쓴다 */
export const CLUBS = ['DR', 'W3', 'U3', 'I4', 'I5', 'I6', 'I7', 'I8', 'I9', 'P', 'W52', 'W56', 'W58'];
export const CLUB_DEFAULT = { DR: 220, W3: 195, U3: 180, I4: 170, I5: 160, I6: 150, I7: 140, I8: 130, I9: 120, P: 110, W52: 95, W56: 80, W58: 65 };
/** [[이름, 거리m], ...] 긴 클럽부터 */
export function makeBag(clubBag) {
  const off = new Set(clubBag?.off || []);
  const list = CLUBS.filter((c) => !off.has(c)).map((c) => [c, clubBag?.dist?.[c] || CLUB_DEFAULT[c]]);
  return (list.length >= 3 ? list : CLUBS.map((c) => [c, CLUB_DEFAULT[c]])).sort((a, b) => b[1] - a[1]);
}
const isLong = (c) => /^(DR|W\d|U\d|I[1-5])$/.test(c); // 벙커에서는 못 치는 클럽
const sideK = (c) => (c === 'DR' ? COEF.side.DR : /^W\d$/.test(c) && !/^W5\d$/.test(c) ? COEF.side.wood : COEF.side.other);

/* ================= 비행·확률·추천 ================= */
/** ctx: { comp, wind:[세기 m/s, 불어오는 쪽 0~7(북부터 45°)], bag } */
export const windOf = (H, ctx) => [ctx.wind[0], (ctx.wind[1] * 45 + 180) * D2R - H.th];
export const E = (d, l) => (l === 'green'
  ? clamp(COEF.putt.a + COEF.putt.b * log(max(1, d)), 1, 3)
  : COEF.expect.base + COEF.expect.perM * d + ({ rough: COEF.expect.rough, woods: COEF.expect.woods, sand: COEF.expect.sand }[l] || 0) - (d < 25 ? COEF.expect.nearBonus : 0));
const LM = (l) => COEF.lieMul[l] ?? 1;

export function fly(H, ctx, p, carry, dir) {
  if (ctx.comp) return { x: p.x + sin(dir) * carry, f: p.f + cos(dir) * carry, d: carry };
  let d = carry * LM(p.lie);
  const base = d, [ws, wt] = windOf(H, ctx), wa = wt - dir, al = cos(wa) * ws, cr = sin(wa) * ws, h0 = gridH(H, p.x, p.f);
  let x, f;
  for (let i = 0; i < 4; i++) {
    x = p.x + sin(dir) * d; f = p.f + cos(dir) * d;
    d = max(4, base * (1 + COEF.headWind * al) - clamp(gridH(H, x, f) - h0, -d * 0.2, d * 0.2) * COEF.elevFactor);
  }
  const dr = d * COEF.crossWind * cr;
  return { x: p.x + sin(dir) * d + cos(dir) * dr, f: p.f + cos(dir) * d - sin(dir) * dr, d };
}
export const sig = (d, club) => [d * sideK(club) + COEF.side.add, d * COEF.long.pct + COEF.long.add];

/** 핀까지 거리와 실제로 칠 거리. 대회 모드는 보정값이 없다 */
export function need(H, ctx, p) {
  const dir = atan2(H.px - p.x, H.pf - p.f), d = hypot(H.px - p.x, H.pf - p.f);
  if (ctx.comp) return { dir, d, el: 0, wi: 0, play: d };
  const [ws, wt] = windOf(H, ctx);
  const el = (gridH(H, H.px, H.pf) - gridH(H, p.x, p.f)) * COEF.elevFactor, wi = -cos(wt - dir) * ws * COEF.headWind * d;
  return { dir, d, el, wi, play: max(3, d + el + wi) };
}

/** 벌타 처리: 파4·5 티샷 OB는 특설티(+2), 그 밖의 OB는 제자리(+1), 물은 들어온 방향으로 물 밖까지(+1) */
export function rest(H, p, x, f, l, first) {
  if (l === 'ob') {
    if (first && H.par > 3) { const q = at(H, H.obt); return { x: q[0], f: q[1], l: lieAt(H, ...q), pen: 2 }; }
    return { x: p.x, f: p.f, l: p.lie, pen: 1 };
  }
  if (l === 'water') {
    const L = hypot(x - p.x, f - p.f), ux = (p.x - x) / L, uf = (p.f - f) / L;
    let k = 0, q = [x, f];
    while (k < L && lieAt(H, ...q) === 'water') { k += 2; q = [x + ux * k, f + uf * k]; }
    q = [x + ux * min(L, k + 3), f + uf * min(L, k + 3)];
    const ql = lieAt(H, ...q);
    return { x: q[0], f: q[1], l: ql === 'ob' || ql === 'water' ? 'rough' : ql, pen: 1 };
  }
  return { x, f, l, pen: 0 };
}

const SAMPLES = (() => {
  let s = 77;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647, out = [];
  for (let i = 0; i < COEF.samples; i++) { const a = (-2 * log(r())) ** 0.5, t = 2 * PI * r(); out.push([a * cos(t), a * sin(t)]); }
  return out;
})();

/** 한 안(클럽·방향)의 낙구 범위, 상태별 확률(합 1), 기대 타수 */
export function evalShot(H, ctx, p, ci, dir, carry, first) {
  const c = ctx.bag[ci], cy = carry || c[1], L = fly(H, ctx, p, cy, dir), [sl, so] = sig(L.d, c[0]);
  const n = { green: 0, fair: 0, rough: 0, sand: 0, water: 0, ob: 0 };
  let e = 0;
  for (const g of SAMPLES) {
    const x = L.x + cos(dir) * g[0] * sl + sin(dir) * g[1] * so, f = L.f - sin(dir) * g[0] * sl + cos(dir) * g[1] * so, l = lieAt(H, x, f);
    n[l === 'woods' ? 'rough' : l === 'tee' ? 'fair' : l]++;
    const r = rest(H, p, x, f, l, first);
    e += 1 + r.pen + E(hypot(H.px - r.x, H.pf - r.f), r.l);
  }
  for (const k in n) n[k] /= SAMPLES.length;
  return { ci, club: c[0], dir, carry: cy, L, sl, so, n, e: e / SAMPLES.length, left: hypot(H.px - L.x, H.pf - L.f) };
}
const canUse = (ctx, ci, lie) => {
  const c = ctx.bag[ci][0];
  if (c === 'DR' && lie !== 'tee') return false;
  if (lie === 'sand' && isLong(c)) return false;
  return true;
};
export function partial(H, ctx, p, ci) {
  const last = ctx.bag.length - 1, nd = need(H, ctx, p), c = ctx.bag[ci][1];
  return ci === last && nd.play / LM(p.lie) < c ? max(5, nd.play / LM(p.lie)) : 0;
}
/** 안전·균형·공격 안. 같은 안은 합친다 */
export function suggest(H, ctx, p, first) {
  const nd = need(H, ctx, p), [, s0] = near(H, p.x, p.f), all = [], last = ctx.bag.length - 1;
  ctx.bag.forEach((c, ci) => {
    const reach = c[1] * LM(p.lie);
    if (!canUse(ctx, ci, p.lie) || (reach > nd.play + 14 && ci < last)) return;
    const pt = partial(H, ctx, p, ci), q = reach > nd.d - 25 ? [H.px, H.pf] : at(H, s0 + reach), bd = atan2(q[0] - p.x, q[1] - p.f);
    for (let a = COEF.aim.from; a <= COEF.aim.to; a += COEF.aim.step) all.push(evalShot(H, ctx, p, ci, bd + a * D2R, pt, first));
  });
  if (!all.length) all.push(evalShot(H, ctx, p, last, nd.dir, partial(H, ctx, p, last), first));
  const bad = (o) => o.n.water + o.n.ob, by = (fn) => all.reduce((a, b) => (fn(b) < fn(a) ? b : a));
  const bal = by((o) => o.e), mx = bal.e;
  const safe = by((o) => o.e * 0.5 + 4 * bad(o) + 1.6 * o.n.sand + 0.5 * o.n.rough + (o.e > mx + 0.5 ? 9 : 0));
  const att = by((o) => (bad(o) > 0.3 || o.e > mx + 0.35 ? 999 : 0) + o.left + bad(o) * 30);
  const same = (a, b) => a.ci === b.ci && abs(a.dir - b.dir) < 0.034, out = [['균형', bal]];
  if (!same(safe, bal)) out.unshift(['안전', safe]);
  if (!same(att, bal) && !same(att, safe)) out.push(['공격', att]);
  if (out.length === 1) out[0][0] = '추천';
  return out;
}
/** 지금 자리의 추천안과 기본 계획. 대회 모드는 추천 없이 거리만 */
export function think(H, ctx, p, first) {
  if (ctx.comp) {
    const i7 = ctx.bag.findIndex((c) => c[0] === 'I7');
    const ci = p.lie === 'tee' && H.par > 3 ? 0 : i7 >= 0 ? i7 : floor(ctx.bag.length / 2);
    return { opts: [], plan: evalShot(H, ctx, p, ci, need(H, ctx, p).dir, 0, first) };
  }
  const opts = suggest(H, ctx, p, first);
  return { opts, plan: (opts.find((o) => o[0] === '균형' || o[0] === '추천') || opts[0])[1] };
}
/** 지도를 눌러 겨냥: 그 거리에 가장 맞는 클럽을 고른다 */
export function aimAt(H, ctx, p, q, first) {
  const dir = atan2(q.x - p.x, q.f - p.f), d = hypot(q.x - p.x, q.f - p.f), last = ctx.bag.length - 1;
  let bi = -1, bd = 1e9;
  ctx.bag.forEach((c, i) => {
    if (!canUse(ctx, i, p.lie)) return;
    const g = abs(fly(H, ctx, p, c[1], dir).d - d);
    if (g < bd) { bd = g; bi = i; }
  });
  if (bi < 0) bi = last;
  let pt = 0;
  if (bi === last && fly(H, ctx, p, ctx.bag[last][1], dir).d > d) pt = max(4, (d + (ctx.comp ? 0 : (gridH(H, q.x, q.f) - gridH(H, p.x, p.f)) * COEF.elevFactor)) / LM(p.lie));
  return evalShot(H, ctx, p, bi, dir, pt, first);
}

/* ================= 샷과 스코어 ================= */
/** 홀의 샷 목록에서 지금 공 위치 */
export const ballPos = (shots) => {
  const l = shots[shots.length - 1];
  return l ? { x: l.rx, f: l.rf, lie: l.rl } : { x: 0, f: 0, lie: 'tee' };
};
export const strokesOf = (shots) => shots.reduce((t, s) => t + 1 + s.pen, 0);

/** 공이 떨어진 자리(미터)로 샷 하나를 만든다. 위경도도 같이 남긴다(저장 기준) */
export function makeShot(H, shots, x, f, club, src = 'mark', extra = {}) {
  const p = ballPos(shots), l = lieAt(H, x, f), r = rest(H, p, x, f, l, !shots.length);
  const [lon, lat] = H.ll(x, f), [rlon, rlat] = H.ll(r.x, r.f);
  return { c: club, x, f, l, rx: r.x, rf: r.f, rl: r.l, pen: r.pen, d: hypot(x - p.x, f - p.f), lon, lat, rlon, rlat, src, t: new Date().toISOString(), ...extra };
}
/** 저장된 위경도로 지금 홀의 미터 좌표를 다시 계산(티를 옮겨도 실제 위치는 그대로) */
export function localizeShots(H, shots) {
  return shots.map((s) => {
    const [x, f] = H.loc([s.lon, s.lat]), [rx, rf] = H.loc([s.rlon, s.rlat]);
    return { ...s, x, f, rx, rf };
  });
}
/** 샷 상태를 고친다 - 벌타와 다음 위치를 다시 계산 */
export function editLie(H, shots, i, lie) {
  const out = shots.slice(), p = ballPos(shots.slice(0, i)), s = out[i];
  const r = rest(H, p, s.x, s.f, lie, i === 0), [rlon, rlat] = H.ll(r.x, r.f);
  out[i] = { ...s, l: lie, rx: r.x, rf: r.f, rl: r.l, pen: r.pen, rlon, rlat };
  return out;
}
/** 홀 결과: 타수, 퍼트, FIR, GIR, 벌타 (putts 0 = 그린 밖에서 홀인) */
export function holeResult(H, shots, putts) {
  let c = 0, gir = false;
  for (const s of shots) { c += 1 + s.pen; if (s.rl === 'green') { gir = c <= H.par - 2; break; } }
  return {
    s: strokesOf(shots) + putts, putts,
    fir: H.par > 3 ? (shots[0] ? shots[0].l === 'fair' || shots[0].l === 'green' : null) : null,
    gir, pen: shots.reduce((t, s) => t + s.pen, 0),
  };
}
export const scoreOnly = (s) => ({ s, putts: null, fir: null, gir: null, pen: null });

const TEE_KV = { fair: 'fairway', green: 'fairway', rough: 'rough', woods: 'rough', sand: 'bunker', water: 'hazard', ob: 'ob' };
/** 기존 스코어 기록(홀)에 넣을 값 - 기존 입력 화면에서 "결과만" 수준으로 보인다 */
export function kvPatch(H, shots, done, at) {
  if (!done) return null;
  if (done.putts == null) return { score: done.s, putts: null, shots: null, penalty: 0, fairwayHit: null, greenHit: null, teeShot: null, missDir: null, at };
  const t = H.par > 3 && shots[0] ? TEE_KV[shots[0].l] || null : null;
  let missDir = null;
  if (t && t !== 'fairway') missDir = near(H, shots[0].x, shots[0].f)[0] < 0 ? 'left' : 'right';
  return {
    score: done.s, putts: done.putts, shots: done.s - done.putts - done.pen, penalty: done.pen,
    fairwayHit: H.par > 3 ? !!done.fir : null, greenHit: !!done.gir, teeShot: t, missDir, at,
  };
}

/* ================= 홀 미션과 점수 ================= */
export function missions(H, done, shots) {
  const f = !done && shots[0], q = (v) => (v == null ? 0 : v ? 1 : -1);
  return [
    H.par > 3 ? ['티샷 페어웨이', done ? q(done.fir) : f ? q(f.l === 'fair' || f.l === 'green') : 0] : ['한 번에 온그린', done ? q(done.gir) : f ? q(f.l === 'green') : 0],
    ['벌타 없이', done ? (done.pen == null ? 0 : done.pen ? -1 : 1) : shots.some((x) => x.pen) ? -1 : 0],
    ['2퍼트 이내', done ? (done.putts == null ? 0 : done.putts < 3 ? 1 : -1) : 0],
  ];
}
export const holePoints = (H, done) => {
  const r = done.s - H.par;
  return (r <= -2 ? 500 : r === -1 ? 300 : r === 0 ? 150 : r === 1 ? 70 : 20) + missions(H, done, []).filter((x) => x[1] === 1).length * 50;
};
export const scoreName = (d) => (d <= -3 ? '알바트로스' : { '-2': '이글', '-1': '버디', 0: '파', 1: '보기', 2: '더블보기', 3: '트리플보기' }[d] || '+' + d);

/** 18홀 순번 → 코스 홀 idx (전반 sub × 9 + 번호) */
export const seqToIdx = (out, inn, seq) => (seq <= 9 ? out * 9 + seq - 1 : inn * 9 + seq - 10);
