// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Test fixtures imported as text (`./x.json?raw`), which Vite and Vitest
 * support. Importing large JSON as modules made the type checker infer a type
 * for every recorded field, which took minutes.
 */
declare module '*.json?raw' {
  const text: string;
  export default text;
}
