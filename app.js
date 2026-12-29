(() => {
  const LIMIT = 20;
  const { stores, updated } = window.STORE_DATA;
  const $ = (id) => document.getElementById(id);
  $('updated').textContent = updated;

  const map = L.map('map').setView([35.681, 139.767], 12);
  L.maplibreGL({
    style: window.BASEMAP_STYLE,
    attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  const pins = L.layerGroup().addTo(map);
  let centerMark; // 「地図の中心から探す」で使った地点
  let me = null; // 現在地 { latlng, dot, circle }
  let watching = false;
  let wantSearch = false;
  let origin = null;
  let originLabel = '';
  const vacancyStatuses = new Map();
  const vacancyInFlight = new Set();
  const VACANCY_CACHE_MS = 10 * 60 * 1000;
  const VACANCY_ERROR_RETRY_MS = 60 * 1000;
  const VACANCY_API = 'https://jx5rl6ilkg.execute-api.ap-northeast-1.amazonaws.com/prd/empty_seat';
  const VACANCY_JS = 'https://www.kaikatsu.jp/common/js/shop_vacancy.js';
  let vacancyApiKeyPromise;
  let lastVacancyError = '';

  // 成功した結果だけを端末内に保存し、ページ再読込時も10分間は再利用する。
  try {
    const saved = JSON.parse(localStorage.getItem('kaikatsu-darts-vacancy-cache') || '{}');
    for (const [code, item] of Object.entries(saved)) {
      if (['available', 'full'].includes(item.status) &&
          Number.isFinite(item.updatedAt) && Date.now() - item.updatedAt < VACANCY_CACHE_MS) {
        vacancyStatuses.set(code, item);
      }
    }
  } catch { /* localStorageが使えない環境ではメモリ内キャッシュのみ */ }

  function saveVacancyCache() {
    try {
      const saved = Object.fromEntries([...vacancyStatuses].filter(([, item]) =>
        ['available', 'full'].includes(item.status) && Date.now() - item.updatedAt < VACANCY_CACHE_MS));
      localStorage.setItem('kaikatsu-darts-vacancy-cache', JSON.stringify(saved));
    } catch { /* 保存できなくても空席取得は継続 */ }
  }

  function loadVacancyApiKey() {
    if (vacancyApiKeyPromise) return vacancyApiKeyPromise;
    vacancyApiKeyPromise = new Promise((resolve, reject) => {
      // 公式公開JSを通常のscriptとして読み込む。APIキー自体は保存・表示しない。
      const script = document.createElement('script');
      script.src = VACANCY_JS;
      script.async = true;
      script.onload = () => {
        // 公式JSがトップレベルの let/const でキーを宣言している場合、
        // window.xxx では参照できないため、同じページの通常scriptから識別子を確認する。
        try {
          const capture = document.createElement('script');
          capture.textContent = "window.__kaikatsuVacancyKey = (typeof prod_api_key !== 'undefined' ? prod_api_key : window.prod_api_key) || null;";
          document.head.append(capture);
          capture.remove();
        } catch { /* 下の待機処理で通常のwindow公開も確認する */ }
        const startedAt = Date.now();
        const checkKey = () => {
          const key = window.__kaikatsuVacancyKey || window.prod_api_key;
          if (typeof key === 'string' && key.length) resolve(key);
          else if (Date.now() - startedAt > 3000) reject(new Error('公式JSは読み込めましたが、APIキー変数を参照できませんでした'));
          else window.setTimeout(checkKey, 50);
        };
        checkKey();
      };
      script.onerror = () => reject(new Error('公式空席スクリプトを読み込めませんでした'));
      document.head.append(script);
    }).catch((error) => {
      // 一時的な読み込み失敗なら、次の店舗取得時に再試行できるようにする。
      vacancyApiKeyPromise = null;
      throw error;
    });
    return vacancyApiKeyPromise;
  }

  function parseDartsVacancy(data) {
    if (!data || (data.status !== 0 && data.status !== '0') || !Array.isArray(data.seat_type)) {
      throw new Error('空席APIの応答形式が不正です');
    }
    const darts = data.seat_type.find((seat) =>
      seat.seat_name === 'ダーツ' || String(seat.category_id) === '10');
    if (!darts || typeof darts.seat_status !== 'string') return 'unknown';
    const status = darts.seat_status.trim();
    if (status.includes('満席') || /^残\s*0/.test(status)) return 'full';
    if (/残\s*(?:[1-9]\d*|10席以上)/.test(status) || status.includes('空席あり')) return 'available';
    return 'unknown';
  }

  const vacancyState = (store) => {
    if (!store.darts.length) return { status: 'unknown', label: 'ダーツなし' };
    const item = vacancyStatuses.get(store.code);
    if (!item || !['available', 'full'].includes(item.status) ||
        Date.now() - item.updatedAt > VACANCY_CACHE_MS) {
      return { status: 'unknown', label: '情報を取得中／情報なし' };
    }
    return item.status === 'available'
      ? { status: 'available', label: '空席あり' }
      : { status: 'full', label: '満席' };
  };

  async function fetchStoreVacancy(store) {
    if (!store.darts.length || vacancyInFlight.has(store.code)) return false;
    const cached = vacancyStatuses.get(store.code);
    if (cached && Date.now() - cached.updatedAt < (cached.status === 'error' ? VACANCY_ERROR_RETRY_MS : VACANCY_CACHE_MS)) return false;
    vacancyInFlight.add(store.code);
    try {
      const key = await loadVacancyApiKey();
      const url = new URL(VACANCY_API);
      url.searchParams.set('store_cd', store.code);
      const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`空席API HTTP ${response.status}`);
      const data = await response.json();
      const status = parseDartsVacancy(data);
      if (status === 'unknown') throw new Error('ダーツ席の状態を判定できませんでした');
      vacancyStatuses.set(store.code, { status, updatedAt: Date.now() });
      saveVacancyCache();
    } catch (error) {
      const message = error?.message || String(error);
      const isNewError = message !== lastVacancyError;
      lastVacancyError = message;
      // 同じエラーを20店舗分繰り返さず、画面には1件だけ表示する。
      const statusNode = $('status');
      if (statusNode && isNewError) {
        statusNode.textContent = statusNode.textContent.split('\\n取得エラー:')[0] + `\n取得エラー: ${lastVacancyError}`;
      }
      vacancyStatuses.set(store.code, { status: 'error', updatedAt: Date.now() });
      console.warn(`${store.name}の空席情報を取得できませんでした:`, error);
    } finally {
      vacancyInFlight.delete(store.code);
    }
    return true;
  }

  let vacancyQueueRunning = false;
  let latestVisibleStores = [];
  async function fetchVisibleVacancies(near) {
    const targets = near.filter((store) => store.darts.length).slice(0, LIMIT);
    if (!targets.length || vacancyQueueRunning) return;
    vacancyQueueRunning = true;
    let changed = false;
    try {
      // 同時アクセスを2件に抑え、対象は現在表示中の近隣店舗だけに限定する。
      let next = 0;
      const worker = async () => {
        while (next < targets.length) {
          const store = targets[next++];
          if (await fetchStoreVacancy(store)) changed = true;
        }
      };
      await Promise.all([worker(), worker()]);
    } finally {
      vacancyQueueRunning = false;
      // 取得完了後に一度だけ再描画し、通信中の一覧・ピンのちらつきを防ぐ。
      if (changed) render();
      else if (latestVisibleStores.some((store) => {
        if (!store.darts.length) return false;
        const item = vacancyStatuses.get(store.code);
        const ttl = item?.status === 'error' ? VACANCY_ERROR_RETRY_MS : VACANCY_CACHE_MS;
        return !item || Date.now() - item.updatedAt >= ttl;
      })) fetchVisibleVacancies(latestVisibleStores);
    }
  }

  const jst = (s) => new Date(s.replace(/\//g, '-').replace(' ', 'T') + ':00+09:00');
  const isOpen = (s, now) => !(jst(s.open) > now) && !(jst(s.close) < now);
  const distance = (m) => (m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`);
  const vacancyUrl = (s) => `https://www.kaikatsu.jp/shop/detail/vacancy.html?store_code=${s.code}`;
  const routeUrl = (s) => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }
  const link = (href, text, className = '') =>
    el('a', { href, textContent: text, className, target: '_blank', rel: 'noopener' });
  const vacancyLink = (s) =>
    link(vacancyUrl(s), s.darts.length ? 'ダーツの空席を見る' : '空席を見る', 'vacancy');

  function render() {
    if (!origin) return;
    const now = new Date();
    const from = L.latLng(origin);
    const near = stores
      .filter((s) => isOpen(s, now) && (!$('dartsOnly').checked || s.darts.length))
      .map((s) => ({ ...s, m: from.distanceTo([s.lat, s.lng]) }))
      .sort((a, b) => a.m - b.m)
      .slice(0, LIMIT);

    latestVisibleStores = near;
    pins.clearLayers();
    $('list').replaceChildren();
    near.forEach((s, i) => {
      const vacancy = vacancyState(s);
      const marker = L.marker([s.lat, s.lng], {
        title: `${s.name}：${vacancy.label}`,
        zIndexOffset: (LIMIT - i) * 10, // 近い店舗を手前に出す
        icon: L.divIcon({
          className: `pin ${vacancy.status}${s.darts.length ? '' : ' nodarts'}`,
          html: '<span aria-hidden="true"></span>', iconSize: [34, 42], iconAnchor: [17, 41], popupAnchor: [0, -38],
        }),
      }).bindPopup(el('div', {},
        el('strong', { textContent: s.name }),
        el('p', { className: 'vacancy-state', textContent: vacancy.label }),
        vacancyLink(s))).addTo(pins);

      const name = el('button', { type: 'button', className: 'name' },
        el('span', { textContent: `${i + 1}. ${s.name}` }),
        el('span', { className: 'dist', textContent: distance(s.m) }));
      name.onclick = () => { map.setView([s.lat, s.lng], Math.max(map.getZoom(), 15)); marker.openPopup(); };
      const li = el('li', {}, name,
        el('p', { className: 'info', textContent: s.address }),
        el('p', { className: 'info', textContent: s.darts.length ? `ダーツ: ${s.darts.join('、')}` : 'ダーツなし' }),
        el('div', { className: 'links' }, vacancyLink(s), link(routeUrl(s), '経路')));
      marker.on('popupopen', () => { li.classList.add('active'); li.scrollIntoView({ block: 'nearest' }); });
      marker.on('popupclose', () => li.classList.remove('active'));
      $('list').append(li);
    });
    const states = near.map(vacancyState);
    const availableCount = states.filter((v) => v.status === 'available').length;
    const fullCount = states.filter((v) => v.status === 'full').length;
    const unknownCount = states.filter((v) => v.status === 'unknown' && v.label !== 'ダーツなし').length;
    $('status').textContent = `${originLabel}から近い順に${near.length}店舗（直線距離）\n空席あり ${availableCount}・満席 ${fullCount}・未取得 ${unknownCount}${lastVacancyError ? `\n取得エラー: ${lastVacancyError}` : ''}`;
    fetchVisibleVacancies(near);
    return near;
  }

  // 指定地点を必ず中央に置き、いちばん近い店舗も画面に入る縮尺にする
  function focus([lat, lng], store) {
    let zoom = 15;
    if (store) {
      const dLat = Math.abs(store.lat - lat);
      const dLng = Math.abs(store.lng - lng);
      const fit = map.getBoundsZoom([[lat - dLat, lng - dLng], [lat + dLat, lng + dLng]], false, L.point(80, 80));
      zoom = Math.max(10, Math.min(15, fit));
    }
    map.setView([lat, lng], zoom, { animate: false });
  }

  function search(latlng, label) {
    origin = latlng;
    originLabel = label;
    centerMark?.remove();
    if (label !== '現在地') {
      centerMark = L.circleMarker(latlng, { radius: 6, color: '#1d2528', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
    }
    const near = render();
    focus(latlng, near[0]);
  }

  // 青い丸と、測位誤差を示す円を現在地に置く
  function showMe({ coords }) {
    const latlng = [coords.latitude, coords.longitude];
    if (!me) {
      me = {
        circle: L.circle(latlng, { radius: coords.accuracy, stroke: false, fillColor: '#1a73e8', fillOpacity: 0.15, interactive: false }).addTo(map),
        dot: L.marker(latlng, {
          icon: L.divIcon({ className: 'me', html: '<span></span>', iconSize: [22, 22] }),
          title: '現在地', keyboard: false, interactive: false, zIndexOffset: 1000,
        }).addTo(map),
      };
    }
    me.latlng = latlng;
    me.dot.setLatLng(latlng);
    me.circle.setLatLng(latlng).setRadius(coords.accuracy);

    if (wantSearch) {
      wantSearch = false;
      search(latlng, '現在地');
    } else if (originLabel === '現在地' && L.latLng(origin).distanceTo(latlng) > 100 && !document.querySelector('.leaflet-popup')) {
      origin = latlng; // 100m以上動いたら、地図の表示範囲は変えずに並べ直す
      render();
    }
  }

  function locate() {
    const fail = (why) => { $('status').textContent = `${why}。地図を動かして「地図の中心から探す」を押してください。`; };
    if (!navigator.geolocation) return fail('このブラウザでは現在地を使えません');
    if (me) return search(me.latlng, '現在地');
    wantSearch = true;
    $('status').textContent = '現在地を取得しています…';
    if (watching) return;
    watching = true;
    const id = navigator.geolocation.watchPosition(showMe, (e) => {
      if (me) return; // 一時的に測位できないだけなら、最後の位置を残す
      navigator.geolocation.clearWatch(id);
      watching = false;
      if (wantSearch) fail(e.code === 1 ? '位置情報が許可されていません' : '現在地を取得できませんでした');
      wantSearch = false;
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }

  $('locate').onclick = locate;
  $('center').onclick = () => { wantSearch = false; const c = map.getCenter(); search([c.lat, c.lng], '地図の中心'); };
  $('recenter').onclick = () => (me ? map.setView(me.latlng, Math.max(map.getZoom(), 15)) : locate());
  $('dartsOnly').onchange = render;
  locate();
  // 初回検索時に表示中の店舗だけ取得。再読込後も10分キャッシュを利用。
})();
