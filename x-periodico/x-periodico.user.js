// ==UserScript==
// @name         X modo periódico
// @description  Timeline horizontal con tarjetas, navegación y descarte rápido de posts.
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document_idle
// ==/UserScript==

(() => {
  if (window.__xPeriodico) return;
  window.__xPeriodico = true;

  const STORE_KEY = "xPeriodico:dismissed";
  const MAX_DISMISSED = 500;
  const ACTIVE_CLASS = "x-pf-deck";

  const CSS = `
    html.${ACTIVE_CLASS},
    html.${ACTIVE_CLASS} body {
      overflow: hidden !important;
      height: 100vh !important;
    }
    html.${ACTIVE_CLASS} header[role="banner"],
    html.${ACTIVE_CLASS} [data-testid="sidebarColumn"] {
      display: none !important;
    }
    html.${ACTIVE_CLASS} main,
    html.${ACTIVE_CLASS} main > div,
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] {
      width: 100vw !important;
      max-width: none !important;
    }
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] > div {
      width: 100% !important;
    }
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] > div > div:has([data-testid="tweetTextarea_0"]) {
      display: none !important;
    }
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] > div > div:nth-child(2) {
      display: none !important;
    }
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] nav[role="navigation"],
    html.${ACTIVE_CLASS} [data-testid="primaryColumn"] nav[role="navigation"] > div,
    html.${ACTIVE_CLASS} [data-testid="ScrollSnap-SwipeableList"],
    html.${ACTIVE_CLASS} [data-testid="ScrollSnap-List"],
    html.${ACTIVE_CLASS} [data-testid="ScrollSnap-List"] > [role="presentation"] {
      flex: 0 0 auto !important;
      width: auto !important;
    }
    html.${ACTIVE_CLASS} [data-testid="ScrollSnap-List"] > [role="presentation"] > [role="tab"] {
      width: auto !important;
      min-width: 140px !important;
      padding-left: 22px !important;
      padding-right: 22px !important;
    }
    html.${ACTIVE_CLASS} div:has(> div[data-testid="cellInnerDiv"]) {
      position: fixed !important;
      top: 54px !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      display: flex !important;
      flex-direction: row !important;
      align-items: stretch !important;
      gap: 14px !important;
      padding: 14px 18px 86px !important;
      overflow-x: auto !important;
      overflow-y: hidden !important;
      height: auto !important;
      min-height: 0 !important;
      background: var(--x-pf-deck) !important;
      z-index: 5 !important;
      scroll-snap-type: x mandatory;
      scroll-padding-left: 18px;
    }
    html.${ACTIVE_CLASS} div:has(> div[data-testid="cellInnerDiv"])::-webkit-scrollbar {
      height: 10px;
    }
    html.${ACTIVE_CLASS} div:has(> div[data-testid="cellInnerDiv"])::-webkit-scrollbar-thumb {
      background: var(--x-pf-border);
      border-radius: 999px;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"] {
      position: relative !important;
      transform: none !important;
      flex: 0 0 430px !important;
      width: 430px !important;
      height: 100% !important;
      display: flex !important;
      flex-direction: column !important;
      overflow: hidden !important;
      background: var(--x-pf-card) !important;
      border: 1px solid var(--x-pf-border) !important;
      border-radius: 16px !important;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18) !important;
      scroll-snap-align: start;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"] > div:first-child {
      flex: 1 1 auto !important;
      min-height: 0 !important;
      overflow-y: auto !important;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"]:not(:has([data-testid="tweetText"], [data-testid="tweetPhoto"], video, [data-testid="card.wrapper"])) {
      display: none !important;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"]:has([data-testid="placementTracking"]) {
      display: none !important;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"].x-pf-hidden {
      display: none !important;
    }
    html.${ACTIVE_CLASS} div[data-testid="cellInnerDiv"] article[data-testid="tweet"] {
      width: 100% !important;
      min-width: 0 !important;
    }
    .x-pf-card-foot {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 12px;
      border-top: 1px solid var(--x-pf-border);
      background: var(--x-pf-card);
    }
    .x-pf-dismiss {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      border: 1px solid var(--x-pf-border);
      border-radius: 999px;
      background: transparent;
      color: var(--x-pf-muted);
      font: 600 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
      padding: 8px 12px;
      cursor: pointer;
    }
    .x-pf-dismiss:hover {
      color: #f4212e;
      border-color: rgba(244, 33, 46, 0.45);
      background: rgba(244, 33, 46, 0.08);
    }
    .x-pf-dismiss:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .x-pf-dismiss svg {
      width: 15px;
      height: 15px;
    }
    .x-pf-dismissing {
      opacity: 0;
      transform: scale(0.96);
      transition: opacity 0.2s, transform 0.2s;
    }
    .x-pf-nav {
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      background: color-mix(in srgb, var(--x-pf-card) 86%, transparent);
      border: 1px solid var(--x-pf-border);
      border-radius: 999px;
      z-index: 20;
      backdrop-filter: blur(14px);
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.3);
    }
    .x-pf-nav button {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 0;
      cursor: pointer;
      background: transparent;
      color: var(--x-pf-text);
      font: 24px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    }
    .x-pf-nav button:hover {
      background: rgba(127, 127, 127, 0.18);
    }
    .x-pf-nav span {
      color: var(--x-pf-muted);
      font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
      padding: 0 6px;
      min-width: 46px;
      text-align: center;
    }
  `;

  const EYE_OFF = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="m3 3 18 18"/>
      <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/>
      <path d="M9.9 5.2A10.5 10.5 0 0 1 12 5c5 0 9 4.5 9 7 0 .8-.6 2-1.7 3.2M6.2 6.2C3.8 8 2 10.4 2 12c0 2.5 4 7 10 7 1.5 0 2.8-.3 4-.8"/>
    </svg>
  `;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let deck = null;
  let nav = null;
  let observer = null;
  let refreshTimer = 0;
  let lastHref = location.href;

  function theme() {
    const dark = /color-scheme:\s*dark/i.test(document.documentElement.getAttribute("style") || "");
    return dark
      ? { card: "#16181c", border: "#2f3336", muted: "#71767b", deck: "#000000", text: "#e7e9ea" }
      : { card: "#ffffff", border: "#eff3f4", muted: "#536471", deck: "#f7f9f9", text: "#0f1419" };
  }

  function applyTheme() {
    const t = theme();
    const root = document.documentElement;
    root.style.setProperty("--x-pf-card", t.card);
    root.style.setProperty("--x-pf-border", t.border);
    root.style.setProperty("--x-pf-muted", t.muted);
    root.style.setProperty("--x-pf-deck", t.deck);
    root.style.setProperty("--x-pf-text", t.text);
  }

  function isHome() {
    const path = location.pathname.replace(/\/+$/, "") || "/";
    return (path === "/home" || path === "/") && Boolean(document.querySelector('[data-testid="primaryColumn"]'));
  }

  function findDeck() {
    const cell = document.querySelector('div[data-testid="cellInnerDiv"]');
    return cell ? cell.parentElement : null;
  }

  function visibleCards() {
    if (!deck) return [];
    return [...deck.querySelectorAll('div[data-testid="cellInnerDiv"]')].filter(
      (card) =>
        card.isConnected &&
        !card.classList.contains("x-pf-hidden") &&
        card.offsetWidth > 0,
    );
  }

  function tweetId(card) {
    const link = card.querySelector('a[href*="/status/"]');
    const match = link && link.href.match(/\/status\/(\d+)/);
    return match ? match[1] : "";
  }

  function readDismissed() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw : []);
    } catch {
      return new Set();
    }
  }

  function rememberDismissed(id) {
    if (!id) return;
    try {
      const list = [...readDismissed()].filter((item) => item !== id);
      list.push(id);
      localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-MAX_DISMISSED)));
    } catch {
      /* sin storage: el descarte vive lo que dure la página */
    }
  }

  function ensureNav() {
    if (!nav) {
      nav = document.createElement("div");
      nav.className = "x-pf-nav";
      nav.innerHTML = '<button type="button" aria-label="Post anterior">‹</button><span aria-live="polite">0 / 0</span><button type="button" aria-label="Post siguiente">›</button>';
      nav.querySelectorAll("button")[0].addEventListener("click", () => go(-1));
      nav.querySelectorAll("button")[1].addEventListener("click", () => go(1));
      document.body.appendChild(nav);
    }
    nav.style.display = "flex";
  }

  function currentIndex() {
    const list = visibleCards();
    if (!list.length || !deck) return 0;
    const left = deck.scrollLeft;
    let best = 0;
    let bestDist = Infinity;
    list.forEach((card, index) => {
      const dist = Math.abs(card.offsetLeft - deck.offsetLeft - 18 - left);
      if (dist < bestDist) {
        bestDist = dist;
        best = index;
      }
    });
    return best;
  }

  function updateNav() {
    if (!nav) return;
    const list = visibleCards();
    const counter = nav.querySelector("span");
    if (counter) counter.textContent = list.length ? `${currentIndex() + 1} / ${list.length}` : "0 / 0";
    nav.querySelectorAll("button")[0].disabled = !list.length || currentIndex() <= 0;
    nav.querySelectorAll("button")[1].disabled = !list.length || currentIndex() >= list.length - 1;
  }

  function go(direction) {
    const list = visibleCards();
    if (!list.length || !deck) return;
    const index = Math.min(list.length - 1, Math.max(0, currentIndex() + direction));
    const target = list[index];
    deck.scrollTo({
      left: target.offsetLeft - deck.offsetLeft - 18,
      behavior: "smooth",
    });
    setTimeout(updateNav, 350);
  }

  async function dismiss(card) {
    const button = card.querySelector(".x-pf-dismiss");
    if (!button || button.disabled) return;
    button.disabled = true;
    const id = tweetId(card);
    const caret = card.querySelector('[data-testid="caret"]');

    if (caret) {
      caret.click();
      await sleep(320);
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
        /no me interesa|not interested/i.test(el.innerText || ""),
      );
      if (item) item.click();
      else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }

    rememberDismissed(id);
    card.classList.add("x-pf-dismissing");
    setTimeout(() => {
      card.classList.add("x-pf-hidden");
      updateNav();
    }, 220);
  }

  function addFooter(card) {
    if (card.querySelector(":scope > .x-pf-card-foot")) return;
    if (!card.querySelector('[data-testid="tweetText"], [data-testid="tweetPhoto"], video, [data-testid="card.wrapper"]')) return;
    if (card.querySelector('[data-testid="placementTracking"]')) return;

    const footer = document.createElement("div");
    footer.className = "x-pf-card-foot";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "x-pf-dismiss";
    button.innerHTML = EYE_OFF + "<span>No me interesa</span>";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void dismiss(card);
    });
    footer.appendChild(button);
    card.appendChild(footer);
  }

  function removeFooters() {
    document.querySelectorAll(".x-pf-card-foot").forEach((footer) => footer.remove());
  }

  function refreshCards() {
    if (!deck) return;
    const dismissed = readDismissed();
    for (const card of deck.querySelectorAll('div[data-testid="cellInnerDiv"]')) {
      const id = tweetId(card);
      if (id && dismissed.has(id)) {
        card.classList.add("x-pf-hidden");
        continue;
      }
      addFooter(card);
    }
    updateNav();
  }

  function refresh() {
    applyTheme();
    const active = isHome();
    document.documentElement.classList.toggle(ACTIVE_CLASS, active);

    if (!active) {
      if (nav) nav.style.display = "none";
      removeFooters();
      return;
    }

    const nextDeck = findDeck();
    if (!nextDeck) {
      if (nav) nav.style.display = "none";
      return;
    }
    if (nextDeck !== deck) {
      deck = nextDeck;
      deck.addEventListener("scroll", updateNav, { passive: true });
      if (observer) observer.disconnect();
      observer = new MutationObserver(() => {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(refreshCards, 100);
      });
      observer.observe(deck, { childList: true });
    }

    ensureNav();
    refreshCards();
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 120);
  }

  function onKeyDown(event) {
    if (!document.documentElement.classList.contains(ACTIVE_CLASS)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (target instanceof HTMLElement && target.closest('[role="dialog"]')) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    }
  }

  function boot() {
    if (!document.body) {
      setTimeout(boot, 50);
      return;
    }
    const style = document.createElement("style");
    style.id = "x-periodico-style";
    style.textContent = CSS;
    document.documentElement.appendChild(style);

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("popstate", scheduleRefresh);
    setInterval(() => {
      const hrefChanged = location.href !== lastHref;
      const deckChanged = findDeck() !== deck;
      if (hrefChanged || deckChanged) {
        lastHref = location.href;
        scheduleRefresh();
      }
    }, 600);
    refresh();
  }

  boot();
})();
