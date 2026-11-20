// Página de opciones: lista de sitios, pausas, auto-avance e historial completo.
const el = (id) => document.getElementById(id);

const PAUSE_MS = 5 * 60 * 1000;

async function renderDomains(blocked, state) {
  const listEl = el("list");
  listEl.innerHTML = "";
  const covered = state.covered || {};
  const active = state.activeSites || {};

  if (!blocked.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No hay sitios bloqueados.";
    listEl.appendChild(li);
    return;
  }

  for (const site of blocked) {
    const li = document.createElement("li");

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = site;
    li.appendChild(name);

    const granted = !!covered[site];
    const vivo = granted && !!active[site];
    const tag = document.createElement("span");
    tag.className = granted ? (vivo ? "tag ok" : "tag warn") : "tag warn";
    tag.textContent = !granted ? "sin permiso" : vivo ? "activo" : "recargá la pestaña";
    if (vivo && active[site]) {
      tag.title = `Última vez activo: ${new Date(active[site]).toLocaleString()}`;
    }
    li.appendChild(tag);

    if (!granted) {
      const grant = document.createElement("button");
      grant.className = "ghost";
      grant.textContent = "Activar";
      grant.onclick = () => grantPermission(site);
      li.appendChild(grant);
    }

    const remove = document.createElement("button");
    remove.className = "icon";
    remove.textContent = "✕";
    remove.title = "Quitar";
    remove.onclick = () => removeSite(site);
    li.appendChild(remove);

    listEl.appendChild(li);
  }
}

async function renderPauses(pauses) {
  const listEl = el("pauses");
  listEl.innerHTML = "";
  const now = Date.now();
  const active = Object.entries(pauses).filter(([, until]) => Number(until) > now);

  if (!active.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Ningún sitio está en pausa.";
    listEl.appendChild(li);
    return;
  }

  for (const [site, until] of active) {
    const li = document.createElement("li");

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = site;
    li.appendChild(name);

    const tag = document.createElement("span");
    tag.className = "tag";
    const minutes = Math.max(1, Math.ceil((Number(until) - now) / 60000));
    tag.textContent = `${minutes} min`;
    li.appendChild(tag);

    const resume = document.createElement("button");
    resume.className = "ghost";
    resume.textContent = "Reanudar";
    resume.onclick = async () => {
      const pauses = await BP.getPauses();
      delete pauses[site];
      await chrome.storage.local.set({ pauses });
      await render();
    };
    li.appendChild(resume);

    listEl.appendChild(li);
  }
}

async function renderHistory(history) {
  const listEl = el("history");
  listEl.innerHTML = "";
  if (!history.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Todavía no se bloqueó nada.";
    listEl.appendChild(li);
    return;
  }
  for (const item of history) {
    const li = document.createElement("li");
    const when = document.createElement("span");
    when.className = "when";
    when.textContent = BP.formatTime(item.t);
    const what = document.createElement("span");
    what.className = "what";
    what.textContent = item.kind === "tab" ? "pestaña cerrada" : "click bloqueado";
    what.title = item.url || "";
    const where = document.createElement("span");
    where.textContent = item.site || BP.formatHost(item.url || "");
    li.append(when, what, where);
    listEl.appendChild(li);
  }
}

async function render() {
  const [blocked, pauses, counts, history, state] = await Promise.all([
    BP.getBlocked(),
    BP.getPauses(),
    BP.getCounts(),
    BP.getHistory(),
    BP.getState(),
  ]);

  el("count").textContent = counts.count;
  el("blockedClicks").textContent = counts.blockedClicks;
  el("autonextCount").textContent = counts.autonextCount;

  await renderDomains(blocked, state);
  await renderPauses(pauses);
  await renderHistory(history);

  const cfg = await chrome.storage.sync.get({
    autoNext: true,
    autoNextSelector: "",
    autoNextDelayMs: 2000,
  });
  el("autoNext").checked = cfg.autoNext !== false;
  el("autoNextSelector").value = cfg.autoNextSelector || "";
  el("autoNextDelayMs").value = Number.isFinite(Number(cfg.autoNextDelayMs))
    ? Number(cfg.autoNextDelayMs)
    : 2000;
}

// --- permisos ------------------------------------------------------------------

function grantPermission(site) {
  const request = BP.requestPermission(site);
  void (async () => {
    const granted = await request;
    if (granted) {
      await BP.resync();
      await BP.reloadTabs(site);
    }
    await render();
  })();
}

async function removeSite(site) {
  const blocked = await BP.getBlocked();
  await BP.setBlocked(blocked.filter((s) => s !== site));
  await BP.removePermission(site);
  await BP.resync();
  await render();
}

// --- acciones ------------------------------------------------------------------

el("add").onclick = () => {
  const value = BP.normalize(el("input").value);
  if (!value) return;
  el("input").value = "";
  const request = BP.requestPermission(value);
  void (async () => {
    const granted = await request;
    const blocked = await BP.getBlocked();
    if (!blocked.includes(value)) await BP.setBlocked([...blocked, value]);
    await BP.resync();
    if (granted) await BP.reloadTabs(value);
    await render();
  })();
};

el("input").addEventListener("keydown", (event) => {
  if (event.key === "Enter") el("add").click();
});

el("reset").onclick = async () => {
  await BP.setBlocked([...BP.DEFAULT_BLOCKED]);
  await render();
};

el("clearHistory").onclick = async () => {
  await chrome.storage.local.set({ history: [] });
  await render();
};

el("autoNext").addEventListener("change", async () => {
  await chrome.storage.sync.set({ autoNext: el("autoNext").checked });
});

el("autoNextDelayMs").addEventListener("change", async () => {
  const value = Math.max(0, Number(el("autoNextDelayMs").value) || 0);
  el("autoNextDelayMs").value = value;
  await chrome.storage.sync.set({ autoNextDelayMs: value });
});

let selectorTimer = null;
el("autoNextSelector").addEventListener("input", () => {
  clearTimeout(selectorTimer);
  selectorTimer = setTimeout(async () => {
    await chrome.storage.sync.set({ autoNextSelector: el("autoNextSelector").value.trim() });
  }, 400);
});

el("testSelector").onclick = () => {
  const selector = el("autoNextSelector").value.trim();
  if (!selector) {
    el("selectorResult").textContent = "Escribí un selector primero.";
    return;
  }
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab?.id) return;
    chrome.tabs.sendMessage(tab.id, { type: "BP_TEST_SELECTOR", selector }, (response) => {
      void chrome.runtime.lastError;
      el("selectorResult").textContent = response?.ok
        ? `${response.count} coincidencia(s)${response.usable ? "" : " (no es un capítulo válido)"}`
        : response?.error || "sin respuesta (no estás en un sitio de la lista)";
    });
  });
};

chrome.storage.onChanged.addListener(() => {
  void render();
});

void render();
