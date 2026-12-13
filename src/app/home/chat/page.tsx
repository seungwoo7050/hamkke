import { ChatView } from "../chat-view";

// "대화" 탭. 인증·페어링 가드는 layout.tsx가 맡고, 메시지 목록은 ChatView가
// TanStack Query 캐시로 불러온다 - 탭 전환 시 서버 DB 왕복과 전체 화면 로딩
// 깜빡임 없이 즉시 표시하고, 재방문 시 캐시에서 바로 그린다.
export default function ChatPage() {
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <ChatView />
    </main>
  );
}
