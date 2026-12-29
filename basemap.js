// 線路と駅を主役にし、道路を控えめにした路線図風の地図 (OpenFreeMap / OpenMapTiles形式)
window.BASEMAP_STYLE = (() => {
  const src = (id, type, layer, filter, paint, more = {}) =>
    ({ id, type, source: 'omt', 'source-layer': layer, ...(filter && { filter }), paint, ...more });
  const cls = (...names) => ['in', ['get', 'class'], ['literal', names]];
  const width = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
  const round = { layout: { 'line-cap': 'round', 'line-join': 'round' } };
  const name = ['coalesce', ['get', 'name:ja'], ['get', 'name'], ''];
  const halo = { 'text-halo-color': '#fff', 'text-halo-width': 1.5 };
  const text = (size, more) => ({ 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': size, 'text-max-width': 8, ...more });

  const track = (id, kind, color) =>
    src(id, 'line', 'transportation', ['all', cls(kind), ['!', ['has', 'service']]],
      { 'line-color': color, 'line-width': width(9, 1.5, 13, 3, 16, 6) }, { ...round, minzoom: 9 });
  // 「人形町 (都営地下鉄浅草線)」のような補足は省く
  const stationName = ['let', 'n', name, ['case', ['>', ['index-of', '(', ['var', 'n']], 0],
    ['slice', ['var', 'n'], 0, ['index-of', '(', ['var', 'n']]], ['var', 'n']]];

  const roads = [
    // [id, クラス, 色, 縁の色, 幅, 表示開始ズーム]
    ['minor', cls('minor', 'service'), '#fff', '#e6e8eb', width(13, 1, 16, 7, 18, 18), 13],
    ['middle', cls('secondary', 'tertiary'), '#fff', '#e1e4e8', width(10, 1, 14, 5, 18, 26), 10],
    ['major', cls('primary', 'trunk'), '#fff', '#d9dde2', width(7, 1, 14, 6, 18, 30), 7],
    ['motorway', cls('motorway'), '#fff', '#cfd4da', width(5, 1, 14, 6, 18, 30), 5],
  ];
  return {
    version: 8,
    sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': '#f3f4f6' } },
      src('green', 'fill', 'landcover', cls('wood', 'grass'), { 'fill-color': '#d3ecd5' }),
      src('park', 'fill', 'park', null, { 'fill-color': '#d3ecd5' }),
      src('water', 'fill', 'water', null, { 'fill-color': '#a9d8ee' }),
      src('river', 'line', 'waterway', cls('river', 'canal'), { 'line-color': '#a9d8ee', 'line-width': width(9, 1, 16, 5) }),
      ...roads.map(([id, f, , casing, w, minzoom]) =>
        src(`${id}-edge`, 'line', 'transportation', f, { 'line-color': casing, 'line-width': 1, 'line-gap-width': w }, { ...round, minzoom })),
      ...roads.map(([id, f, color, , w, minzoom]) =>
        src(id, 'line', 'transportation', f, { 'line-color': color, 'line-width': w }, { ...round, minzoom })),
      // 線路。空席の緑・黄・赤、川の水色とまぎれない色にする。地下鉄の線はデータの都合でズーム14以上に出る
      track('subway', 'transit', '#9a86d0'),
      track('rail', 'rail', '#46546b'),
      src('road-name', 'symbol', 'transportation_name', cls('primary', 'trunk', 'motorway', 'secondary'), { 'text-color': '#8d939a', ...halo },
        { minzoom: 15, layout: text(11, { 'symbol-placement': 'line', 'symbol-spacing': 400 }) }),
      src('town', 'symbol', 'place', cls('suburb', 'quarter', 'neighbourhood', 'town', 'village'), { 'text-color': '#9aa0a6', ...halo },
        { minzoom: 11, layout: text(12, { 'symbol-sort-key': ['get', 'rank'], 'text-padding': 12 }) }),
      src('city', 'symbol', 'place', cls('city', 'state'), { 'text-color': '#3c4043', ...halo }, { maxzoom: 13, layout: text(15, {}) }),
      // 丸と駅名は一組で出し、混み合うときは一緒に隠す。後ろに置くほど優先して表示される
      src('station', 'symbol', 'poi', ['all', cls('railway'), ['in', ['get', 'subclass'], ['literal', ['station', 'halt', 'subway']]],
        ['!=', name, '駐車場']], // 元データに混じっている駅でない地点
        { 'text-color': '#1d2528', 'text-halo-color': '#fff', 'text-halo-width': 2.5 },
        { minzoom: 12, layout: { ...text(['interpolate', ['linear'], ['zoom'], 12, 12, 15, 15]), 'text-field': stationName, 'text-font': ['Noto Sans Bold'],
          'icon-image': 'station-dot', 'text-anchor': 'top', 'text-offset': [0, 0.55], 'symbol-sort-key': ['get', 'rank'],
          'text-padding': ['interpolate', ['linear'], ['zoom'], 12, 14, 15, 3] } }),
    ],
  };
})();
