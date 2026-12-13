import vectors from './vectors.json' with { type: 'json' };
import { replay, combine } from './replay.js';
const revision = '77a125cf4b3c2fc2373f6bcb067e5e5ba6784142';
const source = 'https://github.com/Kuonirad/MCOP-Framework-2.0/blob/' + revision + '/tests/parity/';
const digest = {type:'string', pattern:'^[a-fA-F0-9]{64}$'};
const digestList = {type:'array', items:digest, minItems:1, maxItems:256};
const fields = (properties, required = Object.keys(properties)) => ({
  type:'object', properties, required, additionalProperties:false
});
function tool(name, title, description, inputSchema) {
  return {name, title, description, inputSchema, securitySchemes:[{type:'noauth'}],
    annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}};
}

const tools = [
  tool('replay_mcop_fixture', 'Replay an MCOP reference case',
    'Recompute a published MCOP canonical JSON digest or Merkle tree root by zero-based index. Optionally compare an observed SHA-256 hex digest. Only public fixtures are available.',
    fields({
      suite:{type:'string',enum:['canonical','tree'],description:'canonical has indices 0–999, tree has indices 0–319.'},
      index:{type:'integer',minimum:0,maximum:999,description:'Zero-based repository fixture index.'},
      observed:{...digest,description:'Optional comparison digest in hexadecimal.'}
    },['suite','index'])),
  tool('compare_mcop_traces','Compare trace hash sequences',
    'Compare two ordered sequences of MCOP trace hashes. Returns the first difference using one-based step numbers. Accepts hashes only, never event text or evidence.',
    fields({baseline:digestList,candidate:digestList})),
  tool('verify_mcop_path','Check a Merkle inclusion path',
    'Check an RFC 6962 inclusion path against a root with a precomputed leaf hash. Provide the hash after the 00 leaf prefix step and siblings in leaf-to-root order. Do not supply raw leaf data.',
    fields({leaf_hash:digest, root:digest, path:{type:'array',maxItems:64,items:fields({
      sibling:digest, side:{type:'string',enum:['left','right']}
    })}}))
];
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isHash = x => typeof x === 'string' && x.length === 64 && /^[a-f0-9]+$/i.test(x);
const only = (x, keys) => isObject(x) && Object.keys(x).every(k => keys.includes(k));
const list = x => Array.isArray(x) && x.length > 0 && x.length <= 256 && x.every(isHash);
const failure = text => ({isError:true, content:[{type:'text',text}]});
const success = data => ({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data});

function call(name, args) {
  if (!isObject(args)) return failure('Provide a JSON object.');
  if (name === 'replay_mcop_fixture') {
    const {suite,index,observed} = args;
    if (!only(args,['suite','index','observed']) || !['canonical','tree'].includes(suite) ||
        !Number.isInteger(index) || index < 0 || index >= vectors[suite].length ||
        (observed !== undefined && !isHash(observed)))
      return failure('Use a canonical index 0–999 or tree index 0–319. An observed digest needs 64 hex characters.');
    const [input,expected] = vectors[suite][index];
    const run = replay(suite,input);
    const file = suite === 'canonical' ? 'canonicalMerkleParity' : 'merkleTree';
    return success({suite,index,input,...run,expected,reference_matches:run.root === expected,
      observed_matches:observed === undefined ? null : observed.toLowerCase() === expected,
      fixtures:source+file+'.fixtures.json',reference:source+file+'.golden.json'});
  }
  if (name === 'compare_mcop_traces') {
    const {baseline:a,candidate:b} = args;
    if (!only(args,['baseline','candidate']) || !list(a) || !list(b))
      return failure('Provide 1–256 SHA-256 hashes in each sequence. Keep private records local.');
    let i = 0;
    while (i < Math.min(a.length,b.length) && a[i].toLowerCase() === b[i].toLowerCase()) i++;
    const same = i === a.length && i === b.length;
    return success({matches:same, first_difference:same ? null : i+1, matching_prefix:i,
      baseline_count:a.length,candidate_count:b.length});
  }
  if (name === 'verify_mcop_path') {
    const {leaf_hash,root,path} = args;
    if (!only(args,['leaf_hash','root','path']) || !isHash(leaf_hash) || !isHash(root) ||
        !Array.isArray(path) || path.length > 64 ||
        !path.every(x=>only(x,['sibling','side']) && isHash(x.sibling) && ['left','right'].includes(x.side)))
      return failure('Use SHA-256 digests and up to 64 sibling steps with side left or right.');
    const computed = path.reduce((h,x)=>x.side === 'left' ? combine(x.sibling,h) : combine(h,x.sibling),
      leaf_hash.toLowerCase());
    return success({matches:computed === root.toLowerCase(),computed_root:computed,levels:path.length});
  }
  return failure('Unknown tool.');
}

export {tools,call,isObject};
