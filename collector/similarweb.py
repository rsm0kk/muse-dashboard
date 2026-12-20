"""Similarweb 활성 사용자(유료). 원본은 공개 저장소에 올리지 않고 data/private 에만 둔다."""
from __future__ import annotations

from datetime import date, timedelta

from .common import ROOT, SourceError, get_json, obs, read_csv, secret, today_kst, upsert

URL = "https://api.similarweb.com/v5/app-analysis/apps/active-users"
DOC = "https://docs.similarweb.com/api-v5/api-reference/app-analysis-api/app-active-users"
PATH = ROOT / "data" / "private" / "similarweb.csv"
METRIC = {"daily": ("dau", "day"), "weekly": ("wau", "week"), "monthly": ("mau", "month")}


def targets(app: dict) -> list[tuple[str, str, str]]:
    """통합 앱 ID 가 확인된 경우에만 unified 를 쓰고, 아니면 OS 별로 나눠 받는다(합산하지 않는다)."""
    if app.get("similarweb_unified_id"):
        return [("unified", app["similarweb_unified_id"], "ios+android")]
    return [("apple", app["ios"], "ios"), ("google", app["android"], "android")]


def parse(payload: dict, app: dict, country: str, platform: str, granularity: str) -> list[dict]:
    meta = payload.get("meta") or {}
    if meta.get("status") and str(meta["status"]).lower() != "success":
        raise SourceError(f"Similarweb 오류: {meta.get('error_message')}")
    metric, unit = METRIC[granularity]
    return [obs(metric=metric, entity=app["id"], country=country, platform=platform, granularity=unit,
                period_date=p["date"], value=p["active_users"], unit="명", source="similarweb", source_url=DOC,
                observed_at=meta.get("last_updated"))
            for p in payload.get("data") or [] if p.get("active_users") is not None]


def collect(cfg: dict, path=PATH) -> dict:
    api_key = secret("SIMILARWEB_API_KEY")
    if not api_key:
        raise SourceError("SIMILARWEB_API_KEY 없음", "key_missing")
    scfg, today = cfg["similarweb"], today_kst()
    seen = {(r["metric"], r["entity"], r["platform"], r["country"]) for r in read_csv(path)}
    changed, done, failed, denied = 0, 0, [], False
    for granularity in scfg["granularities"]:
        for app in cfg["apps"]:
            for store, app_id, platform in targets(app):
                for country in scfg["countries"]:
                    start = date.fromisoformat(scfg["initial_start"])
                    if (METRIC[granularity][0], app["id"], platform, country) in seen:
                        start = today - timedelta(days=scfg["refresh_days"])  # 정정값 반영
                    params = {"app_id": app_id, "store": store, "country": country, "granularity": granularity,
                              "start_date": start.isoformat(), "end_date": (today - timedelta(days=1)).isoformat(),
                              "metrics": "active_users", "format": "json"}
                    try:
                        payload = get_json("GET", URL, headers={"api-key": api_key}, params=params, timeout=40)
                        changed += upsert(path, parse(payload, app, country, platform, granularity))
                        done += 1
                    except SourceError as exc:
                        denied = denied or exc.state == "no_access"
                        failed.append(f"{app['id']}/{platform}/{country}")
                        print(f"  {failed[-1]}: 실패 - {exc}")
                        if exc.state == "no_access" and not done:
                            raise  # 키 자체가 거부되면 나머지 요청을 보내지 않는다
    if not done:
        raise SourceError("모든 요청 실패", "no_access" if denied else "failed")
    return {"changed": changed, "failed_parts": failed, "message": f"실패 {len(failed)}건" if failed else ""}
