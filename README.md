<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-ko-dark.svg">
    <img src="assets/brand/logo-ko.svg" alt="함께 Hamkke" width="220">
  </picture>
</p>

<p align="center">장거리 연애 커플을 위한 2인 전용 프라이빗 웹 및 Android 애플리케이션</p>

<p align="center">
  Next.js 16 | TypeScript | tRPC | Prisma | PostgreSQL (Supabase) | Cloudflare R2 | Capacitor | Stripe
</p>

<p align="center">
  <a href="https://hamkke-sooty.vercel.app"><strong>라이브 데모: https://hamkke-sooty.vercel.app</strong></a><br/>
  <a href="https://hamkke-sooty.vercel.app/demo">Google 로그인 없이 가상 파트너와 체험하기 (/demo)</a>
</p>

## 미리보기

<p align="center"><img src="assets/screenshots/screens-light.png" alt="우리, 대화, 기억, 위치 시트 4컷 미리보기 (라이트 모드)" width="880"></p>

<details>
<summary>다크 모드 미리보기 펼치기</summary>
<p align="center"><img src="assets/screenshots/screens-dark.png" alt="우리, 대화, 기억, 위치 시트 4컷 미리보기 (다크 모드)" width="880"></p>
</details>

## 한눈에 보기

시차와 물리적 거리를 두고 생활하는 2인 커플을 위한 프라이빗 웹 및 Android 애플리케이션입니다. 서로의 현지 시각, 날씨, 수면 추정, 비행 상태, 대화, 일정, 위치 공유를 하나의 공유 공간(Space)에서 관리합니다.

- **초대코드 기반 2인 전용 공간**: 초대코드로 연결된 두 사람만 사용하며 공개 가입, 검색, 친구 추천 기능이 없습니다. 양쪽이 각자 초대코드를 먼저 만든 상태에서 한쪽이 상대 코드를 직접 입력하면 빈 대기 공간을 정리한 뒤 합류합니다.
- **단일 코드베이스 및 단일 목적 화면**: 하단 탭 세 개(우리, 대화, 기억)와 시트로 화면을 구성하고 웹과 Android 앱이 동일한 Next.js 코드베이스를 공유합니다.
- **출시 기준 컴플라이언스**: 위치정보법 동의와 제공 사실 기록, 개인정보처리방침과 약관, 회원 탈퇴, Google Play 한국 대체 결제, 무중단 배포 파이프라인을 포함합니다.

## 주요 기능

| 화면     | 하는 일                                                                                                                                                                                                                                                                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **우리** | 두 사람의 지금을 한 장면으로 보여 줍니다. 서로의 현지 시각, 시간대에 따라 바뀌는 하늘, 날씨, 수면 추정("자고 있을 시간"), 둘 사이 거리                                                                                                                                       |
| **대화** | 자동 확장 멀티라인 입력창(`.chat-scrollbar` 분리 래퍼)과 `+` 플로팅 메뉴(최대 30개 사진·영상 다중 전송, 녹음 취소·타이머가 포함된 음성 메시지, 터치)를 제공합니다. 읽음·입력 중 표시, 본인 메시지·첨부 삭제, 채팅 미디어 원본 뷰어, 스크롤 위치 보존을 지원합니다            |
| **기억** | 다가올 일(만남, 비행, 시작 연도·주년을 표기하는 기념일, 공유 캘린더, 타임캡슐)과 지나온 일(최대 90개 30장씩 자동 분할 업로드·SHA-256 중복 방지·EXIF/MP4 메타데이터 추출·자연 비율 갤러리·원본 뷰어·미디어맵 동선을 지원하는 사진·영상, 만남 지도, 열린 캡슐, 지난 질문과 답) |
| **시트** | 위치(지도, 위치 공유 시작)와 설정(내 이름 변경, 위치 공유 토글, 도착 알림 장소, 언어, 요금제·저장 공간 분리 사용량·오래된 채팅 미디어 자동 정리 토글, 새 소식 팝업 재열람, 정책 문서, 탈퇴)                                                                                  |

- **생각하고 있어요**: 우리 탭의 핵심 버튼으로, 누르면 하트 채우기 모션과 햅틱이 반응하고 오늘 주고받은 횟수가 표시되며 받은 터치는 손글씨로 남습니다.
- **상황 카드**: 오늘의 질문, D-day, 기념일, 도착한 캡슐, 비행 중 같은 상황을 우선순위대로 최대 두 장만 보여 줍니다. 만남이 가까워지면 장면 자체가 바뀝니다.
- **비행 모드**: 탑승권 바코드(IATA BCBP)를 브라우저에서 스캔해 등록하면 해당 사람 쪽이 "하늘 위"로 바뀌어 예정 시각과 대권 경로 기준 진행률과 남은 시간을 보여 줍니다.
- **Android 홈 화면 위젯**: 상대의 지금 시각, 시차, 거리, 마지막 터치를 표시합니다.
- **개별 언어와 테마**: 한국어와 영어를 각자 독립적으로 선택하고 푸시 알림은 수신자 언어로 발송하며 다크 모드는 시스템을 따릅니다.

## 아키텍처

```mermaid
flowchart TB
  subgraph Client["클라이언트"]
    W["웹 / PWA"]
    A["Android 앱<br/>(Capacitor 웹뷰 + Kotlin 위젯/결제 플러그인)"]
  end

  subgraph Vercel["Next.js 16 (App Router) on Vercel (sin1)"]
    T["tRPC v11 라우터<br/>spaceProcedure 공간 인가"]
    SA["RSC / Server Actions<br/>demo, account, locale, auth"]
    API["Route Handlers<br/>auth, Stripe webhook, /api/widget, health, SW"]
    BG["Next.js after()<br/>푸시 알림, 데모 봇 응답, 만료 정리"]
  end

  DB[("Supabase Postgres (ap-southeast-1)<br/>Prisma 7 (Vercel max 1), 22개 모델 전 테이블 RLS")]
  RT["Supabase Realtime<br/>space:{id} 서버 전용 / space:{id}:presence"]
  R2["Cloudflare R2<br/>pending/ 2단계 승격, 서명 PUT/GET"]
  STRIPE["Stripe<br/>Checkout, Portal, Webhook"]
  EXT["Google Play Developer API<br/>FCM, Resend, Open-Meteo, Sentry"]

  W & A --> T & SA & API
  W & A -- "서명 PUT / GET" --> R2
  W & A -- "공간 JWT (설정 시 private)" --> RT
  T & SA & API --> DB
  T & SA & API -- "broadcastToSpace (httpSend)" --> RT
  T & SA & API -- "HeadObject / CopyObject / Delete" --> R2
  T & SA & API --> BG
  T & API --> STRIPE
  STRIPE -- "서명 Webhook" --> API
  API & BG --> EXT
```

### 무중단 배포 파이프라인

`main` 브랜치 push 시 GitHub Actions([`.github/workflows/ci.yml`](.github/workflows/ci.yml))가 `verify:fast`(린트, 타입 검사, Prettier, Vitest 실제 Postgres 통합 테스트, 정적 규칙), `next build`, Playwright E2E(비밀키가 없을 때 내장 `stripe-sim.mjs` 자동 기동)를 통과한 뒤 아래 순서로 배포합니다. 또한 3일 주기 `keepalive` 스케줄이 운영 `/api/health`를 점검해 Supabase 무료 티어 비활성 중단을 방지합니다.

```mermaid
flowchart LR
  CI["CI 게이트<br/>verify:fast + Playwright E2E"] --> A["Vercel 빌드<br/>(--skip-domain, 이전 도메인 유지)"]
  A --> B["운영 DB 마이그레이션<br/>(prisma migrate deploy)"]
  B --> C["프리뷰 스모크 테스트<br/>(bypass 검증)"]
  C --> D["도메인 전환<br/>(vercel promote)"]
  D --> E["무인증 공개 스모크<br/>(운영 URL 재검증)"]
```

- 빌드가 실패하면 운영 DB 마이그레이션 전에 중단하고, 프리뷰 스모크 테스트(`/api/health`, 로그인, 정책 페이지)가 실패하면 도메인을 이전 배포에 유지합니다.
- 마이그레이션이 먼저 적용되므로 이전 배포 코드도 새 스키마에서 동작하도록 열 삭제나 이름 변경은 두 번의 배포로 나누어 진행합니다.

## 핵심 기술 의사결정

### 1. 공간 단위 구독 동시성 제어, 비순서 웹훅 복구 및 Google Play 한국 대체 결제

- **문제**: 구독은 개인이 아니라 2인 공유 공간(`Space`, `spaceId @unique`) 단위로 적용됩니다. 두 멤버가 동시에 결제를 시작하면 Stripe Customer와 Checkout 세션이 중복 생성될 수 있고, 해지 후 재구독 시 유니크 제약 충돌(`P2002`)이나 지연 도착한 과거 웹훅이 활성 구독을 덮어쓰는 문제가 재현됐습니다. Android 앱에서는 Play Billing과 Stripe 이중 구독 관리 대신 한국 대체 결제 프로그램을 택해 외부 거래 및 환불 보고 의무를 서버에서 처리해야 했습니다.
- **해결**:
  - **결제 직렬화**: [`billing.createCheckoutSession`](src/server/trpc/routers/billing.ts)이 20초 트랜잭션 안에서 `pg_advisory_xact_lock(hashtext('checkout:' + spaceId))`를 잡아 공간당 Stripe Customer와 열린 Checkout 세션을 1개로 제한하고, `playToken`이 다른 기존 열린 세션은 만료시킵니다.
  - **웹훅 원천 역조회 및 중복 복구**: [`src/app/api/webhooks/stripe/route.ts`](src/app/api/webhooks/stripe/route.ts)는 원문 `stripe-signature`를 검증한 뒤 웹훅 본문을 신호로만 취급하고 `stripe.subscriptions.retrieve`로 최신 상태를 다시 조회해 `spaceId` 기준으로 반영합니다. 이미 활성 구독이 있는 공간에 다른 구독이 생성되면 `resolveDuplicate()`가 기존 구독을 재확인한 뒤 멱등키(`cancel-duplicate-*`, `refund-duplicate-*`)로 중복 구독을 자동 취소하고 환불합니다.
  - **Google Play 한국 대체 결제**: Kotlin Capacitor 플러그인([`AlternativeBillingPlugin.kt`](android/app/src/main/java/com/hamkke/app/billing/AlternativeBillingPlugin.kt), Play Billing 9.1)이 기기 지원 여부 확인, 안내 다이얼로그, 거래 토큰 발급을 맡고, 서버([`src/server/play-reporting.ts`](src/server/play-reporting.ts))가 `jose` RS256 OAuth JWT로 최초 결제, 갱신, 전액 및 부분 환불을 Google Play Developer API에 보고합니다(`409 Conflict`는 멱등 성공 처리, 그 외 비정상 응답이나 오류는 예외를 던져 HTTP 500 반환으로 Stripe 재시도 활용).
- **검증**: Stripe 테스트 키 환경의 [`billing.test.ts`](src/server/trpc/routers/billing.test.ts)와 [`route.test.ts`](src/app/api/webhooks/stripe/route.test.ts)에서 2인 동시 결제의 단일 Customer/Checkout 세션 수렴과 중복 구독 자동 취소/환불을 검증했고, 키 없이도 실행되는 `route.test.ts` 및 [`play-reporting.test.ts`](src/server/play-reporting.test.ts)에서 비순서 웹훅과 RS256 거래 보고를 검증했습니다. Stripe 비밀키가 없는 로컬과 CI에서도 내장 시뮬레이터([`scripts/stripe-sim.mjs`](scripts/stripe-sim.mjs))를 자동 기동해 [`e2e/core-flow.spec.ts`](e2e/core-flow.spec.ts) 구독 시나리오를 건너뛰지 않고 실행합니다.

| 항목       | 무료 | 프리미엄  |
| ---------- | ---- | --------- |
| 사진, 영상 | 30개 | 제한 없음 |
| 예약 캡슐  | 3개  | 제한 없음 |
| 만남 지도  | 20곳 | 제한 없음 |
| 저장 공간  | 1GB  | 20GB      |

> 결제 기능은 구현과 검증이 완료돼 있으며 현재 환경 변수(`PREMIUM_OPEN`)로 유료 플랜 노출을 비활성화한 상태입니다. Google Play Developer API 실운영 호출은 Play Console 서비스 계정 등록 후 활성화됩니다.

### 2. 2단계 R2 직접 업로드(`pending/` 승격), SigV4 크기 바인딩 및 용량 직렬화

- **문제**: 최대 100MB 영상을 Vercel 서버리스 함수로 중계하면 페이로드와 타임아웃 한계에 걸립니다. 반대로 단순 Presigned PUT만 발급하면 1000B로 서명한 URL에 11MB 파일을 올리거나, `text/html` MIME 위조, 타 공간 객체 키 탈취, URL 선발급 후 동시 등록으로 무료 한도(30개, 1GB) 초과, 미등록 고아 파일 누적 문제가 발생합니다.
- **해결**:
  - **SigV4 크기 바인딩과 직접 업로드**: [`src/lib/r2.ts`](src/lib/r2.ts)는 R2와 호환되지 않는 자동 체크섬을 끄고(`WHEN_REQUIRED`) `PutObjectCommand`에 `ContentLength`를 서명 바인딩합니다(사진 10MB, 음성 5MB, 영상 100MB). 클라이언트는 `ky`와 `p-retry`([`src/lib/upload-client.ts`](src/lib/upload-client.ts))로 직접 업로드합니다.
  - **2단계 `pending/` 승격, 다중 업로드 파이프라인 및 SHA-256 R2 공유**: 업로드는 항상 임시 접두사 `pending/{folder}/{spaceId}/{uuid}`로 먼저 들어갑니다([`src/server/uploads.ts`](src/server/uploads.ts)). 클라이언트는 채팅 최대 30개(31개 이상 초과 시 확인 다이얼로그로 선별 전송)와 추억 최대 90개(30개씩 최대 3묶음 자동 분할 `runChunkedUploadQueue`, Screen Wake Lock, 앞 24개 썸네일 메모리 보호, 91개 이상 제외 안내)를 모바일 OOM 방지를 위해 순차 `computeFileSha256` 해싱한 뒤([`upload-client.ts`](src/lib/upload-client.ts)), [`runUploadQueue`](src/lib/upload-queue.ts)로 R2 PUT은 최대 3개 병렬·DB 등록은 직렬 1개로 파이프라이닝해 `pg_advisory_xact_lock(hashtext('uploads:' + spaceId))` 경합을 차단합니다. 등록 API([`moment.ts`](src/server/trpc/routers/moment.ts), [`chat.ts`](src/server/trpc/routers/chat.ts))는 ① 건수·중복 해시 검사(`moment`는 `CONFLICT`, 추억·채팅 교차 동일 해시는 `createFromSharedHash`/`sendSharedMedia` 0바이트 공유) ② 테넌트 경로 및 R2 `HeadObject` 실존/크기/MIME 검증 ③ 고유 R2 키 기준 중복 제거 스토리지 집계 및 옵트인 2단계 정리([`storage-quota.ts`](src/server/storage-quota.ts): 1단계 추억 동일 해시 무손실 대체 -> 2단계 추억·텍스트를 제외한 순수 채팅 미디어 FIFO 정리) ④ 정규 경로 승격 ⑤ DB 행 생성 순으로 처리합니다. 삭제(`moment.delete`, `chat.delete`)는 `deleteUploadIfUnreferenced`로 남은 참조가 0건일 때만 R2 객체를 선삭제합니다. 미등록 `pending/` 객체는 R2 1일 수명 주기 규칙으로 정리되며, 조회는 1시간 만료 서명 GET URL만 허용합니다.
  - **공간 단위 무제한 우회 (`QUOTA_BYPASS_EMAILS`)**: 환경 변수에 등록된 이메일 사용자가 속한 공간(`Space`)은 두 사람 모두 저장 용량·추억·캡슐·만남 지도 한도를 우회합니다([`plan.ts`](src/lib/plan.ts)).
- **검증**: 실제 R2 키 환경과 Postgres 통합 테스트([`chat.test.ts`](src/server/trpc/routers/chat.test.ts), [`moment.test.ts`](src/server/trpc/routers/moment.test.ts), [`plan.test.ts`](src/lib/plan.test.ts), [`upload-queue.test.ts`](src/lib/upload-queue.test.ts), [`billing-usage.test.ts`](src/server/trpc/routers/billing-usage.test.ts))에서 4B 서명 URL에 4096B PUT 요청 시 HTTP 403 거절, 타 공간 키 거부, 30건 한도 동시 등록 직렬화, SHA-256 중복 차단 및 0바이트 교차 공유, 참조 카운트 기반 R2 삭제, 2단계 무손실 대체·채팅 전용 FIFO 정리(추억·텍스트 무변경), 공간 단위 무제한 우회를 검증했습니다. (트레이드오프: 승격 직후 DB 커밋이 실패하면 정규 경로에 미참조 객체가 남을 수 있으며, 공간 탈퇴 시 접두사 일괄 삭제로 정리됩니다.)

### 3. 다계층 공간 격리(`spaceProcedure`, 전 테이블 RLS CI 가드) 및 이중 채널 Realtime

- **문제**: Auth.js와 Prisma가 Supabase `public` 스키마에 테이블을 생성하면 기본 상태에서 PostgREST Data API가 노출될 수 있으며, 실제 감사 중 공개 키로 `/rest/v1/Session`이 HTTP 200 응답을 반환하는 취약점을 발견했습니다. 또한 Supabase Auth가 아닌 Auth.js(`cuid`)를 쓰므로 `auth.uid()`를 그대로 쓸 수 없었고, 로컬 Supabase 스택 테스트에서 `realtime.messages` RLS가 `phx_join` 시점에만 평가되어 메시지 단위 정책이 동작하지 않는 제약을 확인했습니다.
- **해결**:
  - **애플리케이션 및 DB 이중 격리**: 페어링, 헬스체크, 사용자 범위 설정(`profile` 쓰기, `push.registerToken`)을 제외한 모든 공간 기능 라우터는 [`spaceProcedure`](src/server/trpc/init.ts)에서 활성 공간 멤버십을 검증하고, Android Jetpack Glance 위젯([`GET /api/widget`](src/app/api/widget/route.ts), [`WidgetRepository.kt`](android/app/src/main/java/com/hamkke/app/widget/WidgetRepository.kt))도 WebView 세션 쿠키를 재사용해 `createCaller`로 같은 권한 규칙을 인프로세스 호출합니다. DB 계층에서는 마이그레이션([`lock_down_public_tables`](prisma/migrations/20261001172802_lock_down_public_tables/migration.sql))으로 당시 20개 테이블의 RLS를 켜고 `anon`/`authenticated` 권한과 기본 권한을 회수했으며, 이후 추가된 2개 테이블(`LocationProvision`, `PlayExternalTransaction`) 마이그레이션에도 RLS를 적용해 22개 전 테이블을 잠갔습니다.
  - **이중 채널 ES256 Private Realtime**: [`src/server/realtime-token.ts`](src/server/realtime-token.ts)가 `space_id` 클레임이 담긴 1시간 만료 ES256 JWT를 서명하고, [`src/lib/supabase/browser.ts`](src/lib/supabase/browser.ts)가 첫 구독 전에 토큰 설정과 중복 호출 병합을 마칩니다. 채널은 `space:{id}`(멤버 수신 전용, 서버만 [`broadcast.ts`](src/lib/supabase/broadcast.ts)의 `httpSend()`로 발신)와 `space:{id}:presence`(프레즌스 및 입력 중 표시용 클라이언트 쓰기 허용)로 분리해 메시지 위조를 막습니다.
- **검증**: [`src/server/db-security.test.ts`](src/server/db-security.test.ts)가 매 CI 실행마다 `pg_class.relrowsecurity`를 조회해 RLS가 빠진 새 테이블이 생기면 즉시 실패합니다. Private Realtime 이중 채널은 [`realtime-token.test.ts`](src/server/realtime-token.test.ts)와 로컬 Supabase 스택 통합 스크립트([`scripts/check-realtime-private.mts`](scripts/check-realtime-private.mts))로 검증했습니다.

> 운영 상태 안내: `spaceProcedure`와 22개 테이블 DB RLS는 라이브 배포에 상시 적용돼 있습니다. Private Realtime ES256 채널은 `SUPABASE_JWT_PRIVATE_KEY` 등록 시 활성화되며, 현재 무료 티어 라이브 데모에서는 해당 키가 미등록 상태라 공개 채널 폴백으로 동작합니다.

### 4. 추가 운영 설계 요약

- **서버리스 풀 안정화, 즉시 탭 전환 및 비동기 분리**: 운영 DB(`ap-southeast-1`)와 지연을 줄이도록 Vercel 함수 리전을 `sin1`([`vercel.json`](vercel.json))으로 고정했습니다. Supabase Free Session pooler(`5432`, 전역 15 커넥션)에서 람다별 풀 경합으로 발생하던 `P2039(EMAXCONNSESSION)` 오류와 세션 조회 실패 시 `/login` 이탈을 해소하기 위해 Vercel 환경 Prisma 풀을 `max: 1`, `idleTimeoutMillis: 2_000`, `allowExitOnIdle: true`, 프로덕션 `globalThis` 싱글톤([`prisma.ts`](src/lib/prisma.ts))으로 전환했습니다. 하단 3개 탭(`/home`, `/home/chat`, `/home/memories`)에서는 페이지 서버 DB 호출과 `loading.tsx`/`template.tsx`를 제거해 탭 전환 시 DB 커넥션 소비 없이 `<Link prefetch>`와 TanStack Query 캐시(`staleTime: 60s`, Broadcast 시 `setQueryData` 직접 갱신)로 즉시 전환되도록 정리했습니다([`chat/page.tsx`](src/app/home/chat/page.tsx), [`chat-view.tsx`](src/app/home/chat-view.tsx), [`bottom-nav.tsx`](src/app/home/bottom-nav.tsx)). 또한 `HomeLayout`의 `partnerStatus` 및 `deviceLocale` 통합([`home.ts`](src/server/trpc/routers/home.ts), [`layout.tsx`](src/app/home/layout.tsx)), 공개 채널 모드 `/api/trpc/realtime.token` 생략([`browser.ts`](src/lib/supabase/browser.ts)), 닫힌 설정 시트 지연 조회([`settings-sheet.tsx`](src/app/home/settings-sheet.tsx)), 변경 없는 프로필 쓰기 제거([`app-effects.tsx`](src/app/home/app-effects.tsx)), `React.cache(auth)`([`auth.ts`](src/auth.ts)), 언어 종속 쿼리 선별 무효화([`language-section.tsx`](src/app/home/language-section.tsx)), Next.js `after()` 비동기 분리([`after-response.ts`](src/server/after-response.ts))를 함께 적용했습니다. 비로그인 `/demo`는 스키마 변경 없이 `@demo.hamkke.local` 도메인으로 가상 커플 공간과 규칙 기반 봇 응답을 제공합니다([`demo.ts`](src/server/demo.ts)).
- **외부 의존성 없는 EXIF/ISOBMFF 스트리밍 메타데이터 파싱·백필, 시간 근접 위치 추천과 미디어맵**: 사진(JPEG APP1, PNG `eXIf`, WebP `EXIF`)과 영상(MP4/MOV)의 촬영 시각·GPS·원본 해상도·길이를 외부 패키지 없이 순수 TypeScript 바이트 파서([`src/lib/media-metadata.ts`](src/lib/media-metadata.ts))로 추출합니다. 최대 100MB 영상은 파일 전체를 메모리에 올리지 않고 `SliceableSource`(`Blob.slice` / R2 `Range` 읽기)로 최상위 ISOBMFF 박스 헤더만 점프해 `moov`(`mvhd`·`tkhd`·`©xyz` ISO 6709)만 부분 읽기합니다. 기존에 업로드된 R2 원본도 `Moment.metadataScannedAt` 멱등 마커와 [`moment-backfill.ts`](src/server/moment-backfill.ts)로 `Range` 부분 읽기 1회 자동 백필(사용자 입력값 비파괴 병합)을 지원하며, 모바일 브라우저 보안 정책 등으로 GPS만 빠진 사진은 같은 공간의 파트너·본인 위치 기록 사진과 30분·1시간·3시간 범위로 비교해 권장 위치를 제안하고 선택 항목만 비파괴 적용합니다([`moment-location-sync.ts`](src/lib/moment-location-sync.ts), `moment.locationSuggestions`/`applyLocationSuggestions`, 편집 시 날짜 미변경 원본 `takenAt` 시·분·초 보존). 서버([`moment.ts`](src/server/trpc/routers/moment.ts))는 `COALESCE("takenAt", "createdAt") DESC, "id" DESC` keyset 커서 정렬, 메타데이터 미입력 필터, 촬영일 오름차순 `mapPoints`를 제공하고, 화면([`moment-feed.tsx`](src/app/home/moment-feed.tsx), [`moment-map.tsx`](src/app/home/moment-map.tsx))은 2열 높이 밸런싱 자연 비율 그리드, 풀스크린 원본 뷰어([`media-lightbox.tsx`](src/components/media-lightbox.tsx)), Leaflet 동선(`Polyline`)과 OpenStreetMap Nominatim 프록시([`geocoding.ts`](src/lib/geocoding.ts)) 기반 장소 검색·줌·`data-vaul-no-drag` 위치 편집기([`location-picker-map.tsx`](src/components/location-picker-map.tsx))를 사진·함께한 곳·도착 알림([`geofence-manager.tsx`](src/app/home/geofence-manager.tsx))에 공통 제공합니다.
- **계정 단위 패치노트 게이트와 기억 편집 일관성**: `User.lastSeenPatchVersion`과 가입 시각 비교([`src/lib/changelog.ts`](src/lib/changelog.ts))로 패치 발행 전 가입한 기존 계정에게만 릴리즈당 1회 새 소식 팝업을 띄우고, 신규 가입자와 데모 체험 계정은 방해하지 않습니다([`patch-notes-dialog.tsx`](src/app/home/patch-notes-dialog.tsx)). 기념일·카운트다운·일정·함께한 곳 모두 수정 시트를 지원하며, 달력([`calendar.tsx`](src/components/ui/calendar.tsx))은 연·월 드롭다운을 기본 제공합니다.
- **Redis 없는 레이트리밋, 양방향 페어링, 회원 탈퇴**: `pg_advisory_xact_lock` 기반 슬라이딩 윈도우와 선점 후 해제(Reserve-and-Release)로 초대코드 추측 동시 20건 요청을 정확히 5건 검사 + 15건 `429`로 제어하고([`pairing/rate-limit.ts`](src/server/pairing/rate-limit.ts)), 조건부 `UPDATE`로 동시 수락 및 양방향 코드 교착을 해소합니다([`pairing.ts`](src/server/trpc/routers/pairing.ts)). 계정 삭제는 Stripe 즉시 해지, R2 접두사 삭제, DB 연쇄 삭제 순으로 처리합니다([`account-deletion.ts`](src/server/account-deletion.ts)).
- **위치정보법 준수 및 오류 스크러빙**: 위치 제공 기록은 `INSERT ... ON CONFLICT DO UPDATE`로 시간당 1행 병합(동시 10건 -> 1행)과 186일 쓰기 시점 정리, CAS 30일 묶음 고지를 구현했습니다([`location-provision.ts`](src/server/location-provision.ts)). 지오펜스는 정확도 필터와 `50m + accuracy` 히스테리시스를 적용하고([`geofence.ts`](src/lib/geofence.ts)), Sentry 전송 전 이메일, 메시지 본문, 좌표, 토큰을 재귀 제거합니다([`sentry-scrub.ts`](src/lib/sentry-scrub.ts)).
- **비행 추정, 시간대, 한국어 조사**: 탑승권 바코드(IATA BCBP)는 브라우저에서 편명, 공항, 날짜만 추출하고 이름과 예약번호는 파기합니다([`boarding-pass-scan.tsx`](src/app/home/boarding-pass-scan.tsx), [`bcbp.ts`](src/lib/bcbp.ts)). 대권 경로와 날짜변경선 보정([`flight.ts`](src/lib/flight.ts)), `Intl.DateTimeFormat` 기반 시간대 검증과 `@date-fns/tz` 시차 및 수면 추정([`timezone.ts`](src/lib/timezone.ts)), `es-hangul` 기반 조사 처리([`josa.ts`](src/lib/josa.ts))를 순수 함수로 분리했습니다.
- **상용 전환 비용 모델 및 단계적 인프라 확장**: 초기 무료 베타(`PREMIUM_OPEN=0`)는 Vercel Hobby·Supabase Free·R2 무료 10GB 조합으로 서버 고정비 0원으로 검증하고, 유료 오픈(`PREMIUM_OPEN=1`) 이후 커플 수(10~10,000쌍)·유료 전환율(2~7%)·무료 유저 부양 비용을 반영한 월 유지비, 권장 구독가(커플당 월 4,900원, BEP 유료 22~27커플), 인프라 증설 임계점을 [`docs/OPERATING_COST.md`](docs/OPERATING_COST.md)에 정리했습니다.

## 기술 스택 및 디렉터리 구조

| 영역             | 기술                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| 프레임워크       | Next.js 16 (App Router), React 19, TypeScript                                                                   |
| API 및 상태      | tRPC v11, TanStack Query, Zod, Zustand, ky, p-retry                                                             |
| DB 및 인증       | PostgreSQL (Supabase), Prisma 7 (모델 22개, 마이그레이션 35개), Auth.js, jose                                   |
| 실시간 및 미디어 | Supabase Realtime (Broadcast, Presence), Cloudflare R2                                                          |
| 결제 및 푸시     | Stripe, Google Play 한국 대체 결제 (Play Billing 9.1), FCM, Resend, Sentry                                      |
| UI 및 다국어     | Tailwind CSS v4, shadcn/ui (Radix), Vaul, Sonner, Motion, next-intl, `@date-fns/tz`, `es-hangul`, react-leaflet |
| 모바일           | Capacitor (Android), Jetpack Glance 홈 위젯 (Kotlin)                                                            |
| 품질 및 CI       | Vitest, Playwright, GitHub Actions                                                                              |

```text
src/app/         라우트 (login, demo, onboarding, home, legal, account, api)
src/components/  공용 UI, 브랜드 로고, 로케일 전환 컴포넌트
src/server/      tRPC 라우터, 권한, 레이트리밋, 업로드 승격, 데모, 위치 제공 기록, Play 보고
src/lib/         순수 계산 (시간, 거리, 비행, 요금제, 조사, 스크러빙) 및 외부 클라이언트
src/i18n/        한영 번역 리졸버 및 로케일 설정
messages/        한영 번역 사전 (ko.json, en.json)
src/trpc/        tRPC 서버/클라이언트 및 QueryClient 설정
src/data/        공항 좌표 데이터 (airports.json)
src/legal/       개인정보처리방침, 이용약관, 위치기반서비스 약관
prisma/          스키마 (22개 모델) 및 마이그레이션 (35개)
android/         Capacitor 셸, 홈 화면 위젯 및 대체 결제 플러그인 (Kotlin)
docs/            상용 전환 비용 모델 및 인프라 확장 가이드 (OPERATING_COST.md)
e2e/             Playwright 핵심 흐름 및 다국어 누락 검사
```

## 테스트

단위 테스트, 실제 PostgreSQL 통합 테스트, 브라우저 E2E, 정적 보안 규칙을 계층별로 나누어 검증합니다.

- **DB 보안 및 동시성 통합 테스트 (Vitest + 로컬 Postgres)**:
  - 전 테이블 RLS 가드: [`src/server/db-security.test.ts`](src/server/db-security.test.ts)
  - 결제 동시성, 웹훅 재조회, Play 보고: [`billing.test.ts`](src/server/trpc/routers/billing.test.ts), [`route.test.ts`](src/app/api/webhooks/stripe/route.test.ts), [`play-reporting.test.ts`](src/server/play-reporting.test.ts)
  - 2단계 업로드 및 용량 직렬화: [`moment.test.ts`](src/server/trpc/routers/moment.test.ts), [`chat.test.ts`](src/server/trpc/routers/chat.test.ts)
  - 페어링 경합, 레이트리밋, 계정 삭제, 위치 제공 기록: [`pairing.test.ts`](src/server/trpc/routers/pairing.test.ts), [`rate-limit.test.ts`](src/server/rate-limit.test.ts), [`account-deletion.test.ts`](src/server/account-deletion.test.ts), [`location-provision.test.ts`](src/server/location-provision.test.ts)
- **순수 로직 단위 테스트 (Vitest)**: [`media-metadata.test.ts`](src/lib/media-metadata.test.ts), [`moment-location-sync.test.ts`](src/lib/moment-location-sync.test.ts), [`upload-queue.test.ts`](src/lib/upload-queue.test.ts), [`upload-client.test.ts`](src/lib/upload-client.test.ts), [`plan.test.ts`](src/lib/plan.test.ts), [`geocoding.test.ts`](src/lib/geocoding.test.ts), [`changelog.test.ts`](src/lib/changelog.test.ts), [`bcbp.test.ts`](src/lib/bcbp.test.ts), [`flight.test.ts`](src/lib/flight.test.ts), [`geofence.test.ts`](src/lib/geofence.test.ts), [`sentry-scrub.test.ts`](src/lib/sentry-scrub.test.ts), [`realtime-token.test.ts`](src/server/realtime-token.test.ts), [`moment-backfill.test.ts`](src/server/moment-backfill.test.ts)
- **브라우저 E2E (Playwright)**: [`e2e/core-flow.spec.ts`](e2e/core-flow.spec.ts) (페어링, 채팅, 위치 공유, 내장 `stripe-sim.mjs` 기반 구독 시나리오), [`e2e/i18n.spec.ts`](e2e/i18n.spec.ts) (영어 및 pseudo-locale 한국어 0자 검사), [`e2e/polish.spec.ts`](e2e/polish.spec.ts), [`e2e/ux-improvements.spec.ts`](e2e/ux-improvements.spec.ts) (채팅 스크롤바·`+` 메뉴·31개 초과 확인 다이얼로그·메시지 삭제, 추억 35개 자동 분할·썸네일 보호·중복 제외·재시도, 시간 근접 위치 추천·일괄 적용, 기념일 연도 드롭다운·수정, 자동 정리 토글, 이름 변경, 계정 단위 패치노트 팝업)

| 명령                                        | 하는 일                                                                           |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| `npm run verify:fast`                       | 린트, 타입 검사, 포맷, 마이그레이션, 단위/통합 테스트, 정적 규칙 검사             |
| `npm run verify`                            | `verify:fast` + Playwright E2E (포트 점유 확인, 내장 Stripe 시뮬레이터 자동 기동) |
| `npm test`                                  | Vitest (통합 테스트는 로컬 DB에 쓰고 정리)                                        |
| `npm run test:e2e`                          | Playwright E2E (로컬 DB 기준 실행)                                                |
| `npm run lint`, `typecheck`, `format:check` | ESLint, TypeScript 타입 검사, Prettier                                            |

## 로컬에서 실행하기

Node `24.21.0`과 Docker (PostgreSQL 16)가 필요합니다.

```bash
npm ci
cp .env.example .env          # 키마다 발급 방법이 주석으로 적혀 있습니다
docker compose up -d          # 로컬 Postgres
npx prisma migrate deploy && npx prisma generate
npm run dev                   # http://localhost:3000
npm run dev:seed-couple       # 페어링된 테스트 커플 생성 (출력된 세션 토큰을 쿠키 authjs.session-token에 설정)
```

`.env.example`의 키가 있으면 외부 연동까지 테스트 모드로 동작하고, Stripe 키가 없어도 `npm run verify`와 `npm run test:e2e`는 내장 시뮬레이터(`scripts/stripe-sim.mjs`)를 자동으로 띄워 구독 시나리오까지 검증합니다. `.env`에 `DEMO_MODE=true`를 설정하면 Google 로그인 없이 `/demo`에서 가상 파트너와 페어링된 임시 2인 공간을 바로 체험할 수 있습니다(24시간 만료 시 신규 데모 시작에서 지연 정리, 결제 및 미디어 업로드 차단).

```bash
# Android 디버그 APK 빌드
npx cap sync android
cd android && ./gradlew assembleDebug
```
