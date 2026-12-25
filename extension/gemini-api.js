/* Gemini Flash: streaming call + "validate, retry once with the error" loop.
   Uses Gemini's REST API directly (no SDK): models list, and streamGenerateContent with Server-Sent Events. */
(function (root) {
  const BASE = 'https://generativelanguage.googleapis.com/v1beta/';

  // Paid-tier list prices, USD per 1 million text tokens (input / output; output includes thinking tokens).
  // Source: Google's pricing page aistudio.google.com/docs/pricing (checked 17 Dec 2026).
  // Models not in this table show "price unknown" instead of a guess.
  const PRICES = {
    'gemini-3.5-flash-lite': { input: 0.30, output: 2.50 },
    'gemini-3.1-flash-lite': { input: 0.25, output: 1.50 },
    'gemini-3-flash-preview': { input: 0.50, output: 3.00 },
    'gemini-3.6-flash': { input: 0.75, output: 3.75 },
    'gemini-3.8-flash': { input: 0.75, output: 3.75 },
    'gemini-2.5-flash-lite': { input: 0.10, output: 0.40 },
  };
  /** cost = input tokens × input price / 1M + (output + thinking tokens) × output price / 1M */
  function cost(model, u) {
    const p = PRICES[model]; if (!p || !u) return null;
    return ((u.promptTokenCount || 0) * p.input + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * p.output) / 1e6;
  }

  /** Ask Google which models this key can use; keep text models that support generateContent. */
  async function listModels(key) {
    const res = await fetch(BASE + 'models?pageSize=1000', { headers: { 'x-goog-api-key': key } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error?.message || `HTTP ${res.status}`);
    return (body.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }))
      .filter(m => /^gemini-/.test(m.id) && !/(tts|image|embedding|live|audio|transcribe|robotics|translate|decision|computer)/.test(m.id))
      .sort((a, b) => (/flash/.test(b.id) - /flash/.test(a.id)) || b.id.localeCompare(a.id));
  }

  /** One streamed request. onDelta(text) is called for every chunk as it arrives. */
  async function streamGemini({ key, model, contents, schema, onDelta, signal, onWait }) {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: 'Reply with one JSON object that follows the given JSON Schema exactly. No markdown.' }] },
      contents,
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
    });
    let t0, res;
    for (let tries = 0; ; tries++) {
      t0 = performance.now();
      res = await fetch(`${BASE}models/${model}:streamGenerateContent?alt=sse`, { method: 'POST', signal, body, headers: { 'content-type': 'application/json', 'x-goog-api-key': key } });
      // Free-tier rate limit (HTTP 429): wait as long as Gemini asks, then send the same request again (max 3 times).
      if (res.status !== 429 || tries === 3) break;
      const err = await res.json().catch(() => ({}));
      const wait = parseFloat((err.error?.details || []).find(d => d.retryDelay)?.retryDelay) || 20;
      onWait?.(wait); await new Promise(r => setTimeout(r, wait * 1000 + 500));
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', usage = null, firstTokenMs = null;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {           // one SSE event per blank line
        const event = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!data) continue;
        const chunk = JSON.parse(data);
        const piece = (chunk.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
        if (piece) { if (firstTokenMs === null) firstTokenMs = performance.now() - t0; text += piece; onDelta?.(piece); }
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
      }
    }
    return { text, usage, firstTokenMs, latencyMs: performance.now() - t0 };
  }

  /**
   * Ask Gemini for JSON that matches `schema`. Every reply is validated.
   * If it fails, ONE retry is sent that contains the validation errors.
   * onEvent(name, data): 'attempt' {n}, 'delta' {n, text}, 'checked' {n, ...check}, 'retry' {message}.
   */
  async function askWithRetry({ key, model, prompt, schema, onEvent = () => {}, signal }) {
    const MAX_RETRIES = 1;
    const contents = [{ role: 'user', parts: [{ text: prompt + '\n\nJSON Schema:\n' + JSON.stringify(schema) }] }];
    const attempts = [], t0 = performance.now();
    for (let n = 1; n <= 1 + MAX_RETRIES; n++) {
      onEvent('attempt', { n, of: 1 + MAX_RETRIES });
      let r;
      try { r = await streamGemini({ key, model, contents, schema, signal, onDelta: text => onEvent('delta', { n, text }), onWait: sec => onEvent('wait', { n, sec }) }); }
      catch (e) { if (e.name === 'AbortError') throw e; attempts.push({ n, apiError: e.message }); onEvent('checked', attempts.at(-1)); break; } // API errors are not retried
      const check = DEValidate.checkReply(schema, r.text);
      attempts.push({ n, ...r, ...check, cost: cost(model, r.usage) });
      onEvent('checked', attempts.at(-1));
      if (check.valid || n > MAX_RETRIES) break;
      const message = 'Your previous reply failed JSON Schema validation.\nErrors:\n- ' + check.errors.join('\n- ') + '\nReturn the corrected JSON only.';
      onEvent('retry', { message, retry: n, of: MAX_RETRIES });
      contents.push({ role: 'model', parts: [{ text: r.text || '(empty)' }] }, { role: 'user', parts: [{ text: message }] });
    }
    const last = attempts.at(-1);
    return {
      model, attempts, ok: !!last.valid, value: last.valid ? last.value : null, apiError: last.apiError || null,
      validJsonFirstTry: !!attempts[0].validJson, validFirstTry: !!attempts[0].valid,
      retries: attempts.length - 1, maxRetries: MAX_RETRIES,
      latencyMs: performance.now() - t0, firstTokenMs: attempts[0].firstTokenMs ?? null,
      cost: attempts.some(a => a.cost == null && !a.apiError) ? null : attempts.reduce((s, a) => s + (a.cost || 0), 0),
    };
  }

  root.DEGemini = { PRICES, cost, listModels, streamGemini, askWithRetry };
})(typeof self !== 'undefined' ? self : globalThis);
