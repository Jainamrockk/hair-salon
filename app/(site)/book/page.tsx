import BookingFlow from "@/components/booking/BookingFlow";
import FeatureTag from "@/components/FeatureTag";
import { CATEGORIES } from "@/lib/content";
import { getRules, getServices } from "@/lib/data";
import { clientId } from "@/lib/auth";
import { one } from "@/lib/db";
import Link from "next/link";
import PageHero from "@/components/PageHero";
import { isOn } from "@/lib/features";
import { DAY_LABEL, SALON, WHATSAPP_READY, waLink } from "@/lib/content";
import { getHours } from "@/lib/data";
import { fmtMin, hhmmToMin, localDate, weekdayKey } from "@/lib/time";

export const metadata = { title: "Book an appointment" };

export default async function Book({ searchParams }: { searchParams: Promise<{ s?: string; cat?: string; date?: string }> }) {
  if (!isOn("booking")) return <BookByPhone />;
  const sp = await searchParams;
  const [services, rules, cid] = await Promise.all([getServices(), getRules(), clientId()]);
  const me = cid ? await one<{ first_name: string; phone: string }>(`SELECT first_name, phone FROM clients WHERE id = $1`, [cid]) : undefined;
  const ids = (sp.s || "").split(",").map(Number).filter((n) => services.some((s) => s.id === n));
  const tags = Object.fromEntries(["after-hours", "waitlist", "consultation", "sms", "deposits"].map((k) => [k, <FeatureTag key={k} id={k} />]));
  return (
    <>
      <div className="container-x pt-8 flex items-center gap-3"><FeatureTag id="booking" /></div>
      <BookingFlow
        services={services}
        categories={CATEGORIES.map((c) => ({ id: c.id, name: c.name, shade: c.shade, shadeName: c.shadeName, hex: c.hex, ink: c.ink }))}
        rules={rules}
        initial={{ ids, cat: sp.cat, date: sp.date, name: me && me.first_name !== "Guest" ? me.first_name : "", phone: me?.phone }}
        tags={tags}
      />
    </>
  );
}

// Online booking is an add-on. Without it, "Book" leads here: call, text or email Lee, with this week's hours.
async function BookByPhone() {
  const hours = await getHours();
  const today = weekdayKey(localDate());
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const ways = [
    ...(isOn("whatsapp") && WHATSAPP_READY ? [{ k: "WhatsApp", v: "Book in a chat", href: waLink("Hi! I'd like to book."), note: "Pick a service, a day and an open time in a few taps — it goes straight into Lee's book." }] : []),
    { k: "Call", v: SALON.phone, href: SALON.phoneHref, note: "Lee answers between clients — leave a message and Lee will call you back." },
    { k: "Text", v: SALON.phone, href: SALON.smsHref, note: "Send a photo of your hair and what you're dreaming of." },
    { k: "Email", v: SALON.email, href: `mailto:${SALON.email}`, note: "For gifts, events and anything that needs a longer note." },
  ];
  return (
    <>
      <PageHero eyebrow="Book an appointment" title={<>One call. <em>One chair.</em></>} lead="Lee books every appointment personally, so your time is matched to your hair — not to a booking grid." />
      <div className="container-x pb-28 grid lg:grid-cols-12 gap-10">
        <div className="lg:col-span-7 grid gap-px overflow-hidden rounded-[24px] border border-noir/10 bg-noir/10">
          {ways.map((w) => (
            <a key={w.k} href={w.href} className="group bg-ivory p-8 md:p-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-gold/10 transition-colors">
              <div><p className="text-taupe">{w.k}</p><p className="font-display text-4xl md:text-5xl mt-2">{w.v}</p><p className="text-sm text-taupe mt-3 max-w-md">{w.note}</p></div>
              <span className="link-arrow text-noir whitespace-nowrap">{w.k} Lee <span aria-hidden>→</span></span>
            </a>
          ))}
        </div>
        <div className="lg:col-span-5 space-y-6">
          <div className="card p-8">
            <p className="eyebrow mb-4">Hours</p>
            <ul className="divide-y divide-sand">{order.map((d) => { const h = (hours as any)[d]; return (
              <li key={d} className={`flex justify-between py-3 ${d === today ? "font-semibold" : ""}`}><span>{DAY_LABEL[d]}{d === today ? " · Today" : ""}</span><span className="tabular-nums">{h ? `${fmtMin(hhmmToMin(h.open))} – ${fmtMin(hhmmToMin(h.close))}` : "Closed"}</span></li>
            ); })}</ul>
            <p className="text-sm text-taupe mt-4">Evenings and early mornings by arrangement — just ask.</p>
          </div>
          <div className="card p-8">
            <p className="eyebrow mb-4">Before you call</p>
            <p className="text-taupe">Browse <Link href="/services" className="underline">services &amp; prices</Link>{isOn("try-on") ? <>, or see yourself in a new cut first with the free <Link href="/try-on" className="underline">virtual try-on</Link></> : <> and see Lee&apos;s <Link href="/work" className="underline">recent work</Link></>}.</p>
          </div>
        </div>
      </div>
    </>
  );
}
