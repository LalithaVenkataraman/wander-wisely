import { describe, expect, it } from "vitest";
import { destinationCard, mergeTripBrief, missingTripFields, normalizeIntakeReply, scopeDestinationCards } from "../lib/trip-intake";

const hampi = { city: "Hampi", country: "India" };

describe("destination-first trip intake", () => {
  it("shows only Hampi, never other options, when Hampi is chosen", () => {
    const cards = scopeDestinationCards([destinationCard({ city: "Goa", country: "India" }), destinationCard(hampi)], hampi);
    expect(cards.map((card) => card.city)).toEqual(["Hampi"]);
    expect(scopeDestinationCards([], hampi)[0]?.city).toBe("Hampi");
  });
  it("keeps multiple options for a prompt without a location", () => {
    const cards = [destinationCard(hampi), destinationCard({ city: "Goa", country: "India" })];
    expect(scopeDestinationCards(cards)).toEqual(cards);
  });
  it("does not re-ask when December is already supplied", () => {
    const result = normalizeIntakeReply({ reply: "When?", questionField: "when" as const, intent: "chat" as const, brief: { when: "December", duration: "3 days" }, destination: hampi }, {});
    expect(result.questionField).toBe("who");
  });
  it("proposes duration first only when it has not been supplied", () => {
    const result = normalizeIntakeReply({ reply: "Who?", questionField: "who" as const, intent: "chat" as const, destination: hampi, suggestedDays: 3 }, { when: "December" });
    expect(result.questionField).toBe("duration");
    expect(result.reply).toContain("3 days");
    expect(result.brief?.duration).toBeUndefined();
  });
  it("does not re-ask who, duration or budget already supplied", () => {
    const brief = { who: "With partner", duration: "3 days", budget: "open" };
    expect(missingTripFields(brief, hampi)).toEqual(["when"]);
    for (const questionField of ["who", "duration", "budget"] as const) {
      expect(normalizeIntakeReply({ reply: "Repeat?", intent: "chat" as const, questionField, destination: hampi }, brief).questionField).toBe("when");
    }
  });
  it("moves straight to itinerary when all details are present", () => {
    const result = normalizeIntakeReply({ reply: "Ready", intent: "chat" as const, destination: hampi, brief: { when: "December", who: "With friends", duration: "3 days", budget: "₹20,000" } }, {});
    expect(result.intent).toBe("itinerary");
  });
  it("preserves previous answers when the model returns null or empty fields", () => {
    expect(mergeTripBrief({ who: "Solo", when: "December", budget: "open" }, { who: null, when: "", duration: "3 days" })).toEqual({ who: "Solo", when: "December", budget: "open", duration: "3 days" });
  });
  it("keeps a joined multi-city destination as one trip", () => {
    const destination = { city: "Tokyo → Kyoto", country: "Japan" };
    expect(scopeDestinationCards([], destination).map((card) => card.city)).toEqual(["Tokyo → Kyoto"]);
  });
});