/* A small MCP client. MCP is a common language for tools: any agent can use any server that speaks it.
   We talk to one server (Exa web search) in three steps:
     1. initialize   say hello and agree on a protocol version
     2. tools/list   ask the server which tools it has (names, descriptions, schemas)
     3. tools/call   run one of them
   Messages are JSON-RPC over HTTP POST. The server answers with plain JSON or with an event stream. */
(function (root) {
  const DEFAULT_URL = 'https://mcp.exa.ai/mcp';
  const TIMEOUT = 30000;

  /** Read the reply to message `id` from a JSON body or from an event stream. */
  async function readReply(res, id) {
    if (!/text\/event-stream/.test(res.headers.get('content-type') || '')) {
      const body = await res.json().catch(() => null);
      return Array.isArray(body) ? body.find(m => m.id === id) : body;
    }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      buf += done ? '\n\n' : dec.decode(value, { stream: true });
      const events = buf.split(/\r?\n\r?\n/); buf = events.pop();
      for (const ev of events) {
        const data = ev.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        let msg = null; try { msg = JSON.parse(data); } catch { continue; }
        if (msg.id === id) { reader.cancel().catch(() => {}); return msg; }
      }
      if (done) return null;
    }
  }

  /** onTrace gets every message we send and receive, for the Analyze tab. */
  function createClient({ url = DEFAULT_URL, key = '', onTrace = () => {} } = {}) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { 'x-api-key': key } : {}) };
    let nextId = 1;

    async function send(method, params, { notify = false, signal } = {}) {
      const id = notify ? undefined : nextId++, t0 = performance.now();
      const message = { jsonrpc: '2.0', ...(notify ? {} : { id }), method, ...(params ? { params } : {}) };
      const trace = { method, request: message };
      try {
        const limit = AbortSignal.timeout(TIMEOUT);
        let res;
        try { res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: signal ? AbortSignal.any([signal, limit]) : limit }); }
        catch (e) { if (signal?.aborted) throw e; throw new Error(e.name === 'TimeoutError' ? 'The web search server took too long.' : 'The web search server could not be reached.'); }
        trace.status = res.status;
        if (res.status === 429) throw new Error('The free web search limit is reached for now.');
        const session = res.headers.get('mcp-session-id'); if (session) headers['mcp-session-id'] = session;
        if (notify) { res.body?.cancel().catch(() => {}); return null; }
        const reply = await readReply(res, id); trace.response = reply;
        if (reply?.error) throw new Error(`The web search server refused "${method}": ${reply.error.message}`);
        if (!res.ok || !reply) throw new Error(`The web search server gave no usable answer (HTTP ${res.status}).`);
        return reply.result;
      } catch (e) { trace.error = e.message; throw e; }
      finally { trace.ms = Math.round(performance.now() - t0); onTrace(trace); }
    }

    return {
      url,
      /** Steps 1 and 2. Returns the server's name and tools. */
      async connect(signal) {
        const hello = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'browser-extension', version: '3.1' } }, { signal });
        headers['mcp-protocol-version'] = hello.protocolVersion;
        await send('notifications/initialized', null, { notify: true, signal });
        const { tools = [] } = await send('tools/list', {}, { signal });
        return { server: hello.serverInfo?.title || hello.serverInfo?.name || 'MCP server', tools };
      },
      /** Step 3. Returns the text the tool produced; a tool error becomes a normal Error. */
      async call(name, args, signal) {
        const result = await send('tools/call', { name, arguments: args }, { signal });
        const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
        if (result.isError) throw new Error(/rate limit/i.test(text) ? 'The free web search limit is reached for now.' : text.slice(0, 300) || 'The tool failed without a message.');
        return text;
      },
    };
  }

  const api = { DEFAULT_URL, createClient };
  if (typeof module !== 'undefined') module.exports = api; else root.DEMcp = api;
})(typeof self !== 'undefined' ? self : globalThis);
