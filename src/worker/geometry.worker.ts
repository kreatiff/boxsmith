import * as Comlink from 'comlink';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { buildBox, type BuildResult, type Quality } from '../geometry/assemble';
import { getManifold } from '../geometry/manifold';
import type { BoxParams } from '../model/schema';

const api = {
  async build(params: BoxParams, quality: Quality): Promise<BuildResult> {
    const m = await getManifold(wasmUrl);
    const result = buildBox(m, params, quality);
    return Comlink.transfer(result, [result.positions.buffer, result.indices.buffer]);
  },
};

export type GeometryApi = typeof api;
Comlink.expose(api);
