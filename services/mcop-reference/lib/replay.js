// Adapted from src/core/canonicalEncoding.ts and src/provenance/merkleTree.ts
// for the repository's fixed JSON fixtures. Apache-2.0, KullAILABS contributors.
const { createHash } = require('node:crypto');

function sha(...chunks) {
  const hash = createHash('sha256');
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest('hex');
}

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function combine(left, right) {
  return sha(Buffer.from('01' + left + right, 'hex'));
}

function replay(suite, input) {
  if (suite === 'canonical') {
    const json = canonical(input);
    return {root: sha(json), canonical_json: json};
  }
  // RFC 6962 domains 00 and 01, splitting at the largest power of two below n.
  const proof = input.proofIndex === null ? null : [];
  function root(start, length) {
    if (!length) return sha();
    if (length === 1) return sha(Buffer.from('00' + input.leaves[start], 'hex'));
    const mid = 2 ** Math.floor(Math.log2(length - 1));
    const left = root(start, mid);
    const right = root(start + mid, length - mid);
    const i = input.proofIndex;
    if (proof && start <= i && i < start + length) {
      proof.push(i < start + mid ? {sibling: right, side: 'right'} : {sibling: left, side: 'left'});
    }
    return combine(left, right);
  }
  return {root: root(0, input.leaves.length), proof};
}

module.exports = { replay, combine };
