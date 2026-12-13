// Run from the source checkout. The production function needs no network access.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { replay } = require('./lib/replay.js');

const catalog = {};
for (const [suite, prefix] of [['canonical', 'canonicalMerkleParity'], ['tree', 'merkleTree']]) {
  const load = suffix => JSON.parse(fs.readFileSync(path.join(
    __dirname, '../../tests/parity', prefix + '.' + suffix + '.json'
  ), 'utf8'));
  const inputs = load('fixtures');
  const expected = load('golden');
  if (inputs.length !== expected.length || inputs.length !== (suite === 'canonical' ? 1000 : 320))
    throw new Error('Review updated suite size');
  catalog[suite] = inputs.map((input, index) => {
    const result = replay(suite, input);
    const golden = expected[index];
    const root = suite === 'canonical' ? golden : golden.root;
    if (root !== result.root || (suite === 'tree' && JSON.stringify(result.proof) !== JSON.stringify(golden.proof)))
      throw new Error('Reference mismatch in ' + suite + ' at index ' + index);
    return [input, root];
  });
  console.log(suite, inputs.length, 'passed');
}
const data = JSON.stringify(catalog);
fs.writeFileSync(path.join(__dirname, 'lib/vectors.json'), data);
console.log('Dataset SHA-256', createHash('sha256').update(data).digest('hex'));
