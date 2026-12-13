// SPDX-License-Identifier: Apache-2.0
import { __benchInternals } from '../benchmark-cuda-graph.mjs';

const kernel = __benchInternals.KERNELS[process.argv[2]];
const fixture = kernel.buildFixture(kernel.dims('smoke', false), 0xC0FFEE);
// Capture the exact provider-facing names, element types and shapes.
class Tensor {
  constructor(type, data, dims) {
    this.type = type;
    this.data = Array.from(data);
    this.dims = dims;
  }
}
console.log(JSON.stringify({
  feeds: kernel.buildCudaFeeds({ Tensor }, fixture),
  expected: Array.from(kernel.cpuKernel(fixture)),
}));
