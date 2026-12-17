import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { LogoWordmark, LogoAvatar } from "@/components/Logo";
import {
  getConflicts,
  getDestinationsForPrompt,
  getItinerary,
  saveTrip,
  type DestinationCard,
  type Itinerary,
  type ItineraryStyle,
  type TripBrief,
} from "@/lib/wandr-mock";
import { wandrAct } from "@/lib/wandr-ai.functions";
import { getPostcards } from "@/lib/postcards";
import { VideoTile } from "@/components/VideoTile";
import { pickHighlightIds } from "@/lib/highlights";
import { destinationCard, mergeTripBrief, missingTripFields, scopeDestinationCards, type Destination } from "@/lib/trip-intake";
import { createTrip, updateTripBrief, saveOutput } from "@/lib/wandr-history";
import { useAuth } from "@/hooks/useAuth";
import { Link } from "@tanstack/react-router";

const searchSchema = z.object({ q: z.string().optional() });

export const Route = createFileRoute("/plan")({
  validateSearch: searchSchema,
  head: () => ({
    meta: [
      { title: "Wandr — planning…" },
      { name: "description", content: "Your trip, taking shape." },
      { property: "og:title", content: "Wandr — your trip, taking shape" },
      { property: "og:description", content: "A personal mood board and itinerary shaped around your travel plans." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PlanPage,
});

type ChatMsg = { who: "you" | "wandr"; text: string; quickReplies?: string[] };

type ChipKey = "when" | "who" | "budget" | "pace";
const CHIPS: { key: ChipKey; label: string; options: string[] }[] = [
  { key: "when", label: "🗓 When", options: ["Next month", "In 3 months", "This summer", "Flexible"] },
  { key: "who", label: "👥 Who with", options: ["Solo", "Partner", "With kids", "With older parents", "Friends"] },
  { key: "budget", label: "💸 Budget", options: ["$ shoestring", "$$ comfortable", "$$$ treat", "Open"] },
  { key: "pace", label: "🌿 Pace", options: ["Mindful", "Balanced", "Pack it in"] },
];

function PlanPage() {
  const { q } = Route.useSearch();
  const navigate = useNavigate();
  const act = useServerFn(wandrAct);

  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [brief, setBrief] = useState<TripBrief>({});
  const [pane, setPane] = useState<{ label: string; cards: DestinationCard[] } | null>(null);
  const [previewMode, setPreviewMode] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [pendingCard, setPendingCard] = useState<DestinationCard | null>(null);
  const [moodCard, setMoodCard] = useState<DestinationCard | null>(null);
  const [itinerary, setItinerary] = useState<Itinerary | null>(null);
  const [followup, setFollowup] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [openChip, setOpenChip] = useState<ChipKey | null>(null);
  const [thinking, setThinking] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const briefRef = useRef<TripBrief>({});
  const chatRef = useRef<ChatMsg[]>([]);
  const destinationRef = useRef<Destination | undefined>(undefined);
  const initialPromptRef = useRef("");
  const previewRequestRef = useRef(0);
  const tripIdRef = useRef<string | null>(null);
  const savedOutputSigRef = useRef<Set<string>>(new Set());
  const { user } = useAuth();
  useEffect(() => { briefRef.current = brief; }, [brief]);
  useEffect(() => { chatRef.current = chat; }, [chat]);

  const pushWandr = (text: string, quickReplies?: string[]) =>
    setChat((c) => [...c, { who: "wandr", text, quickReplies }]);

  const runShortlist = async (prompt: string, refinement?: string) => {
    setThinking(true);
    try {
      const r = await act({ data: { mode: "shortlist", prompt, refinement, brief: briefRef.current, history: chatRef.current, currentCity: destinationRef.current?.city, currentCountry: destinationRef.current?.country } });
      if (r.cards && r.cards.length) {
        setPane({ label: destinationRef.current?.city ?? r.label ?? "A few ideas", cards: scopeDestinationCards(r.cards, destinationRef.current) });
        setPreviewMode(false);
      }
      if (r.reply) pushWandr(r.reply, r.quickReplies);
    } catch (e) {
      // graceful fallback to mock
      const fb = getDestinationsForPrompt(prompt);
      setPane({ label: destinationRef.current?.city ?? fb.label, cards: scopeDestinationCards(fb.cards, destinationRef.current) });
      setPreviewMode(false);
      pushWandr(`(Using offline picks — ${(e as Error).message.slice(0, 80)})`);
    } finally {
      setThinking(false);
    }
  };

  // Silent background shortlist that refreshes the right pane while the
  // intake Q&A is still happening. Doesn't push chat or block the UI.
  const runPreview = async (prompt: string) => {
    if (itinerary) return;
    const request = ++previewRequestRef.current;
    const destination = destinationRef.current;
    setPreviewLoading(true);
    try {
      const r = await act({ data: { mode: "shortlist", prompt, brief: briefRef.current, history: chatRef.current, currentCity: destination?.city, currentCountry: destination?.country } });
      if (request === previewRequestRef.current && r.cards?.length) {
        const cards = scopeDestinationCards(r.cards, destinationRef.current);
        setPane({ label: destinationRef.current?.city ?? r.label ?? "Early ideas", cards });
        if (destinationRef.current) setMoodCard((current) => current ? cards[0] : null);
      }
    } catch {
      if (request !== previewRequestRef.current) return;
      const fb = getDestinationsForPrompt(prompt);
      setPane({ label: destinationRef.current?.city ?? fb.label, cards: scopeDestinationCards(fb.cards, destinationRef.current) });
    } finally {
      if (request === previewRequestRef.current) setPreviewLoading(false);
    }
  };

  const runItinerary = async (card: DestinationCard, style: ItineraryStyle, refinement?: string, current?: Itinerary) => {
    setThinking(true);
    try {
      const briefDays = parseDuration(briefRef.current.duration);
      const r = await act({ data: {
        mode: "itinerary",
        brief: briefRef.current,
        history: chatRef.current,
        currentCity: card.city,
        currentCountry: card.country,
        days: current?.durationDays ?? briefDays ?? 4,
        style,
        currentItinerary: current,
        refinement,
      }});
      if (r.itinerary) setItinerary(r.itinerary);
      else if (!current) setItinerary(getItinerary(card, { style }));
      if (r.reply) pushWandr(r.reply, r.quickReplies);
    } catch (e) {
      if (!current) setItinerary(getItinerary(card, { style }));
      pushWandr(`(Using offline plan — ${(e as Error).message.slice(0, 80)})`);
    } finally {
      setThinking(false);
    }
  };

  useEffect(() => {
    const initialPrompt = q ?? (typeof window !== "undefined" ? sessionStorage.getItem("wandr:prompt") ?? "" : "");
    if (!initialPrompt) {
      navigate({ to: "/" });
      return;
    }
    initialPromptRef.current = initialPrompt;
    chatRef.current = [{ who: "you", text: initialPrompt }];
    setChat(chatRef.current);
    // Kick off a conversational intake instead of jumping straight to cards.
    runIntake(initialPrompt);
    // Resolve the prompt first: never race intake against unrelated recommendations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Create a trip row once the user is signed in (and update brief as it grows).
  useEffect(() => {
    if (!user) return;
    const initialPrompt = q ?? (typeof window !== "undefined" ? sessionStorage.getItem("wandr:prompt") ?? "" : "");
    if (!initialPrompt) return;
    if (tripIdRef.current) {
      updateTripBrief(tripIdRef.current, briefRef.current);
      return;
    }
    createTrip(initialPrompt, briefRef.current).then((t) => {
      if (t) tripIdRef.current = t.id;
    });
  }, [user, q, brief]);

  // Save committed shortlist outputs (skip live-preview refreshes).
  useEffect(() => {
    if (!user || !tripIdRef.current || previewMode || !pane || pane.cards.length === 0) return;
    const sig = `shortlist:${pane.cards.map((c) => c.id).join(",")}`;
    if (savedOutputSigRef.current.has(sig)) return;
    savedOutputSigRef.current.add(sig);
    saveOutput(tripIdRef.current, "shortlist", pane.label, { cards: pane.cards });
  }, [user, pane, previewMode]);

  // Save the itinerary each time a fresh one lands.
  useEffect(() => {
    if (!user || !tripIdRef.current || !itinerary) return;
    const sig = `itinerary:${itinerary.id}:${itinerary.durationDays}:${itinerary.days.map((d) => d.stops.map((s) => s.title).join("|")).join("/")}`;
    if (savedOutputSigRef.current.has(sig)) return;
    savedOutputSigRef.current.add(sig);
    saveOutput(tripIdRef.current, "itinerary", `${itinerary.city}${itinerary.country ? `, ${itinerary.country}` : ""}`, { itinerary });
  }, [user, itinerary]);

  const runIntake = async (prompt: string) => {
    setThinking(true);
    try {
      const r = await act({ data: {
        mode: "reply",
        brief: briefRef.current,
        history: chatRef.current,
        prompt,
        refinement: prompt,
        paneShown: false,
      }});
      if (r.brief) {
        briefRef.current = mergeTripBrief(briefRef.current, r.brief);
        setBrief(briefRef.current);
      }
      if (r.destination) {
        destinationRef.current = r.destination;
        const selected = destinationCard(r.destination);
        setPane({ label: selected.city, cards: [selected] });
        if (!itinerary) setMoodCard(selected);
      }
      if (r.reply) pushWandr(r.reply, r.quickReplies);
      if (r.intent === "itinerary" && r.destination) {
        const card: DestinationCard = {
          id: r.destination.city.toLowerCase().replace(/\s+/g, "-"),
          city: r.destination.city,
          country: r.destination.country,
          tag: "", bestMonths: "", budget: "", flightTime: "",
        };
        await runItinerary(card, paceToStyle(briefRef.current.pace));
      } else if (r.intent === "shortlist") {
        await runShortlist(prompt);
      } else {
        runPreview(prompt);
      }
    } catch (e) {
      pushWandr("I couldn't read your trip details just now. Please try again — you don't need to repeat them one by one.");
    } finally {
      setThinking(false);
    }
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat]);

  const setChip = (key: ChipKey, value: string) => {
    const next = { ...briefRef.current, [key]: value };
    briefRef.current = next;
    setBrief(next);
    setOpenChip(null);
    setChat((c) => [
      ...c,
      { who: "you", text: `${CHIPS.find((x) => x.key === key)!.label}: ${value}` },
      { who: "wandr", text: wittyAckFor(key, value) },
    ]);
    // Refresh preview cards as the brief gets richer.
    if (!itinerary && previewMode) runPreview(initialPromptRef.current);
  };

  const tryPick = (card: DestinationCard) => {
    const conflicts = getConflicts(card, brief);
    if (conflicts.length > 0) {
      setPendingCard(card);
      setChat((c) => [...c, { who: "wandr", text: conflicts[0] + " Want me to go ahead, or pick something gentler?" }]);
      return;
    }
    openMood(card);
  };

  const openMood = (card: DestinationCard) => {
    setPendingCard(null);
    setMoodCard(card);
    setChat((c) => [
      ...c,
      { who: "you", text: `Tell me more about ${card.city}.` },
      { who: "wandr", text: `${card.city}, coming right up — here's the vibe. Say the word and I'll build the plan.` },
    ]);
  };

  const confirmPick = (card: DestinationCard) => {
    destinationRef.current = { city: card.city, country: card.country };
    if (missingTripFields(briefRef.current, destinationRef.current).length) {
      submitMessage(`Plan my itinerary for ${card.city}.`);
      return;
    }
    const style: ItineraryStyle =
      brief.pace === "Mindful" ? "mindful" : brief.pace === "Pack it in" ? "max" : "balanced";
    setPendingCard(null);
    setMoodCard(null);
    setShareUrl(null);
    setChat((c) => [
      ...c,
      { who: "you", text: `Let's plan ${card.city}.` },
      { who: "wandr", text: `Locked in. Building your ${card.city} plan…` },
    ]);
    runItinerary(card, style);
  };

  const sendFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = followup.trim();
    if (!v) return;
    setFollowup("");
    await submitMessage(v);
  };

  const submitMessage = async (v: string) => {
    setChat((c) => [...c, { who: "you", text: v }]);
    setThinking(true);
    try {
      const paneCommitted = (!!pane && !previewMode) || !!itinerary;
      const r = await act({ data: { mode: "reply", prompt: initialPromptRef.current, brief: briefRef.current, history: [...chatRef.current, { who: "you", text: v }], refinement: v, paneShown: paneCommitted, currentCity: destinationRef.current?.city ?? itinerary?.city, currentCountry: destinationRef.current?.country ?? itinerary?.country, currentItinerary: itinerary ?? undefined } });
      if (r.brief) {
        briefRef.current = mergeTripBrief(briefRef.current, r.brief);
        setBrief(briefRef.current);
      }
      if (r.destination) {
        destinationRef.current = r.destination;
        const selected = destinationCard(r.destination);
        setPane({ label: selected.city, cards: [selected] });
        if (!itinerary) setMoodCard(selected);
      }
      if (r.reply) pushWandr(r.reply, r.quickReplies);
      if (r.intent === "itinerary" && r.destination && !itinerary) {
        // User named a destination in chat — skip cards, go straight to itinerary.
        const card: DestinationCard = {
          id: r.destination.city.toLowerCase().replace(/\s+/g, "-"),
          city: r.destination.city,
          country: r.destination.country,
          tag: "", bestMonths: "", budget: "", flightTime: "",
        };
        await runItinerary(card, paceToStyle(briefRef.current.pace));
      } else if (r.intent === "itinerary" && itinerary) {
        const card: DestinationCard = { id: itinerary.id, city: itinerary.city, country: itinerary.country, tag: "", bestMonths: "", budget: "", flightTime: "", reels: itinerary.reels };
        await runItinerary(card, itinerary.style, v, itinerary);
      } else if (r.intent === "shortlist") {
        await runShortlist(initialPromptRef.current, v);
      } else if (r.intent === "chat" && !itinerary && previewMode) {
        // Silently refresh the live preview as more details come in.
        runPreview(initialPromptRef.current);
      }
    } catch (e) {
      pushWandr(`Hmm, I lost my train of thought (${(e as Error).message.slice(0, 80)}). Try again?`);
    } finally {
      setThinking(false);
    }
  };

  const paceToStyle = (pace?: string): ItineraryStyle =>
    pace === "Mindful" ? "mindful" : pace === "Pack it in" ? "max" : "balanced";

  const parseDuration = (d?: string): number | undefined => {
    if (!d) return undefined;
    const s = d.toLowerCase();
    const weeks = s.match(/(\d+)\s*week/);
    if (weeks) return Math.min(10, Math.max(2, parseInt(weeks[1], 10) * 7));
    const days = s.match(/(\d+)\s*day/) ?? s.match(/^(\d+)$/);
    if (days) return Math.min(10, Math.max(2, parseInt(days[1], 10)));
    if (s.includes("week")) return 7;
    if (s.includes("weekend")) return 3;
    return undefined;
  };

  const setStyle = (style: ItineraryStyle) => {
    if (!itinerary) return;
    const card: DestinationCard = {
      id: itinerary.id, city: itinerary.city, country: itinerary.country,
      tag: "", bestMonths: "", budget: "", flightTime: "",
      reels: itinerary.reels,
    };
    runItinerary(card, style, `Reshape to a ${style} pace.`, itinerary);
  };

  const moveStopAcross = (fromDay: number, fromStop: number, toDay: number, toStop: number) => {
    if (!itinerary) return;
    if (fromDay === toDay && fromStop === toStop) return;
    const days = itinerary.days.map((d) => ({ ...d, stops: [...d.stops] }));
    const [moved] = days[fromDay].stops.splice(fromStop, 1);
    const insertAt = fromDay === toDay && toStop > fromStop ? toStop - 1 : toStop;
    days[toDay].stops.splice(Math.max(0, Math.min(insertAt, days[toDay].stops.length)), 0, moved);
    setItinerary({ ...itinerary, days });
  };

  const removeStop = (dayIdx: number, stopIdx: number) => {
    if (!itinerary) return;
    const days = itinerary.days.map((d) => ({ ...d, stops: [...d.stops] }));
    days[dayIdx].stops.splice(stopIdx, 1);
    setItinerary({ ...itinerary, days });
  };

  const addStop = (dayIdx: number, title: string) => {
    if (!itinerary) return;
    const clean = title.trim();
    if (!clean) return;
    const days = itinerary.days.map((d) => ({ ...d, stops: [...d.stops] }));
    const existing = days[dayIdx].stops;
    const nextTime = existing.length <= 1 ? "morning" : existing.length === 2 ? "afternoon" : "evening";
    days[dayIdx].stops.push({
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: clean,
      note: "Added by you",
      durationMin: 90,
      timeOfDay: nextTime,
    });
    setItinerary({ ...itinerary, days });
  };

  const shuffleDay = (dayIdx: number) => {
    if (!itinerary) return;
    const days = itinerary.days.map((d) => ({ ...d, stops: [...d.stops] }));
    const arr = days[dayIdx].stops;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    setItinerary({ ...itinerary, days });
  };

  const onSave = async () => {
    if (!itinerary) return;
    const trip = saveTrip(itinerary, brief);
    const url = `${window.location.origin}/plan?q=${encodeURIComponent(itinerary.city)}#trip=${trip.id}`;
    setShareUrl(url);
    try { await navigator.clipboard.writeText(url); } catch { /* noop */ }
    setChat((c) => [...c, { who: "wandr", text: "Saved + share link copied. Send it to whoever's coming." }]);
  };

  const startOver = () => {
    if (typeof window !== "undefined") sessionStorage.removeItem("wandr:prompt");
    navigate({ to: "/" });
  };

  return (
    <div className="h-screen flex bg-background text-foreground overflow-hidden">
      {/* LEFT: chat */}
      <aside className="w-[380px] shrink-0 border-r border-border flex flex-col bg-card">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between">
          <LogoWordmark size={56} className="text-3xl gap-2.5" />
          <div className="flex items-center gap-3 text-xs">
            {user ? (
              <Link to="/dashboard" className="text-muted-foreground hover:text-foreground">My trips</Link>
            ) : (
              <Link to="/auth" className="text-muted-foreground hover:text-foreground">Sign in</Link>
            )}
            <button onClick={startOver} className="text-muted-foreground hover:text-foreground cursor-pointer">
              Start over
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {chat.map((m, i) => {
            const isLast = i === chat.length - 1;
            return (
              <div key={i} className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {m.who === "you" ? (
                    "You"
                  ) : (
                    <>
                      <LogoAvatar size={20} />
                      <span className="font-serif-italic text-accent">Wandr</span>
                    </>
                  )}
                </div>
                <div className={m.who === "you" ? "text-sm leading-relaxed" : "text-base leading-relaxed font-serif-italic text-foreground/90"}>
                  {m.text}
                </div>
                {m.who === "wandr" && isLast && !thinking && m.quickReplies && m.quickReplies.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-2">
                    {m.quickReplies.map((q) => (
                      <button
                        key={q}
                        onClick={() => submitMessage(q)}
                        className="text-xs px-3 py-1.5 rounded-full bg-primary/10 border border-primary/30 text-foreground hover:bg-primary hover:text-primary-foreground transition-colors cursor-pointer"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {thinking && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground animate-pulse">
              <LogoAvatar size={20} />
              <span className="font-serif-italic text-accent">Wandr</span>
              <span>is thinking…</span>
            </div>
          )}
          {pendingCard && (
            <div className="flex gap-2 pt-1">
              <button onClick={() => openMood(pendingCard)} className="text-xs px-3 py-1.5 rounded-full bg-primary text-primary-foreground cursor-pointer">Go ahead anyway</button>
              <button onClick={() => setPendingCard(null)} className="text-xs px-3 py-1.5 rounded-full border border-border cursor-pointer">Show gentler picks</button>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <form onSubmit={sendFollowup} className="p-3 border-t border-border">
          <div className="flex items-center gap-2 bg-background rounded-full border border-border pl-4 pr-1 py-1 focus-within:border-primary">
            <input
              value={followup}
              onChange={(e) => setFollowup(e.target.value)}
              placeholder="Refine or ask anything…"
              className="flex-1 bg-transparent outline-none text-sm py-1.5 placeholder:text-muted-foreground"
            />
            <button type="submit" className="bg-primary text-primary-foreground rounded-full px-3 py-1.5 text-xs font-normal cursor-pointer">Send</button>
          </div>
        </form>
      </aside>

      {/* RIGHT */}
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8">
          {/* Chips always visible */}
          <div className="mb-6">
            <div className="flex flex-wrap gap-2">
              {CHIPS.map((c) => {
                const value = brief[c.key];
                const isOpen = openChip === c.key;
                return (
                  <div key={c.key} className="relative">
                    <button
                      onClick={() => setOpenChip(isOpen ? null : c.key)}
                      className={`text-xs px-3 py-1.5 rounded-full border cursor-pointer transition-colors ${
                        value ? "bg-primary/10 border-primary/40 text-foreground" : "bg-card border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span className="opacity-70 mr-1">{c.label}:</span>
                      <span className="font-normal text-foreground/80">{value ?? "—"}</span>
                    </button>
                    {isOpen && (
                      <div className="absolute z-20 mt-2 left-0 bg-popover border border-border rounded-xl shadow-md p-1 min-w-[180px]">
                        {c.options.map((opt) => (
                          <button
                            key={opt}
                            onClick={() => setChip(c.key, opt)}
                            className="block w-full text-left text-sm px-3 py-1.5 rounded-md hover:bg-muted cursor-pointer"
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {!itinerary && moodCard && (
            <MoodBoard
              card={moodCard}
              onBack={() => setMoodCard(null)}
              onPlan={() => confirmPick(moodCard)}
            />
          )}
          {!itinerary && !moodCard && pane && (
            <CardsView
              pane={pane}
              brief={brief}
              onPick={tryPick}
              preview={previewMode}
              previewLoading={previewLoading}
            />
          )}
          {!itinerary && !moodCard && !pane && (
            <div className="text-center text-sm text-muted-foreground py-24">
              <div className="font-serif-italic text-2xl text-foreground/70 mb-2">Sketching some ideas…</div>
              <div>Recommendations will appear here and refine as we chat.</div>
            </div>
          )}
          {itinerary && (
            <ItineraryView
              it={itinerary}
              onBack={() => setItinerary(null)}
              onStyle={setStyle}
              onMoveAcross={moveStopAcross}
              onRemove={removeStop}
              onAddStop={addStop}
              onShuffleDay={shuffleDay}
              onSave={onSave}
              shareUrl={shareUrl}
            />
          )}
        </div>
      </main>
    </div>
  );
}

function wittyAckFor(key: ChipKey, value: string): string {
  if (key === "when") return `${value}. Good window — let's see what's in season.`;
  if (key === "who") {
    if (value.includes("older")) return "With older parents — noted. I'll flag anything with stairs or long walks.";
    if (value.includes("kids")) return "Kids in tow. I'll keep transfers short and add pool/park breaks.";
    if (value === "Solo") return "Solo mode — easier reservations, weirder dinners. Love it.";
    return `${value}. Got it.`;
  }
  if (key === "budget") return `${value} — I'll match the hotels and restaurants to that.`;
  if (key === "pace") return value === "Mindful" ? "Mindful it is. Two real things a day, long lunches." : value === "Pack it in" ? "Maximalist mode. I'll squeeze the good stuff in." : "Balanced. The default for a reason.";
  return "Noted.";
}

function CardsView({
  pane,
  brief,
  onPick,
  preview,
  previewLoading,
}: {
  pane: { label: string; cards: DestinationCard[] };
  brief: TripBrief;
  onPick: (c: DestinationCard) => void;
  preview?: boolean;
  previewLoading?: boolean;
}) {
  return (
    <>
      <div className="flex items-center gap-3 mb-1">
        <h2 className="font-serif-italic text-4xl">{pane.label}</h2>
        {preview && (
          <span className="text-[10px] uppercase tracking-widest px-2 py-1 rounded-full bg-accent/15 text-accent border border-accent/30">
            {previewLoading ? "Refining…" : "Live preview"}
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground mb-8">
        {pane.cards.length === 1
          ? "Your destination — shaped around the details you share."
          : preview
          ? "These shift as we chat. Pick one anytime to lock it in."
          : "Real options — scroll through. Tap the polaroid stack to flip photos. ✨"}
      </p>
      <div className="flex flex-col gap-8">
        {pane.cards.map((c) => {
          const conflicts = getConflicts(c, brief);
          return (
            <div
              key={c.id}
              className="bg-card border border-border rounded-2xl p-5 hover:border-primary hover:shadow-sm transition-all group grid grid-cols-1 md:grid-cols-[1fr_280px] gap-6 items-center"
            >
              <div>
                <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">{c.country}</div>
                <div className="font-serif-italic text-3xl mb-2 group-hover:text-primary transition-colors">{c.city}</div>
                <p className="text-sm text-foreground/80 mb-4 max-w-prose">{c.tag}</p>
                <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground border-t border-border pt-3 mb-3">
                  <span>{c.bestMonths}</span><span>·</span>
                  <span>{c.budget}</span><span>·</span>
                  <span>{c.flightTime}</span>
                </div>
                {conflicts.length > 0 && (
                  <div className="mb-3 text-[11px] text-primary bg-primary/8 border border-primary/20 rounded-md px-2 py-1.5 inline-block">
                    ⚠ {conflicts[0]}
                  </div>
                )}
                <div>
                  <button
                    onClick={() => onPick(c)}
                    className="text-xs px-4 py-2 rounded-full bg-primary text-primary-foreground hover:opacity-90 cursor-pointer"
                  >
                    ✈️ Plan {c.city} →
                  </button>
                </div>
              </div>
              <div className="flex justify-center md:justify-end">
                <PolaroidStack city={c.city} country={c.country} />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function ItineraryView({
  it,
  onBack,
  onStyle,
  onMoveAcross,
  onRemove,
  onAddStop,
  onShuffleDay,
  onSave,
  shareUrl,
}: {
  it: Itinerary;
  onBack: () => void;
  onStyle: (s: ItineraryStyle) => void;
  onMoveAcross: (fromDay: number, fromStop: number, toDay: number, toStop: number) => void;
  onRemove: (dayIdx: number, stopIdx: number) => void;
  onAddStop: (dayIdx: number, title: string) => void;
  onShuffleDay: (dayIdx: number) => void;
  onSave: () => void;
  shareUrl: string | null;
}) {
  const [tab, setTab] = useState<"days" | "stay" | "eat" | "postcards" | "reviews">("days");
  const dragRef = useRef<{ dayIdx: number; stopIdx: number } | null>(null);
  const justDragged = useRef(false);
  const [addingDay, setAddingDay] = useState<number | null>(null);
  const [addText, setAddText] = useState("");

  // Flat list of all stops for modal prev/next navigation
  const allStops = it.days.flatMap((d, dayIdx) =>
    d.stops.map((s, stopIdx) => ({ stop: s, dayTitle: d.title, dayIdx, stopIdx }))
  );
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const highlightIds = pickHighlightIds(it);
  const visibleStops = allStops
    .map((item, globalIdx) => ({ ...item, globalIdx }))
    .filter((item) => showAll || highlightIds.has(item.stop.id));
  const hiddenCount = allStops.length - visibleStops.length;
  // Give each visible tile its own photo so neighbours never repeat.
  const photoPool = getPostcards(it.city, it.country, 12);
  const usedPhotos = new Set<number>();
  const tilePhotos = visibleStops.map(({ stop }) => {
    let idx = hashStr(stop.id) % photoPool.length;
    for (let n = 0; n < photoPool.length && usedPhotos.has(idx); n++) idx = (idx + 1) % photoPool.length;
    usedPhotos.add(idx);
    return photoPool[idx] ?? "";
  });
  const tripVideos = it.videos.slice(0, 3);

  const tabs: { key: typeof tab; label: string }[] = [
    { key: "days", label: "Days" },
    { key: "stay", label: "Stay" },
    { key: "eat", label: "Eat & tips" },
    { key: "postcards", label: "Postcards" },
    { key: "reviews", label: "Reviews" },
  ];

  return (
    <>
      <div className="flex items-center justify-between mb-4">
        <button onClick={onBack} className="text-xs text-muted-foreground hover:text-foreground cursor-pointer">← Back to options</button>
        <button onClick={onSave} className="text-xs bg-primary text-primary-foreground rounded-full px-3 py-1.5 cursor-pointer">Save & share</button>
      </div>

      {/* Hero */}
      <div className="bg-card border border-border rounded-3xl p-8 mb-6">
        <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
          {it.country} · {it.durationDays} days
        </div>
        <h1 className="font-serif-italic text-5xl mb-3">{it.city}</h1>
        <p className="text-base text-foreground/80 max-w-prose">{it.summary}</p>
      </div>

      {/* Style toggle */}
      <div className="mb-6 flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-widest text-muted-foreground mr-2">Vibe</span>
        {(["mindful", "balanced", "max"] as ItineraryStyle[]).map((s) => (
          <button
            key={s}
            onClick={() => onStyle(s)}
            className={`text-xs px-3 py-1.5 rounded-full border cursor-pointer transition-colors ${
              it.style === s ? "bg-primary text-primary-foreground border-primary" : "bg-card border-border text-foreground/70 hover:text-foreground"
            }`}
          >
            {s === "mindful" ? "Mindful" : s === "balanced" ? "Balanced" : "Pack it in"}
          </button>
        ))}
      </div>

      {shareUrl && (
        <div className="mb-6 text-xs bg-primary/10 border border-primary/30 rounded-xl px-3 py-2 text-foreground/80 break-all">
          Link copied to clipboard: <span className="font-mono">{shareUrl}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-6 border-b border-border overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`text-sm px-3 py-2 -mb-px border-b-2 cursor-pointer transition-colors whitespace-nowrap ${
              tab === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "days" && (
        <section className="mb-12">
          <div className="flex items-center justify-between gap-3 mb-4">
            <p className="text-xs text-muted-foreground italic">
              {showAll ? "Every stop, in order — drag to rearrange." : "The highlights — drag to rearrange."}
            </p>
            {(showAll || hiddenCount > 0) && (
              <button
                onClick={() => setShowAll((v) => !v)}
                className="shrink-0 text-xs px-3 py-1.5 rounded-full border border-border bg-card text-foreground/80 hover:text-foreground cursor-pointer"
              >
                {showAll ? "Just the highlights" : `See all ${allStops.length} stops`}
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-6 auto-rows-[190px] md:auto-rows-[220px] gap-4">
            {visibleStops.map((item, visIdx) => {
              const { stop, dayIdx, stopIdx, globalIdx } = item;
              const prev = stopIdx > 0 ? it.days[dayIdx].stops[stopIdx - 1] : null;
              const crossCommute = prev ? commuteFor(prev, stop) : null;
              return (
                <StopCard
                  key={stop.id}
                  stop={stop}
                  size={bentoSize(visIdx, visibleStops.length)}
                  img={tilePhotos[visIdx] ?? ""}
                  commute={crossCommute}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", stop.id);
                    dragRef.current = { dayIdx, stopIdx };
                  }}
                  onDragEnd={() => {
                    dragRef.current = null;
                    justDragged.current = true;
                    setTimeout(() => { justDragged.current = false; }, 200);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    const from = dragRef.current;
                    if (!from || (from.dayIdx === dayIdx && from.stopIdx === stopIdx)) return;
                    // Live-reorder: shift the dragged tile into this slot as you hover.
                    onMoveAcross(from.dayIdx, from.stopIdx, dayIdx, stopIdx);
                    dragRef.current = { dayIdx, stopIdx };
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    dragRef.current = null;
                  }}
                  onRemove={() => onRemove(dayIdx, stopIdx)}
                  onExpand={() => { if (!justDragged.current) setExpandedIndex(globalIdx); }}
                />
              );
            })}

          </div>
          <div className="mt-4">
            {addingDay !== null ? (
              <div className="flex items-center gap-2 px-2">
                <form
                  onSubmit={(e) => { e.preventDefault(); onAddStop(addingDay, addText); setAddingDay(null); setAddText(""); setShowAll(true); }}
                  className="flex items-center gap-2 w-full"
                >
                  <input
                    autoFocus
                    value={addText}
                    onChange={(e) => setAddText(e.target.value)}
                    placeholder="e.g. Templo Mayor museum"
                    className="flex-1 text-sm bg-card border border-border rounded-full px-3 py-1.5 outline-none focus:border-primary"
                  />
                  <button type="submit" className="text-xs px-3 py-1.5 rounded-full bg-primary text-primary-foreground cursor-pointer">Add</button>
                  <button type="button" onClick={() => setAddingDay(null)} className="text-xs px-2 py-1.5 text-muted-foreground hover:text-foreground cursor-pointer">Cancel</button>
                </form>
              </div>
            ) : (
              <button
                onClick={() => { setAddingDay(it.days.length - 1); setAddText(""); }}
                className="w-full text-xs text-muted-foreground hover:text-foreground border border-dashed border-border rounded-xl py-3 cursor-pointer"
              >
                + Add a stop
              </button>
            )}
          </div>

          {tripVideos.length > 0 && (
            <div className="mt-10">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-3">Watch before you go</div>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {tripVideos.map((v) => (
                  <VideoTile key={v.query} query={v.query} shorts className="aspect-[9/16]" />
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {tab === "stay" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-12">
          {it.stay.map((s) => (
            <div key={s.tier} className="bg-card border border-border rounded-2xl p-4">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">{s.tier}</div>
              <div className="font-normal text-foreground/90 mb-1">{s.name}</div>
              <p className="text-sm text-muted-foreground">{s.note}</p>
            </div>
          ))}
        </div>
      )}

      {tab === "eat" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-12">
          <div>
            <h3 className="font-serif-italic text-xl mb-3">Must eat</h3>
            <ul className="space-y-2">
              {it.eat.map((e) => (
                <li key={e} className="text-sm flex gap-3"><span className="text-primary">·</span><span>{e}</span></li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-serif-italic text-xl mb-3">Local tips</h3>
            <ul className="space-y-2">
              {it.tips.map((t) => (
                <li key={t} className="text-sm flex gap-3"><span className="text-primary">·</span><span>{t}</span></li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {tab === "postcards" && (
        <div className="mb-12">
          <PostcardsGallery city={it.city} country={it.country} />
        </div>
      )}

      {tab === "reviews" && (
        <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 mb-12">
          {it.reviews.map((r) => (
            <div key={r.name} className="shrink-0 w-72 bg-card border border-border rounded-2xl p-4">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm font-normal text-foreground/90">{r.name}</div>
                <div className="text-primary text-xs">{"★".repeat(r.stars)}</div>
              </div>
              <p className="text-sm text-foreground/80">{r.text}</p>
            </div>
          ))}
        </div>
      )}

      {expandedIndex !== null && allStops[expandedIndex] && (
        <StopDetailModal
          stop={allStops[expandedIndex].stop}
          dayTitle={allStops[expandedIndex].dayTitle}
          city={it.city}
          country={it.country}
          hasPrev={expandedIndex > 0}
          hasNext={expandedIndex < allStops.length - 1}
          onPrev={() => setExpandedIndex(expandedIndex - 1)}
          onNext={() => setExpandedIndex(expandedIndex + 1)}
          onClose={() => setExpandedIndex(null)}
        />
      )}
    </>
  );
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

type Commute = { icon: string; label: string; mins: number };

function commuteFor(from: { id: string }, to: { id: string }): Commute {
  const seed = hashStr(from.id + "→" + to.id);
  const modes: Commute["label"][] = ["walk", "metro", "taxi", "bus"];
  const icons: Record<string, string> = { walk: "🚶", metro: "🚇", taxi: "🚕", bus: "🚌" };
  const label = modes[seed % modes.length];
  const mins = 5 + ((seed >> 3) % 7) * 5;
  return { icon: icons[label], label, mins };
}

function StopCard({
  stop, img, commute, size = "sm",
  onDragStart, onDragEnd, onDragOver, onDrop, onRemove, onExpand,
}: {
  stop: { id: string; title: string; note: string; durationMin: number; timeOfDay: string };
  img: string;
  commute: Commute | null;
  size?: "sm" | "md" | "lg" | "wide" | "tall";
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onRemove: () => void;
  onExpand: () => void;
}) {
  const hours = Math.round((stop.durationMin / 60) * 10) / 10;
  const spanClass =
    size === "lg" ? "col-span-2 row-span-2 md:col-span-3 md:row-span-2" :
    size === "wide" ? "col-span-2 row-span-1 md:col-span-4 md:row-span-1" :
    size === "tall" ? "col-span-1 row-span-2 md:col-span-2 md:row-span-2" :
    size === "md" ? "col-span-2 row-span-1 md:col-span-3 md:row-span-1" :
    "col-span-1 row-span-1 md:col-span-2 md:row-span-1";
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onClick={onExpand}
      className={`group relative bg-black border rounded-2xl overflow-hidden cursor-grab active:cursor-grabbing select-none transition-all ${spanClass} border-border hover:border-primary/50`}
    >
      <div className="absolute inset-0 bg-muted">
        <img
          src={img}
          alt=""
          loading="lazy"
          draggable={false}
          className="w-full h-full object-cover opacity-80 saturate-[0.85] group-hover:opacity-95 group-hover:saturate-100 transition-all duration-500"
          onError={(e) => {
            (e.currentTarget.parentElement as HTMLElement).classList.add("bg-gradient-to-br", "from-primary/20", "to-muted");
            e.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/20" />
      </div>
      <div className="absolute inset-0 flex flex-col justify-between p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="w-7 h-7 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-[11px] text-white/80 opacity-0 group-hover:opacity-100 transition-opacity" aria-hidden>
            ⠿
          </div>
        <button
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          aria-label="Remove stop"
            className="w-7 h-7 rounded-full bg-black/50 backdrop-blur text-xs text-white/80 hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
        >
          ×
        </button>
        </div>
        <div>
        {commute && (
            <div className="mb-2 text-[11px] inline-flex items-center gap-1 bg-black/45 backdrop-blur px-2 py-0.5 rounded-full text-white/80">
            <span aria-hidden>{commute.icon}</span>
              <span>{commute.mins}m {commute.label}</span>
          </div>
        )}
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-lg font-normal text-white leading-tight line-clamp-2">{stop.title}</div>
            <div className="text-[11px] text-white/60 shrink-0">{hours}h</div>
        </div>
          <div className="text-[13px] italic text-white/75 mt-1 line-clamp-2">{stop.note}</div>
      </div>
    </div>
    </div>
  );
}

function bentoSize(i: number, total: number): "sm" | "md" | "lg" | "wide" | "tall" {
  // Only two roomy sizes: a big square-ish tile and a half-width tile.
  // Each pattern fills the 6-column grid with no gaps.
  const pattern: Array<"lg" | "md"> =
    total === 1 ? ["lg"] :
    total === 2 ? ["lg", "lg"] :
    total === 4 ? ["lg", "lg", "md", "md"] :
                  ["lg", "md", "md", "md", "md"];
  return pattern[i % pattern.length] ?? "md";
}

function PolaroidStack({ city, country }: { city: string; country: string }) {
  const imgs = getPostcards(city, country, 5);
  const [order, setOrder] = useState<number[]>(() => imgs.map((_, i) => i));
  const cycle = () => setOrder((o) => [...o.slice(1), o[0]]);
  // Pre-baked rotations/offsets per stack position for that scattered polaroid feel.
  const poses = [
    { r: -6, x: -10, y: 4 },
    { r: 4, x: 8, y: -2 },
    { r: -2, x: -4, y: 8 },
    { r: 7, x: 12, y: 6 },
    { r: -9, x: 2, y: 10 },
  ];
  return (
    <button
      type="button"
      onClick={cycle}
      aria-label={`Flip ${city} photos`}
      className="relative w-[240px] h-[280px] cursor-pointer select-none group/stack"
    >
      {order.map((imgIdx, pos) => {
        const isTop = pos === order.length - 1;
        const pose = poses[pos % poses.length];
        return (
          <div
            key={imgIdx}
            className="absolute left-1/2 top-1/2 bg-white p-2 pb-8 rounded-sm shadow-lg border border-black/5 transition-all duration-500 ease-out"
            style={{
              transform: `translate(-50%, -50%) translate(${pose.x}px, ${pose.y}px) rotate(${pose.r}deg) ${isTop ? "scale(1.02)" : ""}`,
              zIndex: pos + 1,
              width: 200,
            }}
          >
            <div className="w-full aspect-[4/5] bg-muted overflow-hidden">
              <img
                src={imgs[imgIdx]}
                alt=""
                loading="lazy"
                className="w-full h-full object-cover"
                onError={(e) => {
                  (e.currentTarget.parentElement as HTMLElement).classList.add("bg-gradient-to-br","from-primary/20","to-muted");
                  e.currentTarget.style.display = "none";
                }}
              />
            </div>
            {isTop && (
              <div className="absolute bottom-1.5 left-0 right-0 text-center font-serif-italic text-[13px] text-foreground/70">
                {city}
              </div>
            )}
          </div>
        );
      })}
      <div className="absolute -bottom-1 left-0 right-0 text-center text-[10px] uppercase tracking-widest text-muted-foreground opacity-60 group-hover/stack:opacity-100 transition-opacity">
        👆 tap to flip
      </div>
    </button>
  );
}

function PostcardsGallery({ city, country }: { city: string; country: string }) {
  const imgs = getPostcards(city, country, 8);
  return (
    <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 snap-x">
      {imgs.map((src, i) => (
        <div key={i} className="shrink-0 w-48 aspect-[4/5] rounded-2xl overflow-hidden bg-muted snap-start border border-border">
          <img
            src={src}
            alt=""
            loading="lazy"
            className="w-full h-full object-cover"
            onError={(e) => { (e.currentTarget.parentElement as HTMLElement).classList.add("bg-gradient-to-br","from-primary/20","to-muted"); e.currentTarget.style.display = "none"; }}
          />
        </div>
      ))}
    </div>
  );
}

function StopDetailModal({
  stop, dayTitle, city, country, onClose, hasPrev, hasNext, onPrev, onNext,
}: {
  stop: { id: string; title: string; note: string; durationMin: number; timeOfDay: string };
  dayTitle: string;
  city: string;
  country: string;
  onClose: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const videoQuery = `${stop.title} ${city} travel`;
  return (
    <div
      className="fixed inset-0 z-50 bg-background/90 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border rounded-3xl max-w-3xl w-full my-8 overflow-hidden shadow-2xl flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky top nav — prev / back / next always in reach */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-4 py-3 bg-card/95 backdrop-blur border-b border-border">
          <button
            onClick={onClose}
            className="text-xs text-muted-foreground hover:text-foreground cursor-pointer flex items-center gap-1"
          >
            ← Back to itinerary
          </button>
          <div className="flex items-center gap-2">
            <button
              onClick={onPrev}
              disabled={!hasPrev}
              className="text-xs px-3 py-1.5 rounded-full border border-border hover:bg-muted cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            >
              ← Prev
            </button>
            <button
              onClick={onNext}
              disabled={!hasNext}
              className="text-xs px-3 py-1.5 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            >
              Next →
            </button>
            <button
              onClick={onClose}
              aria-label="Close"
              className="w-8 h-8 rounded-full bg-muted hover:bg-muted/70 text-foreground cursor-pointer text-lg leading-none ml-1"
            >
              ×
            </button>
          </div>
        </div>

        <div className="overflow-y-auto">
          {/* Header */}
          <div className="p-6 pb-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
              {dayTitle} · {stop.timeOfDay} · {Math.round(stop.durationMin / 60 * 10) / 10}h
            </div>
            <h3 className="font-serif-italic text-3xl mb-2">{stop.title}</h3>
            <p className="text-sm text-foreground/80 leading-relaxed">{stop.note}</p>
          </div>

          {/* Two real videos about this stop — play in place */}
          <div className="px-6 pb-6">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-3">Watch</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <VideoTile key={stop.id + "-0"} query={videoQuery} pick={0} className="aspect-video" />
              <VideoTile key={stop.id + "-1"} query={videoQuery} pick={1} className="aspect-video" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
function PhotoTile({
  src,
  fb,
  caption,
  className = "",
}: {
  src: string;
  fb: string;
  caption?: string;
  className?: string;
}) {
  return (
    <div className={`relative rounded-2xl overflow-hidden bg-neutral-900 border border-border group ${className}`}>
      <img
        src={src}
        alt=""
        loading="lazy"
        className="w-full h-full object-cover [filter:saturate(0.7)_contrast(1.15)_brightness(0.82)]"
        onError={(e) => {
          const el = e.currentTarget;
          if (el.dataset.fb !== "1") {
            el.dataset.fb = "1";
            el.src = fb;
          }
        }}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/40 pointer-events-none" />
      {caption && (
        <>
          <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/85 via-black/40 to-transparent pointer-events-none" />
          <div className="absolute bottom-2 left-3 right-3 font-serif-italic text-white text-sm sm:text-base leading-tight drop-shadow">
            {caption}
          </div>
        </>
      )}
    </div>
  );
}

function MoodBoard({
  card,
  onBack,
  onPlan,
}: {
  card: DestinationCard;
  onBack: () => void;
  onPlan: () => void;
}) {
  const photos = getPostcards(card.city, card.country, 9);
  const fallback = (i: number) =>
    `https://picsum.photos/seed/${encodeURIComponent(card.city + i)}/640/800`;
  const reels = (card.reels && card.reels.length > 0
    ? card.reels
    : [
        { title: "A day in " + card.city, query: `${card.city} vlog local` },
        { title: "Where to eat", query: `${card.city} street food` },
        { title: "Best things to do", query: `${card.city} things to do` },
      ]
  ).slice(0, 3);
  // Witty one-liners per tile — playful, low-effort vibe copy.
  const c = card.city;
  const captions = [
    `Wake up. It's ${c}.`,
    `Golden hour hits different here.`,
    `That "one more photo" street.`,
    `Snack detour — non-negotiable.`,
    `Blink and you'll miss it. Don't.`,
    `Locals only knew about this one.`,
    `Postcards? We're inside one.`,
    `The corner your camera roll will thank you for.`,
  ];
  return (
    <section className="pb-16">
      <div className="flex items-center justify-between mb-4">
        <button onClick={onBack} className="text-xs text-muted-foreground hover:text-foreground cursor-pointer">
          ← Back to options
        </button>
        <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Mood board</div>
      </div>

      {/* Hero */}
      <div className="relative rounded-3xl overflow-hidden border border-border mb-6 bg-neutral-900">
        <div className="aspect-[16/8] bg-muted">
          <img
            src={photos[0]}
            alt=""
            fetchPriority="high"
            width={1200}
            height={600}
            className="w-full h-full object-cover [filter:saturate(0.7)_contrast(1.2)_brightness(0.75)]"
            onError={(e) => {
              (e.currentTarget.parentElement as HTMLElement).classList.add("bg-gradient-to-br", "from-primary/20", "to-muted");
              e.currentTarget.style.display = "none";
            }}
          />
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/20" />
        <div className="absolute bottom-0 left-0 right-0 p-6 sm:p-8 text-white">
          <div className="text-[10px] uppercase tracking-widest opacity-80 mb-1">{card.country}</div>
          <h1 className="font-serif-italic text-4xl sm:text-5xl mb-2">{card.city}</h1>
          <p className="text-sm sm:text-base max-w-xl opacity-95">{card.tag}</p>
          <div className="flex flex-wrap gap-2 mt-3 text-[11px]">
            {card.bestMonths && <span className="bg-white/20 backdrop-blur px-2.5 py-1 rounded-full">📆 {card.bestMonths}</span>}
            {card.budget && <span className="bg-white/20 backdrop-blur px-2.5 py-1 rounded-full">💸 {card.budget}</span>}
            {card.flightTime && <span className="bg-white/20 backdrop-blur px-2.5 py-1 rounded-full">✈️ {card.flightTime}</span>}
          </div>
        </div>
      </div>

      {/* Bento collage: photos + embedded reels + note cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 auto-rows-[130px] gap-3 mb-8">
        {/* Row 1-2: Big photo + Reel 1 */}
        <PhotoTile
          src={photos[1]}
          fb={fallback(1)}
          caption={captions[0]}
          className="col-span-2 row-span-2"
        />
        <VideoTile query={reels[0].query} shorts className="row-span-2" />
        <VideoTile query={reels[1].query} shorts className="row-span-2" />

        {/* Row 3: two small photos + note */}
        <PhotoTile src={photos[2]} fb={fallback(2)} caption={captions[1]} />
        <PhotoTile src={photos[3]} fb={fallback(3)} caption={captions[2]} />
        <div className="col-span-2 rounded-2xl border border-border bg-neutral-900 text-white p-4 flex flex-col justify-center">
          <div className="text-[10px] uppercase tracking-widest text-accent mb-1">Why here</div>
          <div className="font-serif-italic text-xl leading-snug opacity-95">{card.tag}</div>
        </div>

        {/* Row 4-5: Reel 2 + big photo */}
        <PhotoTile src={photos[5]} fb={fallback(5)} caption={captions[4]} className="col-span-2 row-span-2" />
        <PhotoTile
          src={photos[4]}
          fb={fallback(4)}
          caption={captions[3]}
          className="col-span-2 row-span-2"
        />
      </div>

      {/* CTA */}
      <div className="sticky bottom-4 z-10">
        <div className="mx-auto max-w-lg bg-card border border-border rounded-full shadow-lg p-2 flex items-center gap-2">
          <div className="pl-4 text-sm text-foreground/80 flex-1 truncate">
            Love the vibe? Let's build it.
          </div>
          <button
            onClick={onPlan}
            className="text-sm px-5 py-2.5 rounded-full bg-primary text-primary-foreground hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            ✈️ Plan my itinerary →
          </button>
        </div>
      </div>
    </section>
  );
}
