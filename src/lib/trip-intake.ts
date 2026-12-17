import type { DestinationCard, TripBrief } from "./wandr-mock";

export type Destination = { city: string; country: string };
export type BriefField = keyof TripBrief;

// Empty model fields must never erase an answer from an earlier turn.
export function mergeTripBrief(current: TripBrief, update?: Partial<Record<BriefField, string | null>>): TripBrief {
  const next = { ...current };
  for (const key of ["when", "who", "budget", "pace", "duration"] as const) {
    const value = update?.[key]?.trim();
    if (value) next[key] = value;
  }
  return next;
}

export function missingTripFields(brief: TripBrief, destination?: Destination): BriefField[] {
  const fields: BriefField[] = destination ? ["duration", "when", "who", "budget"] : ["when", "who", "budget"];
  return fields.filter((field) => !brief[field]?.trim());
}

export function destinationCard(destination: Destination): DestinationCard {
  return {
    id: destination.city.toLowerCase().replace(/\s+/g, "-"),
    ...destination,
    tag: `Your ${destination.city} trip, taking shape.`,
    bestMonths: "", budget: "", flightTime: "",
  };
}

// Reject alternative places even if a shortlist response ignores the locked city.
export function scopeDestinationCards(cards: DestinationCard[], destination?: Destination): DestinationCard[] {
  if (!destination) return cards;
  const match = cards.find((card) => card.city.trim().toLowerCase() === destination.city.trim().toLowerCase());
  return [match ? { ...match, ...destination } : destinationCard(destination)];
}

type IntakeReply = {
  reply: string;
  brief?: TripBrief;
  destination?: Destination;
  intent?: "shortlist" | "itinerary" | "chat";
  questionField?: BriefField;
  suggestedDays?: number;
  quickReplies?: string[];
};

export function normalizeIntakeReply<T extends IntakeReply>(response: T, current: TripBrief, locked?: Destination, hasItinerary = false): Omit<T, keyof IntakeReply> & IntakeReply {
  const brief = mergeTripBrief(current, response.brief);
  const destination = response.destination ?? locked;
  const next = { ...response, brief, ...(destination ? { destination } : {}) };
  if (hasItinerary) return next;
  const missing = missingTripFields(brief, destination);
  if (!missing.length) return { ...next, intent: destination ? "itinerary" : "shortlist", questionField: undefined };
  // A chosen destination is displayed while gathering details, not replaced by suggestions.
  if (!destination && response.intent === "shortlist") return next;
  const field = destination && missing.includes("duration")
    ? "duration"
    : response.questionField && missing.includes(response.questionField) ? response.questionField : missing[0]!;
  if (response.questionField === field && response.intent === "chat") return next;
  const days = Math.min(10, Math.max(2, response.suggestedDays ?? 4));
  const questions: Record<BriefField, { reply: string; quickReplies: string[] }> = {
    duration: { reply: `I'd suggest ${days} days${destination ? ` in ${destination.city}` : " for this trip"}. Does that work for you?`, quickReplies: ["Sounds good", "3 days", "5 days", "A week"] },
    when: { reply: "When are you thinking of going?", quickReplies: ["Next month", "This summer", "Flexible"] },
    who: { reply: "Who’s coming along?", quickReplies: ["Solo", "With partner", "With kids", "With friends"] },
    budget: { reply: "What kind of budget feels right?", quickReplies: ["$ shoestring", "$$ comfortable", "$$$ treat", "Open"] },
    pace: { reply: "How much would you like to fit in?", quickReplies: ["Mindful", "Balanced", "Pack it in"] },
  };
  return { ...next, ...questions[field], intent: "chat", questionField: field };
}