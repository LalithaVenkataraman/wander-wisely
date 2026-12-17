type Days = { stops: { id: string; durationMin: number }[] }[];

/** How many highlight tiles the board shows: 3 for short trips, up to 5 for long ones. */
export function highlightCount(totalStops: number): number {
  if (totalStops <= 3) return totalStops;
  if (totalStops <= 6) return 3;
  if (totalStops <= 10) return 4;
  return 5;
}

/** The trip's highlights: the longest stops, spread across days before any day gets a second one. */
export function pickHighlightIds(it: { days: Days }): Set<string> {
  const total = it.days.reduce((n, d) => n + d.stops.length, 0);
  const want = highlightCount(total);
  const perDay = it.days.map((d) => [...d.stops].sort((a, b) => b.durationMin - a.durationMin));
  const out = new Set<string>();
  for (let round = 0; out.size < want && round < total; round++) {
    for (const stops of perDay) {
      const s = stops[round];
      if (s && out.size < want) out.add(s.id);
    }
  }
  return out;
}
