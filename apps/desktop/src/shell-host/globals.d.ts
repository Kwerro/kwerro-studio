// SPDX-License-Identifier: GPL-3.0-or-later

/** The bundled shell prelude (packages/shell), built by vite-plugins/shell.ts. */
declare module 'virtual:burrowly-shell-prelude' {
  const code: string;
  export default code;
}

/*
 * The parts of WebAssembly the engine uses. TypeScript declares WebAssembly
 * only in its DOM library, which main and the shell host do not load.
 */
declare namespace WebAssembly {
  // An opaque compiled module.
  class Module {}

  interface MemoryDescriptor {
    /** In pages of 64 KiB. */
    initial: number;
    maximum?: number;
  }

  class Memory {
    constructor(descriptor: MemoryDescriptor);
    readonly buffer: ArrayBuffer;
  }

  function compile(bytes: ArrayBufferView | ArrayBuffer): Promise<Module>;
}
