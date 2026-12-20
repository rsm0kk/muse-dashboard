import {
  BarController, BarElement, CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, Tooltip,
} from 'chart.js';
import { onCalendar } from './calc.js';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip);

const charts = new Map();
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const shortDate = (d) => `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`;

export function destroyCharts() {
  charts.forEach((c) => c.destroy());
  charts.clear();
}

// 이벤트 날짜에 세로선과 번호를 그린다. 이름과 출처는 차트 아래 목록에 적는다.
const eventLines = {
  id: 'eventLines',
  beforeDatasetsDraw(chart, _args, options) {
    const { ctx, chartArea: area, scales: { x } } = chart;
    (options.items ?? []).forEach(({ index, number }) => {
      const px = x.getPixelForValue(index);
      ctx.save();
      ctx.strokeStyle = css('--ink-3');
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(px, area.top);
      ctx.lineTo(px, area.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = css('--ink-2');
      ctx.beginPath();
      ctx.arc(px, area.top - 11, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = css('--panel');
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(number), px, area.top - 10.5);
      ctx.restore();
    });
  },
};

// 축 단위는 세워 쓰지 않고 축 위에 가로로 적는다.
const unitLabel = {
  id: 'unitLabel',
  afterDraw(chart, _args, options) {
    const { ctx, chartArea: area } = chart;
    ctx.save();
    ctx.fillStyle = css('--ink-2');
    ctx.font = '12px system-ui, "Malgun Gothic", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.text, 0, area.top - 16);
    ctx.restore();
  },
};

// 커서 위치의 세로 안내선.
const guide = {
  id: 'guide',
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() ?? [];
    if (!active.length || chart.config.type !== 'line') return;
    const { ctx, chartArea: area } = chart;
    ctx.save();
    ctx.strokeStyle = css('--ink-3');
    ctx.beginPath();
    ctx.moveTo(active[0].element.x, area.top);
    ctx.lineTo(active[0].element.x, area.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function options({ unit, labels, tick, tooltipLabel, tooltipFooter, y = {}, title }) {
  const font = { family: 'system-ui, "Malgun Gothic", sans-serif', size: 12 };
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    layout: { padding: { top: 28, right: 14 } },
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: { grid: { display: false }, border: { color: css('--line') }, ticks: { color: css('--ink-2'), font, maxRotation: 0, autoSkipPadding: 14 } },
      y: {
        grid: { color: css('--line-soft') }, border: { display: false },
        ticks: { color: css('--ink-2'), font, maxTicksLimit: 6, callback: tick }, ...y,
      },
    },
    plugins: {
      unitLabel: { text: unit },
      tooltip: {
        backgroundColor: css('--panel'), titleColor: css('--ink'), bodyColor: css('--ink'), footerColor: css('--ink-2'),
        borderColor: css('--line'), borderWidth: 1, padding: 12, usePointStyle: true, boxPadding: 6,
        titleFont: { ...font, size: 13, weight: 700 }, bodyFont: { ...font, size: 13 }, footerFont: { ...font, size: 11, weight: 400 },
        callbacks: { title: (items) => (items[0] ? title?.(items[0].dataIndex) ?? labels[items[0].dataIndex] : ''), label: tooltipLabel, footer: tooltipFooter },
      },
    },
  };
}

/** items: [{name, color, points}]. 결측일은 null 이라 선이 이어지지 않는다. */
export function lineChart(id, { days, items, unit, format, source, events = [], y }) {
  const canvas = document.getElementById(id);
  if (!canvas) return;
  const placed = items.map((s) => ({ ...s, cells: onCalendar(s.points, days) }));
  const dense = days.length > 45;
  const config = options({
    unit, y, labels: days, tick: (v) => format(v, true),
    title: (i) => days[i],
    tooltipLabel: (c) => {
      const p = placed[c.datasetIndex].cells[c.dataIndex];
      return p ? ` ${placed[c.datasetIndex].name}  ${format(p.value)}` : '';
    },
    tooltipFooter: () => `출처 ${source}`,
  });
  config.plugins.eventLines = {
    items: events.map((e, n) => ({ index: days.indexOf(e.date), number: n + 1 })).filter((e) => e.index >= 0),
  };
  charts.get(id)?.destroy();
  charts.set(id, new Chart(canvas, {
    type: 'line',
    data: {
      labels: days.map(shortDate),
      datasets: placed.map((s) => ({
        label: s.name, data: s.cells.map((p) => p?.value ?? null), spanGaps: false,
        borderColor: css(s.color), backgroundColor: css(s.color), borderWidth: 2, tension: 0, clip: false,
        pointRadius: dense ? 3 : 4, pointHoverRadius: 6, pointBorderColor: css('--panel'), pointBorderWidth: 1.5,
      })),
    },
    options: config,
    plugins: [eventLines, unitLabel, guide],
  }));
}

export function barChart(id, { labels, values, unit, format, color, footer }) {
  const canvas = document.getElementById(id);
  if (!canvas) return;
  charts.get(id)?.destroy();
  charts.set(id, new Chart(canvas, {
    type: 'bar',
    data: { labels, datasets: [{ data: values, backgroundColor: css(color), borderRadius: 4, maxBarThickness: 30 }] },
    options: options({
      unit, labels, tick: (v) => format(v, true),
      tooltipLabel: (c) => ` ${format(values[c.dataIndex])}`,
      tooltipFooter: (c) => (c[0] ? footer(c[0].dataIndex) : ''),
    }),
    plugins: [unitLabel],
  }));
}
