// The WhatsApp bot's brain. One incoming message in, the replies out; the conversation state lives in wa_sessions.
//   • a menu of tap-to-reply buttons: Prices · Hours & map · Book a visit
//   • quick answers about services, prices, hours and parking, from the live price list
//   • booking from Lee's real openings (service → day → time → name): the visit goes straight onto Lee's calendar
//     and Lee gets a WhatsApp alert. It checks the same slots as the website, so nothing is double-booked.
//   • "Lee" hands the chat to Lee: the bot stays quiet for 12 hours or until someone types MENU
import Anthropic from "@anthropic-ai/sdk";
import { CATEGORIES, SALON, categoryById, directionsUrl } from "@/lib/content";
import { one, q } from "@/lib/db";
import { createAppointment, digits, getRangeAvailability, getSlots, upsertClient, type Service } from "@/lib/data";
import { isOn } from "@/lib/features";
import { context, type SalonContext } from "@/lib/salon-brain";
import { addDays, fmtDateStr, fmtDuration, fmtMin, localDate, money } from "@/lib/time";
import type { Out } from "@/lib/whatsapp";

export type In = { from: string; profileName?: string; text?: string; replyId?: string };
type Session = { step: string | null; data: { serviceId?: number; date?: string; min?: number }; updated_at: string };
export type BotResult = { replies: Out[]; alertLee?: string };

const HUMAN_HOURS = 12;
const MENU = [{ id: "prices", title: "Prices" }, { id: "hours", title: "Hours & map" }, { id: "book", title: "Book a visit" }];
const AFTER = [{ id: "book", title: "Book a visit" }, { id: "prices", title: "Prices" }, { id: "lee", title: "Talk to Lee" }];
const say = (body: string, buttons = AFTER): Out => ({ kind: "buttons", body, buttons });

async function load(waId: string): Promise<Session> {
  return (await one<Session>(`SELECT step, data, updated_at FROM wa_sessions WHERE wa_id = $1`, [waId])) ?? { step: null, data: {}, updated_at: new Date(0).toISOString() };
}
async function save(waId: string, step: string | null, data: Session["data"] = {}) {
  await q(`INSERT INTO wa_sessions (wa_id, step, data, updated_at) VALUES ($1, $2, $3, NOW())
           ON CONFLICT (wa_id) DO UPDATE SET step = EXCLUDED.step, data = EXCLUDED.data, updated_at = NOW()`, [waId, step, JSON.stringify(data)]);
}

// each category's headline service (the price list is sorted with it first), not its cheapest small extra
function fromPrices(c: SalonContext): { id: string; name: string; lead: SalonContext["services"][number] }[] {
  const out: { id: string; name: string; lead: SalonContext["services"][number] }[] = [];
  for (const cat of CATEGORIES) {
    const lead = c.services.find((s) => s.category === cat.id);
    if (lead) out.push({ id: cat.id, name: cat.name, lead });
  }
  return out;
}
const price = (s: SalonContext["services"][number]) => `${money(s.price_cents)}${s.price_label ? ` ${s.price_label}` : ""}`;
const line = (s: SalonContext["services"][number]) => `• ${s.name} — ${money(s.price_cents)}${s.price_label ? ` ${s.price_label}` : ""}`;

function serviceList(c: SalonContext): Out {
  return {
    kind: "list", button: "Choose a service",
    body: "Lovely! Which service would you like? Tap below, or just type it.",
    rows: fromPrices(c).map((p) => ({ id: `cat:${p.id}`, title: p.name, description: `${p.lead.name} · ${price(p.lead)}` })),
  };
}

// quick answers from the live price list (null when the question needs a person or the AI)
function answer(t: string, c: SalonContext, base: string): string | null {
  const find = (re: RegExp) => c.services.filter((s) => re.test(s.name.toLowerCase()));
  const cat = (id: string) => c.services.filter((s) => s.category === id);
  if (/(park|address|where|location|direction|map)/.test(t)) return `📍 *${SALON.street}, ${SALON.city}*\nFree parking right out front, street-level entrance.\nDirections: ${directionsUrl}`;
  if (/(hour|open|close|timing|time)/.test(t)) return `🕰 *Hours*\n${c.hoursText.split("; ").join("\n")}\n\nEvenings and early mornings by arrangement — just ask.`;
  if (/(highlight|balayage|blonde|foil)/.test(t)) return `✨ *Highlights*\n${cat("highlights").map(line).join("\n")}`;
  if (/(root|grey|gray)/.test(t)) { const s = find(/root/)[0]; return s ? `${line(s)}\nAbout ${s.duration_min} minutes, with a quick blow dry.` : null; }
  if (/(colou?r|dye|red|brunette|copper)/.test(t)) return `🎨 *Color*\n${cat("color").map(line).join("\n")}\n\nFull-service color includes a complimentary haircut.`;
  if (/(men|beard|barber|fade|guy)/.test(t)) return `💈 *For him*\n${cat("him").map(line).join("\n")}`;
  if (/(cut|trim|bang|fringe|blow ?dry)/.test(t)) return `✂️ *Cuts & styling*\n${cat("cuts").map(line).join("\n")}`;
  if (/(wax|brow|lip|chin)/.test(t)) return `*Waxing*\n${cat("waxing").map(line).join("\n")}`;
  if (/(perm|curl|wave)/.test(t)) return `*Perms* (haircut included)\n${cat("perms").map(line).join("\n")}`;
  if (/(keratin|straight|smooth|frizz)/.test(t)) return `*Smoothing*\n${cat("smoothing").map(line).join("\n")}`;
  if (/(price|cost|how much|rate|menu|charges?)/.test(t)) return `💛 *Prices at Salon Ché*\n${fromPrices(c).map((p) => `• *${p.name}* — ${p.lead.name}, ${price(p.lead)}`).join("\n")}\n\nThe full menu: ${base}/services`;
  if (/(product|shampoo|oil|rusk|ekklesia|evolution)/.test(t)) return `Lee carries ${SALON.brands.join(", ")} — ask at your visit.`;
  return null;
}

async function ai(t: string, c: SalonContext): Promise<string | null> {
  if (!process.env.ANTHROPIC_API_KEY || !isOn("assistant")) return null;
  try {
    const res = await new Anthropic().messages.create({
      model: "claude-opus-5-5", max_tokens: 400,
      system: `You answer WhatsApp messages for ${SALON.name}, a one-stylist hair salon at ${SALON.street}, ${SALON.city}, run by ${SALON.owner} (${SALON.years} years). Reply in 1–3 short, warm sentences, in the customer's language. Use only these facts; never invent prices or times. For anything personal, medical, a complaint or a refund, say Lee will reply and end with HANDOFF.\nHours: ${c.hoursText}.\nMenu:\n${c.menu}`,
      messages: [{ role: "user", content: t }],
    });
    if (res.stop_reason === "refusal") return null;
    return res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim() || null;
  } catch (e) { console.error("whatsapp ai", e); return null; }
}

// ── booking helpers ──
const clip = (x: string, n: number) => (x.length > n ? x.slice(0, n - 1) + "…" : x);
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function servicesIn(c: SalonContext, cat: string): Out {
  const list = c.services.filter((x) => x.category === cat).slice(0, 10);
  return {
    kind: "list", button: "Choose a service", body: `*${categoryById(cat).name}* — which one?`,
    rows: list.map((x) => ({ id: `svc:${x.id}`, title: clip(x.name, 24), description: `${x.name.length > 24 ? x.name + " · " : ""}${fmtDuration(x.duration_min)} · ${price(x)}` })),
  };
}
// a service named outright ("women's haircut & blow dry"), longest name first so "color" doesn't swallow "men's color"
function pickExact(t: string, c: SalonContext) {
  return [...c.services].sort((a, b) => b.name.length - a.name.length).find((x) => t.includes(x.name.toLowerCase())) ?? null;
}
function pickCategory(t: string) {
  const syn: [RegExp, string][] = [[/\b(men|man|guy|guys|beard|barber|fade|him)\b/, "him"], [/(highlight|balayage|foil|blonde)/, "highlights"], [/(colou?r|dye|root|grey|gray|gloss|toner)/, "color"], [/(perm|wave)/, "perms"], [/(keratin|smooth|straight)/, "smoothing"], [/(wax|brow|lip)/, "waxing"], [/(treatment|condition|mask)/, "treatments"], [/(cut|trim|style|blow)/, "cuts"]];
  return syn.find(([re]) => re.test(t))?.[1] ?? null;
}
async function serviceById(id?: number) {
  return id ? ((await one<Service>(`SELECT * FROM services WHERE id = $1 AND active`, [id])) ?? null) : null;
}
async function openDays(svc: Service, n = 10) {
  const today = localDate();
  const avail = await getRangeAvailability(today, 28, svc.duration_min);
  return Object.entries(avail).filter(([, k]) => k > 0).slice(0, n);
}
async function dayStep(from: string, svc: Service, lead?: string): Promise<BotResult> {
  const days = await openDays(svc);
  if (!days.length) {
    await save(from, null);
    return { replies: [say(`Lee is fully booked for *${svc.name}* over the next four weeks. 😔 Type *LEE* and Lee will find you a time, or call ${SALON.phone}.`)] };
  }
  await save(from, "book_day", { serviceId: svc.id });
  const today = localDate();
  return {
    replies: [{
      kind: "list", button: "Choose a day",
      body: `${lead ?? `*${svc.name}* — about ${fmtDuration(svc.duration_min)}, ${price(svc)}. 🗓`}\nWhich day suits you? These are Lee's open days.`,
      rows: days.map(([d, k]) => ({ id: `day:${d}`, title: d === today ? "Today" : d === addDays(today, 1) ? "Tomorrow" : fmtDateStr(d, { weekday: "short", month: "short", day: "numeric" }), description: `${k} time${k > 1 ? "s" : ""} open` })),
    }],
  };
}
async function timeStep(from: string, svc: Service, date: string, lead?: string): Promise<BotResult> {
  const slots = await getSlots(date, svc.duration_min);
  if (!slots.length) return dayStep(from, svc, `${fmtDateStr(date, { weekday: "long", month: "short", day: "numeric" })} is full now. Here are the open days:`);
  await save(from, "book_time", { serviceId: svc.id, date });
  // a list holds 10 rows: up to 9 times, spread across the day, plus "Other days"
  const pick = slots.length <= 9 ? slots : Array.from({ length: 9 }, (_, i) => slots[Math.round((i * (slots.length - 1)) / 8)]);
  return {
    replies: [{
      kind: "list", button: "Choose a time",
      body: lead ?? `*${fmtDateStr(date, { weekday: "long", month: "long", day: "numeric" })}*\nWhat time works?`,
      rows: [...[...new Set(pick)].map((mm) => ({ id: `slot:${date}@${mm}`, title: fmtMin(mm), description: mm < 720 ? "Morning" : mm < 1020 ? "Afternoon" : "Evening" })), { id: "days", title: "← Other days" }],
    }],
  };
}
async function nameStep(from: string, svc: Service, date: string, min: number, name?: string): Promise<BotResult> {
  if (!(await getSlots(date, svc.duration_min)).includes(min)) return timeStep(from, svc, date, "Oh no — that time was just taken. Here's what's still open:");
  await save(from, "book_name", { serviceId: svc.id, date, min });
  const when = `${fmtDateStr(date, { weekday: "short", month: "short", day: "numeric" })} at ${fmtMin(min)}`;
  return name
    ? { replies: [say(`*${svc.name}* · ${when}. And the name for the booking — *${name}*?`, [{ id: "name:ok", title: clip(`Yes, ${name}`, 20) }, { id: "name:other", title: "Another name" }])] }
    : { replies: [{ kind: "text", body: `*${svc.name}* · ${when}. And the name for the booking?` }] };
}
// "today", "tomorrow", "sat", "next friday", "dec 19", "19th" → the first matching open day
async function parseDay(t: string, svc: Service): Promise<string | null> {
  if (!t) return null;
  const days = (await openDays(svc, 30)).map(([d]) => d);
  const today = localDate();
  if (/\btoday\b/.test(t)) return days.includes(today) ? today : null;
  if (/\btomorrow\b/.test(t)) return days.includes(addDays(today, 1)) ? addDays(today, 1) : null;
  const wd = DAY_NAMES.findIndex((d) => new RegExp(`\\b${d.slice(0, 3)}`).test(t));
  if (wd >= 0) return days.find((d) => new Date(d + "T12:00:00Z").getUTCDay() === wd) ?? null;
  const dm = t.match(/\b(\d{1,2})(st|nd|rd|th)?\b/);
  if (dm && !/(am|pm|:)/.test(t)) return days.find((d) => Number(d.slice(8)) === Number(dm[1])) ?? null;
  return null;
}
// "10", "10:30", "2pm", "2:15 pm" → minutes after midnight (salon hours, so 1–7 means afternoon)
function parseTime(t: string): number | null {
  const x = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\b/);
  if (!x) return null;
  let h = Number(x[1]); const mm = Number(x[2] ?? 0);
  if (h > 23 || mm > 59) return null;
  if (x[3]?.startsWith("p") && h < 12) h += 12;
  else if (!x[3] && h >= 1 && h <= 7) h += 12;
  return h * 60 + mm;
}

export async function handle(m: In, base: string): Promise<BotResult> {
  const t = (m.text ?? "").trim().toLowerCase();
  const id = m.replyId ?? "";
  const s = await load(m.from);
  const name = m.profileName?.trim();

  // handed to Lee: stay quiet unless they ask for the menu
  const wake = id === "menu" || /^(menu|bot)\b/.test(t);
  if (!wake && s.step === "human" && Date.now() - new Date(s.updated_at).getTime() < HUMAN_HOURS * 3600e3) return { replies: [] };
  // menu / greeting resets
  if (wake || /^(start|hi+|hello|hey|hii+|namaste|hola|good (morning|afternoon|evening))\b/.test(t)) {
    await save(m.from, null);
    return { replies: [say(`Hi${name ? ` ${name}` : ""}! 👋 Welcome to *${SALON.name}* — hair, colour and barbering by ${SALON.owner} in Nampa.\n\nHow can I help? Tap a button, or ask me anything. Type *LEE* any time to talk to Lee.`, MENU)] };
  }

  if (id === "lee" || /^(lee|human|person|stylist|talk to lee|call me)\b/.test(t) || /(cancel|reschedul|running late|complain|refund)/.test(t)) {
    await save(m.from, "human");
    return {
      replies: [{ kind: "text", body: `Of course — I've let Lee know. Lee will reply right here as soon as there's a moment between clients. 💛\n\n(For anything urgent: ${SALON.phone}. Type *MENU* to come back to me.)` }],
      alertLee: `💬 ${name ?? "A client"} (+${m.from}) wants to talk on WhatsApp${m.text ? `: “${m.text}”` : "."}`,
    };
  }

  // booking: service → day → time → name, straight onto Lee's calendar
  const booking = ["book_service", "book_day", "book_time", "book_name"];
  if (s.step && booking.includes(s.step) && /^(stop|cancel|exit|quit|no thanks)$/.test(t)) { await save(m.from, null); return { replies: [say("No problem — booking cancelled. Anything else?", MENU)] }; }
  if (id === "book" || (!s.step && /(book|appointment|appt|schedule|slot|reserve)/.test(t))) {
    await save(m.from, "book_service");
    const c = await context();
    // "book a beard trim" → straight to the days; "book a colour" → that category's services
    const svc = id ? null : pickExact(t, c);
    if (svc) return dayStep(m.from, svc);
    const cat = id ? null : pickCategory(t.replace(/(book|appointment|appt|schedule|slot|reserve)\w*/g, ""));
    return { replies: [cat ? servicesIn(c, cat) : serviceList(c)] };
  }
  if (s.step === "book_service") {
    const c = await context();
    if (id.startsWith("cat:")) return { replies: [servicesIn(c, id.slice(4))] };
    const svc = id.startsWith("svc:") ? c.services.find((x) => x.id === Number(id.slice(4))) : pickExact(t, c);
    if (!svc) { const cat = pickCategory(t); return { replies: [cat ? servicesIn(c, cat) : serviceList(c)] }; }
    return dayStep(m.from, svc);
  }
  if (s.step === "book_day" || s.step === "book_time") {
    const svc = await serviceById(s.data.serviceId);
    if (!svc) { await save(m.from, "book_service"); return { replies: [serviceList(await context())] }; }
    if (id === "days") return dayStep(m.from, svc);
    if (id.startsWith("day:")) return timeStep(m.from, svc, id.slice(4));
    if (id.startsWith("slot:")) { const [date, min] = id.slice(5).split("@"); return nameStep(m.from, svc, date, Number(min), name); }
    if (s.step === "book_time" && s.data.date) {
      const min = parseTime(t);
      if (min !== null) {
        if ((await getSlots(s.data.date, svc.duration_min)).includes(min)) return nameStep(m.from, svc, s.data.date, min, name);
        if (!(await parseDay(t, svc))) return timeStep(m.from, svc, s.data.date, `${fmtMin(min)} isn't free that day. Here's what is:`);
      }
    }
    const date = await parseDay(t, svc);
    if (date) return timeStep(m.from, svc, date);
    return s.step === "book_time" && s.data.date ? timeStep(m.from, svc, s.data.date, "Pick one of these times, or tap *Other days*:") : dayStep(m.from, svc, "Pick a day from the list below:");
  }
  if (s.step === "book_name") {
    if (id === "name:other") return { replies: [{ kind: "text", body: "Sure — what name should Lee put it under?" }] };
    if (!id) {
      // a day or a time typed here means a change of plan, not a name
      const svc0 = await serviceById(s.data.serviceId);
      const tm = parseTime(t);
      if (svc0 && s.data.date && tm !== null && (await getSlots(s.data.date, svc0.duration_min)).includes(tm)) return nameStep(m.from, svc0, s.data.date, tm, name);
      const d = svc0 && /\d|today|tomorrow|mon|tue|wed|thu|fri|sat|sun/.test(t) ? await parseDay(t, svc0) : null;
      if (svc0 && d) return timeStep(m.from, svc0, d);
    }
    const who = (id === "name:ok" && name ? name : (m.text ?? "").trim()).slice(0, 60);
    if (!who) return { replies: [{ kind: "text", body: "What name should Lee put it under?" }] };
    const svc = await serviceById(s.data.serviceId);
    const { date, min } = s.data;
    if (!svc || !date || min === undefined) { await save(m.from, null); return { replies: [say("Sorry, I lost track of that booking. Let's start again.", MENU)] }; }
    // re-check: someone may have booked the same time on the website a moment ago
    if (!(await getSlots(date, svc.duration_min)).includes(min)) return timeStep(m.from, svc, date, "Oh no — that time was just taken. Here's what's still open:");
    const [first, ...rest] = who.split(/\s+/);
    const cid = await upsertClient({ first, last: rest.join(" ") || undefined, phone: digits(m.from) });
    await createAppointment({ clientId: cid, date, start: min, services: [svc], notes: "Booked on WhatsApp", depositCents: 0, paidCents: 0, source: "whatsapp" });
    await save(m.from, null);
    const when = `${fmtDateStr(date, { weekday: "long", month: "long", day: "numeric" })} at ${fmtMin(min)}`;
    return {
      replies: [say(`You're booked, ${first}! ✨\n\n• *${svc.name}*\n• ${when}\n• About ${fmtDuration(svc.duration_min)} · ${price(svc)}\n\n📍 ${SALON.street}, ${SALON.city} — free parking out front.\nNeed to change it? Just reply *LEE* here or call ${SALON.phone}.`, [{ id: "hours", title: "Hours & map" }, { id: "lee", title: "Talk to Lee" }])],
      alertLee: `📅 New booking on WhatsApp — it's on your calendar\n${who} · +${m.from}\n${svc.name}\n${when}`,
    };
  }

  // questions
  const c = await context();
  const ask = id === "prices" ? "prices" : id === "hours" ? "hours and location" : t;
  if (id === "hours") return { replies: [say(`${answer("hours", c, base)}\n\n${answer("where", c, base)}`)] };
  const quick = answer(ask, c, base);
  if (quick) return { replies: [say(quick)] };
  const smart = m.text ? await ai(m.text, c) : null;
  if (smart) {
    const handoff = /HANDOFF/.test(smart);
    if (handoff) await save(m.from, "human");
    return { replies: [say(smart.replace(/HANDOFF/g, "").trim(), handoff ? [{ id: "menu", title: "Menu" }] : AFTER)], alertLee: handoff ? `💬 ${name ?? "A client"} (+${m.from}) needs you on WhatsApp: “${m.text}”` : undefined };
  }
  if (!m.text) return { replies: [say("Thanks! I can only read text for now — tell me what you're after, or tap a button.", MENU)] };
  return { replies: [say(`I can help with prices, hours and booking — or Lee can answer this one personally. What would you like?`)] };
}
