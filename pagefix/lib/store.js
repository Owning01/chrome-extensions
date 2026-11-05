/**
 * PageFix — estado y operaciones.
 *
 * Todas las escrituras pasan por una cola. El service worker es el único que
 * escribe; el content script y el panel solo leen.
 */
(function (root, factory) {
  const api = factory(root.PF);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.PFStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (PF) {
  "use strict";

  const TRASH_MAX = 100;
  const TRASH_DAYS = 30;

  function copyState(state) {
    return {
      version: state.version,
      settings: { ...state.settings },
      pausedHosts: [...state.pausedHosts],
      changes: [...state.changes],
      trash: [...state.trash],
    };
  }

  function findChange(state, id) {
    return state.changes.find((change) => change.id === id) || null;
  }

  function findTrash(state, id) {
    return state.trash.find((change) => change.id === id) || null;
  }

  function pruneTrash(state, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const cutoff = now - TRASH_DAYS * 24 * 60 * 60 * 1000;
    return state.trash
      .filter((entry) => {
        const time = Date.parse(entry.deletedAt);
        return Number.isFinite(time) ? time >= cutoff : true;
      })
      .slice(-TRASH_MAX);
  }

  function upsert(state, input, opts) {
    opts = opts || {};
    const result = PF.canonicalChange(input, {
      ...opts,
      now: opts.now || PF.nowIso(),
      genId: opts.genId || PF.newId,
    });
    if (!result.ok) return result;

    const next = copyState(state);
    const fingerprint = PF.fingerprint(result.change);
    let index = next.changes.findIndex((change) => change.id === result.change.id);
    if (index === -1 && !input.id) {
      index = next.changes.findIndex(
        (change) => PF.fingerprint(change) === fingerprint,
      );
    }

    let change = result.change;
    let created = false;
    if (index >= 0) {
      const existing = next.changes[index];
      change = {
        ...change,
        id: existing.id,
        createdAt: existing.createdAt,
        enabled:
          input.enabled === undefined ? existing.enabled : Boolean(input.enabled),
        updatedAt: opts.now || PF.nowIso(),
      };
      next.changes[index] = change;
    } else {
      next.changes.push(change);
      created = true;
    }

    return { ok: true, state: next, change, created };
  }

  function setEnabled(state, id, enabled, now) {
    const index = state.changes.findIndex((change) => change.id === id);
    if (index === -1) return { ok: false, error: "change-not-found" };
    const next = copyState(state);
    next.changes[index] = {
      ...next.changes[index],
      enabled: Boolean(enabled),
      updatedAt: now || PF.nowIso(),
    };
    return { ok: true, state: next, change: next.changes[index] };
  }

  function removeChange(state, id, now) {
    const index = state.changes.findIndex((change) => change.id === id);
    if (index === -1) return { ok: false, error: "change-not-found" };
    const next = copyState(state);
    const [change] = next.changes.splice(index, 1);
    next.trash = pruneTrash(
      {
        ...next,
        trash: [
          ...next.trash,
          { ...change, deletedAt: now || PF.nowIso() },
        ],
      },
      Date.parse(now || PF.nowIso()),
    );
    return { ok: true, state: next, change };
  }

  function restoreChange(state, id) {
    const index = state.trash.findIndex((change) => change.id === id);
    if (index === -1) return { ok: false, error: "trash-not-found" };
    if (state.changes.some((change) => change.id === id)) {
      return { ok: false, error: "change-exists" };
    }
    const next = copyState(state);
    const entry = next.trash[index];
    const { deletedAt, ...change } = entry;
    next.trash.splice(index, 1);
    next.changes.push({ ...change, enabled: true, updatedAt: PF.nowIso() });
    return { ok: true, state: next, change };
  }

  function purgeChange(state, id) {
    const next = copyState(state);
    const before = next.trash.length;
    next.trash = next.trash.filter((change) => change.id !== id);
    if (next.trash.length === before) return { ok: false, error: "trash-not-found" };
    return { ok: true, state: next };
  }

  function purgeTrash(state) {
    if (!state.trash.length) return { ok: true, state };
    const next = copyState(state);
    next.trash = [];
    return { ok: true, state: next };
  }

  function resetHost(state, host) {
    const target = PF.normalizeHost(host);
    if (!target) return { ok: false, error: "host-invalid" };
    const removed = state.changes.filter((change) => change.host === target);
    if (!removed.length) return { ok: false, error: "no-changes" };
    const next = copyState(state);
    next.changes = next.changes.filter((change) => change.host !== target);
    next.trash = pruneTrash({
      ...next,
      trash: [
        ...next.trash,
        ...removed.map((change) => ({ ...change, deletedAt: PF.nowIso() })),
      ],
    });
    return { ok: true, state: next, removed: removed.length };
  }

  function setHostPaused(state, host, paused) {
    const target = PF.normalizeHost(host);
    if (!target) return { ok: false, error: "host-invalid" };
    const next = copyState(state);
    const exists = next.pausedHosts.includes(target);
    if (paused && !exists) next.pausedHosts.push(target);
    if (!paused && exists) {
      next.pausedHosts = next.pausedHosts.filter((item) => item !== target);
    }
    return { ok: true, state: next };
  }

  function saveSettings(state, settings) {
    if (!settings || typeof settings !== "object") {
      return { ok: false, error: "settings-invalid" };
    }
    const next = copyState(state);
    next.settings = PF.normalizeSettings({ ...state.settings, ...settings });
    return { ok: true, state: next };
  }

  function reorder(state, id, beforeId) {
    const from = state.changes.findIndex((change) => change.id === id);
    if (from === -1) return { ok: false, error: "change-not-found" };
    if (id === beforeId) return { ok: true, state };
    const next = copyState(state);
    const [change] = next.changes.splice(from, 1);
    let to = beforeId ? next.changes.findIndex((item) => item.id === beforeId) : -1;
    if (to === -1) next.changes.push(change);
    else next.changes.splice(to, 0, change);
    return { ok: true, state: next };
  }

  function mergeImport(state, incoming, mode) {
    if (mode === "replace") {
      return {
        ok: true,
        state: {
          version: PF.VERSION,
          settings: incoming.settings,
          pausedHosts: incoming.pausedHosts,
          changes: incoming.changes,
          trash: state.trash,
        },
        counts: {
          added: incoming.changes.length,
          updated: 0,
          skipped: 0,
          replaced: true,
        },
      };
    }

    const next = copyState(state);
    const counts = { added: 0, updated: 0, skipped: 0, replaced: false };
    for (const change of incoming.changes) {
      const existingIndex = next.changes.findIndex((item) => item.id === change.id);
      if (existingIndex >= 0) {
        const existing = next.changes[existingIndex];
        if (Date.parse(change.updatedAt) > Date.parse(existing.updatedAt)) {
          next.changes[existingIndex] = change;
          counts.updated += 1;
        } else {
          counts.skipped += 1;
        }
        continue;
      }
      const fingerprint = PF.fingerprint(change);
      if (next.changes.some((item) => PF.fingerprint(item) === fingerprint)) {
        counts.skipped += 1;
        continue;
      }
      next.changes.push(change);
      counts.added += 1;
    }
    for (const host of incoming.pausedHosts) {
      if (!next.pausedHosts.includes(host)) next.pausedHosts.push(host);
    }
    return { ok: true, state: next, counts };
  }

  function importJson(state, text, mode) {
    let raw;
    try {
      raw = JSON.parse(String(text || ""));
    } catch {
      return { ok: false, error: "json-invalid" };
    }
    if (!raw || typeof raw !== "object") return { ok: false, error: "json-invalid" };
    if (raw.app !== undefined && raw.app !== "pagefix") {
      return { ok: false, error: "app-invalid" };
    }
    if (!Array.isArray(raw.changes)) return { ok: false, error: "changes-invalid" };
    const incoming = PF.normalizeState(raw);
    return mergeImport(state, incoming, mode === "replace" ? "replace" : "merge");
  }

  /**
   * Cola de escritura. load/save trabajan con el objeto completo.
   * onChange(state) se llama después de cada escritura.
   */
  function createStore(options) {
    const opts = options || {};
    const load = opts.load;
    const save = opts.save;
    const onChange = opts.onChange;
    let cache = null;
    let queue = Promise.resolve();

    async function read(force) {
      if (!cache || force) cache = PF.normalizeState(await load());
      return cache;
    }

    function invalidate() {
      cache = null;
    }

    function update(mutator) {
      const run = async () => {
        const state = await read(true);
        const result = mutator(state);
        if (result && result.ok && result.state && result.state !== state) {
          cache = result.state;
          await save(result.state);
          if (typeof onChange === "function") {
            try {
              onChange(result.state);
            } catch {
              /* el estado ya está guardado */
            }
          }
        }
        return result;
      };
      queue = queue.then(run, run);
      return queue;
    }

    return {
      get: () => read(false),
      invalidate,
      update,
      // Atajos con el estado ya cargado.
      upsert: (input, opts2) => update((state) => upsert(state, input, opts2)),
      setEnabled: (id, enabled) => update((state) => setEnabled(state, id, enabled)),
      remove: (id) => update((state) => removeChange(state, id)),
      restore: (id) => update((state) => restoreChange(state, id)),
      purge: (id) => update((state) => purgeChange(state, id)),
      purgeTrash: () => update((state) => purgeTrash(state)),
      resetHost: (host) => update((state) => resetHost(state, host)),
      setHostPaused: (host, paused) =>
        update((state) => setHostPaused(state, host, paused)),
      saveSettings: (settings) => update((state) => saveSettings(state, settings)),
      reorder: (id, beforeId) => update((state) => reorder(state, id, beforeId)),
      importJson: (text, mode) => update((state) => importJson(state, text, mode)),
    };
  }

  return {
    TRASH_MAX,
    TRASH_DAYS,
    copyState,
    findChange,
    findTrash,
    pruneTrash,
    upsert,
    setEnabled,
    removeChange,
    restoreChange,
    purgeChange,
    purgeTrash,
    resetHost,
    setHostPaused,
    saveSettings,
    reorder,
    mergeImport,
    importJson,
    createStore,
  };
});
