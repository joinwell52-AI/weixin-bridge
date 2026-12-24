// Stored icon keys stay stable across upgrades. All drawing data is bundled locally.
export function deskIcon(key) {
  const artwork = {
    '💬': [
      '对话',
      '2AD9AB',
      '008B72',
      'M4 6Q4 3 8 3H16Q20 3 20 7V13Q20 17 16 17H11L6 21V17Q3 16 3 13V7Q3 6 4 6Z',
      'M7 9H17M7 13H13',
    ],
    '📁': [
      '文件',
      'FFC452',
      'EA761C',
      'M2 6Q2 4 4 4H9L11 6H20Q22 6 22 8V18Q22 20 20 20H4Q2 20 2 18Z',
      'M3 10H21M8 15H16',
    ],
    '🔔': [
      '通知',
      'FF9161',
      'E54349',
      'M12 3C7 3 5 7 5 12L3 16Q3 17 5 17H19Q21 17 21 16L19 12C19 7 17 3 12 3Z',
      'M10 21Q12 22 14 21M9 9Q9 7 12 7',
    ],
    '👥': [
      '成员',
      '65B4FF',
      '4253D9',
      'M13 8A4 4 0 1 1 5 8A4 4 0 1 1 13 8M1 20Q1 14 9 14Q17 14 17 20Z',
      'M16 5Q22 8 16 11M18 14Q22 15 22 19',
    ],
    '📊': ['看板', '40BAFF', '3055DA', 'M2 14H7V21H2ZM10 10H15V21H10ZM18 6H23V21H18Z', 'M2 10L8 5L12 7L18 2'],
    '🗞️': [
      '晨报',
      '39CFBB',
      '037580',
      'M3 3H18V18L19 21H5Q3 21 3 19Z',
      'M7 7H14M7 11H14M7 15H11M21 8V18Q21 21 18 21',
    ],
    '🚙': [
      '车辆',
      '55BCFB',
      '1260BD',
      'M2 12L5 5Q6 4 8 4H16Q18 4 19 5L22 12V19H18V17H6V19H2Z',
      'M5 10H19M6 14H8M16 14H18',
    ],
    '🪪': [
      '证件',
      '8B97FE',
      '5940CC',
      'M2 6H22V19H2Z',
      'M11 11A2 2 0 1 1 7 11A2 2 0 1 1 11 11M6 16Q9 13 12 16M15 10H19M15 14H18',
    ],
    '📌': ['收藏', 'FF8A95', 'CD3561', 'M6 3H18L16 10L20 14H4L8 10Z', 'M12 15V22M9 6H15'],
    '📝': ['笔记', 'FFC558', 'E7771D', 'M4 3H15V6L8 14L7 18L12 17L17 12V21H4Z', 'M11 14L20 5M18 4L21 7'],
    '🎮': [
      '游戏',
      'AA8AFF',
      '633ACA',
      'M2 11Q3 5 8 6L12 7L16 6Q21 5 22 11L23 17Q22 22 17 18L15 16H9L7 18Q2 22 1 17Z',
      'M5 12H10M7.5 9.5V14.5M15 13H15.2M18 10H18.2',
    ],
    '🌐': [
      '网页',
      '50D4F5',
      '0867CE',
      'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12',
      'M12 2Q3 12 12 22Q21 12 12 2M2 12H22M4 7H20M4 17H20',
    ],
    '📈': ['趋势', '58DFA5', '058557', 'M3 21V16L10 10L14 13L21 6V21Z', 'M3 11L10 5L14 8L20 2'],
    '📚': [
      '资料',
      'ED90BE',
      'B83682',
      'M2 5Q6 3 12 6Q18 3 22 5V20Q17 18 12 21Q7 18 2 20Z',
      'M12 6V20M5 9L9 10M15 10L19 9',
    ],
    '💼': ['工作', '53A6FF', '304FCE', 'M2 7H22V20H2Z', 'M8 6V3H16V6M2 11Q12 15 22 11M12 12V15'],
    '⭐': [
      '星标',
      'FB92CC',
      '973ED4',
      'M12 1Q13 10 22 11Q13 13 12 22Q10 13 1 11Q10 10 12 1Z',
      'M20 2V6M18 4H22M4 18V21M2.5 19.5H5.5',
    ],
  };
  const [label, light, dark, shape, detail] = Object.hasOwn(artwork, key) ? artwork[key] : artwork['📌'];
  const id = 'desk-gradient-' + (deskIcon.seq = (deskIcon.seq || 0) + 1);
  function element(tag, attrs, parent) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.append(n);
    return n;
  }
  const svg = element('svg', {
    viewBox: '0 0 40 40',
    width: 40,
    height: 40,
    class: 'desk-art',
    'aria-hidden': true,
  });
  svg.dataset.name = label;
  const gradient = element('linearGradient', { id, x1: 0, y1: 0, x2: 0.47, y2: 1 }, element('defs', {}, svg));
  for (const [offset, color] of [
    [0, light],
    [1, dark],
  ])
    element('stop', { offset, 'stop-color': '#' + color }, gradient);
  element('rect', { width: 40, height: 40, rx: 12, fill: 'url(#' + id + ')' }, svg);
  const g = element(
    'g',
    { transform: 'translate(8 8)', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    svg,
  );
  element('path', { d: shape, fill: '#fff', 'fill-opacity': 0.93, stroke: '#fff', 'stroke-width': 0.8 }, g);
  element(
    'path',
    { d: detail, stroke: '#' + dark, 'stroke-width': key === '🌐' ? 1.25 : 1.9, fill: 'none' },
    g,
  );
  if (['📌', '🔔', '👥', '📊', '🗞️', '📝', '📈', '💼', '⭐'].includes(key))
    element(
      'path',
      {
        d: detail
          .split('M')
          .filter(Boolean)
          .filter((_, i) =>
            ({
              '📌': [0],
              '🔔': [0],
              '👥': [0, 1],
              '📊': [0],
              '🗞️': [3],
              '📝': [0, 1],
              '📈': [0],
              '💼': [0],
              '⭐': [0, 1, 2, 3],
            })[key].includes(i),
          )
          .map((p) => 'M' + p)
          .join(''),
        stroke: '#fff',
        'stroke-width': 1.9,
        fill: 'none',
      },
      g,
    );
  return svg;
}
export const iconScript = deskIcon.toString();
