(() => {
  "use strict";

  const root = document.documentElement;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ------------------------------------------------------------------ */
  /* Page motion: scroll progress, nav, parallax, hero tilt, reveals     */
  /* ------------------------------------------------------------------ */

  const nav = document.getElementById("nav");
  const hero = document.getElementById("hero");
  const stage = document.getElementById("heroStage");
  const layers = Array.from(document.querySelectorAll("[data-speed]"));

  function update() {
    const vh = window.innerHeight;
    const sy = window.scrollY;
    const doc = root.scrollHeight - vh;
    root.style.setProperty("--sp", doc > 0 ? clamp(sy / doc, 0, 1).toFixed(4) : "0");
    nav.classList.toggle("scrolled", sy > 24);

    if (!hero) return;
    const hp = clamp(sy / (hero.offsetHeight || vh), 0, 1);
    hero.style.setProperty("--hp", hp.toFixed(4));

    if (reduce) return;

    for (const el of layers) {
      const speed = parseFloat(el.dataset.speed) || 0;
      let y;
      if (el.dataset.self !== undefined) {
        // Measure the parent box so the element's own translate does not feed back.
        const base = el.parentElement.getBoundingClientRect();
        const limit = base.height * 0.06;
        y = clamp((base.top + base.height / 2 - vh / 2) * speed, -limit, limit);
      } else {
        const sec = el.closest("section").getBoundingClientRect();
        y = (sec.top + sec.height / 2 - vh / 2) * speed;
      }
      el.style.setProperty("--py", y.toFixed(1) + "px");
    }
  }

  let ticking = false;
  const requestUpdate = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      update();
      ticking = false;
    });
  };

  window.addEventListener("scroll", requestUpdate, { passive: true });
  window.addEventListener("resize", requestUpdate);
  window.addEventListener("load", requestUpdate);
  update();

  if (!reduce && stage && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    hero.addEventListener("pointermove", (e) => {
      const r = hero.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      stage.style.setProperty("--ry", (x * 7).toFixed(2) + "deg");
      stage.style.setProperty("--rx", (-y * 5).toFixed(2) + "deg");
    });
    hero.addEventListener("pointerleave", () => {
      stage.style.setProperty("--ry", "0deg");
      stage.style.setProperty("--rx", "0deg");
    });
  }

  // Reveal elements when they scroll into view
  const items = Array.from(document.querySelectorAll("[data-reveal]"));
  if (reduce || !("IntersectionObserver" in window)) {
    items.forEach((el) => el.classList.add("is-in"));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );
    items.forEach((el) => io.observe(el));
  }

  /* ------------------------------------------------------------------ */
  /* Mobile menu                                                         */
  /* ------------------------------------------------------------------ */

  const menuBtn = document.getElementById("menuBtn");
  const mobileMenu = document.getElementById("mobileMenu");

  function setMenu(open) {
    if (!menuBtn || !mobileMenu) return;
    mobileMenu.hidden = !open;
    menuBtn.setAttribute("aria-expanded", String(open));
    menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    document.body.classList.toggle("menu-open", open);
  }

  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener("click", () => setMenu(mobileMenu.hidden));
    mobileMenu.addEventListener("click", (e) => {
      if (e.target.closest("a")) setMenu(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !mobileMenu.hidden) {
        setMenu(false);
        menuBtn.focus({ preventScroll: true });
      }
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 1080 && !mobileMenu.hidden) setMenu(false);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Shop: products, cart, checkout                                      */
  /* ------------------------------------------------------------------ */

  const CART_KEY = "honeyLabCart";
  const MAX_QTY = 10;

  const productGrid = document.getElementById("productGrid");
  const cartBtn = document.getElementById("cartBtn");
  const cartCount = document.getElementById("cartCount");
  const cartDrawer = document.getElementById("cartDrawer");
  const cartOverlay = document.getElementById("cartOverlay");
  const cartClose = document.getElementById("cartClose");
  const cartList = document.getElementById("cartList");
  const cartEmpty = document.getElementById("cartEmpty");
  const cartSubtotal = document.getElementById("cartSubtotal");
  const checkoutBtn = document.getElementById("checkoutBtn");
  const cartFoot = document.getElementById("cartFoot");
  const cartNote = document.getElementById("cartNote");
  const banner = document.getElementById("orderBanner");
  const bannerText = document.getElementById("orderBannerText");
  const bannerClose = document.getElementById("orderBannerClose");

  const money = (cents) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);

  let products = [];
  let byId = new Map();
  let cart = loadCart();
  let lastFocus = null;
  let overlayTimer = 0;
  let checkoutBusy = false;

  function loadCart() {
    try {
      const raw = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((i) => i && typeof i.id === "string" && Number.isInteger(i.qty) && i.qty > 0)
        .map((i) => ({ id: i.id, qty: Math.min(i.qty, MAX_QTY) }));
    } catch {
      return [];
    }
  }

  function saveCart() {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      /* private mode: cart still works for this page view */
    }
  }

  function maxFor(id) {
    const p = byId.get(id);
    if (!p) return MAX_QTY;
    return Math.min(MAX_QTY, Math.max(0, p.stock));
  }

  function cartQty() {
    return cart.reduce((n, i) => n + i.qty, 0);
  }

  function cartSubtotalCents() {
    return cart.reduce((sum, i) => {
      const p = byId.get(i.id);
      return sum + (p ? p.priceCents * i.qty : 0);
    }, 0);
  }

  function validCart() {
    // Drop items that no longer exist or are out of stock.
    const next = cart.filter((i) => byId.has(i.id) && byId.get(i.id).stock > 0);
    if (next.length !== cart.length) {
      cart = next;
      saveCart();
    }
    cart.forEach((i) => {
      i.qty = Math.min(i.qty, maxFor(i.id));
    });
  }

  function setNote(text, ok) {
    if (!cartNote) return;
    cartNote.textContent = text || "";
    cartNote.classList.toggle("ok", Boolean(ok));
  }

  function updateBadge() {
    if (!cartBtn || !cartCount) return;
    const n = cartQty();
    cartCount.textContent = String(n);
    cartCount.hidden = n === 0;
    cartBtn.setAttribute("aria-label", n === 0 ? "Open cart" : `Open cart, ${n} ${n === 1 ? "item" : "items"}`);
  }

  function renderProducts() {
    if (!productGrid) return;
    const limit = parseInt(productGrid.dataset.limit || "0", 10);
    const shown = limit > 0 ? products.slice(0, limit) : products;

    productGrid.textContent = "";
    shown.forEach((p, idx) => {
      const card = document.createElement("article");
      card.className = "product-card";
      card.style.setProperty("--d", `${0.05 + idx * 0.08}s`);
      const soldOut = p.stock <= 0;
      if (soldOut) card.classList.add("is-soldout");

      const swatch = document.createElement("div");
      swatch.className = `product-swatch swatch-${p.swatch}`;
      swatch.setAttribute("aria-hidden", "true");
      const img = document.createElement("img");
      img.src = p.image;
      img.alt = "";
      img.width = p.swatch === 3 ? 592 : 880;
      img.height = p.swatch === 3 ? 721 : 1141;
      img.loading = "lazy";
      swatch.appendChild(img);

      const info = document.createElement("div");
      info.className = "product-info";
      const tag = document.createElement("p");
      tag.className = "product-tag";
      tag.textContent = soldOut ? "Sold out" : p.tag;
      const h3 = document.createElement("h3");
      h3.textContent = p.name;
      const note = document.createElement("p");
      note.className = "product-note";
      note.textContent = p.note;
      const buy = document.createElement("div");
      buy.className = "product-buy";
      const price = document.createElement("span");
      price.className = "price";
      price.textContent = money(p.priceCents);
      buy.appendChild(price);

      if (soldOut) {
        const out = document.createElement("span");
        out.className = "soldout-label";
        out.textContent = "Sold out";
        buy.appendChild(out);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "text-link link-btn";
        btn.dataset.add = p.id;
        btn.setAttribute("aria-label", `Add ${p.name} to cart`);
        btn.textContent = "Add to cart ";
        btn.insertAdjacentHTML(
          "beforeend",
          '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10h13M11 5l5 5-5 5" /></svg>'
        );
        buy.appendChild(btn);
      }

      info.append(tag, h3, note, buy);
      card.append(swatch, info);
      productGrid.appendChild(card);
      requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add("is-in")));
    });
  }

  function renderCart() {
    if (!cartList) return;
    validCart();
    cartList.textContent = "";
    cartEmpty.hidden = cart.length > 0;
    cartList.hidden = cart.length === 0;

    for (const item of cart) {
      const p = byId.get(item.id);
      if (!p) continue;
      const li = document.createElement("li");
      li.className = "cart-item";

      const thumb = document.createElement("img");
      thumb.className = "cart-thumb";
      thumb.src = p.image;
      thumb.alt = "";
      thumb.width = 64;
      thumb.height = 64;

      const main = document.createElement("div");
      main.className = "cart-item-main";

      const top = document.createElement("div");
      top.className = "cart-item-top";
      const name = document.createElement("strong");
      name.textContent = p.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "cart-remove";
      remove.dataset.action = "remove";
      remove.dataset.id = p.id;
      remove.setAttribute("aria-label", `Remove ${p.name} from cart`);
      remove.textContent = "×";
      top.append(name, remove);

      const unit = document.createElement("span");
      unit.className = "cart-unit";
      unit.textContent = `${money(p.priceCents)} each`;

      const bottom = document.createElement("div");
      bottom.className = "cart-item-bottom";

      const qty = document.createElement("div");
      qty.className = "qty";
      const dec = document.createElement("button");
      dec.type = "button";
      dec.dataset.action = "dec";
      dec.dataset.id = p.id;
      dec.setAttribute("aria-label", `One less ${p.name}`);
      dec.textContent = "−";
      const count = document.createElement("span");
      count.textContent = String(item.qty);
      count.setAttribute("aria-hidden", "true");
      const countSr = document.createElement("span");
      countSr.className = "sr-only";
      countSr.textContent = `${item.qty} in cart`;
      const inc = document.createElement("button");
      inc.type = "button";
      inc.dataset.action = "inc";
      inc.dataset.id = p.id;
      inc.setAttribute("aria-label", `One more ${p.name}`);
      inc.textContent = "+";
      inc.disabled = item.qty >= maxFor(p.id);
      qty.append(dec, count, countSr, inc);

      const line = document.createElement("span");
      line.className = "cart-line";
      line.textContent = money(p.priceCents * item.qty);

      bottom.append(qty, line);
      main.append(top, unit, bottom);
      li.append(thumb, main);
      cartList.appendChild(li);
    }

    const empty = cart.length === 0;
    cartSubtotal.textContent = money(cartSubtotalCents());
    checkoutBtn.disabled = empty || checkoutBusy;
    if (cartFoot) cartFoot.classList.toggle("is-empty", empty);
    updateBadge();
  }

  function openCart() {
    if (!cartDrawer || !cartOverlay) return;
    window.clearTimeout(overlayTimer);
    lastFocus = document.activeElement;
    cartOverlay.hidden = false;
    cartDrawer.classList.add("open");
    cartDrawer.setAttribute("aria-hidden", "false");
    document.body.classList.add("cart-open");
    requestAnimationFrame(() => cartOverlay.classList.add("show"));
    if (cartClose) cartClose.focus({ preventScroll: true });
  }

  function closeCart() {
    if (!cartDrawer || !cartOverlay) return;
    cartOverlay.classList.remove("show");
    cartDrawer.classList.remove("open");
    cartDrawer.setAttribute("aria-hidden", "true");
    document.body.classList.remove("cart-open");
    window.clearTimeout(overlayTimer);
    overlayTimer = window.setTimeout(() => {
      cartOverlay.hidden = true;
    }, reduce ? 0 : 320);
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }

  function addToCart(id) {
    const p = byId.get(id);
    if (!p || p.stock <= 0) return;
    const limit = maxFor(id);
    const found = cart.find((i) => i.id === id);
    if (found) {
      if (found.qty >= limit) {
        openCart();
        setNote(`You can add up to ${limit} of ${p.name}.`, false);
        return;
      }
      found.qty += 1;
    } else {
      cart.push({ id, qty: 1 });
    }
    saveCart();
    setNote("");
    renderCart();
    openCart();
  }

  function changeQty(id, delta) {
    const found = cart.find((i) => i.id === id);
    if (!found) return;
    const next = clamp(found.qty + delta, 0, Math.max(1, maxFor(id)));
    if (next <= 0) {
      cart = cart.filter((i) => i.id !== id);
    } else if (delta > 0 && found.qty >= maxFor(id)) {
      setNote(`Only ${maxFor(id)} of this item can be added.`, false);
      return;
    } else {
      found.qty = next;
    }
    setNote("");
    saveCart();
    renderCart();
  }

  if (productGrid) {
    productGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-add]");
      if (btn) addToCart(btn.dataset.add);
    });
  }
  if (cartList) {
    cartList.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === "inc") changeQty(id, 1);
      else if (action === "dec") changeQty(id, -1);
      else if (action === "remove") {
        cart = cart.filter((i) => i.id !== id);
        setNote("");
        saveCart();
        renderCart();
      }
    });
  }

  if (cartBtn) cartBtn.addEventListener("click", openCart);
  if (cartClose) cartClose.addEventListener("click", closeCart);
  if (cartOverlay) cartOverlay.addEventListener("click", closeCart);
  document.addEventListener("keydown", (e) => {
    if (!cartDrawer || !cartDrawer.classList.contains("open")) return;
    if (e.key === "Escape") {
      closeCart();
      return;
    }
    // Keep keyboard focus inside the open cart dialog.
    if (e.key === "Tab") {
      const focusable = Array.from(
        cartDrawer.querySelectorAll('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || !cartDrawer.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !cartDrawer.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  if (checkoutBtn) {
    checkoutBtn.addEventListener("click", async () => {
      if (checkoutBusy || cart.length === 0) return;
      checkoutBusy = true;
      setNote("");
      const label = checkoutBtn.firstChild;
      const oldLabel = label.textContent;
      label.textContent = "Starting secure checkout… ";
      checkoutBtn.disabled = true;
      try {
        const res = await fetch("/api/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: cart.map((i) => ({ id: i.id, qty: i.qty })) }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.url) {
          window.location.href = data.url;
          return;
        }
        setNote(data.message || "We could not start payment. Please try again.", false);
      } catch {
        setNote("We could not reach the shop. Please check your connection and try again.", false);
      }
      checkoutBusy = false;
      label.textContent = oldLabel;
      renderCart();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Order banner + return from Stripe                                   */
  /* ------------------------------------------------------------------ */

  function showBanner(text, kind) {
    if (!banner || !bannerText) return;
    bannerText.textContent = text;
    banner.className = `order-banner${kind ? ` ${kind}` : ""}`;
    banner.hidden = false;
  }

  if (bannerClose) {
    bannerClose.addEventListener("click", () => {
      if (banner) banner.hidden = true;
    });
  }

  async function fetchOrderStatus(sessionId) {
    const res = await fetch(`/api/orders/status?session_id=${encodeURIComponent(sessionId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "status_failed");
    return data;
  }

  async function handleOrderReturn() {
    if (!banner) return;
    const params = new URLSearchParams(window.location.search);
    const state = params.get("order");
    if (!state) return;

    const sessionId = params.get("session_id") || "";
    // Clean the address bar so a refresh does not repeat the confirmation.
    try {
      window.history.replaceState(null, "", `${window.location.pathname}#honey`);
    } catch {
      /* ignore */
    }

    if (state === "cancelled") {
      showBanner("Payment cancelled. Your cart is saved, so you can try again when you are ready.", "info");
      if (cart.length > 0) openCart();
      return;
    }

    if (state !== "success") return;

    if (!/^cs_[A-Za-z0-9_]{8,255}$/.test(sessionId)) {
      showBanner("We could not find that order reference. Please contact hello@honeylab.example if you paid.", "error");
      return;
    }

    showBanner("Confirming your payment…", "info");

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const data = await fetchOrderStatus(sessionId);
        if (data.status === "paid") {
          cart = [];
          saveCart();
          renderCart();
          setNote("");
          showBanner(
            `Payment received. Order ${data.orderNumber} is confirmed (${money(data.subtotalCents)}). A receipt is on its way by email. Thank you!`,
            "success"
          );
          return;
        }
        if (data.status === "expired" || data.status === "failed" || data.status === "cancelled") {
          showBanner("That checkout did not complete and no money was taken. Your cart is still here if you want to try again.", "error");
          return;
        }
        // Still pending: wait a moment and ask again.
        await new Promise((resolve) => window.setTimeout(resolve, 2500));
      } catch {
        if (attempt === 2) {
          showBanner("We could not confirm your payment right now. If money left your account, contact hello@honeylab.example with your receipt.", "error");
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
      }
    }

    showBanner("Your payment is still processing. We will email you as soon as it is confirmed.", "info");
  }

  /* ------------------------------------------------------------------ */
  /* Contact form (opens the visitor's email app)                        */
  /* ------------------------------------------------------------------ */

  const contactForm = document.getElementById("contactForm");
  if (contactForm) {
    const formNote = document.getElementById("formNote");
    contactForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!contactForm.checkValidity()) {
        contactForm.reportValidity();
        return;
      }
      const data = new FormData(contactForm);
      const name = String(data.get("name") || "").trim();
      const email = String(data.get("email") || "").trim();
      const subject = String(data.get("subject") || "Hello from the website");
      const message = String(data.get("message") || "").trim();
      const body = `Name: ${name}\nEmail: ${email}\n\n${message}`;
      const mailto = `mailto:hello@honeylab.example?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      if (formNote) {
        formNote.textContent = "Opening your email app with your message ready to send. If nothing opens, write to hello@honeylab.example.";
        formNote.className = "form-note ok";
      }
      window.location.href = mailto;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async function boot() {
    updateBadge();
    if (!cartBtn && !productGrid) return;
    try {
      const res = await fetch("/api/products", { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("products_failed");
      const data = await res.json();
      products = Array.isArray(data.products) ? data.products : [];
      byId = new Map(products.map((p) => [p.id, p]));
      if (productGrid) {
        if (products.length === 0) {
          productGrid.innerHTML = '<p class="product-error">No honey is for sale right now. Please check back soon.</p>';
        } else {
          renderProducts();
        }
      }
      renderCart();
    } catch {
      if (productGrid) {
        productGrid.innerHTML =
          '<p class="product-error">We could not load the shop right now. Please refresh the page to try again.</p>';
      }
    }
    handleOrderReturn();
  }

  boot();
})();
