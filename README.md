# Honey Lab Shop

A small honey shop website with a working cart and Stripe Checkout.
The site is a 7-page static site, served by one small serverless function (a Cloudflare Worker) that also runs the shop API and stores orders in a database (Cloudflare D1).

**Live site:** <https://honey-lab-shop-a1kqyc.freebuff.site>

> This is a demo project. The brand, the team names, the reviews, and the contact details are fictional.

## Screenshots

| Home | Shop |
| --- | --- |
| ![Home page with a bee, honeycomb, and a jar of honey on a yellow background](docs/screenshots/home.webp) | ![Shop page with three honey products and Add to cart buttons](docs/screenshots/shop.webp) |
| **Shop with the cart open** | **Bee farm** |
| ![Cart drawer open over the shop page, with two items and a subtotal](docs/screenshots/shop-cart.webp) | ![Bee farm page with beehives in a flower meadow](docs/screenshots/bee-farm.webp) |

All screenshots come from the live site.

## What it does

- **7 pages:** Home (`/`), Shop (`/shop`), Services (`/services`), Bee farm (`/bee-farm`), About (`/about`), Journal (`/journal`), and Contact (`/contact`). Each page has its own title, description, and navigation state.
- **Shop:** products come from the database. You can add items to the cart, change the amount, remove items, and see the subtotal. The cart is kept in `localStorage`.
- **Checkout:** the Worker creates an order with status `pending`, then creates a Stripe Checkout Session from the prices in the database. The browser never sends prices.
- **Payment confirmation:** the page asks `GET /api/orders/status` after the Stripe redirect. The server checks the session with Stripe, marks the order `paid`, and lowers the stock. The check is idempotent, so a second call does not lower the stock again.
- **Webhook (optional):** `POST /api/stripe/webhook` marks orders paid or expired when `STRIPE_WEBHOOK_SECRET` is set.
- **Accessibility:** the cart is a modal dialog with a focus trap and an Escape key. The mobile menu works with the keyboard. Pages have a skip link, labels, and visible focus rings.

## Tech

- Plain HTML, CSS, and JavaScript (no framework, no build step).
- Cloudflare Worker in one file: `worker/index.js` (ES module).
- Cloudflare D1 (SQLite) for products, orders, and order items.
- Stripe Checkout Sessions.

## Project layout

```
public/               Static site (served as-is)
  index.html          Home
  shop.html           Shop, cart, and checkout
  services.html       Services
  bee-farm.html       Bee farm
  about.html          About
  journal.html        Journal
  contact.html        Contact
  styles.css          All styles
  script.js           Motion, mobile menu, cart, checkout, contact form
  assets/*.webp       Images
worker/index.js       Worker: static files + JSON API + Stripe
wrangler.jsonc        Local dev config (Worker + D1 + assets)
package.json          Scripts and the wrangler dev dependency
deploy.json           Sites manifest (entry point and assets folder)
docs/screenshots/     README screenshots (WebP, from the live site)
README.md             This file
```

## API

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Health check. Shows if payments are configured. |
| GET | `/api/products` | Active products with price in cents and stock. |
| POST | `/api/checkout` | Body `{ items: [{ id, qty }] }`. Makes an order and returns a Stripe Checkout URL. |
| GET | `/api/orders/status?session_id=...` | Order status for a Stripe session. |
| POST | `/api/stripe/webhook` | Stripe webhook (optional). |

`POST` routes accept calls only from the site's own pages. Other calls get `403`.

Order numbers look like `HL-XXXXXXXX`. Order status can be `pending`, `paid`, `expired`, `failed`, or `cancelled`.

## Run it locally

You need Node.js 18 or newer and a Stripe account (test mode is enough).

```bash
npm install
npm run dev
```

Open <http://localhost:8787>. The Worker creates the tables and adds the 3 sample products on the first request. The local database is a file, so stock changes stay on your machine.

The shop works without Stripe keys, but checkout shows a "payments are not set up" note. To test real payments locally, make a file named `.dev.vars` in the project root (it is git-ignored):

```
STRIPE_SECRET_KEY=sk_test_...
```

Then open the shop, add an item, click Checkout, and pay with the Stripe test card `4242 4242 4242 4242` (any future date and any CVC). Add `STRIPE_WEBHOOK_SECRET=whsec_...` too if you want to test the webhook.

## Settings and secrets

Never commit keys. Set these in your hosting dashboard (Freebuff Sites → Secrets) or in `.dev.vars` for local use only.

| Name | Needed | What it is |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` | Yes, for payments | Stripe secret key (test or live). |
| `STRIPE_WEBHOOK_SECRET` | No | Stripe webhook signing secret. |

Bindings in `wrangler.jsonc`:
- `DB`: D1 database. Local dev uses a local file. For production, set your own D1 database id.
- `ASSETS`: static files from `public/`.

## Deploy

This project needs a host that runs Cloudflare Workers with D1 (Freebuff Sites, or Cloudflare Workers with your own D1 database).

**Vercel:** Vercel can serve `public/` as a static site, but it does not run the Worker or D1. On Vercel the pages load, but `/api/*` will not work, so the cart and checkout will not work either. A full Vercel deploy needs the API moved to a Node serverless function and the database moved to another provider.

## Notes

- Prices are in cents in the database (`priceCents`) and are formatted in the browser.
- Input limits: up to 20 of each item, up to 10 different items per order.
- Images are AI-generated illustrations. The page generator used to make the HTML pages is not in this repo; edit the HTML files directly.
