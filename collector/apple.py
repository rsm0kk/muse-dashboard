"""Apple 공식 무료 앱 차트. API 키가 필요 없다."""
from __future__ import annotations

from email.utils import parsedate_to_datetime

from .common import KST, ROOT, SourceError, apps_in, get_json, obs, upsert

FEED = "https://rss.marketingtools.apple.com/api/v2/{country}/apps/top-free/100/apps.json"
LOOKUP = "https://itunes.apple.com/lookup"
PATH = ROOT / "data" / "observations" / "apple_rank.csv"


def parse_feed(payload: dict, country: str, apps: list[dict], listed=None) -> list[dict]:
    """listed(app) 는 차트 밖일 때만 호출한다. False 면 해당 국가 스토어에 앱이 없다는 뜻이다."""
    feed = payload.get("feed") or {}
    results = feed.get("results")
    if not isinstance(results, list) or not results or not all(r.get("id") for r in results):
        raise SourceError("순위 목록이 비었거나 형식이 다릅니다")
    if feed.get("country", country) != country:
        raise SourceError(f"요청 국가와 응답 국가가 다릅니다: {feed.get('country')}")
    try:
        updated = parsedate_to_datetime(feed["updated"]).astimezone(KST)
    except (KeyError, TypeError, ValueError) as exc:
        raise SourceError("feed.updated 를 해석할 수 없습니다") from exc
    ranks = {str(r["id"]): n for n, r in enumerate(results, 1)}
    rows = []
    for app in apps:
        rank = ranks.get(app["ios"])
        status = "observed"
        if rank is None:
            status = "not_listed" if listed and listed(app) is False else "off_chart"
        rows.append(obs(
            metric="app_store_rank", entity=app["id"], country=country, platform="ios", granularity="day",
            period_date=updated.date().isoformat(), value=rank, unit="위", source="apple_rss",
            source_url=FEED.format(country=country), observed_at=updated.isoformat(timespec="seconds"),
            status=status, sample_size=len(results),
        ))
    return rows


def lookup(app: dict, country: str):
    """Apple 조회 API 결과가 0건이면 False, 확인할 수 없으면 None."""
    try:
        data = get_json("GET", LOOKUP, params={"id": app["ios"], "country": country}, attempts=2)
        return int(data["resultCount"]) > 0
    except (SourceError, KeyError, TypeError, ValueError):
        return None


def collect(cfg: dict, path=PATH) -> dict:
    done, failed, changed = [], [], 0
    for country in (c["code"] for c in cfg["countries"]):
        try:
            payload = get_json("GET", FEED.format(country=country))
            rows = parse_feed(payload, country, apps_in(cfg, country), lambda app: lookup(app, country))
            changed += upsert(path, rows)
            done.append(country)
            print(f"  {country}: " + ", ".join(f"{r['entity']}={r['value'] or r['status']}" for r in rows)
                  + f" (출처 시각 {rows[0]['observed_at']}, {rows[0]['sample_size']}개)")
        except SourceError as exc:
            failed.append(country)
            print(f"  {country}: 실패 - {exc}")
    if not done:
        raise SourceError("모든 국가 요청 실패")
    return {"changed": changed, "failed_parts": failed,
            "message": f"실패 국가: {', '.join(failed)}" if failed else ""}
