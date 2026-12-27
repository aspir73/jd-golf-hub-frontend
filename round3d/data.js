// JD Golf 3D 라운드 - 데이터 모듈. 기기에 먼저 저장하고(신호가 끊겨도 남는다), 서버로는 저장 대기열로 보낸다.
// 대기열은 같은 키(예: 같은 홀)를 하나로 합치고, 서버 쓰기는 여러 번 보내도 결과가 같으므로 연결되면 그냥 다시 보낸다.

export const API_BASE = 'https://jd-golf-hub-backend.jaedong-jung.workers.dev';
export const APP_ORIGIN = 'https://golf.lifedeck.dev';

const safeStorage = () => {
  try { return globalThis.localStorage; } catch { return null; }
};

/** onFull: 저장공간이 꽉 차 쓰기가 실패하면 한 번 불러 자리를 비운 뒤 다시 써 본다 */
export function jsonStore(storage = safeStorage(), { onFull } = {}) {
  return {
    get(k, fb = null) {
      try { const v = storage?.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; }
    },
    set(k, v) {
      const s = JSON.stringify(v);
      try { storage?.setItem(k, s); return true; } catch { /* 아래에서 정리 후 한 번 더 */ }
      if (!onFull) return false;
      try { onFull(); storage?.setItem(k, s); return true; } catch { return false; }
    },
    del(k) { try { storage?.removeItem(k); } catch { /* 무시 */ } },
  };
}

/** 저장 대기열. enqueue(key, method, path, body) - 같은 key는 마지막 내용 하나만 남는다(자리는 유지). */
export function createOutbox({ store = jsonStore(), fetchImpl = (...a) => fetch(...a), base = API_BASE, key = 'jd3d-outbox', onChange } = {}) {
  let items = store.get(key, []);
  if (!Array.isArray(items)) items = [];
  let busy = false;
  const persist = () => { store.set(key, items); onChange && onChange(items.length); };
  const failKey = key + '-failed';
  return {
    get count() { return items.length; },
    /** 아직 서버로 못 보낸 것 + 서버가 거절해 기기에만 있는 것의 키(기기 정리에서 지키는 기준) */
    pendingKeys() { return [...items.map((x) => x.k), ...(store.get(failKey, []) || []).map((x) => x.k)]; },
    has(prefix) { return items.some((x) => x.k.startsWith(prefix)); },
    enqueue(k, method, path, body) {
      const it = { k, method, path, body, t: Date.now() };
      const i = items.findIndex((x) => x.k === k);
      if (i >= 0) items[i] = it; else items.push(it);
      persist();
    },
    /** 앞에서부터 보낸다. 연결 실패·서버 오류(5xx·408·429)면 멈추고 다음 기회에 다시 보낸다. */
    async flush() {
      if (busy) return { sent: 0, left: items.length };
      busy = true;
      let sent = 0;
      try {
        while (items.length) {
          const it = items[0];
          let res;
          try {
            res = await fetchImpl(base + it.path, { method: it.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it.body) });
          } catch { break; }
          if (!res.ok && (res.status >= 500 || res.status === 408 || res.status === 429)) break;
          if (!res.ok) {
            // 요청 자체가 잘못된 경우: 다시 보내도 같으니 따로 보관만 하고 넘어간다(기록은 기기에 그대로 있다)
            const failed = store.get(failKey, []);
            failed.push({ ...it, status: res.status });
            store.set(failKey, failed.slice(-30));
          }
          const j = items.indexOf(it); // 보내는 동안 같은 키가 새 내용으로 바뀌었으면 새 내용은 남긴다
          if (j >= 0) items.splice(j, 1);
          sent++;
          persist();
        }
      } finally { busy = false; }
      return { sent, left: items.length };
    },
  };
}

export async function apiGet(path, { fetchImpl = (...a) => fetch(...a), base = API_BASE, timeout = 12000 } = {}) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl && setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetchImpl(base + path, ctl ? { signal: ctl.signal } : {});
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
    return body;
  } finally { if (t) clearTimeout(t); }
}

/** 코스 데이터: 서버 → 실패하면 기기에 받아 둔 것 */
export async function loadCourse(id, store = jsonStore()) {
  const ck = 'jd3d-course-' + id;
  store.set(USED_KEY, { ...(store.get(USED_KEY, {}) || {}), [id]: Date.now() }); // 기기 정리: 최근에 연 코스부터 남긴다
  try {
    const data = await apiGet('/api/course3d/' + encodeURIComponent(id));
    store.set(ck, data);
    return { data, offline: false };
  } catch (e) {
    const cached = store.get(ck);
    if (cached) return { data: cached, offline: true };
    throw e;
  }
}

/* ================= 기기 저장공간 정리 =================
 * 폰 localStorage(사이트당 약 5MB, JD Golf 본 화면과 같이 씀)에 3D 코스 데이터와 끝난 라운드가 계속 쌓이지 않게 한다.
 * 지우는 것은 모두 서버에 있는 것뿐이다: 라운드는 다시 열면 서버에서 복원(roundFromServer), 코스 데이터·보정값은 다시 받는다.
 * 지키는 것: 지금 라운드, 서버로 아직 못 보낸(또는 서버가 거절한) 기록이 있는 라운드·보정값, 지난 기록 경로(jd3d-last-, 기기에만 있음).
 */
const USED_KEY = 'jd3d-used';
const DAY = 86400000;

/**
 * 지울 키 목록을 정한다 - 순수 함수(테스트용).
 * keys: 저장된 키 전체, get(key): 값 읽기, current: 지금 라운드 id, pending: 저장 대기열·실패 목록의 키('hole:<라운드>:3', 'ov:<코스>:5' …)
 * full: 저장공간이 꽉 찬 경우 - 지켜야 할 것만 남기고 다 지운다
 */
export function planCleanup(keys, get, { now = Date.now(), current = '', pending = [], keepRounds = 10, roundDays = 30, keepCourses = 8, full = false } = {}) {
  const busyRound = new Set(pending.filter((k) => !k.startsWith('ov:')).map((k) => k.split(':')[1]));
  const busyCourse = new Set(pending.filter((k) => k.startsWith('ov:')).map((k) => k.split(':')[1]));
  const del = [];

  const rounds = keys.filter((k) => k.startsWith('jd3d-round-')).map((k) => {
    const id = k.slice('jd3d-round-'.length), r = get(k) || {};
    return { k, id, course: r.courseId, t: Date.parse(r.updatedAt || r.createdAt || '') || 0, keep: id === current || busyRound.has(id) };
  }).sort((a, b) => b.t - a.t);
  let n = 0;
  const keptCourses = new Set();
  for (const r of rounds) {
    if (r.keep || (!full && n < keepRounds && now - r.t < roundDays * DAY)) { if (!r.keep) n++; keptCourses.add(r.course); continue; }
    del.push(r.k);
  }

  const used = get(USED_KEY) || {};
  const courses = keys.filter((k) => k.startsWith('jd3d-course-')).map((k) => k.slice('jd3d-course-'.length))
    .sort((a, b) => (used[b] || 0) - (used[a] || 0));
  let m = 0;
  for (const c of courses) {
    // 남은 라운드의 코스는 신호가 없을 때도 이어 칠 수 있게 남긴다
    if (keptCourses.has(c) || (!full && m++ < keepCourses)) continue;
    del.push('jd3d-course-' + c);
    if (!busyCourse.has(c) && keys.includes('jd3d-ov-' + c)) del.push('jd3d-ov-' + c);
  }
  return del;
}

/** 실제로 지운다. 지운 키 개수와 대략의 크기(글자 수)를 돌려준다 */
export function cleanupStorage(opts = {}, storage = safeStorage()) {
  if (!storage) return { removed: 0, chars: 0 };
  const keys = [];
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith('jd3d-')) keys.push(k); }
  const get = (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } };
  const del = planCleanup(keys, get, opts);
  let chars = 0;
  for (const k of del) { chars += (storage.getItem(k) || '').length; storage.removeItem(k); }
  if (del.length) {
    const used = get(USED_KEY) || {};
    for (const k of del) if (k.startsWith('jd3d-course-')) delete used[k.slice('jd3d-course-'.length)];
    try { storage.setItem(USED_KEY, JSON.stringify(used)); } catch { /* 무시 */ }
  }
  return { removed: del.length, chars };
}

export async function loadClubBag(store = jsonStore()) {
  try {
    const s = await apiGet('/api/settings');
    const bag = s.settings?.clubBag ?? s.clubBag ?? null;
    store.set('jd3d-clubbag', bag);
    return bag;
  } catch { return store.get('jd3d-clubbag'); }
}

export const uuid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID()
  : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));

/** 실사 지도(브이월드)를 쓸지 정한다 - 순수 함수(테스트용). 실패하면 언제나 그래픽 지도. */
export function chooseEngine({ want, protocol, origin, hostname = '', key, vwLoaded, netFailed, viewerReady, timedOut, startError }) {
  if (!want) return { engine: 'three' };
  if (protocol === 'file:') return { engine: 'three', reason: 'file' };
  if (origin === 'null' || /claude/.test(hostname)) return { engine: 'three', reason: 'preview' };
  if (origin !== APP_ORIGIN) return { engine: 'three', reason: 'origin' };
  if (!key) return { engine: 'three', reason: 'nokey' };
  if (!vwLoaded) return { engine: 'three', reason: netFailed ? 'net' : 'rejected' };
  if (startError) return { engine: 'three', reason: 'start' };
  if (timedOut) return { engine: 'three', reason: 'timeout' };
  return { engine: viewerReady ? 'vworld' : 'wait' };
}

export const ENGINE_REASON = {
  file: ['파일을 직접 여셨습니다', '브이월드는 등록한 인터넷 주소에서만 지도를 보내 줍니다.'],
  preview: ['미리보기 화면에서 여셨습니다', '이 화면은 외부 지도를 막습니다.'],
  origin: ['실사 지도는 golf.lifedeck.dev에서만 열립니다', '브이월드 인증키가 https://golf.lifedeck.dev 주소로 등록돼 있습니다.'],
  nokey: ['브이월드 인증키를 받지 못했습니다', '인터넷에 연결된 상태에서 다시 열면 실사 지도로 바뀝니다.'],
  net: ['브이월드 서버에 연결하지 못했습니다', '광고 차단, 회사망, 해외 접속(VPN)이 켜져 있으면 끄고 다시 열어 주세요.'],
  rejected: ['브이월드가 인증키를 받아들이지 않았습니다', '브이월드 인증키 관리에서 서비스 주소와 "3D 지도(WebGL)" 활용 API를 확인하세요.'],
  start: ['브이월드 지도를 시작하지 못했습니다', '아래 진단 내용을 복사해 알려 주세요.'],
  timeout: ['지도 엔진이 45초 안에 준비되지 않았습니다', '신호가 약하면 그래픽 지도로 계속 치세요.'],
};
