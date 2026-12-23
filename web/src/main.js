import './style.css';
import {
  addDays, ageMix, at, changes, dailyTotals, growth, growthPoints, latest, latestSet, rangeDays, rankChange, ratio, recommendationRates, series, sharedGrowth, sourceState, toCsv,
  weeklyCross,
} from './calc.js';
import { approx, destroyCharts, lineChart, shortDate } from './charts.js';

const view = document.getElementById('view');
const TABS = { home: '국내 이용', growth: '이용자 성장', shopping: '쇼핑·결제', ads: '광고', global: '해외', status: '데이터 상태' };
const COLORS = { muse: '--muse', pickle: '--pickle', muse_pay: '--series-3', muse_shopping: '--muse', pickle_shopping: '--pickle', muse_ads: '--series-4', all_agents: '--ink-2', chatgpt: '--series-3', grok: '--series-4', instinct: '--series-5' };
const PLATFORMS = { 'ios+android': 'iOS+Android', ios: 'iOS', android: 'Android', naver: '네이버 검색' };
const STATUS = { observed: '관측', off_chart: '차트 밖', not_listed: '스토어 미등록' };
const state = { tab: 'home', range: '30', app: 'all', country: 'us', dau: null };
let data;
let tables = {};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v, digits = 0) => v.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const eok = (v) => v / 1e8;
const link = (url, text) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
const appName = (id) => ['apps', 'agent_apps', 'order_agents', 'verticals'].flatMap((k) => data.config[k]).find((a) => a.id === id)?.name ?? id;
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
const reviewSeries = (app, country) => series(data.observations, { metric: 'review_count', entity: app, country });
const reported = (topic) => data.tables.reported.filter((r) => r.topic === topic);
const figure = (metric, subject) => data.tables.reported.filter((r) => r.metric === metric && (!subject || r.subject === subject)).sort((a, b) => b.period_date.localeCompare(a.period_date))[0];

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
const dot = (id) => `<i class="dot" style="background:var(${COLORS[id] ?? '--ink-3'})"></i>`;
const empty = (title, text) => `<div class="empty"><strong>${title}</strong><p>${text}</p></div>`;
const legend = (items) => `<p class="legend">${items.map((i) => `<span>${dot(i.id)}${esc(i.name)}</span>`).join('')}</p>`;

function panel(title, note, body) {
  return `<section class="panel"><header><h2>${title}</h2>${note ? `<p>${note}</p>` : ''}</header>${body}</section>`;
}

const canvas = (id, label, small = false) => `<div class="chart${small ? ' small' : ''}"><canvas id="${id}" role="img" aria-label="${esc(label)}"></canvas></div>`;

function eventList(days, events = data.config.events) {
  const shown = events.map((e, n) => ({ ...e, n: n + 1 })).filter((e) => days.includes(e.date));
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

const METRICS = { dau: 'DAU', wau: 'WAU', mau: 'MAU', app_store_rank: 'App Store 무료 순위', search_index: '상대 검색 지수', search_intent: '쇼핑·결제·광고 검색 지수', review_count: '누적 평가 수', review_average: '평균 평점', installs_floor: '설치 구간 하한', ratio: '뮤즈÷피클 DAU',
  agent_orders_index: '에이전트 주문 배수(7일 평균)', agent_order_share: '에이전트 주문 점유율(주별)', agent_order_value: '평균 주문 금액(주별)', agent_order_value_90d: '업종별 평균 주문 금액(90일)', agent_asia_share: '주문 중 아시아 비중(90일)' };
const metricName = (m) => METRICS[m] ?? m;
const entityName = (id) => [...data.config.search_groups, ...data.config.intent_groups].find((g) => g.id === id)?.name ?? appName(id);

function observationTable(id, rows, days) {
  const inRange = rows.filter((o) => o.period_date >= days[0] && o.period_date <= days[days.length - 1]);
  const shown = (o) => (o.value === undefined ? rankText({ value: null, status: o.status, sample: o.sample_size }) : approx(o.note) + num(Number(o.value), Number.isInteger(Number(o.value)) ? 0 : 2));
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
  const all = data.observations.filter((o) => o.country === 'kr' && ['dau', 'app_store_rank', 'search_index', 'review_count'].includes(o.metric)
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
  const reviews = data.config.apps.map((a) => ({ a, s: reviewSeries(a.id, 'kr') }));
  const mix = ageMix(data.tables.reported, '피클');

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
    card('한국 App Store 누적 평가 수', `<div class="pair">${reviews.map(({ a, s }) => `<div><h4>${dot(a.id)}${a.name}</h4>${s.length ? value(num(latest(s).value), '개', true) : ''}<ul>${deltaLines(s, (v) => `${num(v)}개`)}</ul></div>`).join('')}</div>`,
      latest(reviews[0].s) ? `${latest(reviews[0].s).date} · ${link(latest(reviews[0].s).url, 'Apple 조회 API')}` : ''),
  ];

  const html = `<div class="filters">${rangeChips()}${appSelect()}${options.length ? select('dau', 'DAU 출처', options.map((o) => [o.id, o.label]), option.id) : ''}</div>
    <div class="cards">${cards.join('')}</div>
    ${panel('국내 DAU', `${esc(label)} 추정치. 관측이 없는 날은 선을 잇지 않았습니다.`, option ? legend(apps()) + canvas('c-dau', '국내 DAU 추이') + eventList(days) : empty('관측 없음', ''))}
    <div class="two">
      ${panel('뮤즈÷피클 DAU 비율', '두 앱의 관측일이 같은 날만 계산합니다.', canvas('c-ratio', '뮤즈 나누기 피클 비율'))}
      ${panel('한국 App Store 무료 순위', '1위가 위쪽입니다. 첫 수집일부터 쌓입니다.', legend(apps()) + canvas('c-rank', '한국 App Store 순위 추이'))}
    </div>
    ${agentApps()}
    ${usersPanel(mix)}
    <div class="two">
      ${panel('한국 App Store 평가 수', '누적 값입니다. 하루에 늘어난 만큼이 새 이용자의 반응입니다.', legend(apps()) + canvas('c-review-ios', '한국 App Store 누적 평가 수'))}
      ${panel('Google Play 평가 수', `전 세계 합계입니다. 설치 구간은 ${apps().map((a) => `${a.name} ${installText(a.id)}`).join(', ')}입니다.`, legend(apps()) + canvas('c-review-play', 'Google Play 전 세계 누적 평가 수'))}
    </div>
    ${panel('네이버 검색 관심도', '상대 검색 지수(최고값=100). 검색량이나 이용자 수가 아닙니다.', shownSearch.length
      ? legend(shownSearch) + canvas('c-search', '네이버 상대 검색 지수 추이')
      : empty(searchState, '<code>NAVER_API_HUB_CLIENT_ID</code>, <code>NAVER_API_HUB_CLIENT_SECRET</code>이 필요합니다.'))}
    ${splitPanel('성별 검색 관심도', data.config.genders, 'gender', shownSearch, '성별마다')}
    ${splitPanel('연령대별 검색 관심도', data.config.ages, 'age', shownSearch, '연령대마다')}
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
      [['gender', data.config.genders], ['age', data.config.ages]].forEach(([kind, parts]) => splitGroups(shownSearch, kind, parts).forEach((p) => draw(`c-${kind}-${p.id}`, p.groups)));
    }
    drawReviews('c-review-ios', 'kr', 'App Store', days);
    drawReviews('c-review-play', 'ww', 'Google Play', days);
  }];
}

const splitGroups = (groups, kind, parts) => parts
  .map((p) => ({ ...p, groups: groups.map((g) => ({ ...g, points: searchSeries(g.id, `search_index_${kind}_${p.id}`) })).filter((g) => g.points.length) }))
  .filter((p) => p.groups.length);

function splitPanel(title, parts, kind, groups, each) {
  const shown = splitGroups(groups, kind, parts);
  if (!shown.length) return '';
  return panel(title, `${each} 따로 최고값을 100으로 맞춘 지수입니다. 그래프끼리 높낮이를 비교하거나 이용자 비중으로 읽을 수 없습니다.`,
    `${legend(groups)}<div class="multiples">${shown.map((p) => `<div><h3 class="sub">${p.name}</h3>${canvas(`c-${kind}-${p.id}`, `${p.name} 검색 지수`, true)}</div>`).join('')}</div>`);
}

function installText(app) {
  const p = latest(series(data.observations, { metric: 'installs_floor', entity: app }));
  return p ? `${num(p.value / 10000)}만 회 이상` : '확인 안 됨';
}

function drawReviews(id, country, source, days) {
  lineChart(id, {
    days, unit: '개', source, events: data.config.events, y: { beginAtZero: true },
    format: (v, axis) => (axis ? (v >= 10000 ? `${num(v / 10000, v % 10000 ? 1 : 0)}만` : num(v)) : `${num(v)}개`),
    items: apps().map((a) => ({ name: a.name, color: COLORS[a.id], points: reviewSeries(a.id, country) })),
  });
}

/** 항목 이름, 막대, 숫자를 한 줄에 적는 그래프. 비중은 100%를, 금액은 max 를 막대 끝으로 잡는다. */
function bars(rows, color, caption, { max = 100, text = (v) => `${num(v, 1)}%` } = {}) {
  return `<table class="bars"><caption>${caption}</caption><tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th>
    <td><i style="width:${Math.max(0, Math.min(100, (r.value / max) * 100))}%;background:var(${r.color ?? color})"></i></td><td class="n">${text(r.value)}</td></tr>`).join('')}</tbody></table>`;
}

const regionName = (c) => ({ kr: '한국', us: '미국', ww: '전 세계', 해외: '해외' }[c] ?? c);
const figureText = (r) => `${num(Number(r.value), Number.isInteger(Number(r.value)) ? 0 : String(r.value).split('.')[1].length)}${r.unit}`;

function reportedTable(id, title, rows, note) {
  return table(id, title, [
    ['지표', (r) => r.metric], ['대상', (r) => r.subject], ['지역', (r) => regionName(r.country)], ['기간', (r) => r.period],
    ['기준일', (r) => r.period_date, null, 'csv-only'],
    ['값', (r) => Number(r.value), (r) => `<b>${figureText(r)}</b>`, 'n'], ['단위', (r) => r.unit, null, 'csv-only'],
    ['조사기관', (r) => r.publisher, (r) => link(r.source_url, r.publisher)], ['참고', (r) => r.note, null, 'long'],
    ['출처 링크', (r) => r.source_url, () => '', 'csv-only'],
  ], rows, { note });
}

function usersPanel(mix) {
  const rows = reported('users').filter((r) => r.country === 'kr' && (state.app === 'all' || r.subject === appName(state.app)));
  const source = (metric) => data.tables.reported.find((r) => r.metric === metric && r.subject === '피클' && r.period === mix.period && r.publisher === mix.publisher);
  const age = mix && state.app !== 'muse' ? panel('피클 이용자 연령대', `${esc(mix.period)} 월간 이용자 ${num(Number(source('월간 이용자(MAU)').value))}명 기준, ${esc(mix.publisher)}.`,
    `${bars(mix.rows, '--pickle', '월간 이용자 중 비중')}<p class="foot">보도된 20대 이용자 수, 20·30대 비중, 20~40대 비중에서 계산했습니다. ${link(source('20·30대 비중').source_url, '20·30대 비중 기사')} · ${link(source('20~40대 비중').source_url, '20~40대 비중 기사')}</p>`) : '';
  return age + reportedTable('users', '국내 이용자 수치', rows, '기사에 실린 조사 결과입니다. 조사기관마다 표본이 달라 같은 날의 값도 두 배 가까이 차이 납니다. 같은 기관끼리만 비교하세요.');
}

/** 뮤즈·피클과 경쟁하는 앱의 한국 순위. */
function agentApps() {
  const makers = { muse: '메타', pickle: '피클' };
  const rows = [...data.config.apps.map((a) => ({ ...a, maker: makers[a.id], kind: '에이전트 앱' })), ...data.config.agent_apps]
    .map((a) => ({ ...a, s: rankSeries(a.id, 'kr'), reviews: latest(reviewSeries(a.id, 'kr')) }));
  const change = (r) => {
    const c = changes(r.s);
    return c?.recent ? `${shortDate(c.recent.base.date)} 대비 ${rankDeltaText(c.now, c.recent.base)}` : '이전 관측 없음';
  };
  return table('agent-apps', '한국 AI 앱 순위 비교', [
    ['앱', (r) => r.name, (r) => `<b>${esc(r.name)}</b>`], ['운영사', (r) => r.maker], ['구분', (r) => r.kind],
    ['무료 순위', (r) => latest(r.s)?.value ?? '', (r) => `<b>${rankText(latest(r.s))}</b>`],
    ['변화', (r) => change(r).replace(/<[^>]+>/g, ''), change],
    ['누적 평가 수', (r) => r.reviews?.value ?? '', (r) => (r.reviews ? num(r.reviews.value) : ''), 'n'], ['관측일', (r) => latest(r.s)?.date ?? ''],
  ], rows, { sort: { column: 3, direction: 1 }, note: 'App Store 기준이며 매일 자동 수집합니다. 제미나이와 챗GPT는 에이전트 기능을 쓰는 이용자만 따로 구분할 수 없습니다.' });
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

// ---------- 이용자 성장 ----------

const signed = (v) => `${v > 0 ? '+' : ''}${num(v, 1)}%`;
const coloured = (v, text = signed(v)) => `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : 'flat'}">${text}</span>`;

/** 일별 표의 증감률 칸. 하루 간격이 아니면 며칠 만의 변화인지와 하루 평균을 함께 적는다. */
function growthCell(p) {
  if (!p) return '';
  if (!p.base) return '첫 관측';
  const about = approx(p.note) || approx(p.base.note);
  return p.days === 1 ? `${about}${coloured(p.pct)} 전일 대비` : `${about}${coloured(p.pct)} ${p.days}일 전 대비, 하루 평균 ${signed(p.perDay)}`;
}

/** 조사기관·지표·앱이 같은 값끼리 이어 성장률을 붙인다. */
function reportedGrowth(metrics) {
  const groups = new Map();
  reported('users').filter((r) => r.country === 'kr' && metrics.includes(r.metric)).forEach((r) => {
    const key = [r.metric, r.subject, r.publisher].join('|');
    groups.set(key, [...(groups.get(key) ?? []), { ...r, date: r.period_date, value: Number(r.value) }]);
  });
  return [...groups.values()].flatMap((list) => growth(list.sort((a, b) => a.date.localeCompare(b.date))));
}

const growthTable = (id, title, metrics, note) => table(id, title, [
  ['기간', (r) => r.date, (r) => esc(r.period)], ['앱', (r) => r.subject, (r) => `${dot(r.subject === '뮤즈' ? 'muse' : 'pickle')}${esc(r.subject)}`],
  ['지표', (r) => r.metric], ['조사기관', (r) => r.publisher, (r) => link(r.source_url, r.publisher)],
  ['값', (r) => r.value, (r) => `<b>${approx(r.note)}${num(r.value)}${r.unit}</b>`, 'n'],
  ['직전 발표 대비(%)', (r) => r.pct ?? '', (r) => (r.base ? `${approx(r.note) || approx(r.base.note)}${coloured(r.pct)} (${esc(r.base.period)})` : '첫 발표')],
  ['참고', (r) => r.note, null, 'long'], ['출처 링크', (r) => r.source_url, () => '', 'csv-only'],
], reportedGrowth(metrics), { sort: { column: 0, direction: -1 }, note });

function growthView() {
  const { option, muse = [], pickle = [] } = dauFor('kr');
  const launch = data.config.pickle_launch;
  const events = [launch, ...data.config.events];
  const days = rangeDays(data.today, 'all', launch.date);
  const daily = { muse: growth(muse), pickle: growth(pickle) };
  const same = sharedGrowth(pickle, muse);
  const dates = [...new Set([...pickle, ...muse].map((p) => p.date))];
  const share = ratio(muse, pickle);
  const weekly = reportedGrowth(['주간 이용자(WAU)']);
  const wau = (subject, publisher) => weekly.filter((r) => r.subject === subject && r.publisher === publisher);
  const WISE = '와이즈앱·리테일';
  const firms = [['피클', WISE, '--pickle'], ['뮤즈', WISE, '--muse'], ['피클', '모바일인덱스', '--series-3']]
    .map(([subject, publisher, color]) => ({ name: `${subject} (${publisher})`, color, points: wau(subject, publisher) })).filter((f) => f.points.length);
  const wise = [['pickle', '피클'], ['muse', '뮤즈']].map(([id, name]) => ({ id, name, r: latest(wau(name, WISE)) }));
  const launches = { pickle: launch.date, muse: data.config.events[0].date };
  const weekGrowth = wise.map(({ id, name }) => ({ name, color: COLORS[id], points: growthPoints(wau(name, WISE), { launch: launches[id], every: 7 }) }));
  const dayGrowth = [['pickle', pickle], ['muse', muse]].map(([id, points]) => ({ name: appName(id), color: COLORS[id], points: growthPoints(points, { launch: launches[id] }) }));
  const span = (items, step) => {
    const all = items.flatMap((s) => s.points.map((p) => p.date)).sort();
    return all.length ? rangeDays(all.at(-1), 'all', all[0]).filter((_, i) => i % step === 0) : [];
  };
  const weekDays = span(weekGrowth, 7);
  const dayDays = span(dayGrowth, 1);
  const both = legend(['pickle', 'muse'].map((id) => ({ id, name: appName(id) })));
  const installs = ['피클', '뮤즈'].map((name) => ({ name, r: figure('설치자', name) }));
  const weeks = weekly.length ? rangeDays(weekly.map((r) => r.date).sort().at(-1), 'all', weekly.map((r) => r.date).sort()[0]).filter((_, i) => i % 7 === 0) : [];
  const label = option?.label ?? '';
  const first = pickle[0];

  const cards = [
    card('같은 기간 하루 이용자 성장률', same
      ? `<div class="pair">${[['pickle', same.a], ['muse', same.b]].map(([id, g]) => `<div><h4>${dot(id)}${appName(id)}</h4><p class="value small">${signed(g.pct)}</p><ul><li>하루 평균 ${signed(g.perDay)}</li><li>${num(g.base.value)} → ${num(g.value)}명</li></ul></div>`).join('')}</div>` : empty('비교할 수 없음', '두 앱의 날짜가 같은 값이 2일 이상 필요합니다.'),
    same ? `${shortDate(same.from)}~${shortDate(same.to)} · ${esc(label)}` : ''),
    card('주간 이용자', `<div class="pair">${wise.map(({ id, name, r }) => `<div><h4>${dot(id)}${name}</h4>${r ? `<p class="value small">${approx(r.note)}${num(r.value / 10000, 1)}<span>만 명</span></p><ul><li>${esc(r.period)}</li><li>직전 주 대비 ${r.base ? coloured(r.pct) : '관측 없음'}</li></ul>` : '<p>관측 없음</p>'}</div>`).join('')}</div>`, wise[0].r ? link(wise[0].r.source_url, WISE) : ''),
    card('누적 설치자', `<div class="pair">${installs.map(({ name, r }) => `<div><h4>${dot(name === '뮤즈' ? 'muse' : 'pickle')}${name}</h4>${r ? `<p class="value small">${approx(r.note)}${num(Number(r.value) / 10000)}<span>만 명</span></p><ul><li>${esc(r.period)} 기준</li></ul>` : ''}</div>`).join('')}</div>`, installs[0].r ? link(installs[0].r.source_url, installs[0].r.publisher) : ''),
  ];

  const html = `<p class="notice"><b>두 앱 모두 이용자 수를 직접 공개하지 않습니다.</b> 조사기관이 표본으로 추정한 값 중 기사에 실린 날짜만 모았습니다. 조사기관마다 같은 날의 값이 두 배 넘게 차이 나므로 성장률은 같은 기관의 값끼리만 계산합니다.</p>
    <div class="cards">${cards.join('')}</div>
    <div class="two">
    ${panel('주간 이용자 성장률', `직전 주보다 몇 % 늘었는지입니다. ${WISE} 추정. 뮤즈가 출시된 12.7~12.13 주는 출시 전 주와 비교하게 되어 뺐습니다.`, weekDays.length ? both + canvas('c-week-growth', '피클과 뮤즈 주간 이용자의 직전 주 대비 증감률') : empty('관측 없음', ''))}
    ${panel('하루 이용자 성장률', '하루 평균 몇 % 늘었는지입니다. 발표가 며칠 건너뛴 구간은 그 사이의 하루 평균으로 계산하고 점선으로 이었습니다.', dayDays.length ? both + canvas('c-day-growth', '피클과 뮤즈 하루 이용자의 하루 평균 증감률') : empty('관측 없음', ''))}
    </div>
    ${panel('하루 이용자, 피클 출시 이후', first ? `${esc(label)}. 피클은 ${shortDate(launch.date)} 출시 뒤 ${shortDate(first.date)}부터 발표된 값이 있습니다. 점선은 발표되지 않은 날을 건너뛴 구간입니다.` : '', option ? legend(['pickle', 'muse'].map((id) => ({ id, name: appName(id) }))) + canvas('c-growth', '피클과 뮤즈 하루 이용자 추이') + eventList(days, events) : empty('관측 없음', ''))}
    ${table('growth-daily', '일별 이용자와 성장률', [
    ['날짜', (d) => d],
    ...['pickle', 'muse'].flatMap((id) => [
      [`${appName(id)} 이용자`, (d) => at(daily[id], d)?.value ?? '', (d) => { const p = at(daily[id], d); return p ? `<b>${approx(p.note)}${num(p.value)}명</b>` : ''; }, 'n'],
      [`${appName(id)} 증감률(%)`, (d) => at(daily[id], d)?.pct ?? '', (d) => growthCell(at(daily[id], d))],
    ]),
    ['뮤즈÷피클(%)', (d) => at(share, d)?.value ?? '', (d) => { const p = at(share, d); return p ? `${num(p.value, 1)}%` : ''; }, 'n'],
    ['출처', (d) => (at(pickle, d) ?? at(muse, d)).url, (d) => link((at(pickle, d) ?? at(muse, d)).url, '기사')],
  ], dates, { sort: { column: 0, direction: -1 }, note: '앞서 발표된 날과 비교한 값입니다. 간격이 하루가 아니면 하루 평균 성장률을 함께 적었습니다.' })}
    ${panel('주간 이용자', '한 주 동안 한 번이라도 쓴 사람입니다. 조사기관마다 값이 달라 같은 기관끼리만 비교하세요.', firms.length ? `<p class="legend">${firms.map((f) => `<span><i class="dot" style="background:var(${f.color})"></i>${esc(f.name)}</span>`).join('')}</p>${canvas('c-weekly', '피클과 뮤즈 주간 이용자 추이')}` : empty('관측 없음', ''))}
    ${growthTable('growth-weekly', '주별 이용자와 신규 설치', ['주간 이용자(WAU)', '주간 평균 하루 이용자', '주간 신규 설치'], '괄호 안은 비교한 기간입니다. 이름을 누르면 정렬됩니다.')}
    ${growthTable('growth-installs', '설치자와 월별 수치', ['설치자', '신규 설치', '월간 이용자(MAU)'], '설치자는 앱이 깔린 스마트폰 이용자의 누적 추정치이고, 신규 설치는 그 달에 새로 설치된 건수입니다.')}`;
  return [html, () => {
    if (weekDays.length) lineChart('c-week-growth', { days: weekDays, weekly: '로 끝난 주', unit: '%', bars: true, format: (v, axis) => (axis ? `${num(v)}%` : signed(v)), source: WISE, y: { beginAtZero: true }, items: weekGrowth, detail: (p) => `${num(p.base.value)} → ${num(p.level)}명` });
    if (dayDays.length) lineChart('c-day-growth', { days: dayDays, unit: '%', bridge: true, format: (v, axis) => (axis ? `${num(v)}%` : signed(v)), source: label, y: { beginAtZero: true }, items: dayGrowth, detail: (p) => `${p.days === 1 ? '전일 대비' : `${p.days}일간 하루 평균`}, ${num(p.base.value)} → ${num(p.level)}명` });
    if (option) lineChart('c-growth', { days, unit: '명', format: people, source: label, events, bridge: true, y: { beginAtZero: true }, items: [['pickle', pickle], ['muse', muse]].map(([id, points]) => ({ name: appName(id), color: COLORS[id], points })) });
    if (firms.length) lineChart('c-weekly', { days: weeks, weekly: '로 끝난 주', unit: '명', format: people, source: '각 조사기관', bridge: true, y: { beginAtZero: true }, items: firms });
  }];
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
  const all = data.observations.filter((o) => o.country === state.country && ['dau', 'app_store_rank', 'review_count', 'review_average'].includes(o.metric)
    && (o.metric !== 'dau' || `${o.source}|${o.platform}` === option?.id) && (state.app === 'all' || o.entity === state.app));
  const days = rangeDays(data.today, state.range, all.map((o) => o.period_date).sort()[0]);
  const name = countryName(state.country);
  const html = `${table('countries', '국가별 App Store 순위와 평가 수', [
    ['국가', (r) => countryName(r.code)], ...apps().flatMap((a) => rankColumns(a.id)),
    ...apps().map((a) => [`${a.name} 평가 수`, (r) => latest(reviewSeries(a.id, r.code))?.value ?? '', (r) => (latest(reviewSeries(a.id, r.code)) ? num(latest(reviewSeries(a.id, r.code)).value) : ''), 'n']), ['관측일', (r) => latest(r.muse)?.date ?? ''],
  ], rows, { note: '차트 밖은 앱이 있지만 100위 안에 없는 경우, 스토어 미등록은 Apple 조회 결과가 0건인 경우입니다.' })}
    <div class="filters">${rangeChips()}${select('country', '국가', [...codes, ...(hasWorld ? ['ww'] : [])].map((c) => [c, countryName(c)]))}${appSelect()}${options.length ? select('dau', 'DAU 출처', options.map((o) => [o.id, o.label]), option.id) : ''}</div>
    <div class="two">
      ${panel(`${name} App Store 무료 순위`, '1위가 위쪽입니다.', legend(apps()) + canvas('c-grank', `${name} 순위 추이`))}
      ${panel(`${name} DAU`, option ? esc(option.label) : '', option ? legend(apps()) + canvas('c-gdau', `${name} DAU 추이`)
        : empty(sourceState(sourceOf('similarweb'), today()), '해외 DAU는 유료 Similarweb 키가 있을 때 로컬 화면에서만 표시합니다. 순위로 이용자 수를 추정하지 않습니다.'))}
    </div>
    ${reportedTable('users-global', '해외 이용자 수치', reported('users').filter((r) => r.country !== 'kr'), '센서타워 추정치를 인용한 보도입니다. 지역과 기간이 같은 값끼리만 비교하세요.')}
    ${observationTable('global', all, days)}`;
  return [html, () => {
    drawRank('c-grank', state.country, days);
    if (option) {
      lineChart('c-gdau', { days, unit: '명', format: people, source: option.label, events: [], y: { beginAtZero: true }, items: apps().map((a) => ({ name: a.name, color: COLORS[a.id], points: a.id === 'muse' ? muse : pickle })) });
    }
  }];
}

// ---------- 쇼핑·결제, 광고 ----------

const figureCard = (title, r, extra = '') => card(title, r ? `${value(num(Number(r.value), Number.isInteger(Number(r.value)) ? 0 : 1), r.unit)}<ul><li>${regionName(r.country)} · ${esc(r.period)}</li>${extra ? `<li>${extra}</li>` : ''}</ul>` : empty('관측 없음', ''),
  r ? link(r.source_url, r.publisher) : '');

function intentChart(ids, title, note) {
  const groups = data.config.intent_groups.filter((g) => ids.includes(g.id)).map((g) => ({ ...g, points: searchSeries(g.id, 'search_intent') }));
  const shown = groups.filter((g) => g.points.length);
  const missing = groups.filter((g) => !g.points.length).map((g) => g.name);
  const days = rangeDays(data.today, state.range, shown.map((g) => g.points[0].date).sort()[0]);
  const html = panel(title, note, shown.length
    ? `${legend(shown)}${canvas('c-intent', title)}${eventList(days)}${missing.length ? `<p class="foot">${missing.join(', ')} 검색은 네이버가 값을 주지 않을 만큼 적습니다.</p>` : ''}`
    : empty('아직 검색량이 잡히지 않음', '네이버가 지수를 만들 만큼 검색되면 자동으로 나타납니다.'));
  return [html, () => shown.length && lineChart('c-intent', {
    days, unit: '지수 (최고값=100)', format: (v, axis) => num(v, axis ? 0 : 1), source: '네이버 검색어 트렌드', events: data.config.events,
    y: { min: 0, max: 100 }, items: shown.map((g) => ({ name: g.name, color: COLORS[g.id], points: g.points })),
  })];
}

const orderSeries = (metric, entity) => series(data.observations, { source: 'forter', metric, entity });
const section = (title, text) => `<header class="section"><h2>${title}</h2><p>${text}</p></header>`;
const dollars = (v) => `${num(v)}달러`;

/** 올해와 전년 발표값을 나란히 놓는 표. */
function visitTable() {
  const metric = 'AI 유입 방문의 우위';
  const now = latestSet(data.tables.reported, metric);
  const before = (r) => data.tables.reported.filter((x) => x.metric === metric && x.subject === r.subject && x.period_date < r.period_date)
    .sort((a, b) => b.period_date.localeCompare(a.period_date))[0];
  const old = now.map(before).find(Boolean);
  return table('ai-visits', 'AI를 거쳐 들어온 방문자의 구매 행동', [
    ['비교 항목', (r) => r.subject, (r) => `<b>${esc(r.subject)}</b>`],
    [now[0]?.period ?? '올해', (r) => Number(r.value), (r) => `<b>${figureText(r)}</b>`, 'n'],
    [old?.period ?? '전년', (r) => (before(r) ? Number(before(r).value) : ''), (r) => (before(r) ? figureText(before(r)) : '발표 없음'), 'n'],
    ['출처', (r) => r.source_url, (r) => link(r.source_url, r.publisher)],
  ], now, { note: '미국 소매 사이트에서 AI 링크로 들어온 방문을 그 밖의 방문과 비교한 값입니다.' });
}

/** 판매사가 자기 매장에 둔 에이전트의 효과. */
function sellerTable() {
  const rows = ['브랜드 에이전트 이용 고객의 건당 지출', '브랜드 에이전트 도입사의 매출 성장 속도', 'AI 이용 고객의 결제 금액'].map((m) => figure(m)).filter(Boolean);
  return table('seller', '브랜드 에이전트와 매출', [
    ['비교 항목', (r) => r.metric, (r) => `<b>${esc(r.metric)}</b>`], ['값', (r) => Number(r.value), (r) => `<b>${figureText(r)}</b>`, 'n'],
    ['비교 기준', (r) => r.note, null, 'long'], ['지역·기간', (r) => `${regionName(r.country)} · ${r.period}`],
    ['출처', (r) => r.source_url, (r) => link(r.source_url, r.publisher)],
  ], rows);
}

function shopping() {
  const open = data.config.payment_open;
  const [chart, draw] = intentChart(['muse_shopping', 'muse_pay', 'pickle_shopping'], '쇼핑·결제 검색 관심도', '국내 네이버 검색. 쇼핑·결제·광고 검색어 묶음 중 가장 높은 날을 100으로 둔 값이라 앱 이름 검색 지수와는 비교할 수 없습니다.');
  const { recommended, paid } = inputPanels();
  const named = (metric, ids) => ids.map((id) => ({ id, name: appName(id), points: orderSeries(metric, id) }));
  const orders = named('agent_orders_index', ['all_agents', 'muse']);
  const shares = named('agent_order_share', ['muse', 'chatgpt', 'grok', 'instinct']);
  const amounts = named('agent_order_value', ['all_agents', 'muse']);
  const has = [orders, shares, amounts].every((list) => list[0].points.length);
  const waiting = empty(sourceState(sourceOf('forter'), today()), '다음 수집부터 채워집니다.');
  const forter = has ? link(latest(orders[0].points).url, 'Forter') : '';
  const days = has ? rangeDays(data.today, state.range, orders[0].points[0].date) : [];
  const money = (rows) => ({ max: Math.max(1, ...rows.map((r) => r.value)), text: dollars });

  const total = latest(orders[0].points);
  const week = has ? changes(orders[0].points).week.change : null;
  const share = latest(shares[0].points);
  const asia = latest(orderSeries('agent_asia_share', 'all_agents'));
  const [amount, lastAmount] = [latest(amounts[0].points), amounts[0].points[amounts[0].points.length - 2]];
  const verticals = data.config.verticals.map((v) => ({ name: v.name, value: latest(orderSeries('agent_order_value_90d', v.id))?.value }))
    .filter((v) => v.value !== undefined);
  const compare = latestSet(data.tables.reported, '건당 주문 금액 비교').map((r) => ({ name: r.subject, value: Number(r.value), period: r.period, url: r.source_url, color: r.subject === '직접 구매' ? '--ink-3' : '--muse' }));
  const spend = latestSet(data.tables.reported, 'Link 에이전트 지출 구성').map((r) => ({ name: r.subject, value: Number(r.value), period: r.period, url: r.source_url }));
  const online = data.tables.reported.filter((r) => r.metric === '소매판매 중 온라인 비중').sort((a, b) => a.period_date.localeCompare(b.period_date));
  const [onlineFirst, onlineNow] = [online[0], latest(online)];
  const higher = (title, r, text) => card(title, r ? `${value(`+${num(Number(r.value))}`, '%')}<ul><li>${text}</li><li>${regionName(r.country)} · ${esc(r.period)}</li></ul>` : empty('관측 없음', ''), r ? link(r.source_url, r.publisher) : '');

  const html = `<p class="notice"><b>국내 결제 건수와 거래액은 아직 공개된 적이 없습니다.</b> ${esc(open.date ? `카카오페이 결제 개방일 ${open.date}` : open.note)} ${link(open.url, '공식 발표')}</p>
    <div class="cards">
      ${card('에이전트 주문량', has ? `${value(num(total.value, 1), '배')}<ul><li>${esc(total.note)}</li><li>7일 전 대비 ${week ? delta(week.diff, () => `${num(Math.abs(week.pct), 1)}%`) : '관측 없음'}</li></ul>` : waiting, has ? `${total.date} · ${forter} · 매일 자동` : '')}
      ${card('에이전트 주문 중 뮤즈', has ? `${value(num(share.value, 1), '%')}<ul><li>${shortDate(share.date)} 시작 주${share.note ? ` (${esc(share.note)})` : ''}</li><li>전 세계 고객사 기준</li>${asia ? `<li>전체 에이전트 주문 중 아시아 ${num(asia.value, 1)}%</li>` : ''}</ul>` : waiting, has ? `${forter} · 매일 자동` : '')}
      ${figureCard('뮤즈 이용자 중 쇼핑 이용', figure('주간 이용자 중 쇼핑 이용 비중'), '주간 이용자 기준')}
      ${card('P · 평균 주문 금액', has ? `${value(num(amount.value), '달러')}<ul><li>${shortDate(amount.date)} 시작 주, 전체 에이전트</li>${lastAmount ? `<li>직전 주 대비 ${delta(amount.value - lastAmount.value, dollars)}</li>` : ''}</ul>` : waiting, has ? `${forter} · 매주 자동` : '')}
      ${higher('Q · AI 유입 방문의 구매 전환율', figure('AI 유입 방문의 우위', '구매 전환율'), '그 밖의 방문과 비교')}
      ${higher('판매자 · 고객 건당 지출', figure('브랜드 에이전트 이용 고객의 건당 지출'), '브랜드 에이전트를 쓴 고객을 쓰지 않은 고객과 비교')}
    </div>
    <div class="filters">${rangeChips()}</div>

    ${section('에이전트 주문이 늘고 있는가', 'Forter 고객사에서 에이전트가 결제까지 끝낸 주문입니다. 건수와 총액은 공개되지 않고, 한국만 따로 볼 수 없습니다.')}
    <div class="two">
      ${panel('에이전트 주문량', has ? `7일 평균. ${esc(total.note)}.` : '', has ? legend(orders) + canvas('c-orders-index', '에이전트 주문량 추이') + eventList(days, data.config.shopping_events) : waiting)}
      ${panel('에이전트별 주문 점유율', '주별 주문 건수 기준, 전체 기간. 마지막 주는 집계 중일 수 있습니다.', has ? legend(shares) + canvas('c-order-share', '에이전트별 주문 점유율 추이') : waiting)}
    </div>
    ${spend.length ? panel('에이전트가 돈을 쓴 곳', `Stripe Link 지갑, ${esc(spend[0].period)}. 블랙프라이데이가 낀 주라 소매 비중이 평소보다 높을 수 있습니다.`, `${bars(spend, '--ink-3', '지출 금액 중 비중')}<p class="foot">${link(spend[0].url, 'Stripe 자료를 인용한 기사')}</p>`) : ''}

    ${section('P · 주문 금액이 커지는가', '에이전트 주문은 직접 구매보다 금액이 크지만 여행처럼 비싼 업종이 섞여 있습니다. 같은 상품을 더 비싸게 샀다는 뜻은 아닙니다.')}
    <div class="two">
      ${panel('주별 평균 주문 금액', '전체 기간. 완결된 주만 표시합니다.', has ? legend(amounts) + canvas('c-order-value', '주별 평균 주문 금액 추이') : waiting)}
      <div class="stack">
        ${compare.length ? panel('에이전트 주문과 직접 구매의 건당 금액', `${esc(compare[0].period)}. Forter 고객사 기준.`, `${bars(compare, '--muse', '평균 주문 금액', money(compare))}<p class="foot">${link(compare[0].url, 'Forter')}</p>`) : ''}
        ${panel('에이전트 주문의 업종별 금액', '최근 90일. Forter 고객사 기준.', verticals.length ? bars(verticals, '--ink-3', '평균 주문 금액', money(verticals)) : waiting)}
      </div>
    </div>

    ${section('Q · 살 확률이 높아지는가', 'AI를 거쳐 온 방문자가 더 많이 삽니다. 다만 살 마음이 있는 사람이 AI를 먼저 썼을 가능성도 있습니다.')}
    ${visitTable()}

    ${section('판매자 · 에이전트를 도입하면 더 파는가', '도입한 판매사의 실적이 더 좋지만, 원래 잘 팔던 곳이 먼저 도입했을 수도 있습니다. 에이전트를 파는 회사가 직접 낸 수치입니다.')}
    ${sellerTable()}

    ${section('국내는 어떤가', onlineNow ? `소매판매 중 온라인 비중은 ${esc(onlineNow.period)} ${num(Number(onlineNow.value), 1)}%입니다(${esc(onlineFirst.period)} ${num(Number(onlineFirst.value), 1)}%). 에이전트의 영향인지는 구분할 수 없습니다. ${link(onlineNow.source_url, `${onlineNow.publisher} 발표 보도`)}` : '')}
    ${chart}
    <div class="two">${paid}${recommended}</div>${inputChartPanels('payments')}
    ${reportedTable('shopping', '쇼핑·결제 발표 수치 전체', reported('shopping'), '공식 발표와 기사에 실린 값입니다. 조사마다 대상과 기준이 달라 서로 다른 조사끼리 비교할 수 없습니다.')}
    ${has ? observationTable('orders', data.observations.filter((o) => o.source === 'forter'), ['2026-09-01', data.today]) : ''}`;
  return [html, () => {
    draw();
    drawInputCharts('payments');
    if (!has) return;
    const items = (list) => list.map((s) => ({ name: s.name, color: COLORS[s.id], points: s.points }));
    const weeks = (list) => list[0].points.map((p) => p.date);
    const common = { source: 'Forter', y: { beginAtZero: true } };
    lineChart('c-orders-index', { ...common, days, unit: '배', format: (v, axis) => (axis ? num(v) : `${num(v, 2)}배`), events: data.config.shopping_events, items: items(orders) });
    lineChart('c-order-share', { ...common, days: weeks(shares), weekly: ' 시작 주', unit: '%', format: (v, axis) => `${num(v, axis ? 0 : 1)}%`, items: items(shares) });
    lineChart('c-order-value', { ...common, days: weeks(amounts), weekly: ' 시작 주', unit: '달러', format: (v, axis) => (axis ? num(v) : dollars(v)), items: items(amounts) });
  }];
}

function ads() {
  const status = data.config.ad_status;
  const [chart, draw] = intentChart(['muse_ads'], '뮤즈 광고 검색 관심도', '국내 네이버 검색. 쇼핑·결제·광고 검색어 묶음 중 가장 높은 날을 100으로 둔 값입니다.');
  const of = (metric) => latestSet(data.tables.reported, metric).map((r) => ({ name: r.subject, value: Number(r.value), url: r.source_url }));
  const spend = of('메타 자사 광고비 비중(2026년)');
  const cost = latestSet(data.tables.reported, '메타 자사 광고비 비중(2026년)')[0];
  const share = reported('ads').filter((r) => r.metric === '메타 자사 광고비 중 뮤즈 비중').sort((a, b) => a.period_date.localeCompare(b.period_date));
  const now = latest(share);
  const { ad } = inputPanels();
  const html = `<p class="notice"><b>${esc(status.text)}</b> (${status.date} ${link(status.url, '보도')}) ${esc(status.test)} ${link(status.test_url, '시험 내용')}</p>
    <div class="cards">
      ${figureCard('메타 자사 광고비 중 뮤즈', now, share.length > 1 ? `${esc(share[0].period)} ${num(Number(share[0].value))}%` : '')}
      ${figureCard('올해 전체 광고비 중 뮤즈', figure('메타 자사 광고비 비중(2026년)', '뮤즈'))}
      ${figureCard('뮤즈 광고 중 메타 지면 노출', figure('뮤즈 광고 중 메타 지면 노출 비중'), '인스타그램·페이스북 등 자사 지면')}
    </div>
    ${panel('메타가 자사 서비스를 알리는 데 쓴 광고비', `${esc(cost?.period)} 비중. ${esc(cost?.publisher)} 추정.`, bars(spend.map((r) => ({ ...r, color: r.name === '뮤즈' ? '--muse' : '--ink-3' })), '--muse', '메타 자사 광고비 중 비중'))}
    ${reportedTable('ads-reported', '광고 수치', reported('ads'), '메타가 뮤즈를 알리려고 쓴 광고입니다. 광고주가 뮤즈 안에 집행한 광고가 아닙니다.')}
    <div class="filters">${rangeChips()}</div>
    ${chart}
    ${ad}${inputChartPanels('ads')}`;
  return [html, () => { draw(); drawInputCharts('ads'); }];
}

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
    : panel('뮤즈 경유 결제', '', empty('가맹점 집계 없음', '가맹점의 주문·정산 자료에서 뮤즈로 들어온 건을 <code>data/manual/payments.csv</code>에 넣으면 건수와 거래액을 그립니다.'));
  const ad = ads.length ? table('ads', '뮤즈 광고', [...common('advertiser', '광고주'), ['지면', (r) => r.placement], ['노출', ...n('impressions')], ['클릭', ...n('clicks')],
    ['집행액(억원)', (r) => eok(Number(r.spend_krw)), (r) => num(eok(Number(r.spend_krw)), 2), 'n'], ['출처', (r) => r.source_url, (r) => link(r.source_url, '원문')]], ads, { sort: { column: 0, direction: -1 } })
    : panel('뮤즈 광고', '', empty('광고주 집계 없음', '뮤즈 지면으로 구분된 집행 데이터만 넣습니다. Instagram·Facebook 집행액으로 대신하지 않습니다.'));
  return { recommended, paid, ad };
}

const inputChartPanels = (kind) => inputCharts(kind).map(([title, list]) => panel(title, '입력된 자료의 날짜별 합계입니다.',
  `<div class="two">${list.map((c) => `<div><h3 class="sub">${c.name}</h3>${canvas(c.id, c.name, true)}</div>`).join('')}</div>`)).join('');

/** 결제·광고 입력이 있을 때만 그래프를 만든다. */
function inputCharts(kind) {
  const { payments, ads } = data.tables;
  const count = (unit) => ({ unit, format: (v, axis) => `${num(v)}${axis ? '' : unit}` });
  const krw = { unit: '억원', scale: 1e-8, format: (v, axis) => `${num(v, 2)}${axis ? '' : '억원'}` };
  return [
    kind === 'payments' && payments.length && ['뮤즈 경유 결제 추이', [
      { id: 'c-orders', name: '결제 건수', rows: payments, field: 'paid_orders', ...count('건') },
      { id: 'c-tpv', name: '순거래액', rows: payments, field: 'net_tpv_krw', ...krw }]],
    kind === 'ads' && ads.length && ['뮤즈 광고 추이', [
      { id: 'c-impressions', name: '노출', rows: ads, field: 'impressions', ...count('회') },
      { id: 'c-spend', name: '집행액', rows: ads, field: 'spend_krw', ...krw }]],
  ].filter(Boolean);
}

function drawInputCharts(kind) {
  inputCharts(kind).flatMap(([, list]) => list).forEach((c) => {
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

const VIEWS = { home, growth: growthView, shopping, ads, global, status };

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
