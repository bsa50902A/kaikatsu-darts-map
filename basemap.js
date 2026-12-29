// 道路・線路・水辺・緑地・駅名・地名だけの簡素な地図 (OpenFreeMap / OpenMapTiles形式)
window.BASEMAP_STYLE = (() => {
  const src = (id, type, layer, filter, paint, more = {}) =>
    ({ id, type, source: 'omt', 'source-layer': layer, ...(filter && { filter }), paint, ...more });
  const cls = (...names) => ['in', ['get', 'class'], ['literal', names]];
  const width = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
  const round = { layout: { 'line-cap': 'round', 'line-join': 'round' } };
  const name = ['coalesce', ['get', 'name:ja'], ['get', 'name']];
  const halo = { 'text-halo-color': '#fff', 'text-halo-width': 1.5 };
  const text = (size, more) => ({ 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': size, 'text-max-width': 8, ...more });

  const roads = [
    // [id, クラス, 色, 縁の色, 幅, 表示開始ズーム]
    ['minor', cls('minor', 'service'), '#fff', '#dfe1e5', width(13, 1, 16, 7, 18, 18), 13],
    ['middle', cls('secondary', 'tertiary'), '#fff', '#d5d8dd', width(10, 1, 14, 5, 18, 26), 10],
    ['major', cls('primary', 'trunk'), '#fde9a9', '#efcf73', width(7, 1, 14, 6, 18, 30), 7],
    ['motorway', cls('motorway'), '#f9c96a', '#e5a93c', width(5, 1, 14, 6, 18, 30), 5],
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
      src('rail', 'line', 'transportation', ['all', cls('rail', 'transit'), ['!', ['has', 'service']]],
        { 'line-color': '#aab0b8', 'line-width': width(9, 0.8, 16, 3) }, { minzoom: 9 }),
      src('road-name', 'symbol', 'transportation_name', cls('primary', 'trunk', 'motorway', 'secondary'), { 'text-color': '#6b7178', ...halo },
        { minzoom: 14, layout: text(11, { 'symbol-placement': 'line', 'symbol-spacing': 400 }) }),
      src('town', 'symbol', 'place', cls('suburb', 'quarter', 'neighbourhood', 'town', 'village'), { 'text-color': '#70767d', ...halo },
        { minzoom: 11, layout: text(12, { 'symbol-sort-key': ['get', 'rank'], 'text-padding': 12 }) }),
      src('station', 'symbol', 'poi', ['all', cls('railway'), ['in', ['get', 'subclass'], ['literal', ['station', 'halt', 'subway']]]],
        { 'text-color': '#2f5fa8', ...halo }, { minzoom: 12.5, layout: text(13, { 'symbol-sort-key': ['get', 'rank'], 'text-padding': 6 }) }),
      src('city', 'symbol', 'place', cls('city', 'state'), { 'text-color': '#3c4043', ...halo }, { maxzoom: 13, layout: text(15, {}) }),
    ],
  };
})();
