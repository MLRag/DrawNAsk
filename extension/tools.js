/* The agent's own tools. Each tool has:
     name, description   what Gemini reads to decide when to use it
     parameters          the input schema (every field described); inputs are checked with validate.js before the tool runs
     run(args, ctx)      does the work and returns a small JSON result
   When something is wrong a tool throws an Error that says what happened AND what to do next.
   The agent loop sends that text back to Gemini, so it can correct itself.
   Finding and ranking prices is plain code in offers.js. Gemini never picks the winner, so the same prices always give the same answer.
   Web search is not written here: it comes from an MCP server (see mcp.js and fromMcp below). */
(function (root) {
  const O = typeof module !== 'undefined' ? require('./offers.js') : root.DEOffers;
  // Every tool asks Gemini for its reason, so the page can show why each step happened.
  const why = { type: 'string', description: 'One short sentence for the user: why you need this tool now.' };

  // Extra parts of a result that are not sent to Gemini as text: pictures, and the full price table for the page
  const IMAGES = '__images', TABLE = '__table';

  /* ---------- 1. read_my_drawings ---------- */
  const read_my_drawings = {
    description: 'Reads what the user marked by drawing on web pages or a whiteboard: the text inside each drawing and what the user said about it. A picture is added when a drawing has no price in its text. You cannot see the page without this tool.',
    parameters: {
      type: 'object',
      properties: {
        why,
        drawing_ids: { type: 'array', items: { type: 'string' }, description: 'Only these drawings, e.g. ["Box-1","Box-2"]. Leave it out to read all drawings.' },
        with_pictures: { type: 'boolean', description: 'true to get a picture of every drawing you read. Use it when the text is unclear or a pack size is missing.' },
      },
      required: ['why'],
    },
    async run({ drawing_ids, with_pictures }, ctx) {
      const all = ctx.drawings || [], ids = all.map(d => d.id);
      if (!all.length) throw new Error('The user has not drawn anything in this recording. Do not call this tool again. If the goal needs a product, ask the user to draw a box around it.');
      const missing = (drawing_ids || []).filter(id => !ids.includes(id));
      if (missing.length) throw new Error(`No drawing called ${missing.join(', ')}. This recording has: ${ids.join(', ')}. Use those IDs, or leave drawing_ids out to read all.`);
      const chosen = drawing_ids?.length ? all.filter(d => drawing_ids.includes(d.id)) : all;
      const pictured = chosen.filter(d => ctx.images?.[d.id] && (with_pictures || !/\d/.test(d.text_inside))).slice(0, 6);
      return {
        drawings: chosen,
        ...(pictured.length ? { pictures: 'Attached in this order: ' + pictured.map(d => d.id).join(', ') } : {}),
        [IMAGES]: pictured.map(d => ({ id: d.id, data: ctx.images[d.id] })), // taken out by the agent loop and sent as real images
      };
    },
  };

  /* ---------- 2. read_cart ---------- */
  const read_cart = {
    description: 'Reads the items of the shopping cart that the user attached as a screenshot. The user has already checked these names, sizes and prices, so they are correct.',
    parameters: { type: 'object', properties: { why }, required: ['why'] },
    async run(_, ctx) {
      if (!ctx.cart?.items.length) throw new Error('No cart is attached. Do not call this tool again. Ask the user to paste a screenshot of the cart.');
      return { currency: ctx.cart.currency, items: ctx.cart.items.map(({ id, product, size, unit, packs, price, quantity }) => ({ id, product, ...(size ? { size, unit, ...(packs > 1 ? { packs } : {}) } : {}), price, quantity })) };
    },
  };

  /* ---------- 3. find_offers ---------- */
  const ITEM = {
    type: 'object',
    properties: {
      id: { type: 'string', pattern: '^(Box|Circle|Arrow|Pen|Text|Item)-\\d+$', description: 'The drawing ID ("Box-1") or cart item ID ("Item-1"). For a product the user only named, use "Item-1", "Item-2" and so on.' },
      product: { type: 'string', minLength: 2, maxLength: 100, description: 'Brand and product name with its variant, without size, price, shop or advertising words. Example: "Nescafe Classic Coffee"' },
      size: { type: 'number', description: 'Amount in one pack, without the unit, e.g. 90. Leave it out if it is not shown. Never guess it.' },
      unit: { type: 'string', enum: Object.keys(O.UNITS), description: 'Unit of size, e.g. g' },
      packs: { type: 'integer', minimum: 1, description: 'How many packs you get for this price, e.g. 3 for "3 x 200 g". Leave it out for 1.' },
      price: { type: 'number', description: 'Price the user would pay now on their page, not the struck-out price. Leave it out if none is shown.' },
    },
    required: ['id', 'product'],
  };
  const currency = { type: 'string', enum: ['INR', 'USD', 'GBP', 'EUR', 'AED', 'CAD', 'AUD', 'SGD'], description: 'Currency of the prices, e.g. INR for ₹' };
  /** Check the items against what the user really marked, so a wrong number is caught before it can change the winner. */
  function checkItems(items, ctx) {
    const twice = items.find((x, i) => items.findIndex(y => y.id === x.id) !== i); if (twice) throw new Error(`"${twice.id}" is in the list twice. Give every product once, with its own ID.`);
    return items.map(x => {
      const inCart = ctx.cart?.items.find(c => c.id === x.id); if (inCart) return { ...inCart }; // the user checked these values
      if (ctx.cart) throw new Error(`There is no ${x.id} in the cart. The cart has: ${ctx.cart.items.map(c => c.id).join(', ')}.`);
      const drawing = (ctx.drawings || []).find(d => d.id === x.id);
      if (!drawing && !x.id.startsWith('Item-')) throw new Error(ctx.drawings?.length ? `No drawing called ${x.id}. This recording has: ${ctx.drawings.map(d => d.id).join(', ')}.` : 'The user has not drawn anything. Use the IDs Item-1, Item-2 and so on.');
      if (x.price !== undefined && !(x.price > 0) || x.size !== undefined && !(x.size > 0)) throw new Error(`${x.id} has price ${x.price} and size ${x.size}. Both must be more than 0. Leave out what is not shown.`);
      if (x.size && !x.unit || x.unit && !x.size) throw new Error(`${x.id} needs size and unit together, e.g. size 90 and unit "g". Leave out both if the size is not shown.`);
      if (drawing && x.price && /\d/.test(drawing.text_inside)) {
        const struck = /struck out: [^\]\n]*/gi, nums = t => (t.replace(/(\d),(?=\d)/g, '$1').match(/\d+(?:\.\d+)?/g) || []).map(Number);
        if (!nums(drawing.text_inside.replace(struck, ' ')).includes(x.price)) throw new Error(nums(drawing.text_inside).includes(x.price) ? `${x.price} is the struck-out old price of ${x.id}. Use the other price.` : `The price ${x.price} is not in ${x.id}. Its text is: "${drawing.text_inside.slice(0, 200)}". Use the price from this text.`);
      }
      const { id, product, size, unit, packs = 1, price } = x; return { id, product, ...(size ? { size, unit, packs } : {}), ...(price ? { price } : {}), ...(drawing ? origin(ctx.places?.[id]?.url) : {}) };
    });
  }
  /** The shop a drawing was made on. A search page such as Google is not a shop. */
  const origin = url => url && O.isProductPage(url) ? { shop: `${O.shopName(url)} (your page)`, url } : { shop: 'Your page' };
  const find_offers = {
    description: 'Finds what 1 to 5 products cost in online shops today. It searches the web, opens the best shop pages and reads size and price there. Use it for every question about other shops or online prices, once, with all products together. Then call compare_prices.',
    parameters: { type: 'object', properties: { why, currency, items: { type: 'array', minItems: 1, maxItems: 5, description: 'The products to look for', items: ITEM } }, required: ['why', 'currency', 'items'] },
    async run({ currency, items }, ctx) {
      if (!ctx.search) throw new Error('Web search is off or could not be reached, so other shops were not checked. Do not call this tool again. Compare only what the user marked, and say that other shops were not checked.');
      if (ctx.found && items.every(i => ctx.found[i.id])) throw new Error('You already have the offers for these products. Call compare_prices now.');
      const list = checkItems(items, ctx), n = list.length, found = {}; let failed = null;
      for (const item of list) {
        try { found[item.id] = await O.findOffers(item, { currency, search: ctx.search, open: ctx.open, now: ctx.now, searches: n > 2 ? 1 : 2, maxPages: Math.max(4, Math.min(8, Math.floor(15 / n))), onProgress: text => ctx.progress?.(n > 1 ? `${item.id}: ${text}` : text) }); }
        catch (e) { if (ctx.signal?.aborted) throw e; failed = e; found[item.id] = { item, offers: [], skipped: [], error: e.message }; }
      }
      if (failed && Object.values(found).every(f => f.error)) throw new Error(`${failed.message} Do not call this tool again. Compare only what the user marked, and say that other shops were not checked.`);
      ctx.found = { ...ctx.found, ...found }; ctx.items = [...(ctx.items || []).filter(i => !found[i.id]), ...list]; ctx.currency = currency;
      return {
        currency,
        items: list.map(i => { const f = found[i.id]; return { id: i.id, product: i.product, size: O.sizeText(f.item) || 'unknown', ...(f.item.size_note ? { size_note: f.item.size_note } : {}), ...(i.price ? { your_price: i.price } : {}), ...(f.error ? { error: f.error } : {}),
          offers: f.offers.filter(o => o.price).map(o => ({ shop: o.shop, size: O.sizeText(o.size) || 'unknown', price: o.price, status: !o.available ? 'out of stock' : o.confirmed ? 'read on the shop page today' : 'not confirmed' })) }; }),
        next: 'Call compare_prices without items. It picks the winners.',
        [TABLE]: { currency, found },
      };
    },
  };

  /* ---------- 4. compare_prices ---------- */
  const compare_prices = {
    description: 'Picks the winner. It works out the price per 100 g, per 100 ml or per piece and ranks everything: the shops from find_offers, and the products the user marked against each other. Its winner is final. After find_offers, call it without items. Without find_offers, give the marked products as items.',
    parameters: { type: 'object', properties: { why, currency, items: { type: 'array', minItems: 1, maxItems: 10, description: 'Only when find_offers was not used: the products to compare, with price and size', items: ITEM } }, required: ['why'] },
    async run({ currency, items }, ctx) {
      let list = ctx.items || [];
      if (!ctx.found) {
        if (!items?.length) throw new Error('There is nothing to compare yet. Give the marked products as items, or call find_offers first to check online shops.');
        if (!currency) throw new Error('Give the currency of the prices, e.g. INR.');
        list = checkItems(items, ctx);
        const noPrice = list.filter(i => !i.price), noSize = list.filter(i => !i.size), kinds = [...new Set(list.filter(i => i.size).map(O.kindOf))];
        if (noPrice.length) throw new Error(`${noPrice.map(i => i.id).join(', ')} has no price. Read the drawing again with with_pictures, or leave it out and say that its price is missing.`);
        if (list.length > 1 && noSize.length && noSize.length < list.length) throw new Error(`${noSize.map(i => i.id).join(', ')} has no pack size, so it can't be compared fairly. Read the drawing with with_pictures, or call find_offers, which looks the size up.`);
        if (kinds.length > 1) throw new Error(`Can't compare ${kinds.join(' with ')}: ${list.map(i => `${i.id} is in ${i.unit}`).join(', ')}. Compare only products of the same kind, or tell the user they can't be compared fairly.`);
        ctx.currency = currency;
      }
      const result = ctx.result = O.rank(list, ctx.found || {}, ctx.currency), m = x => O.money(x, ctx.currency);
      const short = (o, r) => ({ shop: o.shop, size: O.sizeText(o.size), price: o.price, ...(o.unit_price ? { [`price_per_${r.per.replace(' ', '_')}`]: O.round2(o.unit_price) } : {}), status: o.own ? 'the price the user marked' : o.confirmed ? 'read on the shop page today' : 'not confirmed', ...(o.url && !o.own ? { link: o.url } : {}) });
      return {
        currency: ctx.currency,
        winners: result.list.filter(r => r.searched || result.list.length === 1).map(r => ({ id: r.item.id, product: O.titleOf(r.item), winner: r.best ? short(r.best, r) : 'no usable price found', ...(r.item.price && r.best && r.best.price < r.item.price ? { cheaper_than_marked_by: O.round2(r.item.price - r.best.price) } : {}), ...(r.better ? { better_value_in_another_size: short(r.better, r) } : {}), ...(r.maybe ? { maybe_cheaper_but_not_confirmed: short(r.maybe, r) } : {}) })),
        ...(result.boxes ? { best_drawing: result.boxes[0].id, drawings: result.boxes.map((b, i) => ({ rank: i + 1, id: b.id, product: b.product, [b.per ? `price_per_${b.per.replace(' ', '_')}` : 'price']: O.round2(b.score) })), ...(result.boxes[1].score / result.boxes[0].score < 1.005 ? { note: `${result.boxes[0].id} and ${result.boxes[1].id} are practically equal` } : {}) } : {}),
        ...(result.mixed ? { note: "The marked products are of different kinds, so they can't be ranked against each other." } : {}),
        ...(result.total ? { total: { user_pays_now: result.total.yours, best_prices: result.total.best, saving: O.round2(result.total.yours - result.total.best) } } : {}),
        answer: O.summary(result),
        [TABLE]: result,
      };
    },
  };

  /* ---------- 5. calculate ---------- */
  const FUNCS = {
    exp: Math.exp, sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log10: Math.log10, floor: Math.floor, ceil: Math.ceil,
    round: (x, digits = 0) => Math.round((x + Math.sign(x) * 1e-12) * 10 ** digits) / 10 ** digits,
    min: Math.min, max: Math.max, sum: (...n) => n.reduce((a, b) => a + b, 0), avg: (...n) => n.reduce((a, b) => a + b, 0) / n.length,
  };
  const FUNC_HELP = Object.keys(FUNCS).join(', ');
  /** Small calculator: + - * / ^ ( ) and the functions above. No eval(). */
  function evaluate(expression) {
    const src = expression.replace(/×/g, '*').replace(/[÷]/g, '/').replace(/−/g, '-').replace(/\*\*/g, '^');
    const tokens = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_]\w*|\S/g) || [];
    let i = 0;
    const unreadable = t => new Error(`Can't read "${t}" in "${expression}". Use only numbers, + - * / ^ ( ) and ${FUNC_HELP}. Leave out units, currency signs and %. Example: 499 / 500 * 100`);
    const take = t => tokens[i] === t && (i++, true);
    function sum() { let v = product(); for (;;) { if (take('+')) v += product(); else if (take('-')) v -= product(); else return v; } }
    function product() {
      let v = signed();
      for (;;) {
        if (take('*')) v *= signed();
        else if (take('/')) { const d = signed(); if (d === 0) throw new Error(`Division by zero in "${expression}". Check the number after "/".`); v /= d; }
        else return v;
      }
    }
    function signed() { if (take('-')) return -signed(); if (take('+')) return signed(); return power(); }
    function power() { const base = atom(); return take('^') ? base ** signed() : base; }
    function atom() {
      const t = tokens[i++];
      if (t === undefined) throw new Error(`"${expression}" is not complete. Finish the expression, e.g. 499 / 500 * 100`);
      if (/^[\d.]/.test(t) && Number.isFinite(Number(t))) return Number(t);
      if (t === '(') { const v = sum(); close(); return v; }
      if (t === 'pi') return Math.PI;
      if (Object.hasOwn(FUNCS, t) && take('(')) {
        const args = [sum()]; while (take(',')) args.push(sum());
        close(); return FUNCS[t](...args);
      }
      throw unreadable(t);
    }
    function close() { if (!take(')')) throw i < tokens.length ? unreadable(tokens[i]) : new Error(`A ")" is missing in "${expression}".`); }
    const value = sum();
    if (tokens[i] === ',') throw new Error(`Remove the comma in "${expression}": write 1299, not 1,299.`);
    if (i < tokens.length) throw unreadable(tokens[i]);
    if (!Number.isFinite(value)) throw new Error(`"${expression}" has no finite result (too large, or not a real number). Check the inputs.`);
    return Number(value.toPrecision(12)); // hides floating point noise: 0.1 + 0.2 = 0.3
  }
  const calculate = {
    description: `Works out one arithmetic expression exactly. Use it for every number you work out yourself, such as totals, savings and percentages. For unit prices use compare_prices. Supports + - * / ^ ( ) and ${FUNC_HELP}.`,
    parameters: {
      type: 'object',
      properties: { why, expression: { type: 'string', description: 'Numbers and operators only, no units, currency signs or thousands commas. Example: 499 / 500 * 100' } },
      required: ['why', 'expression'],
    },
    async run({ expression }) { return { result: evaluate(expression) }; },
  };

  /* ---------- 6. draw_answer ---------- */
  const draw_answer = {
    description: "Draws the result of compare_prices on the user's own page: a green star badge on the best drawing and the unit price on the others. Only useful when the user marked 2 or more products. Use it once, after compare_prices.",
    parameters: { type: 'object', properties: { why }, required: ['why'] },
    async run(_, ctx) {
      if (!ctx.result) throw new Error('Nothing has been compared yet. Call compare_prices first, then draw_answer.');
      const { boxes, currency, mixed } = ctx.result;
      if (!boxes) throw new Error((mixed ? "The marked products are of different kinds, so there is no winner to draw." : 'Fewer than 2 marked products have a price, so there is no winner to draw.') + ' Do not call this tool again. Give the answer in text.');
      const marks = boxes.slice(0, 10).map((b, i) => ({ drawing_id: b.id, verdict: i ? 'note' : 'winner', text: (i ? '' : 'Best value: ') + O.money(b.score, currency) + (b.per ? ' per ' + b.per : '') }));
      await ctx.mark(marks); // throws a helpful error when the page is closed
      return { drawn_on_page: boxes[0].id, marks };
    },
  };

  /* ---------- 7. send_telegram ---------- */
  async function getJson(url, options, service) {
    let res;
    try { res = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) }); }
    catch { throw new Error(`${service} did not answer, so it is not certain that the message arrived. Do not send again; tell the user.`); }
    return { res, body: await res.json().catch(() => ({})) };
  }
  /** One Telegram Bot API call. The token never appears in errors or logs. */
  async function telegram(token, method, params = {}) {
    const { res, body } = await getJson(`https://api.telegram.org/bot${encodeURIComponent(token).replace(/%3A/gi, ':')}/${method}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }, 'Telegram');
    if (body.ok) return body.result;
    if (res.status === 401 || res.status === 404) throw new Error('Telegram rejected the bot token. Ask the user to copy it again from @BotFather into Settings.');
    if (res.status === 403) throw new Error('The bot may not write to this chat. Ask the user to open the bot in Telegram and press Start.');
    if (res.status === 429) throw new Error(`Telegram asks to wait ${body.parameters?.retry_after ?? 'a few'} seconds. Do not send again now; tell the user.`);
    throw new Error(`Telegram refused the request: ${body.description || 'HTTP ' + res.status}.`);
  }
  const send_telegram = {
    description: "Sends the result to the user's own Telegram chat. After compare_prices, the message is made from its result: a list with prices and buying links, so leave message out. Use it only when the user asked to be sent something, once, after everything else is done.",
    parameters: { type: 'object', properties: { why, message: { type: 'string', maxLength: 4096, description: 'Only when nothing was compared: the text to send, short and complete on its own. No Markdown.' } }, required: ['why'] },
    async run({ message = '' }, ctx) {
      const { token, chatId } = ctx.telegram || {};
      if (!token) throw new Error('Telegram is not connected: the bot token is missing. Do not try again. Give the full answer here and tell the user to add the token in Settings.');
      if (!chatId) throw new Error('Telegram is not connected: the chat is missing. Do not try again. Give the full answer here and tell the user to click "Find my chat" in Settings.');
      const list = ctx.result ? O.telegramText(ctx.result) : '';
      if (!list && !message.trim()) throw new Error('The message is empty. Write the result in "message".');
      if (ctx.messageSent) throw new Error('A message was already sent in this run. Do not send again; give the final answer.');
      const answer = await ctx.approve(list ? { html: list } : { text: message }); // reading is safe, sending is not: the user decides, here or once in Settings
      if (!answer.ok) { ctx.messageSent = true; throw new Error('The user said no, so nothing was sent. Do not ask again. Finish with the answer here.'); }
      ctx.messageSent = true; // set before sending: after a timeout we must not send twice
      await telegram(token, 'sendMessage', { chat_id: chatId, ...(list ? { text: list, parse_mode: 'HTML' } : { text: answer.text }), link_preview_options: { is_disabled: true } });
      return { sent: true, message: list ? list.replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') : answer.text, ...(answer.auto ? { note: 'Sent without asking, because the user switched on automatic sending.' } : {}) };
    },
  };

  const TOOLS = { read_my_drawings, read_cart, find_offers, compare_prices, calculate, draw_answer, send_telegram };
  /** Only offer Gemini the tools that make sense for this question: fewer tools, fewer wrong choices. */
  function toolsFor({ drawings = [], cart }) {
    const { read_my_drawings, read_cart, draw_answer, ...rest } = TOOLS;
    return { ...(cart ? { read_cart } : drawings.length ? { read_my_drawings } : {}), ...rest, ...(!cart && drawings.length > 1 ? { draw_answer } : {}) };
  }

  /* ---------- tools from the MCP server ---------- */
  /** Keep only the schema keywords that Gemini and validate.js understand. */
  function simpleSchema(s = {}) {
    const pick = s.type ? s : (s.anyOf || s.oneOf || []).find(x => x.type && x.type !== 'null') || s;
    const type = Array.isArray(pick.type) ? pick.type.find(t => t !== 'null') : pick.type || (pick.properties ? 'object' : 'string');
    return {
      type, ...(s.description || pick.description ? { description: s.description || pick.description } : {}), ...(pick.enum ? { enum: pick.enum } : {}),
      ...(type === 'object' ? { properties: Object.fromEntries(Object.entries(pick.properties || {}).map(([k, v]) => [k, simpleSchema(v)])), required: pick.required || [] } : {}),
      ...(type === 'array' ? { items: simpleSchema(pick.items) } : {}),
    };
  }
  const PRICE = /(?:₹|Rs\.?|INR|\$|USD|€|£)\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:INR|USD|EUR|rupees)/gi;
  /** Long page text costs tokens in every later round. Keep the start and the parts around prices. */
  function shorten(text, max) {
    text = text.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim(); if (text.length <= max) return text;
    const keep = [[0, Math.round(max / 3)]]; let used = keep[0][1];
    for (const m of text.matchAll(PRICE)) {
      const last = keep.at(-1), from = Math.max(last[1], m.index - 80), to = Math.min(text.length, m.index + 80);
      if (to <= last[1]) continue; if (used + to - from > max) break;
      used += to - from; from <= last[1] ? last[1] = to : keep.push([from, to]);
    }
    return keep.map(([a, b]) => text.slice(a, b).trim()).join(' … ') + ' …';
  }
  /** Search results arrive as text blocks. Turn them into a short list; anything unexpected is passed on as text. */
  function tidy(text) {
    const results = text.split(/\n\s*---\s*\n/).map(block => {
      const get = label => block.match(new RegExp(`^${label}: (.+)$`, 'm'))?.[1].trim();
      const body = block.match(/^(?:Highlights:\n|Text: )([\s\S]*)$/m)?.[1];
      return get('URL') && body !== undefined ? { title: get('Title'), url: get('URL'), ...(get('Published') && get('Published') !== 'N/A' ? { published: get('Published').slice(0, 10) } : {}), text: shorten(body, 700) } : null;
    });
    return results.length && results.every(Boolean) ? { results: results.slice(0, 5) } : { text: shorten(text, 4000) };
  }
  /** The same search results for find_offers: full text, every result. */
  const pagesIn = text => text.split(/\n\s*---\s*\n/).map(b => ({ title: b.match(/^Title: (.+)$/m)?.[1].trim() || '', url: b.match(/^URL: (.+)$/m)?.[1].trim(), published: b.match(/^Published: (\d{4}-\d\d-\d\d)/m)?.[1] || '', text: (b.match(/^(?:Highlights:\n|Text: )([\s\S]*)$/m)?.[1] || '').slice(0, 6000) })).filter(r => r.url);
  /** Wrap one MCP tool so that the agent loop can use it exactly like our own tools. */
  function fromMcp(client, tool) {
    const parameters = simpleSchema({ type: 'object', ...tool.inputSchema }); parameters.properties = { why, ...parameters.properties }; parameters.required = ['why', ...parameters.required];
    return {
      mcp: true, description: tool.description || tool.name, parameters,
      async run({ why: _, ...args }, ctx) {
        if (parameters.properties.numResults) args.numResults = Math.min(Number(args.numResults) || 5, 5); // 5 results are enough
        let text;
        try { text = await client.call(tool.name, args, ctx.signal); }
        catch (e) { if (ctx.signal?.aborted) throw e; throw new Error(`${e.message} Try once with a simpler input, or go on without the web and tell the user that online prices were not checked.`); }
        if (!text || /^No (search results|content) found/i.test(text)) throw new Error('Nothing was found. Try a shorter query with the brand, product and pack size, or go on without it.');
        return tidy(text);
      },
    };
  }
  const declare = tools => Object.entries(tools).map(([name, t]) => ({ name, description: t.description, parameters: t.parameters }));

  const api = { TOOLS, toolsFor, pagesIn, IMAGES, TABLE, declare, fromMcp, evaluate, telegram, tidy, simpleSchema };
  if (typeof module !== 'undefined') module.exports = api; else root.DETools = api;
})(typeof self !== 'undefined' ? self : globalThis);
