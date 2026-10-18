"use strict";
/* Popup: muestra estado del puente y permite pruebas manuales. */

const $ = (s) => document.querySelector(s);
let timer = null;
let lastSig = "";

function sendBg(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (resp) => {
        resolve(chrome.runtime.lastError ? null : (resp ?? null));
      });
    } catch { resolve(null); }
  });
}

function fmtTime(t) {
  const d = new Date(t);
  return d.toTimeString().slice(0, 8);
}

async function refresh() {
  const r = await sendBg({ kind: "STATUS" });
  if (!r) { $("#conn").textContent = "Sin respuesta del fondo"; return; }
  $("#dot").className = "dot " + (r.connected ? "on" : "off");
  $("#conn").textContent = r.connected ? "Conectado a " + r.url : "Sin puente en " + r.url;
  $("#active").textContent = r.active ? "Tarea " + r.active.id : "";
  if (document.activeElement?.id !== "port") $("#port").value = r.port;
  // Solo redibuja si hay algo nuevo (evita reflow cada 1,5 s)
  const sig = JSON.stringify([r.connected, r.active, (r.log || []).length]);
  if (sig === lastSig) return;
  lastSig = sig;
  const logEl = $("#log");
  logEl.innerHTML = "";
  for (const e of r.log || []) {
    const d = document.createElement("div");
    d.className = "entry " + (e.kind || "");
    const t = document.createElement("time");
    t.textContent = fmtTime(e.t);
    d.append(t, document.createTextNode(e.text));
    logEl.appendChild(d);
  }
}

async function withButton(btn, fn) {
  const orig = btn.textContent;
  btn.textContent = "…";
  try { await fn(); } finally { setTimeout(() => (btn.textContent = orig), 1200); }
}

$("#reconnect").onclick = () => withButton($("#reconnect"), async () => {
  await sendBg({ kind: "RECONNECT" });
  await refresh();
});

$("#port").onchange = async () => {
  const p = Number($("#port").value) || 8787;
  await sendBg({ kind: "SET_PORT", port: p });
  await refresh();
};

$("#state").onclick = () => withButton($("#state"), async () => {
  const r = await sendBg({ kind: "STATUS" });
  if (!r?.connected) { alert("El puente no está conectado. Corré bridge.py en Windows."); return; }
  const t = await chrome.tabs.query({ url: ["https://gemini.google.com/*", "https://flow.google.com/*"] });
  if (!t.length) { alert("Abrí una pestaña de gemini.google.com o flow.google.com."); return; }
  const st = await chrome.tabs.sendMessage(t[0].id, { kind: "GET_STATE" }).catch(() => null);
  alert(JSON.stringify(st?.state || st, null, 2));
});

$("#capture").onclick = () => withButton($("#capture"), async () => {
  const t = await chrome.tabs.query({ url: ["https://gemini.google.com/*", "https://flow.google.com/*"] });
  if (!t.length) { alert("Abrí una pestaña de Gemini o Flow."); return; }
  const cap = await chrome.tabs.sendMessage(t[0].id, { kind: "CAPTURE_IMAGES", max: 8 }).catch(() => null);
  if (!cap?.ok) { alert("No pude capturar: " + (cap?.error || "sin respuesta")); return; }
  for (const img of cap.images) {
    if (!img.base64) continue;
    const url = "data:" + (img.mime || "image/png") + ";base64," + img.base64;
    await chrome.downloads.download({ url, filename: "gemini_" + Date.now() + ".png", saveAs: false, conflictAction: "uniquify" });
  }
  await refresh();
});

refresh();
timer = setInterval(refresh, 3000);
window.addEventListener("unload", () => clearInterval(timer));
