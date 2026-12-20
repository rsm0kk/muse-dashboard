"""경로, 설정, 시간, HTTP 요청, 저장소 공통 기능."""
from __future__ import annotations

import csv
import io
import json
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

try:  # 운영체제 인증서 저장소를 사용한다(검증은 그대로 유지).
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent.parent
KST = timezone(timedelta(hours=9))
SECRET_NAMES = ("NAVER_API_HUB_CLIENT_ID", "NAVER_API_HUB_CLIENT_SECRET", "SIMILARWEB_API_KEY")

FIELDS = [
    "metric", "entity", "country", "platform", "granularity", "period_date", "value", "unit",
    "source", "source_url", "observed_at", "fetched_at", "status", "sample_size", "note",
]
KEY = ("source", "metric", "entity", "country", "platform", "granularity", "period_date")


class SourceError(Exception):
    """state 는 화면 상태(key_missing, no_access, failed)와 같은 값을 쓴다."""

    def __init__(self, message: str, state: str = "failed"):
        super().__init__(redact(message))
        self.state = state


def load_env(path: Path | None = None) -> None:
    path = path or ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        name, sep, value = line.strip().partition("=")
        if sep and not name.startswith("#") and value.strip():
            os.environ.setdefault(name.strip(), value.strip().strip("\"'"))


def secret(name: str) -> str:
    return os.environ.get(name, "").strip()


def redact(text: str) -> str:
    for name in SECRET_NAMES:
        value = secret(name)
        if value:
            text = text.replace(value, "***")
    return text


def settings() -> dict:
    return json.loads((ROOT / "config" / "settings.json").read_text(encoding="utf-8"))


def apps_in(cfg: dict, country: str) -> list[dict]:
    """뮤즈·피클은 모든 국가, 나머지 AI 앱은 한국 장터만 추적한다."""
    return cfg["apps"] + (cfg["agent_apps"] if country == "kr" else [])


def now_iso() -> str:
    return datetime.now(KST).isoformat(timespec="seconds")


def today_kst():
    return datetime.now(KST).date()


def request(method: str, url: str, *, timeout: int = 20, attempts: int = 3, **kwargs) -> requests.Response:
    """연결 오류·429·5xx 만 제한적으로 재시도한다."""
    error = ""
    for n in range(attempts):
        if n:
            time.sleep(2 ** n)
        try:
            response = requests.request(method, url, timeout=timeout, **kwargs)
        except requests.RequestException as exc:
            error = type(exc).__name__
            continue
        if response.status_code in (401, 403):
            raise SourceError(f"HTTP {response.status_code}", "no_access")
        if response.status_code == 429 or response.status_code >= 500:
            error = f"HTTP {response.status_code}"
            continue
        if response.status_code >= 400:
            raise SourceError(f"HTTP {response.status_code}: {response.text[:160]}")
        return response
    raise SourceError(f"{attempts}회 시도 실패 ({error})")


def get_json(method: str, url: str, **kwargs):
    response = request(method, url, **kwargs)
    try:
        return response.json()
    except ValueError as exc:
        raise SourceError("JSON 형식이 아닌 응답") from exc


def obs(**values) -> dict:
    row = {field: "" for field in FIELDS}
    row.update(status="observed", fetched_at=now_iso())
    row.update(values)
    unknown = set(row) - set(FIELDS)
    if unknown:
        raise ValueError(f"알 수 없는 열: {unknown}")
    return {k: "" if v is None else str(v) for k, v in row.items()}


def key(row: dict) -> tuple:
    return tuple(row[k] for k in KEY)


def read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def atomic_write(path: Path, text: str) -> None:
    """임시 파일을 만든 뒤 교체한다. 중간에 실패해도 기존 파일이 남는다."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    for n in range(5):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:  # OneDrive 동기화가 잠깐 파일을 잡는 경우
            if n == 4:
                raise
            time.sleep(0.5)


def write_rows(path: Path, rows: list[dict]) -> None:
    out = io.StringIO()
    writer = csv.DictWriter(out, FIELDS, lineterminator="\n")
    writer.writeheader()
    writer.writerows(sorted(rows, key=key))
    atomic_write(path, out.getvalue())


def timestamp(text: str) -> datetime:
    value = datetime.fromisoformat(text)
    return value if value.tzinfo else value.replace(tzinfo=KST)


def upsert(path: Path, new_rows: list[dict]) -> int:
    """키가 같으면 더 최신 관측으로 교체하고, 내용이 같으면 건드리지 않는다. 바뀐 행 수를 돌려준다."""
    rows = {key(r): r for r in read_csv(path)}
    changed = 0
    for row in new_rows:
        old = rows.get(key(row))
        if old:
            if old["observed_at"] and row["observed_at"] and timestamp(row["observed_at"]) < timestamp(old["observed_at"]):
                continue
            if all(old[f] == row[f] for f in FIELDS if f != "fetched_at"):
                continue
        rows[key(row)] = row
        changed += 1
    if changed:
        write_rows(path, list(rows.values()))
    return changed
