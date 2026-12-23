import {
  BarController, BarElement, CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, Tooltip,
} from 'chart.js';
import { onCalendar } from './calc.js';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip);

const charts = new Map();
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const shortDate = (d) => `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`;

/** 반올림돼 보도된 값 앞에 붙인다. */
export const approx = (note) => (/[만천] 단위/.test(note ?? '') ? '약 ' : '');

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

/** items: [{name, color, points}]. 결측일은 null 이라 선이 이어지지 않는다. bars 는 막대로 그리고, detail 은 툴팁 값 아랫줄에 적을 설명이다. */
export function lineChart(id, { days, items, unit, format, source, events = [], y, weekly = '', bridge = false, bars = false, detail }) {
  const canvas = document.getElementById(id);
  if (!canvas) return;
  const placed = items.map((s) => ({ ...s, cells: onCalendar(s.points, days) }));
  const dense = days.length > 45;
  const config = options({
    unit, y, labels: days, tick: (v) => format(v, true),
    title: (i) => `${days[i]}${weekly}`,
    tooltipLabel: (c) => {
      const p = placed[c.datasetIndex].cells[c.dataIndex];
      if (!p) return '';
      const line = ` ${placed[c.datasetIndex].name}  ${approx(p.note)}${format(p.value)}`;
      return detail ? [line, ` ${detail(p)}`] : line;
    },
    tooltipFooter: () => `출처 ${source}`,
  });
  config.plugins.eventLines = {
    items: events.map((e, n) => ({ index: days.indexOf(e.date), number: n + 1 })).filter((e) => e.index >= 0),
  };
  charts.get(id)?.destroy();
  charts.set(id, new Chart(canvas, {
    type: bars ? 'bar' : 'line',
    data: {
      labels: days.map(shortDate),
      datasets: placed.map((s) => ({
        label: s.name, data: s.cells.map((p) => p?.value ?? null), spanGaps: bridge,
        // 관측이 빠진 구간을 이을 때는 점선으로 그려 실제 값이 아님을 드러낸다.
        segment: bridge ? { borderDash: (c) => (c.p0.skip || c.p1.skip ? [5, 5] : undefined) } : undefined,
        borderColor: css(s.color), backgroundColor: css(s.color), borderWidth: 2, tension: 0, clip: false,
        pointRadius: dense ? 3 : 4, pointHoverRadius: 6, pointBorderColor: css('--panel'), pointBorderWidth: 1.5,
        ...(bars ? { borderWidth: 0, borderRadius: 4, maxBarThickness: 34 } : {}),
      })),
    },
    options: config,
    plugins: [eventLines, unitLabel, guide],
  }));
}
