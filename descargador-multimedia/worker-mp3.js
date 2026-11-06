/* Worker: codifica PCM a MP3 con lamejs y reporta el avance. */
importScripts("vendor/lame.min.js");

self.onmessage = (e) => {
  const { izquierda, derecha, canales, sampleRate, bitrate } = e.data || {};
  try {
    if (typeof lamejs === "undefined") throw new Error("lamejs no cargó");
    const enc = new lamejs.Mp3Encoder(canales > 1 ? 2 : 1, sampleRate, bitrate);
    const BS = 1152;
    const l = new Int16Array(BS);
    const r = new Int16Array(BS);
    const trozos = [];
    const total = izquierda.length;
    let hecho = 0;
    let ultimo = -1;
    while (hecho < total) {
      const n = Math.min(BS, total - hecho);
      for (let k = 0; k < n; k++) {
        let sv = izquierda[hecho + k];
        let rv = derecha[hecho + k];
        if (sv < -1) sv = -1; else if (sv > 1) sv = 1;
        if (rv < -1) rv = -1; else if (rv > 1) rv = 1;
        l[k] = sv * 0x8000;
        r[k] = rv * 0x8000;
      }
      const buf = enc.encodeBuffer(l.subarray(0, n), r.subarray(0, n));
      if (buf.length) trozos.push(new Uint8Array(buf));
      hecho += n;
      const pct = Math.floor((hecho / total) * 100);
      if (pct !== ultimo) {
        ultimo = pct;
        self.postMessage({ type: "progress", pct });
      }
    }
    const fin = enc.flush();
    if (fin.length) trozos.push(new Uint8Array(fin));
    let size = 0;
    for (const t of trozos) size += t.length;
    const salida = new Uint8Array(size);
    let off = 0;
    for (const t of trozos) {
      salida.set(t, off);
      off += t.length;
    }
    self.postMessage({ type: "done", buffer: salida.buffer }, [salida.buffer]);
  } catch (err) {
    self.postMessage({ type: "error", error: String((err && err.message) || err) });
  }
};
