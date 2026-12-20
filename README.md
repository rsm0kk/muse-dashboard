# 뮤즈·피클 트래커

메타 뮤즈와 피클의 앱 순위, 검색 관심도, 이용자, 쇼핑·결제, 광고 지표를 모아 보여 주는 대시보드입니다. 매일 한국시간 오전 7시 20분에 GitHub Actions가 수집, 검증, 빌드, 배포를 이어서 실행합니다.

## 로컬 실행

Python 3.12 이상과 Node.js 22 이상이 필요합니다.

```powershell
pip install -r requirements.txt
npm ci --prefix web
python -m collector collect
python -m collector validate
python -m collector build
npm run dev --prefix web
```

| 할 일 | 명령 |
|---|---|
| 한 출처만 수집 | `python -m collector collect --only apple_rss` |
| 테스트 | `python -m pytest -q`, `npm test --prefix web` |
| 배포본 빌드와 공개 검사 | `npm run build --prefix web`, `python -m collector check-public` |
| 유료·비공개 데이터까지 로컬에서 보기 | `python -m collector build --include-private` |

## 데이터 범위

| 출처 | 키 | 주기 | 저장 위치 |
|---|---|---|---|
| [Apple App Store 무료 앱 순위](https://rss.marketingtools.apple.com/) 6개국 | 필요 없음 | 매일 | `data/observations/apple_rank.csv` |
| App Store 누적 평가 수·평점 6개국 (Apple 조회 API) | 필요 없음 | 매일 | `data/observations/apple_reviews.csv` |
| Google Play 누적 평가 수·설치 구간 (공개 상세 페이지, 전 세계 합계) | 필요 없음 | 매일 | `data/observations/google_play.csv` |
| [Forter 에이전트 주문](https://ai.forter.com/agentic-commerce) (전 세계 고객사 거래의 주문 배수, 점유율, 평균 주문 금액) | 필요 없음 | 매일 | `data/observations/forter.csv` |
| [네이버 검색어 트렌드](https://api.ncloud-docs.com/docs/naver-api-hub-search-trend) | `NAVER_API_HUB_CLIENT_ID`, `NAVER_API_HUB_CLIENT_SECRET` | 매일 | `data/observations/naver_trend.csv` |
| 와이즈앱·리테일 DAU (보도 인용) | 직접 입력 | 기사 확인 시 | `data/manual/dau_public.csv` |
| 기사·공식 발표의 이용자·쇼핑·광고 수치 | 직접 입력 | 기사 확인 시 | `data/manual/reported.csv` |
| [Similarweb DAU](https://docs.similarweb.com/api-v5/api-reference/app-analysis-api/app-active-users) | `SIMILARWEB_API_KEY` (유료) | 로컬에서 실행할 때, 최근 7일 재조회 | `data/private/` (커밋 안 됨) |

키 발급처: 네이버는 [NCP 콘솔](https://console.ncloud.com/)의 NAVER API HUB에서 애플리케이션을 만들고 검색어 트렌드를 선택합니다.

로컬에서는 `.env.example`을 `.env`로 복사해 값을 넣습니다. `.env`는 커밋되지 않습니다.

국가, 앱 ID, 검색어, 이벤트, 광고 도입 현황은 `config/settings.json`에서 바꿉니다.

## 직접 입력하는 CSV

`data/manual/`에 있는 파일은 **공개 저장소와 공개 페이지에 그대로 실립니다.** 공개하면 안 되는 값은 같은 이름으로 `data/private/manual/`에 넣고 로컬에서만 봅니다. 형식이 틀리면 `validate`가 줄 번호와 이유를 알려 줍니다.

| 파일 | 내용 |
|---|---|
| `dau_public.csv` | 기사에서 확인한 DAU. 날짜와 원문 링크 필수. 만 단위로만 보도된 값은 `note`에 `만 단위로 보도된 값`이라고 적으면 화면에 '약'이 붙음 |
| `reported.csv` | 기사와 공식 발표의 수치. `topic`은 `users`, `shopping`, `ads` 중 하나. 조사기관과 원문 링크 필수 |
| `payments.csv` | 주문·정산 데이터에서 뮤즈 채널로 표시된 결제만. `channel`은 `muse` |
| `ads.csv` | 뮤즈 지면으로 구분된 광고만. `placement`는 `muse`로 시작 |
| `recommendations.csv` | 고정 질문 표본. 판매처 추천이 없던 질문도 `rank`, `seller`를 비워 한 줄로 남겨야 분모가 맞음 |

## 숫자를 다루는 방식

- 순위는 현재 차트만 제공되므로 첫 수집일부터 쌓입니다. 100위 안에 없으면 `차트 밖`, Apple 조회 결과가 0건이면 `스토어 미등록`으로 남기고 순위를 만들지 않습니다.
- 네이버 지수는 요청마다 최고값을 100으로 다시 맞춘 상대값입니다. 전체 구간을 한 번에 받아 통째로 교체하며, 이전 결과에 이어 붙이지 않습니다. 시작일은 `naver.start_date`입니다. 검색량이 작은 쇼핑·결제·광고 검색어는 앱 이름과 따로 요청하므로 두 지수를 서로 비교할 수 없습니다.
- Forter 주문 배수는 최근 90일의 첫 주를 1로 둔 값이라 기준이 매일 바뀝니다. 그래서 통째로 교체하고, 주별 점유율과 평균 주문 금액은 계속 쌓습니다. 건수와 총액은 공개되지 않습니다.
- 버드, 클로드 듀엣 같은 다른 AI 앱은 한국 App Store의 순위와 평가 수만 추적합니다(`agent_apps`).
- DAU는 공급사, 국가, OS 범위, 날짜가 같은 값끼리만 비교합니다. iOS와 Android를 더하지 않습니다.
- 관측이 없는 날은 비워 두고 선을 잇지 않습니다. 전일·7일 전 비교는 그 날짜의 값이 있을 때만 합니다.
- 조사기관이 다르면 같은 날의 이용자 수도 크게 다릅니다. `reported.csv` 값은 조사기관을 함께 표시하고 서로 섞어 계산하지 않습니다.
- 피클 연령 구성은 보도된 20대 이용자 수, 20·30대 비중, 20~40대 비중에서 계산합니다.
- 수집에 실패하면 기존 이력을 그대로 두고 `데이터 상태` 화면에 이유를 표시합니다.

## GitHub 설정

1. **Settings → Pages → Build and deployment → Source**에서 **GitHub Actions**를 고릅니다.
2. **Settings → Secrets and variables → Actions → New repository secret**에 위 표의 키를 등록합니다. 없는 키는 건너뛰고 화면에 `키 미설정`으로 표시됩니다. Similarweb 키는 등록하지 않습니다.
3. **Actions → 대시보드 갱신 → Run workflow**로 바로 실행합니다.

기본 브랜치에 코드나 CSV를 올려도 같은 과정이 실행됩니다. 예약 실행은 GitHub 사정에 따라 몇 분에서 수십 분 늦을 수 있습니다.

배포 방식은 [GitHub Pages 공식 문서](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)를 따릅니다.
