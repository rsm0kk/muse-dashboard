"""앱 장터의 누적 평가 수와 설치 구간. 하루 증가분이 새 이용자의 반응 속도를 보여 준다. API 키가 필요 없다."""
from __future__ import annotations

import json
import re

from .common import ROOT, SourceError, apps_in, get_json, now_iso, obs, request, today_kst, upsert

APPLE = "https://itunes.apple.com/lookup"
PLAY = "https://play.google.com/store/apps/details"
APPLE_PATH = ROOT / "data" / "observations" / "apple_reviews.csv"
PLAY_PATH = ROOT / "data" / "observations" / "google_play.csv"
UNITS = {"": 1, "천": 1_000, "만": 10_000, "억": 100_000_000}


def row(metric, app, country, platform, value, unit, source, url, note="") -> dict:
    return obs(metric=metric, entity=app["id"], country=country, platform=platform, granularity="day",
               period_date=today_kst().isoformat(), value=value, unit=unit, source=source, source_url=url,
               observed_at=now_iso(), note=note)


def parse_apple(payload: dict, app: dict, country: str) -> list[dict]:
    """결과가 0건이면 그 나라 장터에 앱이 없다는 뜻이므로 행을 만들지 않는다."""
    results = payload.get("results")
    if not isinstance(results, list):
        raise SourceError("조회 결과 형식이 다릅니다")
    if not results:
        return []
    found = results[0]
    if str(found.get("trackId")) != app["ios"] or "userRatingCount" not in found:
        raise SourceError("요청한 앱의 평가 수가 없습니다")
    url = f"{APPLE}?id={app['ios']}&country={country}"
    return [
        row("review_count", app, country, "ios", int(found["userRatingCount"]), "개", "apple_reviews", url),
        row("review_average", app, country, "ios", round(float(found["averageUserRating"]), 3), "점", "apple_reviews", url),
    ]


def parse_play(html: str, app: dict) -> list[dict]:
    """Google Play 평가 수는 어느 나라에서 봐도 같은 전 세계 합계다."""
    counts = []
    for block in re.findall(r'(?s)<script type="application/ld\+json"[^>]*>(.*?)</script>', html):
        try:
            counts.append(int(json.loads(block)["aggregateRating"]["ratingCount"]))
        except (ValueError, KeyError, TypeError):
            continue
    installs = re.search(r">([\d,]+)([천만억]?)\+</div><div[^>]*>다운로드", html)
    if not counts or not installs:
        raise SourceError("상세 페이지에서 평가 수나 설치 구간을 찾지 못했습니다")
    url = f"{PLAY}?id={app['android']}&hl=ko&gl=kr"
    floor = int(installs[1].replace(",", "")) * UNITS[installs[2]]
    return [
        row("review_count", app, "ww", "android", counts[0], "개", "google_play", url),
        row("installs_floor", app, "ww", "android", floor, "회 이상", "google_play", url, "Google Play가 공개하는 설치 구간의 하한"),
    ]


def run(jobs, path) -> dict:
    changed, failed = 0, []
    for name, job in jobs:
        try:
            rows = job()
            changed += upsert(path, rows)
            print(f"  {name}: " + (", ".join(f"{r['metric']}={r['value']}" for r in rows) or "장터에 없음"))
        except SourceError as exc:
            failed.append(name)
            print(f"  {name}: 실패 - {exc}")
    if len(failed) == len(jobs):
        raise SourceError("모든 요청 실패")
    return {"changed": changed, "failed_parts": failed, "message": f"실패: {', '.join(failed)}" if failed else ""}


class Apple:
    @staticmethod
    def collect(cfg: dict, path=APPLE_PATH) -> dict:
        return run([(f"{c['code']} {a['id']}", lambda a=a, c=c: parse_apple(
            get_json("GET", APPLE, params={"id": a["ios"], "country": c["code"]}), a, c["code"]))
            for c in cfg["countries"] for a in apps_in(cfg, c["code"])], path)


class Play:
    @staticmethod
    def collect(cfg: dict, path=PLAY_PATH) -> dict:
        return run([(a["id"], lambda a=a: parse_play(
            request("GET", PLAY, params={"id": a["android"], "hl": "ko", "gl": "kr"}).text, a))
            for a in cfg["apps"]], path)
