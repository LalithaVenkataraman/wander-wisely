import { describe, expect, it } from "vitest";
import { highlightCount, pickHighlightIds } from "@/lib/highlights";

const trip = (days: number, perDay: number) => ({
  days: Array.from({ length: days }, (_, d) => ({
    stops: Array.from({ length: perDay }, (_, s) => ({ id: `d${d}s${s}`, durationMin: 60 + s * 30 })),
  })),
});

describe("itinerary highlights", () => {
  it("shows between 3 and 5 tiles for any real trip", () => {
    for (let n = 3; n <= 40; n++) {
      expect(highlightCount(n)).toBeGreaterThanOrEqual(3);
      expect(highlightCount(n)).toBeLessThanOrEqual(5);
    }
    expect(highlightCount(6)).toBe(3);
    expect(highlightCount(12)).toBe(5);
  });

  it("picks each day's longest stop first", () => {
    const ids = pickHighlightIds(trip(4, 3));
    expect(ids.size).toBe(5);
    for (let d = 0; d < 4; d++) expect(ids.has(`d${d}s2`)).toBe(true);
  });
});
