<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-ko-dark.svg">
    <img src="assets/brand/logo-ko.svg" alt="함께 Hamkke" width="220">
  </picture>
</p>

<p align="center">
  <a href="https://hamkke-sooty.vercel.app">라이브 데모</a> ·
  <a href="https://hamkke-sooty.vercel.app/demo">비로그인 가상 파트너 체험 (/demo)</a>
</p>

시차와 거리를 두고 지내는 커플을 위한 2인 전용 웹·Android 앱입니다. 초대코드로 연결된 두 사람이 서로의 현지 시각, 날씨, 비행 상태, 대화, 일정, 기억, 위치 공유를 둘만의 공간(`Space`)에서 함께 나눕니다.

<p align="center"><img src="assets/screenshots/screens-light.png" alt="우리, 대화, 기억 필름북, 메모리 아틀라스 4컷 미리보기 (라이트 모드)" width="880"></p>

<details>
<summary>다크 모드 미리보기</summary>
<p align="center"><img src="assets/screenshots/screens-dark.png" alt="우리, 대화, 기억 필름북, 메모리 아틀라스 4컷 미리보기 (다크 모드)" width="880"></p>
</details>

<p align="center"><img src="assets/screenshots/rewind-demo.webp" alt="여행 리와인드 구동 클립: 스팟 출발, 곡선 동선 이동, 스팟 도착(스탬프·폴라로이드 덱), 일시정지 상세 탐색" width="280"><br><sub>여행 리와인드: 출발 → 곡선 동선 → 도착(스탬프·폴라로이드 덱) → 일시정지 상세 탐색</sub></p>

## 주요 기능

공개 가입, 검색, 친구 추천 없이 초대코드(24시간 만료)로 연결된 두 사람만 사용합니다. 하단 탭 세 개(우리, 대화, 기억)와 시트로 화면을 구성하며 웹과 Android 앱(Capacitor)이 같은 Next.js 코드베이스를 공유합니다.

| 화면 | 기능                                                                                                                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 우리 | 서로의 현지 시각, 시간대별 하늘 배경, 날씨, 수면 추정(23:00~07:00), 둘 사이 거리, 터치("생각하고 있어요"), 우선순위 상황 카드(비행, 기념일, 도착한 캡슐, 오늘의 질문, N년 전 오늘, D-day 중 최대 2장)                                                                |
| 대화 | 자동 확장 멀티라인 입력창, `+` 메뉴(사진·영상 최대 30개 다중 전송, 31개 이상 선별 확인, 5분 제한 Opus 음성 메시지, 터치), 더블탭 하트·5종 리액션, 스와이프 답장 및 원문 점프, 채팅 사진·영상 원탭 기억 담기(0바이트 공유), 읽음·입력 중 말풍선, 원본 라이트박스 뷰어 |
| 기억 | 다가올 일(만남 카운트다운, 비행 등록, 기념일, 공유 캘린더, 예약 타임캡슐)과 지나온 일(에디토리얼 필름북 갤러리, 추억 지도·여행 리와인드, 메타데이터 정리함·스마트 추천, 만남 지도, 열린 캡슐, 지난 질문과 답)                                                        |
| 시트 | 위치(실시간 위치 지도, 위치 공유 토글)와 설정(이름 변경, 도착 알림 장소, 개별 언어 선택, 요금제·저장 공간 분리 사용량·채팅 미디어 자동 정리 토글, 패치노트 재열람, 정책 문서, 회원 탈퇴)                                                                             |

- **하루 한 질문과 사서함**: 각자의 IANA 시간대 자정을 기준으로 오늘의 질문이 바뀌며, 내가 먼저 답해야 상대의 답이 열립니다. 시차 때문에 한쪽만 먼저 답한 지난 질문은 미답변 상대의 사서함에 쌓이고, 12시간 쿨다운 리마인더와 선택적 크론 푸시(`/api/cron/question-reminder`)로 알려줍니다.
- **비행 모드**: 브라우저에서 탑승권 바코드(IATA BCBP)를 스캔해 편명·공항·날짜만 추출하며, 이름과 예약번호는 저장하지 않습니다. 비행 중에는 예정 시각과 대권 경로 기준 진행률·남은 시간을 보여줍니다.
- **갤러리와 추억 지도**: 최대 90개 사진·영상을 30장씩 자동 분할 업로드하고, 클라이언트에서 긴 변 640px(250KB 이하) WebP/JPEG 썸네일과 영상 포스터를 만듭니다. 월별 챕터로 묶은 에디토리얼 필름북 갤러리(뷰포트 윈도잉)와 Esri 무료 지도 타일(Gray Canvas)·Supercluster 포토스택 핀을 적용한 추억 지도를 지원하며, 데스크톱에서는 대형 사진 팝오버와 키보드 단축키(`Space`, `←`/`→`, `Enter`, `Esc`)를 지원합니다.
- **여행 리와인드**: 위치 메타데이터가 있는 사진·영상을 48시간 또는 100km 간격으로 여정(Trip)으로 나누고, 300m·2시간 이내 항목을 스팟(Stop)으로 묶어 지도 위에서 동선·폴라로이드 덱·스탬프·일시정지 상세 탐색으로 재생합니다. 지도에서 핀을 고르면 해당 사진이 속한 여행으로 리와인드가 자동 동기화되며, 선택한 스팟부터 바로 재생할 수 있습니다.
- **메타데이터 정리함과 스마트 추천**: 촬영 시각이나 위치가 비어 있거나 오기입이 의심되는 항목(EXIF 시간대 오차, 비현실적 날짜, GPS 점프 등)을 자동 탐지해 패턴별 그룹 카드로 묶어 한 번에 보정합니다. 64비트 dHash 유사 사진 찾기와 시간 근접 묶음 분석을 결합해 위치와 날짜를 양방향으로 추천합니다.
- **Android 홈 화면 위젯과 다국어**: Jetpack Glance 위젯이 상대의 현지 시각, 시차, 거리, 마지막 터치를 표시합니다. 한국어와 영어를 각자 독립적으로 고를 수 있고, 푸시 알림은 받는 사람 언어로 발송됩니다.

## 아키텍처

```mermaid
flowchart TB
  subgraph Client["클라이언트"]
    W["웹 / PWA"]
    A["Android 앱<br/>(Capacitor + Kotlin 위젯/결제 플러그인)"]
  end

  subgraph Vercel["Next.js 16 (App Router) on Vercel (sin1)"]
    T["tRPC v11 라우터<br/>spaceProcedure 접근 인가"]
    SA["RSC / Server Actions<br/>demo, account, locale, auth"]
    API["Route Handlers<br/>auth, Stripe webhook, /api/widget, /api/cron, health"]
    BG["Next.js after()<br/>푸시 알림, 데모 봇 응답, 만료 정리"]
  end

  DB[("Supabase Postgres (ap-southeast-1)<br/>Prisma 7 (Vercel max 1), 23개 모델 전 테이블 RLS")]
  RT["Supabase Realtime<br/>space:{id} 서버 발신 전용 / space:{id}:presence"]
  R2["Cloudflare R2<br/>pending/ 2단계 이동, SigV4 PUT, 6시간 버킷 GET"]
  STRIPE["Stripe<br/>Checkout, Portal, Webhook"]
  EXT["Google Play Developer API<br/>FCM, Resend, Open-Meteo, Sentry"]

  W & A --> T & SA & API
  W & A -- "서명 PUT / GET" --> R2
  W & A -- "커플 방 JWT (설정 시 private)" --> RT
  T & SA & API --> DB
  T & SA & API -- "broadcastToSpace (httpSend)" --> RT
  T & SA & API -- "HeadObject / CopyObject / Delete" --> R2
  T & SA & API --> BG
  T & API --> STRIPE
  STRIPE -- "서명 Webhook" --> API
  API & BG --> EXT
```

### 커플 공동 구독과 Google Play 한국 대체 결제

구독은 개인 계정이 아니라 커플 방(`Space`, `spaceId @unique`) 하나에 묶입니다. 둘 중 한 명만 결제하면 상대도 함께 프리미엄을 씁니다.

- **결제 직렬화**: `billing.createCheckoutSession`([`src/server/trpc/routers/billing.ts`](src/server/trpc/routers/billing.ts))은 트랜잭션 안에서 `pg_advisory_xact_lock(hashtext('checkout:' + spaceId))`를 잡아 커플당 Stripe Customer와 열린 Checkout 세션을 1개로 제한합니다.
- **웹훅 재검증과 중복 결제 복구**: [`src/app/api/webhooks/stripe/route.ts`](src/app/api/webhooks/stripe/route.ts)는 `stripe-signature` 검증 뒤 본문을 신호로만 쓰고 `stripe.subscriptions.retrieve`로 최신 상태를 다시 조회해 반영합니다. 중복 구독이 생기면 멱등키로 자동 취소하고 환불합니다.
- **Google Play 한국 대체 결제**: Kotlin 플러그인([`AlternativeBillingPlugin.kt`](android/app/src/main/java/com/hamkke/app/billing/AlternativeBillingPlugin.kt), Play Billing 9.1)이 기기 지원 확인과 거래 토큰 발급을 맡고, 서버([`src/server/play-reporting.ts`](src/server/play-reporting.ts))가 RS256 OAuth JWT로 최초 결제·갱신·환불을 Google Play Developer API에 보고합니다.

| 항목      | 무료 | 프리미엄  |
| --------- | ---- | --------- |
| 사진·영상 | 30개 | 제한 없음 |
| 예약 캡슐 | 3개  | 제한 없음 |
| 만남 지도 | 20곳 | 제한 없음 |
| 저장 공간 | 1GB  | 20GB      |

결제 기능은 구현과 테스트를 마쳤으며 현재 `PREMIUM_OPEN` 환경 변수로 유료 플랜 노출을 닫아 두었습니다. `QUOTA_BYPASS_EMAILS`에 등록된 사용자가 속한 커플은 두 사람 모두 무료 한도를 우회합니다([`src/lib/plan.ts`](src/lib/plan.ts)).

### 2단계 R2 업로드, 메타데이터 파싱 및 용량 관리

- **SigV4 크기 바인딩과 6시간 버킷 캐싱**: [`src/lib/r2.ts`](src/lib/r2.ts)는 `S3Client` 싱글톤을 유지하며 `PutObjectCommand`에 `ContentLength`를 바인딩합니다(사진 10MB, 음성 5MB, 영상 100MB, 썸네일 250KB). 조회용 Presigned GET URL은 6시간 UTC 버킷으로 정렬된 결정적 서명(만료 12시간, `Cache-Control: private, max-age=21600, immutable`)을 발급해 브라우저 HTTP 캐시 적중률을 유지합니다.
- **2단계 `pending/` 정식 경로 이동과 SHA-256 파일 공유**: 업로드는 항상 `pending/{folder}/{spaceId}/{uuid}`로 먼저 올라갑니다([`src/server/uploads.ts`](src/server/uploads.ts)). 클라이언트가 순차 SHA-256 해싱 후 R2 PUT(최대 3병렬)과 DB 등록(직렬 1개)을 파이프라이닝하면([`src/lib/upload-queue.ts`](src/lib/upload-queue.ts)), 서버가 `pg_advisory_xact_lock` 안에서 중복·한도 확인, `HeadObject` 실존·크기·MIME 검증, 정식 경로로 복사한 뒤 DB 행을 생성합니다. 기억과 채팅에 같은 해시 파일이 올라오거나 채팅 사진을 추억으로 저장하면 R2 객체를 그대로 공유해 용량을 중복 차감하지 않으며, 삭제 시 참조가 0건일 때만 R2 객체를 지웁니다.
- **저장 공간 자동 정리**: 사용자가 설정에서 옵트인하면([`src/server/storage-quota.ts`](src/server/storage-quota.ts)) 용량 초과 시 기억과 동일한 해시의 채팅 미디어부터 무손실 대체하고, 부족하면 오래된 채팅 미디어만 FIFO 순으로 정리합니다(기억과 텍스트 메시지는 건드리지 않음).
- **스트리밍 메타데이터 파싱·이상치 탐지·스마트 추천**: 순수 TypeScript 바이트 파서([`src/lib/media-metadata.ts`](src/lib/media-metadata.ts))가 JPEG/PNG/WebP EXIF와 MP4/MOV ISOBMFF 박스 헤더(`moov`)를 부분 읽기(`Range`)로 파싱해 촬영 시각·GPS·해상도·길이를 추출합니다. 시간대 오차·비현실적 날짜·GPS 점프는 이상치 탐지 로직([`src/lib/moment-meta-anomaly.ts`](src/lib/moment-meta-anomaly.ts))이 자동으로 찾아내고, 64비트 dHash 유사 사진 찾기([`src/lib/media-fingerprint.ts`](src/lib/media-fingerprint.ts))와 시간 근접 묶음 분석([`src/lib/moment-location-sync.ts`](src/lib/moment-location-sync.ts))으로 위치와 날짜를 양방향 추천합니다. 레거시 원본 썸네일은 클라이언트 백필 훅과 로컬 CLI([`scripts/backfill-moment-thumbs.mts`](scripts/backfill-moment-thumbs.mts))로 보완합니다.

### 데이터 격리와 운영 설계

- **앱 미들웨어와 DB RLS 이중 접근 차단**: 페어링, 헬스체크, 사용자 범위 설정을 제외한 모든 커플 API는 `spaceProcedure`([`src/server/trpc/init.ts`](src/server/trpc/init.ts))에서 활성 멤버십을 검증합니다. DB는 마이그레이션으로 23개 전 테이블에 RLS를 활성화하고 `anon`/`authenticated` 권한을 회수했으며, [`src/server/db-security.test.ts`](src/server/db-security.test.ts)가 CI마다 RLS 누락 테이블을 차단합니다.
- **이중 채널 Realtime**: [`src/server/realtime-token.ts`](src/server/realtime-token.ts)가 `space_id` 클레임이 포함된 1시간 만료 ES256 JWT를 발급합니다. `space:{id}`는 서버만 `httpSend()`로 발신하고, `space:{id}:presence`만 프레즌스·입력 중 표시에 사용합니다(`SUPABASE_JWT_PRIVATE_KEY` 미설정 시 공개 채널 폴백).
- **서버리스 풀과 탭 전환**: Vercel 리전을 `sin1`([`vercel.json`](vercel.json))으로 고정하고, 프로덕션 Prisma 풀을 `max: 1` 싱글톤으로 제한해 Supabase Session pooler 커넥션 경합을 방지합니다([`src/lib/prisma.ts`](src/lib/prisma.ts)). 하단 3개 탭은 TanStack Query 캐시(`staleTime: 60s`)와 Broadcast 직접 갱신으로 전환 시 불필요한 DB 조회를 줄입니다.
- **레이트리밋·위치정보법·오류 스크러빙**: 별도 Redis 없이 `pg_advisory_xact_lock`을 이용한 슬라이딩 윈도우로 레이트리밋을 처리합니다([`src/server/rate-limit.ts`](src/server/rate-limit.ts)). 위치 제공 기록은 시간당 1행 업서트, 186일 정리, 30일 묶음 고지를 구현했고([`src/server/location-provision.ts`](src/server/location-provision.ts)), Sentry 전송 전 이메일·메시지·좌표·토큰을 제거합니다([`src/lib/sentry-scrub.ts`](src/lib/sentry-scrub.ts)).

### CI/CD 파이프라인

`main` 브랜치 push 시 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)이 `verify:fast`, `next build`, Playwright E2E를 통과한 뒤 아래 순서로 무중단 배포합니다. 3일 주기 `keepalive` 스케줄은 운영 `/api/health`를 점검합니다.

```mermaid
flowchart LR
  CI["CI 게이트<br/>verify:fast + build + Playwright E2E"] --> A["Vercel 빌드<br/>(--skip-domain)"]
  A --> B["운영 DB 마이그레이션<br/>(prisma migrate deploy)"]
  B --> C["프리뷰 스모크 테스트"]
  C --> D["도메인 전환<br/>(vercel promote)"]
  D --> E["공개 운영 URL 재검증"]
```

빌드가 실패하면 운영 DB 마이그레이션 전에 중단하고, 프리뷰 스모크 테스트(`/api/health`, `/login`, `/legal/privacy`)가 실패하면 도메인을 이전 배포에 유지합니다. 상용 전환 비용 모델과 인프라 확장 임계점은 [`docs/OPERATING_COST.md`](docs/OPERATING_COST.md)에 정리되어 있습니다.

## 로컬 실행 및 환경 변수

Node `24.21.0`(npm `11.19.0`)과 Docker(PostgreSQL 16)가 필요합니다.

```bash
npm ci
cp .env.example .env
docker compose up -d
npx prisma migrate deploy && npx prisma generate
npm run dev                   # http://localhost:3000
npm run dev:seed-couple       # 테스트 커플 생성 (출력된 토큰을 authjs.session-token 쿠키에 설정)
```

Android 디버그 APK 빌드:

```bash
npx cap sync android
cd android && ./gradlew assembleDebug
```

### 주요 환경 변수

전체 키 발급 방법과 세부 설명은 [`.env.example`](.env.example)에 주석으로 정리되어 있습니다.

| 구분       | 환경 변수                                                                                                                                            | 비고                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 필수(로컬) | `DATABASE_URL`, `AUTH_SECRET`                                                                                                                        | 로컬 Postgres는 `postgresql://hamkke:hamkke@localhost:5432/hamkke`   |
| 인증       | `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AUTH_RESEND_KEY`, `EMAIL_FROM`                                                                              | `AUTH_RESEND_KEY` 미설정 시 Google 로그인만 노출                     |
| Realtime   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_PRIVATE_KEY`                                | JWT 키 미설정 시 공개 채널 폴백                                      |
| 미디어(R2) | `R2_BUCKET_NAME`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`                                                                        | 미설정 시 업로드 기능 비활성                                         |
| 푸시(FCM)  | `NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_ADMIN_*`                                                                                                         | 웹·Android 푸시 알림                                                 |
| 결제       | `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_PREMIUM_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `PREMIUM_OPEN`, `QUOTA_BYPASS_EMAILS` | `PREMIUM_OPEN=1`일 때만 유료 결제 노출                               |
| Play 보고  | `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_PLAY_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PLAY_SERVICE_ACCOUNT_PRIVATE_KEY`                                           | Android 한국 대체 결제 거래 보고                                     |
| 선택 기능  | `APP_URL`, `DEMO_MODE`, `CRON_SECRET`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_MAP_TILE_LIGHT_URL`, `NEXT_PUBLIC_MAP_TILE_DARK_URL`                   | `DEMO_MODE=true` 시 `/demo` 활성화, `CRON_SECRET` 미설정 시 크론 503 |

### 테스트 및 검증 명령어

Stripe 비밀키가 없는 로컬과 CI에서도 `verify`와 `test:e2e`는 내장 시뮬레이터([`scripts/stripe-sim.mjs`](scripts/stripe-sim.mjs))를 자동 기동해 구독 시나리오까지 실행합니다.

| 명령어                                        | 설명                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `npm run verify:fast`                         | ESLint, TypeScript 타입 검사, Prettier, 마이그레이션, Vitest(단위·Postgres 통합), 하네스 정적 규칙 검사 |
| `npm run verify`                              | `verify:fast` + Playwright E2E 전체 실행                                                                |
| `npm test`                                    | Vitest 단위 및 로컬 Postgres 통합 테스트                                                                |
| `npm run test:e2e`                            | Playwright 브라우저 E2E (`core-flow`, `i18n`, `polish`, `ux-improvements`)                              |
| `npm run lint` / `typecheck` / `format:check` | 린트, 타입 검사, 포맷 검사 개별 실행                                                                    |

## 기술 스택 및 디렉토리 구조

| 영역            | 기술                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 프레임워크      | Next.js 16 (App Router), React 19, TypeScript                                                                                                                                        |
| API·상태        | tRPC v11, TanStack Query, Zod, Zustand, ky, p-retry                                                                                                                                  |
| DB·인증         | PostgreSQL (Supabase), Prisma 7 (모델 23개, 마이그레이션 40개), Auth.js, jose                                                                                                        |
| 실시간·스토리지 | Supabase Realtime (Broadcast, Presence), Cloudflare R2                                                                                                                               |
| 결제·알림·관측  | Stripe, Google Play Billing 9.1 (한국 대체 결제), FCM, Resend, Sentry                                                                                                                |
| UI·지도·다국어  | Tailwind CSS v4, shadcn/ui (Radix), Vaul, Sonner, Motion, react-leaflet, Supercluster, Esri Gray Canvas, next-intl, `@date-fns/tz`, `es-hangul`, `@noble/hashes`, `barcode-detector` |
| 모바일·테스트   | Capacitor (Android), Jetpack Glance (Kotlin), Vitest, Playwright, GitHub Actions                                                                                                     |

```text
src/app/         페이지 및 Route Handlers (login, demo, onboarding, home, legal, account, api)
src/components/  공용 UI, 브랜드 로고, 로케일 전환, 라이트박스, 위치 선택 지도
src/server/      tRPC 라우터, 커플 접근 인가, 레이트리밋, 정식 경로 이동, 스토리지 정리, 데모, 위치 제공 기록, Play 보고
src/lib/         순수 계산 (시간대, 비행, BCBP, 지오펜스, 리와인드, 썸네일, EXIF/ISOBMFF 파서, 64비트 dHash, 이상치 탐지, 조사, 스크러빙) 및 외부 클라이언트
src/i18n/        한영 번역 리졸버 및 로케일 설정
messages/        한영 번역 사전 (ko.json, en.json)
src/trpc/        tRPC 서버·클라이언트 및 QueryClient 설정
src/data/        공항 좌표 데이터 (airports.json)
src/legal/       개인정보처리방침, 이용약관, 위치기반서비스 약관
prisma/          스키마 (23개 모델) 및 마이그레이션 (40개)
android/         Capacitor 셸, Jetpack Glance 홈 위젯, 한국 대체 결제 플러그인 (Kotlin)
scripts/         개발 시드, 썸네일 백필 CLI, Stripe 시뮬레이터, 배포 스모크, CI 하네스
docs/            상용 전환 비용 모델(OPERATING_COST.md) 및 설계 문서
e2e/             Playwright E2E 테스트 (핵심 흐름, 다국어 누락, UI 인터랙션)
```
