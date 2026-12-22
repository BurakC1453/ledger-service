// A small bar chart of the last 30 days, drawn by us: no library to download or trust.
// Bars get their size from SVG attributes, because our pages don't allow styles written into the page
import { el } from './api.js';

const DAYS = 30;
const HEIGHT = 200;
const TOP = 22;
const BOTTOM = 24;

function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

// "2026-12-22" and the 29 days before it, oldest first
function lastDays(today) {
  const [year, month, day] = today.split('-').map(Number);
  return Array.from({ length: DAYS }, (_, i) => new Date(Date.UTC(year, month - 1, day - (DAYS - 1 - i))).toISOString().slice(0, 10));
}
const dayText = (day) => `${day.slice(8)}.${day.slice(5, 7)}.`;

// series = [{ key, name, down }]: down = the bars hang under the line. All bars share one scale
export function dayChart(place, { today, rows, series, text }) {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const days = lastDays(today).map((day) => ({ day, ...Object.fromEntries(series.map(({ key }) => [key, byDay.get(day)?.[key] ?? 0])) }));
  const most = (list) => Math.max(0, ...list.flatMap(({ key }) => days.map((day) => day[key])));
  const up = most(series.filter((s) => !s.down));
  const down = most(series.filter((s) => s.down));
  if (up + down === 0) return place.replaceChildren(el('div', { class: 'empty' }, 'Nothing in the last 30 days.'));

  const box = el('div', { class: 'chart-box' });
  const tip = el('div', { class: 'chart-tip', hidden: true });
  const legend = series.length > 1 && el('div', { class: 'legend' }, series.map(({ key, name }) => el('span', {}, el('i', { class: `key ${key}` }), name)));
  place.replaceChildren(...[legend, box, el('details', {}, el('summary', {}, 'Show as a table'),
    el('div', { class: 'table-box plain' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Day'), series.map(({ name }) => el('th', { class: 'num' }, name)))),
      el('tbody', {}, days.filter((day) => series.some(({ key }) => day[key] > 0)).reverse()
        .map((day) => el('tr', {}, el('td', {}, dayText(day.day)), series.map(({ key }) => el('td', { class: 'num' }, text(day[key])))))))))].filter(Boolean));

  const draw = () => {
    const width = box.clientWidth;
    if (width === 0) return;
    const room = HEIGHT - TOP - BOTTOM - (down > 0 ? 16 : 0);
    const size = (value) => (value === 0 ? 0 : Math.max(2, (value / (up + down)) * room));
    const zero = TOP + size(up);
    const step = width / DAYS;
    const bar = Math.min(16, step - 2);
    const parts = [svg('line', { class: 'zero', x1: 0, x2: width, y1: zero, y2: zero })];
    if (up > 0) parts.push(svg('text', { class: 'tick', x: 0, y: TOP - 8 }, `most in a day: ${text(up)}`));
    if (down > 0) parts.push(svg('text', { class: 'tick', x: 0, y: zero + size(down) + 14 }, `most in a day: ${text(down)}`));

    days.forEach((day, i) => {
      const x = i * step + (step - bar) / 2;
      for (const { key, down: under } of series) {
        const tall = size(day[key]);
        if (tall === 0) continue;
        const round = Math.min(4, tall, bar / 2);
        const [end, turn] = under ? [zero + tall, -round] : [zero - tall, round];
        parts.push(svg('path', { class: `bar ${key}`,
          d: `M${x} ${zero}V${end + turn}Q${x} ${end} ${x + round} ${end}H${x + bar - round}Q${x + bar} ${end} ${x + bar} ${end + turn}V${zero}Z` }));
      }
      // The whole column answers to the mouse or finger, not only the thin bar
      const column = svg('rect', { class: 'column', x: i * step, y: 0, width: step, height: HEIGHT - BOTTOM });
      const show = () => {
        tip.replaceChildren(el('strong', {}, dayText(day.day)), ...series.map(({ key, name }) => el('span', {}, `${name}: ${text(day[key])}`)));
        tip.hidden = false;
        tip.style.left = `${Math.max(0, Math.min(width - tip.offsetWidth, (i + 0.5) * step - tip.offsetWidth / 2))}px`;
      };
      column.addEventListener('pointerenter', show);
      column.addEventListener('pointerdown', show);
      column.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') tip.hidden = true; });
      parts.push(column);
    });
    for (const [i, anchor] of [[0, 'start'], [Math.floor(DAYS / 2), 'middle'], [DAYS - 1, 'end']]) {
      const x = anchor === 'start' ? 0 : anchor === 'end' ? width : (i + 0.5) * step;
      parts.push(svg('text', { class: 'tick', x, y: HEIGHT - 6, 'text-anchor': anchor }, dayText(days[i].day)));
    }
    box.replaceChildren(svg('svg', { width, height: HEIGHT, role: 'img', 'aria-label': `${series.map((s) => s.name).join(' and ')} per day, last 30 days` }, ...parts), tip);
  };
  // Drawn again when the window changes, so the letters never get squeezed on a phone
  let last = 0;
  new ResizeObserver(() => { if (box.clientWidth !== last) { last = box.clientWidth; draw(); } }).observe(box);
}
