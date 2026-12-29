// 公式サイトの店舗データから stores.js を作り直す。
// 使い方: node scripts/update-stores.mjs [shop.js shop.xml]  (引数を省くと公式サイトから取得)
import { readFile, writeFile } from 'node:fs/promises';

const BASE = 'https://www.kaikatsu.jp/shop/data/';
const load = async (path, name) => {
  if (path) return readFile(path, 'utf8');
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.text();
};
const [js, xml] = await Promise.all([
  load(process.argv[2], 'shop.js'),
  load(process.argv[3], 'shop.xml'),
]);

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&').replace(/<br\s*\/?>/gi, ' ').trim();
// 一部の座標に「, 139.6」のような余分な文字があるため、数値だけを拾う
const num = (s) => Number(s?.match(/-?\d+(\.\d+)?/)?.[0] ?? NaN);

const positions = new Map();
for (const [, e] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
  const code = e.match(/<page>[^<]*?(\d+)\.html/)?.[1];
  const lat = num(e.match(/lat="([^"]*)"/)?.[1]);
  const lng = num(e.match(/lng="([^"]*)"/)?.[1]);
  if (code && lat > 20 && lat < 46 && lng > 122 && lng < 154) positions.set(code, [lat, lng]);
}

const stores = new Map();
const missing = [];
for (const block of js.split(/(?="store_code"\s*:)/).slice(1)) {
  const str = (k) => decode(block.match(new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`))?.[1] ?? '');
  const list = (k) => [...(block.match(new RegExp(`"${k}"\\s*:\\s*\\[([^\\]]*)\\]`))?.[1] ?? '')
    .matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (!list('biz').includes('KC')) continue; // KC = 快活CLUB
  const code = str('store_code');
  const pos = positions.get(code);
  if (!pos) { missing.push(`${code} ${str('store_name')}`); continue; }
  stores.set(code, {
    code, name: str('store_name'), address: str('address'), tel: str('tel'),
    lat: pos[0], lng: pos[1], darts: list('darts'),
    open: str('publish_start'), close: str('publish_end'),
  });
}
if (stores.size < 100) throw new Error(`店舗数が少なすぎます (${stores.size})。公式データの形式が変わった可能性があります。`);

const out = { updated: new Date().toISOString().slice(0, 10), stores: [...stores.values()] };
await writeFile(new URL('../stores.js', import.meta.url), `window.STORE_DATA = ${JSON.stringify(out)};\n`);
// 中継サーバーが問い合わせてよい店舗 (ダーツのある店舗だけ)
await writeFile(new URL('../worker/src/store-codes.json', import.meta.url),
  `${JSON.stringify(out.stores.filter((s) => s.darts.length).map((s) => s.code))}\n`);
console.log(`${stores.size}店舗 (ダーツあり ${out.stores.filter((s) => s.darts.length).length}) / 座標なしで除外 ${missing.length}`);
if (missing.length) console.log(missing.join('\n'));
