// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Decides whether a URL belongs to our own renderer. In development the
 * renderer is served by the Vite dev server; in production it is loaded from
 * the packaged `index.html` on disk.
 */
export function createTrustedOriginCheck({
  devServerUrl,
  rendererFileUrl,
}: {
  devServerUrl: string | undefined;
  rendererFileUrl: string;
}): (url: string | undefined) => boolean {
  const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
  const rendererFile = new URL(rendererFileUrl);

  return (url) => {
    if (!url) return false;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (devOrigin && parsed.origin === devOrigin) return true;
    return parsed.protocol === 'file:' && parsed.pathname === rendererFile.pathname;
  };
}

const EXTERNAL_SCHEMES = new Set(['https:', 'mailto:']);

/** Only these schemes may be handed to the OS via `shell.openExternal`. */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    return EXTERNAL_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}
