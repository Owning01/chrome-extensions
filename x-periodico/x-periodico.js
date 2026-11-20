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
