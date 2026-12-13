const $ = id => document.getElementById(id);
const a='96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7';
const b='b413f47d13ee2fe6c845b2ee141af81de858df4ec549a58b7970bb96645bc8d2';
const root='a20bf9a7cc2dc8a08f5f415a71b19f6ac427bab54d24eec868b5d3103449953a';
const hash=v=>/^[a-f0-9]{64}$/i.test(v);
const checks={
  replay_mcop_fixture:'<label>Suite<select id="suite"><option value="canonical">Canonical JSON</option><option value="tree">Merkle tree</option></select></label><label>Case index <span id="range">(0–999)</span><input id="index" type="number" required min="0" max="999" value="7"></label><label>Observed SHA-256 (optional)<input id="observed" placeholder="64 hexadecimal characters" maxlength="64" pattern="[a-fA-F0-9]{64}"></label>',
  compare_mcop_traces:'<label>Baseline · one hash per line<textarea id="baseline" rows="4" required>'+a+'\n'+b+'</textarea></label><label>Candidate · one hash per line<textarea id="candidate" rows="4" required>'+a+'\n'+root+'</textarea></label>',
  verify_mcop_path:'<label>Leaf hash<input id="leaf_hash" required value="'+a+'"></label><label>Expected root<input id="root" required value="'+root+'"></label><label>Path · one side and hash per line<textarea id="path" rows="4">right '+b+'</textarea></label>'
};
function loadForm(){
  $('fields').innerHTML=checks[$('action').value];
  if($('suite')) $('suite').onchange=()=>{
    const max=$('suite').value==='tree'?319:999;
    $('range').textContent='(0–'+max+')';
    $('index').max=max;
    $('index').value=max===319?2:7;
  };
}
function inputs(){
  if($('suite')){
    const result={suite:$('suite').value,index:Number($('index').value)};
    if($('observed').value) result.observed=$('observed').value;
    return result;
  }
  if($('baseline')){
    const list=id=>{
      const values=$(id).value.trim().split(/\s+/);
      if(values.length>256 || !values.every(hash)) throw Error('Use 1–256 hexadecimal SHA-256 hashes in each list.');
      return values;
    };
    return {baseline:list('baseline'),candidate:list('candidate')};
  }
  const leaf_hash=$('leaf_hash').value.trim(),root=$('root').value.trim();
  if(!hash(leaf_hash)||!hash(root)) throw Error('Check that both hashes have 64 hexadecimal digits.');
  const path=$('path').value.trim().split(/\n/).filter(Boolean).map(line=>{
    const match=line.trim().match(/^(left|right)\s+([a-f0-9]{64})$/i);
    if(!match) throw Error('Use left or right followed by one hexadecimal SHA-256 hash per line.');
    return {side:match[1].toLowerCase(),sibling:match[2]};
  });
  return {leaf_hash,root,path};
}
async function submit(event){
  event.preventDefault();
  const name=$('action').value;
  $('run').disabled=$('action').disabled=true;
  $('hash').textContent=$('result').textContent='';
  $('source').hidden=true;
  $('copy').disabled=true;
  $('title').textContent='Checking…';
  $('summary').textContent='';
  try {
    const body={jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:inputs()}};
    const res=await fetch('/mcp',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify(body)});
    if(!res.ok) throw Error('The service returned HTTP '+res.status+'.');
    const {result}=await res.json();
    if(!result||result.isError) throw Error('Check the input format and try again.');
    const d=result.structuredContent;
    $('result').textContent=JSON.stringify(d,null,2);
    $('copy').disabled=false;
    $('hash').textContent=d.root||d.computed_root||'';
    if(d.reference){
      $('source').href=d.reference;
      $('source').hidden=false;
      $('title').textContent=!d.reference_matches?'Reference mismatch':d.observed_matches===false?'Observed hash differs':'Reference matched';
      $('summary').textContent=(d.suite==='canonical'?'Canonical JSON':'Merkle tree')+' · Case '+d.index+' · SHA-256';
    }else if(d.levels!==undefined){
      $('title').textContent=d.matches?'Proof matched':'Proof mismatch';
      $('summary').textContent='Computed root after '+d.levels+' path step(s)';
    }else{
      $('title').textContent=d.matches?'Sequences match':'First difference at step '+d.first_difference;
      $('summary').textContent=d.matching_prefix+' matching initial steps. Baseline length '+d.baseline_count+', candidate length '+d.candidate_count+'.';
    }
  } catch(e) {
    $('title').textContent='Check incomplete';
    $('summary').textContent=e.message;
  } finally { $('run').disabled=$('action').disabled=false; }
}
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('result').textContent);$('copy').textContent='Copied';}catch{$('copy').textContent='Select the JSON to copy';}setTimeout(()=>$('copy').textContent='Copy result',1800)};
$('check').onsubmit=submit;
$('action').onchange=()=>{loadForm();$('check').requestSubmit()};
loadForm();$('check').requestSubmit();
