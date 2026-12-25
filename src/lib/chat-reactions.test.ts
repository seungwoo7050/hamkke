import { describe, expect, it } from "vitest";
import {
  applyOptimisticReaction,
  CHAT_REACTION_EMOJIS,
  groupReactionsByEmoji,
} from "./chat-reactions";

describe("chat-reactions", () => {
  it("applyOptimisticReaction adds, swaps, and removes per-user reaction", () => {
    const added = applyOptimisticReaction([], "u1", "❤️");
    expect(added).toEqual([{ userId: "u1", emoji: "❤️" }]);

    const swapped = applyOptimisticReaction(added, "u1", "🥹");
    expect(swapped).toEqual([{ userId: "u1", emoji: "🥹" }]);

    const withPartner = applyOptimisticReaction(swapped, "u2", "🥹");
    expect(withPartner).toEqual([
      { userId: "u1", emoji: "🥹" },
      { userId: "u2", emoji: "🥹" },
    ]);

    const removed = applyOptimisticReaction(withPartner, "u1", "🥹");
    expect(removed).toEqual([{ userId: "u2", emoji: "🥹" }]);
  });

  it("groupReactionsByEmoji aggregates counts, reactedByMe, and palette order", () => {
    const grouped = groupReactionsByEmoji(
      [
        { userId: "u2", emoji: "🔥" },
        { userId: "u1", emoji: "❤️" },
        { userId: "u2", emoji: "❤️" },
      ],
      "u1",
    );

    expect(grouped).toEqual([
      { emoji: "❤️", count: 2, reactedByMe: true, userIds: ["u1", "u2"] },
      { emoji: "🔥", count: 1, reactedByMe: false, userIds: ["u2"] },
    ]);
    expect(CHAT_REACTION_EMOJIS).toHaveLength(5);
  });
});
