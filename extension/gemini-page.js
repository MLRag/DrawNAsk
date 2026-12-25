/* Ask Gemini page: key, model, explain a recording, benchmark. */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const secs = ms => ms == null ? '–' : (ms / 1000).toFixed(2) + ' s';
const usd = x => x == null ? 'price unknown' : '$' + x.toFixed(6);
let SCHEMA, controller = null;

function download(name, text, type = 'application/json') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
}
async function key() {
  const k = $('key').value.trim();
  if (!k) { $('key').focus(); throw new Error('Paste your Gemini API key in step 1 first.'); }
  return k;
}

/* ---------- 1. key + model ---------- */
const PREFERRED = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']; // default pair for the benchmark
const priceText = id => { const p = DEGemini.PRICES[id]; return p ? `$${p.input} / 1M input tokens, $${p.output} / 1M output tokens` : 'price unknown'; };
async function loadModels() {
  const k = $('key').value.trim(); if (!k) return;
  $('modelsState').textContent = 'Asking Google…';
  let models;
  try { models = await DEGemini.listModels(k); }
  catch (e) { $('modelsState').innerHTML = `<span class="badge bad">${esc(e.message)}</span>`; return; }
  const { geminiModel } = await chrome.storage.local.get('geminiModel');
  for (const sel of [$('model'), $('benchA'), $('benchB')]) {
    sel.innerHTML = '';
    for (const m of models) sel.add(new Option(`${m.label} (${m.id})`, m.id));
  }
  const ids = models.map(m => m.id), pick = (want, fallback) => ids.includes(want) ? want : fallback;
  $('model').value = pick(geminiModel, pick(PREFERRED[0], ids[0]));
  $('benchA').value = pick(PREFERRED[0], ids[0]);
  $('benchB').value = pick(PREFERRED[1], ids.find(x => x !== $('benchA').value) || ids[0]);
  $('modelsState').textContent = `${models.length} models available to your key`;
  showPrice();
}
(async () => {
  const s = await chrome.storage.local.get(['geminiKey']);
  $('key').value = s.geminiKey || ''; $('keyState').textContent = s.geminiKey ? 'Saved ✓' : '';
  loadModels();
})();
$('showKey').onclick = () => { $('key').type = $('key').type === 'password' ? 'text' : 'password'; };
$('saveKey').onclick = async () => { await chrome.storage.local.set({ geminiKey: $('key').value.trim() }); $('keyState').textContent = 'Saved ✓'; loadModels(); };
$('reload').onclick = loadModels;
$('model').onchange = () => { chrome.storage.local.set({ geminiModel: $('model').value }); showPrice(); };
function showPrice() { $('price').textContent = $('model').value ? 'Price of the selected model: ' + priceText($('model').value) + '.' : ''; }

/* ---------- 2. explain a recording ---------- */
async function loadSessions() {
  SCHEMA = await (await fetch('session-schema.json')).json();
  $('schemaView').textContent = JSON.stringify(SCHEMA, null, 2);
  const sessions = (await dbAll('sessions')).sort((a, b) => b.start - a.start);
  const want = new URLSearchParams(location.search).get('session');
  for (const s of sessions) $('session').add(new Option(new Date(s.start).toLocaleString(), s.id));
  if (!sessions.length) $('session').add(new Option('No recordings yet', ''));
  if (want && sessions.some(s => s.id === want)) $('session').value = want;
  showBenchPlan();
}
loadSessions();

async function buildRecord(sessionId) {
  const [takes, captures, events, session] = await Promise.all([dbAll('takes', sessionId), dbAll('captures', sessionId), dbAll('events', sessionId), dbGet('sessions', sessionId)]);
  const done = takes.filter(t => t.durationMs > 0);
  const ctx = DEMap.buildContext({ session, events, takes: done, captures });
  const { question = '', lang = 'en-IN' } = await chrome.storage.local.get(['question', 'lang']);
  const files = { audio: Object.fromEntries(done.map(t => [t.id, `audio/recording-${t.n}.webm`])) };
  const mdFor = q => DEMap.contextMarkdown(ctx, files, q);
  return { record: DERecord.buildRecord(ctx, { question, lang }), md: mdFor(question), mdFor };
}

function attemptBox(n, of) {
  const d = document.createElement('div'); d.className = 'attempt';
  d.innerHTML = `<b>${n === 1 ? 'Attempt 1' : `Retry ${n - 1} of ${of - 1}`}</b> <span class="badge run">streaming…</span><pre class="live"></pre><div class="res"></div>`;
  $('attempts').append(d); return d;
}
function showCheck(box, a) {
  box.querySelector('pre').classList.remove('live');
  const badge = box.querySelector('.badge');
  if (a.apiError) { badge.className = 'badge bad'; badge.textContent = 'Gemini error'; box.classList.add('fail'); box.querySelector('.res').innerHTML = `<ul class="errors"><li>${esc(a.apiError)}</li></ul>`; return; }
  badge.className = 'badge ' + (a.valid ? 'ok' : 'bad');
  badge.textContent = a.valid ? '✓ valid JSON, matches schema' : a.validJson ? '✗ valid JSON, schema errors' : '✗ not valid JSON';
  box.classList.add(a.valid ? 'good' : 'fail');
  box.querySelector('.res').innerHTML = (a.errors.length ? `<ul class="errors">${a.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '') +
    `<div class="metrics">First token <b>${secs(a.firstTokenMs)}</b> · total <b>${secs(a.latencyMs)}</b> · tokens in/out/thinking <b>${a.usage?.promptTokenCount ?? '–'}/${a.usage?.candidatesTokenCount ?? '–'}/${a.usage?.thoughtsTokenCount ?? 0}</b> · cost <b>${usd(a.cost)}</b></div>`;
}

$('ask').onclick = async () => {
  const sessionId = $('session').value;
  $('attempts').innerHTML = ''; $('final').innerHTML = ''; $('status').innerHTML = '';
  if (!sessionId) { $('status').textContent = 'Record something first.'; return; }
  let k; try { k = await key(); } catch (e) { $('status').innerHTML = `<span class="badge bad">${esc(e.message)}</span>`; return; }
  if (!$('model').value) { $('status').innerHTML = '<span class="badge bad">Load your models first (step 1).</span>'; return; }
  const { record, md } = await buildRecord(sessionId);
  $('facts').textContent = `${record.Pages.map(p => p.Page_Title || p.Mode).join(' + ')} · ${record.Drawings.length} drawings (${record.Drawings.map(d => d.ID).join(', ') || 'none'}) · ${record.Session.Duration_Seconds}s recorded`;
  // Gemini writes only each drawing's Meaning + the Answer; the extension fills the rest.
  const partSchema = DERecord.geminiPartSchema(SCHEMA, record);
  let box = null;
  $('ask').disabled = true; $('stop').disabled = false; controller = new AbortController();
  try {
    const r = await DEGemini.askWithRetry({
      key: k, model: $('model').value, schema: partSchema, prompt: DERecord.geminiPrompt(record, md), signal: controller.signal,
      onEvent: (ev, d) => {
        if (ev === 'attempt') box = attemptBox(d.n, d.of);
        if (ev === 'delta') { const pre = box.querySelector('pre'); pre.textContent += d.text; pre.scrollTop = pre.scrollHeight; }
        if (ev === 'checked') showCheck(box, d);
        if (ev === 'wait') $('status').innerHTML = `<span class="badge run">rate limit: waiting ${Math.round(d.sec)} s</span>`;
        if (ev === 'retry') box.insertAdjacentHTML('afterend', `<div class="retrymsg"><b>Sent back to Gemini (retry ${d.retry} of ${d.of}):</b>\n${esc(d.message)}</div>`);
      },
    });
    $('status').innerHTML = `<span class="badge ${r.ok ? 'ok' : 'bad'}">${r.ok ? '✓ Gemini reply valid' : '✗ Gemini reply invalid'}</span> <span class="muted">retries used ${r.retries} of ${r.maxRetries} · ${secs(r.latencyMs)} · ${usd(r.cost)}</span>`;
    if (!r.ok) {
      const last = r.attempts.at(-1);
      const why = last.apiError ? [last.apiError] : (last.errors || []);
      $('final').innerHTML = `<div class="failbox"><b>${last.apiError ? 'Gemini error (API errors are not retried):' : `Validation failed after ${r.retries} ${r.retries === 1 ? 'retry' : 'retries'}:`}</b><ul class="errors">${why.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>`;
      return;
    }
    const { record: full, problems } = DERecord.mergeRecord(record, r.value);
    const errors = [...problems, ...DEValidate.validate(SCHEMA, full)];
    $('final').innerHTML = `<h2 style="margin-top:14px">Session JSON ${errors.length ? `<span class="badge bad">✗ ${esc(errors.join('; '))}</span>` : '<span class="badge ok">✓ matches session-schema.json</span>'}</h2>
      <div class="row"><button id="dlJson">⬇ Download JSON</button><button id="copyJson">Copy</button></div><pre>${esc(JSON.stringify(full, null, 2))}</pre>`;
    $('dlJson').onclick = () => download('draw-explain-session.json', JSON.stringify(full, null, 2));
    $('copyJson').onclick = () => navigator.clipboard.writeText(JSON.stringify(full, null, 2));
  } catch (e) {
    $('status').innerHTML = `<span class="badge bad">${e.name === 'AbortError' ? 'Stopped' : esc(e.message)}</span>`;
  } finally { $('ask').disabled = false; $('stop').disabled = true; }
};
$('stop').onclick = () => controller?.abort();

/* ---------- 3. benchmark ---------- */
let BENCH_MODELS = [];
// Every task ends as exactly one of: pass, schema error, wrong answer, API error.
const outcome = r => r.apiError ? 'API error' : !r.ok ? 'schema error' : r.success ? 'pass' : 'wrong answer';
const pct = (a, n) => n ? Math.round(100 * a / n) + '%' : '–';
function summarise(rows, model) {
  const r = rows.filter(x => x.model === model), n = r.length, answered = r.filter(x => !x.apiError);
  const avg = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  const count = o => r.filter(x => outcome(x) === o).length;
  return { model, tasks: n, success: count('pass'), failed: n - count('pass'),
    failSchema: count('schema error'), failWrong: count('wrong answer'), failApi: count('API error'),
    validJson: r.filter(x => x.validFirstTry).length, validAfterRetry: r.filter(x => x.ok).length,
    retried: r.filter(x => x.retries).length,
    avgLatencyMs: avg(answered.map(x => x.latencyMs)),
    totalCost: answered.some(x => x.cost == null) ? null : answered.reduce((s, x) => s + (x.cost || 0), 0) };
}
const money = c => c == null ? 'price unknown' : '$' + c.toFixed(5);
const failText = s => s.failed ? `${s.failed} (schema ${s.failSchema} · wrong ${s.failWrong} · API ${s.failApi})` : '0';
const cellText = r => !r ? '' : r.apiError ? 'FAIL, API error: ' + r.apiError
  : `${outcome(r) === 'pass' ? 'PASS' : 'FAIL, ' + outcome(r)}${r.retries ? ' (retried)' : ''}, ${secs(r.latencyMs)}`;

function markdown(report) {
  const M = report.models, n = report.tasks.length;
  const L = ['# Benchmark results', '', `Date: ${report.date}  `, `Recording: ${report.recording || ''}  `, `Questions: ${n} · models: ${M.join(', ')} · schema validation with 1 retry (the retry includes the error list)`, '',
    'Valid JSON = the reply parses as JSON and passes the schema check (validate.js). Cost = input tokens × input price / 1M + (output + thinking tokens) × output price / 1M (Google paid-tier list prices).', '',
    `| Model | Success | Failed (reason) | Valid JSON (1st try) | Valid JSON (after retry) | Needed retry | Avg latency | Cost (${n} tasks) |`, '|---|---|---|---|---|---|---|---|'];
  for (const s of report.summary) L.push(`| ${s.model} | ${s.success}/${s.tasks} (${pct(s.success, s.tasks)}) | ${failText(s)} | ${pct(s.validJson, s.tasks)} | ${pct(s.validAfterRetry, s.tasks)} | ${s.retried} | ${secs(s.avgLatencyMs)} | ${money(s.totalCost)} |`);
  L.push('', '## Per task', '');
  for (const t of report.tasks) {
    L.push(`### ${t.title}`, '', '**Question:** ' + (t.question || ''), '', '**Expected:** ' + (t.expected || ''), '');
    for (const m of M) {
      const r = report.rows.find(x => x.model === m && x.task === t.id);
      if (!r) continue;
      L.push(`- **${m}**: ${cellText(r)}`);
      if (r.finalErrors?.length) L.push('  - Validation failed after 1 retry: ' + r.finalErrors.join('; '));
      if (r.misses?.length) L.push('  - Missed: ' + r.misses.join('; '));
      if (r.firstErrors?.length) L.push('  - 1st try errors: ' + r.firstErrors.join('; '));
      if (r.answer !== undefined && r.answer !== null) L.push('  - Output: `' + JSON.stringify(r.answer) + '`');
    }
    L.push('');
  }
  return L.join('\n') + '\n';
}

function resultBlock(r) {
  if (!r) return '<p class="muted">not run</p>';
  const o = outcome(r);
  return `<span class="badge ${o === 'pass' ? 'ok' : 'bad'}">${o === 'pass' ? '✓ pass' : '✗ ' + esc(o)}</span>
    <span class="muted">${r.retries ? 'retried 1 of 1 · ' : ''}${r.apiError ? "no reply" : secs(r.latencyMs) + " · " + esc(money(r.cost))}</span>
    ${r.apiError ? `<div class="errors">${esc(r.apiError)}</div>` : ''}
    ${r.finalErrors?.length ? `<div class="failbox"><b>Validation failed after 1 retry:</b><ul class="errors">${r.finalErrors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
    ${r.misses?.length ? `<div class="muted">Missed:</div><ul class="errors">${r.misses.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    ${r.firstErrors?.length ? `<div class="muted">1st try errors:</div><ul class="errors">${r.firstErrors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    ${r.answer != null ? `<pre>${esc(JSON.stringify(r.answer, null, 2))}</pre>` : ''}`;
}

function renderBench(report) {
  const S = report.summary, M = report.models, n = report.tasks.length;
  $('benchOut').innerHTML = `
    <table><tr><th>Model</th><th class="n">Success</th><th>Failed (reason)</th><th class="n">Valid JSON (1st try)</th><th class="n">Valid JSON (after retry)</th><th class="n">Needed retry</th><th class="n">Avg latency</th><th class="n">Cost (${n} tasks)</th></tr>
    ${S.map(s => `<tr><td>${esc(s.model)}</td><td class="n">${s.success}/${s.tasks} (${pct(s.success, s.tasks)})</td><td>${esc(failText(s))}</td><td class="n">${pct(s.validJson, s.tasks)}</td><td class="n">${pct(s.validAfterRetry, s.tasks)}</td><td class="n">${s.retried}</td><td class="n">${secs(s.avgLatencyMs)}</td><td class="n">${money(s.totalCost)}</td></tr>`).join('')}</table>
    <p class="muted"><b>Valid JSON</b> = the reply parses as JSON and passes the schema check in validate.js. Failed reasons: <b>schema error</b> = reply still broke the schema after 1 retry · <b>wrong answer</b> = valid JSON but the answer misses a key point (listed under the question) · <b>API error</b> = Google refused the call (e.g. high demand, rate limit). API errors are not retried.</p>
    <div class="row"><button id="dlMd">⬇ Results (.md)</button><button id="dlRes">⬇ Full results (.json)</button><span class="muted">${esc(report.date)}</span></div>
    ${report.record ? `<details><summary class="muted">Recording used: ${esc(report.recording || '')}</summary><pre>${esc(JSON.stringify(report.record, null, 2))}</pre></details>` : ''}
    <h3>Per question: what a good answer must cover, output</h3>
    ${report.tasks.map(t => {
      const rs = M.map(m => report.rows.find(r => r.model === m && r.task === t.id));
      const marks = rs.map(r => r ? (outcome(r) === 'pass' ? '✓' : '✗') : '·').join(' ');
      return `<details class="task"><summary><b>${esc(t.title)}</b> <span class="muted">${marks}</span></summary>
        <div class="muted">Question about your recording</div><div class="retrymsg">${esc(t.question || '')}</div>
        <div class="muted">Expected</div><div><b>${esc(t.expected || '')}</b></div>
        <table><tr>${M.map(m => `<th>${esc(m)}</th>`).join('')}</tr><tr>${rs.map(r => `<td style="width:${Math.floor(100 / M.length)}%">${resultBlock(r)}</td>`).join('')}</tr></table>
      </details>`;
    }).join('')}`;
  $('dlMd').onclick = () => download('benchmark-results.md', markdown(report), 'text/markdown');
  $('dlRes').onclick = () => download('benchmark-results.json', JSON.stringify(report, null, 2));
}
chrome.storage.local.get('lastBenchmark').then(s => { if (s.lastBenchmark?.models) renderBench(s.lastBenchmark); });
// The benchmark asks questions about the recording picked in step 2.
const recFacts = record => `${$('session').selectedOptions[0]?.text || ''} · ${record.Pages.map(p => p.Page_Title || p.Mode).join(' + ')} · ${record.Drawings.length} drawings (${record.Drawings.map(d => d.ID).join(', ') || 'none'})`;
async function benchTasks() {
  const sessionId = $('session').value;
  if (!sessionId) throw new Error('Record something first, then pick it in step 2.');
  if (!SCHEMA) SCHEMA = await (await fetch('session-schema.json')).json();
  const { record, mdFor } = await buildRecord(sessionId);
  const tasks = DETasks.fromRecording(record, mdFor, SCHEMA);
  if (!tasks.length) throw new Error('This recording has no drawings. Draw something while recording, then try again.');
  return { record, tasks };
}
async function showBenchPlan() {
  try { const { record, tasks } = await benchTasks(); $('benchCount').textContent = tasks.length; $('benchRec').textContent = 'Recording: ' + recFacts(record); }
  catch (e) { $('benchRec').textContent = e.message; }
}
$('session').addEventListener('change', showBenchPlan);

$('bench').onclick = async () => {
  let k; try { k = await key(); } catch (e) { $('benchStatus').textContent = e.message; return; }
  BENCH_MODELS = [...new Set([$('benchA').value, $('benchB').value].filter(Boolean))];
  if (BENCH_MODELS.length < 2) { $('benchStatus').textContent = 'Load your models and pick two different ones.'; return; }
  $('bench').disabled = true;
  try {
    const { record, tasks } = await benchTasks(), rows = [], total = tasks.length * BENCH_MODELS.length;
    for (const model of BENCH_MODELS) for (const t of tasks) {
      $('benchStatus').textContent = `${rows.length + 1}/${total}: ${model} · ${t.title}…`;
      const r = await DEGemini.askWithRetry({ key: k, model, prompt: t.prompt, schema: t.schema,
        onEvent: (ev, d) => { if (ev === 'wait') $('benchStatus').textContent = `Free-tier rate limit: waiting ${Math.round(d.sec)} s…`; } });
      if (r.apiError && !rows.length && /key|permission|not found/i.test(r.apiError)) throw new Error(r.apiError); // wrong key or model: stop instead of failing every task
      let right = false, misses = [], output = r.value ?? r.attempts.at(-1)?.value ?? null;
      if (r.ok) { try { const j = t.judge(r.value); misses = j.misses; output = j.output; right = !misses.length; } catch (e) { misses = ['check failed: ' + e.message]; } }
      rows.push({ model, task: t.id, success: right, ok: r.ok, validJsonFirstTry: r.validJsonFirstTry, validFirstTry: r.validFirstTry,
        retries: r.retries, latencyMs: Math.round(r.latencyMs), firstTokenMs: r.firstTokenMs && Math.round(r.firstTokenMs), cost: r.cost, apiError: r.apiError,
        firstErrors: r.attempts[0].errors || [], finalErrors: r.ok || r.apiError ? [] : (r.attempts.at(-1).errors || []), misses, answer: output });
    }
    const report = { date: new Date().toLocaleString(), models: BENCH_MODELS, recording: recFacts(record), record,
      tasks: tasks.map(t => ({ id: t.id, title: t.title, question: t.question, prompt: t.prompt, expected: t.expected })),
      rows, summary: BENCH_MODELS.map(m => summarise(rows, m)) };
    await chrome.storage.local.set({ lastBenchmark: report });
    renderBench(report); $('benchStatus').textContent = 'Done.';
  } catch (e) { $('benchStatus').textContent = 'Stopped: ' + e.message; }
  finally { $('bench').disabled = false; }
};
