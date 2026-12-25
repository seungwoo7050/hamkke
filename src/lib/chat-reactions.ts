import { z } from "zod";

export const CHAT_REACTION_EMOJIS = ["❤️", "🥹", "😂", "👍", "🔥"] as const;

export type ChatReactionEmoji = (typeof CHAT_REACTION_EMOJIS)[number];

export const chatReactionEmojiSchema = z.enum(CHAT_REACTION_EMOJIS);

export type ChatMessageReaction = {
  userId: string;
  emoji: string;
};

/**
 * 2인 전용 공간에서 한 사용자의 리액션을 낙관적으로 토글·교체한다.
 * 같은 이모지면 제거하고, 다른 이모지면 교체하며, 없으면 추가한다.
 */
export function applyOptimisticReaction(
  reactions: readonly ChatMessageReaction[],
  userId: string,
  emoji: ChatReactionEmoji,
): ChatMessageReaction[] {
  const existing = reactions.find((r) => r.userId === userId);
  if (existing?.emoji === emoji) {
    return reactions.filter((r) => r.userId !== userId);
  }
  const rest = reactions.filter((r) => r.userId !== userId);
  return [...rest, { userId, emoji }];
}

export type GroupedChatReaction = {
  emoji: string;
  count: number;
  reactedByMe: boolean;
  userIds: string[];
};

/**
 * 메시지 리액션 목록을 이모지별로 묶고, 표시 순서(팔레트 우선 -> 추가 순서)대로 반환한다.
 */
export function groupReactionsByEmoji(
  reactions: readonly ChatMessageReaction[],
  currentUserId: string,
): GroupedChatReaction[] {
  if (reactions.length === 0) return [];
  const map = new Map<string, GroupedChatReaction>();
  for (const r of reactions) {
    const existing = map.get(r.emoji);
    if (existing) {
      if (!existing.userIds.includes(r.userId)) {
        existing.userIds.push(r.userId);
        existing.count++;
      }
      if (r.userId === currentUserId) existing.reactedByMe = true;
    } else {
      map.set(r.emoji, {
        emoji: r.emoji,
        count: 1,
        reactedByMe: r.userId === currentUserId,
        userIds: [r.userId],
      });
    }
  }
  const orderIndex = new Map<string, number>(CHAT_REACTION_EMOJIS.map((e, i) => [e, i]));
  return [...map.values()].sort((a, b) => {
    const ia = orderIndex.get(a.emoji) ?? 999;
    const ib = orderIndex.get(b.emoji) ?? 999;
    return ia - ib;
  });
}
