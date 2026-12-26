// JD Golf 3D 라운드 - 데이터 모듈. 기기에 먼저 저장하고(신호가 끊겨도 남는다), 서버로는 저장 대기열로 보낸다.
// 대기열은 같은 키(예: 같은 홀)를 하나로 합치고, 서버 쓰기는 여러 번 보내도 결과가 같으므로 연결되면 그냥 다시 보낸다.

export const API_BASE = 'https://jd-golf-hub-backend.jaedong-jung.workers.dev';
export const APP_ORIGIN = 'https://golf.lifedeck.dev';

const safeStorage = () => {
  try { return globalThis.localStorage; } catch { return null; }
};

export function jsonStore(storage = safeStorage()) {
  return {
    get(k, fb = null) {
      try { const v = storage?.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; }
    },
    set(k, v) {
      try { storage?.setItem(k, JSON.stringify(v)); return true; } catch { return false; }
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
