/* Content script: maneja el chat de Gemini/Flow.
   Regla de diseño: durante la generación NO se escanea el DOM completo.
   El estado se consulta con POLL (liviano); las imágenes se buscan solo al capturar. */
(() => {
  "use strict";
  if (window.__gembridge) return;
  window.__gembridge = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  };

  function labelOf(el) {
    if (!el) return "";
    return [
      el.getAttribute("aria-label"),
      el.getAttribute("data-test-id"),
      el.getAttribute("title"),
      el.getAttribute("placeholder"),
      el.getAttribute("mattooltip"),
      el.className && typeof el.className === "string" ? el.className : "",
    ].filter(Boolean).join(" ").toLowerCase();
  }

  // --- Composer: caja de texto del chat ---
  function findComposer() {
    const cands = [
      ...document.querySelectorAll('rich-textarea div[contenteditable="true"]'),
      ...document.querySelectorAll('div[contenteditable="true"][role="textbox"]'),
      ...document.querySelectorAll('textarea[placeholder]'),
      ...document.querySelectorAll('[contenteditable="true"]'),
    ];
    for (const el of cands) {
      if (!isVisible(el)) continue;
      const l = labelOf(el);
      if (/search|buscar|filter/.test(l) && !/prompt|ask|message|mensaje|pregunt/i.test(l)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 12) continue;
      if (r.top < window.innerHeight * 0.4) continue; // el composer vive abajo
      return el;
    }
    return null;
  }

  // --- Botón enviar ---
  function findSendButton() {
    for (const b of document.querySelectorAll("button, [role='button']")) {
      if (!isVisible(b)) continue;
      if (/send|enviar|submit|mandar/.test(labelOf(b))) return b;
    }
    // Respaldo: el último botón habilitado cerca del composer
    let node = findComposer();
    for (let i = 0; i < 6 && node; i++) {
      node = node.parentElement;
      if (!node) break;
      const btns = [...node.querySelectorAll("button")].filter((x) => isVisible(x) && !x.disabled);
      if (btns.length) return btns[btns.length - 1];
    }
    return null;
  }

  // --- Botón de detener: solo mira este botón, no recorre el DOM ---
  function stopButton() {
    const b = document.querySelector(
      'button[aria-label*="Stop" i], button[aria-label*="Detener" i], button[aria-label*="Cancelar" i], button[aria-label*="Cancel" i]'
    );
    return isVisible(b) ? b : null;
  }

  function generating() {
    return !!stopButton();
  }

  // Escribe todo de una. Rápido, pero deja señales de automatización.
  function writePromptDirect(text) {
    const box = findComposer();
    if (!box) return { ok: false, error: "no encontré la caja de texto" };
    box.focus();
    if (box.tagName === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(box, text); else box.value = text;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, mode: "valor" };
    }
    clearBox(box);
    let ok = false;
    try { ok = document.execCommand("insertText", false, text); } catch { ok = false; }
    if (!ok || !(box.textContent || "").trim()) return writePromptFallback(box, text);
    return { ok: true, mode: "directo" };
  }

  function clearBox(box) {
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(box);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand("delete", false, null);
    } catch { box.textContent = ""; }
  }

  // Respaldo: eventos sintéticos. Funciona, pero son eventos no confiables.
  function writePromptFallback(box, text) {
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch {
      box.textContent = text;
      box.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    }
    return { ok: true, mode: "respaldo" };
  }

  // Escribe por tramos con pausas irregulares: se parece a una persona tipeando.
  // execCommand genera eventos confiables (isTrusted), a diferencia del paste sintético.
  async function typePrompt(text) {
    const box = findComposer();
    if (!box) return { ok: false, error: "no encontré la caja de texto" };
    if (box.tagName === "TEXTAREA") return writePromptDirect(text);
    box.focus();
    clearBox(box);

    let written = 0;
    while (written < text.length) {
      const size = 2 + Math.floor(Math.random() * 4); // tramos de 2 a 5 caracteres
      const chunk = text.slice(written, written + size);
      let ok = false;
      try { ok = document.execCommand("insertText", false, chunk); } catch { ok = false; }
      if (!ok) break;
      written += chunk.length;
      await sleep(30 + Math.random() * 110);
    }
    if (!(box.textContent || "").trim()) return writePromptDirect(text); // el editor no aceptó el tipeo
    if (written < text.length) {
      try { document.execCommand("insertText", false, text.slice(written)); } catch { /* se intenta igual */ }
    }
    return { ok: true, mode: "tipeo" };
  }

  async function sendPrompt(text, human = true) {
    if (!text) return { ok: false, error: "prompt vacío" };
    const w = human ? await typePrompt(text) : writePromptDirect(text);
    if (!w.ok) return w;
    await sleep(250 + Math.random() * 600);
    const btn = findSendButton();
    if (!btn) return { ok: false, error: "no encontré el botón enviar" };
    btn.click();
    await sleep(200);
    if (generating()) return { ok: true, mode: w.mode };
    const box = findComposer();
    if (box && !(box.textContent || "").trim()) return { ok: true, mode: w.mode };
    return { ok: false, error: "el envío no se registró" };
  }

  // --- Texto de la última respuesta ---
  function lastText() {
    const chunks = document.querySelectorAll(
      "message-content, .model-response-text, [data-test-id='model-response'], .markdown"
    );
    if (!chunks.length) return "";
    return (chunks[chunks.length - 1].innerText || "").trim().slice(0, 2000);
  }

  // Sondeo liviano para el fondo: no toca imágenes ni recorre todo el DOM.
  function poll() {
    return { ok: true, generating: generating(), text: lastText() };
  }

  // --- Imágenes generadas ---
  function collectImages(max) {
    const out = [];
    const push = (url, w, h, kind) => {
      if (!url || out.length >= max || out.some((o) => o.url === url)) return;
      out.push({ url, w, h, kind });
    };
    document.querySelectorAll("img").forEach((img) => {
      const src = img.currentSrc || img.src;
      if (!src || !/^(blob:|data:|https?:)/.test(src)) return;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w && h && (w < 96 || h < 96)) return; // avatares e íconos
      if (/avatar|profile|icon|logo/.test(labelOf(img))) return;
      const isGen = /blob:|googleusercontent|lh3\.google/.test(src);
      if (!isGen && !(w >= 256 && h >= 256)) return;
      push(src, w, h, /blob:/.test(src) ? "blob" : "url");
    });
    if (out.length < max) {
      document.querySelectorAll("canvas").forEach((c) => {
        if (out.length >= max || !isVisible(c) || c.width < 256 || c.height < 256) return;
        try {
          out.push({ url: c.toDataURL("image/png"), w: c.width, h: c.height, kind: "canvas" });
        } catch { /* canvas contaminado */ }
      });
    }
    return out;
  }

  function countImages() {
    let n = 0;
    document.querySelectorAll("img").forEach((i) => {
      const w = i.naturalWidth || 0, h = i.naturalHeight || 0;
      if (w >= 96 && h >= 96) n++;
    });
    return n;
  }

  async function toDataUrl(url) {
    if (url.startsWith("data:")) return url;
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error("no pude leer el blob"));
      fr.readAsDataURL(blob);
    });
  }

  async function captureImages(max = 4) {
    const found = collectImages(max);
    if (!found.length) return { ok: false, error: "no encontré imágenes generadas en la página", images: [] };
    const images = [];
    for (const f of found.slice(0, max)) {
      try {
        const dataUrl = f.kind === "canvas" ? f.url : await toDataUrl(f.url);
        const m = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
        if (!m) continue;
        images.push({ mime: m[1], base64: m[2], w: f.w, h: f.h, bytes: Math.floor(m[2].length * 0.75) });
      } catch (e) {
        images.push({ error: String((e && e.message) || e), url: f.url.slice(0, 120), w: f.w, h: f.h });
      }
    }
    if (!images.length) return { ok: false, error: "no pude leer ninguna imagen", images: [] };
    return { ok: true, images };
  }

  async function attachImages(images) {
    const box = findComposer();
    if (!box) return { ok: false, error: "no encontré la caja de texto" };
    try {
      const dt = new DataTransfer();
      for (const im of images.slice(0, 4)) {
        const bin = atob(im.base64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        const name = im.name || ("imagen_" + Date.now() + "." + (im.mime || "image/png").split("/")[1]);
        dt.items.add(new File([arr], name, { type: im.mime || "image/png" }));
      }
      box.focus();
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  function getState() {
    const box = findComposer();
    const btn = findSendButton();
    return {
      ok: true,
      state: {
        url: location.href,
        ready: !!(box && btn),
        hasComposer: !!box,
        hasSend: !!btn,
        generating: generating(),
        images: countImages(),
        detail: box ? (btn ? "" : "sin botón enviar") : "sin caja de texto",
      },
    };
  }

  // Radiografía del DOM: sirve para ajustar selectores cuando Google cambia el chat.
  function dumpDom() {
    const info = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        cls: (typeof el.className === "string" ? el.className : "").slice(0, 90),
        id: el.id || "",
        role: el.getAttribute("role") || "",
        aria: el.getAttribute("aria-label") || "",
        title: el.getAttribute("title") || "",
        ph: el.getAttribute("placeholder") || "",
        testid: el.getAttribute("data-test-id") || "",
        disabled: el.disabled === true,
        text: (el.innerText || el.textContent || "").trim().slice(0, 40),
        box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      };
    };
    const editables = [...document.querySelectorAll('[contenteditable="true"], textarea')].slice(0, 8).map(info);
    const bottomButtons = [...document.querySelectorAll("button, [role='button']")]
      .filter((b) => isVisible(b) && b.getBoundingClientRect().top > window.innerHeight * 0.5)
      .slice(0, 14)
      .map(info);
    const respSelectors = [
      "message-content", ".model-response-text", "[data-test-id='model-response']",
      ".markdown", "model-response", ".response-container", "[class*='response']",
    ];
    const respCounts = {};
    respSelectors.forEach((s) => {
      try { respCounts[s] = document.querySelectorAll(s).length; } catch { respCounts[s] = -1; }
    });
    const imgs = [...document.querySelectorAll("img")]
      .map((i) => ({
        src: (i.currentSrc || i.src || "").slice(0, 80),
        w: i.naturalWidth, h: i.naturalHeight,
        aria: i.getAttribute("aria-label") || "",
      }))
      .filter((i) => i.w > 96 || /blob|googleusercontent/.test(i.src))
      .slice(0, 25);
    return {
      ok: true,
      dump: {
        url: location.href,
        title: document.title,
        viewport: [window.innerWidth, window.innerHeight],
        composer: info(findComposer()),
        sendBtn: info(findSendButton()),
        stopBtn: info(stopButton()),
        editables,
        bottomButtons,
        respCounts,
        lastTextSample: lastText().slice(0, 200),
        imgs,
        visibleTextTail: (document.body.innerText || "").slice(-300),
      },
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      switch (msg?.kind) {
        case "PING": sendResponse({ ok: true, at: Date.now() }); break;
        case "GET_STATE": sendResponse(getState()); break;
        case "DUMP_DOM": sendResponse(dumpDom()); break;
        case "SEND": sendResponse(await sendPrompt(msg.prompt || "", msg.human !== false)); break;
        case "POLL": sendResponse(poll()); break;
        case "CAPTURE_IMAGES": sendResponse(await captureImages(msg.max || 4)); break;
        case "ATTACH_IMAGES": sendResponse(await attachImages(msg.images || [])); break;
        default: sendResponse({ ok: false, error: "comando desconocido" });
      }
    })();
    return true; // respuesta asíncrona
  });
})();
