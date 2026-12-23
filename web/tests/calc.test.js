// 여기 숫자는 모두 테스트용이다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, ageMix, changes, dailyTotals, latestSet, onCalendar, rangeDays, rankChange, ratio, recommendationRates, series, sourceState, toCsv,
  weeklyCross,
} from '../src/calc.js';

const points = (o) => Object.entries(o).map(([date, value]) => ({ date, value }));
const run = (start, values) => values.map((value, i) => ({ date: addDays(start, i), value }));

test('전일과 7일 전은 해당 달력일이 있을 때만 비교한다', () => {
  const a = changes(points({ '2026-12-08': 50, '2026-12-13': 80, '2026-12-15': 100 }));
  assert.equal(a.recent.kind, 'previous');
  assert.equal(a.recent.change.base, '2026-12-13');
  assert.equal(a.week.change.diff, 50);
  const b = changes(points({ '2026-12-14': 80, '2026-12-15': 100 }));
  assert.equal(b.recent.kind, 'day');
  assert.equal(b.recent.change.pct, 25);
  assert.equal(b.week.change, null);
  assert.equal(b.week.date, '2026-12-08');
  assert.equal(changes(points({ '2026-12-15': 1 })).recent, null);
});

test('기준값이 0이면 증감률을 비운다', () => {
  const { change } = changes(points({ '2026-12-14': 0, '2026-12-15': 10 })).recent;
  assert.deepEqual([change.diff, change.pct], [10, null]);
});

test('비율은 날짜가 같은 값만 계산한다', () => {
  const r = ratio(points({ '2026-12-10': 20, '2026-12-11': 30 }), points({ '2026-12-10': 80, '2026-12-12': 90 }));
  assert.deepEqual(r.map((p) => [p.date, p.value, p.gap]), [['2026-12-10', 25, -60]]);
});

test('7일 평균 추월은 두 앱 모두 연속 7일이 있을 때만 판단한다', () => {
  const muse = run('2026-12-10', [10, 10, 10, 10, 10, 10, 10, 200]);
  const pickle = run('2026-12-10', [20, 20, 20, 20, 20, 20, 20, 20]);
  assert.equal(weeklyCross(muse, pickle).points[0].date, '2026-12-16');
  assert.equal(weeklyCross(muse, pickle).crossed, '2026-12-17');
  assert.equal(weeklyCross(muse, pickle.filter((p) => p.date !== '2026-12-12')).points.length, 0);
});

test('순위는 작아질수록 상승이고 차트 밖에는 계단 수를 만들지 않는다', () => {
  assert.equal(rankChange({ value: 5 }, { value: 8 }).steps, 3);
  assert.equal(rankChange({ value: null }, { value: 8 }).left, true);
  assert.equal(rankChange({ value: 5 }, { value: null }).entered, true);
});

test('결측일은 null 로 남는다', () => {
  const days = rangeDays('2026-12-15', '7');
  assert.equal(days.length, 7);
  const cells = onCalendar(points({ '2026-12-13': 1, '2026-12-15': 2 }), days);
  assert.deepEqual(cells.map((c) => c?.value ?? null), [null, null, null, null, 1, null, 2]);
  assert.equal(rangeDays('2026-12-15', 'all', '2026-11-02').length, 44);
});

test('차트 밖 관측은 값이 null 이다', () => {
  const s = series([{ metric: 'app_store_rank', period_date: '2026-12-20', status: 'off_chart', sample_size: '100' }], { metric: 'app_store_rank' });
  assert.deepEqual([s[0].value, s[0].sample], [null, 100]);
});

test('추천률은 추천이 없던 질문도 분모에 넣고 같은 질문 묶음끼리만 비교한다', () => {
  const row = (period_date, question_id, rank, seller, sample_set = 'a') => ({ period_date, app: 'muse', sample_set, question_id, rank, seller });
  const r = recommendationRates([
    row('2026-12-01', 'q1', '1', '가'), row('2026-12-01', 'q2', '', ''),
    row('2026-12-08', 'q1', '3', '가'), row('2026-12-08', 'q2', '1', '가'), row('2026-12-08', 'q2', '4', '나'),
    row('2026-12-15', 'q1', '1', '가'),
  ]);
  const get = (d) => r.find((x) => x.date === d && x.seller === '가');
  assert.equal(get('2026-12-01').rate, 50);
  assert.equal(get('2026-12-08').previous.diff, 50);
  assert.equal(get('2026-12-15').previous, null);
  assert.equal(r.some((x) => x.seller === '나'), false);
});

test('입력 집계는 같은 날짜끼리만 더하고 빈 날을 만들지 않는다', () => {
  const rows = [['2026-12-19', '5'], ['2026-12-17', '1'], ['2026-12-19', '2']].map(([period_date, v]) => ({ period_date, v }));
  assert.deepEqual(dailyTotals(rows, 'v'), [{ date: '2026-12-17', value: 1 }, { date: '2026-12-19', value: 7 }]);
});

test('연령 구성은 합이 100이고 자료가 하나라도 없으면 만들지 않는다', () => {
  const row = (metric, value) => ({ metric, subject: '가', period: '11월', period_date: '2026-11-30', publisher: '기관', value: String(value) });
  const rows = [row('월간 이용자(MAU)', 1000), row('20대 이용자', 300), row('20·30대 비중', 60), row('20~40대 비중', 85)];
  assert.deepEqual(ageMix(rows, '가').rows.map((r) => r.value), [30, 30, 25, 15]);
  assert.equal(ageMix(rows.slice(1), '가'), null);
  // 새 달 자료가 일부만 있으면 다 갖춰진 지난달을 그대로 쓴다
  assert.equal(ageMix([...rows, { ...rows[1], period: '12월', period_date: '2026-12-31' }], '가').period, '11월');
  assert.equal(ageMix(rows, '나'), null);
});

test('비중 그래프는 가장 최근 조사 한 벌만 쓰고 주차를 섞지 않는다', () => {
  const row = (subject, period_date, publisher = '기관') => ({ metric: '점유율', subject, period: period_date, period_date, publisher, country: 'us' });
  const rows = [row('가', '2026-11-22'), row('나', '2026-11-22'), row('가', '2026-11-29'), row('나', '2026-11-29', '다른 기관')];
  assert.deepEqual(latestSet(rows, '점유율'), [rows[2]]);
  assert.deepEqual(latestSet(rows, '없는 지표'), []);
});

test('출처 상태를 구분한다', () => {
  const base = { result: 'ok', last_period: '2026-12-15', max_age_days: 3 };
  assert.equal(sourceState(base, '2026-12-18'), '정상');
  assert.equal(sourceState(base, '2026-12-19'), '지연');
  assert.equal(sourceState({ ...base, last_period: '' }, '2026-12-19'), '해당 기간 미관측');
  assert.deepEqual(['key_missing', 'no_access', 'failed'].map((result) => sourceState({ ...base, result }, '2026-12-18')), ['키 미설정', '접근 권한 없음', '요청 실패']);
});

test('CSV 는 쉼표와 따옴표를 보존한다', () => {
  assert.equal(toCsv(['a', 'b'], [['1,2', '말"'], [null, 3]]), '\uFEFFa,b\r\n"1,2","말"""\r\n,3\r\n');
});

test('성장률은 앞 관측과의 간격을 세고, 같은 기간끼리 비교한다', async () => {
  const { growth, sharedGrowth } = await import('../src/calc.js');
  const a = [{ date: '2026-12-01', value: 100 }, { date: '2026-12-03', value: 121 }, { date: '2026-12-04', value: 242 }];
  const g = growth(a);
  assert.equal(g[0].base, null);
  assert.equal(g[1].days, 2);
  assert.ok(Math.abs(g[1].pct - 21) < 1e-9 && Math.abs(g[1].perDay - 10) < 1e-9);
  const b = [{ date: '2026-12-03', value: 50 }, { date: '2026-12-04', value: 75 }, { date: '2026-12-05', value: 500 }];
  const s = sharedGrowth(a, b);
  assert.deepEqual([s.from, s.to, s.a.pct, s.b.pct], ['2026-12-03', '2026-12-04', 100, 50]);
  assert.equal(sharedGrowth(a, b.slice(0, 1)), null);
});

test('성장률 그래프는 출시 전 기준값과 간격이 다른 값을 뺀다', async () => {
  const { growthPoints } = await import('../src/calc.js');
  const s = [['2026-12-06', 10], ['2026-12-13', 100], ['2026-12-20', 150], ['2027-01-03', 600]].map(([date, value]) => ({ date, value }));
  const weekly = growthPoints(s, { launch: '2026-12-10', every: 7 });
  assert.deepEqual(weekly.map((p) => [p.date, p.value, p.level]), [['2026-12-20', 50, 150]]);
  const daily = growthPoints(s, { launch: '2026-12-10' });
  assert.deepEqual(daily.map((p) => p.date), ['2026-12-20', '2027-01-03']);
  assert.ok(Math.abs(daily[1].value - (4 ** (1 / 14) - 1) * 100) < 1e-9);
});
