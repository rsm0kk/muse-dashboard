"""여기 숫자는 모두 테스트용이다. 화면이나 배포 데이터로 들어가지 않는다."""
import copy
import json

from datetime import date, timedelta

import pytest

from collector import __main__ as cli
from collector import app_reviews, apple, build, common, forter, manual, naver, similarweb
from collector.common import SourceError, key, obs, read_csv, upsert

CFG = common.settings()


def feed(ids, updated="Sun, 20 Dec 2026 22:20:00 +0000", country="kr"):
    return {"feed": {"updated": updated, "country": country, "results": [{"id": i, "name": f"앱{i}"} for i in ids]}}


@pytest.fixture(autouse=True)
def no_secrets(monkeypatch):
    for name in common.SECRET_NAMES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(common.time, "sleep", lambda _: None)


# ---------- Apple ----------

def test_apple_rank_uses_id_position_and_kst_date():
    muse, pickle = apple.parse_feed(feed(["1", "6760173601", "6795790129"]), "kr", CFG["apps"])
    assert (muse["value"], pickle["value"]) == ("2", "3")
    assert muse["period_date"] == "2026-12-21"  # UTC 22:20 은 한국시간 다음 날 07:20
    assert muse["observed_at"] == "2026-12-21T07:20:00+09:00"


def test_apple_off_chart_and_not_listed_are_distinct_and_have_no_rank():
    off = apple.parse_feed(feed(["1", "2"]), "kr", CFG["apps"], lambda app: True)[0]
    unknown = apple.parse_feed(feed(["1", "2"]), "kr", CFG["apps"], lambda app: None)[0]
    missing = apple.parse_feed(feed(["1", "2"]), "kr", CFG["apps"], lambda app: False)[0]
    assert (off["status"], unknown["status"], missing["status"]) == ("off_chart", "off_chart", "not_listed")
    assert off["value"] == "" and off["sample_size"] == "2"


@pytest.mark.parametrize("payload", [{}, {"feed": {"results": []}}, feed(["1"], updated="?"), feed(["1"], country="us")])
def test_apple_bad_response_is_an_error_not_off_chart(payload):
    with pytest.raises(SourceError):
        apple.parse_feed(payload, "kr", CFG["apps"])


def test_one_country_failure_keeps_others_and_history(tmp_path, monkeypatch):
    path = tmp_path / "rank.csv"
    monkeypatch.setattr(apple, "lookup", lambda app, country: True)
    monkeypatch.setattr(apple, "get_json", lambda m, url, **k: feed(["6760173601"], country=url.split("/")[5]))
    apple.collect(CFG, path)
    before = {r["country"]: r for r in read_csv(path) if r["entity"] == "muse"}

    def second(method, url, **kwargs):
        country = url.split("/")[5]
        if country == "kr":
            raise SourceError("HTTP 500")
        return feed(["9", "6760173601"], updated="Mon, 21 Dec 2026 22:20:00 +0000", country=country)

    monkeypatch.setattr(apple, "get_json", second)
    result = apple.collect(CFG, path)
    rows = [r for r in read_csv(path) if r["entity"] == "muse"]
    assert result["failed_parts"] == ["kr"]
    assert [r for r in rows if r["country"] == "kr"] == [before["kr"]]
    assert len([r for r in rows if r["country"] == "us"]) == 2


# ---------- 저장소 ----------

def test_upsert_is_idempotent_and_keeps_latest_observation(tmp_path):
    path = tmp_path / "x.csv"
    row = apple.parse_feed(feed(["6760173601"]), "kr", CFG["apps"])[0]
    assert upsert(path, [row]) == 1
    content = path.read_bytes()
    assert upsert(path, [{**row, "fetched_at": "2099-01-01T00:00:00+09:00"}]) == 0
    assert path.read_bytes() == content
    newer = {**row, "value": "4", "observed_at": "2026-12-21T09:00:00+09:00"}
    assert upsert(path, [newer]) == 1
    assert upsert(path, [row]) == 0  # 더 오래된 관측은 최신값을 덮지 못한다
    assert [r["value"] for r in read_csv(path)] == ["4"]


def test_collector_exception_does_not_stop_other_sources(tmp_path, monkeypatch):
    class Ok:
        @staticmethod
        def collect(cfg):
            return {"changed": 1, "failed_parts": [], "message": ""}

    class Broken:
        @staticmethod
        def collect(cfg):
            raise KeyError("feed")

    monkeypatch.setattr(build, "STATUS", tmp_path / "status.json")
    monkeypatch.setattr(cli, "COLLECTORS", {"similarweb": Broken, "apple_rss": Ok, "naver_trend": naver})
    status = cli.collect()
    assert [status[s]["state"] for s in ("similarweb", "apple_rss", "naver_trend")] == ["failed", "ok", "key_missing"]


def test_http_retries_are_limited_and_secrets_hidden(monkeypatch):
    calls = []

    class Response:
        def __init__(self, code):
            self.status_code, self.text = code, "bad key SECRET123"

    monkeypatch.setenv("SIMILARWEB_API_KEY", "SECRET123")
    monkeypatch.setattr(common.requests, "request", lambda *a, **k: calls.append(1) or Response(503))
    with pytest.raises(SourceError):
        common.request("GET", "https://example.test")
    assert len(calls) == 3
    monkeypatch.setattr(common.requests, "request", lambda *a, **k: Response(400))
    with pytest.raises(SourceError) as error:
        common.request("GET", "https://example.test")
    assert "SECRET123" not in str(error.value)
    monkeypatch.setattr(common.requests, "request", lambda *a, **k: Response(401))
    with pytest.raises(SourceError) as error:
        common.request("GET", "https://example.test")
    assert error.value.state == "no_access"


# ---------- 네이버 ----------

def naver_payload(values):
    return {"startDate": "2026-11-01", "endDate": "2026-12-19", "results": [
        {"title": "뮤즈", "data": [{"period": d, "ratio": v} for d, v in values]}, {"title": "피클", "data": []}]}


def test_naver_sends_every_group_in_one_daily_request():
    body = naver.body(CFG["naver"], "2026-12-19", CFG["naver"]["groups"])
    assert body["timeUnit"] == "date" and body["startDate"] == CFG["naver"]["start_date"]
    assert len(body["keywordGroups"]) == 2 and "ages" not in body
    assert naver.body(CFG["naver"], "2026-12-19", CFG["naver"]["groups"], gender="f")["gender"] == "f"
    for groups in (CFG["naver"]["groups"], CFG["naver"]["intent_groups"]):  # 공식 한도: 묶음 5개, 묶음당 20개
        assert len(groups) <= 5 and all(len(g["keywords"]) <= 20 for g in groups)


def test_naver_replaces_whole_window_instead_of_splicing(tmp_path):
    path = tmp_path / "n.csv"
    cfg = CFG["naver"]["groups"]
    first = naver.parse(naver_payload([("2026-12-17", 50), ("2026-12-18", 100)]), cfg, "search_index", "2026-12-19T07:20:00+09:00")
    second = naver.parse(naver_payload([("2026-12-18", 40), ("2026-12-19", 100)]), cfg, "search_index", "2026-12-20T07:20:00+09:00")
    naver.replace_metric(path, "search_index", first)
    naver.replace_metric(path, "search_index_age_20s", [{**r, "metric": "search_index_age_20s"} for r in first])
    naver.replace_metric(path, "search_index", second)
    rows = read_csv(path)
    assert [(r["period_date"], r["value"]) for r in rows if r["metric"] == "search_index"] == [("2026-12-18", "40"), ("2026-12-19", "100")]
    assert len([r for r in rows if r["metric"] == "search_index_age_20s"]) == 2
    assert naver.replace_metric(path, "search_index", []) == 0  # 빈 응답은 기존 이력을 지우지 않는다
    assert len(read_csv(path)) == 4


# ---------- Similarweb ----------

def test_similarweb_never_sums_platforms_and_refetches_seven_days(tmp_path, monkeypatch):
    path, calls = tmp_path / "s.csv", []
    monkeypatch.setenv("SIMILARWEB_API_KEY", "k")
    cfg = copy.deepcopy(CFG)
    cfg["similarweb"]["countries"] = ["kr"]

    def fake(method, url, headers, params, timeout):
        calls.append(params)
        return {"meta": {"status": "success", "last_updated": "2026-12-19"}, "data": [{"date": "2026-12-18", "active_users": 10}]}

    monkeypatch.setattr(similarweb, "get_json", fake)
    similarweb.collect(cfg, path)
    assert {(r["entity"], r["platform"], r["value"]) for r in read_csv(path)} == {
        (a, p, "10") for a in ("muse", "pickle") for p in ("ios", "android")}
    assert calls[0]["start_date"] == cfg["similarweb"]["initial_start"]
    calls.clear()
    similarweb.collect(cfg, path)
    expected = (common.today_kst() - common.timedelta(days=7)).isoformat()
    assert {c["start_date"] for c in calls} == {expected} and len(read_csv(path)) == 4


# ---------- 앱 장터 평가 수 ----------

def test_review_counts_come_only_from_the_requested_app():
    app = CFG["apps"][0]
    found = {"trackId": int(app["ios"]), "userRatingCount": 12, "averageUserRating": 4.80089}
    rows = app_reviews.parse_apple({"results": [found]}, app, "kr")
    assert [(r["metric"], r["value"]) for r in rows] == [("review_count", "12"), ("review_average", "4.801")]
    assert app_reviews.parse_apple({"results": []}, app, "gb") == []  # 장터에 없으면 0으로 채우지 않는다
    for bad in ({}, {"results": [{**found, "trackId": 1}]}, {"results": [{"trackId": int(app["ios"])}]}):
        with pytest.raises(SourceError):
            app_reviews.parse_apple(bad, app, "kr")


def test_google_play_page_is_worldwide_and_layout_change_is_an_error():
    page = ('<script type="application/ld+json" nonce="x">{"aggregateRating":{"ratingCount":"345"}}</script>'
            '<div class="a">1,000만+</div><div class="b">다운로드</div>')
    rows = app_reviews.parse_play(page, CFG["apps"][0])
    assert [(r["metric"], r["value"], r["country"]) for r in rows] == [
        ("review_count", "345", "ww"), ("installs_floor", "10000000", "ww")]
    with pytest.raises(SourceError):
        app_reviews.parse_play("<html></html>", CFG["apps"][0])


# ---------- Forter ----------

def shift(day, n):
    return (date.fromisoformat(day) + timedelta(days=n)).isoformat()


def forter_report(start="2026-09-21", full=(True, False)):
    weeks = list(zip((start, shift(start, 7)), full))
    agents = (("MUSE", .5), ("OPENAI", .3), ("CHATGPT_AGENT", .2))
    return {
        "window": {"start": start, "endExclusive": shift(start, 8)},
        "kpis": {"trends": [{"values": []}, {"values": [60.1] * sum(full)}, {"values": [200.5] * sum(full)}]},
        "widgets": {
            "growth": {"chartData": {"series": [{"day": shift(start, n), "segment": s, "multipleOfFirstWeek": v}
                                                for n in range(8) for s, v in (("ALL_AGENTS", 1), *agents)]}},
            "agentMix": {"chartData": {"weekly": [{"week": w, "segment": s, "pctOfAgenticOrders": v * 100, "isFullWeek": f}
                                                  for w, f in weeks for s, v in agents]}},
            "checkoutType": {"chartData": {"weekly": [
                {"week": w, "checkoutType": "screen_scraping", "pctOfOrders": 60.14, "isFullWeek": f} for w, f in weeks]}},
            "orderValue": {"chartData": {"byVertical": [{"vertical": "travel", "avgOrderValueUsd": 500}]}},
            "whereAgentsShop": {"chartData": {"byRegion": [{"continent": "as", "segment": "ALL_AGENTS", "pctOfSegmentOrders": 5.5}]}},
        },
    }


def test_forter_merges_chatgpt_and_starts_after_the_base_week():
    rows = forter.parse(forter_report(), forter_report())
    index = [r for r in rows if r["metric"] == "agent_orders_index" and r["entity"] == "chatgpt"]
    assert [(r["period_date"], r["value"]) for r in index] == [("2026-09-27", "0.5"), ("2026-09-28", "0.5")]
    share = {(r["period_date"], r["entity"]): (r["value"], r["note"]) for r in rows if r["metric"] == "agent_order_share"}
    assert share["2026-09-21", "chatgpt"] == ("50.0", "") and share["2026-09-28", "muse"] == ("50.0", "집계 중")
    amounts = [(r["period_date"], r["value"]) for r in rows if r["metric"] == "agent_order_value" and r["entity"] == "muse"]
    assert amounts == [("2026-09-21", "200.5")]


def test_forter_truncated_first_week_is_not_stored():
    report = forter_report(full=(False, True))
    rows = forter.parse(report, report)
    assert {r["period_date"] for r in rows if r["metric"] in ("agent_order_share", "agent_order_value")} == {"2026-09-28"}


@pytest.mark.parametrize("problem", ["segment", "sum", "weeks", "shape"])
def test_forter_rejects_unexpected_responses(problem):
    bad = forter_report()
    if problem == "segment":
        bad["widgets"]["growth"]["chartData"]["series"][0]["segment"] = "NEW_AGENT"
    elif problem == "sum":
        bad["widgets"]["agentMix"]["chartData"]["weekly"][0]["pctOfAgenticOrders"] = 10
    elif problem == "weeks":
        bad["kpis"]["trends"][1]["values"] = [70]
    else:
        del bad["widgets"]
    with pytest.raises(SourceError):
        forter.parse(bad, forter_report())


def test_forter_index_is_replaced_but_weekly_history_stays(tmp_path, monkeypatch):
    path = tmp_path / "forter.csv"
    reports = iter([forter_report()] * 2 + [forter_report(start="2026-10-05")] * 2)
    monkeypatch.setattr(forter, "get_json", lambda *a, **k: next(reports))
    forter.collect(CFG, path)
    forter.collect(CFG, path)
    rows = common.read_csv(path)
    assert min(r["period_date"] for r in rows if r["metric"] == "agent_orders_index") == "2026-10-11"
    assert min(r["period_date"] for r in rows if r["metric"] == "agent_order_share") == "2026-09-21"


def test_other_ai_apps_are_tracked_only_in_korea():
    assert len(common.apps_in(CFG, "kr")) == len(CFG["apps"]) + len(CFG["agent_apps"])
    assert common.apps_in(CFG, "us") == CFG["apps"]


# ---------- 입력 CSV ----------

def test_manual_files_in_repository_are_valid():
    for name in manual.SCHEMAS:
        assert manual.load(name, CFG)[1] == []


@pytest.mark.parametrize("name,row,word", [
    ("payments", ["2026-12-18", "가맹점", "all", "1", "0", "100", "https://example.test"], "muse"),
    ("payments", ["2026-12-18", "가맹점", "muse", "1", "0", "100", ""], "source_url"),
    ("ads", ["2026-12-18", "광고주", "instagram", "1", "0", "100", "https://example.test"], "뮤즈 지면"),
    ("reported", ["news", "MAU", "뮤즈", "kr", "11월", "2026-11-30", "1", "명", "기관", "https://example.test", ""], "topic"),
    ("reported", ["users", "MAU", "뮤즈", "kr", "11월", "2026-11-30", "약 57만", "명", "기관", "https://example.test", ""], "숫자"),
    ("reported", ["users", "MAU", "뮤즈", "kr", "11월", "2026-11-30", "1", "명", "", "https://example.test", ""], "조사기관"),
    ("recommendations", ["2026-12-18", "muse", "s1", "q1", "뷰티", "", "올리브영", "1"], "rank"),
    ("dau_public", ["muse", "kr", "ios+android", "12/18", "1", "wiseapp_public", "https://example.test", ""], "YYYY-MM-DD"),
])
def test_manual_validator_rejects(name, row, word):
    errors = manual.check(name, [dict(zip(manual.SCHEMAS[name], row))], manual.SCHEMAS[name], CFG)
    assert len(errors) == 1 and word in errors[0]


def test_manual_validator_rejects_duplicates_and_wrong_header():
    row = dict(zip(manual.SCHEMAS["payments"], ["2026-12-18", "가맹점", "muse", "1", "0", "-100", "https://example.test"]))
    assert manual.check("payments", [row], None, CFG) == []  # 환불이 더 많으면 순거래액은 음수일 수 있다
    assert "중복" in manual.check("payments", [row, dict(row)], None, CFG)[0]
    assert "열 이름" in manual.check("payments", [], ["date"], CFG)[0]


# ---------- 빌드와 공개 검사 ----------

def test_validation_catches_bad_rows_and_private_sources(tmp_path):
    good = apple.parse_feed(feed(["6760173601"], updated="Sun, 20 Dec 2026 01:00:00 +0000"), "kr", CFG["apps"])
    assert build.validate_rows(good, CFG) == []
    bad = [{**good[0], "value": "0"}, {**good[1], "value": "101"}, good[0]]
    text = "\n".join(build.validate_rows(bad, CFG))
    assert "허용 범위" in text and "차트 밖" in text and "중복" in text
    private = obs(metric="dau", entity="muse", country="us", platform="ios", granularity="day", period_date="2026-12-01",
                  value=5, unit="명", source="similarweb", source_url="https://example.test")
    common.write_rows(tmp_path / "leak.csv", [private])
    assert any("공개할 수 없는 출처: similarweb" in e for e in build.gather(CFG, False, tmp_path)[1])


def test_public_check_blocks_secret_and_private_build(tmp_path, monkeypatch, capsys):
    (tmp_path / "data").mkdir()
    target = tmp_path / "data" / "dashboard.json"
    target.write_text(json.dumps({"includes_private": False, "observations": []}), encoding="utf-8")
    build.check_public(tmp_path)
    monkeypatch.setenv("SIMILARWEB_API_KEY", "SECRET123")
    (tmp_path / "app.js").write_text("const k='SECRET123'", encoding="utf-8")
    with pytest.raises(SystemExit) as error:
        build.check_public(tmp_path)
    assert "app.js" in str(error.value) and "SECRET123" not in str(error.value)
    (tmp_path / "app.js").unlink()
    target.write_text(json.dumps({"includes_private": True, "observations": [{"source": "similarweb"}]}), encoding="utf-8")
    with pytest.raises(SystemExit):
        build.check_public(tmp_path)


def test_stored_history_has_no_duplicate_keys():
    for path in build.OBS_DIR.glob("*.csv"):
        rows = read_csv(path)
        assert len({key(r) for r in rows}) == len(rows)
