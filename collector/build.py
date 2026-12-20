"""저장된 관측값을 검사하고 화면용 JSON 을 만든다. 배포 직전 공개 가능 여부도 확인한다."""
from __future__ import annotations

import json
import math
import os
from datetime import date
from pathlib import Path

from . import manual
from .common import FIELDS, ROOT, SECRET_NAMES, atomic_write, key, now_iso, read_csv, secret, settings, today_kst

OBS_DIR = ROOT / "data" / "observations"
PRIVATE_DIR = ROOT / "data" / "private"
STATUS = ROOT / "data" / "status.json"
OUT = ROOT / "web" / "public" / "data" / "dashboard.json"
STATUSES = {"observed", "off_chart", "not_listed"}
AUTOMATIC = {"apple_rss", "apple_reviews", "google_play", "forter", "naver_trend", "similarweb"}


def validate_rows(rows: list[dict], cfg: dict) -> list[str]:
    errors, seen = [], set()
    tomorrow = today_kst().toordinal() + 1
    for row in rows:
        if set(row) != set(FIELDS) or None in row.values():
            errors.append(f"열 구성이 다른 행: {str(row)[:120]}")
            continue
        where = "/".join(key(row))
        if key(row) in seen:
            errors.append(f"{where}: 중복")
        seen.add(key(row))
        if row["source"] not in cfg["sources"]:
            errors.append(f"{where}: 설정에 없는 출처")
        if not row["source_url"].startswith("http"):
            errors.append(f"{where}: 출처 링크 없음")
        if row["status"] not in STATUSES:
            errors.append(f"{where}: 알 수 없는 상태 {row['status']}")
        try:
            if date.fromisoformat(row["period_date"]).toordinal() > tomorrow:
                errors.append(f"{where}: 미래 날짜")
        except ValueError:
            errors.append(f"{where}: 날짜 형식 오류")
        if row["status"] in ("off_chart", "not_listed"):
            if row["value"] or not row["sample_size"]:
                errors.append(f"{where}: 차트 밖에는 순위를 넣지 않고 반환 항목 수를 남겨야 합니다")
            continue
        try:
            value = float(row["value"])
        except ValueError:
            errors.append(f"{where}: 값이 숫자가 아닙니다")
            continue
        limit = {"app_store_rank": (1, 200), "dau": (0, 1e10), "review_count": (0, 1e10), "review_average": (0, 5),
                 "agent_order_share": (0, 100), "agent_asia_share": (0, 100), "agent_orders_index": (0, 1e5)}.get(row["metric"])
        if row["metric"].startswith("search_"):
            limit = (0, 100)
        if not math.isfinite(value) or limit and not limit[0] <= value <= limit[1]:
            errors.append(f"{where}: 허용 범위를 벗어난 값 {value}")
    return errors


def gather(cfg: dict, include_private: bool, obs_dir: Path = OBS_DIR):
    """(관측 행, 오류, 입력 표)"""
    rows, errors, tables = [], [], {}
    for folder in [obs_dir, PRIVATE_DIR] if include_private else [obs_dir]:
        for path in sorted(folder.glob("*.csv")):
            rows += read_csv(path)
    for name in manual.SCHEMAS:
        part, problems = manual.load(name, cfg, include_private)
        errors += problems
        tables[name] = part
        rows += manual.to_observations(name, part)
    errors += validate_rows(rows, cfg)
    if not include_private:
        errors += [f"공개할 수 없는 출처: {s}" for s in sorted({r.get("source") for r in rows})
                   if not cfg["sources"].get(s, {}).get("public")]
    return rows, errors, tables


def source_states(cfg: dict, rows: list[dict], tables: dict) -> list[dict]:
    status = json.loads(STATUS.read_text(encoding="utf-8")) if STATUS.exists() else {}
    out = []
    for sid, meta in cfg["sources"].items():
        mine = [r for r in rows if r["source"] == sid]
        dates = [r["period_date"] for r in mine + tables.get(sid, [])]
        # 공개 자동화에서는 유료 출처를 실행하지 않으므로 키가 없는 상태로 표시한다.
        run = status.get(sid) or ({"state": "key_missing"} if sid in AUTOMATIC and not meta["public"] else {})
        out.append({
            "id": sid, "label": meta["label"], "public": meta["public"], "max_age_days": meta["max_age_days"],
            "result": run.get("state", "not_run" if sid in AUTOMATIC else "manual"),
            "message": run.get("message", ""), "last_attempt": run.get("attempted_at", ""),
            "last_period": max(dates, default=""), "last_fetched": max((r["fetched_at"] for r in mine), default=""),
            "count": len(dates),
        })
    return out


def build(include_private: bool | None = None) -> Path:
    cfg = settings()
    if include_private is None:
        include_private = os.environ.get("MUSE_INCLUDE_PRIVATE") == "1"
    rows, errors, tables = gather(cfg, include_private)
    if errors:
        raise SystemExit("데이터 검증 실패\n" + "\n".join(errors[:40]))
    config = {k: cfg[k] for k in ("apps", "agent_apps", "order_agents", "verticals", "countries", "pickle_launch", "events", "shopping_events",
                                   "payment_open", "ad_status")}
    config |= {"search_groups": cfg["naver"]["groups"], "intent_groups": cfg["naver"]["intent_groups"],
               "ages": cfg["naver"]["ages"], "genders": cfg["naver"]["genders"]}
    data = {
        "generated_at": now_iso(), "today": today_kst().isoformat(), "includes_private": include_private,
        "config": config, "sources": source_states(cfg, rows, tables),
        "observations": [{k: v for k, v in r.items() if v != ""} for r in rows],
        "tables": {k: tables[k] for k in ("reported", "payments", "ads", "recommendations")},
    }
    atomic_write(OUT, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    print(f"화면 데이터 생성: {OUT.relative_to(ROOT)} (관측 {len(rows)}행, 비공개 포함 {include_private})")
    return OUT


def check_public(folder: Path) -> None:
    """배포할 폴더에 인증값이나 비공개 출처가 섞였는지 확인한다."""
    cfg = settings()
    data = json.loads((folder / "data" / "dashboard.json").read_text(encoding="utf-8"))
    problems = ["비공개 데이터를 포함한 빌드입니다"] if data["includes_private"] else []
    problems += [f"비공개 출처: {s}" for s in {r["source"] for r in data["observations"]} if not cfg["sources"][s]["public"]]
    secrets = [secret(n) for n in SECRET_NAMES if secret(n)]
    for path in folder.rglob("*"):
        if not path.is_file():
            continue
        if path.name.startswith(".env") or "private" in path.relative_to(folder).parts:
            problems.append(f"올리면 안 되는 파일: {path.name}")
        text = path.read_bytes().decode("utf-8", "ignore")
        if any(s in text for s in secrets):
            problems.append(f"인증값이 포함된 파일: {path.name}")
    if problems:
        raise SystemExit("공개 검사 실패\n" + "\n".join(problems))
    print("공개 검사 통과")
