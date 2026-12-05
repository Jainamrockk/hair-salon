// What the salon knows about itself, in one place: shared by the website assistant and the WhatsApp bot.
import { DAY_LABEL, categoryById } from "@/lib/content";
import { getHours, getRules, getServices, nextOpenings } from "@/lib/data";
import { fmtDateStr, fmtMin, hhmmToMin, money } from "@/lib/time";

export async function context() {
  const [services, hours, rules, open] = await Promise.all([getServices(), getHours(), getRules(), nextOpenings(4)]);
  const hoursText = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => {
    const h = (hours as any)[d]; return `${DAY_LABEL[d]}: ${h ? `${fmtMin(hhmmToMin(h.open))}–${fmtMin(hhmmToMin(h.close))}` : "Closed"}`;
  }).join("; ");
  const menu = services.map((s) => `- [${s.id}] ${categoryById(s.category).name}: ${s.name}, ${s.duration_min} min, ${money(s.price_cents)}${s.price_label ? " " + s.price_label : ""}${s.note ? ` (${s.note})` : ""}`).join("\n");
  const openText = open.map((o) => `${fmtDateStr(o.date, { weekday: "short", month: "short", day: "numeric" })} ${fmtMin(o.min)}`).join(", ");
  return { services, hoursText, menu, openText, rules };
}
export type SalonContext = Awaited<ReturnType<typeof context>>;
