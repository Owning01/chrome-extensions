const DEFAULT_BLOCKED = ["pelispedia.mov"];
const listEl = document.getElementById("list");
const inputEl = document.getElementById("input");
const countEl = document.getElementById("count");
const autoNextEl = document.getElementById("autoNext");
const autoNextSelectorEl = document.getElementById("autoNextSelector");
const autoNextCountEl = document.getElementById("autonextCount");

const normalize = (s) =>
  (s || "").toLowerCase().trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];

async function load() {
  const { blocked = DEFAULT_BLOCKED, autoNext = true, autoNextSelector = "" } =
    await chrome.storage.sync.get(["blocked", "autoNext", "autoNextSelector"]);
  const { count = 0, autonextCount = 0 } = await chrome.storage.local.get(["count", "autonextCount"]);
  countEl.textContent = `Popups bloqueados: ${count}`;
  autoNextEl.checked = autoNext !== false;
  autoNextSelectorEl.value = autoNextSelector || "";
  autoNextCountEl.textContent = `Capítulos avanzados solos: ${autonextCount}`;
  listEl.innerHTML = "";
  blocked.forEach((site) => {
    const li = document.createElement("li");
    li.textContent = site;
    const btn = document.createElement("button");
    btn.textContent = "✕";
    btn.title = "Quitar";
    btn.onclick = async () => {
      const next = blocked.filter((s) => s !== site);
      await chrome.storage.sync.set({ blocked: next });
      load();
    };
    li.appendChild(btn);
    listEl.appendChild(li);
  });
}

document.getElementById("add").onclick = async () => {
  const v = normalize(inputEl.value);
  if (!v) return;
  const { blocked = DEFAULT_BLOCKED } = await chrome.storage.sync.get("blocked");
  if (!blocked.includes(v)) {
    await chrome.storage.sync.set({ blocked: [...blocked, v] });
  }
  inputEl.value = "";
  load();
};

// Permite agregar con Enter y precarga el sitio actual
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("add").click();
});

// --- Auto-avance de capítulo -----------------------------------------------------
// El toggle y el selector viven en storage.sync para que el content script los lea sin
// necesidad de recargar la extensión.
autoNextEl.addEventListener("change", async () => {
  await chrome.storage.sync.set({ autoNext: autoNextEl.checked });
});

let selectorTimer = null;
autoNextSelectorEl.addEventListener("input", () => {
  clearTimeout(selectorTimer);
  selectorTimer = setTimeout(async () => {
    await chrome.storage.sync.set({ autoNextSelector: autoNextSelectorEl.value.trim() });
  }, 400);
});

// Atajo para probar el selector sin esperar a que termine un capítulo: el popup no puede
// navegar la pestaña activa, pero sí verificar que el selector encuentra algo.
autoNextSelectorEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const sel = autoNextSelectorEl.value.trim();
  if (!sel) return;
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab?.id) return;
    chrome.tabs.sendMessage(tab.id, { type: "BP_TEST_SELECTOR", selector: sel }, (response) => {
      void chrome.runtime.lastError;
      autoNextCountEl.textContent = response?.ok
        ? `Selector: ${response.count} coincidencia(s)${response.usable ? "" : " (no es un capitulo valido)"}`
        : `Selector: ${response?.error || "sin respuesta (no estas en un sitio de la lista)"}`;
    });
  });
});

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  try {
    const host = new URL(tabs[0].url).hostname.replace(/^www\./, "");
    if (inputEl && !inputEl.value) inputEl.placeholder = `ej: ${host}`;
  } catch {}
});

load();
