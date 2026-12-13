// Stateless Streamable HTTP. No accounts, writable state or upstream tools.
const {tools, call, isObject} = require('../lib/tools.js');
const modern = '2026-07-28';
const legacy = ['2025-11-25','2025-06-18','2025-03-26'];
const supported = [modern,...legacy];
const serverInfo = {name:'mcop-reference',title:'MCOP Reference',version:'1.0.0'};
const capabilities = {tools:{listChanged:false}};
const limit = 64 * 1024;

module.exports = async function handler(req,res) {
  const h = req.headers;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  const end = status => {res.statusCode = status; res.end();};
  if (h.origin !== undefined && !['https://chatgpt.com','https://platform.openai.com',
      'https://mcop-reference.vercel.app'].includes(h.origin)) return end(403);
  if (req.method !== 'POST') {
    res.setHeader('Allow','POST');
    return end(405);
  }
  if (h['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return end(415);
  if (Number(h['content-length']) > limit) return end(413);
  let id = null;
  function send(status,data) {
    res.statusCode = status;
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.end(JSON.stringify({jsonrpc:'2.0',id,...data}));
  }
  const ok = result => send(200,{result});
  const error = (status,code,message,data) => send(status,{error:{code,message,data}});
  let msg;
  try {
    if (req.body !== undefined) {
      msg = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (Buffer.byteLength(JSON.stringify(msg)) > limit) return end(413);
    } else {
      const parts = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) return end(413);
        parts.push(chunk);
      }
      msg = JSON.parse(Buffer.concat(parts).toString('utf8'));
    }
  } catch {return error(400,-32700,'Parse error');}
  if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
      (msg.id !== undefined && typeof msg.id !== 'string' && !Number.isSafeInteger(msg.id)))
    return error(400,-32600,'Invalid request');
  const {method,params={}} = msg;
  id = msg.id ?? null;
  if (!isObject(params)) return error(400,-32602,'Invalid params');
  const version = h['mcp-protocol-version'];
  const declared = params._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (version && !supported.includes(version))
    return error(400,-32022,'Unsupported protocol version',{supported,requested:version});
  if (version === modern || declared === modern) {
    let name = h['mcp-name'];
    if (name?.startsWith('=?base64?') && name.endsWith('?='))
      name = Buffer.from(name.slice(9,-2),'base64').toString('utf8');
    if (declared !== version || h['mcp-method'] !== method ||
        (method === 'tools/call' && (!name || name !== params.name)))
      return error(400,-32020,'Header mismatch');
  }
  if (id === null) return end(method.startsWith('notifications/') ? 202 : 400);
  switch(method) {
    case 'server/discover': return ok({supportedVersions:supported,serverInfo,capabilities});
    case 'initialize': return ok({protocolVersion:legacy.includes(params.protocolVersion)
      ? params.protocolVersion : legacy[0],serverInfo,capabilities});
    case 'ping': return ok({});
    case 'tools/list': return ok({tools});
    case 'tools/call':
      if (!tools.some(t=>t.name===params.name)) return error(200,-32602,'Unknown tool');
      return ok(call(params.name,params.arguments ?? {}));
    default: return error(version === modern ? 404 : 200,-32601,'Method not found');
  }
};
