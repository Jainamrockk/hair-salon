import { waLink } from "@/lib/content";

/** A quiet "Chat on WhatsApp" pill in the corner; it opens a chat with the salon's WhatsApp bot. */
export default function WhatsAppButton({ design = false, left = false }: { design?: boolean; left?: boolean }) {
  return (
    <a href={waLink("Hi Salon Ché!")} target="_blank" rel="noopener" aria-label="Chat with Salon Ché on WhatsApp"
      className={`group fixed bottom-5 ${left ? "left-5" : "right-5"} z-[90] flex items-center gap-2.5 rounded-full py-3 pl-3 pr-3 sm:pr-5 shadow-[0_10px_30px_rgba(0,0,0,.35)] transition-transform hover:-translate-y-0.5 ${design ? "bg-[#15130F] text-white" : "bg-[#1d1815] text-[#f0eae1] ring-1 ring-[#d6bd92]/40"}`}>
      <span className="grid h-9 w-9 place-items-center rounded-full bg-[#25D366]">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="#fff" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3Z"/></svg>
      </span>
      <span className="hidden sm:block text-[14px] font-medium">Chat on WhatsApp</span>
    </a>
  );
}
