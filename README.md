# Salon Ché — website & owner app

Premium website, online booking and owner app for **Salon Ché** (Lee Ortivez, 507 Almond Street, Nampa, ID), built from the *Salon Ché — Website UI* design file. The design's screens and flows are all here, with a more editorial, high-end look: ivory, espresso and champagne, set in Cormorant Garamond and Manrope.

**Stack:** Next.js 15 (App Router, server actions) · Tailwind CSS · Postgres (Neon in production, embedded PGlite when no database is set) · Claude API for the AI assistant · Vercel.

## What's inside

| Area | Pages |
|---|---|
| Client site (base) | `/` home, `/services`, `/about` (Meet Lee), `/work`, `/reviews`, `/visit`, `/policies`, 404 and error pages |
| Booking | `/book` (services → live calendar → consultation → deposit → confirmed), `/book/request` (after-hours), `/book/waitlist` |
| Client account | `/account` sign-in by text code; visits with reschedule, cancel, add-to-calendar and rebook; loyalty card; saved looks; orders and gift cards; messages; settings, including data download and delete |
| Commerce | `/shop`, `/shop/[slug]` (reserve, then pay at pickup), `/gift-cards` (design, note, balance check) |
| Smart | AI assistant on every page (`/api/assistant`), `/try-on` virtual hair-colour studio |
| Owner app | `/owner` today, calendar and block time, new appointment, appointment (take payment, tip, move, no-show), clients and profiles, messages, requests and waitlist, reviews, earnings, orders and stock, hours, prices, booking rules, salon settings, **edit website by text** with undo |
| Proposal | `/features`: every add-on and its price |

### Photos
Owner → **Photos** (`/owner/photos`) changes every photo on the site without code:
- **Site photos**: the 3 hero arches, Meet Lee, About page portrait and the salon room, and one banner photo per service category. Each one can be changed or reset to the original.
- **Work gallery** and **Homepage reel**: add, caption, set a category, reorder or remove photos, then publish.
- **Shop products**: change each product's photo.
- **Library**: your uploads and the built-in photos. A photo that is still used on the site can't be deleted.

Uploads are resized in the browser (longest side 1800px, JPEG) and stored in Postgres. They are served from `/api/media/:id` with long-term caching, so no extra storage service is needed. The built-in photos live in `public/photos/` (Unsplash licence).

### Add-on price tags
The premium base website is one price; every feature beyond it is an add-on, priced in one file, `lib/features.ts`. The `Add-on · $X` tags and the `/features` price list are hidden by default; set `NEXT_PUBLIC_SHOW_PRICE_TAGS=true` to show them while pitching.

**Essentials package by default.** With `NEXT_PUBLIC_FEATURES` unset these add-ons are live: online booking, SMS confirmations, after-hours requests, the WhatsApp bot, live Google reviews, the owner app, self-serve setup and the photo manager. Off: gift cards, deposits, waitlist, client accounts, consultation forms, messaging, shop, loyalty, the AI assistant, earnings, edit-by-text, the try-on studio, the look book and the playful cursor. Set `NEXT_PUBLIC_FEATURES` to a comma list of ids from `lib/features.ts`, an empty value for the base website only, or `all`, then rebuild. Switched-off add-ons keep their code; their pages redirect and their links and tags disappear.

## Run locally
```bash
npm install
npm run dev          # http://localhost:3000
```
If `DATABASE_URL` is not set, the app starts an embedded Postgres in `./.pglite` and fills it with sample data: services, clients, appointments, reviews and products.

Owner app: `/owner`. The demo password is `salonche`; set `OWNER_PASSWORD` in production.
Demo client: sign in at `/account` with `(208) 555-0142`. The text code appears on screen in demo mode.

## Deploy (Vercel + Neon)
1. Import this repo in Vercel (Framework: Next.js, no settings to change).
2. Add the environment variables from `.env.example`. At minimum set `DATABASE_URL` (the Neon connection string), `OWNER_PASSWORD` and `SESSION_SECRET`.
3. Deploy. On the first request the app creates its tables and adds the sample data by itself. No migration step is needed.

Optional add-on keys: `ANTHROPIC_API_KEY` (AI assistant), `TWILIO_*` (texts), `STRIPE_SECRET_KEY` (payments). Without these keys, each of those features runs in a clearly labelled demo mode.

## WhatsApp bot

`/api/whatsapp` is a webhook for the WhatsApp Business Platform (Meta Cloud API). Clients message the salon's WhatsApp and the bot answers prices, hours and parking with tap-to-reply buttons, books visits from Lee's real openings (service → open day → open time → name) straight onto Lee's calendar, and hands any chat to Lee on "LEE" (it then stays quiet for 12 hours). It reads the same slots as the website and re-checks the time just before booking, so a time can't be double-booked. WhatsApp bookings show a WhatsApp tag in the owner app. Lee gets each booking and hand-off on their own WhatsApp (`WHATSAPP_OWNER_NUMBER`). With `ANTHROPIC_API_KEY` and the `assistant` add-on on, free-form questions are answered by Claude.

Setup: create a Meta app with WhatsApp, add the salon number, then set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` in Vercel. In Meta → WhatsApp → Configuration, set the callback URL to `https://<site>/api/whatsapp` with the same verify token and subscribe to `messages`. Without a token the webhook runs in demo mode and echoes the replies it would send.

The site's WhatsApp buttons stay hidden until `NEXT_PUBLIC_WHATSAPP_NUMBER` is set, so nobody is sent to a number that isn't on WhatsApp yet (the salon line, 208-466-5500, is not).
