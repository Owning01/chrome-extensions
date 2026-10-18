/**
 * WebSocket mínimo (cliente) para hablar CDP, sin dependencias.
 *
 * `npm install` en la extensión no existe a propósito: el proyecto entero corre
 * sin `node_modules` para que la revisión sea sólo el código. CDP necesita
 * WebSocket y lo único que usamos es lo básico: conectar, enviar texto, recibir
 * texto y cerrar.
 *
 * Implementa el handshake y el framing del RFC 6455 (cliente, sin máscara
 *eki versa: siempre enmascaramos), que es lo que Chrome habla.
 */

import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';

const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

export class WebSocket {
  #socket = null;
  #closing = false;
  #buffer = Buffer.alloc(0);
  #handlers = { message: [], open: [], close: [], error: [] };

  constructor(url) {
    this.url = url;
    // Se abre sola al crearse: el uso siempre es `new WebSocket(url)` y
    // después esperar al handshake con `connect()`.
    this.ready = this.connect();
  }

  /** Registra listeners: `on(event, handler)` donde event es open/message/close/error. */
  on(event, handler) {
    if (typeof handler === 'function') this.#handlers[event].push(handler);
  }

  #emit(event, payload) {
    for (const handler of this.#handlers[event] ?? []) {
      try {
        handler(payload);
      } catch {
        // un listener roto no debe tumbar la conexión
      }
    }
  }

  /** Abre la conexión. Resuelve cuando el handshake terminó. */
  connect() {
    const parsed = new URL(this.url);
    if (parsed.protocol !== 'ws:') throw new Error(`Sólo se soporta ws:// (recibido ${parsed.protocol})`);
    return new Promise((resolve, reject) => {
      const socket = connect({
        host: parsed.hostname,
        port: Number(parsed.port || 80),
      });
      this.#socket = socket;
      socket.on('error', (error) => {
        this.#emit('error', error);
        reject(error);
      });
      socket.on('connect', () => {
        const key = randomBytes(16).toString('base64');
        socket.write(
          [
            `GET ${parsed.pathname}${parsed.search} HTTP/1.1`,
            `Host: ${parsed.host}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${key}`,
            'Sec-WebSocket-Version: 13',
            '',
            '',
          ].join('\r\n'),
        );
      });
      let handshakeDone = false;
      socket.on('data', (chunk) => {
        this.#buffer = Buffer.concat([this.#buffer, chunk]);
        if (handshakeDone === false) {
          const headerEnd = this.#buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) return;
          const head = this.#buffer.subarray(0, headerEnd).toString('utf8');
          this.#buffer = this.#buffer.subarray(headerEnd + 4);
          if (/HTTP\/1\.1 101/.test(head) === false) {
            const error = new Error(`El navegador rechazó el WebSocket: ${head.split('\r\n')[0]}`);
            this.#emit('error', error);
            reject(error);
            return;
          }
          handshakeDone = true;
          this.#emit('open', undefined);
          resolve(this);
        }
        this.#drain();
      });
      socket.on('close', () => this.#emit('close', undefined));
    });
  }

  /** Cierra la conexión de forma ordenada. */
  close() {
    if (this.#closing === true) return;
    this.#closing = true;
    const socket = this.#socket;
    if (socket === null || socket.destroyed === true) return;
    // `end()` solo cierra el lado de escritura; sin `destroy()` el handle queda
    // pendiente y Node aborta con "Assertion failed: !(handle->flags &
    // UV_HANDLE_CLOSING)" al salir del proceso.
    socket.end(() => socket.destroy());
    socket.unref?.();
  }

  /** Envía texto (el cliente siempre enmascara, como pide el RFC). */
  send(text) {
    const payload = Buffer.from(text, 'utf8');
    const masked = mask(payload);
    const header = buildFrameHeader(OPCODE_TEXT, payload.length, true);
    this.#socket?.write(Buffer.concat([header, masked]));
  }

  #drain() {
    while (this.#buffer.length >= 2) {
      const first = this.#buffer[0];
      const second = this.#buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.#buffer.length < 4) return;
        length = this.#buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.#buffer.length < 10) return;
        length = Number(this.#buffer.readBigUInt64BE(2));
        offset = 10;
      }
      let maskKey = null;
      if (masked === true) {
        if (this.#buffer.length < offset + 4) return;
        maskKey = this.#buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.#buffer.length < offset + length) return;
      const payload = Buffer.from(this.#buffer.subarray(offset, offset + length));
      this.#buffer = this.#buffer.subarray(offset + length);
      if (maskKey !== null) applyMask(payload, maskKey);

      if (opcode === OPCODE_TEXT) this.#emit('message', payload.toString('utf8'));
      else if (opcode === OPCODE_PING) this.#sendRaw(OPCODE_PONG, payload);
      else if (opcode === OPCODE_CLOSE) this.close();
    }
  }

  #sendRaw(opcode, payload) {
    const header = buildFrameHeader(opcode, payload.length, true);
    this.#socket?.write(Buffer.concat([header, mask(payload)]));
  }
}

function buildFrameHeader(opcode, length, masked) {
  const bytes = [0x80 | opcode];
  if (length < 126) bytes.push((masked === true ? 0x80 : 0) | length);
  else if (length < 65536) bytes.push((masked === true ? 0x80 : 0) | 126, (length >> 8) & 0xff, length & 0xff);
  else {
    bytes.push((masked === true ? 0x80 : 0) | 127, 0, 0, 0, 0, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
  }
  return Buffer.from(bytes);
}

function mask(payload) {
  const key = randomBytes(4);
  const out = Buffer.from(payload);
  for (let index = 0; index < out.length; index += 1) out[index] ^= key[index % 4];
  return Buffer.concat([key, out]);
}

function applyMask(payload, key) {
  for (let index = 0; index < payload.length; index += 1) payload[index] ^= key[index % 4];
}