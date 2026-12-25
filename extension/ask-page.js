/* The Ask tab: settings, what you drew, and a live view of every step the agent takes.
   A run is a list of events (see agent.js). Everything on screen and in the downloads comes from that list. */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const json = x => esc(JSON.stringify(x, null, 2));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : null;
let drawings = [], images = {}, places = {}, log = null, run = null, controller = null, shown = 0, viewing = 0, client = null, searchTool = null;
const listeners = []; // the Analyze tab asks to be told when the run changes

function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* ---------- tabs ---------- */
function showTab(name) {
  for (const [tab, id] of [['tabAsk', 'ask'], ['tabAnalyze', 'analyze']]) { $(tab).setAttribute('aria-selected', String(id === name)); $(id).hidden = id !== name; }
  if (name === 'ask') Flow.lines();
}
$('tabAsk').onclick = () => showTab('ask'); $('tabAnalyze').onclick = () => { showTab('analyze'); listeners.forEach(f => f()); };
$('devMode').onchange = () => { save({ devMode: $('devMode').checked }); $('tabAnalyze').hidden = !$('devMode').checked; if (!$('devMode').checked) { $('stepMode').checked = false; showTab('ask'); } };

/* ---------- settings ---------- */
let saved = {};
async function loadSettings() {
  saved = await chrome.storage.local.get(['geminiKey', 'geminiModel', 'tgToken', 'tgChat', 'mcpOn', 'mcpKey', 'devMode', 'tgAuto']);
  $('key').value = saved.geminiKey || ''; $('tgToken').value = saved.tgToken || ''; $('mcpKey').value = saved.mcpKey || ''; $('mcpOn').checked = saved.mcpOn !== false; $('tgAuto').checked = !!saved.tgAuto;
  $('devMode').checked = !!saved.devMode; $('tabAnalyze').hidden = !saved.devMode;
  $('settings').open = !saved.geminiKey; showSettings();
  if (saved.geminiKey) await loadModels();
}
function showSettings() {
  $('setState').textContent = `Gemini ${saved.geminiKey ? 'ready ✓' : 'key missing'} · Telegram ${saved.tgChat ? 'connected ✓' + (saved.tgAuto ? ', sends automatically' : '') : 'not connected'} · Web search ${saved.mcpOn === false ? 'off' : 'on'}`;
  $('tgTest').disabled = !saved.tgChat;
}
const save = async values => { Object.assign(saved, values); showSettings(); await chrome.storage.local.set(values); };
async function loadModels() {
  $('keyState').textContent = 'Asking Google…';
  try {
    const models = await DEGemini.listModels(saved.geminiKey), ids = models.map(m => m.id);
    if (!ids.length) throw new Error('No Gemini text model is available to this key.');
    $('model').replaceChildren(...models.map(m => new Option(`${m.label} (${m.id})`, m.id)));
    $('model').value = [saved.geminiModel, 'gemini-3.5-flash-lite'].find(id => ids.includes(id)) || ids[0];
    $('keyState').textContent = plural(models.length, 'model') + ' available ✓';
  } catch (e) { $('keyState').textContent = 'Could not load models: ' + e.message; $('settings').open = true; }
}
$('saveKey').onclick = async () => { await save({ geminiKey: $('key').value.trim() }); if (saved.geminiKey) loadModels(); };
$('model').onchange = () => save({ geminiModel: $('model').value });
$('tgToken').onchange = () => save({ tgToken: $('tgToken').value.trim(), tgChat: '' });
$('tgFind').onclick = async () => {
  const token = $('tgToken').value.trim(); if (!token) { $('tgState').textContent = 'Paste the bot token first.'; return; }
  $('tgState').textContent = 'Looking…';
  try {
    const bot = await DETools.telegram(token, 'getMe');
    const chat = (await DETools.telegram(token, 'getUpdates')).map(u => u.message?.chat).filter(c => c?.type === 'private').at(-1);
    if (!chat) { $('tgState').textContent = `No message found yet. Open @${bot.username} in Telegram, press Start, send "hi", then click again.`; return; }
    await save({ tgToken: token, tgChat: String(chat.id) });
    $('tgState').textContent = `Connected to ${chat.first_name || 'your chat'} ✓`;
  } catch (e) { $('tgState').textContent = e.message; }
};
$('tgTest').onclick = async () => {
  $('tgState').textContent = 'Sending…';
  try { await DETools.telegram(saved.tgToken, 'sendMessage', { chat_id: saved.tgChat, text: 'DrawNAsk is connected.' }); $('tgState').textContent = 'Sent ✓ Check Telegram.'; }
  catch (e) { $('tgState').textContent = e.message; }
};
$('tgAuto').onchange = () => save({ tgAuto: $('tgAuto').checked });
$('mcpOn').onchange = () => save({ mcpOn: $('mcpOn').checked });
$('mcpKey').onchange = () => save({ mcpKey: $('mcpKey').value.trim() });
/** Connect to the web search server. find_offers uses its search for prices; Gemini gets the same search tool for other facts. */
async function webTools(onTrace, signal) {
  const c = DEMcp.createClient({ key: $('mcpKey').value.trim(), onTrace }), { server, tools } = await c.connect(signal), t = tools.find(t => /search/i.test(t.name));
  if (!t) throw new Error('The web search server has no search tool.');
  client = c; searchTool = t; return { server, tools: { [t.name]: DETools.fromMcp(c, t) } };
}
/** Search results and live prices are kept for 30 minutes, so the same question gives the same answer and the daily limit lasts longer. */
const KEEP = 30 * 60000;
async function remember(key, get, worthKeeping) {
  key = 'cache:' + key; const hit = (await chrome.storage.session.get(key))[key]; if (hit && Date.now() - hit.at < KEEP) return hit.value;
  const value = await get(); if (worthKeeping(value)) await chrome.storage.session.set({ [key]: { at: Date.now(), value } }).catch(() => {}); return value;
}
async function forgetPrices() { const all = Object.keys(await chrome.storage.session.get(null)).filter(k => k.startsWith('cache:')); await chrome.storage.session.remove(all); }
let lastSearch = 0;
/** What find_offers needs from the browser: a search, and a way to read a shop page. */
const shopAccess = signal => ({
  search: client && (query => remember('search:' + query, async () => {
    const wait = lastSearch + 700 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); lastSearch = Date.now(); // the free server allows 2 searches per second
    const args = { query, objective: 'Product pages of online shops that sell exactly this product, with the current price', numResults: 10 }, known = searchTool.inputSchema?.properties || {};
    return DETools.pagesIn(await client.call(searchTool.name, Object.fromEntries(Object.entries(args).filter(([k]) => known[k])), signal));
  }, list => list.length > 0)),
  open: url => remember('page:' + url, async () => { const p = await DEOffers.visit(url, signal); return p && { ...p, at: new Date().toISOString() }; }, p => !!p),
});
$('mcpTest').onclick = async () => {
  $('mcpState').textContent = 'Connecting…';
  try { const { server, tools } = await webTools(); $('mcpState').textContent = `Connected to ${server} ✓ ${Object.keys(tools).join(', ')}`; }
  catch (e) { $('mcpState').textContent = e.message; }
};

/* ---------- what you drew ---------- */
async function loadSessions() {
  const sessions = (await dbAll('sessions')).sort((a, b) => b.start - a.start), want = new URLSearchParams(location.search).get('session');
  $('session').replaceChildren(...sessions.map(s => new Option(new Date(s.start).toLocaleString(), s.id)));
  if (sessions.some(s => s.id === want)) $('session').value = want;
  await loadMarks();
}
/** Cut the drawing out of the saved page image, so you (and Gemini) see exactly what was marked. */
async function crop(o, captures) {
  const c = captures.filter(c => c.objects?.some(x => x.id === o.id)).sort((a, b) => b.capturedAt - a.capturedAt)[0]; if (!c) return '';
  const im = await createImageBitmap(c.blob), k = im.width / c.viewport.w, pad = 12, b = o.bbox;
  const x = Math.max(0, b.x - c.viewport.x - pad), y = Math.max(0, b.y - c.viewport.y - pad);
  const w = Math.min(b.w + 2 * pad, c.viewport.w - x), h = Math.min(b.h + 2 * pad, c.viewport.h - y); if (w < 1 || h < 1) return '';
  const canvas = document.createElement('canvas'), s = Math.min(k, 640 / Math.max(w, h)); canvas.width = Math.max(1, w * s); canvas.height = Math.max(1, h * s);
  canvas.getContext('2d').drawImage(im, x * k, y * k, w * k, h * k, 0, 0, canvas.width, canvas.height); im.close();
  return canvas.toDataURL('image/jpeg', .85);
}
const ONE = ['Is this cheaper in another online shop? Give me the best price with a link.', 'Find the best price for this online and send it to my Telegram.'];
const IDEAS = ['Which one is the best value for money? Mark the winner on the page.', 'Which is the best value? Is any of them cheaper anywhere else online? Mark the winner and send the result to my Telegram.'];
const CART_IDEAS = ['Find the best price for every item in my cart, with links.', 'Find the best price for every item in my cart and send the list to my Telegram.'];
const NO_DRAWING = ['What is the best online price for Tata Salt 1 kg?', 'Calculate the sum of the exponential values of the first 6 Fibonacci numbers.'];
const ideas = () => $('ideas').replaceChildren(...(cart ? CART_IDEAS : drawings.length > 1 ? IDEAS : drawings.length ? ONE : NO_DRAWING).map(t => Object.assign(document.createElement('button'), { textContent: t, onclick: () => { $('goal').value = t; } })));
async function loadMarks() {
  const id = $('session').value; drawings = []; images = {}; places = {};
  if (!id) { $('marks').innerHTML = '<p class="muted" style="grid-column:1/-1">Nothing drawn yet. Open a shop page, click the DrawNAsk icon, draw a box around 2 or 3 products and say your question. Then click ✨ Ask on the toolbar. Or add a screenshot of your cart below.</p>'; ideas(); return; }
  const [takes, captures, events, session] = await Promise.all([dbAll('takes', id), dbAll('captures', id), dbAll('events', id), dbGet('sessions', id)]);
  const ctx = DEMap.buildContext({ session, events, takes: takes.filter(t => t.durationMs > 0), captures });
  const record = DERecord.buildRecord(ctx, {});
  const alive = ctx.objects.filter(o => !o.removedAt && o.label);
  // On a whiteboard there is no page text, so use the Text drawings inside the shape.
  const written = o => alive.filter(t => t.tool === 'text' && t.url === o.url && t.bbox.x >= o.bbox.x && t.bbox.y >= o.bbox.y && t.bbox.x <= o.bbox.x + o.bbox.w && t.bbox.y <= o.bbox.y + o.bbox.h).map(t => t.text).join('\n');
  drawings = alive.map(o => {
    const d = record.Drawings.find(x => x.ID === o.label), page = record.Pages[d.Page_Number - 1];
    places[o.label] = { url: o.url, tabId: events.find(e => e.type === 'drawing.add' && e.object?.id === o.id)?.tabId };
    let shop = ''; try { shop = new URL(o.url).hostname.replace(/^www\./, ''); } catch {}
    return { id: o.label, page: page.Page_Title || page.Page_URL, ...(shop.includes('.') ? { shop } : {}),
      text_inside: o.text || o.pageText || written(o) || o.target?.text || '(no readable text: it may be a picture)', user_said: d.What_User_Said };
  });
  const urls = await Promise.all(alive.map(o => crop(o, captures).catch(() => '')));
  alive.forEach((o, i) => { if (urls[i]) images[o.label] = urls[i].split(',')[1]; });
  $('marks').innerHTML = drawings.map((d, i) => `<div class="mark" data-id="${esc(d.id)}">${urls[i] ? `<img src="${urls[i]}" alt="${esc(d.id)} on the page">` : ''}<div><span class="tag" style="background:${esc(alive[i].color)}">${esc(d.id)}</span> <span class="muted">${esc(d.shop || d.page)}</span><p>${esc(d.text_inside)}</p></div></div>`).join('')
    || '<p class="muted" style="grid-column:1/-1">This recording has no drawings.</p>';
  ideas(); if (cart) return;
  const { question = '' } = await chrome.storage.local.get('question');
  $('goal').value = question.trim() || record.Transcript || '';
}
$('session').onchange = loadMarks;

/* ---------- things tools need from the page ---------- */
const PAGE_CLOSED = 'The page with the drawings is closed or was changed, so nothing could be drawn. Do not try again. Name the winner in your answer instead.';
/** draw_answer: send the marks to the tab where each drawing was made. */
async function mark(marks) {
  const drawn = [];
  for (const tabId of new Set(marks.map(m => places[m.drawing_id]?.tabId).filter(Boolean))) {
    const mine = marks.filter(m => places[m.drawing_id].tabId === tabId);
    const r = await chrome.tabs.sendMessage(tabId, { type: 'de-agent-mark', marks: mine }).catch(() => null);
    drawn.push(...(r?.drawn || []));
  }
  const missing = marks.filter(m => !drawn.includes(m.drawing_id));
  if (!drawn.length) throw new Error(PAGE_CLOSED);
  if (missing.length) throw new Error(`Drawn on ${drawn.join(', ')}, but not on ${missing.map(m => m.drawing_id).join(', ')}, because that page is closed. Do not try again. Mention it in your answer.`);
}
async function showOnPage(label) {
  const { tabId } = places[label] || {};
  try { const tab = await chrome.tabs.update(tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); await chrome.tabs.sendMessage(tabId, { type: 'de-agent-show', label }); }
  catch { $('status').textContent = 'The page with this drawing is closed.'; }
}
/** send_telegram: show the message and wait for the user's decision. With "Always send automatically" it goes out at once. */
const approver = signal => ({ text = '', html }) => saved.tgAuto ? { ok: true, text, auto: true } : new Promise((resolve, reject) => {
  const box = $('approval'); box.hidden = false;
  box.innerHTML = `<h2>Send this to your Telegram?</h2><p class="muted">Nothing is sent until you decide.${html ? '' : ' You can change the text.'}</p>${html ? `<div class="tg">${html}</div>` : `<textarea aria-label="Message">${esc(text)}</textarea>`}
    <label class="check"><input type="checkbox" id="always"> Always send automatically from now on. You can change this in Settings.</label><div class="row" style="margin-top:10px"><button class="primary" id="yes">Send it</button><button id="no">Don't send</button></div>`;
  box.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noreferrer'; });
  const done = f => { box.hidden = true; box.innerHTML = ''; f(); };
  $('yes').onclick = async () => { const t = html ? '' : box.querySelector('textarea').value.trim(); if (!html && !t) return; if ($('always').checked) { $('tgAuto').checked = true; await save({ tgAuto: true }); } done(() => resolve({ ok: true, text: t })); };
  $('no').onclick = () => done(() => resolve({ ok: false }));
  signal?.addEventListener('abort', () => done(() => reject(new DOMException('Stopped', 'AbortError'))), { once: true });
  showTab('ask'); box.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('yes').focus({ preventScroll: true });
});

/* ---------- the result as a table ---------- */
/** Everything here comes from rank() in offers.js, not from Gemini's words. */
function resultHtml(result) {
  const m = x => DEOffers.money(x, result.currency), out = [], buy = o => safeUrl(o.url) ? `<a class="buy" href="${esc(o.url)}" target="_blank" rel="noreferrer">${o.own ? 'Open' : 'Buy'} ↗</a>` : '';
  const many = result.list.length > 1 && result.list.some(r => r.searched);
  if (result.boxes) out.push(`<h3>Your ${result.boxes.length} drawings</h3><div class="scroll"><table class="offers"><tr><th>Drawing</th><th>Product</th><th>Your price</th><th>${result.boxes[0].per ? 'Per ' + esc(result.boxes[0].per) : 'Price'}</th></tr>${result.boxes.map((b, i) => { const r = result.list.find(r => r.item.id === b.id); return `<tr class="${i ? '' : 'winner'}"><td>${i ? '' : '★ '}${esc(b.id)}</td><td>${esc(DEOffers.titleOf(r.item))}</td><td>${m(r.item.price)}</td><td>${m(b.score)}</td></tr>`; }).join('')}</table></div>`);
  if (many) out.push(`<h3>Best price for each product</h3><div class="scroll"><table class="offers"><tr><th>Product</th><th>Your price</th><th>Best price</th><th>Shop</th><th>You save</th><th></th></tr>${result.list.map(r => `<tr><td>${esc(DEOffers.titleOf(r.item))}</td><td>${r.item.price ? m(r.item.price) : ''}</td>${r.best ? `<td><b>${m(r.best.price)}</b></td><td>${esc(r.best.shop)}${r.best.confirmed ? '' : ' <span class="tagno">not confirmed</span>'}</td><td>${r.item.price > r.best.price ? m(r.item.price - r.best.price) : ''}</td><td>${buy(r.best)}</td>` : '<td colspan="4">no usable price found</td>'}</tr>`).join('')}${result.total ? `<tr class="total"><td>Together</td><td>${m(result.total.yours)}</td><td><b>${m(result.total.best)}</b></td><td></td><td>${result.total.yours > result.total.best ? m(result.total.yours - result.total.best) : ''}</td><td></td></tr>` : ''}</table></div>`);
  for (const r of result.list.filter(r => r.searched)) {
    const rows = r.table.filter(o => o.group !== 'left out'), left = [...r.table.filter(o => o.group === 'left out').map(o => ({ ...o, reason: o.note || 'size is not known' })), ...r.skipped];
    const same = rows.filter(o => o.group !== 'other'), other = rows.filter(o => o.group === 'other'), row = o => `<tr class="${o.group === 'winner' ? 'winner' : ''}"><td>${o.group === 'winner' ? '★ ' : ''}${esc(o.title.slice(0, 80))}</td><td>${esc(o.shop)}</td><td>${esc(DEOffers.sizeText(o.size))}</td><td><b>${m(o.price)}</b></td><td>${o.unit_price ? m(o.unit_price) : ''}</td><td>${esc(DEOffers.checkedText(o))}${o.note ? `<br><span class="muted">${esc(o.note)}</span>` : ''}</td><td>${buy(o)}</td></tr>`;
    const body = `${r.search_error ? `<p class="wait">${esc(r.search_error)}</p>` : ''}${rows.length ? `<div class="scroll"><table class="offers"><tr><th>Product</th><th>Shop</th><th>Size</th><th>Price</th><th>${r.per ? 'Per ' + esc(r.per) : ''}</th><th>Checked</th><th></th></tr>${same.map(row).join('')}${other.length ? `<tr class="part"><td colspan="7">Other sizes${r.better ? `. Better value: ${esc(DEOffers.sizeText(r.better.size))} at ${esc(r.better.shop)}` : ''}</td></tr>${other.map(row).join('')}` : ''}</table></div>` : '<p class="muted">No usable price was found.</p>'}
      ${left.length ? `<details><summary class="muted">${plural(left.length, 'page')} left out</summary><ul class="left">${left.map(o => `<li>${safeUrl(o.url) ? `<a href="${esc(o.url)}" target="_blank" rel="noreferrer">${esc(o.shop)}</a>` : esc(o.shop)}: ${esc(o.title.slice(0, 80))}. <span class="muted">${esc(o.reason)}</span></li>`).join('')}</ul></details>` : ''}`;
    out.push(many ? `<details class="shops"><summary><b>${esc(DEOffers.titleOf(r.item))}</b>: all shops</summary>${body}</details>` : `<h3>${esc(DEOffers.titleOf(r.item))}</h3>${body}`);
  }
  return out.join('');
}
const resultOf = tools => tools.findLast(t => t.ok && t.name === 'compare_prices' && t.table)?.table;

/* ---------- showing the run ---------- */
/** The history a round carries, as a row of labels. The part added since the last round is green. */
function history(sent, before) {
  const label = m => m.parts.map(p => p.functionCall ? 'Gemini → ' + p.functionCall.name : p.functionResponse ? 'result of ' + p.functionResponse.name : p.thought ? '' : m.role === 'user' ? (p.inlineData ? 'picture' : p.text?.startsWith('My goal: ') ? 'your goal' : 'note') : p.text ? 'Gemini text' : '').filter(Boolean);
  return `<div class="hist">Sent: ${sent.flatMap((m, i) => { const l = label(m); return [...new Set(l)].map(t => { const n = l.filter(x => x === t).length; return `<span class="${i >= before ? 'new' : ''}">${esc(t)}${n > 1 ? ' ×' + n : ''}</span>`; }); }).join('')}</div>`;
}
/** The start of a search result and the part around its first price. */
const snippet = t => { const at = t.search(/(₹|Rs\.?|\$|€|£)\s?\d|\d[\d,.]*\sINR/); return at > 200 ? `${t.slice(0, 110)} … ${t.slice(at - 40, at + 110)}…` : t.length > 260 ? t.slice(0, 260) + '…' : t; };
/** Tool inputs and results as readable lines instead of raw JSON (raw JSON is in the Analyze tab and the log). */
function readable(name, value) {
  if (name === 'read_my_drawings' && value.drawings) return value.drawings.map(d => `<b>${esc(d.id)}</b> ${esc(d.text_inside.replace(/\n+/g, ' · '))}`).join('\n') + (value.pictures ? `\n📷 ${esc(value.pictures)}` : '');
  const line = i => `<b>${esc(i.id)}</b> ${esc(i.product)}${i.size ? `, ${i.packs > 1 ? esc(i.packs) + ' × ' : ''}${esc(i.size)} ${esc(i.unit || '')}` : ', size not shown'}${i.price ? `: ${esc(i.price)}` : ''}${i.quantity > 1 ? ` (× ${esc(i.quantity)})` : ''}`;
  if (name === 'find_offers' && value.items?.[0]?.offers) return value.items.map(i => `<b>${esc(i.id)}</b> ${esc(i.product)}, ${esc(i.size)}${i.size_note ? ` <span class="muted">(${esc(i.size_note)})</span>` : ''}\n` + (i.offers.map(o => `   ${esc(o.shop)}: <b>${esc(o.price)}</b> for ${esc(o.size)}, ${esc(o.status)}`).join('\n') || `   ${esc(i.error || 'no price found')}`)).join('\n');
  if (value.items) return value.items.map(line).join('\n');
  if (name === 'compare_prices' && value.answer) {
    const max = Math.max(...(value.drawings || []).map(r => r[Object.keys(r).at(-1)])) || 1;
    return `${value.drawings ? `<div class="rank">${value.drawings.map(r => { const x = r[Object.keys(r).at(-1)]; return `<span>${esc(r.id)} ${esc(r.product)}</span><span class="b ${r.rank === 1 ? 'first' : ''}" style="width:${Math.max(3, x / max * 92)}%">${esc(x)}</span>`; }).join('')}</div>` : ''}${esc(value.answer)}`;
  }
  if (name === 'draw_answer' && value.marks) return value.marks.map(m => `${m.verdict === 'winner' ? '★ ' : ''}<b>${esc(m.drawing_id)}</b>: ${esc(m.text)}`).join('\n');
  if (Array.isArray(value.results)) return value.results.map(r => `<span class="src">${safeUrl(r.url) ? `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.title || r.url)}</a>` : esc(r.title)}<br><span class="muted">${esc(snippet(r.text))}</span></span>`).join('');
  return Object.entries(value).filter(([k]) => k !== 'why').map(([k, v]) => `${esc(k.replaceAll('_', ' '))}: <b>${esc(Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : v)}</b>`).join('\n') || (name === 'read_my_drawings' ? 'all drawings' : 'nothing needed');
}
const toolCard = t => `<div class="tool ${t.ok ? '' : 'err'}"><div class="row"><code>${esc(t.name)}</code>${isWeb(t.name) ? '<span class="badge">web, MCP</span>' : ''}<span>${t.ok ? '✓' : '✗ error, sent back to Gemini'}</span><span class="grow"></span><span class="muted">${t.ms > 1500 ? (t.ms / 1000).toFixed(1) + ' s' : t.ms + ' ms'}${t.name === 'send_telegram' && t.ms > 3000 ? ', with your decision' : ''}</span></div>
  <dl>${t.args.why ? `<dt>Why</dt><dd>${esc(t.args.why)}</dd>` : ''}<dt>Input</dt><dd>${readable(t.name, t.args)}</dd><dt>Result</dt><dd class="res">${t.ok ? readable(t.name, t.result) : esc(t.error)}</dd></dl></div>`;
const isWeb = name => log?.tools.find(t => t.name === name)?.mcp;

function render() {
  $('runArea').hidden = !log; if (!log) return;
  const ev = log.events.slice(0, shown), tools = ev.filter(e => e.type === 'tool'), replies = ev.filter(e => e.type === 'reply'), final = ev.find(e => e.type === 'final');
  const all = shown === log.events.length, tokens = replies.reduce((s, r) => s + (r.usage?.totalTokenCount || 0), 0), costs = replies.map(r => DEGemini.cost(log.model, r.usage));
  const round = Math.max(0, ...ev.filter(e => e.type === 'query').map(e => e.n));
  $('round').textContent = round ? 'Round ' + round : '';
  $('summary').textContent = [log.date, log.model, plural(round, 'round'), plural(tools.length, 'tool call'), tokens && tokens.toLocaleString() + ' tokens', costs.length && costs.every(c => c != null) && '$' + costs.reduce((a, b) => a + b, 0).toFixed(5) + ' at paid-tier prices'].filter(Boolean).join(' · ');
  let before = 0;
  $('steps').innerHTML = (log.webError ? `<li class="wait">Web search is off in this run: ${esc(log.webError)}</li>` : '') + Array.from({ length: round }, (_, i) => i + 1).map(n => {
    const q = ev.findLast(e => e.type === 'query' && e.n === n), r = ev.find(e => e.type === 'reply' && e.n === n), mine = tools.filter(t => t.n === n), calls = ev.filter(e => e.type === 'call' && e.n === n); if (!q) return '';
    const h = history(q.sent, before); before = q.sent.length;
    const heading = calls.length ? 'Gemini chose ' + [...new Set(calls.map(t => t.name))].join(' and ') : !r ? (log.error && all ? 'no reply' : 'waiting for Gemini…') : final?.n === n ? 'Gemini gave the final answer' : r.parts.some(p => p.functionCall) ? 'Gemini chose a tool' : 'empty reply, asking again';
    return `<li class="query"><h3>Round ${n}: ${esc(heading)}</h3>${h}${ev.filter(e => e.type === 'wait' && e.n === n).map(w => `<div class="wait">${esc(w.reason)}. Waited ${w.seconds} s and asked again.</div>`).join('')}${ev.filter(e => e.type === 'note' && e.n === n).map(w => `<div class="wait">${esc(w.text)}</div>`).join('')}
      ${mine.map(toolCard).join('')}${calls.length > mine.length && !(log.error && all) ? `<div class="muted">Running ${esc(calls[mine.length].name)}… ${esc(ev.findLast(e => e.type === 'progress' && e.n === n)?.text || '')}</div>` : ''}</li>`;
  }).join('');
  renderVerdicts(tools); renderAnswer(ev, tools, final, round, all);
  $('replay').hidden = $('speedBox').hidden = !!controller || !log.events.some(e => e.type === 'final');
  $('dl').hidden = !!controller;
}
/** The same badges as on the page, on the small pictures above. */
function renderVerdicts(tools) {
  document.querySelectorAll('.mark .verdict').forEach(v => v.remove()); document.querySelectorAll('.mark.win').forEach(v => v.classList.remove('win'));
  if (log.session !== $('session').value) return;
  for (const m of tools.filter(t => t.ok && t.name === 'draw_answer').flatMap(t => t.result.marks || t.args.marks || [])) {
    const card = [...document.querySelectorAll('.mark')].find(c => c.dataset.id === m.drawing_id); if (!card) continue;
    card.classList.toggle('win', m.verdict === 'winner'); card.append(Object.assign(document.createElement('div'), { className: 'verdict', textContent: (m.verdict === 'winner' ? '★ ' : '') + m.text }));
  }
}
function renderAnswer(ev, tools, final, round, all) {
  const failed = log.error && all && !final; $('answerCard').hidden = !final && !failed;
  if (failed) { $('answer').innerHTML = `<div class="fail"><b>The run stopped.</b> ${esc(log.error)}${run && !controller ? '<div style="margin-top:9px"><button id="resume">Continue from this step</button></div>' : ''}</div>`; if ($('resume')) $('resume').onclick = () => go(true); }
  if (!final) { $('facts').innerHTML = $('alone').innerHTML = ''; if (!failed) $('answer').innerHTML = ''; return; }
  const nums = DEAgent.checkNumbers(final.text, log.goal, tools), winner = tools.filter(t => t.ok && t.name === 'draw_answer').flatMap(t => t.result.marks || t.args.marks || []).find(m => m.verdict === 'winner'), result = resultOf(tools);
  $('answer').innerHTML = `<div class="final"><h2>Answer</h2><p>${esc(final.text)}</p><div class="row">${winner && log.session === $('session').value ? '<button id="see" class="primary">See it on the page</button>' : ''}${result?.list.some(r => r.searched) && !controller ? '<button id="fresh">↻ Check prices again</button>' : ''}</div>${result ? resultHtml(result) : ''}${final.limit ? `<div class="wait">The limit of ${DEAgent.MAX_ROUNDS} rounds was reached, so this answer may be incomplete.</div>` : ''}
    ${nums.length ? `<h3 style="margin-top:18px">Where the numbers come from</h3><div class="nums">${nums.map(x => x.from ? `<span>✓ ${esc(x.shown)} · ${esc(x.from)}</span>` : `<span class="no">? ${esc(x.shown)} · not in any tool text, please check it</span>`).join('')}</div>` : ''}</div>`;
  if ($('fresh')) $('fresh').onclick = async () => { await forgetPrices(); if (log.goal) $('goal').value = log.goal; go(false); };
  if ($('see')) $('see').onclick = () => showOnPage(winner.drawing_id);
  const own = new Set(tools.filter(t => !isWeb(t.name)).map(t => t.name)), errors = tools.filter(t => !t.ok).length, complete = DEAgent.historyIsComplete(ev);
  $('facts').innerHTML = `<div class="facts"><div><b>${plural(round, 'round')}</b>Gemini was called in a loop</div><div><b>${complete ? 'Full history ✓' : 'History was shortened'}</b>${complete ? 'checked: every round carried everything before it' : 'pictures or messages were left out in one round'}</div><div><b>${plural(tools.length, 'tool call')}</b>every input and result is shown below</div><div><b>${plural(own.size, 'own tool')} used</b>${(log.mcp || []).some(m => m.method === 'tools/call') ? 'plus web search through MCP' : 'written for DrawNAsk'}</div>${errors ? `<div><b>${plural(errors, 'error')} handled</b>sent back to Gemini, and the run went on</div>` : ''}</div>`;
  $('alone').innerHTML = log.alone ? `<div class="alone"><h3>Same question, Gemini alone (no tools)</h3><p>${esc(log.alone)}</p></div>` : saved.geminiKey ? '<div class="alone"><button id="askAlone">Compare: ask Gemini the same thing without tools</button> <span id="aloneState" class="muted"></span></div>' : '';
  if ($('askAlone')) $('askAlone').onclick = askAlone;
}

/** Shows events one after another. During a run new events keep arriving; in a replay they are all there already. */
async function pump(mine, replaying) {
  while (viewing === mine) {
    if (shown >= log.events.length) { if (replaying || !controller) break; await new Promise(r => setTimeout(r, 60)); continue; }
    await Flow.play(log.events[shown], { goal: log.goal, dwell: replaying ? 1100 : 0, rate: replaying ? Number($('speed').value) : log.events.length - shown > 3 ? 2 : 1 });
    if (viewing !== mine) return;
    shown++; render();
  }
  if (viewing !== mine) return;
  if (log.error && !log.events.some(e => e.type === 'final')) Flow.fail(log.error);
  render();
}
function startView(replaying) { const mine = ++viewing; shown = 0; Flow.reset($('flow'), log.tools); render(); Flow.lines(); return pump(mine, replaying); }
/** Show a finished run at once, without animation. */
function showLog(newLog) { viewing++; log = newLog; shown = log.events.length; Flow.reset($('flow'), log.tools); render(); Flow.lines(); const f = log.events.find(e => e.type === 'final'); f ? Flow.play(f) : log.error && Flow.fail(log.error); listeners.forEach(f => f()); }
$('replay').onclick = () => startView(true);

/* ---------- running ---------- */
async function go(resume) {
  const goal = $('goal').value.trim(), model = $('model').value;
  if (!saved.geminiKey || !model) { $('settings').open = true; $('status').textContent = 'Save your Gemini key in Settings first.'; $('settings').scrollIntoView(); return; }
  if (!resume && !goal) { $('status').textContent = 'Type or say a question first.'; $('goal').focus(); return; }
  let checked; if (!resume) try { checked = cartItems(); } catch (e) { $('status').textContent = e.message; return; }
  controller = new AbortController(); const signal = controller.signal;
  $('run').disabled = $('session').disabled = true; Debug.reset(); $('stop').hidden = false; $('status').textContent = 'Working…';
  const started = resume ? Date.now() - log.events.at(-1).t : Date.now(), current = resume ? log : { app: 'DrawNAsk ' + chrome.runtime.getManifest().version, date: new Date().toLocaleString(), goal, model, session: $('session').value, events: [], mcp: [] };
  const onEvent = e => { current.events.push({ ...e, t: Date.now() - started }); listeners.forEach(f => f()); };
  try {
    if (!resume) {
      let web = {}; client = null;
      if (saved.mcpOn !== false) {
        $('status').textContent = 'Connecting to web search…';
        try { const w = await webTools(t => current.mcp.push(trimTrace(t)), signal); web = w.tools; current.webServer = w.server; }
        catch (e) { if (signal.aborted) throw e; current.webError = e.message; }
        $('status').textContent = 'Working…';
      }
      const tools = { ...DETools.toolsFor({ drawings, cart: checked }), ...web };
      run = DEAgent.newRun(goal); run.tools = tools; run.ctx = { drawings, images, places, mark, cart: checked };
      current.system = DEAgent.systemPrompt(tools); current.tools = DETools.declare(tools).map(t => ({ ...t, ...(tools[t.name].mcp ? { mcp: true } : {}) }));
    }
    const approve = approver(signal);
    Object.assign(run.ctx, { ...shopAccess(signal), progress: text => onEvent({ type: 'progress', n: run.rounds, text }), signal, telegram: { token: saved.tgToken, chatId: saved.tgChat }, approve: message => { onEvent({ type: 'approval', n: run.rounds, name: 'send_telegram', ...(saved.tgAuto ? { auto: true } : {}) }); return approve(message); } });
    log = current; delete log.error; log.model = model;
    if (resume) { const mine = ++viewing; pump(mine, false); } else startView(false);
    $('runArea').scrollIntoView({ behavior: 'smooth' });
    await DEAgent.runAgent({ run, key: saved.geminiKey, model, tools: run.tools, ctx: run.ctx, signal, onEvent, gate: Debug.gate(signal) });
    $('status').textContent = 'Done ✓'; run = null;
  } catch (e) {
    $('status').textContent = signal.aborted ? 'Stopped.' : 'The run stopped.';
    if (log === current) { log.error = signal.aborted ? 'You stopped it.' : e.message; if (run?.rounds >= DEAgent.MAX_ROUNDS) run = null; }
  }
  controller = null; $('run').disabled = $('session').disabled = false; $('stop').hidden = true;
  if (log === current) { render(); listeners.forEach(f => f()); await chrome.storage.local.set({ lastRun: log }); }
}
/** Web pages can be long: the log keeps the first part of each MCP reply. */
const trimTrace = t => { const s = JSON.stringify(t.response ?? null); return { ...t, response: s.length > 6000 ? s.slice(0, 6000) + '… (cut)' : t.response }; };
$('run').onclick = () => go(false);
$('stop').onclick = () => controller?.abort();
async function askAlone() {
  $('askAlone').disabled = true; $('aloneState').textContent = 'Asking…'; const current = log;
  try {
    current.alone = await DEAgent.askWithoutTools({ key: saved.geminiKey, model: current.model, goal: current.goal, onWait: w => { if ($('aloneState')) $('aloneState').textContent = `${w.reason}. Waiting ${w.seconds} s…`; } });
    if (log === current) { await chrome.storage.local.set({ lastRun: current }); render(); }
  } catch (e) { if ($('askAlone')) { $('askAlone').disabled = false; $('aloneState').textContent = e.message; } }
}

/* ---------- downloads ---------- */
const stamp = () => log.date.replace(/[^\d]+/g, '-').replace(/^-|-$/g, '');
$('dlJson').onclick = () => download(`drawnask-log-${stamp()}.json`, JSON.stringify(log, null, 2), 'application/json');
$('dlMd').onclick = () => download(`drawnask-log-${stamp()}.md`, logAsMarkdown(log), 'text/markdown');
/** The whole conversation as a readable file: what was asked, every tool call, every result, the answer. */
function logAsMarkdown(log) {
  const fence = x => { const s = typeof x === 'string' ? x : JSON.stringify(x, null, 2); return '```json\n' + s.replaceAll('```', "'''") + '\n```'; };
  const ev = log.events, tools = ev.filter(e => e.type === 'tool'), rounds = ev.filter(e => e.type === 'reply').length, used = [...new Set(tools.map(t => t.name))];
  const out = ['# DrawNAsk run log', '', `- **Goal:** ${log.goal}`, `- **Date:** ${log.date}`, `- **Model:** ${log.model}`, `- **Rounds:** ${rounds}`, `- **Tools used:** ${used.map(u => '`' + u + '`' + (log.tools.find(t => t.name === u)?.mcp ? ' (MCP)' : '')).join(', ') || 'none'}`, ''];
  let before = 0;
  for (const e of ev) {
    if (e.type === 'query') { out.push(`## Round ${e.n}`, '', `**Sent to Gemini:** the full history, ${plural(e.sent.length, 'message')} (${e.sent.length - before} new).`, ''); before = e.sent.length; }
    if (e.type === 'wait') out.push(`> ${e.reason}. Waited ${e.seconds} s and asked again.`, '');
    if (e.type === 'note') out.push(`> ${e.text}`, '');
    if (e.type === 'reply') out.push(`**Gemini replied** in ${e.ms} ms${e.usage ? `, ${e.usage.promptTokenCount || 0} tokens in, ${(e.usage.candidatesTokenCount || 0) + (e.usage.thoughtsTokenCount || 0)} out` : ''}.`, '');
    if (e.type === 'call') { const { why, ...input } = e.args; out.push(`**Tool call:** \`${e.name}\``, '', ...(why ? [`Why: ${why}`, ''] : []), fence(input), ''); }
    if (e.type === 'approval') out.push(e.auto ? 'Sent without asking: the user switched on automatic sending.' : 'The user was asked to approve the message.', '');
    if (e.type === 'tool') out.push(e.ok ? '**Result:**' : '**Error sent back to Gemini:**', '', fence(e.ok ? e.result : e.error), '');
    if (e.type === 'progress') out.push(`- ${e.text}`);
    if (e.type === 'final') out.push('## Final answer', '', e.text, '');
  }
  const result = resultOf(tools), cell = x => String(x ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ');
  for (const r of result?.list.filter(r => r.searched) || []) out.push(`### ${DEOffers.titleOf(r.item)}`, '', `| | Product | Shop | Size | Price | ${r.per ? 'Per ' + r.per : ''} | Checked | Link |`, '|---|---|---|---|---|---|---|---|', ...r.table.filter(o => o.group !== 'left out').map(o => `| ${o.group === 'winner' ? '★' : ''} | ${cell(o.title.slice(0, 80))} | ${cell(o.shop)} | ${DEOffers.sizeText(o.size)} | ${DEOffers.money(o.price, result.currency)} | ${o.unit_price ? DEOffers.money(o.unit_price, result.currency) : ''} | ${cell(DEOffers.checkedText(o))} | ${o.url ? `[open](${o.url})` : ''} |`), '');
  if (log.error) out.push('## The run stopped', '', log.error, '');
  if (log.alone) out.push('## Same question without tools', '', log.alone, '');
  return out.join('\n');
}
const page = async (title, inside) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>${await (await fetch('ask.css')).text()}</style><main><header><h1>${esc(title)}</h1></header><section class="card"><h2>Question</h2><p>${esc(log.goal)}</p></section>${inside}</main></html>`;
$('dlHtml').onclick = async () => { // the same view as one file that opens in any browser
  const body = $('runArea').cloneNode(true);
  body.querySelectorAll('button, .stage, #approval, #dl').forEach(b => b.remove()); if (!log.alone) body.querySelector('#alone').remove();
  download(`drawnask-report-${stamp()}.html`, await page('DrawNAsk run', body.innerHTML), 'text/html');
};

$('toolList').innerHTML = DETools.declare(DETools.TOOLS).map(t => `<h3 style="margin-top:14px">${Flow.ICONS[t.name]} <code>${esc(t.name)}</code></h3><div>${esc(t.description)}</div><details><summary class="muted">Input schema</summary><pre>${json(t.parameters)}</pre></details>`).join('')
  + '<h3 style="margin-top:14px">🌐 Web search</h3><div>This tool is not written by us. It comes from an MCP server. <code>find_offers</code> uses it to find shops, and Gemini can use it for facts that are not prices. If the server is down, the agent goes on without it.</div>';
