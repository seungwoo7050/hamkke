import { describe, expect, it } from "vitest";
import { getEditSuggestionVisibility, getSuggestionDiffDescriptor } from "./moment-edit-suggestion";

describe("getEditSuggestionVisibility", () => {
  it("shows date-only suggestion when takenDate is missing", () => {
    const res = getEditSuggestionVisibility(
      {
        suggestedTakenAt: "2026-08-10T05:00:00.000Z",
        suggestedLat: null,
        suggestedLng: null,
      },
      { hasPoint: true, hasTakenDate: false, metaStatus: "normal" },
    );

    expect(res).toEqual({
      visible: true,
      canSuggestLocation: false,
      canSuggestDate: true,
    });
  });

  it("shows location replacement suggestion for suspect items that already have a point", () => {
    const res = getEditSuggestionVisibility(
      {
        suggestedTakenAt: null,
        suggestedLat: 37.5446,
        suggestedLng: 127.056,
      },
      { hasPoint: true, hasTakenDate: true, metaStatus: "suspect" },
    );

    expect(res).toEqual({
      visible: true,
      canSuggestLocation: true,
      canSuggestDate: false,
    });
  });

  it("hides suggestion when normal item already has point and date", () => {
    const res = getEditSuggestionVisibility(
      {
        suggestedTakenAt: "2026-08-10T05:00:00.000Z",
        suggestedLat: 37.5446,
        suggestedLng: 127.056,
      },
      { hasPoint: true, hasTakenDate: true, metaStatus: "normal" },
    );

    expect(res).toEqual({
      visible: false,
      canSuggestLocation: false,
      canSuggestDate: false,
    });
  });
});

describe("getSuggestionDiffDescriptor", () => {
  it("returns sameMinute when diffMinutes is 0 and minutes when > 0", () => {
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "same_uploader_time", diffMinutes: 0 }),
    ).toEqual({ kind: "sameMinute" });
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "partner_colocated_time", diffMinutes: 15 }),
    ).toEqual({ kind: "minutes", minutes: 15 });
  });

  it("maps null diffMinutes accurately by reasonCode", () => {
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "visual_match_cluster", diffMinutes: null }),
    ).toEqual({ kind: "visualMatch" });
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "same_day_cluster", diffMinutes: null }),
    ).toEqual({ kind: "sameDay" });
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "spatial_visit_session", diffMinutes: null }),
    ).toEqual({ kind: "visitSession" });
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "location_ping_interpolated", diffMinutes: null }),
    ).toEqual({ kind: "pingInterpolated" });
    expect(
      getSuggestionDiffDescriptor({ reasonCode: "tz_offset_cluster", diffMinutes: null }),
    ).toEqual({ kind: "tzOffset" });
  });
});
