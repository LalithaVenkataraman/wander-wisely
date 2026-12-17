import { createServerFn } from "@tanstack/react-start";
import { streamChatCompletion } from "@lovable.dev/ai-gateway";
import { z } from "zod";
import { mergeTripBrief, normalizeIntakeReply, scopeDestinationCards, type BriefField } from "./trip-intake";
import type { DestinationCard, Itinerary, TripBrief } from "./wandr-mock";

const MessageSchema = z.object({
  who: z.enum(["you", "wandr"]),
  text: z.string(),
});

const BriefSchema = z
  .object({
    when: z.string().nullish(),
    who: z.string().nullish(),
    budget: z.string().nullish(),
    pace: z.string().nullish(),
    duration: z.string().nullish(),
  })
  .partial();

const Input = z.object({
  mode: z.enum(["shortlist", "itinerary", "reply"]),
  prompt: z.string().optional(),
  brief: BriefSchema,
  history: z.array(MessageSchema).default([]),
  refinement: z.string().optional(),
  currentCity: z.string().optional(),
  currentCountry: z.string().optional(),
  currentItinerary: z.any().optional(),
  days: z.number().int().min(2).max(10).optional(),
  style: z.enum(["mindful", "balanced", "max"]).optional(),
  paneShown: z.boolean().optional(),
});

type WandrResponse = {
  reply: string;
  label?: string;
  cards?: DestinationCard[];
  itinerary?: Itinerary;
  brief?: TripBrief;
  intent?: "shortlist" | "itinerary" | "chat";
  destination?: { city: string; country: string };
  quickReplies?: string[];
  questionField?: BriefField;
  suggestedDays?: number;
};

const SYSTEM = `You are Wandr — a witty, warm travel concierge. Personality: a clever friend who's traveled everywhere, drops dry one-liners, never preachy, never corporate. Keep replies short (1–3 sentences). No emojis. Avoid generic chamber-of-commerce prose.

You ALWAYS reply with a single JSON object — no prose, no markdown fences. Output strictly matches the schema for the requested mode.

Modes:
- "shortlist": If CITY is supplied, return exactly ONE card for that exact destination, including a joined multi-city destination. Never substitute nearby cities or alternatives. Only when no chosen destination exists, recommend exactly 4 destinations matching the prompt + brief. If the prompt requests ideas in a broad region, pick 4 places there; otherwise pick 4 diverse picks worldwide.
  Output: {"reply": "...", "label": "Region or theme name", "cards": [ {"id": "kebab", "country", "city", "tag": "one witty line", "bestMonths": "e.g. Mar–May", "budget": "$|$$|$$$", "flightTime": "e.g. 8h from NYC", "caveats": ["steep"|"lots-of-walking"|"hot"|"long-transfers"], "reels": [{"title", "query"}, ...3] } x4 ] }

- "itinerary": Build a complete day-by-day itinerary for currentCity. currentCity may be a SINGLE city ("Kyoto") or a MULTI-CITY trip joined with " + " or " → " (e.g. "Tokyo → Kyoto → Osaka"). For multi-city: split the total days across cities sensibly (factor in travel days), and each day's "title" MUST start with the city it's in ("Tokyo · Arrive & wander", "Kyoto · Temples at dawn"). Use itinerary.city = the full joined string exactly as given, and itinerary.country = the country (or joined countries if different). Honor brief (pace -> style, who-with -> avoid conflicts, budget). Use 'days' if provided, else infer a sensible duration. Style 'mindful' = 2 slower stops/day; 'balanced' = 3 stops/day; 'max' = 4 stops/day. CRITICAL: each day's stops must be geographically and thematically COHERENT (same neighborhood/city or a logical route) so they aren't randomly scattered. Every day MUST include a "theme" — one short sentence explaining WHY these stops belong together (e.g. "All within the old medina walls — walk between everything." or "Travel day: morning train to Kyoto, gentle arrival walk.").
  Output: {"reply": "...", "itinerary": { "id": "kebab-of-city", "city", "country", "summary": "one witty line", "durationDays": N, "style": "mindful|balanced|max", "days": [ {"day": 1, "title", "theme": "one-line reason these stops are grouped", "stops": [ {"id": "random", "title", "note": "witty specific tip", "durationMin": 60-240, "timeOfDay": "morning|afternoon|evening"} ]} ], "stay": [ {"tier": "Budget|Mid|Splurge", "name", "note"} x3 ], "eat": [string x3], "tips": [string x3], "videos": [{"title", "channel", "query"} x3], "reviews": [{"name", "stars": 1-5, "text"} x3], "reels": [{"title", "query"} x3] }}

- "reply": Read INITIAL_PROMPT (PROMPT), BRIEF, and RECENT_CHAT before deciding anything. First extract ALL facts already supplied: destination, when, who, budget, pace, duration. "Hampi in dec" means destination Hampi, India and when December. "plan Hampi with my partner for 3 days in December, budget ₹20,000" supplies ALL four intake fields. Do not ask any of those questions again. Never erase an existing answer with an empty/null field; only change it when the user explicitly changes it.
  Return destination whenever one is chosen, EVEN when intent="chat" while missing details are being collected. CITY is the previously chosen destination: keep it unless the user explicitly switches places or asks for alternative destinations. Multi-city requests are ONE trip, with cities joined by " → ". A request like "plan Hampi" is a chosen destination, NOT a request for four suggestions. Broad requests like "where should I go in India?" are not chosen destinations.
  Treat tap answers as definitive: Solo/With partner/With kids/With friends -> who; $/$$/$$$/Open -> budget; Mindful/Balanced/Pack it in -> pace; 3 days/a week/10 days -> duration; Dec/December/next month/flexible -> when. On "Sounds good" or "yes", accept the duration suggested in the most recent assistant message and set brief.duration to that number of days. Explicit dates, traveling companions, budgets in any currency, and natural-language durations count as answers, not reasons to ask again.
  Ask ONE question about a genuinely missing field only. Set questionField to the field you are asking about. If duration is missing for a chosen destination, recommend a sensible number of days based on that place and the known brief, ask whether it works, return suggestedDays, and leave brief.duration unset until accepted. Otherwise gather only missing when, who, or budget. Pace is optional; default balanced, never delay a plan to ask it. Do not enforce a fixed questionnaire or forbid consecutive questions when DIFFERENT details are still missing. Flexible dates and open budget are complete answers.
  A chosen destination with missing details -> intent="chat", with destination included so its mood board can already appear. A chosen destination with when, who, duration, budget known -> intent="itinerary" immediately; no more clarification, no shortlist. An existing itinerary being refined -> intent="itinerary". No chosen destination and enough information, or an explicit request to see options -> intent="shortlist". Otherwise intent="chat" and ask only a missing field.
  Include quickReplies: 3–5 short answers to the ONE question you ask. For a completed plan, contextual refinement suggestions are fine but do not ask intake questions again.
  Output: {"reply": "...", "intent": "shortlist"|"itinerary"|"chat", "brief": {known or updated fields}, "destination": {"city": "...", "country": "..."} if chosen, "questionField": "when"|"who"|"budget"|"duration" only when asking, "suggestedDays": number only when proposing duration, "quickReplies": ["..."]}

`;

function stripFences(s: string): string {
  return s.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
}

export const wandrAct = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => Input.parse(data))
  .handler(async ({ data }): Promise<WandrResponse> => {
    const knownBrief = mergeTripBrief({}, data.brief);

    const ctx: string[] = [`MODE: ${data.mode}`, `BRIEF: ${JSON.stringify(knownBrief)}`];
    if (data.prompt) ctx.push(`PROMPT: ${data.prompt}`);
    if (data.refinement) ctx.push(`USER_REFINEMENT: ${data.refinement}`);
    if (typeof data.paneShown === "boolean") ctx.push(`PANE_SHOWN: ${data.paneShown}`);
    if (data.currentCity) ctx.push(`CITY: ${data.currentCity}${data.currentCountry ? ", " + data.currentCountry : ""}`);
    if (data.days) ctx.push(`DAYS: ${data.days}`);
    if (data.style) ctx.push(`STYLE: ${data.style}`);
    if (data.currentItinerary && data.mode === "itinerary") {
      ctx.push(`CURRENT_ITINERARY: ${JSON.stringify(data.currentItinerary).slice(0, 4000)}`);
    }
    if (data.history.length) {
      const tail = data.history.slice(-10).map((m) => `${m.who}: ${m.text}`).join("\n");
      ctx.push(`RECENT_CHAT:\n${tail}`);
    }

    const stream = await streamChatCompletion({
      model: "google/gemini-3-flash-preview",
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: ctx.join("\n\n") + "\n\nReturn JSON now." },
      ],
    });
    let text = "";
    for await (const event of stream) {
      for (const choice of event.choices ?? []) text += choice.delta?.content ?? "";
    }

    let parsed: WandrResponse;
    try {
      parsed = JSON.parse(stripFences(text));
    } catch {
      // Try to find a JSON object in the text
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) throw new Error("LLM did not return JSON: " + text.slice(0, 200));
      parsed = JSON.parse(m[0]);
    }
    const locked = data.currentCity ? { city: data.currentCity, country: data.currentCountry ?? "" } : undefined;
    if (data.mode === "reply") return normalizeIntakeReply(parsed, knownBrief, locked, !!data.currentItinerary);
    if (data.mode === "shortlist" && locked) {
      parsed.cards = scopeDestinationCards(parsed.cards ?? [], locked);
      parsed.label = locked.city;
    }
    return parsed;
  });