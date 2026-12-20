"""Forter 공개 API 의 AI 에이전트 주문 자료. Forter 고객사 거래만 집계한 값이며 건수와 총액은 공개되지 않는다. API 키가 필요 없다."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from .common import ROOT, SourceError, get_json, now_iso, obs, read_csv, upsert, write_rows

API = "https://intelligence.forter.com/api/v2/ai-agent-commerce"
PAGE = "https://ai.forter.com/agentic-commerce"
PATH = ROOT / "data" / "observations" / "forter.csv"
# ChatGPT 는 프로토콜 결제와 에이전트 모드를 합쳐 센다(Forter 화면과 같은 기준).
AGENTS = {
    "ALL_AGENTS": "all_agents", "MUSE": "muse", "OPENAI": "chatgpt", "CHATGPT_AGENT": "chatgpt", "GROK_BOT": "grok",
    "INSTINCT": "instinct", "CLAUDE_DUET": "claude_duet", "GOOGLE": "google",
}
VERTICALS = {"travel", "physical", "digital", "food_delivery"}
INDEX = "agent_orders_index"


def row(metric, entity, day, value, unit, granularity="day", note="") -> dict:
    return obs(metric=metric, entity=entity, country="ww", granularity=granularity, period_date=day, value=value, unit=unit,
               source="forter", source_url=PAGE, observed_at=now_iso(), note=note)


def total(items, day_key, value_key) -> dict:
    """(날짜, 에이전트)별 합계. 모르는 에이전트가 나타나면 빠뜨리지 않고 오류로 알린다."""
    out = defaultdict(float)
    for x in items:
        if x["segment"] not in AGENTS:
            raise SourceError(f"처음 보는 에이전트: {x['segment']}")
        out[x[day_key], AGENTS[x["segment"]]] += float(x[value_key])
    return out


def weekly_values(report: dict) -> dict:
    """완결된 주의 평균 주문액. API 는 날짜 없이 값만 주므로, 같은 순서의 결제 방식 비중을 주별 표와 맞춰 본 뒤 날짜를 붙인다."""
    _, scraped, amounts = (t["values"] for t in report["kpis"]["trends"])
    weeks = [w for w in report["widgets"]["checkoutType"]["chartData"]["weekly"]
             if w["checkoutType"] == "screen_scraping" and w["isFullWeek"]]
    if not len(weeks) == len(scraped) == len(amounts) or any(abs(w["pctOfOrders"] - s) > 0.06 for w, s in zip(weeks, scraped)):
        raise SourceError("평균 주문액의 주를 확인할 수 없습니다")
    return {w["week"]: a for w, a in zip(weeks, amounts)}


def parse(report: dict, muse: dict) -> list[dict]:
    try:
        start = date.fromisoformat(report["window"]["start"])
        last = (date.fromisoformat(report["window"]["endExclusive"]) - timedelta(days=1)).isoformat()
        widgets = report["widgets"]
        base_end = (start + timedelta(days=6)).isoformat()
        base = f"{start.isoformat()}~{base_end} 전체 에이전트 하루 평균 = 1"
        # 7일 평균이라 첫 6일은 일부 날짜만 들어간 값이다. 기준 주가 채워진 날부터 쓴다.
        rows = [row(INDEX, agent, day, round(v, 3), "배", note=base)
                for (day, agent), v in total(widgets["growth"]["chartData"]["series"], "day", "multipleOfFirstWeek").items()
                if day >= base_end]

        weekly = widgets["agentMix"]["chartData"]["weekly"]
        full = {w["week"]: w["isFullWeek"] for w in weekly}
        shares = total(weekly, "week", "pctOfAgenticOrders")
        for week, complete in full.items():
            mine = {agent: v for (w, agent), v in shares.items() if w == week}
            if abs(sum(mine.values()) - 100) > 0.5:
                raise SourceError(f"{week} 주 점유율 합이 100이 아닙니다")
            if not complete and week != max(full):  # 조회 기간 앞쪽에서 잘린 주는 이전에 저장한 완결값을 지킨다
                continue
            rows += [row("agent_order_share", agent, week, round(v, 2), "%", "week", "" if complete else "집계 중")
                     for agent, v in mine.items()]

        for entity, source in (("all_agents", report), ("muse", muse)):
            rows += [row("agent_order_value", entity, week, v, "달러", "week") for week, v in weekly_values(source).items()]
        rows += [row("agent_order_value_90d", v["vertical"], last, v["avgOrderValueUsd"], "달러", note="최근 90일")
                 for v in widgets["orderValue"]["chartData"]["byVertical"] if v["vertical"] in VERTICALS]
        rows += [row("agent_asia_share", AGENTS[r["segment"]], last, r["pctOfSegmentOrders"], "%", note="최근 90일")
                 for r in widgets["whereAgentsShop"]["chartData"]["byRegion"]
                 if r["continent"] == "as" and r["segment"] in ("ALL_AGENTS", "MUSE")]
    except (KeyError, TypeError, ValueError) as exc:
        raise SourceError(f"응답 형식이 다릅니다 ({type(exc).__name__})") from exc
    return rows


def collect(cfg: dict, path=PATH) -> dict:
    rows = parse(get_json("GET", API, timeout=40), get_json("GET", API, timeout=40, params={"agents": "MUSE"}))
    # 주문 배수는 조회할 때마다 기준 주가 바뀌므로 통째로 교체한다. 나머지는 날짜별로 쌓는다.
    stored = read_csv(path)
    index = [r for r in rows if r["metric"] == INDEX]
    state = lambda items: {(r["period_date"], r["entity"], r["value"], r["note"]) for r in items if r["metric"] == INDEX}
    changed = 0
    if state(stored) != state(index):
        write_rows(path, [r for r in stored if r["metric"] != INDEX] + index)
        changed = len(index)
    changed += upsert(path, [r for r in rows if r["metric"] != INDEX])
    print(f"  {len(rows)}행, 마지막 날짜 {max(r['period_date'] for r in index)}")
    return {"changed": changed, "failed_parts": [], "message": ""}
