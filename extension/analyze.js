/* The Analyze tab (developer mode): time, tokens, raw requests and replies, MCP messages, and a tool tester.
   It reads the same event list as the Ask tab. The short notes explain the idea behind each part. */
const note = t => `<div class="note">${t}</div>`;

/** One event as one line of text, for the page and the download. */
const eventLine = e => `${(e.t / 1000).toFixed(2).padStart(7)} s  round ${e.n}  ${e.type}  ` + (e.type === 'call' ? e.name + ' ' + JSON.stringify(e.args) : e.type === 'tool' ? e.name + ' ' + (e.ok ? 'ok, ' + e.ms + ' ms' : 'ERROR: ' + e.error) : e.type === 'query' ? plural(e.sent.length, 'message') : e.type === 'reply' ? e.ms + ' ms, ' + (e.finish || '') : e.type === 'wait' ? e.reason + ', ' + e.seconds + ' s' : e.type === 'approval' ? (e.auto ? 'automatic sending is on' : 'asked the user') : e.text || e.name || '').replace(/\s+/g, ' ');

function analyze() {
  if ($('analyze').hidden) return;
  const box = $('anRun'); if (!log) { box.innerHTML = '<section class="card"><p class="muted">No run yet. Ask the agent something on the Ask tab first.</p></section>'; return; }
  const open = new Set([...box.querySelectorAll('details[open]')].map(d => d.dataset.k)), scroll = box.querySelector('.log')?.scrollTop || 0;
  const ev = log.events, replies = ev.filter(e => e.type === 'reply'), steps = ev.filter(e => e.type === 'reply' || e.type === 'tool'), max = Math.max(1, ...steps.map(s => s.ms));
  const first = replies[0]?.usage?.promptTokenCount, last = replies.at(-1)?.usage?.promptTokenCount;
  const raw = (title, k, x) => `<details data-k="${k}"><summary>${title}</summary><pre>${json(x)}</pre></details>`;
  const lastQueries = [...new Map(ev.filter(e => e.type === 'query').map(e => [e.n, e])).values()];
  box.innerHTML = `
  <section class="card"><h2>Time per step</h2>${note('<b>LLM and harness.</b> Blue bars are Gemini thinking. Orange bars are our own code running tools. Gemini never runs a tool: it only names one. The time of <code>send_telegram</code> includes waiting for your OK.')}
    <div class="time">${steps.map(s => `<span class="l">${s.n}. ${s.type === 'reply' ? 'Gemini' : esc(s.name)}</span><span><span style="display:block;width:${s.ms / max * 100}%" class="t ${s.type === 'tool' ? (s.ok ? 'tool' : 'err') : ''}"></span></span><span class="n">${(s.ms / 1000).toFixed(2)} s</span>`).join('') || '<span class="muted">Waiting…</span>'}</div></section>
  <section class="card"><h2>Tokens per round</h2>${note(`<b>Working memory is the history.</b> Gemini forgets everything between calls, so each round sends it all again.${first && last > first ? ` In this run the input grew from ${first.toLocaleString()} to ${last.toLocaleString()} tokens.` : ''} That is why tools should return short results.`)}
    <div class="scroll"><table><tr><th>Round</th><th>Messages sent</th><th>Tokens in</th><th>Thinking</th><th>Tokens out</th><th>Cost</th></tr>${replies.map(r => { const u = r.usage || {}, c = DEGemini.cost(log.model, r.usage); return `<tr><td>${r.n}</td><td>${lastQueries.find(q => q.n === r.n)?.sent.length ?? ''}</td><td>${(u.promptTokenCount ?? 0).toLocaleString()}</td><td>${(u.thoughtsTokenCount ?? 0).toLocaleString()}</td><td>${(u.candidatesTokenCount ?? 0).toLocaleString()}</td><td>${c == null ? 'price unknown' : '$' + c.toFixed(5)}</td></tr>`; }).join('')}</table></div></section>
  <section class="card"><h2>Raw requests and replies</h2>${note('<b>Ask, Act, Add, Again.</b> Open two rounds and compare: the second request holds the first one, plus the tool call and its result. Pictures are shown as a short note here.')}
    ${lastQueries.map(q => { const r = replies.find(x => x.n === q.n); return `<h3 style="margin-top:12px">Round ${q.n}</h3>${raw(`Request (${plural(q.sent.length, 'message')})`, 'q' + q.n, DEAgent.buildBody({ contents: q.sent, system: log.system, declarations: log.tools.map(({ mcp, ...t }) => t), lastRound: q.lastRound }))}${r ? raw(`Reply (${esc(r.finish || 'no finish reason')})`, 'r' + q.n, r.parts) : ''}`; }).join('')}</section>
  <section class="card"><h2>MCP messages</h2>${note('<b>MCP is a common language for tools.</b> We say hello (<code>initialize</code>), ask what tools exist (<code>tools/list</code>) and use one (<code>tools/call</code>). Any agent can use any server that speaks it.')}
    ${(log.mcp || []).map((m, i) => `<details data-k="m${i}"><summary>${m.error ? '✗' : '✓'} <code>${esc(m.method)}</code> ${esc(m.request.params?.name || '')} <span class="muted">${m.ms} ms${m.status ? ' · HTTP ' + m.status : ''}</span></summary>${m.error ? `<p class="fail">${esc(m.error)}</p>` : ''}<pre>${json(m.request)}</pre><pre>${json(m.response ?? null)}</pre></details>`).join('') || '<p class="muted">Web search was off in this run.</p>'}</section>
  <section class="card"><h2>Event log</h2>${note('<b>Errors that teach.</b> A failed tool does not end the run. Its message goes back to Gemini, which can fix the input. Red lines are errors.')}
    <div class="log">${ev.map(e => `<div class="${e.ok === false ? 'e' : ''}">${esc(eventLine(e))}</div>`).join('')}${log.error ? `<div class="e">stopped: ${esc(log.error)}</div>` : ''}</div></section>`;
  for (const d of box.querySelectorAll('details')) d.open = open.has(d.dataset.k);
  const l = box.querySelector('.log'); if (l) l.scrollTop = scroll;
}
listeners.push(analyze);

/* ---------- downloads ---------- */
const withRun = f => () => { if (log) { $('anState').textContent = ''; f(); } else $('anState').textContent = 'No run yet.'; };
$('dlEvents').onclick = withRun(() => download(`drawnask-events-${stamp()}.txt`, [`DrawNAsk event log`, `Goal: ${log.goal}`, `Date: ${log.date}`, `Model: ${log.model}`, '', ...log.events.map(eventLine), ...(log.error ? ['stopped: ' + log.error] : [])].join('\n'), 'text/plain'));
$('dlAnalyze').onclick = withRun(async () => { const body = $('anRun').cloneNode(true); download(`drawnask-analyze-${stamp()}.html`, await page('DrawNAsk run: what happened inside', body.innerHTML), 'text/html'); });

/* ---------- open a saved log ---------- */
$('openLog').onclick = () => $('logFile').click();
$('logFile').onchange = async () => {
  const file = $('logFile').files[0]; $('logFile').value = ''; if (!file || controller) return;
  try {
    const l = JSON.parse(await file.text());
    if (!Array.isArray(l.events) || !Array.isArray(l.tools) || !l.goal) throw new Error('This is not a DrawNAsk log.');
    run = null; showLog({ ...l, session: null });
  } catch (e) { $('anRun').innerHTML = `<section class="card"><div class="fail">Could not open the file: ${esc(e.message)}</div></section>`; }
};

/* ---------- try one tool ---------- */
let bench = { ...DETools.TOOLS }, tryCtx = {}; // the context is kept, so find_offers, compare_prices and draw_answer can be tried one after another
const EXAMPLES = {
  read_my_drawings: () => ({ why: 'Test' }),
  find_offers: () => ({ why: 'Test', currency: 'INR', items: [{ id: 'Item-1', product: 'Tata Salt', size: 1, unit: 'kg' }] }),
  compare_prices: () => ({ why: 'Test', currency: 'INR', items: [{ id: 'Item-1', product: 'Small pack', price: 265.5, size: 250, unit: 'g' }, { id: 'Item-2', product: 'Big pack', price: 899, size: 1, unit: 'kg' }] }),
  calculate: () => ({ why: 'Test', expression: 'exp(0) + exp(1) + exp(1) + exp(2) + exp(3) + exp(5)' }),
  send_telegram: () => ({ why: 'Test', message: 'Test from DrawNAsk' }), draw_answer: () => ({ why: 'Test' }), read_cart: () => ({ why: 'Test' }),
};
const example = name => EXAMPLES[name]?.() || Object.fromEntries(Object.entries(bench[name].parameters.properties).filter(([k]) => bench[name].parameters.required.includes(k)).map(([k, v]) => [k, k === 'why' ? 'Test' : v.type === 'array' ? ['https://example.com'] : v.type === 'number' ? 3 : 'price of Tata Salt 1 kg in India']));
function pickTool() { const t = bench[$('tryTool').value]; $('tryDesc').textContent = t.description; $('tryInput').value = JSON.stringify(example($('tryTool').value), null, 2); $('trySchema').textContent = JSON.stringify(t.parameters, null, 2); $('tryOut').hidden = true; $('tryState').textContent = ''; }
function fillTools(name) { $('tryTool').replaceChildren(...Object.keys(bench).map(n => new Option(n, n))); if (name) $('tryTool').value = name; pickTool(); }
$('tryTool').onchange = pickTool; fillTools();
$('tryMcp').onclick = async () => {
  $('tryState').textContent = 'Connecting…';
  try { const w = await webTools(); bench = { ...DETools.TOOLS, ...w.tools }; fillTools(Object.keys(w.tools)[0]); $('tryState').textContent = 'Connected ✓'; } catch (e) { $('tryState').textContent = e.message; }
};
$('tryRun').onclick = async () => {
  if (controller) { $('tryState').textContent = 'Wait until the agent has finished.'; return; }
  let args; try { args = JSON.parse($('tryInput').value); } catch (e) { $('tryState').textContent = 'The input is not valid JSON: ' + e.message; return; }
  $('tryRun').disabled = true; $('tryState').textContent = 'Running…'; const name = $('tryTool').value, stopper = new AbortController();
  if (name === 'find_offers') { delete tryCtx.found; delete tryCtx.items; delete tryCtx.result; if (!client && saved.mcpOn !== false) await webTools().catch(() => {}); } if (name === 'compare_prices' && args.items) { delete tryCtx.found; delete tryCtx.items; }
  let attached = null; try { attached = cartItems(); } catch {}
  delete tryCtx.messageSent; Object.assign(tryCtx, { drawings, images, places, mark, cart: attached, ...shopAccess(stopper.signal), signal: stopper.signal, progress: t => { $('tryState').textContent = t; }, approve: approver(), telegram: { token: saved.tgToken, chatId: saved.tgChat } });
  const r = await DEAgent.runTool(bench, name, args, tryCtx);
  if (r.ok) { r.result = { ...r.result }; delete r.result[DETools.IMAGES]; delete r.result[DETools.TABLE]; }
  $('tryRun').disabled = false; $('tryState').textContent = `${r.ok ? '✓' : '✗ error'} ${r.ms} ms`; $('tryOut').hidden = false; $('tryOut').textContent = JSON.stringify(r.ok ? r.result : { error: r.error }, null, 2); showTab('analyze');
};
