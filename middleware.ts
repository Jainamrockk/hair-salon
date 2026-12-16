import { NextResponse, type NextRequest } from "next/server";
import { routeOn } from "@/lib/features";

// Add-ons that are switched off (see NEXT_PUBLIC_FEATURES in lib/features.ts) are closed here, in one place.
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (routeOn(pathname)) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not available" }, { status: 404 });
  const to = req.nextUrl.clone();
  to.pathname = pathname.startsWith("/book") ? "/book" : "/";
  to.search = "";
  return NextResponse.redirect(to);
}

export const config = { matcher: ["/features", "/book/:path*", "/account/:path*", "/shop/:path*", "/gift-cards/:path*", "/owner/:path*", "/api/assistant/:path*", "/api/my-data/:path*", "/try-on/:path*", "/looks/:path*", "/api/tryon/:path*", "/api/whatsapp/:path*"] };
