// 화면 계산. 날짜가 맞는 값끼리만 비교하고, 없는 값은 만들지 않는다.

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** 조건에 맞는 관측을 날짜순 [{date, value, ...}] 로 만든다. 값이 없는 상태(차트 밖)는 value=null. */
export function series(observations, match) {
  const keys = Object.keys(match);
  return observations
    .filter((o) => keys.every((k) => (o[k] ?? '') === match[k]))
    .map((o) => ({
      date: o.period_date, value: o.value === undefined ? null : Number(o.value), status: o.status,
      sample: o.sample_size ? Number(o.sample_size) : null, url: o.source_url, observedAt: o.observed_at, note: o.note,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export const latest = (s) => s[s.length - 1] ?? null;
export const at = (s, date) => s.find((p) => p.date === date) ?? null;

/** 두 점의 차이. 기준값이 0 이하면 증감률은 비운다. */
export function change(now, base) {
  if (!now || !base || now.value === null || base.value === null) return null;
  const diff = now.value - base.value;
  return { base: base.date, diff, pct: base.value > 0 ? (diff / base.value) * 100 : null };
}

/** 전일·7일 전은 해당 달력일이 있을 때만, 전일이 없으면 직전 관측과 비교한다. */
export function changes(s) {
  const now = latest(s);
  if (!now) return null;
  const day = at(s, addDays(now.date, -1));
  const previous = s[s.length - 2] ?? null;
  return {
    now,
    recent: day
      ? { kind: 'day', base: day, change: change(now, day) }
      : previous ? { kind: 'previous', base: previous, change: change(now, previous) } : null,
    week: { date: addDays(now.date, -7), base: at(s, addDays(now.date, -7)), change: change(now, at(s, addDays(now.date, -7))) },
  };
}

/** 바로 앞 관측과 비교한 증감률. 날짜 간격이 제각각이라 하루 평균(복리) 증감률을 함께 낸다. */
export function growth(s) {
  return s.map((p, i) => {
    const base = s[i - 1];
    if (!base || p.value === null || !(base.value > 0)) return { ...p, base: null };
    const days = daysBetween(base.date, p.date);
    return { ...p, base, days, pct: (p.value / base.value - 1) * 100, perDay: ((p.value / base.value) ** (1 / days) - 1) * 100 };
  });
}

/** 그래프에 쓸 증감률. 비교 기준이 출시 전인 값은 시작점이 너무 작아 뺀다. every 를 주면 간격이 그 날수인 값만 쓴다. */
export function growthPoints(s, { launch, every = null }) {
  return growth(s).filter((p) => p.base && p.base.date >= launch && (every === null || p.days === every))
    .map((p) => ({ ...p, value: every === null ? p.perDay : p.pct, level: p.value, note: [p.note, p.base.note].filter(Boolean).join(' ') }));
}

/** 두 앱의 값이 모두 있는 첫날부터 마지막 날까지, 같은 기간의 성장률. */
export function sharedGrowth(a, b) {
  const dates = a.filter((p) => p.value > 0 && at(b, p.date)?.value > 0).map((p) => p.date);
  if (dates.length < 2) return null;
  const [from, to] = [dates[0], dates[dates.length - 1]];
  const of = (s) => growth([at(s, from), at(s, to)])[1];
  return { from, to, a: of(a), b: of(b) };
}

/** 같은 날짜가 있는 값만 나눈다. */
export function ratio(a, b) {
  return a.flatMap((p) => {
    const q = at(b, p.date);
    if (!q || p.value === null || q.value === null || q.value <= 0) return [];
    return [{ date: p.date, value: (p.value / q.value) * 100, gap: p.value - q.value, status: 'derived' }];
  });
}

function weekAverage(s, end) {
  let sum = 0;
  for (let i = 0; i < 7; i += 1) {
    const p = at(s, addDays(end, -i));
    if (!p || p.value === null) return null;
    sum += p.value;
  }
  return sum / 7;
}

/** 두 앱 모두 연속 7일이 있는 날에만 7일 평균 비율을 계산하고, 처음 100%를 넘은 날을 찾는다. */
export function weeklyCross(a, b) {
  const points = a.flatMap((p) => {
    const x = weekAverage(a, p.date);
    const y = weekAverage(b, p.date);
    return x === null || y === null || y <= 0 ? [] : [{ date: p.date, value: (x / y) * 100 }];
  });
  return { points, crossed: points.find((p) => p.value > 100)?.date ?? null };
}

/** 순위는 숫자가 작아질수록 상승이다. */
export function rankChange(now, base) {
  if (!now || !base) return null;
  if (now.value !== null && base.value !== null) return { steps: base.value - now.value };
  if (now.value !== null) return { entered: true };
  if (base.value !== null) return { left: true };
  return { steps: null };
}

export function rangeDays(end, range, firstDate) {
  const start = range === 'all' ? (firstDate && firstDate < end ? firstDate : end) : addDays(end, -(Number(range) - 1));
  return Array.from({ length: daysBetween(start, end) + 1 }, (_, i) => addDays(start, i));
}

/** 달력 전체에 값을 놓는다. 관측이 없는 날은 null 로 남아 선이 끊긴다. */
export function onCalendar(s, days) {
  const map = new Map(s.map((p) => [p.date, p]));
  return days.map((d) => map.get(d) ?? null);
}

/** 고정 질문 표본에서 판매처별 상위 3위 등장률. 추천이 없던 질문도 분모에 넣는다. */
export function recommendationRates(rows) {
  const groups = new Map();
  for (const r of rows) {
    const id = [r.period_date, r.app, r.sample_set].join('|');
    if (!groups.has(id)) groups.set(id, { date: r.period_date, app: r.app, sampleSet: r.sample_set, questions: new Set(), hits: new Map() });
    const g = groups.get(id);
    g.questions.add(r.question_id);
    if (r.seller && Number(r.rank) <= 3) {
      if (!g.hits.has(r.seller)) g.hits.set(r.seller, new Set());
      g.hits.get(r.seller).add(r.question_id);
    }
  }
  const list = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date));
  return list.flatMap((g) => {
    const same = list.filter((h) => h.date < g.date && h.app === g.app && h.sampleSet === g.sampleSet
      && h.questions.size === g.questions.size && [...h.questions].every((q) => g.questions.has(q))).pop();
    return [...g.hits].map(([seller, hit]) => {
      const rate = (hit.size / g.questions.size) * 100;
      return {
        date: g.date, app: g.app, sampleSet: g.sampleSet, seller, rate, questions: g.questions.size,
        previous: same ? { date: same.date, diff: rate - ((same.hits.get(seller)?.size ?? 0) / same.questions.size) * 100 } : null,
      };
    }).sort((a, b) => b.rate - a.rate);
  });
}

/** 입력된 행을 날짜별로 더한다. 입력이 없는 날은 만들지 않는다. */
export function dailyTotals(rows, field) {
  const totals = new Map();
  rows.forEach((r) => totals.set(r.period_date, (totals.get(r.period_date) ?? 0) + Number(r[field])));
  return [...totals].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
}

/** 비중 그래프에 쓸 가장 최근 조사 한 벌. 기간, 조사기관, 지역이 같은 행만 묶어 서로 다른 주나 기관이 섞이지 않게 한다. */
export function latestSet(reported, metric) {
  const rows = reported.filter((r) => r.metric === metric);
  const top = rows.reduce((a, b) => (!a || b.period_date > a.period_date ? b : a), null);
  return top ? rows.filter((r) => ['period', 'period_date', 'publisher', 'country'].every((k) => r[k] === top[k])) : [];
}

/** 이용자 연령 구성. 보도된 비중끼리 빼서 만들며, 네 값이 모두 있는 가장 최근 기간만 쓴다. */
export function ageMix(reported, subject) {
  const dates = reported.filter((r) => r.subject === subject && r.metric === '20대 이용자').sort((a, b) => b.period_date.localeCompare(a.period_date));
  for (const { period, publisher } of dates) {
    const rows = ageMixFor(reported.filter((r) => r.publisher === publisher), subject, period);
    if (rows) return { period, publisher, rows };
  }
  return null;
}

function ageMixFor(reported, subject, period) {
  const get = (metric) => {
    const r = reported.find((x) => x.metric === metric && x.subject === subject && x.period === period);
    return r ? Number(r.value) : null;
  };
  const [total, twenties, under40, under50] = ['월간 이용자(MAU)', '20대 이용자', '20·30대 비중', '20~40대 비중'].map(get);
  if ([total, twenties, under40, under50].includes(null) || total <= 0) return null;
  const share = (twenties / total) * 100;
  return [['20대', share], ['30대', under40 - share], ['40대', under50 - under40], ['10대·50대 이상', 100 - under50]]
    .map(([name, value]) => ({ name, value }));
}

/** 출처 상태. 지연 여부는 보는 시점의 날짜로 판단한다. */
export function sourceState(source, today) {
  const fixed = { key_missing: '키 미설정', no_access: '접근 권한 없음', failed: '요청 실패', not_run: '수집 전' }[source.result];
  if (fixed) return fixed;
  if (!source.last_period) return '해당 기간 미관측';
  if (daysBetween(source.last_period, today) > source.max_age_days) return '지연';
  return source.result === 'partial' ? '일부 실패' : '정상';
}

export function toCsv(header, rows) {
  const cell = (v) => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
