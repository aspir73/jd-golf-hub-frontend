// JD Golf 3D 라운드 - 화면 모듈. 시제품의 화면·조작을 옮기고, 기록은 기기 저장 → 저장 대기열 → 서버(D1 + 기존 스코어 기록)로 보낸다.
import * as K from './calc.js';
import { jsonStore, createOutbox, loadCourse, loadClubBag, apiGet, uuid, chooseEngine, ENGINE_REASON, APP_ORIGIN, cleanupStorage } from './data.js';
import { threeEngine, vworldEngine } from './map.js';

const THREE = self.THREE;
const $ = (i) => document.getElementById(i);
const { sin, cos, hypot, atan2, PI, max, min, abs, exp, log, round, floor, random } = Math;
const { clamp, ss, mix, wrapA, D2R, LIE_KO: KO } = K;
const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
const COMP = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
const store = jsonStore(undefined, { onFull: () => tidy(true) }); // 저장공간이 꽉 차면 서버에 있는 것부터 비우고 다시 저장
let tt = 0;
const toast = (m) => { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => (t.hidden = true), 4200); };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nowIso = () => new Date().toISOString();
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/* ================= 저장 대기열 ================= */
const syncEl = () => $('sync');
const outbox = createOutbox({
  store,
  onChange: (n) => { const e = syncEl(); if (!e) return; e.hidden = !n; e.textContent = `저장 대기 ${n}건`; },
});
const flush = () => outbox.flush().then(() => { const e = syncEl(); if (e) { e.hidden = !outbox.count; e.textContent = `저장 대기 ${outbox.count}건`; } });
addEventListener('online', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
setInterval(flush, 20000);

/* ================= 상태 ================= */
// P: 기기 설정, R: 지금 라운드(기기 저장), OV: 홀별 보정값(티·벙커·연못, 위경도), LAST: 지난 라운드 경로
let P = { wind: [2, 6], comp: false, ghost: true, yd: false, gps: false, ...store.get('jd3d-prefs', {}) };
let course, CTX, R, OV, LAST, HOLES = [], H, G;
const savePrefs = () => store.set('jd3d-prefs', P);
const roundKey = (id) => 'jd3d-round-' + id;
/** 기기 저장공간 정리(data.js planCleanup). full = 꽉 차서 저장이 실패한 경우 */
function tidy(full = false) {
  try {
    const r = cleanupStorage({ current: R?.id || store.get('jd3d-current') || '', pending: outbox.pendingKeys(), full });
    if (r.removed) console.info(`[3D] 기기 정리: ${r.removed}개, 약 ${Math.round(r.chars / 1024)}KB`);
  } catch { /* 정리는 실패해도 플레이에 영향 없음 */ }
}
const saveRound = () => { R.updatedAt = nowIso(); store.set(roundKey(R.id), R); store.set('jd3d-current', R.id); };

function newRound({ id = uuid(), courseId, kind, out, inn, date }) {
  return { id, courseId, kind, out, in: inn, date: date || todayStr(), hole: 0, shots: Array.from({ length: 18 }, () => []), done: Array(18).fill(null), holeT: Array(18).fill(null), createdAt: nowIso() };
}
function enqueueRoundStart() {
  outbox.enqueue(`round:${R.id}`, 'POST', '/api/round3d', { id: R.id, courseId: R.courseId, date: R.date, out: R.out, in: R.in, kind: R.kind, createdAt: R.createdAt });
}
/** 홀 하나를 통째로 서버로(여러 번 보내도 같은 결과) */
function enqueueHole(i) {
  const h = HOLES[i], shots = R.shots[i], done = R.done[i], t = R.holeT[i] || nowIso();
  outbox.enqueue(`hole:${R.id}:${i + 1}`, 'PUT', `/api/round3d/${R.id}/holes/${i + 1}`, {
    courseId: R.courseId, kind: R.kind, out: R.out, in: R.in, date: R.date, courseIdx: h.idx, par: h.par,
    done: done ? { s: done.s, putts: done.putts, fir: done.fir, gir: done.gir, pen: done.pen } : null,
    input: done && done.putts == null ? 'score' : 'shots',
    shots: shots.map((s) => ({ c: s.c, lon: s.lon, lat: s.lat, l: s.l, rlon: s.rlon, rlat: s.rlat, rl: s.rl, pen: s.pen, d: s.d, src: s.src, acc: s.acc, t: s.t })),
    state: { shots: shots.map((s) => ({ c: s.c, lon: s.lon, lat: s.lat, l: s.l, rlon: s.rlon, rlat: s.rlat, rl: s.rl, pen: s.pen, d: s.d, src: s.src, t: s.t })) },
    kv: done ? K.kvPatch(h.idx === H?.idx ? H : buildH(i), localShots(i), done, R.done[i]?.at || t) : null,
    updatedAt: t,
  });
  flush();
}
const touchHole = (i) => { R.holeT[i] = nowIso(); saveRound(); enqueueHole(i); };

function overrideFor(idx) { return OV[idx] || { tee: null, hazards: [] }; }
// 스코어카드 거리 기준 티: 양평TPC는 시제품 그대로 챔피언티, 나머지(전국 코스DB)는 화이트티
const cardTee = () => (course.id === 'yptpc' ? '챔피언티' : '화이트티');
// 티 위치 설명: 기본값(owner=base)은 OSM 백티를 화이트 거리로 당긴 자리
const teeLabel = (H) => (!H.tee ? '지도에 등록된' : overrideFor(H.idx).owner === 'base' ? '화이트 거리에 맞춘' : '직접 지정한');
function saveOverride(idx, o) {
  OV[idx] = { ...o, updatedAt: nowIso() };
  store.set('jd3d-ov-' + course.id, OV);
  outbox.enqueue(`ov:${course.id}:${idx}`, 'PUT', `/api/course3d/${course.id}/overrides`, { items: [{ idx, tee: OV[idx].tee, hazards: OV[idx].hazards, updatedAt: OV[idx].updatedAt }] });
  flush();
}
const buildH = (i) => K.buildHole(course, K.seqToIdx(R.out, R.in, i + 1), (i % 9) + 1, overrideFor(K.seqToIdx(R.out, R.in, i + 1)).tee, overrideFor(K.seqToIdx(R.out, R.in, i + 1)).hazards);
const localShots = (i) => (i === R.hole && H ? K.localizeShots(H, R.shots[i]) : K.localizeShots(buildH(i), R.shots[i]));
/** 코스 9홀이 다 있는지(직접 그리는 중인 골프장은 덜 그린 코스가 있다) */
const subReady = (k) => k >= 0 && k < course.subCourses.length && Array.from({ length: 9 }, (_, n) => course.holes[k * 9 + n]).every(Boolean);
const NOT_DRAWN = '아직 3D 홀을 다 그리지 않은 코스예요.<br>JD Golf → 골프장 보기 → 🛰️ 위성 → ✏️ 3D에서 그려 주세요.';
function setHoles() {
  if (!subReady(R.out) || !subReady(R.in)) return false;
  HOLES = Array.from({ length: 18 }, (_, i) => { const idx = K.seqToIdx(R.out, R.in, i + 1), src = course.holes[idx]; return { idx, par: src.par, card: src.card, sub: src.sub }; });
  return true;
}

/* ================= 시작 ================= */
async function start() {
  const q = new URLSearchParams(location.search);
  $('load').textContent = '코스 데이터를 불러오는 중…';
  const cid = q.get('c') || store.get(roundKey(q.get('round') || store.get('jd3d-current') || ''))?.courseId || 'yptpc';
  let loaded;
  try { loaded = await loadCourse(cid, store); } catch (e) {
    $('load').innerHTML = `<div style="text-align:center;padding:0 24px">코스 데이터를 받지 못했습니다.<br>인터넷에 연결된 상태에서 다시 열어 주세요.<br><a class="link" href="/">JD Golf로 돌아가기</a></div>`;
    return;
  }
  if (!loaded.data.holes?.length) {
    $('load').innerHTML = `<div style="text-align:center;padding:0 24px;max-width:290px;margin:0 auto">${NOT_DRAWN}<br><a class="link" href="/">JD Golf로 돌아가기</a></div>`;
    return;
  }
  course = K.makeCourse(loaded.data);
  if (loaded.offline) toast('오프라인: 기기에 받아 둔 코스 데이터로 엽니다');
  // 보정값: 서버 값과 기기 값 중 최신
  OV = store.get('jd3d-ov-' + course.id, {});
  for (const [idx, o] of Object.entries(loaded.data.overrides || {})) {
    if (!OV[idx] || (o.updatedAt && o.updatedAt > (OV[idx].updatedAt || ''))) OV[idx] = { tee: o.tee, hazards: o.hazards || [], updatedAt: o.updatedAt, owner: o.owner };
  }
  store.set('jd3d-ov-' + course.id, OV);
  LAST = store.get('jd3d-last-' + course.id, {});
  CTX = { comp: P.comp, wind: P.wind, bag: K.makeBag(store.get('jd3d-clubbag')) };
  loadClubBag(store).then((b) => { CTX.bag = K.makeBag(b); if (G && mode === 'plan') keep(); });
  migratePrototype();

  // 라운드: URL → 기기 → 서버 순
  const rid = q.get('round');
  if (rid && q.get('new') && !store.get(roundKey(rid))) {
    R = newRound({ id: rid, courseId: course.id, kind: q.get('k') === 'practice' ? 'practice' : 'real', out: +q.get('o') || 0, inn: q.has('i') ? +q.get('i') : 1, date: q.get('d') });
    saveRound(); enqueueRoundStart(); flush();
  } else if (rid) {
    R = store.get(roundKey(rid)) || (await roundFromServer(rid));
    if (!R) { $('load').innerHTML = '<div style="text-align:center">이 라운드를 찾지 못했습니다.<br><a class="link" href="/">JD Golf로 돌아가기</a></div>'; return; }
    saveRound();
  } else {
    R = store.get(roundKey(store.get('jd3d-current') || '')) || null;
    if (!R || R.courseId !== course.id) {
      const rs = course.subCourses.map((_, k) => k).filter(subReady);
      R = newRound({ courseId: course.id, kind: 'practice', out: rs[0] ?? 0, inn: rs[1] ?? rs[0] ?? 1 }); saveRound(); enqueueRoundStart();
    }
  }
  history.replaceState(null, '', `/round3d?round=${R.id}`);
  setTimeout(() => tidy(), 3000); // 화면이 뜬 뒤 - 끝난 라운드·오래 안 연 코스 데이터 정리
  if (!setHoles()) {
    $('load').innerHTML = `<div style="text-align:center;padding:0 24px;max-width:290px;margin:0 auto">${NOT_DRAWN}<br><a class="link" href="/">JD Golf로 돌아가기</a></div>`;
    return;
  }
  if (R.kind === 'real') reconcileWithScore();
  bootEngine();
}

/** 다른 기기에서 시작했거나 기기 기록이 없을 때 서버 기록으로 복원 */
async function roundFromServer(id) {
  try {
    const d = await apiGet('/api/round3d/' + id);
    const r = d.round, sc = d.score;
    const meta = r ? { kind: r.kind, out: r.out_sub ?? 0, inn: r.in_sub ?? 1, date: r.play_date } : sc?.r3d ? { kind: 'real', out: sc.r3d.out ?? 0, inn: sc.r3d.in ?? 1, date: sc.date } : null;
    if (!meta) return null;
    const out = newRound({ id, courseId: r?.course_id || sc.r3d.courseId, ...meta });
    for (const h of d.holes || []) {
      const i = h.seq - 1;
      out.shots[i] = (h.state?.shots || []).filter((s) => s.lon != null);
      if (h.strokes != null) out.done[i] = { s: h.strokes, putts: h.putts, fir: h.fir == null ? null : !!h.fir, gir: h.gir == null ? null : !!h.gir, pen: h.penalty };
      out.holeT[i] = h.updated_at;
    }
    out.hole = max(0, out.done.findIndex((x) => !x));
    if (!r) { R = out; enqueueRoundStart(); }
    return out;
  } catch { return null; }
}

/** 기존 입력 화면에서 고친 타수를 맞춘다(기존 기록이 더 최근이고, 이 기기에 보낼 것이 없는 홀만) */
async function reconcileWithScore() {
  let d;
  try { d = await apiGet('/api/round3d/' + R.id); } catch { return; }
  const sc = d.score;
  if (!sc?.holes) return;
  let changed = false;
  sc.holes.forEach((h) => {
    const i = h.no - 1;
    if (i < 0 || i > 17 || outbox.has(`hole:${R.id}:${h.no}`)) return;
    const mine = R.done[i], newer = (sc.updatedAt || '') > (R.holeT[i] || '');
    if (!newer) return;
    if (h.score != null && (!mine || mine.s !== h.score)) {
      R.done[i] = { s: h.score, putts: h.putts ?? null, fir: h.fairwayHit ?? null, gir: h.greenHit ?? null, pen: h.penalty ?? null, fromApp: true };
      changed = true;
    }
    // 기존 기록에 타수가 비어 있어도 이 기기 기록은 지우지 않는다(전송 실패분이 사라지지 않게)
  });
  if (changed) { saveRound(); if (G) load(R.hole); toast('기존 입력 화면에서 고친 타수를 반영했습니다'); }
}

/** 시제품(같은 주소에서 연 경우)에 지정해 둔 티·벙커·클럽 거리를 한 번 올린다. 시제품의 모의 샷은 옮기지 않는다 */
function migratePrototype() {
  if (store.get('jd3d-migrated') || course.id !== 'yptpc') return;
  const old = store.get('jdgolf-yptpc-v1');
  store.set('jd3d-migrated', true);
  if (!old) return;
  let n = 0;
  const ids = new Set([...Object.keys(old.tee || {}), ...Object.keys(old.hz || {})]);
  for (const k of ids) {
    const idx = +k;
    if (!course.holes[idx] || OV[idx]) continue;
    const t = old.tee?.[k] ? [127.6 + old.tee[k][0] / 1e6, 37.4 + old.tee[k][1] / 1e6] : null;
    const h = K.buildHole(course, idx, 0, t, []);
    saveOverride(idx, { tee: t, hazards: (old.hz?.[k] || []).map((z) => K.hazardToLL(h, z)) });
    n++;
  }
  if (Array.isArray(old.bag) && old.bag.length === 12 && !store.get('jd3d-clubbag')) {
    const map = { DR: 0, W3: 1, U3: 3, I5: 4, I6: 5, I7: 6, I8: 7, I9: 8, P: 9, W52: 10, W56: 11 }, dist = {};
    for (const [c, i] of Object.entries(map)) if (old.bag[i] >= 20) dist[c] = old.bag[i];
    outbox.enqueue('settings:bag', 'PUT', '/api/settings', { clubBag: { dist, off: [], auto: false } });
  }
  if (n) toast(`시제품에서 지정한 ${n}개 홀의 티·벙커를 옮겼습니다`);
}

/* ================= 지도 엔진 ================= */
function bootEngine() {
  const J = self.JD_REAL, st = $('stage');
  // 키를 아직 못 받았으면 한 번 받아서 저장하고 다시 연다(브이월드 스크립트는 페이지를 읽는 동안에만 불러올 수 있다)
  if (J.want && location.origin === APP_ORIGIN && !J.key && navigator.onLine && !sessionStorage.getItem('jd3d-keytry')) {
    sessionStorage.setItem('jd3d-keytry', '1');
    $('load').textContent = '실사 지도 인증을 확인하는 중…';
    apiGet('/api/vworld/key', { timeout: 6000 }).then((r) => {
      if (r.key) { localStorage.setItem('jd-vworld-key', r.key.trim()); location.reload(); } else plain('nokey');
    }).catch(() => plain('nokey'));
    return;
  }
  const VW = () => (typeof vw !== 'undefined' ? vw : null), WS = () => (typeof ws3d !== 'undefined' ? ws3d : null), CS = () => (typeof Cesium !== 'undefined' ? Cesium : null);
  let done = false;
  const base = { want: J.want, protocol: location.protocol, origin: location.origin, hostname: location.hostname, key: J.key, vwLoaded: !!VW(), netFailed: J.net };
  function plain(reason) {
    if (done) return; done = true;
    $('vmap').hidden = true;
    main(threeEngine(st, THREE));
    if (reason && ENGINE_REASON[reason]) J.report(...ENGINE_REASON[reason]);
  }
  const first = chooseEngine(base);
  if (first.engine === 'three') return plain(first.reason);
  $('load').textContent = '브이월드 실사 지도를 여는 중…';
  let w = 0;
  const ready = () => {
    const v = WS() && WS().viewer, c = CS();
    if (done || !v || !c) return false;
    done = true; clearInterval(w);
    setTimeout(() => {
      try { main(vworldEngine(st, v, c, THREE, $('touch'))); } catch (e) { J.log.push('화면 오류: ' + e.message); done = false; plain('start'); }
    }, 500);
    return true;
  };
  try {
    const t0 = course.holes[HOLES[R.hole].idx].line[0], m = new (VW().Map)();
    VW().ws3dInitCallBack = () => { ['poi_base', 'poi_road', 'poi_bound'].forEach((id) => { try { m.getElementById(id).hide(); } catch { /* 없음 */ } }); ready(); };
    m.setOption({ mapId: 'vmap', initPosition: new (VW().CameraPosition)(new (VW().CoordZ)(t0[0], t0[1], 1200), new (VW().Direction)(0, -70, 0)), logo: true, navigation: false });
    m.start();
    const s0 = Date.now();
    w = setInterval(() => { if (!ready() && Date.now() - s0 > 45000) { clearInterval(w); plain(chooseEngine({ ...base, timedOut: true }).reason); } }, 250);
  } catch (e) {
    clearInterval(w); J.log.push('시작 오류: ' + e.message); plain(chooseEngine({ ...base, startError: true }).reason);
  }
}

/* ================= 앱 ================= */
let mode = 'plan', plan = null, mark = false, cam = 'ball', opts = [], quick = false, card = false, hzm = '', teem = false, lieEdit = -1;
let held = false, rt = 0, mt = 0, dirty = true, anim = null, keep, load;
function main(engine) {
  G = engine;
  const st = $('stage'), hh = (x, f) => K.gridH(H, x, f), V = G.V;
  const shots = () => R.shots[R.hole], pos = () => K.ballPos(shots()), strokes = () => K.strokesOf(shots()), first = () => !shots().length;
  const D = (m) => round(P.yd ? m * 1.0936 : m), U = () => (P.yd ? 'yd' : 'm'), pd = (p) => hypot(H.px - p.x, H.pf - p.f);
  const need = (p) => K.need(H, CTX, p), evalShot = (p, ci, dir, carry) => K.evalShot(H, CTX, p, ci, dir, carry, first());
  const arc = (a, b, n = 26) => {
    const A = V(a.x, a.f, 0.5), B = V(b.x, b.f, 0.4), d = A.distanceTo(B), pk = clamp(d * 0.16, 2, 30);
    return Array.from({ length: n + 1 }, (_, i) => { const t = i / n, p = A.clone().lerp(B, t); p.y += 4 * pk * t * (1 - t) * (1 + 0.35 * (t - 0.5)); return p; });
  };
  const ghost = () => { const l = LAST[H.idx]; return l ? { s: l.s, p: l.p.map((a) => [...H.loc([a[0], a[1]]), ...H.loc([a[2], a[3]])]) } : null; };

  const drawDyn = (hide) => {
    G.clear();
    const p = pos(), far = clamp(pd(p) / 260, 0.35, 1.2);
    let q = { x: 0, f: 0 };
    shots().forEach((s) => { if (mode === 'done') G.tube(arc(q, s), 0.55, s.pen ? 0xe0412b : 0xcdf23c); q = { x: s.rx, f: s.rf }; G.dot(s.rx, s.rf, 0.7 * far + 0.25, s.pen ? 0xe0412b : 0xffffff); });
    const lst = ghost();
    if (P.ghost && !P.comp && lst && mode !== 'done') {
      let g = { x: 0, f: 0 };
      lst.p.forEach((a) => { const b = { x: a[0], f: a[1] }, m = arc(g, b, 14); for (let i = 0; i < m.length - 1; i += 2) G.tube([m[i], m[i].clone().lerp(m[i + 1], 0.5), m[i + 1]], 0.28, 0xffffff, 0.6); g = { x: a[2], f: a[3] }; });
    }
    if (teem && shots().length) G.dot(0, 0, 1.1, 0x2478b0);
    G.ball(p.x, p.f, far);
    if (plan && mode === 'plan' && !hide && !teem) {
      const L = plan.L, dir = plan.dir;
      G.tube(arc(p, L), 0.34 * far + 0.12, 0xcdf23c);
      [[2, 0.3], [1, 0.42]].forEach(([k, o]) => G.disc((t, r) => { const a = cos(t) * r * k * plan.sl, b = sin(t) * r * k * plan.so; return [L.x + cos(dir) * a + sin(dir) * b, L.f - sin(dir) * a + cos(dir) * b]; }, o));
    }
    dirty = true;
  };

  let C = { t: new THREE.Vector3(), d: 200, y: 0, p: 0.3 }, tw = null, flyT = 0;
  const asp = () => st.clientWidth / max(1, st.clientHeight);
  const preset = (k) => {
    const p = pos(), n = need(p), far = mode === 'done' ? { x: 0, f: 0 } : p;
    if (k === 'top') { const m = [(far.x + H.px) / 2, (far.f + H.pf) / 2], sp = max(60, pd(far)); return { t: V(...m), d: sp * 1.42 + 20, y: atan2(H.px - far.x, H.pf - far.f), p: 1.25 }; }
    if (k === 'tee') return { t: V(0, 18, 0), d: 190, y: 0, p: 1.2 };
    if (k === 'green') return { t: V(H.px, H.pf, 1), d: max(62, 58 / asp()), y: n.dir, p: 0.5 };
    const D0 = plan ? plan.L.d : n.d, y = plan ? plan.dir : n.dir, r = clamp(D0, 12, 230), mx = p.x + sin(y) * r * 0.5, mf = p.f + cos(y) * r * 0.5, t = V(mx, mf, 2), up = G.h(p.x, p.f) - t.y;
    return { t, d: r * 0.5 + 16 + r * 0.13 + max(0, -up) * 1.5, y, p: clamp(mix(0.31, 0.17, clamp(r / 220, 0, 1)) + (up / (r * 0.75)) * 0.75, 0.1, 0.6) };
  };
  const go = (k, ms = 900) => {
    cam = k; held = false;
    document.querySelectorAll('#cams button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.c === k));
    if (k === 'fly') { if (calm) return go('top'); tw = null; flyT = performance.now(); dirty = true; return; }
    flyT = 0;
    const B = preset(k);
    tw = { a: { t: C.t.clone(), d: C.d, y: C.y, p: C.p }, b: { ...B, y: C.y + wrapA(B.y - C.y) }, s: performance.now(), ms: calm ? 1 : ms };
    dirty = true;
  };

  let labs = [];
  const setLabs = () => {
    const p = pos(), A = [], n = need(p);
    if (mode === 'plan' || mode === 'putt') {
      A.push(['pin', `핀 <b>${D(n.d)}</b>`, V(H.px, H.pf, 12)]);
      if (plan && mode === 'plan') {
        A.push(['land', `<b>${D(plan.L.d)}</b> 낙구`, V(plan.L.x, plan.L.f, 1)]);
        H.hz.map((b) => { const dx = b.x - p.x, df = b.f - p.f, d = hypot(dx, df); let e = d; while (e < d + 60 && K.nb(b, p.x + (dx / d) * e, p.f + (df / d) * e) < 1) e++; return { b, d, e, an: abs(wrapA(atan2(dx, df) - plan.dir)) }; })
          .filter((h) => h.d > 25 && h.d < 265 && h.an < 0.42).sort((a, b) => a.an - b.an).slice(0, 3)
          .forEach((h) => A.push(['hz', `${KO[h.b.k]} 넘김 <b>${D(h.e)}</b>`, V(h.b.x, h.b.f, 3)]));
      }
    }
    if (mode === 'done') { A.push(['pin', '핀', V(H.px, H.pf, 12)]); shots().forEach((s, i) => A.push(['hz', `${i + 1} ${s.c}`, V(s.x, s.f, 3)])); }
    $('labs').innerHTML = A.map((a) => `<div class="lab ${a[0]}">${a[1]}</div>`).join('');
    labs = [...$('labs').children].map((el, i) => ({ el, v: A[i][2], w: el.offsetWidth, h: el.offsetHeight }));
    dirty = true;
  };
  const moveLabs = (W, Hh) => {
    const used = [];
    labs.forEach((l) => {
      const q = G.project(l.v, W, Hh);
      let ok = !!q, x, y;
      if (ok) {
        x = q[0] - l.w / 2; y = q[1] - l.h - 6; ok = x > 4 && x + l.w < W - 66 && y > 62 && y < Hh - 30;
        for (let k = 0; k < 4 && ok; k++) { const c = used.find((b) => x < b[0] + b[2] + 4 && x + l.w + 4 > b[0] && y < b[1] + b[3] + 3 && y + l.h + 3 > b[1]); if (!c) break; y = c[1] + c[3] + 4; if (k === 3) ok = false; }
        if (x < 140 && y < 176 && !l.el.classList.contains('pin')) ok = false;
      }
      l.el.style.visibility = ok ? '' : 'hidden';
      if (ok) { used.push([x, y, l.w, l.h]); l.el.style.transform = `translate(${x | 0}px,${y | 0}px)`; }
    });
  };
  const size = () => { const w = st.clientWidth, h = st.clientHeight; if (w && h) { G.size(w, h); dirty = true; } };
  const frame = (t) => {
    requestAnimationFrame(frame);
    if (tw) { const k = clamp((t - tw.s) / tw.ms, 0, 1), e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2; C.t.lerpVectors(tw.a.t, tw.b.t, e); ['d', 'y', 'p'].forEach((q) => (C[q] = mix(tw.a[q], tw.b[q], e))); if (k >= 1) tw = null; dirty = true; }
    if (flyT) {
      const k = (t - flyT) / 8000;
      if (k >= 1) { flyT = 0; go('green'); } else { const s = ss(0, 1, k) * (H.L - 8), a = K.at(H, s), b = K.at(H, min(H.L, s + 45)); C.t.lerp(V(a[0], a[1], 3), 0.2); C.y += wrapA(atan2(b[0] - a[0], b[1] - a[1] + 0.01) - C.y) * 0.05; C.d = mix(C.d, 90, 0.06); C.p = mix(C.p, 0.4, 0.06); }
      dirty = true;
    }
    if (anim) { anim(t); dirty = true; }
    if (!dirty || document.hidden) return; // 움직이지 않을 때는 다시 그리지 않는다
    dirty = false; G.render(C); moveLabs(st.clientWidth, st.clientHeight);
    $('warrow').setAttribute('transform', `rotate(${(K.windOf(H, CTX)[1] - C.y) / D2R} 12 12)`);
  };

  /* ---- 조작: 끌면 회전, 두 손가락(오른쪽 버튼·Shift)으로 이동, 확대, 누르면 겨냥 ---- */
  const pan = (dx, dy) => { const k = C.d * 0.0011; C.t.x -= cos(C.y) * dx * k - sin(C.y) * dy * k; C.t.z -= sin(C.y) * dx * k + cos(C.y) * dy * k; dirty = true; };
  const PT = new Map(); let moved = 0, pin0 = 0; const el = G.el;
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); PT.set(e.pointerId, [e.clientX, e.clientY]); if (PT.size === 1) moved = 0; pin0 = 0; tw = null; flyT = 0; });
  el.addEventListener('pointermove', (e) => {
    const a = PT.get(e.pointerId); if (!a) return;
    const dx = e.clientX - a[0], dy = e.clientY - a[1]; moved += abs(dx) + abs(dy); PT.set(e.pointerId, [e.clientX, e.clientY]);
    if (PT.size === 1 && moved > 7) { held = true; if (e.buttons === 2 || e.shiftKey) { pan(dx, dy); return; } C.y -= dx * 0.005; C.p = clamp(C.p + dy * 0.005, 0.08, 1.45); dirty = true; }
    if (PT.size === 2) { moved = 99; held = true; const [p, q] = [...PT.values()], d = hypot(p[0] - q[0], p[1] - q[1]); if (pin0) C.d = clamp((C.d * pin0) / d, 18, 1200); pin0 = d; pan(dx, dy); }
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  const up = (e) => { if (!PT.delete(e.pointerId)) return; pin0 = 0; if (e.type === 'pointerup' && moved <= 7 && !PT.size) tap(e); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', (e) => { e.preventDefault(); held = true; C.d = clamp(C.d * exp(e.deltaY * 0.0011), 18, 1200); tw = null; dirty = true; }, { passive: false });
  // 키보드: 화살표 회전·기울기, +/− 확대
  st.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: () => (C.y += 0.08), ArrowRight: () => (C.y -= 0.08), ArrowUp: () => (C.p = clamp(C.p + 0.06, 0.08, 1.45)), ArrowDown: () => (C.p = clamp(C.p - 0.06, 0.08, 1.45)), '+': () => (C.d = clamp(C.d * 0.85, 18, 1200)), '=': () => (C.d = clamp(C.d * 0.85, 18, 1200)), '-': () => (C.d = clamp(C.d * 1.18, 18, 1200)) }[e.key];
    if (k) { e.preventDefault(); k(); tw = null; held = true; dirty = true; }
  });

  const tap = (e) => {
    if (anim) return;
    const b = st.getBoundingClientRect(), q = G.ray(e.clientX - b.left, e.clientY - b.top, b.width, b.height);
    if (!q) return;
    if (teem) { setTee(q); return; }
    if (hzm) {
      const o = overrideFor(H.idx), list = H.hz.slice(), i = list.findIndex((h) => K.nb(h, q.x, q.f) < 1);
      if (i >= 0) list.splice(i, 1);
      else { const r = { sand: 7, big: 12, water: 16 }[hzm]; list.push({ k: hzm === 'water' ? 'water' : 'sand', x: q.x, f: q.f, a: r, b: r * 1.15, r: 0, s: round(q.x * 10) / 10 }); }
      saveOverride(H.idx, { tee: o.tee, hazards: list.map((h) => K.hazardToLL(H, h)) });
      rebuild(); keep(); return;
    }
    if (mode !== 'plan') return;
    if (mark) { mark = false; record(q.x, q.f, 'mark'); return; }
    const p = pos();
    if (hypot(q.x - p.x, q.f - p.f) < 3) return;
    plan = K.aimAt(H, CTX, p, q, first()); plan.my = 1;
    drawDyn(); setLabs(); ui();
  };
  /** 홀 모델을 다시 만든다(티·벙커를 바꿨을 때). 샷은 위경도 그대로라 실제 위치가 바뀌지 않는다 */
  const rebuild = () => {
    const o = overrideFor(HOLES[R.hole].idx);
    H = K.buildGrid(K.buildHole(course, HOLES[R.hole].idx, (R.hole % 9) + 1, o.tee, o.hazards));
    R.shots[R.hole] = K.localizeShots(H, R.shots[R.hole]);
    G.setHole(H); G.build();
  };
  const setTee = (q) => {
    const o = overrideFor(H.idx);
    let tee = null;
    if (q) {
      if (hypot(q.x - H.px, q.f - H.pf) < 60) return toast('그린에서 60m 안쪽은 티로 지정할 수 없습니다');
      if (abs(q.x) > 140 || q.f < -180) return toast('이 홀에서 너무 먼 곳입니다');
      tee = H.ll(q.x, q.f).map((v) => +v.toFixed(7));
    }
    const tgt = H.ll(C.t.x, -C.t.z), th0 = H.th;
    saveOverride(H.idx, { tee, hazards: o.hazards || [] });
    rebuild();
    const t = H.loc(tgt); C.y = wrapA(C.y + th0 - H.th); tw = null; C.t.copy(V(t[0], t[1]));
    keep();
  };

  const record = (x, f, src, extra) => {
    const sh = K.makeShot(H, shots(), x, f, CTX.bag[plan.ci][0], src, extra), p = pos(), path = arc(p, { x, f }, 40);
    mode = 'fly'; flyT = 0; drawDyn(true); setLabs(); ui();
    const end = () => {
      anim = null; shots().push(sh); touchHole(R.hole);
      try { navigator.vibrate && navigator.vibrate(sh.pen ? [40, 60, 40] : 25); } catch { /* 없음 */ }
      mode = sh.rl === 'green' ? 'putt' : 'plan';
      if (sh.pen) toast(sh.l === 'ob' ? (sh.pen === 2 ? 'OB, 특설티에서 4타째로 이어갑니다' : 'OB, 같은 자리에서 다시 칩니다') : '물에 빠져 벌타 1개를 더했습니다');
      next();
    };
    if (calm) return end();
    const s = performance.now(), ms = clamp(700 + sh.d * 6, 700, 2000), c0 = C.t.clone(), d0 = C.d, tr = [];
    let over = false;
    anim = (t) => {
      const k = clamp((t - s) / ms, 0, 1), e = 1 - (1 - k) ** 1.6, i = e * 40, q = new THREE.Vector3().lerpVectors(path[min(40, floor(i))], path[min(40, floor(i) + 1)], i % 1);
      if (!over) { tr.push(q); G.move(q, tr); }
      C.t.lerpVectors(c0, path[40], ss(0.1, 1, k)); C.d = mix(d0, max(40, sh.d * 0.35), ss(0.2, 1, k));
      if (k >= 1 && !over) { over = true; setTimeout(end, 350); }
    };
  };
  const sim = () => {
    const g = () => (-2 * log(random() || 1e-9)) ** 0.5 * cos(2 * PI * random()), a = clamp(g(), -2.6, 2.6) * plan.sl, b = clamp(g(), -2.6, 2.6) * plan.so, L = plan.L, d = plan.dir;
    record(L.x + cos(d) * a + sin(d) * b, L.f - sin(d) * a + cos(d) * b, 'sim');
  };
  const gps = () => {
    if (!navigator.geolocation) return toast('이 기기에서는 위치를 쓸 수 없습니다');
    toast('현재 위치를 확인하는 중…');
    navigator.geolocation.getCurrentPosition((p) => {
      const q = H.loc([p.coords.longitude, p.coords.latitude]);
      if (abs(q[0]) > 220 || q[1] < -120 || q[1] > H.L + 150) return toast('지금 위치가 이 홀에서 너무 멉니다. 지도에서 직접 찍어 주세요');
      if (p.coords.accuracy > 20) toast(`위치 오차가 약 ${round(p.coords.accuracy)}m입니다`);
      if (mode === 'plan') record(q[0], q[1], 'gps', { acc: round(p.coords.accuracy) });
    }, () => toast('위치 권한이 필요합니다'), { enableHighAccuracy: true, timeout: 12000, maximumAge: 1500 });
  };
  const finish = (putts, tot) => {
    const d = putts == null ? K.scoreOnly(tot) : K.holeResult(H, shots(), putts);
    d.at = R.done[R.hole]?.at || nowIso();
    R.done[R.hole] = d; quick = false; mode = 'done'; plan = null; lieEdit = -1;
    touchHole(R.hole);
    drawDyn(); setLabs(); ui(); go('top', 1300);
    $('medal').classList.remove('off'); clearTimeout(mt); mt = setTimeout(() => $('medal').classList.add('off'), 2200);
  };
  const think = () => {
    plan = null;
    if (mode !== 'plan') return;
    CTX.comp = P.comp; CTX.wind = P.wind;
    const r = K.think(H, CTX, pos(), first()); opts = r.opts; plan = r.plan;
  };
  const next = () => { mark = false; think(); drawDyn(); setLabs(); ui(); go(mode === 'putt' ? 'green' : 'ball'); };
  keep = () => { think(); drawDyn(); setLabs(); ui(); };
  load = (i) => {
    R.hole = i; card = quick = teem = false; hzm = ''; lieEdit = -1;
    rebuild();
    const p = pos();
    mode = R.done[i] ? 'done' : p.lie === 'green' ? 'putt' : 'plan';
    next();
    if (mode === 'done') { go('top'); $('medal').classList.add('off'); }
    saveRound();
  };
  G.onReady = () => { if (anim || tw || flyT) { clearTimeout(rt); rt = setTimeout(G.onReady, 600); return; } if (!held) { const B = preset(cam); if (abs(B.t.y - C.t.y) > 1.5) go(cam, 500); } drawDyn(); setLabs(); };
  const undo = () => {
    if (R.done[R.hole]) R.done[R.hole] = null; else shots().pop();
    touchHole(R.hole);
    mode = pos().lie === 'green' ? 'putt' : 'plan'; quick = false; lieEdit = -1; next();
  };
  /** 라운드를 마친 홀의 경로를 "지난 라운드"로 남긴다(겹쳐 보기) */
  const keepLast = () => {
    HOLES.forEach((h, i) => { const d = R.done[i], s = R.shots[i]; if (d && s.length) LAST[h.idx] = { s: d.s, p: s.map((q) => [q.lon, q.lat, q.rlon, q.rlat].map((v) => +v.toFixed(7))) }; });
    store.set('jd3d-last-' + course.id, LAST);
  };

  /* ---- 화면 ---- */
  const sum = (a, f) => a.reduce((t, x, i) => t + (x ? f(x, i) : 0), 0), pm = () => sum(R.done, (d, i) => d.s - HOLES[i].par);
  const sgn = (n) => (n > 0 ? '+' + n : n === 0 ? 'E' : '' + n);
  const subName = (i) => course.subCourses[i];
  const table = () => [0, 9].map((o) => {
    const t = R.done.slice(o, o + 9), hs = HOLES.slice(o, o + 9), any = t.some(Boolean);
    const v = (k, f) => `<tr><td>${k}</td>${t.map((d, i) => `<td>${f(d, hs[i])}</td>`).join('')}`;
    return `<table><thead><tr><th>${subName(o ? R.in : R.out)}</th>${hs.map((_, i) => `<th>${i + 1}</th>`).join('')}<th>합</th></tr></thead><tbody>${v('파', (d, h) => h.par)}<td>${hs.reduce((t, h) => t + h.par, 0)}</td></tr>${v('타수', (d, h) => (d ? `<span class="sc ${d.s < h.par ? 'u' : d.s > h.par ? 'o' : ''}">${d.s}</span>` : '·'))}<td>${any ? sum(t, (d) => d.s) : '·'}</td></tr>${v('퍼트', (d) => (d && d.putts != null ? d.putts : '·'))}<td>${sum(t, (d) => d.putts || 0) || '·'}</td></tr></tbody></table>`;
  }).join('');
  const real = () => R.kind === 'real';
  const allDone = () => R.done.every(Boolean);
  const ui = () => {
    const p = pos(), n = need(p), B = $('body'), d = R.done[R.hole], lst = LAST[H.idx], hn = (R.hole % 9) + 1, cn = H.sub;
    $('hno').textContent = R.hole + 1;
    $('hpar').textContent = `${cn} ${hn} · 파${H.par} · ${D(H.L)}${U()}`;
    $('hstroke').textContent = d ? `${d.s}타 ${K.scoreName(d.s - H.par)}` : mode === 'putt' ? `${strokes()}타 온그린` : `${strokes() + 1}타째 · ${KO[p.lie]}`;
    $('kind').textContent = real() ? '실제 라운드' : '연습';
    $('kind').className = real() ? 'real' : '';
    $('wind').hidden = P.comp; $('wtxt').textContent = P.wind[0] + 'm/s';
    $('miss').innerHTML = K.missions(H, d, shots()).map((m) => `<span class="${m[1] === 1 ? 'ok' : m[1] === -1 ? 'no' : ''}">${m[0]}</span>`).join('');
    $('medal').hidden = mode !== 'done' || card;
    if (mode === 'done' && d) $('medal').innerHTML = `<div><b>${K.scoreName(d.s - H.par)}</b><small>+${K.holePoints(H, d)}점</small></div>`;
    $('hint').textContent = teem ? '누르면 티 이동 · 두 손가락(마우스는 오른쪽 버튼)으로 지도 이동' : hzm ? '누르면 추가, 다시 누르면 삭제' : mark ? '공이 놓인 자리를 누르세요' : mode === 'plan' ? '누르면 겨냥 · 끌면 회전' : '';
    $('side').innerHTML = card || hzm || teem ? '' : '<h2 style="font-size:17px">스코어카드</h2>' + table();
    $('foot').textContent = `${G.real ? '지도 국토교통부 브이월드 · ' : ''}홀·그린 위치 © OpenStreetMap 기여자(ODbL) · 고도 Mapzen Terrain Tiles. 이 홀은 스코어카드 ${cardTee()} ${H.card}m, ${teeLabel(H)} 티 기준 ${round(H.L)}m입니다. 페어웨이 폭과 OB 선${H.obtEstimated && H.par > 3 ? '·특설티' : ''}는 추정값입니다.`;
    if (teem) {
      const df = round(H.L - H.card);
      B.innerHTML = `<h2>${cn} ${hn}번 티박스 지정</h2><p style="margin:6px 0 10px">지도에서 티박스를 누르면 그 자리로 옮깁니다. 거리와 추천도 바로 바뀌고, 다른 기기에도 같이 보입니다.</p><div id="dist"><div><div class="l">${teeLabel(H)} 티에서 홀 길이</div><div class="big">${D(H.L)}<small>${U()}</small></div></div><div class="play"><div class="l">${cardTee()} ${D(H.card)}${U()}</div><b>${df > 0 ? '+' : df < 0 ? '−' : ''}${D(abs(df))}</b><p>${df > 0 ? '더 깁니다' : df < 0 ? '더 짧습니다' : '같습니다'}</p></div></div>
      <div class="act" style="grid-template-columns:minmax(0,1fr) 128px"><button class="go" data-a="tee">완료</button><button class="sec" data-a="teeR" ${H.tee ? '' : 'disabled'}>원래 위치로</button></div><div class="row"><button class="link" data-a="teeG">현재 위치를 티로</button><button class="link" data-a="copy">지정한 좌표 복사</button></div>`;
      return;
    }
    if (hzm) {
      B.innerHTML = `<h2>${cn} ${hn}번 벙커·물 표시</h2><p style="margin:6px 0 12px">${G.real ? '실사 지도에서 보이는 벙커와 연못을 누르세요.' : '공개 지도에 벙커와 연못이 없어 비워 두었습니다. 아는 위치를 누르세요.'} 확률과 추천에 바로 반영됩니다.</p><div class="putts" style="grid-template-columns:repeat(3,minmax(0,1fr))">${[['sand', '벙커'], ['big', '큰 벙커'], ['water', '연못']].map((k) => `<button data-a="hzk" data-v="${k[0]}" aria-pressed="${hzm === k[0]}">${k[1]}</button>`).join('')}</div><div class="act" style="grid-template-columns:minmax(0,1fr) 120px"><button class="go" data-a="hzk" data-v="">완료</button><button class="sec" data-a="copy">좌표 복사</button></div>`;
      return;
    }
    if (card) {
      const tot = sum(R.done, (x) => x.s);
      B.innerHTML = `<h2>${esc(course.name)} ${tot ? `· ${tot}타 (${sgn(pm())})` : ''}</h2><p style="font-size:13px;color:var(--mut)">${R.date} · ${subName(R.out)} → ${subName(R.in)} · ${real() ? '실제 라운드(기록 탭에 저장)' : '연습(통계 제외)'}</p>${table()}<div class="holes">${HOLES.map((h, i) => `<button data-a="hole" data-v="${i}" aria-current="${i === R.hole}" class="${R.done[i] ? 'dn' : ''}">${i + 1}</button>`).join('')}</div>
      ${real() ? `<div class="act" style="grid-template-columns:1fr 1fr"><button class="sec" data-a="app">기존 입력 화면</button><button class="go" data-a="finishR" ${allDone() ? '' : 'disabled'}>라운드 종료</button></div>` : ''}
      <p style="font-weight:800;margin:14px 0 6px">코스 조합으로 새 연습 라운드</p><div class="pick"><select id="c-f" aria-label="전반 코스">${course.subCourses.map((c, i) => `<option value="${i}" ${R.out === i ? 'selected' : ''}>전반 ${c}</option>`).join('')}</select><select id="c-b" aria-label="후반 코스">${course.subCourses.map((c, i) => `<option value="${i}" ${R.in === i ? 'selected' : ''}>후반 ${c}</option>`).join('')}</select><button class="sec" data-a="start">시작</button></div><div class="row"><button class="link" data-a="card">닫기</button><a class="link" href="/">JD Golf 홈</a></div>`;
      return;
    }
    if (quick) {
      B.innerHTML = `<h2>${R.hole + 1}번 홀 스코어만 입력</h2><div class="quick">${[-1, 0, 1, 2, 3].map((k) => `<button data-a="score" data-v="${H.par + k}"><b>${H.par + k}</b>${{ '-1': '버디', 0: '파', 1: '보기', 2: '더블', 3: '트리플' }[k]}</button>`).join('')}</div><div class="row"><button class="link" data-a="scoreN">다른 타수</button><button class="link" data-a="quick">3D 공략으로 돌아가기</button></div>`;
      return;
    }
    if (mode === 'fly') { B.innerHTML = '<h2>공을 따라가는 중</h2>'; return; }
    if (mode === 'putt') {
      B.innerHTML = `<div style="font-weight:700;color:var(--mut)">핀까지 ${D(n.d)}${U()} · ${strokes()}타 만에 온그린</div><h2>퍼트는 몇 번 했나요?</h2><div class="putts">${[1, 2, 3, 4].map((k) => `<button data-a="putt" data-v="${k}"><b>${k}</b>${K.scoreName(strokes() + k - H.par)}</button>`).join('')}</div><div class="row"><button class="link" data-a="puttN">5퍼트 이상</button><button class="link" data-a="undo">마지막 샷 취소</button></div>`;
      return;
    }
    if (mode === 'done') {
      const sh = shots(), end = allDone();
      const lieRow = (i) => `<div class="lies">${['fair', 'rough', 'woods', 'sand', 'water', 'ob', 'green'].map((l) => `<button data-a="lieSet" data-v="${l}" aria-pressed="${sh[i].l === l}">${KO[l]}</button>`).join('')}</div>`;
      B.innerHTML = `<h2>${end ? `라운드 완료 · ${sum(R.done, (x) => x.s)}타 (${sgn(pm())}) · ${sum(R.done, (x, i) => K.holePoints(HOLES[i], x))}점` : `${d.s}타 ${K.scoreName(d.s - H.par)}${lst ? `, 지난번 ${lst.s}타` : ''} · 합계 ${sgn(pm())}`}</h2>${d.putts == null ? `<p style="margin:12px 0">${d.fromApp ? '기존 입력 화면에서 넣은 타수입니다.' : '스코어만 입력해 샷 분석이 없습니다.'}</p>` : `<div class="stat"><div><b>${H.par > 3 ? (d.fir ? '성공' : '실패') : '–'}</b>FIR</div><div><b>${d.gir ? '성공' : '실패'}</b>GIR</div><div><b>${d.putts}</b>퍼트</div><div><b>${d.pen}</b>벌타</div></div><ol class="shots">${sh.map((s, i) => `<li><button data-a="lie" data-v="${i}" aria-expanded="${lieEdit === i}" aria-label="${i + 1}번째 샷 상태 고치기"><span class="n">${i + 1}</span><span>${s.c}</span><span class="n">${D(s.d)}${U()}</span><span>${KO[s.l]}${s.pen ? ` · 벌타 ${s.pen}` : ''}</span><span aria-hidden="true">✎</span></button>${lieEdit === i ? lieRow(i) : ''}</li>`).join('')}</ol>`}<div class="act" style="grid-template-columns:minmax(0,1fr) 104px"><button class="go" data-a="${end ? (real() ? 'finishR' : 'card') : 'nextH'}">${end ? (real() ? '라운드 종료' : '스코어카드') : '다음 홀'}</button><button class="sec" data-a="undo">기록 취소</button></div>`;
      return;
    }
    const k = plan.n, g = P.comp, seg = [['그린', k.green, '#8fd45f'], ['페어웨이', k.fair, 'var(--fair)'], ['러프·숲', k.rough, 'var(--rough)'], ['벙커', k.sand, 'var(--sand)'], ['물', k.water, 'var(--water)'], ['OB', k.ob, 'var(--ob)']].filter((s) => s[1] > 0.005);
    const main = real() ? (P.gps ? ['gps', '현재 위치 기록'] : ['mark', mark ? '찍을 자리를 누르세요' : '공 위치 찍기']) : ['hit', '샷 치기'];
    const second = real() ? (P.gps ? ['mark', '직접 찍기'] : ['holein', '홀인']) : ['mark', '직접 찍기'];
    B.innerHTML = `<div id="dist"><div><div class="l">핀까지</div><div class="big">${D(n.d)}<small>${U()}</small></div></div>${g ? '<div class="play"><p>대회 모드<br>거리만 표시</p></div>' : `<div class="play"><div class="l">실제로 칠 거리</div><b>${D(n.play)}</b><p>${n.el >= 0 ? '오르막 +' : '내리막 −'}${D(abs(n.el))} · ${n.wi >= 0 ? '맞바람 +' : '뒷바람 −'}${D(abs(n.wi))}</p></div>`}</div>
    ${g ? '' : `<div id="opts" style="grid-template-columns:repeat(${opts.length},minmax(0,1fr))">${opts.map((o, i) => `<button data-a="opt" data-v="${i}" aria-pressed="${o[1] === plan}"><b>${o[0]} ${o[1].club}</b><small>기대 <i>${(o[1].e + strokes()).toFixed(1)}</i>타</small><small>위험 ${round((o[1].n.water + o[1].n.ob + o[1].n.sand) * 100)}%</small></button>`).join('')}</div>`}
    <div id="club"><button data-a="club" data-v="-1" aria-label="더 긴 클럽">−</button><div><b>${plan.club}</b>${D(plan.L.d)}${U()} 치면 ${plan.left < 14 ? '핀 옆' : `${D(plan.left)}${U()} 남음`}</div><button data-a="club" data-v="1" aria-label="더 짧은 클럽">+</button></div>
    ${g ? '' : `<div id="bar" role="img" aria-label="낙구 확률">${seg.map((s) => `<i style="width:${s[1] * 100}%;background:${s[2]}"></i>`).join('')}</div><div id="prob">${seg.map((s) => `<span style="--c:${s[2]}">${s[0]} ${round(s[1] * 100)}%</span>`).join('')}</div>`}
    <div class="act"><button class="go" data-a="${main[0]}" ${main[0] === 'mark' ? `aria-pressed="${mark}"` : ''}>${main[1]}</button><button class="sec" data-a="${second[0]}" ${second[0] === 'mark' ? `aria-pressed="${mark}"` : ''} ${second[0] === 'holein' && !shots().length ? 'disabled' : ''}>${second[1]}</button><button class="sec" data-a="undo" aria-label="마지막 샷 취소" ${shots().length ? '' : 'disabled'}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5L3 10l5 5M3 10h11a6 6 0 010 12h-3"/></svg></button></div>
    <div class="row"><button class="link" data-a="tee">티박스</button><button class="link" data-a="hzk" data-v="sand">벙커·물</button><button class="link" data-a="quick">스코어만</button><button class="link" data-a="card">홀·코스</button></div>`;
  };

  const askNum = (msg, lo, hi) => { const v = Number(prompt(msg)); return Number.isInteger(v) && v >= lo && v <= hi ? v : null; };
  const act = {
    tee: () => { teem = !teem; mark = false; drawDyn(); setLabs(); ui(); go(teem ? 'tee' : mode === 'done' ? 'top' : mode === 'putt' ? 'green' : 'ball', 700); },
    teeR: () => { setTee(null); go('tee', 500); },
    teeG: () => {
      if (!navigator.geolocation) return toast('이 기기에서는 위치를 쓸 수 없습니다');
      toast('현재 위치를 확인하는 중…');
      navigator.geolocation.getCurrentPosition((p) => { if (!teem) return; const q = H.loc([p.coords.longitude, p.coords.latitude]); setTee({ x: q[0], f: q[1] }); if (p.coords.accuracy > 10) toast(`위치 오차가 약 ${round(p.coords.accuracy)}m입니다. 지도에서 맞춰 주세요`); }, () => toast('위치 권한이 필요합니다'), { enableHighAccuracy: true, timeout: 12000, maximumAge: 1500 });
    },
    opt: (v) => { plan = opts[v][1]; drawDyn(); setLabs(); ui(); go('ball', 500); },
    club: (v) => { const p = pos(), i = clamp(plan.ci + +v, 0, CTX.bag.length - 1); if (CTX.bag[i][0] === 'DR' && p.lie !== 'tee') return; plan = evalShot(p, i, plan.dir, P.comp ? 0 : K.partial(H, CTX, p, i)); plan.my = 1; drawDyn(); setLabs(); ui(); },
    hit: sim, gps,
    mark: () => { mark = !mark; ui(); if (mark) go('top', 600); },
    holein: () => { if (confirm('그린 밖에서 홀인(칩인)으로 끝낼까요?')) finish(0); },
    undo,
    putt: (v) => finish(+v),
    puttN: () => { const v = askNum('퍼트 수를 넣어 주세요 (5~9)', 5, 9); if (v) finish(v); },
    score: (v) => finish(null, +v),
    scoreN: () => { const v = askNum('이 홀 타수를 넣어 주세요 (1~15)', 1, 15); if (v) finish(null, v); },
    quick: () => { quick = !quick; ui(); },
    card: () => { card = !card; ui(); },
    hole: (v) => load(+v),
    lie: (v) => { lieEdit = lieEdit === +v ? -1 : +v; ui(); },
    lieSet: (l) => {
      const i = lieEdit; if (i < 0) return;
      R.shots[R.hole] = K.editLie(H, shots(), i, l);
      const d = R.done[R.hole];
      if (d && d.putts != null) R.done[R.hole] = { ...K.holeResult(H, shots(), d.putts), at: d.at };
      lieEdit = -1; touchHole(R.hole); drawDyn(); setLabs(); ui();
    },
    nextH: () => { keepLast(); const i = R.done.findIndex((d, j) => !d && j > R.hole); load(i < 0 ? R.done.findIndex((d) => !d) : i); },
    start: () => {
      const o = +$('c-f').value, i = +$('c-b').value;
      if (!subReady(o) || !subReady(i)) return toast('아직 3D 홀을 다 그리지 않은 코스예요');
      keepLast();
      R = newRound({ courseId: course.id, kind: 'practice', out: o, inn: i });
      saveRound(); enqueueRoundStart(); flush(); setHoles();
      history.replaceState(null, '', `/round3d?round=${R.id}`);
      load(0);
    },
    app: () => { flush().finally(() => (location.href = `/?openRound=${encodeURIComponent(R.id)}`)); },
    finishR: () => {
      if (!allDone()) return toast('18홀을 모두 입력해야 라운드를 마칠 수 있습니다');
      keepLast();
      outbox.enqueue(`finish:${R.id}`, 'POST', `/api/round3d/${R.id}/finish`, {});
      R.status = 'done'; saveRound();
      toast('라운드를 마쳤습니다. 기록을 보내는 중…');
      flush().finally(() => { location.href = outbox.count ? '/' : `/?roundResult=${encodeURIComponent(R.id)}`; });
    },
    hzk: (v) => { const was = hzm; hzm = v; if (!was) go('top', 600); ui(); },
    copy: async () => {
      const o = Object.entries(OV).filter(([, v]) => v.tee || v.hazards?.length).map(([idx, v]) => {
        const src = course.holes[idx];
        return { course: src.sub, hole: src.no, ...(v.tee ? { tee: v.tee } : {}), hazards: (v.hazards || []).map((z) => ({ type: z.k, lonlat: [z.lon, z.lat], r: round(z.a) })) };
      });
      try { await navigator.clipboard.writeText(JSON.stringify(o)); toast(o.length ? `${o.length}개 홀의 티·벙커·연못 좌표를 복사했습니다` : '아직 지정한 좌표가 없습니다'); } catch { toast('복사가 막혀 있습니다'); }
    },
  };
  $('panel').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && !anim && act[b.dataset.a]) act[b.dataset.a](b.dataset.v); });
  $('cams').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !anim) go(b.dataset.c); });
  $('badge').onclick = () => { if (!anim) { hzm = ''; teem = false; act.card(); } };

  // 설정
  $('bag').innerHTML = K.CLUBS.map((c) => `<label for="bag-${c}">${c}<input type="number" inputmode="numeric" min="20" max="320" id="bag-${c}"></label>`).join('');
  $('s-wd').innerHTML = COMP.map((c, i) => `<option value="${i}">${c}풍</option>`).join('');
  $('gear').onclick = () => {
    if (anim) return;
    ['comp', 'ghost', 'yd', 'gps'].forEach((k) => ($('s-' + k).checked = P[k]));
    $('s-ws').value = P.wind[0]; $('s-wd').value = P.wind[1];
    const cur = Object.fromEntries(CTX.bag);
    K.CLUBS.forEach((c) => ($('bag-' + c).value = cur[c] ?? ''));
    $('set').showModal();
  };
  $('s-close').onclick = () => $('set').close();
  $('set').addEventListener('close', () => {
    ['comp', 'ghost', 'yd', 'gps'].forEach((k) => (P[k] = $('s-' + k).checked));
    P.wind = [clamp(+$('s-ws').value || 0, 0, 20), +$('s-wd').value]; savePrefs();
    const dist = {}, off = [];
    K.CLUBS.forEach((c) => { const v = +$('bag-' + c).value; if (v >= 20 && v <= 320) dist[c] = round(v); else off.push(c); });
    const nb = K.makeBag({ dist, off });
    if (JSON.stringify(nb) !== JSON.stringify(CTX.bag)) {
      CTX.bag = nb; store.set('jd3d-clubbag', { dist, off, auto: false });
      outbox.enqueue('settings:bag', 'PUT', '/api/settings', { clubBag: { dist, off, auto: false } }); flush();
    }
    if (mode === 'plan') next(); else ui();
  });

  new ResizeObserver(size).observe(st);
  R.shots = R.shots.map((s) => s || []);
  size(); load(R.hole);
  const b = preset(cam); C = { t: b.t, d: b.d * 1.7, y: b.y, p: 0.5 }; go(cam, 1500);
  $('load').hidden = true;
  requestAnimationFrame(frame);
  flush();
  self.__t = { get R() { return R; }, get H() { return H; }, act, get mode() { return mode; }, get plan() { return plan; }, record, go, G, outbox };
}

start();
