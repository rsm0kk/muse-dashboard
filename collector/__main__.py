"""python -m collector collect | validate | build | check-public"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import app_reviews, apple, build, forter, naver, similarweb
from .common import ROOT, SourceError, atomic_write, load_env, now_iso, redact, settings

COLLECTORS = {
    "apple_rss": apple, "apple_reviews": app_reviews.Apple, "google_play": app_reviews.Play,
    "forter": forter, "naver_trend": naver, "similarweb": similarweb,
}


def collect(only: list[str] | None = None) -> dict:
    cfg = settings()
    status = json.loads(build.STATUS.read_text(encoding="utf-8")) if build.STATUS.exists() else {}
    for sid, module in COLLECTORS.items():
        if only and sid not in only:
            continue
        print(f"[{sid}]")
        entry = {"attempted_at": now_iso(), "state": "ok", "message": ""}
        try:
            result = module.collect(cfg)
            entry["message"] = result["message"]
            if result["failed_parts"]:
                entry["state"] = "partial"
            print(f"  변경 {result['changed']}행")
        except SourceError as exc:
            entry.update(state=exc.state, message=str(exc))
            print(f"  {exc.state}: {exc}")
        except Exception as exc:  # 한 출처의 예외가 다른 출처와 기존 이력에 영향을 주지 않게 한다
            entry.update(state="failed", message=f"처리 오류 {type(exc).__name__}")
            print(redact(f"  처리 오류 {type(exc).__name__}: {exc}"))
        status[sid] = entry
    atomic_write(build.STATUS, json.dumps(status, ensure_ascii=False, indent=1))
    return status


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    load_env()
    parser = argparse.ArgumentParser(prog="collector")
    sub = parser.add_subparsers(dest="command", required=True)
    c = sub.add_parser("collect", help="출처별 수집")
    c.add_argument("--only", nargs="*", choices=list(COLLECTORS))
    sub.add_parser("validate", help="저장된 데이터와 입력 CSV 검사")
    b = sub.add_parser("build", help="화면용 JSON 생성")
    b.add_argument("--include-private", action="store_true", default=None)
    p = sub.add_parser("check-public", help="배포 폴더 공개 검사")
    p.add_argument("folder", type=Path, nargs="?", default=ROOT / "web" / "dist")
    args = parser.parse_args()
    if args.command == "collect":
        collect(args.only)
    elif args.command == "validate":
        rows, errors, _ = build.gather(settings(), False)
        if errors:
            raise SystemExit("데이터 검증 실패\n" + "\n".join(errors[:40]))
        print(f"데이터 검증 통과: 관측 {len(rows)}행")
    elif args.command == "build":
        build.build(args.include_private)
    else:
        build.check_public(args.folder)


if __name__ == "__main__":
    main()
