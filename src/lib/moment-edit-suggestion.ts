import type { SuggestionReasonCode } from "@/lib/moment-location-sync";

export type EditSuggestionInput = {
  reasonCode: SuggestionReasonCode | "tz_offset_cluster";
  diffMinutes: number | null;
  suggestedTakenAt: Date | string | null;
  suggestedLat: number | null;
  suggestedLng: number | null;
};

export type EditSuggestionVisibility = {
  visible: boolean;
  canSuggestLocation: boolean;
  canSuggestDate: boolean;
};

export function getEditSuggestionVisibility(
  suggestion: Pick<EditSuggestionInput, "suggestedTakenAt" | "suggestedLat" | "suggestedLng">,
  state: {
    hasPoint: boolean;
    hasTakenDate: boolean;
    metaStatus?: "normal" | "suspect" | "verified";
  },
): EditSuggestionVisibility {
  const isSuspect = state.metaStatus === "suspect";
  const canSuggestLocation =
    suggestion.suggestedLat !== null &&
    suggestion.suggestedLng !== null &&
    (!state.hasPoint || isSuspect);
  const canSuggestDate = suggestion.suggestedTakenAt !== null && (!state.hasTakenDate || isSuspect);

  return {
    visible: canSuggestLocation || canSuggestDate,
    canSuggestLocation,
    canSuggestDate,
  };
}

export type SuggestionDiffDescriptor =
  | { kind: "sameMinute" }
  | { kind: "minutes"; minutes: number }
  | { kind: "visualMatch" }
  | { kind: "sameDay" }
  | { kind: "visitSession" }
  | { kind: "pingInterpolated" }
  | { kind: "tzOffset" };

export function getSuggestionDiffDescriptor(
  suggestion: Pick<EditSuggestionInput, "reasonCode" | "diffMinutes">,
): SuggestionDiffDescriptor {
  if (suggestion.diffMinutes !== null) {
    return suggestion.diffMinutes < 1
      ? { kind: "sameMinute" }
      : { kind: "minutes", minutes: suggestion.diffMinutes };
  }

  switch (suggestion.reasonCode) {
    case "visual_match_cluster":
      return { kind: "visualMatch" };
    case "same_day_cluster":
      return { kind: "sameDay" };
    case "spatial_visit_session":
      return { kind: "visitSession" };
    case "location_ping_interpolated":
      return { kind: "pingInterpolated" };
    case "tz_offset_cluster":
    default:
      return { kind: "tzOffset" };
  }
}
