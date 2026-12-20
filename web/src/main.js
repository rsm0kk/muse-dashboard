import './style.css';
import {
  addDays, at, changes, dailyTotals, latest, quarters, rangeDays, rankChange, ratio, recommendationRates, sensitivity, series,
  sourceState, toCsv, weeklyCross,
} from './calc.js';
import { barChart, destroyCharts, lineChart, shortDate } from './charts.js';

const view = document.getElementById('view');
const TABS = { home: '국내', global: '글로벌', company: '쇼핑·실적', status: '데이터 상태' };
const COLORS = { muse: '--muse', pickle: '--pickle', muse_pay: '--series-3', muse_shopping: '--series-4' };
const PLATFORMS = { 'ios+android': 'iOS+Android', ios: 'iOS', android: 'Android', CFS: '연결', OFS: '별도', naver: '네이버 검색' };
const STATUS = { observed: '관측', derived: '계산값', comparative: '비교표시 값', off_chart: '차트 밖', not_listed: '스토어 미등록' };
const state = { tab: 'home', range: '30', app: 'all', country: 'us', dau: null, company: 'kakaopay' };
let data;
let tables = {};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v, digits = 0) => v.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const eok = (v) => v / 1e8;
const eokDigits = (v) => (Math.abs(eok(v)) < 1000 ? 1 : 0);
const link = (url, text) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
const appName = (id) => data.config.apps.find((a) => a.id === id)?.name ?? id;
const companyName = (id) => data.config.companies.find((c) => c.id === id)?.name ?? id;
const countryName = (code) => (code === 'ww' ? '전 세계' : data.config.countries.find((c) => c.code === code)?.name ?? code);
const sourceOf = (id) => data.sources.find((s) => s.id === id);
const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const apps = () => data.config.apps.filter((a) => state.app === 'all' || a.id === state.app);

function delta(diff, text, extra = '') {
  if (diff === 0) return '<span class="flat">변화 없음</span>';
  return `<span class="${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '▲' : '▼'} ${text(Math.abs(diff))}${extra}</span>`;
}

const pctText = (pct) => (pct === null ? '' : ` (${pct > 0 ? '+' : ''}${num(pct, 1)}%)`);

/** 카드 안의 변화 두 줄: 전일(없으면 직전 관측) 대비, 7일 전 대비. */
function deltaLines(s, text, withPct = false) {
  const c = changes(s);
  if (!c) return '';
  const line = (ch) => delta(ch.diff, text, withPct ? pctText(ch.pct) : '');
  const recent = !c.recent?.change ? '<li>비교할 이전 관측 없음</li>'
    : `<li>${c.recent.kind === 'day' ? '전일' : `직전 관측(${shortDate(c.recent.base.date)})`} 대비 ${line(c.recent.change)}</li>`;
  const week = c.week.change ? `<li>7일 전 대비 ${line(c.week.change)}</li>` : `<li>7일 전(${shortDate(c.week.date)}) 관측 없음</li>`;
  return recent + week;
}

function rankText(p) {
  if (!p) return '관측 없음';
  if (p.status === 'not_listed') return '스토어 미등록';
  return p.value === null ? `차트 밖 (${p.sample}개 중)` : `${p.value}위`;
}

function rankDeltaText(now, base) {
  const c = rankChange(now, base);
  if (!c) return '';
  if (c.entered) return '<span class="up">▲ 차트 진입</span>';
  if (c.left) return '<span class="down">▼ 차트 이탈</span>';
  if (c.steps === null) return '차트 밖 유지';
  return c.steps === 0 ? '<span class="flat">변화 없음</span>'
    : `<span class="${c.steps > 0 ? 'up' : 'down'}">${c.steps > 0 ? '▲' : '▼'} ${Math.abs(c.steps)}계단 ${c.steps > 0 ? '상승' : '하락'}</span>`;
}

function rankLines(s) {
  const c = changes(s);
  if (!c) return '';
  const recent = !c.recent ? '<li>비교할 이전 관측 없음</li>'
    : `<li>${c.recent.kind === 'day' ? '전일' : `직전 관측(${shortDate(c.recent.base.date)})`} 대비 ${rankDeltaText(c.now, c.recent.base)}</li>`;
  return recent + (c.week.base ? `<li>7일 전 대비 ${rankDeltaText(c.now, c.week.base)}</li>` : `<li>7일 전(${shortDate(c.week.date)}) 관측 없음</li>`);
}

const rankSeries = (app, country) => series(data.observations, { metric: 'app_store_rank', entity: app, country });
const searchSeries = (group, metric = 'search_index') => series(data.observations, { metric, entity: group });

/** DAU 는 공급사와 OS 범위가 같은 것끼리만 묶는다. */
function dauOptions(country) {
  const seen = new Map();
  data.observations.filter((o) => o.metric === 'dau' && o.country === country).forEach((o) => {
    seen.set(`${o.source}|${o.platform}`, { source: o.source, platform: o.platform });
  });
  return [...seen].map(([id, o]) => ({ id, ...o, label: `${sourceOf(o.source).label} · ${PLATFORMS[o.platform]}` }));
}

function dauFor(country) {
  const options = dauOptions(country);
  const option = options.find((o) => o.id === state.dau) ?? options[0];
  if (!option) return { options };
  const get = (entity) => series(data.observations, { metric: 'dau', entity, country, source: option.source, platform: option.platform });
  return { options, option, muse: get('muse'), pickle: get('pickle') };
}

// ---------- 공통 조각 ----------

function card(title, body, foot = '') {
  return `<section class="card"><h3>${title}</h3>${body}${foot ? `<p class="foot">${foot}</p>` : ''}</section>`;
}

const value = (text, unit, small = false) => `<p class="value${small ? ' small' : ''}">${text}<span>${unit}</span></p>`;
const dot = (id) => `<i class="dot" style="background:var(${COLORS[id] ?? '--accent'})"></i>`;
const empty = (title, text) => `<div class="empty"><strong>${title}</strong><p>${text}</p></div>`;
const legend = (items) => `<p class="legend">${items.map((i) => `<span>${dot(i.id)}${esc(i.name)}</span>`).join('')}</p>`;

function panel(title, note, body) {
  return `<section class="panel"><header><h2>${title}</h2>${note ? `<p>${note}</p>` : ''}</header>${body}</section>`;
}

const canvas = (id, label, small = false) => `<div class="chart${small ? ' small' : ''}"><canvas id="${id}" role="img" aria-label="${esc(label)}"></canvas></div>`;

function eventList(days) {
  const shown = data.config.events.map((e, n) => ({ ...e, n: n + 1 })).filter((e) => days.includes(e.date));
  if (!shown.length) return '';
  return `<ol class="events">${shown.map((e) => `<li><b>${e.n}</b>${shortDate(e.date)} ${link(e.url, e.title)}</li>`).join('')}</ol>`;
}

function chips(name, options) {
  return `<div class="chips" role="group">${options.map(([v, t]) => `<button type="button" data-set="${name}" data-value="${v}" aria-pressed="${state[name] === v}">${t}</button>`).join('')}</div>`;
}

function select(name, label, options, current = state[name]) {
  return `<label>${label}<select data-set="${name}">${options.map(([v, t]) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
}

const rangeChips = () => chips('range', [['7', '7일'], ['30', '30일'], ['90', '90일'], ['all', '전체']]);
const appSelect = () => select('app', '앱', [['all', '뮤즈·피클'], ...data.config.apps.map((a) => [a.id, a.name])]);

/** 정렬과 CSV 내보내기가 되는 표. columns: [이름, 정렬값(row), 화면 HTML(row)?] */
function table(id, title, columns, rows, { file = id, note = '', sort = null } = {}) {
  tables[id] = { columns, rows, file, sort };
  return `<section class="panel"><header class="with-action"><div><h2>${title}</h2>${note ? `<p>${note}</p>` : ''}</div>
    <button type="button" class="action" data-csv="${id}">CSV 내려받기</button></header>
    <div class="scroll" id="t-${id}" tabindex="0">${tableHtml(id)}</div></section>`;
}

function tableHtml(id) {
  const { columns, rows, sort } = tables[id];
  const list = [...rows];
  if (sort) {
    const get = columns[sort.column][1];
    list.sort((a, b) => {
      const [x, y] = [get(a), get(b)];
      if (x === y) return 0;
      if (x === '' || x === null) return 1;
      if (y === '' || y === null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ko')) * sort.direction;
    });
  }
  const head = columns.map(([name, , , cls], i) => `<th class="${cls ?? ''}" aria-sort="${sort?.column === i ? (sort.direction > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${id}" data-column="${i}">${name}</button></th>`).join('');
  const body = list.map((r) => `<tr>${columns.map(([, get, html, cls]) => `<td class="${cls ?? ''}">${html ? html(r) : esc(get(r))}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length}">선택한 기간에 관측값이 없습니다.</td></tr>`}</tbody></table>`;
}

const METRICS = { dau: 'DAU', wau: 'WAU', mau: 'MAU', app_store_rank: 'App Store 무료 순위', search_index: '상대 검색 지수', ratio: '뮤즈÷피클 DAU' };
const metricName = (m) => METRICS[m] ?? (m.startsWith('search_index_age_') ? `상대 검색 지수 ${data.config.ages.find((a) => m.endsWith(a.id))?.name}` : m);
const entityName = (id) => data.config.search_groups.find((g) => g.id === id)?.name ?? appName(id);

function observationTable(id, rows, days) {
  const inRange = rows.filter((o) => o.period_date >= days[0] && o.period_date <= days[days.length - 1]);
  const shown = (o) => (o.value === undefined ? rankText({ value: null, status: o.status, sample: o.sample_size }) : num(Number(o.value), Number.isInteger(Number(o.value)) ? 0 : 2));
  return table(id, '날짜별 원래 숫자', [
    ['날짜', (o) => o.period_date],
    ['지표', (o) => metricName(o.metric)],
    ['대상', (o) => entityName(o.entity), (o) => `${dot(o.entity)}${esc(entityName(o.entity))}`],
    ['국가', (o) => countryName(o.country)],
    ['범위', (o) => PLATFORMS[o.platform] ?? ''],
    ['값', (o) => (o.value === undefined ? '' : Number(o.value)), shown, 'n'],
    ['단위', (o) => o.unit],
    ['상태', (o) => (o.status === 'off_chart' ? `차트 밖(${o.sample_size}개 중)` : STATUS[o.status])],
    ['출처', (o) => sourceOf(o.source).label, (o) => link(o.source_url, sourceOf(o.source).label)],
    ['출처 링크', (o) => o.source_url, () => '', 'csv-only'],
  ], inRange, { sort: { column: 0, direction: -1 } });
}

// ---------- 국내 ----------

const people = (v, axis) => (axis ? (v >= 10000 ? `${num(v / 10000)}만` : num(v)) : `${num(v)}명`);

function home() {
  const { options, option, muse, pickle } = dauFor('kr');
  const r = option ? ratio(muse, pickle) : [];
  const cross = option ? weeklyCross(muse, pickle) : { points: [], crossed: null };
  const label = option ? option.label : '';
  const searchState = sourceState(sourceOf('naver_trend'), today());
  const searches = data.config.search_groups.map((g) => ({ ...g, points: searchSeries(g.id) })).filter((g) => g.points.length);
  const shownSearch = searches.filter((g) => state.app === 'all' || g.id.startsWith(state.app));
  const all = data.observations.filter((o) => o.country === 'kr' && ['dau', 'app_store_rank', 'search_index'].includes(o.metric)
    && (o.metric !== 'dau' || `${o.source}|${o.platform}` === option?.id) && (state.app === 'all' || o.entity.startsWith(state.app)));
  const days = rangeDays(data.today, state.range, all.map((o) => o.period_date).sort()[0]);

  const dauCard = (id, s) => {
    const p = s && latest(s);
    return card(`${dot(id)}${appName(id)} 국내 DAU`, p
      ? `${value(num(p.value), '명')}<ul>${deltaLines(s, (v) => `${num(v)}명`, true)}</ul>` : empty('관측 없음', ''),
    p ? `${p.date} · ${link(p.url, label)}` : '');
  };
  const lastRatio = latest(r);
  const crossText = cross.crossed ? `7일 평균 첫 추월 ${cross.crossed}`
    : cross.points.length ? `7일 평균 비율 ${num(latest(cross.points).value, 1)}%` : '7일 평균 비교: 두 앱의 연속 7일 관측이 아직 없음';
  const ranks = data.config.apps.map((a) => ({ a, s: rankSeries(a.id, 'kr') }));
  const lastDates = data.sources.filter((s) => ['apple_rss', 'wiseapp_public', 'naver_trend', 'opendart'].includes(s.id));

  const cards = [
    dauCard('muse', muse), dauCard('pickle', pickle),
    card('뮤즈÷피클 DAU', lastRatio
      ? `${value(num(lastRatio.value, 1), '%')}<ul>${deltaLines(r, (v) => `${num(v, 1)}%p`)}<li>격차 ${num(lastRatio.gap)}명</li></ul>`
      : empty('계산할 수 없음', '두 앱의 날짜가 같은 값이 없습니다.'), lastRatio ? `${lastRatio.date} · ${crossText}` : ''),
    card('한국 App Store 무료 순위', `<div class="pair">${ranks.map(({ a, s }) => `<div><h4>${dot(a.id)}${a.name}</h4><p class="value small">${rankText(latest(s))}</p><ul>${rankLines(s)}</ul></div>`).join('')}</div>`,
      latest(ranks[0].s) ? `${latest(ranks[0].s).date} · ${link(latest(ranks[0].s).url, 'Apple 공식 피드')}` : ''),
    card('네이버 검색 관심도', searches.length
      ? `<div class="pair">${searches.filter((g) => ['muse', 'pickle'].includes(g.id)).map((g) => `<div><h4>${dot(g.id)}${g.name}</h4>${value(num(latest(g.points).value, 1), '지수', true)}<ul>${deltaLines(g.points, (v) => `${num(v, 1)}지수포인트`)}</ul></div>`).join('')}</div>`
      : empty(searchState, '네이버 API 키를 등록하면 다음 수집부터 채워집니다.'),
    searches.length ? `${latest(searches[0].points).date} · ${link(latest(searches[0].points).url, '네이버 검색어 트렌드')}` : ''),
    card('마지막 관측일', `<dl>${lastDates.map((s) => `<dt>${esc(s.label)}</dt><dd>${s.last_period || sourceState(s, today())}</dd>`).join('')}</dl>`),
  ];

  const html = `<div class="filters">${rangeChips()}${appSelect()}${options.length ? select('dau', 'DAU 출처', options.map((o) => [o.id, o.label]), option.id) : ''}</div>
    <div class="cards">${cards.join('')}</div>
    ${panel('국내 DAU', `${esc(label)} 추정치. 관측이 없는 날은 선을 잇지 않았습니다.`, option ? legend(apps()) + canvas('c-dau', '국내 DAU 추이') + eventList(days) : empty('관측 없음', ''))}
    <div class="two">
      ${panel('뮤즈÷피클 DAU 비율', '두 앱의 관측일이 같은 날만 계산합니다.', canvas('c-ratio', '뮤즈 나누기 피클 비율'))}
      ${panel('한국 App Store 무료 순위', '1위가 위쪽입니다. 첫 수집일부터 쌓입니다.', legend(apps()) + canvas('c-rank', '한국 App Store 순위 추이'))}
    </div>
    ${panel('네이버 검색 관심도', '상대 검색 지수(최고값=100). 검색량이나 이용자 수가 아닙니다.', shownSearch.length
      ? legend(shownSearch) + canvas('c-search', '네이버 상대 검색 지수 추이')
      : empty(searchState, '<code>NAVER_API_HUB_CLIENT_ID</code>, <code>NAVER_API_HUB_CLIENT_SECRET</code>이 필요합니다.'))}
    ${agePanel(shownSearch)}
    ${observationTable('home', all, days)}`;

  return [html, () => {
    if (option) {
      lineChart('c-dau', {
        days, unit: '명', format: people, source: label, events: data.config.events, y: { beginAtZero: true },
        items: apps().map((a) => ({ name: a.name, color: COLORS[a.id], points: a.id === 'muse' ? muse : pickle })),
      });
      lineChart('c-ratio', { days, unit: '%', format: (v, axis) => `${num(v, axis ? 0 : 1)}%`, source: `${label} 계산`, events: data.config.events, y: { beginAtZero: true }, items: [{ name: '뮤즈÷피클', color: '--muse', points: r }] });
    }
    drawRank('c-rank', 'kr', days);
    if (shownSearch.length) {
      const draw = (id, groups) => lineChart(id, { days, unit: '지수 (최고값=100)', format: (v, axis) => num(v, axis ? 0 : 1), source: '네이버 검색어 트렌드', y: { min: 0, max: 100 }, items: groups.map((g) => ({ name: g.name, color: COLORS[g.id], points: g.points })) });
      draw('c-search', shownSearch);
      ageGroups(shownSearch).forEach((a) => draw(`c-age-${a.id}`, a.groups));
    }
  }];
}

const ageGroups = (groups) => data.config.ages
  .map((a) => ({ ...a, groups: groups.map((g) => ({ ...g, points: searchSeries(g.id, `search_index_age_${a.id}`) })).filter((g) => g.points.length) }))
  .filter((a) => a.groups.length);

function agePanel(groups) {
  const ages = ageGroups(groups);
  if (!ages.length) return '';
  return panel('연령대별 검색 관심도 추이', '연령대마다 따로 최고값을 100으로 맞춘 지수입니다. 연령대끼리 높낮이를 비교하거나 이용자 비중으로 읽을 수 없습니다.',
    `${legend(groups)}<div class="multiples">${ages.map((a) => `<div><h4>${a.name}</h4>${canvas(`c-age-${a.id}`, `${a.name} 검색 지수`, true)}</div>`).join('')}</div>`);
}

function drawRank(id, country, days) {
  const items = apps().map((a) => ({ name: a.name, color: COLORS[a.id], points: rankSeries(a.id, country) }));
  const worst = Math.max(1, ...items.flatMap((s) => s.points.map((p) => p.value ?? 1)));
  lineChart(id, {
    days, items, unit: '순위', source: 'Apple 공식 피드', events: data.config.events,
    format: (v, axis) => (v === null ? '차트 밖' : Number.isInteger(v) ? `${v}${axis ? '' : '위'}` : ''),
    y: { reverse: true, min: 1, max: Math.max(10, Math.ceil(worst / 10) * 10) },
  });
}

// ---------- 글로벌 ----------

function global() {
  const codes = data.config.countries.map((c) => c.code);
  const hasWorld = dauOptions('ww').length > 0;
  const { options, option, muse, pickle } = dauFor(state.country);
  const rows = codes.map((code) => ({ code, muse: rankSeries('muse', code), pickle: rankSeries('pickle', code) }));
  const recent = (s) => {
    const c = changes(s);
    return c?.recent ? `${shortDate(c.recent.base.date)} 대비 ${rankDeltaText(c.now, c.recent.base)}` : '이전 관측 없음';
  };
  const rankColumns = (id) => [
    [`${appName(id)} 순위`, (r) => latest(r[id])?.value ?? '', (r) => `<b>${rankText(latest(r[id]))}</b>`],
    [`${appName(id)} 변화`, (r) => recent(r[id]).replace(/<[^>]+>/g, ''), (r) => recent(r[id])],
  ];
  const all = data.observations.filter((o) => o.country === state.country && ['dau', 'app_store_rank'].includes(o.metric)
    && (o.metric !== 'dau' || `${o.source}|${o.platform}` === option?.id) && (state.app === 'all' || o.entity === state.app));
  const days = rangeDays(data.today, state.range, all.map((o) => o.period_date).sort()[0]);
  const name = countryName(state.country);
  const html = `${table('countries', '국가별 App Store 무료 순위', [
    ['국가', (r) => countryName(r.code)], ...apps().flatMap((a) => rankColumns(a.id)), ['관측일', (r) => latest(r.muse)?.date ?? ''],
  ], rows, { note: '차트 밖은 앱이 있지만 100위 안에 없는 경우, 스토어 미등록은 Apple 조회 결과가 0건인 경우입니다.' })}
    <div class="filters">${rangeChips()}${select('country', '국가', [...codes, ...(hasWorld ? ['ww'] : [])].map((c) => [c, countryName(c)]))}${appSelect()}${options.length ? select('dau', 'DAU 출처', options.map((o) => [o.id, o.label]), option.id) : ''}</div>
    <div class="two">
      ${panel(`${name} App Store 무료 순위`, '1위가 위쪽입니다.', legend(apps()) + canvas('c-grank', `${name} 순위 추이`))}
      ${panel(`${name} DAU`, option ? esc(option.label) : '', option ? legend(apps()) + canvas('c-gdau', `${name} DAU 추이`)
        : empty(sourceState(sourceOf('similarweb'), today()), '해외 DAU는 유료 Similarweb 키가 있을 때 로컬 화면에서만 표시합니다. 순위로 이용자 수를 추정하지 않습니다.'))}
    </div>
    ${observationTable('global', all, days)}`;
  return [html, () => {
    drawRank('c-grank', state.country, days);
    if (option) {
      lineChart('c-gdau', { days, unit: '명', format: people, source: option.label, events: [], y: { beginAtZero: true }, items: apps().map((a) => ({ name: a.name, color: COLORS[a.id], points: a.id === 'muse' ? muse : pickle })) });
    }
  }];
}

// ---------- 쇼핑·실적 ----------

const quarterName = (d) => `${d.slice(2, 4)}년 ${Number(d.slice(5, 7)) / 3}분기`;
const won = (v) => `${num(eok(v), eokDigits(v))}억원`;
const yoyHtml = (q) => (q.yoy === null ? (q.before === null ? '' : '전년 적자') : `<span class="${q.yoy >= 0 ? 'up' : 'down'}">${q.yoy > 0 ? '+' : ''}${num(q.yoy, 1)}%</span>`);

function company() {
  const id = state.company;
  const revenue = quarters(data.observations, id, 'revenue');
  const profit = quarters(data.observations, id, 'operating_income');
  const payRevenue = series(data.observations, { source: 'company_ir', entity: 'kakaopay', metric: '결제서비스 매출', granularity: 'quarter' });
  const base = latest(payRevenue);
  const filings = data.filings.filter((f) => f.company === id).slice(0, 12);
  const rows = revenue.map((r) => ({ ...r, profit: at(profit, r.date) }));

  const linkRows = data.config.linkages.map((l) => ({ ...l, r: latest(quarters(data.observations, l.company, 'revenue')), p: latest(quarters(data.observations, l.company, 'operating_income')) }));
  const linkTable = `<div class="scroll"><table class="wrap"><thead><tr><th>기업</th><th>뮤즈와의 연결</th><th>먼저 움직일 숫자</th><th>실적에서 확인할 항목</th><th class="n">최근 분기 매출</th><th class="n">최근 분기 영업이익</th></tr></thead><tbody>
    ${linkRows.map((l) => `<tr><td><b>${esc(companyName(l.company))}</b></td><td>${esc(l.link)}<br>${link(l.url, l.evidence)}</td><td>${esc(l.watch)}</td><td>${esc(l.confirm)}</td>
      ${[l.r, l.p].map((q) => `<td class="n">${q ? `${won(q.value)}<br>${yoyHtml(q)} <small>${quarterName(q.date)}</small>` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  const html = `${panel('이용 변화가 실적으로 이어지는 길', '연결은 공식 발표로 확인된 것만 적었습니다. 매출에 얼마나 반영됐는지는 아직 확인된 숫자가 없습니다. 증감률은 전년 동기 대비입니다.', linkTable)}
    <div class="filters">${chips('company', data.config.companies.map((c) => [c.id, c.name]))}</div>
    <div class="two">
      ${panel(`${companyName(id)} 분기 매출`, '연결 기준, 억원', rows.length ? canvas('c-rev', '분기 매출') : empty(sourceState(sourceOf('opendart'), today()), ''))}
      ${panel(`${companyName(id)} 분기 영업이익`, '연결 기준, 억원', rows.length ? canvas('c-op', '분기 영업이익') : empty(sourceState(sourceOf('opendart'), today()), ''))}
    </div>
    ${table('financials', `${companyName(id)} 분기 실적`, [
      ['분기', (r) => r.date, (r) => quarterName(r.date)],
      ['매출(억원)', (r) => eok(r.value), (r) => num(eok(r.value), eokDigits(r.value)), 'n'],
      ['매출 전년비(%)', (r) => r.yoy ?? '', yoyHtml, 'n'],
      ['영업이익(억원)', (r) => (r.profit ? eok(r.profit.value) : ''), (r) => (r.profit ? num(eok(r.profit.value), eokDigits(r.profit.value)) : ''), 'n'],
      ['영업이익 전년비(%)', (r) => r.profit?.yoy ?? '', (r) => (r.profit ? yoyHtml(r.profit) : ''), 'n'],
      ['누적 매출(억원)', (r) => ytd(id, 'revenue', r.date) ?? '', (r) => numOrBlank(ytd(id, 'revenue', r.date)), 'n'],
      ['누적 영업이익(억원)', (r) => ytd(id, 'operating_income', r.date) ?? '', (r) => numOrBlank(ytd(id, 'operating_income', r.date)), 'n'],
      ['구분', (r) => (r.status === 'observed' ? '공시 값' : r.note), null],
      ['출처', (r) => r.url, (r) => link(r.url, 'DART 원문')],
    ], rows, { sort: { column: 0, direction: -1 }, note: '4분기는 연간에서 3분기 누적을 뺀 계산값입니다. 전년비는 같은 보고서에 실린 비교값을 씁니다.' })}
    <div class="two">
      ${panel('카카오페이 추가 매출 계산', '실제 측정값이 아니라 가정을 넣어 보는 계산기입니다.', base ? `
        <div class="calc"><label>순증 거래액 (억원)<input id="s-tpv" type="number" min="0" inputmode="decimal"></label>
        <label>가정 실효 수수료율 (%)<input id="s-fee" type="number" min="0" step="0.01" inputmode="decimal"></label></div>
        <p id="s-out" class="result" aria-live="polite">두 값을 넣으면 계산합니다.</p>
        <p class="foot">기준: ${quarterName(base.date)} 결제서비스 매출 ${won(base.value)} (${esc(base.note)}) · ${link(base.url, 'DART 원문')}</p>` : empty('기준 매출 없음', ''))}
      ${panel(`${companyName(id)} 최근 공시`, '최근 60일', filings.length ? `<ul class="filings">${filings.map((f) => `<li><time>${f.date.slice(4, 6)}.${f.date.slice(6)}</time>${link(f.url, f.title)}</li>`).join('')}</ul>` : empty('최근 공시 없음', ''))}
    </div>
    ${inputPanels()}`;

  return [html, () => {
    const draw = (cid, list, color) => barChart(cid, {
      labels: list.map((q) => quarterName(q.date).replace('년 ', '.').replace('분기', 'Q')), values: list.map((q) => eok(q.value)), unit: '억원', color,
      format: (v, axis) => (axis ? num(v) : `${num(v, Math.abs(v) < 1000 ? 1 : 0)}억원`),
      footer: (i) => `${list[i].yoy === null ? '전년비 없음' : `전년 동기 대비 ${list[i].yoy > 0 ? '+' : ''}${num(list[i].yoy, 1)}%`}\n출처 OpenDART ${list[i].status === 'observed' ? '' : `(${list[i].note})`}`,
    });
    draw('c-rev', revenue, '--muse');
    draw('c-op', profit, '--series-3');
    drawInputCharts();
    const out = document.getElementById('s-out');
    const update = () => {
      const s = sensitivity(document.getElementById('s-tpv').value, document.getElementById('s-fee').value, base.value);
      out.innerHTML = s ? `추가 매출 <b>${num(eok(s.revenueKrw), 1)}억원</b>, 기준 분기 결제서비스 매출의 <b>${num(s.share, 1)}%</b>` : '두 값을 넣으면 계산합니다.';
    };
    ['s-tpv', 's-fee'].forEach((i) => document.getElementById(i)?.addEventListener('input', update));
  }];
}

const ytd = (entity, metric, date) => {
  const p = at(series(data.observations, { source: 'opendart', entity, metric, granularity: 'ytd' }), date);
  return p ? eok(p.value) : null;
};
const numOrBlank = (v) => (v === null ? '' : num(v, Math.abs(v) < 1000 ? 1 : 0));

function inputPanels() {
  const { recommendations, payments, ads } = data.tables;
  const rates = recommendationRates(recommendations);
  const diff = (r) => (r.previous ? delta(r.previous.diff, (v) => `${num(v, 1)}%p`) : '비교 가능한 이전 표본 없음');
  const recommended = rates.length ? table('recommendations', '고정 질문 표본 추천률', [
    ['날짜', (r) => r.date], ['앱', (r) => appName(r.app)], ['질문 묶음', (r) => r.sampleSet], ['판매처', (r) => r.seller],
    ['상위 3위 등장률(%)', (r) => r.rate, (r) => num(r.rate, 1), 'n'], ['질문 수', (r) => r.questions, null, 'n'],
    ['직전 표본 대비', (r) => r.previous?.diff ?? '', diff],
  ], rates, { sort: { column: 0, direction: -1 }, note: '정해 둔 질문에 대한 답변 표본입니다. 전체 이용자의 추천 빈도나 광고 노출이 아닙니다.' })
    : panel('고정 질문 표본 추천률', '', empty('입력된 표본 없음', '같은 질문을 주기적으로 물어본 결과를 <code>data/manual/recommendations.csv</code>에 넣으면 판매처별 상위 3위 등장률을 계산합니다.'));
  const common = (key, name) => [['날짜', (r) => r.period_date], [name, (r) => r[key]]];
  const n = (key) => [(r) => Number(r[key]), (r) => num(Number(r[key])), 'n'];
  const paid = payments.length ? table('payments', '뮤즈 경유 결제', [...common('merchant', '가맹점'), ['결제 건수', ...n('paid_orders')], ['환불 건수', ...n('refund_orders')],
    ['순거래액(억원)', (r) => eok(Number(r.net_tpv_krw)), (r) => num(eok(Number(r.net_tpv_krw)), 2), 'n'], ['출처', (r) => r.source_url, (r) => link(r.source_url, '원문')]], payments, { sort: { column: 0, direction: -1 } })
    : panel('뮤즈 경유 결제', '', empty('가맹점 집계 없음', `주문·정산 데이터에서 뮤즈 채널로 표시된 건만 넣을 수 있습니다. ${esc(data.config.payment_open.date ? `결제 개방일 ${data.config.payment_open.date}` : data.config.payment_open.note)} ${link(data.config.payment_open.url, '공식 발표')}`));
  const ad = ads.length ? table('ads', '뮤즈 광고', [...common('advertiser', '광고주'), ['지면', (r) => r.placement], ['노출', ...n('impressions')], ['클릭', ...n('clicks')],
    ['집행액(억원)', (r) => eok(Number(r.spend_krw)), (r) => num(eok(Number(r.spend_krw)), 2), 'n'], ['출처', (r) => r.source_url, (r) => link(r.source_url, '원문')]], ads, { sort: { column: 0, direction: -1 } })
    : panel('뮤즈 광고', '', empty('광고주 집계 없음', '뮤즈 지면으로 구분된 집행 데이터만 넣습니다. Instagram·Facebook 집행액으로 대신하지 않습니다.'));
  return `${recommended}<div class="two">${paid}${ad}</div>${inputCharts().map(([title, list]) => panel(title, '입력된 자료의 날짜별 합계입니다.',
    `<div class="two">${list.map((c) => `<div><h3 class="sub">${c.name}</h3>${canvas(c.id, c.name, true)}</div>`).join('')}</div>`)).join('')}`;
}

/** 결제·광고 입력이 있을 때만 그래프를 만든다. */
function inputCharts() {
  const { payments, ads } = data.tables;
  const count = (unit) => ({ unit, format: (v, axis) => `${num(v)}${axis ? '' : unit}` });
  const krw = { unit: '억원', scale: 1e-8, format: (v, axis) => `${num(v, 2)}${axis ? '' : '억원'}` };
  return [
    payments.length && ['뮤즈 경유 결제 추이', [
      { id: 'c-orders', name: '결제 건수', rows: payments, field: 'paid_orders', ...count('건') },
      { id: 'c-tpv', name: '순거래액', rows: payments, field: 'net_tpv_krw', ...krw }]],
    ads.length && ['뮤즈 광고 추이', [
      { id: 'c-impressions', name: '노출', rows: ads, field: 'impressions', ...count('회') },
      { id: 'c-spend', name: '집행액', rows: ads, field: 'spend_krw', ...krw }]],
  ].filter(Boolean);
}

function drawInputCharts() {
  inputCharts().flatMap(([, list]) => list).forEach((c) => {
    const points = dailyTotals(c.rows, c.field).map((p) => ({ ...p, value: p.value * (c.scale ?? 1) }));
    lineChart(c.id, { days: rangeDays(latest(points).date, 'all', points[0].date), unit: c.unit, format: c.format, source: '집계 입력값', y: { beginAtZero: true }, items: [{ name: c.name, color: '--muse', points }] });
  });
}

// ---------- 데이터 상태 ----------

const timeText = (t) => (t ? t.slice(0, 16).replace('T', ' ') : '');

function status() {
  const badge = (s) => {
    const text = sourceState(s, today());
    const kind = { 정상: 'good', 지연: 'warn', '일부 실패': 'warn', '요청 실패': 'bad', '접근 권한 없음': 'bad' }[text] ?? 'idle';
    return `<span class="badge ${kind}">${{ good: '●', warn: '▲', bad: '✕', idle: '○' }[kind]} ${text}</span>`;
  };
  const result = (s) => (s.result === 'manual' ? '직접 입력' : timeText(s.last_attempt));
  return [table('sources', '출처별 상태', [
    ['출처', (s) => s.label], ['상태', (s) => sourceState(s, today()), badge], ['마지막 수집 시도', result],
    ['마지막 정상 관측', (s) => s.last_period], ['마지막 저장 시각', (s) => timeText(s.last_fetched)],
    ['저장된 값', (s) => s.count, (s) => num(s.count), 'n'],
    ['비고', (s) => [s.message, s.public ? '' : '유료 원본은 공개 페이지에 싣지 않습니다'].filter(Boolean).join(' · '), null, 'long'],
  ], data.sources, { note: `화면 데이터 생성 ${timeText(data.generated_at)} (한국시간)` }),
  () => {}];
}

// ---------- 실행 ----------

const VIEWS = { home, global, company, status };

function render() {
  destroyCharts();
  tables = {};
  document.querySelectorAll('[data-tab]').forEach((b) => {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const [html, draw] = VIEWS[state.tab]();
  view.innerHTML = html;
  draw();
}

function download(id) {
  const { columns, rows, file } = tables[id];
  const blob = new Blob([toCsv(columns.map((c) => c[0]), rows.map((r) => columns.map((c) => c[1](r))))], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `muse-dashboard-${file}-${data.today}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.tab) window.location.hash = b.dataset.tab;
  else if (b.dataset.set) { state[b.dataset.set] = b.dataset.value; render(); }
  else if (b.dataset.csv) download(b.dataset.csv);
  else if (b.dataset.sort) {
    const t = tables[b.dataset.sort];
    const column = Number(b.dataset.column);
    t.sort = { column, direction: t.sort?.column === column ? -t.sort.direction : 1 };
    document.getElementById(`t-${b.dataset.sort}`).innerHTML = tableHtml(b.dataset.sort);
  } else if (b.id === 'theme') {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    b.textContent = dark ? '밝게' : '어둡게';
    render();
  }
});
view.addEventListener('change', (e) => {
  if (e.target.dataset.set) { state[e.target.dataset.set] = e.target.value; render(); }
});

function readHash() {
  const tab = window.location.hash.slice(1);
  state.tab = TABS[tab] ? tab : 'home';
  if (data) render();
}
window.addEventListener('hashchange', readHash);

document.getElementById('tabs').innerHTML = Object.entries(TABS).map(([id, name]) => `<button type="button" data-tab="${id}">${name}</button>`).join('');
try {
  const response = await fetch(`${import.meta.env.BASE_URL}data/dashboard.json`, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  data = await response.json();
  document.getElementById('asof').textContent = `${timeText(data.generated_at)} 갱신${data.includes_private ? ' · 비공개 데이터 포함(로컬 전용)' : ''}`;
  const stale = addDays(data.today, 2) < today();
  document.getElementById('stale').hidden = !stale;
  readHash();
} catch (error) {
  view.innerHTML = empty('데이터를 불러오지 못했습니다', `잠시 뒤 새로고침해 주세요. (${esc(error.message)})`);
}
