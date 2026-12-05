// The WhatsApp bot's brain. One incoming message in, the replies out; the conversation state lives in wa_sessions.
//   • a menu of tap-to-reply buttons: Prices · Hours & map · Book a visit
//   • quick answers about services, prices, hours and parking, from the live price list
//   • a 3-step booking request (service → day & time → name) that lands in `requests` and pings Lee
//   • "Lee" hands the chat to Lee: the bot stays quiet for 12 hours or until someone types MENU
import Anthropic from "@anthropic-ai/sdk";
import { CATEGORIES, SALON, categoryById, directionsUrl } from "@/lib/content";
import { one, q } from "@/lib/db";
import { isOn } from "@/lib/features";
import { context, type SalonContext } from "@/lib/salon-brain";
import { money } from "@/lib/time";
import type { Out } from "@/lib/whatsapp";

export type In = { from: string; profileName?: string; text?: string; replyId?: string };
type Session = { step: string | null; data: { service?: string; when?: string }; updated_at: string };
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

// match free text to a category or a named service
function pickService(t: string, c: SalonContext): string | null {
  const s = c.services.find((x) => t.includes(x.name.toLowerCase()));
  if (s) return s.name;
  const syn: [RegExp, string][] = [[/(cut|trim|style|blow)/, "cuts"], [/(colou?r|dye|root|grey|gray|gloss|toner)/, "color"], [/(highlight|balayage|foil|blonde)/, "highlights"], [/(perm|wave)/, "perms"], [/(keratin|smooth|straight)/, "smoothing"], [/(wax|brow|lip)/, "waxing"], [/(men|beard|barber|fade|him)/, "him"]];
  const hit = syn.find(([re]) => re.test(t));
  return hit ? categoryById(hit[1]).name : null;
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

  // the booking request
  if (s.step === "book_service" || s.step === "book_when" || s.step === "book_name") {
    if (/^(stop|cancel|exit|quit|no thanks)$/.test(t)) { await save(m.from, null); return { replies: [say("No problem — booking cancelled. Anything else?", MENU)] }; }
  }
  if (id === "book" || (!s.step && /(book|appointment|appt|schedule|slot|reserve)/.test(t))) {
    await save(m.from, "book_service");
    const c = await context();
    return { replies: [serviceList(c)] };
  }
  if (s.step === "book_service") {
    const c = await context();
    const service = id.startsWith("cat:") ? categoryById(id.slice(4)).name : pickService(t, c);
    if (!service) return { replies: [serviceList(c)] };
    await save(m.from, "book_when", { service });
    return { replies: [{ kind: "text", body: `*${service}* — great choice. 🗓\nWhat day and time suit you best? (e.g. “Tuesday afternoon” or “Sat 10 am”)` }] };
  }
  if (s.step === "book_when") {
    if (!t) return { replies: [{ kind: "text", body: "What day and time suit you best?" }] };
    await save(m.from, "book_name", { ...s.data, when: m.text!.trim() });
    return name
      ? { replies: [say(`And the name for the booking — *${name}*?`, [{ id: "name:ok", title: `Yes, ${name}`.slice(0, 20) }, { id: "name:other", title: "Another name" }])] }
      : { replies: [{ kind: "text", body: "And the name for the booking?" }] };
  }
  if (s.step === "book_name") {
    if (id === "name:other") return { replies: [{ kind: "text", body: "Sure — what name should Lee put it under?" }] };
    const who = id === "name:ok" && name ? name : (m.text ?? "").trim();
    if (!who) return { replies: [{ kind: "text", body: "What name should Lee put it under?" }] };
    const { service = "", when = "" } = s.data;
    await q(`INSERT INTO requests (kind, name, phone, service, preferred, notes) VALUES ('whatsapp', $1, $2, $3, $4, 'Requested on WhatsApp')`, [who, `+${m.from}`, service, when]);
    await save(m.from, null);
    return {
      replies: [say(`Thank you, ${who}! ✨ Your request is with Lee:\n\n• ${service}\n• ${when}\n\nLee will confirm your time right here on WhatsApp shortly.`, [{ id: "hours", title: "Hours & map" }, { id: "prices", title: "Prices" }])],
      alertLee: `📅 New booking request on WhatsApp\n${who} · +${m.from}\n${service} — ${when}`,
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
