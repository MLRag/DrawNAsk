/* The step-by-step debugger (Analyze tab). It stops before and after every Gemini call and every tool,
   and shows the variables of the loop at that moment. A finished run can be stepped forwards and backwards. */
const Debug = (() => {
  const STOPS = ['query', 'reply', 'call', 'tool', 'final'];  // The loop of agent.js in short. `on` says at which step a line is highlighted.
  const CODE = [
    ['', 'history = [ goal ]'], ['', 'for (round = 1; round <= max_rounds; round++) {'],
    ['query', '  reply = askGemini(history, tools)  // ASK'],
    ['reply', '  tool_call = reply.functionCall  // decided'],
    ['final', '  if (!tool_call) return answer  // DONE'],
    ['call', '  tool_result = runTool(tool_name, tool_input)  // ACT'],
    ['tool', '  history.push(reply, tool_result)  // ADD, then AGAIN'], ['', '}'],
  ];
  const SAYS = {
    query: v => `Next: Gemini gets all ${v.history.length} messages of the history.`, reply: v => v.tool_name ? `Gemini answered. It wants ${v.tool_name}.` : 'Gemini answered without asking for a tool.',
    call: v => `Next: our code runs ${v.tool_name} with this input.`, tool: v => v.tool_error ? `${v.tool_name} returned an error. It goes into the history, so Gemini can correct itself.` : `${v.tool_name} is done. Its result goes into the history.`, final: () => 'The loop ends with this answer.',
  };
  let at = null, release = null, watch = '', open = new Set(['history']);
  const stops = () => log ? log.events.map((e, i) => STOPS.includes(e.type) ? i : -1).filter(i => i >= 0) : [];

  /** All variables of the loop after event number i, worked out from the event list. */
  function varsAt(i) {
    const ev = log.events.slice(0, i + 1), e = ev.at(-1), last = t => ev.findLast(x => x.type === t), q = last('query'), r = last('reply'), n = e.n;
    const done = ev.filter(x => x.type === 'tool' && x.n === n), replies = ev.filter(x => x.type === 'reply'), sum = k => replies.reduce((s, x) => s + (x.usage?.[k] || 0), 0);
    const history = structuredClone(q?.sent || []), asked = r?.n === n ? r.parts.filter(p => p.functionCall).map(p => p.functionCall) : [], now = e.type === 'call' || e.type === 'tool' ? e : null;
    if (e.type === 'tool') history.push({ role: 'model', parts: r.parts }, { role: 'user', parts: done.map(t => ({ functionResponse: { name: t.name, response: t.ok ? t.result : { error: t.error } } })) });
    const found = ev.findLast(x => x.type === 'tool' && x.name === 'find_offers' && x.table)?.table, result = ev.findLast(x => x.type === 'tool' && x.name === 'compare_prices' && x.table)?.table;
    return {
      round: n, max_rounds: DEAgent.MAX_ROUNDS, goal: log.goal, model: log.model, tools: (log.tools || []).map(t => t.name), history,
      reply: r?.n === n ? r.parts : null, tool_name: now?.name || (e.type === 'reply' && asked[0]?.name) || null, tool_input: now?.args || (e.type === 'reply' && asked[0]?.args) || null,
      tool_result: e.type === 'tool' && e.ok ? e.result : null, tool_error: e.type === 'tool' && !e.ok ? e.error : null,
      offers: found ? Object.fromEntries(Object.entries(found.found).map(([k, f]) => [k, f.offers.map(o => ({ shop: o.shop, size: DEOffers.sizeText(o.size), price: o.price, confirmed: o.confirmed, note: o.note }))])) : null,
      winner: result ? DEOffers.summary(result) : null, step_ms: e.ms ?? null, tokens_in: sum('promptTokenCount'), tokens_out: sum('candidatesTokenCount') + sum('thoughtsTokenCount'), answer: e.type === 'final' ? e.text : null,
    };
  }
  /** Read a path such as history[2].parts[0]. No eval: only names, dots and [numbers]. */
  function look(vars, path) {
    const keys = path.match(/[A-Za-z_][\w-]*|\d+/g) || []; if (!/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*|\[\d+\])*$/.test(path.trim())) return 'Write a name or path, e.g. history[2].parts[0]';
    let v = vars; for (const k of keys) { if (v === null || v === undefined || !Object.hasOwn(Object(v), k)) return 'not set at this step'; v = v[k]; } return v;
  }
  const kind = v => Array.isArray(v) ? `Array(${v.length})` : v && typeof v === 'object' ? `{ ${Object.keys(v).slice(0, 4).join(', ')}${Object.keys(v).length > 4 ? ', …' : ''} }` : '';
  function tree(v, path) {
    if (v === null || v === undefined) return '<i class="nil">null</i>';
    if (typeof v !== 'object') return `<span class="v-${typeof v}">${esc(typeof v === 'string' ? JSON.stringify(v) : v)}</span>`;
    if (!Object.keys(v).length) return esc(JSON.stringify(v));
    return `<details data-p="${esc(path)}" ${open.has(path) ? 'open' : ''}><summary>${esc(kind(v))}</summary>${open.has(path) ? Object.entries(v).map(([k, x]) => `<div class="kid"><b>${esc(k)}</b>: ${tree(x, path + '.' + k)}</div>`).join('') : ''}</details>`;
  }
  function render() {
    if ($('analyze').hidden) return; const list = stops(), box = $('debug');
    $('dbgStep').disabled = $('dbgGo').disabled = !release; $('dbgStop').disabled = !controller; $('dbgFirst').hidden = !!controller;
    if (!list.length) { box.innerHTML = '<p class="muted">No steps yet. Switch on "Pause at every step" and click <b>Start with the debugger</b>, or step through a finished run.</p>'; $('dbgBack').disabled = $('dbgNext').disabled = true; $('dbgAt').textContent = ''; return; }
    const i = at !== null && list.includes(at) ? at : list.at(-1), pos = list.indexOf(i), e = log.events[i], vars = varsAt(i), before = pos ? varsAt(list[pos - 1]) : {};
    $('dbgBack').disabled = pos === 0; $('dbgNext').disabled = pos === list.length - 1; $('dbgAt').textContent = `Step ${pos + 1} of ${list.length}${release && pos === list.length - 1 ? ', paused' : ''}`;
    const line = e.type; const scroll = box.querySelector('.vars')?.scrollTop || 0;
    box.innerHTML = `<p class="say"><b>Round ${e.n}.</b> ${esc(SAYS[e.type](vars))}</p><div class="dbg"><pre class="code">${CODE.map(([t, c]) => `<span class="${t === line ? 'cur' : ''}">${t === line ? '▶' : ' '} ${esc(c)}</span>`).join('')}</pre>
      <div class="vars">${watch ? `<div class="var watch"><b>${esc(watch)}</b> ${tree(look(vars, watch), 'watch')}</div>` : ''}${Object.entries(vars).map(([k, v]) => `<div class="var ${JSON.stringify(v) !== JSON.stringify(before[k]) ? 'new' : ''}"><b>${k}</b> ${tree(v, k)}</div>`).join('')}</div></div>`;
    box.querySelector('.vars').scrollTop = scroll;
    box.querySelectorAll('details').forEach(d => { d.querySelector('summary').onclick = ev => { ev.preventDefault(); const p = d.dataset.p; open.has(p) ? open.delete(p) : open.add(p); render(); }; });
  }
  const move = by => { const l = stops(), p = l.indexOf(at !== null && l.includes(at) ? at : l.at(-1)); at = l[Math.max(0, Math.min(l.length - 1, p + by))]; render(); };
  const step = () => { at = null; release?.(); };
  /** Called by the agent loop after each step. Waits here until you click Step or Continue. */
  const gate = signal => e => !$('stepMode').checked || !STOPS.includes(e.type) || e.type === 'final' ? undefined : new Promise((resolve, reject) => {
    const end = f => { release = null; $('next').hidden = true; $('status').textContent = 'Working…'; signal.removeEventListener('abort', stop); render(); f(); };
    const stop = () => end(() => reject(new DOMException('Stopped', 'AbortError')));
    at = null; release = () => end(resolve); $('next').hidden = false; $('status').textContent = `Paused in round ${e.n}: ${{ query: 'before asking Gemini', reply: 'Gemini has answered', call: 'before running ' + e.name, tool: e.name + ' is done' }[e.type]}.`;
    signal.addEventListener('abort', stop, { once: true }); render();
  });
  $('next').onclick = $('dbgStep').onclick = step; $('dbgGo').onclick = () => { $('stepMode').checked = false; step(); };
  $('stepMode').onchange = () => { if (!$('stepMode').checked) release?.(); };
  $('dbgStop').onclick = () => controller?.abort(); $('dbgBack').onclick = () => move(-1); $('dbgNext').onclick = () => move(1);
  $('dbgStart').onclick = () => { if (controller) return; $('stepMode').checked = true; at = null; go(false); };
  $('dbgFirst').onclick = () => { at = stops()[0] ?? null; render(); };
  $('watch').oninput = () => { watch = $('watch').value.trim(); render(); };
  listeners.push(render);
  return { gate, render, varsAt, look, reset: () => { at = null; } };
})();
