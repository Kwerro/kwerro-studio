// SPDX-License-Identifier: GPL-3.0-or-later

// The core has no platform types, but every place it runs has this one.
declare const TextDecoder: new (
  label: 'utf-8',
  options: { fatal: boolean; ignoreBOM: boolean },
) => { decode: (bytes: Uint8Array) => string };

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Bytes as text, keeping a byte order mark. Throws on invalid UTF-8; the error holds no text. */
export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}
