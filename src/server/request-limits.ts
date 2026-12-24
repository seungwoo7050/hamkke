import "server-only";
import type { Check } from "@/server/rate-limit";

// 기능별 요청 횟수 한도(ARCHITECTURE.md §7). 2인 대화에서 사람이 치는 속도로는
// 닿지 않게 넉넉히, 스크립트로 DB·Realtime·푸시를 채우는 것은 막을 만큼.
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const QUESTION_REMIND_COOLDOWN_MS = 12 * 60 * MINUTE;

export const REQUEST_LIMITS = {
  chatMessage: [
    { max: 60, windowMs: MINUTE },
    { max: 3000, windowMs: DAY },
  ],
  // 화면은 15초에 한 번 보낸다(src/app/home/location-context.tsx). 서버는 그보다
  // 조금 짧게 잡아 정상 전송은 막지 않고, 그보다 잦은 전송은 저장·브로드캐스트
  // 없이 무시한다.
  locationSend: [{ max: 1, windowMs: 10_000 }],
  // Checkout·Customer Portal 세션 생성(합산) - 매번 Stripe API를 부르고, 카드
  // 테스팅(훔친 카드 시험 결제)의 입구가 되지 않게.
  billingSession: [{ max: 10, windowMs: 60 * MINUTE }],
  // 모든 변경 요청(mutation)의 사용자별 전체 상한 - 위 개별 한도가 없는
  // 쓰기(터치·일정·캡슐 등)를 스크립트로 반복해 DB·푸시를 채우는 것의 안전망.
  anyMutation: [{ max: 600, windowMs: 10 * MINUTE }],
  // 대화(최대 30장)와 추억 분할 업로드(최대 90장 + 재시도 여유) 주소를 합산한다.
  uploadUrl: [
    { max: 120, windowMs: 10 * MINUTE },
    { max: 500, windowMs: DAY },
  ],
  // 데모 세션 생성은 IP 단위로 제한해 임시 공간이 무한 생성되지 않게 막는다.
  demoStart: [
    { max: 5, windowMs: 10 * MINUTE },
    { max: 20, windowMs: DAY },
  ],
  // 장소 검색은 외부 Nominatim 정책(과도한 호출 금지)을 지키면서 사용자 검색은 넉넉히 허용한다.
  placeSearch: [
    { max: 30, windowMs: MINUTE },
    { max: 300, windowMs: DAY },
  ],
  // 기존 R2 원본 메타데이터 백필 스캔은 스페이스 단위로 제한해 R2 읽기 폭주를 막는다.
  momentScan: [
    { max: 20, windowMs: 10 * MINUTE },
    { max: 60, windowMs: DAY },
  ],
  // 레거시 추억 썸네일/비디오 포스터 유휴 백필 한도.
  momentThumbBackfill: [
    { max: 60, windowMs: 10 * MINUTE },
    { max: 300, windowMs: DAY },
  ],
  // 사서함 수동 답변 요청(콕 찌르기)은 12시간에 한 번만 보낼 수 있게 제한한다.
  questionRemind: [{ max: 1, windowMs: QUESTION_REMIND_COOLDOWN_MS }],
} as const;

export const chatMessageCheck = (userId: string): Check[] => [
  { bucket: "chat.send", subject: userId, limits: REQUEST_LIMITS.chatMessage },
];

export const uploadUrlCheck = (userId: string): Check[] => [
  { bucket: "upload.url", subject: userId, limits: REQUEST_LIMITS.uploadUrl },
];

export const locationSendCheck = (userId: string): Check[] => [
  { bucket: "location.send", subject: userId, limits: REQUEST_LIMITS.locationSend },
];

/** 위치 스냅샷(LocationPing) 보관 기간 - 화면은 최신 한 건만 읽는다. */
export const LOCATION_PING_RETENTION_MS = 7 * DAY;

export const billingSessionCheck = (userId: string): Check[] => [
  { bucket: "billing.session", subject: userId, limits: REQUEST_LIMITS.billingSession },
];

export const anyMutationCheck = (userId: string): Check[] => [
  { bucket: "mutation", subject: userId, limits: REQUEST_LIMITS.anyMutation },
];

export const demoStartCheck = (ip: string): Check[] => [
  { bucket: "demo.start", subject: ip, limits: REQUEST_LIMITS.demoStart },
];

export const placeSearchCheck = (userId: string): Check[] => [
  { bucket: "location.searchPlaces", subject: userId, limits: REQUEST_LIMITS.placeSearch },
];

export const momentScanCheck = (spaceId: string): Check[] => [
  { bucket: "moment.scan", subject: spaceId, limits: REQUEST_LIMITS.momentScan },
];

export const momentThumbBackfillCheck = (spaceId: string): Check[] => [
  {
    bucket: "moment.thumbBackfill",
    subject: spaceId,
    limits: REQUEST_LIMITS.momentThumbBackfill,
  },
];

export const questionRemindCheck = (userId: string): Check[] => [
  { bucket: "question.remind", subject: userId, limits: REQUEST_LIMITS.questionRemind },
];
