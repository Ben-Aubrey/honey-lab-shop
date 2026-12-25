/**
 * Honey Lab shop worker.
 * Serves the static site from ./public and a small JSON API:
 *   GET  /api/health
 *   GET  /api/products
 *   POST /api/checkout            -> creates an order + Stripe Checkout session
 *   GET  /api/orders/status       -> order status for a Stripe session id
 *   POST /api/stripe/webhook      -> marks orders paid (optional, when a webhook secret is set)
 *
 * Bindings: DB (D1), ASSETS (static files), STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET.
 */

const SEED_PRODUCTS = [
  {
    id: "wildflower",
    name: "Wildflower Honey",
    tag: "Bestseller",
    note: "Bright, floral, and soft. Our classic 300 g jar.",
    priceCents: 1800,
    stock: 40,
    swatch: 1,
    image: "/assets/jar.webp",
    sort: 1,
  },
  {
    id: "creamed",
    name: "Creamed Honey",
    tag: "Small batch",
    note: "Whipped until smooth. Spreads like butter on warm toast.",
    priceCents: 2200,
    stock: 30,
    swatch: 2,
    image: "/assets/jar.webp",
    sort: 2,
  },
  {
    id: "comb",
    name: "Honeycomb Cut",
    tag: "Limited",
    note: "A whole piece of comb, cut fresh from the frame that morning.",
    priceCents: 2600,
    stock: 15,
    swatch: 3,
    image: "/assets/comb.webp",
    sort: 3,
  },
];

const MAX_QTY_PER_ITEM = 20;
const MAX_ITEMS = 10;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function isSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) {
    // Same-origin fetch calls from the browser carry Sec-Fetch-Site even when Origin is missing.
    return (request.headers.get("Sec-Fetch-Site") || "").toLowerCase() === "same-origin";
  }
  try {
    const originHost = new URL(origin).host;
    const requestHost = new URL(request.url).host;
    if (originHost === requestHost) return true;
    // Proxies may rewrite request.url to an internal address. In that case the browser's
    // Sec-Fetch-Site header still tells us the call came from our own page.
    const secFetchSite = (request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
    if (secFetchSite === "same-origin") return true;
    const forwardedHost = request.headers.get("X-Forwarded-Host");
    if (forwardedHost && forwardedHost.split(",")[0].trim() === originHost) return true;
    console.warn("origin_mismatch", JSON.stringify({ origin, requestUrl: request.url, forwardedHost, secFetchSite }));
    return false;
  } catch {
    return false;
  }
}

function orderNumber() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `HL-${hex}`;
}

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

let schemaReady = null;

function ensureDb(env) {
  if (!schemaReady) {
    schemaReady = initDb(env).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function initDb(env) {
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tag TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        price_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'usd',
        stock INTEGER NOT NULL DEFAULT 0,
        swatch INTEGER NOT NULL DEFAULT 1,
        image TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        stripe_session_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        subtotal_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'usd',
        customer_email TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS order_items (
        order_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        name TEXT NOT NULL,
        unit_price_cents INTEGER NOT NULL,
        qty INTEGER NOT NULL
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_orders_session ON orders (stripe_session_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id)`),
  ]);

  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM products").first();
  if (!row || row.n === 0) {
    await env.DB.batch(
      SEED_PRODUCTS.map((p) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO products
            (id, name, tag, note, price_cents, currency, stock, swatch, image, active, sort)
           VALUES (?, ?, ?, ?, ?, 'usd', ?, ?, ?, 1, ?)`
        ).bind(p.id, p.name, p.tag, p.note, p.priceCents, p.stock, p.swatch, p.image, p.sort)
      )
    );
  }
}

/* ------------------------------------------------------------------ */
/* Stripe                                                              */
/* ------------------------------------------------------------------ */

async function stripeRequest(env, method, path, form, extraHeaders = {}) {
  const headers = {
    Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
    ...extraHeaders,
  };
  let body;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = form.toString();
  }
  const res = await fetch(`https://api.stripe.com${path}`, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyStripeSignature(payload, header, secret) {
  if (!header) return false;
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    else if (key === "v1") signatures.push(value);
  }
  if (!timestamp || signatures.length === 0) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${payload}`));
  const expected = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((sig) => timingSafeEqual(expected, sig));
}

/**
 * Mark an order paid once, and take the items out of stock.
 * Safe to call more than once for the same order.
 */
async function fulfillOrder(env, orderId, sessionId, email) {
  const res = await env.DB.prepare(
    `UPDATE orders
        SET status = 'paid', paid_at = ?, customer_email = COALESCE(?, customer_email)
      WHERE id = ? AND status != 'paid'`
  )
    .bind(new Date().toISOString(), email || null, orderId)
    .run();

  if (res.meta && res.meta.changes > 0) {
    const items = await env.DB.prepare("SELECT product_id, qty FROM order_items WHERE order_id = ?")
      .bind(orderId)
      .all();
    const stmts = (items.results || []).map((it) =>
      env.DB.prepare("UPDATE products SET stock = MAX(stock - ?, 0) WHERE id = ?").bind(it.qty, it.product_id)
    );
    if (stmts.length > 0) await env.DB.batch(stmts);
  }

  if (sessionId) {
    await env.DB.prepare("UPDATE orders SET stripe_session_id = COALESCE(stripe_session_id, ?) WHERE id = ?")
      .bind(sessionId, orderId)
      .run();
  }
}

/* ------------------------------------------------------------------ */
/* Route handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleProducts(env) {
  const rows = await env.DB.prepare(
    `SELECT id, name, tag, note, price_cents, currency, stock, swatch, image
       FROM products
      WHERE active = 1
      ORDER BY sort ASC, name ASC`
  ).all();
  const products = (rows.results || []).map((p) => ({
    id: p.id,
    name: p.name,
    tag: p.tag,
    note: p.note,
    priceCents: p.price_cents,
    currency: p.currency,
    stock: p.stock,
    swatch: p.swatch,
    image: p.image,
  }));
  return json({ products });
}

async function handleCheckout(request, env) {
  if (!isSameOrigin(request)) {
    return json({ error: "forbidden", message: "This request is not allowed." }, 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json", message: "Invalid request." }, 400);
  }

  const items = body && body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    return json({ error: "invalid_cart", message: "Your cart is empty or too large." }, 400);
  }

  const wanted = new Map();
  for (const item of items) {
    const id = item && item.id;
    const qty = item && item.qty;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,40}$/.test(id)) {
      return json({ error: "invalid_cart", message: "Your cart has an unknown item." }, 400);
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_ITEM) {
      return json({ error: "invalid_cart", message: "Please check the item amounts in your cart." }, 400);
    }
    const next = (wanted.get(id) || 0) + qty;
    if (next > MAX_QTY_PER_ITEM) {
      return json({ error: "invalid_cart", message: "Too many of one item in your cart." }, 400);
    }
    wanted.set(id, next);
  }

  const rows = await env.DB.prepare("SELECT * FROM products WHERE active = 1").all();
  const byId = new Map((rows.results || []).map((p) => [p.id, p]));

  const lines = [];
  let subtotal = 0;
  for (const [id, qty] of wanted) {
    const p = byId.get(id);
    if (!p) {
      return json({ error: "invalid_cart", message: "One item in your cart is no longer sold." }, 409);
    }
    if (p.stock <= 0) {
      return json({ error: "out_of_stock", message: `${p.name} is sold out. Please remove it from your cart.` }, 409);
    }
    if (p.stock < qty) {
      return json(
        { error: "out_of_stock", message: `Only ${p.stock} of ${p.name} left in stock. Please lower the amount.` },
        409
      );
    }
    subtotal += p.price_cents * qty;
    lines.push({ id: p.id, name: p.name, unitCents: p.price_cents, qty });
  }

  if (!env.STRIPE_SECRET_KEY) {
    return json(
      { error: "payments_not_configured", message: "Online payment is not set up yet. Please try again soon." },
      503
    );
  }

  const orderId = crypto.randomUUID();
  const number = orderNumber();
  const now = new Date().toISOString();

  const inserts = [
    env.DB.prepare(
      `INSERT INTO orders (id, order_number, status, subtotal_cents, currency, created_at)
       VALUES (?, ?, 'pending', ?, 'usd', ?)`
    ).bind(orderId, number, subtotal, now),
    ...lines.map((l) =>
      env.DB.prepare(
        `INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(orderId, l.id, l.name, l.unitCents, l.qty)
    ),
  ];
  await env.DB.batch(inserts);

  const origin = new URL(request.url).origin;
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("success_url", `${origin}/?order=success&session_id={CHECKOUT_SESSION_ID}`);
  form.set("cancel_url", `${origin}/?order=cancelled`);
  form.set("client_reference_id", orderId);
  form.set("metadata[order_id]", orderId);
  form.set("metadata[order_number]", number);
  lines.forEach((l, i) => {
    form.set(`line_items[${i}][quantity]`, String(l.qty));
    form.set(`line_items[${i}][price_data][currency]`, "usd");
    form.set(`line_items[${i}][price_data][unit_amount]`, String(l.unitCents));
    form.set(`line_items[${i}][price_data][product_data][name]`, l.name);
  });

  const session = await stripeRequest(env, "POST", "/v1/checkout/sessions", form, {
    "Idempotency-Key": orderId,
  });

  if (!session.ok || !session.data || !session.data.url) {
    console.error("stripe_session_failed", session.status, session.data && session.data.error && session.data.error.message);
    await env.DB.prepare("UPDATE orders SET status = 'failed' WHERE id = ?").bind(orderId).run();
    return json({ error: "payment_start_failed", message: "We could not start payment. Please try again." }, 502);
  }

  await env.DB.prepare("UPDATE orders SET stripe_session_id = ? WHERE id = ?")
    .bind(session.data.id, orderId)
    .run();

  return json({ url: session.data.url, orderNumber: number });
}

async function handleOrderStatus(request, env) {
  const sessionId = new URL(request.url).searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]{8,255}$/.test(sessionId)) {
    return json({ error: "invalid_session", message: "Invalid order reference." }, 400);
  }

  let order = await env.DB.prepare("SELECT * FROM orders WHERE stripe_session_id = ?").bind(sessionId).first();
  if (!order) return json({ error: "not_found", message: "Order not found." }, 404);

  // Ask Stripe for the truth when an order is still pending.
  if (order.status === "pending" && env.STRIPE_SECRET_KEY) {
    const session = await stripeRequest(env, "GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
    if (session.ok && session.data) {
      if (session.data.payment_status === "paid") {
        const email = (session.data.customer_details && session.data.customer_details.email) || null;
        await fulfillOrder(env, order.id, sessionId, email);
        order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
      } else if (session.data.status === "expired") {
        await env.DB.prepare("UPDATE orders SET status = 'expired' WHERE id = ? AND status = 'pending'")
          .bind(order.id)
          .run();
        order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
      }
    }
  } else if (order.status === "pending") {
    // No Stripe key: give the webhook a moment, then report the last known state.
  }

  const items = await env.DB.prepare(
    "SELECT name, qty, unit_price_cents FROM order_items WHERE order_id = ? ORDER BY rowid ASC"
  )
    .bind(order.id)
    .all();

  return json({
    status: order.status,
    orderNumber: order.order_number,
    subtotalCents: order.subtotal_cents,
    currency: order.currency,
    items: (items.results || []).map((i) => ({ name: i.name, qty: i.qty, unitPriceCents: i.unit_price_cents })),
  });
}

async function handleWebhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    return json({ error: "webhook_not_configured" }, 503);
  }
  const payload = await request.text();
  const signature = request.headers.get("Stripe-Signature");
  const valid = await verifyStripeSignature(payload, signature, env.STRIPE_WEBHOOK_SECRET);
  if (!valid) return json({ error: "invalid_signature" }, 400);

  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }

  const session = event && event.data && event.data.object;
  const orderId = session && session.metadata && session.metadata.order_id;
  const sessionId = session && session.id;

  if (event.type === "checkout.session.completed" && session && session.payment_status === "paid") {
    let id = orderId;
    if (!id && sessionId) {
      const row = await env.DB.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").bind(sessionId).first();
      id = row && row.id;
    }
    if (id) {
      const email = (session.customer_details && session.customer_details.email) || null;
      await fulfillOrder(env, id, sessionId, email);
    }
  } else if (event.type === "checkout.session.expired") {
    let id = orderId;
    if (!id && sessionId) {
      const row = await env.DB.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").bind(sessionId).first();
      id = row && row.id;
    }
    if (id) {
      await env.DB.prepare("UPDATE orders SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(id).run();
    }
  }

  return json({ received: true });
}

async function route(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/health") {
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    return json({ ok: true, paymentsConfigured: Boolean(env.STRIPE_SECRET_KEY) });
  }
  if (path === "/api/products") {
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    return handleProducts(env);
  }
  if (path === "/api/checkout") {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
    return handleCheckout(request, env);
  }
  if (path === "/api/orders/status") {
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    return handleOrderStatus(request, env);
  }
  if (path === "/api/stripe/webhook") {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
    return handleWebhook(request, env);
  }
  return json({ error: "not_found", message: "Unknown API route." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      try {
        await ensureDb(env);
        return await route(request, env, url);
      } catch (err) {
        console.error("api_error", (err && err.stack) || String(err));
        return json({ error: "server_error", message: "Something went wrong. Please try again." }, 500);
      }
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    return new Response(response.body, { status: response.status, headers });
  },
};
