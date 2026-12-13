const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const handler = require('./api/mcp.js');
const {call} = require('./lib/tools.js');
const a = '96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7';
const b = 'b413f47d13ee2fe6c845b2ee141af81de858df4ec549a58b7970bb96645bc8d2';
const root = 'a20bf9a7cc2dc8a08f5f415a71b19f6ac427bab54d24eec868b5d3103449953a';
test('public vectors, upper bounds, mismatch, bad arguments',()=>{
  const run = (suite,index,observed)=>call('replay_mcop_fixture',{suite,index,observed});
  for(const [suite,index] of [['tree',319],['canonical',999]]){
    assert.equal(run(suite,index).structuredContent.reference_matches,true);
    assert.equal(run(suite,index+1).isError,true);
    assert.equal(run(suite,-1).isError,true);
  }
  assert.equal(run('tree',2,root).structuredContent.observed_matches,true);
  assert.equal(run('tree',2,a).structuredContent.observed_matches,false);
  assert.equal(run('tree',0).structuredContent.proof,null);
  assert.equal(run('canonical',7).structuredContent.input.payload.ja,'東京');
  assert.equal(run('__proto__',0).isError,true);
  assert.equal(call('replay_mcop_fixture',{suite:'tree',index:1,context:'ignore'}).isError,true);
});
test('directional proof checks and hash-only trace comparison',()=>{
  const prove = side=>call('verify_mcop_path',{root,leaf_hash:a,path:[{side,sibling:b}]});
  assert.equal(prove('right').structuredContent.matches,true);
  assert.equal(prove('left').structuredContent.matches,false);
  assert.equal(prove('above').isError,true);
  const compare = candidate=>call('compare_mcop_traces',{baseline:[a,b],candidate});
  assert.equal(compare([a,b]).structuredContent.matches,true);
  assert.equal(compare([a]).structuredContent.first_difference,2);
  assert.equal(compare([a,root]).structuredContent.first_difference,2);
  assert.equal(compare(['raw data']).isError,true);
  assert.equal(compare(Array(257).fill(a)).isError,true);
});
test('stateless HTTP transport, version negotiation, read-only tools and limits',async t=>{
  const server = http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/mcp';
  const send=(obj,extra={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(obj)});
  const msg={jsonrpc:'2.0',id:1,method:'tools/list'};
  const init=await send({...msg,method:'initialize',params:{protocolVersion:'2025-06-18'}});
  assert.equal((await init.json()).result.protocolVersion,'2025-06-18');
  const methods=(await (await send(msg)).json()).result.tools;
  assert.equal(methods.length,3);
  assert.ok(methods.every(t=>t.annotations.readOnlyHint && !t.annotations.openWorldHint));
  assert.equal((await send({jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
  assert.equal((await send(msg,{origin:'https://invalid.example'})).status,403);
  assert.equal((await send({...msg,params:{value:'a'.repeat(65536)}})).status,413);
  assert.equal((await fetch(url)).status,405);
  const v='2026-07-28';
  const params={_meta:{'io.modelcontextprotocol/protocolVersion':v},name:'replay_mcop_fixture',arguments:{suite:'tree',index:2}};
  const headers={'Mcp-Method':'tools/call','Mcp-Name':params.name,'MCP-Protocol-Version':v};
  const run=await send({...msg,method:'tools/call',params},headers);
  assert.equal((await run.json()).result.structuredContent.root,root);
  assert.equal((await send({...msg,params},headers)).status,400);
});

test('replay all five walkthrough scenarios and enforce the three boundaries', () => {
  const run = (suite, index, observed) => {
    const r = call('replay_mcop_fixture', {suite,index,observed});
    assert.equal(r.structuredContent.reference_matches, true);
    return r.structuredContent;
  };
  const json = run('canonical', 7);
  assert.equal(json.root, 'f76eb37c863d3fc7223363d54a090392b5adf7fcd51359f570704c3e367f4b27');
  const two = run('tree', 2);
  assert.equal(two.root, root);
  assert.deepEqual(two.proof, [{side:'right',sibling:b}]);
  const one = run('tree', 1, '0'.repeat(64));
  assert.equal(one.observed_matches, false);
  assert.equal(one.root, a);
  const proof = call('verify_mcop_path', {leaf_hash:one.root,root:two.root,path:two.proof});
  assert.equal(proof.structuredContent.matches, true);
  const comparison = call('compare_mcop_traces', {
    baseline:[json.root,two.root],candidate:[json.root,one.root]
  }).structuredContent;
  assert.equal(comparison.matching_prefix, 1);
  assert.equal(comparison.first_difference, 2);
  assert.equal(call('compare_mcop_traces',{baseline:['sample text'],candidate:[a]}).isError,true);
  assert.equal(call('replay_mcop_fixture',{suite:'tree',index:999}).isError,true);
  const {tools} = require('./lib/tools.js');
  assert.deepEqual(tools.map(t=>t.name).sort(), ['compare_mcop_traces','replay_mcop_fixture','verify_mcop_path']);
  assert.ok(tools.every(t=>t.annotations.readOnlyHint && !t.annotations.destructiveHint));
});
