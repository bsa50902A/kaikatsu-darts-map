// 快活CLUBのダーツ空席を中継する。
// 全利用者が1つの VacancyStore を共有し、同じ店舗への問い合わせを公式の更新1回につき1回までに抑える。
import { DurableObject } from 'cloudflare:workers';
import storeCodes from './store-codes.json';

// 公式の空席は10分刻みで更新され、数分遅れて出そろう。同じ回の情報なら取り直さない (app.js と同じ規則)
const round = (time) => Math.floor((time - 3 * 60 * 1000) / (10 * 60 * 1000));
const RETRY_MS = 2 * 60 * 1000; // 通信に失敗した店舗を再試行するまでの間隔
const MAX_STORES = 20;
const known = new Set(storeCodes);

// APP_PASSPHRASE が未登録の間は、合言葉なしで使える
async function passes(given, expected) {
  if (!expected) return true;
  let text;
  try { text = decodeURIComponent(given ?? ''); } catch { return false; }
  const digest = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.normalize('NFKC').trim()));
  const [a, b] = await Promise.all([digest(text), digest(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const headers = { Vary: 'Origin', 'Cache-Control': 'no-store' };
    if (origin === env.ALLOWED_ORIGIN) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (body, status = 200) => Response.json(body, { status, headers });

    if (request.method === 'OPTIONS' && headers['Access-Control-Allow-Origin']) {
      headers['Access-Control-Allow-Headers'] = 'X-Passphrase';
      headers['Access-Control-Max-Age'] = '86400';
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'GET' || url.pathname !== '/vacancy') return reply({ error: 'not found' }, 404);
    if (!env.KAIKATSU_API_KEY) return reply({ error: 'KAIKATSU_API_KEY is not set' }, 503);
    // 合言葉の総当たりを防ぐため、照合の前に回数を数える
    const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' });
    if (!success) return reply({ error: 'too many requests' }, 429);
    if (!(await passes(request.headers.get('X-Passphrase'), env.APP_PASSPHRASE))) {
      return reply({ error: 'passphrase', hint: env.APP_HINT ?? '' }, 401);
    }
    const codes = [...new Set((url.searchParams.get('stores') ?? '').split(','))].filter((c) => known.has(c));
    if (!codes.length || codes.length > MAX_STORES) return reply({ error: 'bad stores' }, 400);

    const stub = env.VACANCY.get(env.VACANCY.idFromName('all'));
    return reply({ stores: await stub.lookup(codes) });
  },
};

export class VacancyStore extends DurableObject {
  pending = new Map();

  async lookup(codes) {
    const saved = await this.ctx.storage.get(codes);
    const entries = await Promise.all(codes.map(async (code) => {
      const hit = saved.get(code);
      const now = Date.now();
      const fresh = hit && (hit.seats ? round(hit.at) === round(now) : now - hit.at < RETRY_MS);
      return [code, fresh ? hit : await this.refresh(code)];
    }));
    return Object.fromEntries(entries);
  }

  // 同時に来た同じ店舗の問い合わせは1回にまとめる
  refresh(code) {
    if (!this.pending.has(code)) {
      this.pending.set(code, this.load(code).finally(() => this.pending.delete(code)));
    }
    return this.pending.get(code);
  }

  async load(code) {
    let seats = null;
    try {
      const res = await fetch(`${this.env.KAIKATSU_API_URL}?store_cd=${code}`, {
        headers: { 'x-api-key': this.env.KAIKATSU_API_KEY },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      // status が 0 以外なら、公式側にその店舗の空席情報がない。空の一覧として次の更新まで覚えておく
      seats = data.status !== 0 ? [] : Object.values(data.seat_type ?? {})
        .filter((s) => s.seat_name?.includes('ダーツ'))
        .map((s) => ({ name: s.seat_name, status: s.seat_status }));
    } catch (e) {
      console.error(`${code}: ${e.message}`);
    }
    const entry = { at: Date.now(), seats };
    await this.ctx.storage.put(code, entry);
    return entry;
  }
}
