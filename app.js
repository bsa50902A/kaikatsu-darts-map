(() => {
  const LIMIT = 20;
  const { stores, updated } = window.STORE_DATA;
  const $ = (id) => document.getElementById(id);
  $('updated').textContent = updated;

  const map = L.map('map').setView([35.681, 139.767], 12);
  L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>',
  }).addTo(map);
  const pins = L.layerGroup().addTo(map);
  let originMark;
  let origin = null;
  let originLabel = '';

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
      const marker = L.marker([s.lat, s.lng], {
        title: s.name,
        icon: L.divIcon({
          className: s.darts.length ? 'pin' : 'pin nodarts',
          html: `<span>${i + 1}</span>`, iconSize: [30, 30], popupAnchor: [0, -14],
        }),
      }).bindPopup(el('div', {}, el('strong', { textContent: s.name }), el('br'), vacancyLink(s))).addTo(pins);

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

  function search(latlng, label) {
    origin = latlng;
    originLabel = label;
    originMark?.remove();
    originMark = L.circleMarker(latlng, { radius: 8, color: '#fff', weight: 3, fillColor: '#1769d2', fillOpacity: 1 }).addTo(map);
    const near = render();
    if (near.length) map.fitBounds(L.latLngBounds([latlng, ...near.slice(0, 5).map((s) => [s.lat, s.lng])]), { padding: [40, 40], maxZoom: 15 });
  }

  function locate() {
    const fail = (why) => { $('status').textContent = `${why}。地図を動かして「地図の中心から探す」を押してください。`; };
    if (!navigator.geolocation) return fail('このブラウザでは現在地を使えません');
    $('status').textContent = '現在地を取得しています…';
    navigator.geolocation.getCurrentPosition(
      (p) => search([p.coords.latitude, p.coords.longitude], '現在地'),
      (e) => fail(e.code === 1 ? '位置情報が許可されていません' : '現在地を取得できませんでした'),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }

  $('locate').onclick = locate;
  $('center').onclick = () => { const c = map.getCenter(); search([c.lat, c.lng], '地図の中心'); };
  $('dartsOnly').onchange = render;
  locate();
})();
