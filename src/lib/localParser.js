// On-device understanding of a counter utterance. Used when the server LLM is not
// configured or the phone is offline, and as a cross-check of the LLM's amount.
// Returns the same shape as the `understand` edge function.
import { tokenize, extractNumbers } from './numbers.js';
import { scriptOf } from './translit.js';
import { rankCustomers } from './names.js';
import { spokenUnit, spokenFraction, catalogKey, findProduct } from './products.js';
import { skeleton } from './translit.js';
import { LEXICON, ITEM_DISPLAY, LANGS, NUMBER_EXACT } from '../i18n/index.js';

const NAME_STOP = /^\d/;

// Command words say more about the language than fillers or item names do.
const CATEGORY_WEIGHT = { credit: 2, payment: 2, query: 2, top: 2, today: 2, collect: 2, sold: 2, arrived: 2, price: 1.5, low: 1.5, stock: 0.5, cash: 0.5, fix: 0.5, each: 0, qr: 1, undo: 2, add: 1.5, yes: 1.5, no: 1.5, honorific: 1, rupee: 1, interjection: 0 };

/** Which language an utterance is in: its script, then its words (shared words split their vote). */
export function detectLanguage(text, tokens, defaultLang = 'ta') {
  const hits = Object.fromEntries(LANGS.map((l) => [l, 0]));
  const script = scriptOf(text);
  if (script) hits[script] += 4;
  for (const t of tokens) {
    const e = LEXICON.get(t.sk);
    if (e) {
      const w = Math.max(...[...e.categories].map((c) => CATEGORY_WEIGHT[c] ?? 0.5));
      if (w > 0) for (const l of e.langs) hits[l] += w / e.langs.size;
    }
    const numLangs = LANGS.filter((l) => NUMBER_EXACT[l].has(t.latin));
    for (const l of numLangs) hits[l] += 1 / numLangs.length;
  }
  const best = Math.max(...Object.values(hits));
  if (best === 0) return defaultLang;
  const tied = LANGS.filter((l) => hits[l] === best);
  return tied.includes(defaultLang) ? defaultLang : tied[0];
}

// Words that sound like an item but, spelled this way, are not one.
const NOT_ITEMS = new Set(['tell', 'say']);
// Credit words that only say goods were taken: with "cash" they are a paid sale.
const TAKEN = new Set(['took', 'bought', 'taken', 'vaanginaar', 'vaangunaar', 'vaanginanga', 'eduthaar', 'eduthanga', 'வாங்கினார்', 'liya', 'liye', 'लिया', 'teeskunnaru'].map(skeleton));

/** "½ kg", "1/2 kg" and "2½" said as words, before the punctuation is dropped. */
const spellFractions = (text) => String(text || '')
  .replace(/½|(?<![\d/])1\/2(?![\d/])/g, ' half ')
  .replace(/¼|(?<![\d/])1\/4(?![\d/])/g, ' quarter ')
  .replace(/¾|(?<![\d/])3\/4(?![\d/])/g, ' mukkal ');

/** Two words can sound alike (aata / aadha, bhaav / paav): the spelling tells them apart. */
function sense(t, categories) {
  if (!categories) return null;
  const drop = (c) => new Set([...categories].filter((x) => x !== c));
  if (NOT_ITEMS.has(t.latin)) return drop('items');
  if (t.sk === 'ata') return drop(/dh/.test(t.latin) ? 'items' : 'unit');
  if (t.sk === 'pav') return drop(/^p/.test(t.latin) ? 'price' : 'unit');
  return categories;
}

/** Shop products the vocabulary doesn't know ("Horlicks", "Good Day"), found word for word. */
function ownProducts(tokens, products) {
  const found = new Map(); // first token index -> { name, len, counted }
  for (const p of products || []) {
    if (p.deleted_at || p.key) continue; // catalogue items are in the vocabulary already
    for (const name of [p.name, p.name_ta]) {
      const words = name ? tokenize(name).map((t) => t.sk).filter(Boolean) : [];
      if (!words.length) continue;
      for (let i = 0; i + words.length <= tokens.length; i++) {
        if (words.every((w, k) => tokens[i + k].sk === w) && !(found.get(i)?.len >= words.length)) found.set(i, { name, len: words.length, counted: p.unit === 'packet' || p.unit === 'piece' });
      }
    }
  }
  return found;
}

const FRACTION_JOIN = new Set(['and', 'um', 'a', 'aur'].map(skeleton));

/**
 * Goods with their quantities: "2 kg sugar", "sakkarai arai kilo", "5 soap and 1 litre oil"
 * -> { lines: [{ word, qty, unit }], used: the numbers that were quantities, firstItem, firstQty }
 * Quantities are converted to kg / litre / pieces (500 gram = 0.5 kg, 1 dozen = 12 pieces).
 */
function extractLines(tokens, nums, cats, own) {
  const numAt = new Map(nums.map((n) => [n.start, n]));
  const used = new Set();
  const marks = []; // items and quantities in spoken order
  let prevItem = -2;
  for (let i = 0; i < tokens.length; i++) {
    const mine = own.get(i);
    if (mine) {
      marks.push({ at: i, word: mine.name, counted: mine.counted });
      i += mine.len - 1;
      prevItem = i;
      continue;
    }
    const n = numAt.get(i);
    const frac = !n && cats[i]?.has('unit') ? spokenFraction(tokens[i]) : null;
    if (n || frac !== null) {
      let value = n ? n.value : frac;
      let j = (n ? n.end : i) + 1;
      let measured = frac !== null;
      if (n) {
        let k = j;
        while (k < tokens.length && k < j + 2 && FRACTION_JOIN.has(tokens[k].sk)) k++;
        const more = cats[k]?.has('unit') ? spokenFraction(tokens[k]) : null;
        if (more !== null) {
          value += more; // "two and a half kilo"
          measured = true;
          j = k + 1;
        }
      }
      const u = spokenUnit(tokens[j]);
      if (u) j++;
      if (u || measured) {
        if (n) used.add(n);
        marks.push({ at: i, qty: Math.round(value * (u?.factor ?? 1) * 1000) / 1000, unit: u?.unit ?? (!n && tokens[i].sk === 'pav' ? 'kg' : null) });
        i = j - 1;
        continue;
      }
      marks.push({ at: i, n });
      i = n.end;
      continue;
    }
    if (cats[i]?.has('items')) {
      const known = catalogKey(tokens[i].raw);
      if (!known && (prevItem === i - 1 || cats[i].has('filler'))) { // "tea thool", "ki"
        if (prevItem === i - 1) prevItem = i;
        continue;
      }
      marks.push({ at: i, word: ITEM_DISPLAY.get(tokens[i].sk) || tokens[i].raw, key: known });
      prevItem = i;
    }
  }

  // "5 soap 175": a small bare number right before the first goods sold by the piece is a count,
  // but "20 biscuit" on its own is ₹20 of biscuits.
  const bare = marks.filter((m) => m.n);
  let itemSeen = false;
  marks.forEach((m, k) => {
    const next = marks[k + 1];
    if (m.word) itemSeen = true;
    if (!m.n || itemSeen || m.n.rupee || !next?.word || next.at !== m.n.end + 1) return;
    if (!Number.isInteger(m.n.value) || m.n.value > 99 || !(m.n.value < 10 || bare.length > 1)) return;
    if (!next.counted && !COUNTED.has(next.key)) return;
    m.qty = m.n.value;
    m.unit = null;
    used.add(m.n);
  });

  const seq = marks.filter((m) => m.word || m.qty !== undefined);
  const qtyFirst = seq[0]?.qty !== undefined;
  const lines = [];
  const loose = [];
  for (let k = 0; k < seq.length; k++) {
    const a = seq[k];
    const b = seq[k + 1];
    if (a.word && !qtyFirst && b?.qty !== undefined) {
      lines.push({ word: a.word, qty: b.qty, unit: b.unit });
      k++;
    } else if (a.word) lines.push({ word: a.word, qty: null, unit: null });
    else if (b?.word) {
      lines.push({ word: b.word, qty: a.qty, unit: a.unit });
      k++;
    } else loose.push(a);
  }
  // One quantity left over and one item without: "sugar … 2 kilo" after other words.
  const open = lines.filter((l) => l.qty === null);
  if (loose.length === 1 && open.length === 1) {
    const q = loose.pop();
    Object.assign(open[0], { qty: q.qty, unit: q.unit });
  }
  return { lines, used, loose, qtyFirst };
}
// Goods counted one by one, where "5 soap" means five of them.
const COUNTED = new Set(['egg', 'soap', 'biscuit', 'bread', 'milk', 'tea']);

/** Typed item text ("sugar 2 kg, oil") -> lines, for the manual form. */
export function linesFromText(text, products = []) {
  return String(text || '').split(/[,،]/).map((s) => s.trim()).filter(Boolean).map((part) => {
    const tokens = tokenize(spellFractions(part));
    const cats = tokens.map((t) => sense(t, LEXICON.get(t.sk)?.categories));
    const { lines, loose } = extractLines(tokens, extractNumbers(tokens), cats, ownProducts(tokens, products));
    if (lines.length === 1) return lines[0];
    const word = tokens.filter((t, i) => !/^\d/.test(t.raw) && !cats[i]?.has('unit')).map((t) => t.raw).join(' ');
    return { word: lines.length || !loose.length ? part : word || part, qty: lines.length ? null : loose[0]?.qty ?? null, unit: lines.length ? null : loose[0]?.unit ?? null };
  });
}

export function parseLocal(text, { index = [], defaultLang = 'ta', products = [] } = {}) {
  const tokens = tokenize(spellFractions(text));
  const language = detectLanguage(text, tokens, defaultLang);
  const nums = extractNumbers(tokens, language);
  const numericIdx = new Set();
  for (const n of nums) for (let i = n.start; i <= n.end; i++) numericIdx.add(i);

  const cats = tokens.map((t, i) => (numericIdx.has(i) ? null : sense(t, LEXICON.get(t.sk)?.categories)));
  const own = ownProducts(tokens, products);
  for (const [i, { len }] of own) for (let k = i; k < i + len; k++) cats[k] = new Set(['items']);
  const has = (c) => cats.some((s) => s?.has(c));

  // ── items ──
  const items = [];
  tokens.forEach((t, i) => {
    if (cats[i]?.has('items')) {
      const d = ITEM_DISPLAY.get(t.sk) || t.raw;
      if (!items.includes(d)) items.push(d);
    }
  });

  const goods = extractLines(tokens, nums, cats, own);
  const { lines } = goods;
  const measured = () => lines.some((l) => l.qty > 0);

  // ── amount ──
  const priced = nums.filter((n) => !n.unit && n.value > 0 && !goods.used.has(n));
  let amount = null;
  let amountNote = null;
  const rupeeMarked = priced.filter((n) => n.rupee);
  if (rupeeMarked.length === 1) amount = rupeeMarked[0].value;
  else if (priced.length === 1) amount = priced[0].value;
  else if (priced.length > 1) {
    amount = priced.reduce((s, n) => s + n.value, 0);
    amountNote = 'summed';
  }
  // "2 kg sugar at 45 rupees per kilo": the price of one, not of the sale.
  const perUnit = amount !== null && lines.length === 1 && lines[0].qty > 0 && tokens.some((t) => t.latin === 'per' || t.latin === 'each');
  if (perUnit) amount = Math.round(amount * lines[0].qty * 100) / 100;
  const amountFromWords = amount !== null && priced.some((n) => n.words);

  // ── customer name ──
  const candidateIdx = tokens
    .map((t, i) => i)
    .filter((i) => !numericIdx.has(i) && !cats[i] && tokens[i].raw.length >= 2 && !NAME_STOP.test(tokens[i].raw));
  let customer_name = null;
  let customer_id = null;
  let nameScore = 0;
  if (candidateIdx.length) {
    const spans = [];
    for (const i of candidateIdx) {
      spans.push(tokens[i].raw);
      if (candidateIdx.includes(i + 1)) spans.push(`${tokens[i].raw} ${tokens[i + 1].raw}`);
    }
    let best = null;
    for (const s of spans) {
      const top = rankCustomers(s, index)[0];
      if (top && (!best || top.score > best.score)) best = { span: s, score: top.score, id: top.customer.id };
    }
    if (best && best.score >= 0.7) {
      customer_name = best.span;
      nameScore = best.score;
      if (best.score >= 0.97) customer_id = best.id;
    } else {
      customer_name = tokens[candidateIdx[0]].raw; // unknown person: first unrecognised word
    }
  }

  // ── intent ──
  let amountOk = amount !== null;
  let intent = 'unclear';
  let explicit = true;
  const yes = has('yes'), no = has('no');
  const todayAsk = (has('today') && !amountOk && !customer_name && !lines.length &&
    (has('query') || has('credit') || has('payment') || has('top') || tokens.length <= 3)) ||
    (has('sold') && !amountOk && !lines.length && !(nameScore >= 0.7) && (has('today') || has('query'))); // "sales summary"
  // "vasool": "yaar kitta vasool pannanum?" asks who to collect from; with a name and an
  // amount ("Murugan kitta 500 vasool aachu") it records money collected.
  const knownName = Boolean(customer_name) && nameScore >= 0.7;
  const pledged = tokens.some((t, i) => cats[i]?.has('credit') && !TAKEN.has(t.sk)); // "kadan", "udhaar", "credit"
  const arrived = has('arrived');
  // A new item has no vocabulary entry: "Received 10 packets Horlicks".
  if ((arrived || has('stock')) && !lines.length && goods.loose.length === 1 && customer_name && !knownName) {
    lines.push({ word: customer_name, qty: goods.loose[0].qty, unit: goods.loose[0].unit });
  }
  const shelf = !pledged && !knownName; // about the shop's goods, not a customer
  const stockIntent = () => {
    if (!shelf) return null;
    const plain = !has('payment') && !has('credit') && !has('sold');
    if (has('low') && !amountOk && !measured() && (has('stock') || has('query') || has('top') || !customer_name)) return lines.length ? 'query_stock' : 'query_low';
    if (has('price') && lines.length && plain) return amountOk ? 'set_price' : 'query_price';
    if (measured() && !has('sold') && !has('cash')) {
      if (has('fix') && has('stock')) return 'stock_set';
      if (arrived || (has('add') && (has('stock') || !customer_name))) return 'stock_in';
      if (has('stock')) {
        explicit = false; // "sugar stock 20 kg" is a count, "50 kg rice stock" an arrival: ask
        return goods.qtyFirst ? 'stock_in' : 'stock_set';
      }
    }
    if (!amountOk && !measured() && plain && lines.length && (has('stock') || (has('query') && !customer_name))) return 'query_stock';
    if (!amountOk && !lines.length && plain && has('stock') && (has('query') || has('top') || !customer_name)) return 'query_low';
    return null;
  };
  const sale = amountOk || measured();
  const stocky = has('undo') ? null : stockIntent();
  if (stocky) intent = stocky;
  // Paid on the spot: "Sold 2 kg sugar for cash". With a name and no goods, "Ravi 500 cash" is money received.
  else if (sale && !pledged && !has('undo') && !has('qr') && (has('cash') || (has('sold') && !customer_name)) &&
    (has('sold') || lines.length || (!customer_name && !has('payment')))) intent = 'cash_sale';
  else if (has('cash') && !pledged && amountOk && customer_name && !has('undo')) { intent = 'payment'; explicit = has('payment'); }
  // "Ravi ko 2 kilo cheeni udhaar di": goods were given, not money.
  else if (measured() && !has('undo') && !has('qr') && customer_name && (pledged || (has('payment') && !amountOk))) { intent = 'credit'; explicit = pledged; }
  else if (pledged && measured() && !has('undo') && !has('query')) intent = 'credit'; // no name: asks who
  else if (has('undo') && !amountOk && !has('payment')) intent = 'undo_last';
  // "Murugan anna-ku QR kaattu": show the UPI QR for their balance (or for the amount said).
  // "500 GPay-la kuduthaar" is a payment, not a QR request.
  else if (has('qr') && !has('payment') && !has('credit') && !has('collect')) intent = 'show_pay';
  else if (has('collect') && !amountOk && !knownName) intent = 'query_collect';
  else if (has('collect') && !amountOk) intent = 'query_balance';
  else if (todayAsk) intent = 'query_today';
  else if (has('payment') || (has('collect') && amountOk)) intent = 'payment';
  else if (has('credit') && (amountOk || customer_name)) intent = 'credit';
  else if (has('add') && !amountOk && customer_name) intent = 'add_customer';
  else if (has('add') && amountOk) intent = 'credit';
  else if (has('top') && !customer_name) intent = 'query_top';
  else if (has('query') && !amountOk) intent = customer_name ? 'query_balance' : 'query_top';
  else if (no && tokens.length <= 4) intent = 'confirm_no';
  else if (yes && tokens.length <= 4 && !amountOk) intent = 'confirm_yes';
  else if (amountOk && customer_name) { intent = 'credit'; explicit = false; }
  else if (has('credit')) intent = 'credit';
  else if (measured() && customer_name) { intent = 'credit'; explicit = false; }

  // "Who to collect from" is about the whole shop, not the stray word taken for a name.
  if (intent === 'query_collect') {
    customer_name = null;
    customer_id = null;
  }

  if (['cash_sale', 'stock_in', 'stock_set', 'set_price', 'query_price', 'query_stock', 'query_low'].includes(intent)) {
    customer_name = null;
    customer_id = null;
    if (intent !== 'cash_sale' && intent !== 'set_price') {
      amount = null; // what the goods cost the shop is not kept
      amountOk = false;
    }
  }

  // ── confidence ──
  let confidence = 0.92;
  if (!explicit) confidence = 0.6;
  if (perUnit && intent !== 'set_price') confidence = Math.min(confidence, 0.7);
  if (intent === 'query_stock' && !has('stock') && !has('low')) confidence = 0.7; // "arisi evlo?" may be a customer asking
  if (intent === 'unclear') confidence = amountOk || customer_name ? 0.4 : 0.2;
  if (['credit', 'payment', 'query_balance'].includes(intent) && customer_name) {
    if (nameScore >= 0.97) confidence -= 0;
    else if (nameScore >= 0.84) confidence -= 0.08;
    else if (nameScore > 0) confidence -= 0.2;
  }
  if (amountFromWords) confidence -= 0.04;
  if (amountNote === 'summed') confidence = Math.min(confidence, 0.7);
  if (tokens.length > 16) confidence -= 0.1;
  confidence = Math.max(0, Math.min(1, Math.round(confidence * 100) / 100));

  return {
    intent,
    customer_name,
    customer_id,
    amount,
    items: items.length ? items : lines.map((l) => l.word),
    lines: lines.map((l) => ({ ...l, product_id: findProduct(l.word, products)?.id ?? null })),
    yes_no: no ? 'no' : yes ? 'yes' : null,
    language,
    confidence,
    source: 'local',
    amountFromDigits: amountOk && !amountFromWords,
  };
}
