/* Finding and ranking prices. Plain code does this part, not Gemini, so the same prices always give the same winner.
     search   web search (MCP) finds shop pages for one product, with fixed queries
     match    keep only pages for the same product, and read the pack size
     visit    open the page in a background tab and read today's price (readPage)
     rank     cheapest for the same size, and better value in another size */
(function (root) {
  /* ---------- sizes ---------- */
  const UNITS = { g: ['weight', 1], kg: ['weight', 1000], oz: ['weight', 28.349523], lb: ['weight', 453.59237], ml: ['volume', 1], l: ['volume', 1000], 'fl oz': ['volume', 29.573530], piece: ['count', 1] };
  const PER = { weight: ['100 g', 100], volume: ['100 ml', 100], count: ['piece', 1] };
  const ALIAS = [[/^(kg|kgs|kilo|kilogram|kilograms)$/, 'kg'], [/^(g|gm|gms|gram|grams|gr)$/, 'g'], [/^(ml|millilitre|millilitres|milliliter)$/, 'ml'], [/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/, 'l'], [/^fl\.? ?oz$/, 'fl oz'], [/^(oz|ounce|ounces)$/, 'oz'], [/^(lb|lbs|pound|pounds)$/, 'lb'],
    [/^(pc|pcs|piece|pieces|tablets?|capsules?|tea bags|teabags|bags|sheets|wipes|pads|diapers|pants|eggs)$/, 'piece']];
  const unitOf = u => ALIAS.find(([re]) => re.test(u.toLowerCase().trim()))?.[1];
  const UNIT_WORDS = 'kgs?|kilograms?|kilo|gms?|grams?|gr|g|ml|millilitres?|ltrs?|litres?|liters?|lt|l|fl\\.? ?oz|oz|ounces?|lbs?|pounds?|pcs?|pieces?|tablets?|capsules?|tea ?bags|sheets|wipes|pads|diapers';
  const NUM = '(\\d+(?:\\.\\d+)?)';
  /** The pack size written in a text, e.g. "3 x 200 g" -> { size: 200, unit: 'g', packs: 3 }. Null when there is none. */
  function sizeIn(text) {
    const t = ' ' + String(text || '').replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/[×✕]/g, 'x') + ' ';
    const found = (m, size, unit, packs) => { const u = unitOf(m[unit]); return u && Number(m[size]) > 0 ? { size: Number(m[size]), unit: u, packs: packs ? Math.max(1, Math.round(Number(m[packs]))) : 1 } : null; };
    let m = t.match(new RegExp(`(\\d{1,3})\\s*(?:units?|packs?|sachets?|pcs?|pouches|bottles)?\\s*x\\s*${NUM}\\s*(${UNIT_WORDS})\\b`, 'i')); if (m) return found(m, 2, 3, 1);
    m = t.match(new RegExp(`${NUM}\\s*(${UNIT_WORDS})\\s*(?:each)?\\s*x\\s*(\\d{1,3})\\b`, 'i')); if (m) return found(m, 1, 2, 3);
    m = t.match(new RegExp(`(?:^|[^\\d.])${NUM}\\s*-?(${UNIT_WORDS})(?![a-z])`, 'i')); if (!m) return null;
    const s = found(m, 1, 2), pack = t.match(/(?:pack|set|combo|pk)\s*(?:of|-)?\s*(\d{1,3})\b/i) || t.match(/\b(\d{1,2})\s*(?:-|\s)?packs?\b/i);
    if (s && pack && s.unit !== 'piece') s.packs = Math.max(1, Number(pack[1]));
    return s;
  }
  const amount = s => s && s.size > 0 && UNITS[s.unit] ? s.size * UNITS[s.unit][1] * (s.packs || 1) : null;
  const kindOf = s => UNITS[s.unit]?.[0];
  const sizeText = s => s?.size ? `${s.packs > 1 ? s.packs + ' × ' : ''}${s.size} ${s.unit}` : '';
  const round2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
  const unitPrice = (price, s) => { const a = amount(s); return a ? price / a * PER[kindOf(s)][1] : null; };

  /* ---------- is it the same product? ---------- */
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&amp;/g, '&').replace(/['’]/g, '').replace(/[^a-z0-9.]+/g, ' ').trim();
  // Words that say nothing about which product it is
  const FILLER = new Set('a an the of for with and in on by from to buy online price best offer new pack packs jar bottle pouch box packet tin can glass plastic combo set powder granules instant pure soluble fresh original india indian x each units unit value saver refill size weight net qty quantity'.split(' '));
  // Words that make it a different product when only one side has them
  const VARIANTS = ['decaf', 'gold', 'black roast', 'dark roast', 'light roast', 'lite', 'light', 'zero', 'diet', 'sugar free', 'sugarfree', 'unsweetened', 'mild', 'max', 'pro', 'plus', 'mini', 'ultra', 'latte', 'cappuccino', 'mocha', 'hazelnut', 'vanilla', 'caramel', 'chocolate', 'strawberry', 'mango', 'lemon', 'mint', 'neem', 'immuno', 'kids', 'baby', 'refurbished', 'renewed', 'used', 'organic', 'whole wheat', 'multigrain', 'iced', 'cold brew', 'chicory', '3 in 1', 'sachet', 'sachets'];
  const has = (text, word) => ` ${text} `.includes(` ${word} `);
  const words = name => [...new Set(plain(String(name).replace(new RegExp(`\\d+(?:\\.\\d+)?\\s*(?:(?:${UNIT_WORDS})\\b|%)`, 'gi'), ' ')).split(' '))].filter(w => w && w !== '.' && !FILLER.has(w));
  /** Compare a wanted product name with a page title. Returns '' when it is the same product, or the reason why not. */
  function different(wanted, title) {
    const a = plain(wanted), b = plain(title), want = words(wanted); if (!want.length) return 'no product name';
    const missing = want.filter(w => !has(b, w) && !b.replace(/ /g, '').includes(w));
    if (missing.includes(want[0])) return `not ${want[0]}`;
    if (missing.length / want.length > .34 || missing.some(w => /\d/.test(w))) return `"${missing.join(' ')}" is not in the name`;
    if (/\d\s*(?:g|gm|kg|ml|l)\s*\+\s*\d/i.test(title)) return 'a bundle';
    const head = plain(String(title).split(/\s*\|+|\s-\sbuy|\sprice\b|\sonline\b/i).find(x => plain(x).length > 3) || title); // the rest of a title is advertising
    const odd = VARIANTS.find(v => (has(head, v) || has(a, v) && has(b, v)) !== has(a, v) );
    return odd ? `different kind: ${odd}` : '';
  }

  /* ---------- shops ---------- */
  const SHOPS = { 'amazon.in': 'Amazon', 'amazon.com': 'Amazon', 'amazon.co.uk': 'Amazon UK', 'amazon.ae': 'Amazon AE', 'flipkart.com': 'Flipkart', 'bigbasket.com': 'BigBasket', 'jiomart.com': 'JioMart', 'dmart.in': 'DMart', 'blinkit.com': 'Blinkit', 'zepto.com': 'Zepto', 'zeptonow.com': 'Zepto', 'swiggy.com': 'Swiggy Instamart', 'tatacliq.com': 'Tata CLiQ', '1mg.com': 'Tata 1mg', 'netmeds.com': 'Netmeds', 'pharmeasy.in': 'PharmEasy', 'apollopharmacy.in': 'Apollo Pharmacy', 'nykaa.com': 'Nykaa', 'purplle.com': 'Purplle', 'myntra.com': 'Myntra', 'ajio.com': 'AJIO', 'meesho.com': 'Meesho', 'snapdeal.com': 'Snapdeal', 'croma.com': 'Croma', 'reliancedigital.in': 'Reliance Digital', 'vijaysales.com': 'Vijay Sales', 'firstcry.com': 'FirstCry', 'starquik.com': 'StarQuik', 'spencers.in': 'Spencer\'s', 'naturesbasket.co.in': 'Nature\'s Basket', 'walmart.com': 'Walmart', 'target.com': 'Target', 'bestbuy.com': 'Best Buy', 'costco.com': 'Costco', 'tesco.com': 'Tesco', 'sainsburys.co.uk': 'Sainsbury\'s', 'argos.co.uk': 'Argos', 'noon.com': 'noon' };
  const hostOf = url => { try { return new URL(url).hostname.replace(/^(www|m|dl)\./, ''); } catch { return ''; } };
  const shopKey = url => { const h = hostOf(url); return Object.keys(SHOPS).find(d => h === d || h.endsWith('.' + d)); };
  const shopName = url => SHOPS[shopKey(url)] || hostOf(url);
  /** Search pages, categories, articles and price-history sites are not places to buy one product. */
  function isProductPage(url) {
    let u; try { u = new URL(url); } catch { return false; } if (u.protocol !== 'https:') return false;
    const key = shopKey(url), p = u.pathname;
    if (/amazon\./.test(key || '')) return /\/(dp|gp\/product)\/[A-Z0-9]{10}/i.test(p);
    if (key === 'flipkart.com') return /\/p\/itm/i.test(p);
    if (key === 'bigbasket.com') return /\/pd\/\d+/.test(p);
    if (/\/(s|search|blog|blogs|news|article|articles|review|reviews|category|categories|collections?|c|cl|pc|brand|brands|tag|price-history|compare|browse|listing)(\/|$)/i.test(p) && !/\/(products?|p|pd|prn)\//i.test(p)) return false;
    if (!key && /price-?history|pricehistory|compar|review|coupon|deal|quickcommerce|smartprix|91mobiles|mysmartprice|pricebefore|buyhatke|youtube|reddit|quora|facebook|instagram|wikipedia|google\./i.test(u.hostname + p)) return false;
    return p.length > 1;
  }
  const cleanUrl = url => { const u = new URL(url), a = url.match(/amazon\.[a-z.]+.*?\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i); if (a) return `${u.origin}/dp/${a[1].toUpperCase()}`; const bb = shopKey(url) === 'bigbasket.com' && u.pathname.match(/\/pd\/\d+/); if (bb) return u.origin + bb[0] + '/'; if (shopKey(url) === 'flipkart.com') { const pid = u.searchParams.get('pid'); return u.origin + u.pathname + (pid ? '?pid=' + pid : ''); } u.hash = ''; for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref|gclid|srsltid|fbclid|aff|tag)/i.test(k)) u.searchParams.delete(k); return u.toString(); };

  /** The price in a saved copy of a page. Only clear wording counts; otherwise null, never a guess. */
  function savedPrice(text) {
    const t = String(text || '').replace(/(\d),(?=\d)/g, '$1');
    const m = t.match(/(?:^|[\n|])\s*(?:special |deal |offer |selling )?price\s*:?\s*\|?\s*(?:₹|rs\.?|inr|\$|£|€)?\s*(\d+(?:\.\d+)?)/i) || t.match(/(?:best price of|available at|buy at|for)\s*(?:₹|rs\.?)\s*(\d+(?:\.\d+)?)/i);
    return m ? Number(m[1]) : null;
  }

  /* ---------- reading a live shop page ---------- */
  /** Runs inside the shop's page. It only reads: no clicks, no typing. */
  function readPage() {
    const text = document.body?.innerText || '', title = document.title || '', out = { url: location.href, title, name: '', price: null, currency: '', how: '', available: true, blocked: false, details: '' };
    const num = s => { const m = String(s ?? '').replace(/,(?=\d)/g, '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
    out.blocked = /captcha|robot check|are you a (human|robot)|access denied|unusual traffic|verify (that )?you are|just a moment|request blocked|enter the characters you see/i.test(title + ' ' + text.slice(0, 1200));
    // 1. Structured data that shops publish for search engines
    const products = [], walk = x => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk); if ([].concat(x['@type'] || []).some(t => /^Product(Group)?$/.test(t))) products.push(x); for (const k of ['@graph', 'mainEntity', 'hasVariant', 'itemOffered']) walk(x[k]); };
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(s.textContent)); } catch {} }
    const h1 = document.querySelector('#productTitle, h1'), heading = (h1?.innerText || '').replace(/\s+/g, ' ').trim();
    const withPrice = products.map(p => { const o = [].concat(p.offers || []).flatMap(x => x?.offers ? [].concat(x.offers) : [x]).find(x => num(x?.price ?? x?.lowPrice ?? x?.priceSpecification?.price)); return { p, o }; });
    const ld = withPrice.find(x => x.o && heading && String(x.p.name || '').includes(heading.slice(0, 20))) || withPrice.find(x => x.o) || { p: products[0] };
    const structured = [];
    const shop = document.querySelector('#corePriceDisplay_desktop_feature_div .priceToPay, #corePrice_feature_div .a-price .a-offscreen, #corePriceDisplay_mobile_feature_div .priceToPay, #price_inside_buybox'); if (shop) structured.push(num(shop.textContent));
    if (ld.o) { structured.push(num(ld.o.price ?? ld.o.lowPrice ?? ld.o.priceSpecification?.price)); out.currency = ld.o.priceCurrency || ''; if (/OutOfStock|SoldOut|Discontinued/i.test(String(ld.o.availability))) out.available = false; }
    const meta = document.querySelector('meta[property="product:price:amount"], meta[property="og:price:amount"], [itemprop="price"]'); if (meta) structured.push(num(meta.content || meta.getAttribute('content') || meta.textContent));
    // 2. Prices a person can see: not struck out, near the product name
    const seen = [], top = h1 ? h1.getBoundingClientRect().top : 0, PRICE = /^(?:MRP:?\s*)?(?:₹|Rs\.?|INR|\$|£|€|AED)\s*\d[\d,]*(?:\.\d+)?$/i;
    let count = 0;
    for (const el of document.querySelectorAll('span,div,p,strong,b,h2,h3,h4,h5,ins,td')) {
      if (++count > 15000) break; const t = el.textContent; if (t.length > 24 || !/\d/.test(t) || !PRICE.test(t.trim()) || /mrp/i.test(t)) continue;
      const r = el.getBoundingClientRect(), css = getComputedStyle(el); if (r.width < 3 || r.height < 3 || css.visibility === 'hidden') continue;
      if (el.closest('s,del,strike') || css.textDecorationLine.includes('line-through') || getComputedStyle(el.parentElement).textDecorationLine.includes('line-through')) continue;
      if (r.top < top - 250 || r.top > top + 900) continue; seen.push({ value: num(t), size: parseFloat(css.fontSize), below: r.top > top - 30 && r.top < top + 600 });
    }
    // Without page data: the largest price just below the product name, and only when it is the only one that large (ads and similar products are ignored)
    const near = seen.filter(s => s.below), biggest = Math.max(...near.map(s => s.size)), large = near.filter(s => s.size === biggest), main = h1 && buyable() && large.every(s => s.value === large[0].value) ? large[0] : null;
    // 3. A price counts when the page's data and what people see agree
    const digits = text.replace(/,(?=\d)/g, ''), visible = v => seen.some(s => Math.abs(s.value - v) < .5) || new RegExp(`(?:₹|Rs\\.?|INR|\\$|£|€|AED)\\s*${Math.floor(v)}(?!\\d)`).test(digits);
    const good = structured.find(v => v > 0 && visible(v));
    if (good) { out.price = good; out.how = 'page data and visible price agree'; } else if (main?.value > 0) { out.price = main.value; out.how = 'visible price'; }
    out.name = heading || String(ld.p?.name || '') || title;
    out.details = [ld.p?.name, title, (text.match(/(?:net quantity|net weight|net content|pack size|unit size|weight|size|unit)\s*[:\n|-]*\s*\d[^\n]{0,24}/i) || [''])[0]].filter(Boolean).join(' | ').slice(0, 400);
    const gone = text.search(/out of stock|currently unavailable|sold out|notify me/i), buy = text.search(BUY());
    if (/currently unavailable|sold out/i.test(document.querySelector('#availability, #outOfStock')?.innerText || '') || (gone >= 0 && (buy < 0 || gone < buy))) out.available = false;
    // Many shops hide price and stock until they know where you live
    out.needsPlace = /location not set|select (a |your )?(delivery )?location|tap to set location|(enter|add) (your |delivery )?(pin ?code|location)|choose your location/i.test(text.slice(0, 6000));
    out.buyable = buyable(); return out;
    function BUY() { return /add to (cart|bag|basket|trolley)|buy now|^\s*add\s*$/im; }
    function buyable() { return BUY().test(text); }
  }

  const pause = ms => new Promise(r => setTimeout(r, ms));
  /** Open one shop page in a background tab, wait for its price, close the tab again. */
  async function visit(url, signal, limit = 14000) {
    const tab = await chrome.tabs.create({ url, active: false }), end = Date.now() + limit; let last = null, tries = 0;
    try {
      chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
      while (Date.now() < end) {
        await pause(700); signal?.throwIfAborted();
        const now = await chrome.tabs.get(tab.id); if (now.status === 'loading' && !/^https:/.test(now.url || '')) continue;
        const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readPage }).catch(() => []);
        if (r?.result) { const same = last?.price === r.result.price; last = r.result; tries++; if (last.price && (same || last.how.startsWith('page data'))) break; if (tries > (last.needsPlace ? 9 : 5) && (last.blocked || last.needsPlace || !last.available)) break; }
      }
      return last;
    } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
  }

  /* ---------- finding offers for one product ---------- */
  const COUNTRY = { INR: 'India', USD: 'United States', GBP: 'United Kingdom', AED: 'UAE', CAD: 'Canada', AUD: 'Australia', SGD: 'Singapore' };
  const LOCAL = { INR: 'Amazon Flipkart BigBasket JioMart DMart Blinkit', USD: 'Amazon Walmart Target', GBP: 'Amazon Tesco Argos', AED: 'Amazon noon' };
  /** Fixed search texts. Only the words that name the product are used, so small differences in wording give the same query. */
  function queries(item, currency) {
    const what = `${words(item.product).join(' ')}${item.size ? ' ' + sizeText(item) : ''}`, where = COUNTRY[currency] || '';
    return [`${what} buy online price ${where}`.trim(), `${what} ${LOCAL[currency] || ''} product page price`.replace(/\s+/g, ' ')];
  }
  /** search(query) -> [{ title, url, published, text }], open(url) -> readPage result.
      Returns the item (with its size worked out when it was missing) and every offer, with a reason for the ones left out. */
  async function findOffers(item, { currency, search, open, maxPages = 6, searches = 2, onProgress = () => {}, now = () => new Date() }) {
    const pages = new Map(); let failed = null, answered = 0;
    for (const query of queries(item, currency).slice(0, searches)) {
      onProgress(`Searching shops for ${item.product}`);
      try { for (const r of await search(query)) if (isProductPage(r.url)) { const url = cleanUrl(r.url); if (!pages.has(url)) pages.set(url, { ...r, url }); } answered++; } catch (e) { if (e.name === 'AbortError') throw e; failed = e; }
    }
    if (!answered) throw failed;
    const skipped = [], found = [...pages.values()].map(p => ({ ...p, size: sizeIn(p.title) || sizeIn((p.text || '').match(/(?:size|weight|quantity)[^\n]{0,30}/i)?.[0]), saved: savedPrice(p.text) || savedPrice(p.title) }))
      .filter(p => { const why = different(item.product, p.title); if (why) skipped.push({ shop: shopName(p.url), title: p.title, url: p.url, reason: why }); return !why; });
    // The drawing did not show a size: take the size shops give for exactly this price, else the most common one
    const wanted = { ...item };
    if (!wanted.size) {
      const most = list => { const n = {}; for (const p of list) if (p.size) (n[sizeText(p.size)] ??= { c: 0, s: p.size }).c++; return Object.values(n).sort((a, b) => b.c - a.c || amount(a.s) - amount(b.s))[0]?.s; };
      const byPrice = most(found.filter(p => p.saved && Math.abs(p.saved - item.price) < 1)), s = byPrice || most(found);
      if (s) { Object.assign(wanted, s); wanted.size_note = byPrice ? `size not shown, taken from shops that sell it at this price` : `size not shown, most shops sell ${sizeText(s)}`; }
    }
    const same = p => p.size && wanted.size && Math.abs(amount(p.size) / amount(wanted) - 1) < .02, rankOf = p => (same(p) ? 0 : p.size ? 1 : 2) + (shopKey(p.url) ? 0 : 3);
    const perShop = {}, chosen = found.map((p, i) => [p, i]).sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[1] - b[1]).map(x => x[0])
      .filter(p => { const k = shopKey(p.url) || hostOf(p.url); perShop[k] = (perShop[k] || 0) + 1; return perShop[k] <= 2; }).slice(0, maxPages);
    let done = 0, next = 0; const offers = [];
    const worker = async () => {
      while (next < chosen.length) {
        const i = next++, p = chosen[i], shop = shopName(p.url), live = await open(p.url).catch(e => { if (e.name === 'AbortError') throw e; return null; });
        const row = { shop, title: p.title, url: p.url, size: p.size, price: null, confirmed: false, available: true, checked: '', note: '' };
        const savedRow = why => { if (p.saved) Object.assign(row, { price: p.saved, checked: p.published || '', note: `${why}; price from a saved copy${p.published ? '' : ' without a date'}` }); else row.note = why; };
        const otherSite = live && hostOf(live.url) !== hostOf(p.url) && shopKey(live.url) !== shopKey(p.url);
        if (!live || otherSite) savedRow('page did not open');
        else if (live.blocked) savedRow('shop blocked the check');
        else {
          const why = different(item.product, live.name) && different(item.product, live.title); row.title = live.name || row.title;
          row.size = sizeIn(live.name) || sizeIn(live.details) || row.size;
          if (why) { skipped.push({ shop, title: live.name, url: p.url, reason: why }); onProgress(`${shop}: other product`, ++done, chosen.length); continue; }
          if (live.currency && live.currency !== currency) { skipped.push({ shop, title: live.name, url: p.url, reason: `price is in ${live.currency}` }); done++; continue; }
          if (!shopKey(p.url) && !live.buyable) { skipped.push({ shop, title: live.name, url: p.url, reason: 'nothing can be bought there' }); done++; continue; }
          if (!live.available && live.needsPlace) savedRow('the shop asks for your location first');
          else if (!live.available) { row.available = false; row.note = 'out of stock'; row.price = live.price; row.checked = live.at || now().toISOString(); }
          else if (live.price) Object.assign(row, { price: live.price, confirmed: true, checked: live.at || now().toISOString(), note: '' });
          else savedRow(live.needsPlace ? 'the shop asks for your location first' : 'no price shown on the page');
        }
        offers[i] = row; onProgress(`${shop}: ${row.price ? row.price + ' ' + currency : row.note}${row.confirmed ? '' : ' (not confirmed)'}`, ++done, chosen.length);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { item: wanted, offers: offers.filter(Boolean), skipped };
  }

  /* ---------- choosing the winner ---------- */
  const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  /** items: [{ id, product, price, size, unit, packs, quantity }], found: { id: { item, offers, skipped } }. Same input, same result, always. */
  function rank(items, found, currency) {
    const list = items.map(raw => {
      const f = found[raw.id], item = f ? { ...raw, ...f.item } : raw, sized = !!amount(item);
      const own = item.price > 0 ? [{ shop: item.shop || 'Your page', title: item.product, url: item.url || '', size: sized ? { size: item.size, unit: item.unit, packs: item.packs || 1 } : null, price: item.price, confirmed: true, available: true, own: true, checked: '', note: item.size_note || '' }] : [];
      const rows = [...own, ...(f?.offers || [])].map(o => ({ ...o, unit_price: sized && o.size && kindOf(o.size) === kindOf(item) && o.price ? unitPrice(o.price, o.size) : null }));
      const usable = rows.filter(o => o.price > 0 && o.available), isSame = o => !sized || (o.unit_price !== null && Math.abs(amount(o.size) / amount(item) - 1) < .02);
      // A price far below all others is more likely a reading mistake than a bargain
      const prices = usable.map(o => sized ? o.unit_price : o.price).filter(Boolean), mid = prices.length >= 3 ? median(prices) : 0;
      for (const o of usable) if (!o.own && o.confirmed && mid && (sized ? o.unit_price : o.price) < mid * .4) { o.confirmed = false; o.note = 'unusually low, please check'; }
      const cheap = (a, b) => a.price - b.price || Number(!!b.own) - Number(!!a.own) || a.shop.localeCompare(b.shop);
      const same = usable.filter(isSame), sure = same.filter(o => o.confirmed).sort(cheap), unsure = same.filter(o => !o.confirmed).sort(cheap);
      const best = sure[0] || unsure[0] || null;
      const other = sized ? usable.filter(o => !isSame(o) && o.unit_price && o.confirmed).sort((a, b) => a.unit_price - b.unit_price || a.shop.localeCompare(b.shop)) : [];
      const better = best?.unit_price && other[0]?.unit_price < best.unit_price * .995 ? other[0] : null;
      const maybe = best ? unsure.find(o => o !== best && o.price < best.price) || null : null;
      const order = o => o === best ? 0 : isSame(o) && o.price && o.available ? (o.confirmed ? 1 : 2) : o.unit_price && o.available ? 3 : 4;
      const table = rows.map(o => ({ ...o, group: ['winner', 'same', 'same', 'other', 'left out'][order(o)], ...(o === better ? { better: true } : {}) })).sort((a, b) => ['winner', 'same', 'other', 'left out'].indexOf(a.group) - ['winner', 'same', 'other', 'left out'].indexOf(b.group) || Number(b.confirmed) - Number(a.confirmed) || (a.group === 'other' ? a.unit_price - b.unit_price : a.price - b.price));
      return { item, per: sized ? PER[kindOf(item)][0] : null, best, better, maybe, table, skipped: f?.skipped || [], searched: !!f, search_error: f?.error || '' };
    });
    // Two or more drawn products: which of them is the best value?
    const drawn = list.filter(r => /^(Box|Circle|Arrow|Pen|Text)-/.test(r.item.id) && r.item.price > 0), kinds = new Set(drawn.map(r => amount(r.item) ? kindOf(r.item) : 'none'));
    let boxes = null;
    if (drawn.length > 1 && kinds.size === 1) {
      const sized = !kinds.has('none'), score = r => sized ? unitPrice(r.item.price, r.item) : r.item.price;
      boxes = drawn.map(r => ({ id: r.item.id, product: r.item.product, score: score(r), per: sized ? r.per : null })).sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
    }
    const paid = list.filter(r => r.item.price > 0 && r.best && r.best.confirmed), qty = r => r.item.quantity || 1;
    const total = list.length > 1 && !boxes && paid.length ? { yours: round2(paid.reduce((s, r) => s + r.item.price * qty(r), 0)), best: round2(paid.reduce((s, r) => s + r.best.price * qty(r), 0)), items: paid.length } : null;
    return { currency, list, boxes, total, mixed: drawn.length > 1 && kinds.size > 1 };
  }

  /* ---------- wording, shared by the page, Telegram, the logs and the answer check ---------- */
  const SIGN = { INR: '₹', USD: '$', GBP: '£', EUR: '€' };
  const money = (x, currency) => (SIGN[currency] || currency + ' ') + round2(x).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: Number.isInteger(round2(x)) ? 0 : 2, maximumFractionDigits: 2 });
  const day = iso => /^\d{4}-\d\d-\d\d/.test(iso || '') ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const checkedText = o => o.own ? 'your price' : o.confirmed ? 'live, ' + new Date(o.checked).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : `not confirmed${day(o.checked) ? ', saved ' + day(o.checked) : ''}`;
  const titleOf = i => `${i.product}${sizeText(i) && !sizeIn(i.product) ? ', ' + sizeText(i) : ''}`;
  /** One or two plain sentences for one product. */
  function verdict(r, currency) {
    const m = x => money(x, currency), { item, best, better, maybe } = r; if (!best) return `${titleOf(item)}: no usable price was found.`;
    const each = o => o.unit_price ? ` (${m(o.unit_price)} per ${r.per})` : '';
    let s = best.own ? `${titleOf(item)}: your price ${m(best.price)}${each(best)} is the ${r.searched && r.table.some(o => !o.own && o.price) ? 'best I found' : 'only price I have'}.` : `${titleOf(item)}: ${m(best.price)} at ${best.shop}${each(best)}${best.confirmed ? '' : ', not confirmed'}${item.price > best.price ? `, ${m(item.price - best.price)} less than your ${m(item.price)}` : ''}.`;
    if (better) s += ` Better value in another size: ${sizeText(better.size)} for ${m(better.price)} at ${better.shop}${each(better)}.`;
    if (maybe) s += ` ${maybe.shop} may have it for ${m(maybe.price)}, but I could not confirm that.`;
    return s;
  }
  function summary(result) {
    const m = x => money(x, result.currency), out = [];
    if (result.boxes) { const [a, b] = result.boxes; out.push(`${a.id} (${a.product}) is the best value of your ${result.boxes.length} drawings${a.per ? ` at ${m(a.score)} per ${a.per}` : ` at ${m(a.score)}`}${b.score / a.score < 1.005 ? `, practically equal with ${b.id}` : ''}.`); }
    if (!result.boxes || result.list.some(r => r.searched)) out.push(...result.list.map(r => verdict(r, result.currency)));
    if (result.total && result.total.best < result.total.yours) out.push(`Together: ${m(result.total.best)} instead of ${m(result.total.yours)}, you save ${m(result.total.yours - result.total.best)}.`);
    return out.join('\n');
  }

  const html = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cut = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
  /** The Telegram message: a short list per product with links. Built here, so it always says the same as the page. */
  function telegramText(result) {
    const m = x => money(x, result.currency), link = o => o.url ? `<a href="${html(o.url)}">${html(o.shop)}</a>` : html(o.shop), at = o => o.own ? ', your price' : ' at ' + link(o), parts = [];
    if (result.boxes) parts.push(`🏆 <b>${html(summary({ ...result, list: [], total: null }))}</b>`);
    const per = r => o => o.unit_price ? ` (${m(o.unit_price)} per ${r.per})` : '';
    if (!result.boxes || result.list.some(r => r.searched)) for (const r of result.list) {
      const lines = [`<b>${html(cut(titleOf(r.item), 90))}</b>`], e = per(r);
      if (!r.best) lines.push('No usable price found.');
      else {
        lines.push(`🏆 <b>${m(r.best.price)}</b>${at(r.best)}${e(r.best)}${r.best.confirmed ? '' : ', not confirmed'}`);
        r.table.filter(o => o.group === 'same' && o.price).slice(0, 2).forEach((o, i) => lines.push(`${i + 2}. ${m(o.price)}${at(o)}${e(o)}${o.confirmed ? '' : ', not confirmed'}`));
        if (r.better) lines.push(`💡 Better value: ${sizeText(r.better.size)} for ${m(r.better.price)} at ${link(r.better)}${e(r.better)}`);
      }
      parts.push(lines.join('\n'));
    }
    if (result.total && result.total.best < result.total.yours) parts.push(`Together <b>${m(result.total.best)}</b> instead of ${m(result.total.yours)}: you save ${m(result.total.yours - result.total.best)}.`);
    const last = result.list.flatMap(r => r.table).map(o => o.confirmed && !o.own ? o.checked : '').sort().at(-1); if (last) parts.push(`<i>Prices read ${html(checkedText({ confirmed: true, checked: last }).replace('live, ', ''))}. Delivery is not included.</i>`);
    return parts.join('\n\n');
  }
  /** Does the written answer name the winners that the code picked? Returns what is missing, or ''. */
  function missingIn(text, result) {
    const t = String(text).replace(/(\d),(?=\d)/g, '$1').toLowerCase(), need = [];
    if (result.boxes && !t.includes(result.boxes[0].id.toLowerCase())) need.push(`the best drawing is ${result.boxes[0].id}`);
    for (const r of result.list) if (r.best && r.searched) {
      const shown = String(round2(r.best.price)), price = new RegExp(`(?<![\\d.])${shown.replace('.', '\\.')}${/\.\d$/.test(shown) ? '0?' : ''}(?!\\d|\\.\\d*[1-9])`);
      if (!price.test(t) || !(r.best.own ? /your|box|cart|page/.test(t) : t.includes(r.best.shop.toLowerCase()))) need.push(`${titleOf(r.item)}: ${money(r.best.price, result.currency)} at ${r.best.shop}`);
    }
    return need.join('; ');
  }

  const api = { telegramText, missingIn, UNITS, PER, sizeIn, amount, kindOf, sizeText, unitPrice, round2, different, isProductPage, cleanUrl, shopName, savedPrice, readPage, visit, queries, findOffers, rank, money, checkedText, titleOf, verdict, summary };
  if (typeof module !== 'undefined') module.exports = api; else root.DEOffers = api;
})(typeof self !== 'undefined' ? self : globalThis);
