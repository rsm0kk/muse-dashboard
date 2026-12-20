"""사람이 입력하는 CSV 의 형식 검사와 변환. 공개용은 data/manual, 비공개용은 data/private/manual."""
from __future__ import annotations

from datetime import date
from pathlib import Path

from .common import ROOT, obs, read_csv

PUBLIC = ROOT / "data" / "manual"
PRIVATE = ROOT / "data" / "private" / "manual"

SCHEMAS = {
    "dau_public": ["entity", "country", "platform", "period_date", "value", "source", "source_url", "note"],
    "ir_metrics": ["period_date", "company", "metric", "period_type", "value_krw", "source_url", "note"],
    "payments": ["period_date", "merchant", "channel", "paid_orders", "refund_orders", "net_tpv_krw", "source_url"],
    "ads": ["period_date", "advertiser", "placement", "impressions", "clicks", "spend_krw", "source_url"],
    "recommendations": ["period_date", "app", "sample_set", "question_id", "category", "rank", "seller", "has_product_link"],
}
KEYS = {
    "dau_public": ["source", "entity", "country", "platform", "period_date"],
    "ir_metrics": ["period_date", "company", "metric", "period_type"],
    "payments": ["period_date", "merchant", "channel"],
    "ads": ["period_date", "advertiser", "placement"],
    "recommendations": ["period_date", "app", "sample_set", "question_id", "rank"],
}
NONNEGATIVE = {
    "dau_public": ["value"], "payments": ["paid_orders", "refund_orders"], "ads": ["impressions", "clicks", "spend_krw"],
}
INTEGER = {"ir_metrics": ["value_krw"], "payments": ["net_tpv_krw"]}  # 음수 허용


def check(name: str, rows: list[dict], header: list[str] | None, cfg: dict) -> list[str]:
    if header is not None and header != SCHEMAS[name]:
        return [f"{name}: 열 이름이 다릅니다. 필요한 열: {','.join(SCHEMAS[name])}"]
    errors, seen = [], set()
    apps = {a["id"] for a in cfg["apps"]}
    companies = {c["id"] for c in cfg["dart"]["companies"]}
    for n, row in enumerate(rows, 2):
        def fail(message):
            errors.append(f"{name} {n}행: {message}")
        if None in row or None in row.values():
            fail("열 개수가 맞지 않습니다")
            continue
        try:
            if date.fromisoformat(row["period_date"]).isoformat() != row["period_date"]:
                raise ValueError
        except ValueError:
            fail("period_date 는 YYYY-MM-DD 형식이어야 합니다")
        if "source_url" in row and not row["source_url"].startswith(("https://", "http://")):
            fail("source_url 에 원문 링크가 필요합니다")
        for field in NONNEGATIVE.get(name, []) + INTEGER.get(name, []):
            try:
                if int(row[field]) < 0 and field in NONNEGATIVE.get(name, []):
                    fail(f"{field} 는 0 이상이어야 합니다")
            except ValueError:
                fail(f"{field} 는 정수여야 합니다")
        if name == "dau_public":
            if row["entity"] not in apps:
                fail("설정에 없는 앱입니다")
            if row["source"] not in cfg["sources"]:
                fail("설정에 없는 출처입니다")
        elif name == "ir_metrics":
            if row["company"] not in companies:
                fail("설정에 없는 회사입니다")
            if row["period_type"] not in ("quarter", "ytd"):
                fail("period_type 은 quarter 또는 ytd 여야 합니다")
        elif name == "payments" and row["channel"] != "muse":
            fail("뮤즈 채널(muse)로 식별된 결제만 넣을 수 있습니다")
        elif name == "ads" and not row["placement"].startswith("muse"):
            fail("뮤즈 지면(muse 로 시작)으로 식별된 광고만 넣을 수 있습니다")
        elif name == "recommendations":
            if row["app"] not in apps:
                fail("설정에 없는 앱입니다")
            # 추천 판매처가 없던 질문도 분모에 들어가도록 rank·seller 를 비운 한 행으로 남긴다.
            valid_rank = not row["rank"] or row["rank"].isdigit() and int(row["rank"]) > 0
            if bool(row["rank"]) != bool(row["seller"]) or not valid_rank:
                fail("rank(1 이상)와 seller 는 함께 채우거나 함께 비워야 합니다")
            if not row["question_id"] or not row["sample_set"]:
                fail("sample_set 과 question_id 가 필요합니다")
            if row["has_product_link"] not in ("", "0", "1"):
                fail("has_product_link 는 0 또는 1 이어야 합니다")
        k = tuple(row[c] for c in KEYS[name])
        if k in seen:
            fail("중복 행입니다")
        seen.add(k)
    return errors


def load(name: str, cfg: dict, include_private: bool = False, public_dir: Path = PUBLIC, private_dir: Path = PRIVATE):
    """(행 목록, 오류 목록)"""
    rows = []
    for folder in [public_dir, private_dir] if include_private else [public_dir]:
        path = folder / f"{name}.csv"
        if not path.exists():
            continue
        header = path.read_text(encoding="utf-8-sig").splitlines()[:1]
        part = read_csv(path)
        errors = check(name, part, header[0].split(",") if header else [], cfg)
        if errors:
            return [], errors
        rows += part
    return rows, check(name, rows, None, cfg)


def to_observations(name: str, rows: list[dict]) -> list[dict]:
    if name == "dau_public":
        return [obs(metric="dau", entity=r["entity"], country=r["country"], platform=r["platform"], granularity="day",
                    period_date=r["period_date"], value=r["value"], unit="명", source=r["source"],
                    source_url=r["source_url"], fetched_at="", note=r["note"]) for r in rows]
    if name == "ir_metrics":
        return [obs(metric=r["metric"], entity=r["company"], country="kr", granularity=r["period_type"],
                    period_date=r["period_date"], value=r["value_krw"], unit="원", source="company_ir",
                    source_url=r["source_url"], fetched_at="", note=r["note"],
                    status="derived" if "계산" in r["note"] else "observed") for r in rows]
    return []
