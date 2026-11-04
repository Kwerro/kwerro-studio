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

/** Decides whether a URL is the password prompt's page, and nothing else on its origin. */
export function createPasswordPromptCheck({
  devServerUrl,
  promptFileUrl,
}: {
  devServerUrl: string | undefined;
  promptFileUrl: string;
}): (url: string | undefined) => boolean {
  const page = devServerUrl
    ? new URL('password-prompt.html', devServerUrl)
    : new URL(promptFileUrl);
  return (url) => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.protocol === page.protocol &&
        parsed.host === page.host &&
        parsed.pathname === page.pathname
      );
    } catch {
      return false;
    }
  };
}

/**
 * Who may use a channel. The prompt's answer comes only from its own page, so
 * the main renderer can neither send one nor read it; and that page may use
 * no other channel, even on the dev server's trusted origin.
 */
export function createIpcSenderCheck({
  isTrustedUrl,
  isPasswordPromptUrl,
}: {
  isTrustedUrl: (url: string | undefined) => boolean;
  isPasswordPromptUrl: (url: string | undefined) => boolean;
}): (url: string | undefined, channel: string) => boolean {
  return (url, channel) =>
    channel === 'shell-password:answer'
      ? isPasswordPromptUrl(url)
      : isTrustedUrl(url) && !isPasswordPromptUrl(url);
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
