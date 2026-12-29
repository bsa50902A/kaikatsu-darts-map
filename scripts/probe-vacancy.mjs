// 快活CLUB公式空席APIの接続確認用。
// APIキーは公式公開JavaScriptから毎回取得し、ログやファイルには出力しない。
const BASE = 'https://www.kaikatsu.jp';
const API_BASE = 'https://jx5rl6ilkg.execute-api.ap-northeast-1.amazonaws.com/prd/empty_seat';
const STORE_CODE = process.env.STORE_CODE || '20823';

async function getText(url, headers = {}) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; KaikatsuDartsMap/1.0)',
      'Accept-Language': 'ja,en-US;q=0.8,en;q=0.6',
      ...headers,
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.text();
}

const js = await getText(`${BASE}/common/js/shop_vacancy.js`, {
  Referer: `${BASE}/shop/detail/vacancy.html?store_code=${STORE_CODE}`,
});
const keyMatch = js.match(/prod_api_key\s*=\s*['"]([^'"]+)['"]/);
if (!keyMatch) throw new Error('公式JS内にprod_api_keyが見つかりません');
const declaration = js.match(/\b(var|let|const)\s+prod_api_key\s*=/);
console.log('Official JS key declaration:', declaration?.[1] || 'implicit global');
const keyAt = js.indexOf('prod_api_key');
console.log('Official JS assignment context:', js.slice(Math.max(0, keyAt - 100), keyAt + 100).replace(keyMatch[1], '[REDACTED]'));

const endpoint = new URL(API_BASE);
endpoint.searchParams.set('store_cd', STORE_CODE);
const preflight = await fetch(endpoint.toString(), {
  method: 'OPTIONS',
  headers: {
    Origin: 'https://bsa50902a.github.io',
    'Access-Control-Request-Method': 'GET',
    'Access-Control-Request-Headers': 'x-api-key',
  },
});
console.log('CORS preflight:', JSON.stringify({
  status: preflight.status,
  allowOrigin: preflight.headers.get('access-control-allow-origin'),
  allowMethods: preflight.headers.get('access-control-allow-methods'),
  allowHeaders: preflight.headers.get('access-control-allow-headers'),
}));

const apiResponse = await fetch(endpoint.toString(), {
  headers: {
    'User-Agent': 'Mozilla/5.0 (compatible; KaikatsuDartsMap/1.0)',
    Origin: 'https://bsa50902a.github.io',
    Referer: `${BASE}/shop/detail/vacancy.html?store_code=${STORE_CODE}`,
    'x-api-key': keyMatch[1],
    Accept: 'application/json, text/plain, */*',
  },
  signal: AbortSignal.timeout(20000),
});
if (!apiResponse.ok) throw new Error(`HTTP ${apiResponse.status} from API`);
console.log('API CORS allow-origin:', apiResponse.headers.get('access-control-allow-origin'));
const responseText = await apiResponse.text();

let data;
try {
  data = JSON.parse(responseText);
} catch {
  throw new Error('空席APIの応答がJSONではありません: ' + responseText.slice(0, 300));
}

console.log(JSON.stringify({
  storeCode: data.store_cd ?? STORE_CODE,
  apiStatus: data.status,
  message: data.message ?? '',
  seatTypes: Array.isArray(data.seat_type) ? data.seat_type.map((seat) => ({
    name: seat.seat_name,
    status: seat.seat_status,
    categoryId: seat.category_id,
    statusNo: seat.status_no,
  })) : null,
}, null, 2));

if (data.status !== 0 && data.status !== '0') {
  throw new Error(`空席APIが正常ステータスを返しませんでした: ${data.status}`);
}
if (!Array.isArray(data.seat_type)) {
  throw new Error('応答にseat_type配列がありません');
}
