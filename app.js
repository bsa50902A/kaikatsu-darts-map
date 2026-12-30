(() => {
  const LIMIT = 20;
  const { stores, updated } = window.STORE_DATA;
  const $ = (id) => document.getElementById(id);
  $('updated').textContent = updated;

  const map = L.map('map').setView([35.681, 139.767], 12);
  const base = L.maplibreGL({
    style: window.BASEMAP_STYLE,
    attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  // 駅の丸 (白地に濃い縁)
  const gl = base.getMaplibreMap();
  gl.on('styleimagemissing', ({ id }) => {
    if (id !== 'station-dot' || gl.hasImage(id)) return;
    const ctx = Object.assign(document.createElement('canvas'), { width: 45, height: 45 }).getContext('2d');
    ctx.arc(22.5, 22.5, 16, 0, Math.PI * 2);
    Object.assign(ctx, { fillStyle: '#fff', strokeStyle: '#1d2528', lineWidth: 8 });
    ctx.fill();
    ctx.stroke();
    gl.addImage(id, ctx.getImageData(0, 0, 45, 45), { pixelRatio: 3 });
  });
  const pins = L.layerGroup().addTo(map);
  let centerMark; // 「地図の中心から探す」で使った地点
  let me = null; // 現在地 { latlng, dot, circle }
  let watching = false;
  let wantSearch = false;
  let origin = null;
  let originLabel = '';
  const vacancyStatuses = new Map();
  const vacancyInFlight = new Set();
  const VACANCY_SHOW_MS = 20 * 60 * 1000; // これより古い空席は表示しない
  // 公式の空席は10分刻みで更新され、数分遅れて出そろう。同じ回の情報なら取り直さない (worker と同じ規則)
  const vacancyRound = (time) => Math.floor((time - 3 * 60 * 1000) / (10 * 60 * 1000));
  const VACANCY_ERROR_RETRY_MS = 60 * 1000;
  const VACANCY_API = (window.VACANCY_API || '').replace(/\/$/, ''); // 中継サーバー (config.js)
  let lastVacancyError = '';

  // 成功した結果だけを端末内に保存し、ページ再読込時も同じ回の情報なら再利用する。
  try {
    const saved = JSON.parse(localStorage.getItem('kaikatsu-darts-vacancy-cache') || '{}');
    for (const [code, item] of Object.entries(saved)) {
      if (['available', 'full'].includes(item.status) &&
          Number.isFinite(item.updatedAt) && Date.now() - item.updatedAt < VACANCY_SHOW_MS) {
        vacancyStatuses.set(code, item);
      }
    }
  } catch { /* localStorageが使えない環境ではメモリ内キャッシュのみ */ }

  function saveVacancyCache() {
    try {
      const saved = Object.fromEntries([...vacancyStatuses].filter(([, item]) =>
        ['available', 'full'].includes(item.status) && Date.now() - item.updatedAt < VACANCY_SHOW_MS));
      localStorage.setItem('kaikatsu-darts-vacancy-cache', JSON.stringify(saved));
    } catch { /* 保存できなくても空席取得は継続 */ }
  }

  // 中継サーバーが返すダーツ席の文言 (「残3席」「残10席以上」「満席」) を判定する
  function parseDartsVacancy(seats) {
    const texts = (seats || []).map((seat) => String(seat.status ?? '').trim());
    const isFull = (t) => t.includes('満席') || /^残\s*0/.test(t);
    const label = texts.join('・');
    if (texts.some((t) => /残\s*[1-9]/.test(t) || t.includes('空席あり'))) return { status: 'available', label };
    if (texts.length && texts.every(isFull)) return { status: 'full', label: '満席' };
    return null;
  }

  const FEW_SEATS = 2; // 残りがこの席数以下なら黄色にする
  // ピンに出す短い文字と、一覧・吹き出しに出す文言
  const vacancyState = (store) => {
    if (!store.darts.length) return { status: 'unknown', label: 'ダーツなし', pin: '' };
    const item = vacancyStatuses.get(store.code);
    if (vacancyInFlight.has(store.code) && !['available', 'full'].includes(item?.status)) {
      return { status: 'unknown', label: '空席を確認中…', pin: '' };
    }
    if (!item || !['available', 'full'].includes(item.status) ||
        Date.now() - item.updatedAt > VACANCY_SHOW_MS) {
      return { status: 'unknown', label: '空席情報なし', pin: '?' };
    }
    if (item.status === 'full') return { status: 'full', label: 'ダーツ 満席', pin: '満' };
    const count = item.label.match(/\d+/)?.[0];
    const pin = !count ? '空' : item.label.includes('以上') ? `${count}+` : `残${count}`;
    const few = count && Number(count) <= FEW_SEATS;
    return { status: 'available', color: few ? 'few' : 'available', label: `ダーツ ${item.label}`, pin };
  };

  const needsVacancy = (store) => {
    if (!store.darts.length || vacancyInFlight.has(store.code)) return false;
    const item = vacancyStatuses.get(store.code);
    if (!item) return true;
    if (item.status === 'error') return Date.now() - item.updatedAt >= VACANCY_ERROR_RETRY_MS;
    return vacancyRound(item.updatedAt) < vacancyRound(Date.now());
  };

  // --- 合言葉 (照合は中継サーバーで行い、正しいものはこの端末に覚えておく) ---
  const PASS_KEY = 'kaikatsu-darts-passphrase';
  let passphrase = '';
  let locked = false; // 合言葉の入力待ち。この間は問い合わせない
  try { passphrase = localStorage.getItem(PASS_KEY) || ''; } catch { /* 保存できない環境では毎回入力 */ }

  function askPassphrase(hint) {
    locked = true;
    $('passHint').textContent = hint ? `ヒント: ${hint}` : '';
    $('passError').textContent = passphrase ? '合言葉が違います。もう一度入力してください。' : '';
    $('passForm').hidden = false;
  }
  $('passForm').onsubmit = (event) => {
    event.preventDefault();
    passphrase = $('pass').value.trim();
    if (!passphrase) return;
    locked = false;
    for (const [code, item] of vacancyStatuses) if (item.status === 'error') vacancyStatuses.delete(code);
    render();
  };

  const clock = (time) => new Date(time).toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' });
  let visibleStores = [];
  // 表示中の近隣店舗のうち、未取得か期限切れの店舗だけをまとめて問い合わせる
  async function fetchVisibleVacancies(near, force = false) {
    if (locked) return false;
    const codes = near.filter(force ? (store) => store.darts.length && !vacancyInFlight.has(store.code) : needsVacancy).map((store) => store.code);
    if (!codes.length) return false;
    codes.forEach((code) => vacancyInFlight.add(code));
    let stores = {};
    lastVacancyError = '';
    try {
      if (!VACANCY_API) throw new Error('中継サーバーのURLが未設定です');
      const response = await fetch(`${VACANCY_API}/vacancy?stores=${codes.join(',')}`, {
        cache: 'no-store',
        headers: passphrase ? { 'X-Passphrase': encodeURIComponent(passphrase) } : {},
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 401) {
        askPassphrase((await response.json().catch(() => ({}))).hint);
        throw new Error('合言葉を入力すると空席が表示されます');
      }
      if (response.status === 429) throw new Error('アクセスが多すぎます。1分ほど待ってください');
      if (!response.ok) throw new Error(`中継サーバー HTTP ${response.status}`);
      ({ stores } = await response.json());
      $('passForm').hidden = true;
      if (passphrase) try { localStorage.setItem(PASS_KEY, passphrase); } catch { /* 保存できなくても使える */ }
    } catch (error) {
      lastVacancyError = error?.message || String(error);
      console.warn('空席情報を取得できませんでした:', error);
    }
    for (const code of codes) {
      const result = parseDartsVacancy(stores[code]?.seats);
      vacancyInFlight.delete(code);
      const old = vacancyStatuses.get(code);
      if (!result && force && ['available', 'full'].includes(old?.status)) continue; // 手動更新の失敗では、前の空席を残す
      vacancyStatuses.set(code, result
        ? { ...result, updatedAt: Math.min(stores[code].at, Date.now()) }
        // 公式側に空席情報がない店舗(none)は次の更新まで待ち、通信の失敗(error)は早めに試し直す
        : { status: stores[code]?.seats ? 'none' : 'error', updatedAt: Date.now() });
    }
    saveVacancyCache();
    return true;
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

    pins.clearLayers();
    $('list').replaceChildren();
    visibleStores = near;
    const loading = fetchVisibleVacancies(near); // 先に始めて「確認中」を表示に反映する
    near.forEach((s, i) => {
      const vacancy = vacancyState(s);
      const marker = L.marker([s.lat, s.lng], {
        title: `${s.name}：${vacancy.label}`,
        zIndexOffset: (LIMIT - i) * 10, // 近い店舗を手前に出す
        icon: L.divIcon({
          className: `pin ${vacancy.color ?? vacancy.status}${s.darts.length ? '' : ' nodarts'}`,
          html: `<span aria-hidden="true"><b>${vacancy.pin}</b></span>`, iconSize: [34, 42], iconAnchor: [17, 41], popupAnchor: [0, -38],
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
        el('p', { className: `seats ${vacancy.color ?? vacancy.status}`, textContent: vacancy.label }),
        el('p', { className: 'info', textContent: s.address }),
        el('p', { className: 'info', textContent: s.darts.length ? `機種: ${s.darts.join('、')}` : '' }),
        el('div', { className: 'links' }, vacancyLink(s), link(routeUrl(s), '経路')));
      marker.on('popupopen', () => { li.classList.add('active'); li.scrollIntoView({ block: 'nearest' }); });
      marker.on('popupclose', () => li.classList.remove('active'));
      $('list').append(li);
    });
    const states = near.map(vacancyState);
    const availableCount = states.filter((v) => v.status === 'available').length;
    const fullCount = states.filter((v) => v.status === 'full').length;
    const unknownCount = states.filter((v) => v.status === 'unknown' && v.label !== 'ダーツなし').length;
    const times = near.map((s) => vacancyStatuses.get(s.code))
      .filter((item) => ['available', 'full'].includes(item?.status)).map((item) => item.updatedAt);
    const next = (vacancyRound(Date.now()) + 1) * 10 * 60 * 1000 + 3 * 60 * 1000;
    const timing = times.length ? `\n${clock(Math.min(...times))}取得・次の更新は${clock(next)}ごろ` : '';
    $('status').textContent = `${originLabel}から近い順に${near.length}店舗（直線距離）\n空席あり ${availableCount}・満席 ${fullCount}・未取得 ${unknownCount}${timing}${lastVacancyError ? `\n${locked ? '' : '取得エラー: '}${lastVacancyError}` : ''}`;
    loading.then((changed) => { if (changed) render(); }); // 取得完了後に一度だけ描き直す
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
  // 更新ボタン。中継サーバーに聞き直す (公式への問い合わせは、更新1回につき1回のまま増えない)
  $('refresh').onclick = async () => {
    if (!origin) return locate();
    if (locked) return $('pass').focus();
    const button = $('refresh');
    button.disabled = true;
    const minimum = new Promise((done) => setTimeout(done, 500)); // 押したことが分かるよう、少しは回す
    const changed = await fetchVisibleVacancies(visibleStores, true);
    await minimum;
    button.disabled = false;
    if (changed) render();
  };
  $('recenter').onclick = () => (me ? map.setView(me.latlng, Math.max(map.getZoom(), 15)) : locate());
  $('dartsOnly').onchange = render;
  locate();
  // 開いたままでも空席を更新する。吹き出しを読んでいる間と、画面が隠れている間は待つ
  setInterval(async () => {
    if (document.hidden || document.querySelector('.leaflet-popup')) return;
    if (await fetchVisibleVacancies(visibleStores)) render();
  }, 60 * 1000);
})();
