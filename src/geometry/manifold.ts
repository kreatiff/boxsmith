import Module from 'manifold-3d/manifold.js';
import type { ManifoldToplevel } from 'manifold-3d/manifold.js';

let instance: Promise<ManifoldToplevel> | null = null;

/** Load the Manifold WASM once. In the browser pass the bundled wasm URL; in Node it resolves itself. */
export function getManifold(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!instance) {
    instance = Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined).then((m) => {
      m.setup();
      return m;
    });
  }
  return instance;
}
