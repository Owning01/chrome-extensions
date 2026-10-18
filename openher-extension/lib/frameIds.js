/**
 * Ids de página únicos por frame.
 *
 * El id que asigna la función inyectada (`data-openher-id="p7"`) es **local a su
 * documento**: cada frame numeraba desde 1. Con `allFrames: true` eso producía
 * el mismo id en varios frames a la vez, y no era cosmético:
 *
 * - `hide p3` ocultaba el p3 del documento **y** el p3 del iframe (dos
 *   elementos distintos, dos cambios no pedidos);
 * - `fill p3` escribía en el campo del frame que contestara primero;
 * - `read p3` devolvía el texto de un frame arbitrario;
 * - el modelo veía `p3` dos veces en el mismo snapshot, sin forma de saber a cuál
 *   se refería.
 *
 * El worker es el único que sabe qué frame es cuál (`executeScript` devuelve
 * `frameId` y `documentId` por frame), así que el espacio de ids se particiona
 * acá: `p` + 2 dígitos de frame + 4 dígitos del id local → `p010007`.
 *
 * Reglas que hacen que sea seguro:
 *
 * - El frame principal (frameId 0) es **siempre** el slot 0: los ids de menos de
 *   6 dígitos (los de la versión anterior) se leen como suyos.
 * - Un `documentId` nuevo recibe un slot **nuevo**, nunca uno reciclado: si un
 *   iframe desaparece y otro ocupa su lugar, el slot viejo queda associated al
 *   documento muerto y las operaciones dirigidas ahí se descartan con un
 *   mensaje claro, en vez de caer sobre otro elemento.
 * - Sin `target` (`dark`, `css`) no hay frame: se reparte a todos, como antes.
 */

/** Formato global: `p` + 2 dígitos de slot + 4 dígitos de id local. */
const GLOBAL_RE = /^p(\d{2})(\d{4})$/;
/** Id local tal como lo escribe la página: `p` + hasta 4 dígitos. */
const LOCAL_RE = /^p\d{1,4}$/;
const MAX_SLOT = 99;

/**
 * `p7` + slot 3 → `p030007`. Devuelve `null` si el id local no tiene la forma
 * esperada (preferimos no inventar un id antes que colar uno inválido).
 */
export function localToGlobalId(slot, localId) {
  if (typeof localId !== 'string') return null;
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > MAX_SLOT) return null;
  if (LOCAL_RE.test(localId) === false) return GLOBAL_RE.test(localId) === true ? localId : null;
  return `p${String(slot).padStart(2, '0')}${localId.slice(1).padStart(4, '0')}`;
}

/**
 * Id global → frame y id local. Los ids cortos son de la versión anterior y
 * venían del documento principal, así que son suyo (slot 0).
 */
export function parseGlobalId(id) {
  if (typeof id !== 'string') return null;
  const global = GLOBAL_RE.exec(id);
  if (global !== null) {
    const local = String(Number(global[2]));
    return { slot: Number(global[1]), localId: `p${local}` };
  }
  if (/^p\d{1,5}$/.test(id)) return { slot: 0, localId: `p${String(Number(id.slice(1)))}` };
  return null;
}

/** Id local → global, sin conocer el slot (para el caso broadcast). */
export function localIdOf(id) {
  return parseGlobalId(id)?.localId ?? null;
}

/**
 * Registro de slots. Vive en el service worker: un `documentId` conserva su
 * slot mientras el documento exista, y los slots nunca se reciclan.
 *
 * `byDocument` crece con cada navegación (una entrada por documento visto) y
 * nunca se podaba: una sesión larga con muchas recargas lo hacía crecer sin
 * límite. Se poda cuando supera `MAX_TRACKED_DOCUMENTS`, mirando cuál de todos
 * es el más viejo, porque los slots no se reciclan.
 */
const MAX_TRACKED_DOCUMENTS = 400;

export function createSlotRegistry() {
  /** @type {Map<string, number>} documentId → slot (en orden de inserción) */
  const byDocument = new Map();
  /** @type {Map<number, { frameId: number, documentId: string }>} slot → frame vivo */
  const bySlot = new Map();

  /** Saca los documentos más viejos que ya no son slot de ningún frame vivo. */
  function prune() {
    if (byDocument.size <= MAX_TRACKED_DOCUMENTS) return;
    for (const [documentId] of byDocument) {
      if (byDocument.size <= MAX_TRACKED_DOCUMENTS) break;
      const slot = byDocument.get(documentId);
      const live = slot !== undefined && bySlot.get(slot)?.documentId === documentId;
      byDocument.delete(documentId);
      // El slot NO se libera: sigue ocupado por un documento muerto, que es lo
      // que impide que un id viejo caiga sobre otro elemento.
      if (live === true) bySlot.delete(slot);
    }
  }

  function slotFor(frameId, documentId) {
    const known = byDocument.get(documentId);
    if (known !== undefined) {
      bySlot.set(known, { frameId, documentId });
      return known;
    }
    prune();
    // El documento principal siempre es el slot 0, aunque navegue: sus ids no
    // cambian nunca de frame y eso mantiene legible lo que ya se le dijo al
    // modelo.
    if (frameId === 0) {
      for (const [slot, entry] of [...bySlot.entries()]) if (entry.frameId === 0) bySlot.delete(slot);
      byDocument.set(documentId, 0);
      bySlot.set(0, { frameId, documentId });
      return 0;
    }
    let slot = 1;
    while (slot <= MAX_SLOT && bySlot.has(slot)) slot += 1;
    if (slot > MAX_SLOT) return null;
    byDocument.set(documentId, slot);
    bySlot.set(slot, { frameId, documentId });
    return slot;
  }

  /** FrameId actual de un slot, o `null` si ese documento ya no está. */
  function frameFor(slot) {
    const entry = bySlot.get(slot);
    return entry === undefined ? null : entry.frameId;
  }

  /** Sólo para tests: olvida todo. */
  function reset() {
    byDocument.clear();
    bySlot.clear();
  }

  return { slotFor, frameFor, reset, tracked: () => byDocument.size, size: () => bySlot.size };
}

/** Reetiqueta los ids de un snapshot de inspección. */
export function remapSnapshotIds(value, slot) {
  if (typeof value !== 'object' || value === null) return value;
  const out = { ...value };
  if (Array.isArray(value.elements)) {
    out.elements = value.elements.map((element) => {
      const id = localToGlobalId(slot, element?.id);
      return id === null || element === null || typeof element !== 'object' ? element : { ...element, id };
    });
  }
  if (value.detail !== null && typeof value.detail === 'object') {
    const id = localToGlobalId(slot, value.detail.id);
    if (id !== null) out.detail = { ...value.detail, id };
  }
  if (Array.isArray(value.find)) {
    out.find = value.find.map((hit) => {
      const id = localToGlobalId(slot, hit?.id);
      return id === null || hit === null || typeof hit !== 'object' ? hit : { ...hit, id };
    });
  }
  if (value.read !== null && typeof value.read === 'object') {
    const id = localToGlobalId(slot, value.read.id);
    if (id !== null) out.read = { ...value.read, id };
  }
  return out;
}

/**
 * Reparte un lote de operaciones o acciones por frame.
 *
 * Sin `target` (`dark`, `css`) va a todos los frames: son cambios de documento,
 * no de elemento. Con `target`, sólo al frame dueño de ese id; si ese frame ya
 * no está, la operación se descarta y se avisa (nunca se cae en otro elemento).
 */
export function scopeBySlot(items, pickTarget, registry) {
  const bySlot = new Map();
  const broadcast = [];
  const dropped = [];
  for (const item of items) {
    const target = pickTarget(item);
    if (typeof target !== 'string' || target === '') {
      broadcast.push(item);
      continue;
    }
    const parsed = parseGlobalId(target);
    if (parsed === null) {
      dropped.push({ item, reason: `id inválido (${target.slice(0, 12)})` });
      continue;
    }
    if (parsed.slot !== 0 && registry.frameFor(parsed.slot) === null) {
      dropped.push({ item, reason: `el frame de ${target} ya no está en la página (se recargó o se cerró)` });
      continue;
    }
    const list = bySlot.get(parsed.slot) ?? [];
    list.push(withLocalTarget(item, target, parsed.localId));
    bySlot.set(parsed.slot, list);
  }
  return { bySlot, broadcast, dropped };
}

/** Copia el item con el `target` en su forma local, que es la que ve la página. */
function withLocalTarget(item, target, localId) {
  if (target === localId || item === null || typeof item !== 'object') return item;
  return { ...item, target: localId };
}

/** Nota para el log cuando una operación se descartó por frame muerto. */
export function droppedNote(dropped) {
  if (dropped.length === 0) return [];
  const max = 3;
  const reasons = dropped.slice(0, max).map(({ reason }) => reason);
  const extra = dropped.length > max ? ` (+${dropped.length - max} más)` : '';
  return [`${dropped.length} operación(es) sin ejecutar: ${reasons.join('; ')}${extra}. Re-inspeccioná la página.`];
}