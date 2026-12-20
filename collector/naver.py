"""네이버 검색어 트렌드. 전체 구간을 한 요청으로 받아 통째로 교체한다."""
from __future__ import annotations

from datetime import timedelta

from .common import ROOT, SourceError, get_json, key, now_iso, obs, read_csv, secret, today_kst, write_rows

URL = "https://naverapihub.apigw.ntruss.com/search-trend/v1/search"
DOC = "https://api.ncloud-docs.com/docs/naver-api-hub-search-trend"
PATH = ROOT / "data" / "observations" / "naver_trend.csv"


def body(cfg: dict, end: str, ages: list[str] | None = None) -> dict:
    data = {
        "startDate": cfg["start_date"], "endDate": end,
        "timeUnit": "date",  # 공식 명세의 일간 값. "day" 는 허용값이 아니다.
        "keywordGroups": [{"groupName": g["name"], "keywords": g["keywords"]} for g in cfg["groups"]],
    }
    if ages:
        data["ages"] = ages
    return data


def parse(payload: dict, cfg: dict, metric: str, observed_at: str) -> list[dict]:
    ids = {g["name"]: g["id"] for g in cfg["groups"]}
    rows = []
    for result in payload.get("results") or []:
        if result.get("title") not in ids:
            raise SourceError(f"요청하지 않은 주제어: {result.get('title')}")
        for point in result.get("data") or []:
            rows.append(obs(
                metric=metric, entity=ids[result["title"]], country="kr", platform="naver", granularity="day",
                period_date=point["period"], value=point["ratio"], unit="지수", source="naver_trend",
                source_url=DOC, observed_at=observed_at,
                note=f"요청 구간 {payload.get('startDate')}~{payload.get('endDate')}, 최고값=100",
            ))
    return rows


def replace_metric(path, metric: str, rows: list[dict]) -> int:
    """지수는 요청마다 다시 100으로 환산되므로 이어 붙이지 않고 지표 전체를 교체한다."""
    current = read_csv(path)
    old = [r for r in current if r["metric"] == metric]
    if not rows or {(key(r), r["value"]) for r in old} == {(key(r), r["value"]) for r in rows}:
        return 0
    write_rows(path, [r for r in current if r["metric"] != metric] + rows)
    return len(rows)


def collect(cfg: dict, path=PATH) -> dict:
    cid, csecret = secret("NAVER_API_HUB_CLIENT_ID"), secret("NAVER_API_HUB_CLIENT_SECRET")
    if not (cid and csecret):
        raise SourceError("NAVER_API_HUB_CLIENT_ID / NAVER_API_HUB_CLIENT_SECRET 없음", "key_missing")
    ncfg = cfg["naver"]
    end = (today_kst() - timedelta(days=1)).isoformat()
    headers = {"X-NCP-APIGW-API-KEY-ID": cid, "X-NCP-APIGW-API-KEY": csecret, "Content-Type": "application/json"}

    def run(metric, ages=None):
        payload = get_json("POST", URL, headers=headers, json=body(ncfg, end, ages))
        return replace_metric(path, metric, parse(payload, ncfg, metric, now_iso()))

    changed, failed = run("search_index"), []
    for age in ncfg["ages"]:
        try:
            changed += run(f"search_index_age_{age['id']}", age["codes"])
        except SourceError as exc:
            failed.append(age["name"])
            print(f"  연령 {age['name']}: 실패 - {exc}")
    return {"changed": changed, "failed_parts": failed,
            "message": f"실패 연령대: {', '.join(failed)}" if failed else ""}
