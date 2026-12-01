// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The public half of Kwerro's update signing key (Ed25519, PEM), made with
 * `node scripts/update-signing.mjs generate`. The private half is the release
 * environment's UPDATE_SIGNING_KEY secret. Replacing this key means builds made
 * with the old one no longer accept updates: they must be reinstalled by hand.
 */
export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAMSfvkxJ1Q4v1DdeJBW6kuPpBIjaHS9JttsDK//4cY2Y=
-----END PUBLIC KEY-----
`;
