import type * as OmegaCore from '@future-agi/omega-core';

export type OmegaModule = typeof OmegaCore;

let cachedModule: Promise<OmegaModule> | null = null;

// TypeScript module=commonjs compiles static import() into require(); preserve true dynamic ESM import.
const dynamicImport = new Function('specifier', 'return import(specifier);') as (
  specifier: string,
) => Promise<OmegaModule>;

export function loadOmega(): Promise<OmegaModule> {
  if (!cachedModule) {
    cachedModule = dynamicImport('@future-agi/omega-core').catch((err) => {
      cachedModule = null;
      throw err;
    });
  }
  return cachedModule;
}
