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
  let vacancyStatuses = {};

  const VACANCY_MAX_AGE_MS = 20 * 60 * 1000;
  const vacancyState = (store) => {
    if (!store.darts.length) return { status: 'unknown', label: 'ダーツなし' };
    const item = vacancyStatuses[store.code];
    if (!item || !['available', 'full'].includes(item.status)) {
      return { status: 'unknown', label: '情報なし' };
    }
    const updatedAt = Date.parse(item.updatedAt);
    const age = Date.now() - updatedAt;
    if (!Number.isFinite(updatedAt) || age < -5 * 60 * 1000 || age > VACANCY_MAX_AGE_MS) {
      return { status: 'unknown', label: '情報なし（データが古い）' };
    }
    return item.status === 'available'
      ? { status: 'available', label: '空席あり' }
      : { status: 'full', label: '満席' };
  };

  async function loadVacancyStatuses() {
    try {
      const response = await fetch(`vacancy-status.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (data.schemaVersion !== 1 || !data.stores || typeof data.stores !== 'object') {
        throw new Error('空席データの形式が正しくありません');
      }
      vacancyStatuses = data.stores;
    } catch (error) {
      // 取得失敗は満席と扱わず、全店舗を「情報なし（灰色）」にする
      vacancyStatuses = {};
      console.warn('空席情報を読み込めませんでした:', error);
    }
    render();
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
    $('status').textContent = `${originLabel}から近い順に${near.length}店舗(直線距離)`;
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
  loadVacancyStatuses();
  window.setInterval(loadVacancyStatuses, 5 * 60 * 1000);
})();
