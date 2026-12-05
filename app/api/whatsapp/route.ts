// WhatsApp webhook (Meta Cloud API). GET: Meta's one-time verification. POST: incoming messages → the bot → replies.
import { NextResponse } from "next/server";
import { one } from "@/lib/db";
import { handle, type In } from "@/lib/whatsapp-bot";
import { waMarkRead, waSend, waSignatureOk } from "@/lib/whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const ok = u.searchParams.get("hub.mode") === "subscribe" && !!process.env.WHATSAPP_VERIFY_TOKEN && u.searchParams.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN;
  return ok ? new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
}

type WaMsg = { id: string; from: string; type: string; text?: { body: string }; interactive?: { button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } }; button?: { text: string } };
type WaBody = { entry?: { changes?: { value?: { contacts?: { wa_id: string; profile?: { name?: string } }[]; messages?: WaMsg[] } }[] }[] };

export async function POST(req: Request) {
  const raw = await req.text();
  if (!waSignatureOk(raw, req.headers.get("x-hub-signature-256"))) return new Response("Bad signature", { status: 401 });
  let body: WaBody;
  try { body = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }

  const base = process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin;
  const sent: unknown[] = [];
  for (const entry of body.entry ?? []) for (const change of entry.changes ?? []) {
    const v = change.value; if (!v?.messages) continue; // delivery/read statuses need no answer
    for (const msg of v.messages) {
      // Meta retries webhooks: answer each message id once
      const fresh = await one(`INSERT INTO wa_seen (id) VALUES ($1) ON CONFLICT (id) DO NOTHING RETURNING id`, [msg.id]);
      if (!fresh) continue;
      void waMarkRead(msg.id);
      const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
      const input: In = {
        from: msg.from,
        profileName: v.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name,
        text: msg.text?.body ?? msg.button?.text ?? reply?.title,
        replyId: reply?.id,
      };
      const out = await handle(input, base);
      for (const r of out.replies) { await waSend(msg.from, r); sent.push(r); }
      const owner = process.env.WHATSAPP_OWNER_NUMBER?.replace(/\D/g, "");
      if (out.alertLee && owner && owner !== msg.from) await waSend(owner, { kind: "text", body: out.alertLee });
    }
  }
  // Meta only needs a 200; the replies are echoed back in demo mode (no token) so the bot can be tried locally
  return NextResponse.json(process.env.WHATSAPP_TOKEN ? { ok: true } : { ok: true, demo: true, replies: sent });
}
