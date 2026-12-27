// 3D 라운드 계산·저장 테스트 (요구사항 "반드시 넣을 자동 테스트")
// 실행: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as K from '../round3d/calc.js';
import { createOutbox, chooseEngine, APP_ORIGIN, planCleanup, jsonStore } from '../round3d/data.js';

const data = JSON.parse(readFileSync(new URL('./fixtures/yptpc.json', import.meta.url), 'utf8'));
const course = K.makeCourse(data);
const ctx = (o = {}) => ({ comp: false, wind: [0, 0], bag: K.makeBag(null), ...o });
const hole = (idx, tee = null, hz = []) => K.buildGrid(K.buildHole(course, idx, (idx % 9) + 1, tee, hz));
const par = (p) => course.holes.findIndex((h) => h.par === p);

test('좌표 변환: 위경도 ↔ 미터를 오가도 0.1m 이내', () => {
  for (const idx of [0, 4, 13, 26]) {
    const H = K.buildHole(course, idx, 1);
    for (const [x, f] of [[0, 0], [35, 120], [-80, 260], [140, -50]]) {
      const [lon, lat] = H.ll(x, f), [x2, f2] = H.loc([lon, lat]);
      assert.ok(Math.hypot(x - x2, f - f2) < 0.1, `${idx}: ${x},${f} → ${x2},${f2}`);
    }
  }
});

test('티 이동: 옮겼다 되돌려도 벙커와 샷의 실제 위치가 같다', () => {
  const idx = par(4), H0 = hole(idx);
  const bunker = K.hazardToLL(H0, { k: 'sand', x: 12, f: 230, a: 7, b: 8, s: 1 });
  let shots = [K.makeShot(H0, [], 8, 215, 'DR')];
  const before = shots.map((s) => [s.lon, s.lat, s.rlon, s.rlat]);
  const tee = H0.ll(-6, 25);
  const H1 = hole(idx, tee, [bunker]);
  assert.notEqual(Math.round(H1.L), Math.round(H0.L), '티를 옮기면 홀 길이가 바뀐다');
  const moved = K.localizeShots(H1, shots);
  const H2 = hole(idx, null, [bunker]);
  const back = K.localizeShots(H2, moved);
  back.forEach((s, i) => {
    const [x, f] = H0.loc([before[i][0], before[i][1]]);
    assert.ok(Math.hypot(s.x - x, s.f - f) < 0.1);
  });
  // 벙커: 미터 좌표는 바뀌어도 위경도로 다시 계산하면 같은 자리
  const b1 = H1.hz[0], [lon1, lat1] = H1.ll(b1.x, b1.f);
  assert.ok(Math.abs(lon1 - bunker.lon) < 1e-6 && Math.abs(lat1 - bunker.lat) < 1e-6);
  // 그린까지의 실제 거리도 같다
  const dg = (H, s) => Math.hypot(H.px - s.x, H.pf - s.f);
  assert.ok(Math.abs(dg(H1, moved[0]) - dg(H0, K.localizeShots(H0, shots)[0])) < 0.2);
});

test('벌타: 파4 티샷 OB 뒤 다음 샷은 4타째, 물에 빠지면 벌타 1개', () => {
  const H = hole(par(4));
  // 이 홀의 OB 자리(옆 홀 페어웨이 근처는 러프로 본다)를 찾는다
  const obAt = (f) => [130, -130, 100, -100, 75, -75, 60, -60].find((x) => K.lieAt(H, x, f) === 'ob');
  const ob = K.makeShot(H, [], obAt(200), 200, 'DR');
  assert.equal(ob.l, 'ob');
  assert.equal(ob.pen, 2);
  assert.equal(K.strokesOf([ob]) + 1, 4, '다음 샷은 4타째');
  // 두 번째 샷 OB는 제자리에서 벌타 1개
  const fair = K.makeShot(H, [], 0, 200, 'DR');
  const ob2 = K.makeShot(H, [fair], obAt(300), 300, 'I7');
  assert.equal(ob2.pen, 1);
  assert.ok(Math.hypot(ob2.rx - fair.rx, ob2.rf - fair.rf) < 0.01, '같은 자리에서 다시 친다');
  // 연못에 빠지면 벌타 1개, 물 밖으로 물러난다
  const pond = { k: 'water', lon: 0, lat: 0, a: 16, b: 18, s: 0 };
  const [lon, lat] = H.ll(0, 150); pond.lon = lon; pond.lat = lat;
  const Hw = hole(H.idx, null, [pond]);
  const w = K.makeShot(Hw, [], 0, 150, 'DR');
  assert.equal(w.l, 'water');
  assert.equal(w.pen, 1);
  assert.notEqual(K.lieAt(Hw, w.rx, w.rf), 'water');
});

test('온그린 판정: 파4에서 2타 이내에 그린에 오르면 GIR 성공', () => {
  const H = hole(par(4));
  const s1 = K.makeShot(H, [], 0, 220, 'DR');
  const s2 = K.makeShot(H, [s1], H.px, H.pf, 'I8');
  assert.equal(s2.rl, 'green');
  const r = K.holeResult(H, [s1, s2], 2);
  assert.equal(r.s, 4); assert.equal(r.gir, true); assert.equal(r.putts, 2); assert.equal(r.pen, 0);
  // 3타 만에 오르면 실패
  const s2b = K.makeShot(H, [s1], 0, H.pf - 40, 'I8');
  const s3 = K.makeShot(H, [s1, s2b], H.px, H.pf, 'P');
  assert.equal(K.holeResult(H, [s1, s2b, s3], 1).gir, false);
});

test('확률: 모든 상태의 합이 100%', () => {
  for (const idx of [0, 3, 4, 20]) {
    const H = hole(idx), c = ctx({ wind: [5, 3] });
    const { opts } = K.think(H, c, { x: 0, f: 0, lie: 'tee' }, true);
    assert.ok(opts.length >= 1);
    for (const [, o] of opts) {
      const total = Object.values(o.n).reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(total - 1) < 1e-9, `${idx}: ${total}`);
    }
  }
});

test('대회 모드: 보정값과 추천이 없다', () => {
  const H = hole(par(4)), c = ctx({ comp: true, wind: [8, 2] }), p = { x: 0, f: 0, lie: 'tee' };
  const n = K.need(H, c, p);
  assert.equal(n.el, 0); assert.equal(n.wi, 0); assert.equal(n.play, n.d);
  const r = K.think(H, c, p, true);
  assert.deepEqual(r.opts, []);
  assert.equal(r.plan.L.d, r.plan.carry, '바람·고저 없이 클럽 거리 그대로');
});

test('추천: 같은 안은 합치고 안마다 클럽·기대 타수·위험이 있다', () => {
  const H = hole(par(5)), r = K.think(H, ctx(), { x: 0, f: 0, lie: 'tee' }, true);
  const keys = r.opts.map((o) => `${o[1].ci}:${o[1].dir.toFixed(3)}`);
  assert.equal(new Set(keys).size, keys.length);
  r.opts.forEach(([, o]) => { assert.ok(o.club); assert.ok(o.e > 2); assert.ok(o.n.water + o.n.ob + o.n.sand >= 0); });
});

test('샷 상태 수정 후 값이 다시 계산된다', () => {
  const H = hole(par(4));
  const s1 = K.makeShot(H, [], 0, 220, 'DR'), s2 = K.makeShot(H, [s1], H.px, H.pf, 'I8');
  let shots = [s1, s2];
  assert.equal(K.holeResult(H, shots, 2).fir, true);
  shots = K.editLie(H, shots, 0, 'rough');
  assert.equal(K.holeResult(H, shots, 2).fir, false);
  shots = K.editLie(H, shots, 0, 'ob');
  const r = K.holeResult(H, shots, 2);
  assert.equal(r.pen, 2); assert.equal(r.s, 6);
});

test('기존 기록으로 보낼 값: 결과만 수준', () => {
  const H = hole(par(4));
  const s1 = K.makeShot(H, [], 30, 220, 'DR'), s2 = K.makeShot(H, [s1], H.px, H.pf, 'I8');
  const d = K.holeResult(H, [s1, s2], 2), kv = K.kvPatch(H, [s1, s2], d, '2026-12-27T01:00:00Z');
  assert.equal(kv.score, 4); assert.equal(kv.putts, 2); assert.equal(kv.shots, 2); assert.equal(kv.greenHit, true);
  assert.equal(kv.teeShot === 'fairway', s1.l === 'fair');
  assert.equal(K.kvPatch(H, [], K.scoreOnly(5), null).putts, null);
});

test('재전송: 같은 홀을 세 번 보내도 기록은 하나', async () => {
  const mem = new Map(), store = { get: (k, fb) => (mem.has(k) ? JSON.parse(mem.get(k)) : fb), set: (k, v) => mem.set(k, JSON.stringify(v)) };
  const server = new Map();
  let online = false, calls = 0;
  const fetchImpl = async (url, opt) => { calls++; if (!online) throw new TypeError('offline'); server.set(url, opt.body); return { ok: true, status: 200 }; };
  const ob = createOutbox({ store, fetchImpl, base: 'https://x' });
  for (const s of [5, 5, 6]) ob.enqueue('hole:r1:3', 'PUT', '/api/round3d/r1/holes/3', { done: { s } });
  ob.enqueue('hole:r1:4', 'PUT', '/api/round3d/r1/holes/4', { done: { s: 4 } });
  assert.equal(ob.count, 2);
  await ob.flush();
  assert.equal(ob.count, 2, '연결이 없으면 남아 있다');
  // 앱을 껐다 켜도 남는다
  const ob2 = createOutbox({ store, fetchImpl, base: 'https://x' });
  assert.equal(ob2.count, 2);
  online = true;
  await ob2.flush();
  assert.equal(ob2.count, 0);
  assert.equal(server.size, 2);
  assert.equal(JSON.parse(server.get('https://x/api/round3d/r1/holes/3')).done.s, 6, '마지막 값');
  assert.ok(calls >= 3);
});

test('지도 실패: 키 없음·키 거부·연결 실패·시간 초과는 그래픽 지도', () => {
  const ok = { want: true, protocol: 'https:', origin: APP_ORIGIN, key: 'k', vwLoaded: true };
  assert.equal(chooseEngine({ ...ok, key: '' }).engine, 'three');
  assert.equal(chooseEngine({ ...ok, vwLoaded: false }).reason, 'rejected');
  assert.equal(chooseEngine({ ...ok, vwLoaded: false, netFailed: true }).reason, 'net');
  assert.equal(chooseEngine({ ...ok, timedOut: true }).engine, 'three');
  assert.equal(chooseEngine({ ...ok, startError: true }).engine, 'three');
  assert.equal(chooseEngine({ ...ok, origin: 'https://jd-golf-hub.jaedong-jung.workers.dev' }).engine, 'three');
  assert.equal(chooseEngine({ ...ok, viewerReady: true }).engine, 'vworld');
});

test('직접 그리는 중인 코스: 홀이 빠져 있어도 있는 홀은 idx 자리 그대로 만들어진다', () => {
  // 둘째 코스(idx 9~17)만 있고 나머지는 아직 안 그린 상태
  const part = { ...data, holes: data.holes.filter((h) => h.idx >= 9 && h.idx < 18) };
  const c = K.makeCourse(part);
  assert.equal(c.holes[0], undefined);
  assert.equal(c.holes[9].idx, 9);
  const H = K.buildGrid(K.buildHole(c, 12, 4));
  assert.equal(H.par, data.holes[12].par);
  assert.equal(K.lieAt(H, H.px, H.pf), 'green');
  assert.ok(H.oth.every((o) => o && o.l.length), '다른 홀 목록에 빈 자리가 없다');
});

test('기기 정리: 서버에 있는 끝난 라운드·오래 안 연 코스만 지우고, 지금 라운드·안 보낸 기록은 지킨다', () => {
  const now = Date.parse('2026-12-27T00:00:00Z'), day = 86400000, iso = (d) => new Date(now - d * day).toISOString();
  const db = { 'jd3d-used': {} };
  for (let i = 0; i < 14; i++) db[`jd3d-round-r${i}`] = { courseId: `c${i}`, updatedAt: iso(i) }; // r0이 가장 최근
  db['jd3d-round-old'] = { courseId: 'cOld', updatedAt: iso(40) };
  db['jd3d-round-cur'] = { courseId: 'cCur', updatedAt: iso(90) };
  db['jd3d-round-unsent'] = { courseId: 'cUnsent', updatedAt: iso(100) };
  for (let i = 0; i < 20; i++) { db[`jd3d-course-x${i}`] = {}; db['jd3d-used'][`x${i}`] = now - i * day; }
  for (const c of ['c0', 'c13', 'cCur', 'cUnsent', 'cOld']) db['jd3d-course-' + c] = {};
  db['jd3d-ov-x19'] = {}; db['jd3d-ov-x18'] = {}; db['jd3d-last-x19'] = {};
  const keys = Object.keys(db), get = (k) => db[k];
  const del = new Set(planCleanup(keys, get, { now, current: 'cur', pending: ['hole:unsent:3', 'ov:x18:2'] }));
  // 라운드: 최근 10개(r0~r9) 남김, r10~r13·30일 넘은 old 지움, 지금 라운드와 안 보낸 라운드는 오래돼도 남김
  for (let i = 0; i < 10; i++) assert.ok(!del.has(`jd3d-round-r${i}`));
  for (let i = 10; i < 14; i++) assert.ok(del.has(`jd3d-round-r${i}`));
  assert.ok(del.has('jd3d-round-old'));
  assert.ok(!del.has('jd3d-round-cur') && !del.has('jd3d-round-unsent'));
  // 코스: 남은 라운드의 코스는 남기고, 나머지는 최근 8개만
  for (const c of ['c0', 'cCur', 'cUnsent']) assert.ok(!del.has('jd3d-course-' + c));
  assert.ok(del.has('jd3d-course-c13') && del.has('jd3d-course-cOld'));
  for (let i = 0; i < 8; i++) assert.ok(!del.has(`jd3d-course-x${i}`));
  for (let i = 8; i < 20; i++) assert.ok(del.has(`jd3d-course-x${i}`));
  // 보정값: 서버에 보낸 것만 코스와 같이 지움, 지난 기록 경로(기기에만 있음)는 안 지움
  assert.ok(del.has('jd3d-ov-x19') && !del.has('jd3d-ov-x18') && !del.has('jd3d-last-x19'));
  // 꽉 찬 경우: 지켜야 할 것만 남김
  const full = new Set(planCleanup(keys, get, { now, current: 'cur', pending: ['hole:unsent:3'], full: true }));
  assert.ok(full.has('jd3d-round-r0') && full.has('jd3d-course-x0'));
  assert.ok(!full.has('jd3d-round-cur') && !full.has('jd3d-round-unsent') && !full.has('jd3d-course-cCur') && !full.has('jd3d-course-cUnsent'));
});

test('기기 정리: 저장공간이 꽉 차 쓰기가 실패하면 정리 후 한 번 더 쓴다', () => {
  let room = false, cleaned = 0;
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { if (!room) throw new Error('QuotaExceededError'); mem.set(k, v); }, removeItem: (k) => mem.delete(k) };
  const st = jsonStore(storage, { onFull: () => { cleaned++; room = true; } });
  assert.equal(st.set('a', { x: 1 }), true);
  assert.equal(cleaned, 1);
  assert.deepEqual(st.get('a'), { x: 1 });
});
