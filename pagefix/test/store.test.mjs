import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PF = require("../lib/rules.js");
const Store = require("../lib/store.js");

let counter = 0;
const nextId = () => `c_test${++counter}`;

function cssChange(overrides = {}, opts = {}) {
  const result = PF.canonicalChange(
    {
      title: "Ocultar banner",
      type: "css",
      host: "x.com",
      css: "#banner { display: none !important; }",
      ...overrides,
    },
    { genId: nextId, ...opts },
  );
  if (!result.ok) throw new Error(result.error);
  return result.change;
}

test("upsert crea, deduplica y conserva el estado apagado", () => {
  const state = PF.emptyState();
  const first = Store.upsert(
    state,
    {
      title: "Ocultar banner",
      type: "css",
      host: "x.com",
      css: "#banner { display: none !important; }",
    },
    { genId: () => "c_a" },
  );
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  assert.equal(first.state.changes.length, 1);

  const second = Store.upsert(
    first.state,
    {
      title: "Ocultar banner (otra vez)",
      type: "css",
      host: "x.com",
      css: "#banner { display: none !important; }",
    },
    { genId: () => "c_b" },
  );
  assert.equal(second.ok, true);
  assert.equal(second.created, false);
  assert.equal(second.state.changes.length, 1);
  assert.equal(second.change.id, "c_a");
  assert.equal(second.change.title, "Ocultar banner (otra vez)");

  const off = Store.setEnabled(second.state, "c_a", false);
  const again = Store.upsert(
    off.state,
    {
      title: "Sin tocar el interruptor",
      type: "css",
      host: "x.com",
      css: "#banner { display: none !important; }",
    },
    { genId: () => "c_c" },
  );
  assert.equal(again.change.enabled, false);
});

test("apaga, borra, restaura y purga", () => {
  const change = cssChange();
  let state = { ...PF.emptyState(), changes: [change] };

  const disabled = Store.setEnabled(state, change.id, false);
  assert.equal(disabled.ok, true);
  assert.equal(disabled.change.enabled, false);

  const removed = Store.removeChange(disabled.state, change.id);
  assert.equal(removed.ok, true);
  assert.equal(removed.state.changes.length, 0);
  assert.equal(removed.state.trash.length, 1);
  assert.ok(removed.state.trash[0].deletedAt);

  const restored = Store.restoreChange(removed.state, change.id);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.changes.length, 1);
  assert.equal(restored.state.trash.length, 0);
  assert.equal(restored.state.changes[0].enabled, true);

  const removedAgain = Store.removeChange(restored.state, change.id);
  const purged = Store.purgeChange(removedAgain.state, change.id);
  assert.equal(purged.ok, true);
  assert.equal(purged.state.trash.length, 0);

  const empty = Store.purgeTrash(removedAgain.state);
  assert.equal(empty.ok, true);
  assert.equal(empty.state.trash.length, 0);
});

test("restablece solo el host exacto", () => {
  const base = cssChange({ host: "x.com" }, { genId: () => "c_x" });
  const sub = cssChange({ host: "mobile.x.com" }, { genId: () => "c_m" });
  const other = cssChange({ host: "y.com" }, { genId: () => "c_y" });
  const state = { ...PF.emptyState(), changes: [base, sub, other] };

  const result = Store.resetHost(state, "www.x.com");
  assert.equal(result.ok, true);
  assert.equal(result.removed, 1);
  assert.deepEqual(
    result.state.changes.map((change) => change.id),
    ["c_m", "c_y"],
  );
  assert.equal(result.state.trash.length, 1);
});

test("pausa por sitio y ajustes", () => {
  let state = PF.emptyState();
  const paused = Store.setHostPaused(state, "WWW.X.com", true);
  assert.deepEqual(paused.state.pausedHosts, ["x.com"]);
  const resumed = Store.setHostPaused(paused.state, "x.com", false);
  assert.deepEqual(resumed.state.pausedHosts, []);

  const settings = Store.saveSettings(resumed.state, {
    globalPause: true,
    agentWrites: false,
  });
  assert.equal(settings.state.settings.globalPause, true);
  assert.equal(settings.state.settings.agentWrites, false);
  assert.equal(settings.state.settings.agentScriptWrites, true);
});

test("reordena por beforeId y al final", () => {
  const a = cssChange({ title: "A" }, { genId: () => "c_a" });
  const b = cssChange({ title: "B" }, { genId: () => "c_b" });
  const c = cssChange({ title: "C" }, { genId: () => "c_c" });
  let state = { ...PF.emptyState(), changes: [a, b, c] };

  const moved = Store.reorder(state, "c_c", "c_a");
  assert.deepEqual(
    moved.state.changes.map((item) => item.id),
    ["c_c", "c_a", "c_b"],
  );

  const end = Store.reorder(moved.state, "c_c", null);
  assert.deepEqual(
    end.state.changes.map((item) => item.id),
    ["c_a", "c_b", "c_c"],
  );
});

test("importa combinando y reemplazando", () => {
  const local = cssChange(
    {
      id: "c_local",
      title: "Local",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    { genId: () => "c_local" },
  );
  const state = { ...PF.emptyState(), changes: [local] };

  const incoming = {
    ...PF.emptyState(),
    changes: [
      { ...local, title: "Local nuevo", updatedAt: "2026-02-01T00:00:00.000Z" },
      cssChange(
        {
          title: "Nuevo",
          css: "body { color: red; }",
          updatedAt: "2026-02-01T00:00:00.000Z",
        },
        { genId: () => "c_new" },
      ),
      cssChange(
        {
          title: "Duplicado",
          css: "#banner { display: none !important; }",
          updatedAt: "2026-02-01T00:00:00.000Z",
        },
        { genId: () => "c_dup" },
      ),
    ],
  };

  const merged = Store.mergeImport(state, incoming, "merge");
  assert.equal(merged.ok, true);
  assert.equal(merged.counts.updated, 1);
  assert.equal(merged.counts.added, 1);
  assert.equal(merged.counts.skipped, 1);
  assert.equal(merged.state.changes.length, 2);
  assert.equal(
    merged.state.changes.find((change) => change.id === "c_local").title,
    "Local nuevo",
  );

  const replaced = Store.mergeImport(state, incoming, "replace");
  assert.equal(replaced.ok, true);
  assert.equal(replaced.counts.replaced, true);
  assert.equal(replaced.state.changes.length, 3);
  assert.equal(replaced.state.trash.length, 0);
});

test("importJson valida el archivo", () => {
  const state = PF.emptyState();
  assert.equal(Store.importJson(state, "no json", "merge").error, "json-invalid");
  assert.equal(Store.importJson(state, '{"app":"otra"}', "merge").error, "app-invalid");
  assert.equal(Store.importJson(state, '{"app":"pagefix"}', "merge").error, "changes-invalid");

  const text = JSON.stringify({
    app: "pagefix",
    changes: [
      {
        id: "c_imp",
        title: "Importado",
        type: "css",
        host: "x.com",
        css: "body{}",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  const result = Store.importJson(state, text, "merge");
  assert.equal(result.ok, true);
  assert.equal(result.state.changes.length, 1);
});

test("poda la papelera por antigüedad y tope", () => {
  const now = Date.parse("2026-03-01T00:00:00.000Z");
  const entries = Array.from({ length: 105 }, (_, index) => ({
    id: `c_${index}`,
    deletedAt: new Date(now - index * 1000).toISOString(),
  }));
  const pruned = Store.pruneTrash({ trash: entries }, now);
  assert.equal(pruned.length, 100);

  const old = Store.pruneTrash(
    {
      trash: [
        { id: "c_old", deletedAt: "2026-01-01T00:00:00.000Z" },
        { id: "c_new", deletedAt: "2026-02-28T00:00:00.000Z" },
      ],
    },
    now,
  );
  assert.deepEqual(old.map((entry) => entry.id), ["c_new"]);
});

test("la cola serializa dos escrituras concurrentes", async () => {
  let saved = PF.emptyState();
  let saves = 0;
  const store = Store.createStore({
    load: async () => JSON.parse(JSON.stringify(saved)),
    save: async (state) => {
      saves += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      saved = JSON.parse(JSON.stringify(state));
    },
  });

  const [one, two] = await Promise.all([
    store.upsert(
      {
        title: "Uno",
        type: "css",
        host: "x.com",
        css: "body { color: red; }",
      },
      { genId: () => "c_one" },
    ),
    store.upsert(
      {
        title: "Dos",
        type: "css",
        host: "x.com",
        css: "body { color: blue; }",
      },
      { genId: () => "c_two" },
    ),
  ]);

  assert.equal(one.ok, true);
  assert.equal(two.ok, true);
  assert.equal(saves, 2);
  const final = await store.get();
  assert.deepEqual(
    final.changes.map((change) => change.id).sort(),
    ["c_one", "c_two"],
  );
});
