// SPDX-License-Identifier: GPL-3.0-or-later

/* Base64 and hex for the prelude: QuickJS has no `btoa`, `atob` or `Buffer`. */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Map([...ALPHABET].map((char, index) => [char, index]));
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HEX = /^(?:[0-9a-fA-F]{2})*$/;

export function bytesToBase64(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[index], bytes[index + 1], bytes[index + 2]];
    const chunk = (a << 16) | (b << 8) | c;
    text += ALPHABET.charAt((chunk >> 18) & 63) + ALPHABET.charAt((chunk >> 12) & 63);
    text += index + 1 < bytes.length ? ALPHABET.charAt((chunk >> 6) & 63) : '=';
    text += index + 2 < bytes.length ? ALPHABET.charAt(chunk & 63) : '=';
  }
  return text;
}

/** The bytes of canonical base64 (padded, no whitespace); undefined for anything else. */
export function base64ToBytes(text: string): Uint8Array | undefined {
  if (!BASE64.test(text)) return undefined;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let at = 0;
  for (let index = 0; index < text.length; index += 4) {
    const chunk = [0, 1, 2, 3].reduce(
      (value, offset) => (value << 6) | (LOOKUP.get(text[index + offset] ?? '=') ?? 0),
      0,
    );
    for (const shift of [16, 8, 0]) {
      if (at < bytes.length) bytes[at++] = (chunk >> shift) & 255;
    }
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The bytes of a hex string (an even number of hex digits); undefined for anything else. */
export function hexToBytes(text: string): Uint8Array | undefined {
  if (!HEX.test(text)) return undefined;
  return Uint8Array.from({ length: text.length / 2 }, (_, index) =>
    Number.parseInt(text.slice(index * 2, index * 2 + 2), 16),
  );
}
