"""OpenDART 정기보고서의 매출·영업이익. 당분기(quarter)와 누적(ytd)을 따로 저장한다."""
from __future__ import annotations

import io
import json
import re
import zipfile
from datetime import timedelta
from xml.etree import ElementTree

from .common import ROOT, SourceError, atomic_write, get_json, obs, read_csv, request, secret, today_kst, upsert

API = "https://opendart.fss.or.kr/api/"
VIEW = "https://dart.fss.or.kr/dsaf001/main.do?rcpNo="
PATH = ROOT / "data" / "observations" / "dart_financials.csv"
FILINGS = ROOT / "data" / "observations" / "dart_filings.json"
CORP_MAP = ROOT / "data" / "observations" / "dart_corp_map.json"
REPORT = {"03": ("11013", "03-31"), "06": ("11012", "06-30"), "09": ("11014", "09-30"), "12": ("11011", "12-31")}
NAMES = {
    "revenue": ("ifrs-full_Revenue", re.compile(r"^(매출액|영업수익|매출|수익\(매출액\)|총매출액)$")),
    "operating_income": ("dart_OperatingIncomeLoss", re.compile(r"^영업(이익|손익|손실|이익\(손실\)|손실\(이익\))$")),
}


def call(endpoint: str, **params) -> dict | None:
    data = get_json("GET", API + endpoint, params={"crtfc_key": secret("DART_API_KEY"), **params}, timeout=40)
    status = data.get("status")
    if status == "013":  # 조회된 데이터 없음
        return None
    if status in ("010", "011", "012", "901"):
        raise SourceError(f"DART {status}: {data.get('message')}", "no_access")
    if status != "000":
        raise SourceError(f"DART {status}: {data.get('message')}")
    return data


def corp_codes(companies: list[dict]) -> dict:
    """공식 기업 목록에서 종목코드 → 공시 고유번호를 찾는다. 빠진 회사가 있을 때만 다시 받는다."""
    saved = json.loads(CORP_MAP.read_text(encoding="utf-8")) if CORP_MAP.exists() else {}
    if all(c["stock_code"] in saved for c in companies):
        return saved
    content = request("GET", API + "corpCode.xml", params={"crtfc_key": secret("DART_API_KEY")}, timeout=90).content
    try:
        root = ElementTree.fromstring(zipfile.ZipFile(io.BytesIO(content)).read("CORPCODE.xml"))
    except (zipfile.BadZipFile, KeyError) as exc:
        raise SourceError("기업 목록을 받지 못했습니다(키 또는 접근 권한 확인)", "no_access") from exc
    wanted = {c["stock_code"] for c in companies}
    found = {}
    for node in root.iter("list"):
        stock = (node.findtext("stock_code") or "").strip()
        if stock in wanted:
            found[stock] = {"corp_code": node.findtext("corp_code"), "corp_name": node.findtext("corp_name")}
    atomic_write(CORP_MAP, json.dumps(found, ensure_ascii=False, indent=1, sort_keys=True) + "\n")
    return found


def amount(text) -> int | None:
    text = str(text or "").replace(",", "").strip()
    if text in ("", "-"):
        return None
    return -int(text[1:-1]) if text.startswith("(") else int(text)


def pick(items: list[dict], metric: str) -> dict | None:
    account, name = NAMES[metric]
    items = [i for i in items if i.get("sj_div") in ("IS", "CIS")]
    return (next((i for i in items if i.get("account_id") == account), None)
            or next((i for i in items if name.match(i.get("account_nm", "").replace(" ", ""))), None))


def fin_row(metric, company, period, granularity, value, fs, rcept, status="observed", note="") -> dict:
    return obs(metric=metric, entity=company, country="kr", platform=fs, granularity=granularity, period_date=period,
               value=value, unit="원", source="opendart", source_url=VIEW + rcept,
               observed_at=f"{rcept[:4]}-{rcept[4:6]}-{rcept[6:8]}", status=status, note=note)


def parse_report(items: list[dict], company: str, year: int, month: str, fs: str) -> list[dict]:
    """한 보고서에서 당분기·누적과, 같은 보고서에 실린 전년 동기 비교값(_prior)을 뽑는다."""
    rows = []
    for metric in NAMES:
        item = pick(items, metric)
        if not item:
            continue
        if item.get("currency", "KRW") != "KRW":
            raise SourceError(f"원화가 아닌 재무제표: {item['currency']}")
        if month == "12":
            values = {"ytd": (amount(item.get("thstrm_amount")), amount(item.get("frmtrm_amount")))}
        else:
            quarter = (amount(item.get("thstrm_amount")), amount(item.get("frmtrm_q_amount")))
            ytd = (amount(item.get("thstrm_add_amount")), amount(item.get("frmtrm_add_amount")))
            if month == "03":  # 1분기는 누적과 당분기가 같다
                ytd = tuple(q if y is None else y for y, q in zip(ytd, quarter))
            values = {"quarter": quarter, "ytd": ytd}
        for granularity, (current, prior) in values.items():
            for name, value in ((metric, current), (metric + "_prior", prior)):
                if value is not None:
                    rows.append(fin_row(name, company, f"{year}-{REPORT[month][1]}", granularity, value, fs,
                                        item["rcept_no"]))
    return rows


def derive(rows: list[dict]) -> list[dict]:
    """보고서에 없는 분기를 누적 차이로 계산한다. 공시에 있는 값은 덮어쓰지 않는다."""
    table = {(r["entity"], r["platform"], r["metric"], r["granularity"], r["period_date"]): r
             for r in rows if r["status"] == "observed"}
    out = {}

    def add(k, value, base, status, note):
        if k not in table and k not in out:
            entity, fs, metric, granularity, period = k
            out[k] = fin_row(metric, entity, period, granularity, value, fs,
                             base["source_url"].split("=")[-1], status, note)

    # 전년 원본 보고서가 없는 회사는 이듬해 보고서의 비교표시 값을 쓴다.
    for (entity, fs, metric, granularity, period), r in table.items():
        if metric.endswith("_prior"):
            add((entity, fs, metric[:-6], granularity, f"{int(period[:4]) - 1}{period[4:]}"), int(r["value"]), r,
                "comparative", "이듬해 보고서의 전년 동기 비교값")
    for entity, fs, metric, year in sorted({(k[0], k[1], k[2], k[4][:4]) for k in [*table, *out]}):
        def get(granularity, end):
            k = (entity, fs, metric, granularity, f"{year}-{end}")
            return table.get(k) or out.get(k)
        half, q2, nine, full = get("ytd", "06-30"), get("quarter", "06-30"), get("ytd", "09-30"), get("ytd", "12-31")
        if half and q2:
            add((entity, fs, metric, "quarter", f"{year}-03-31"), int(half["value"]) - int(q2["value"]), half,
                "derived", "반기 누적 - 2분기")
        if full and nine:
            add((entity, fs, metric, "quarter", f"{year}-12-31"), int(full["value"]) - int(nine["value"]), full,
                "derived", "연간 - 3분기 누적")
    return list(out.values())


def collect_company(company: dict, corp_code: str, dcfg: dict, recent_from: str, path) -> tuple[int, list[dict]]:
    args = {"corp_code": corp_code, "end_de": today_kst().strftime("%Y%m%d"), "page_count": 100}
    recent = call("list.json", bgn_de=recent_from, **args) or {"list": []}
    filings = [{"rcept_no": f["rcept_no"], "company": company["id"], "date": f["rcept_dt"],
                "title": f["report_nm"].strip(), "url": VIEW + f["rcept_no"]} for f in recent["list"]]
    known = {r["source_url"].split("=")[-1] for r in read_csv(path)}
    rows = []
    periodic = call("list.json", bgn_de=dcfg["filings_from"], pblntf_ty="A", last_reprt_at="Y", **args) or {"list": []}
    for f in periodic["list"]:
        match = re.search(r"\((\d{4})\.(\d{2})\)", f["report_nm"])
        if not match or match[2] not in REPORT or f["rcept_no"] in known:
            continue
        for fs in ("CFS", "OFS"):  # 연결이 없는 회사만 별도를 쓴다
            data = call("fnlttSinglAcntAll.json", corp_code=corp_code, bsns_year=match[1],
                        reprt_code=REPORT[match[2]][0], fs_div=fs)
            if data:
                rows += parse_report(data["list"], company["id"], int(match[1]), match[2], fs)
                break
    changed = upsert(path, rows)
    changed += upsert(path, derive([r for r in read_csv(path) if r["entity"] == company["id"]]))
    print(f"  {company['name']}: 새 보고서 값 {len(rows)}개, 최근 공시 {len(filings)}건")
    return changed, filings


def collect(cfg: dict, path=PATH) -> dict:
    if not secret("DART_API_KEY"):
        raise SourceError("DART_API_KEY 없음", "key_missing")
    dcfg = cfg["dart"]
    recent_from = (today_kst() - timedelta(days=dcfg["recent_filings_days"])).strftime("%Y%m%d")
    codes = corp_codes(dcfg["companies"])
    saved = json.loads(FILINGS.read_text(encoding="utf-8")) if FILINGS.exists() else []
    filings = {f["rcept_no"]: f for f in saved}
    changed, failed = 0, []
    for company in dcfg["companies"]:
        try:
            if company["stock_code"] not in codes:
                raise SourceError("공식 기업 목록에서 종목코드를 찾지 못했습니다")
            count, found = collect_company(company, codes[company["stock_code"]]["corp_code"], dcfg, recent_from, path)
            changed += count
            filings.update({f["rcept_no"]: f for f in found})
        except SourceError as exc:
            if exc.state == "no_access":
                raise
            failed.append(company["name"])
            print(f"  {company['name']}: 실패 - {exc}")
    if len(failed) == len(dcfg["companies"]):
        raise SourceError("모든 회사 요청 실패")
    keep = sorted((f for f in filings.values() if f["date"] >= recent_from), key=lambda f: f["rcept_no"], reverse=True)
    atomic_write(FILINGS, json.dumps(keep, ensure_ascii=False, indent=1) + "\n")
    return {"changed": changed, "failed_parts": failed, "message": f"실패 회사: {', '.join(failed)}" if failed else ""}
