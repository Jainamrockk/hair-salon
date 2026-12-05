// WhatsApp Business Platform (Meta Cloud API): send messages and check webhook signatures.
// Env: WHATSAPP_TOKEN (permanent system-user token), WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET (signs webhooks),
// WHATSAPP_VERIFY_TOKEN (any string you also type into Meta's webhook setup), WHATSAPP_OWNER_NUMBER (Lee's own WhatsApp, for alerts).
import crypto from "node:crypto";

export type Out =
  | { kind: "text"; body: string }
  | { kind: "buttons"; body: string; buttons: { id: string; title: string }[] } // up to 3, titles ≤ 20 chars
  | { kind: "list"; body: string; button: string; rows: { id: string; title: string; description?: string }[] }; // up to 10 rows

const GRAPH = "https://graph.facebook.com/v22.0";
export const waConfigured = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function payload(to: string, m: Out) {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (m.kind === "text") return { ...base, type: "text", text: { body: clip(m.body, 4096), preview_url: true } };
  if (m.kind === "buttons")
    return { ...base, type: "interactive", interactive: { type: "button", body: { text: clip(m.body, 1024) }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: clip(b.title, 20) } })) } } };
  return {
    ...base, type: "interactive",
    interactive: { type: "list", body: { text: clip(m.body, 1024) }, action: { button: clip(m.button, 20), sections: [{ title: "Services", rows: m.rows.slice(0, 10).map((r) => ({ id: r.id, title: clip(r.title, 24), description: r.description ? clip(r.description, 72) : undefined })) }] } },
  };
}

/** Send one message. Without credentials (demo / local) it only logs, so the bot can be exercised end to end. */
export async function waSend(to: string, m: Out): Promise<boolean> {
  if (!waConfigured()) { console.log(`[whatsapp:dry-run] → ${to}`, JSON.stringify(m)); return false; }
  const res = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload(to, m)),
  });
  if (!res.ok) console.error("whatsapp send failed", res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

/** Blue ticks: mark an incoming message as read. */
export async function waMarkRead(messageId: string) {
  if (!waConfigured()) return;
  await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId }),
  }).catch(() => {});
}

/** Meta signs every webhook with the app secret (X-Hub-Signature-256: sha256=<hex>). */
export function waSignatureOk(raw: string, header: string | null) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production" || !waConfigured(); // demo mode only
  if (!header?.startsWith("sha256=")) return false;
  const want = Buffer.from(crypto.createHmac("sha256", secret).update(raw).digest("hex"));
  const got = Buffer.from(header.slice(7));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
