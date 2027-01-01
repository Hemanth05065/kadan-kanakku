// What the shop sells: the built-in catalogue of everyday items (one product however it is
// said: sakkarai = cheeni = sugar), units, the price list, and stock.
//
// Stock is never stored. It is computed, like balances:
//   stock = goods received and corrections (stock moves) − quantities on live sales
// so undoing or editing a sale puts the goods back by itself, on every phone.
import { skeleton, transliterate } from './translit.js';
import { isLive } from './ledger.js';

// ── units ────────────────────────────────────────────────────────────────────

/** Units a product is counted in, as shown and spoken. */
export const UNITS = {
  kg: { kind: 'mass', show: { en: 'kg', ta: 'kilo', hi: 'kilo', te: 'kilo' }, say: { en: 'kilo', ta: 'கிலோ', hi: 'किलो', te: 'కిలో' } },
  litre: { kind: 'volume', show: { en: 'litre', ta: 'litre', hi: 'litre', te: 'litre' }, say: { en: 'litre', ta: 'லிட்டர்', hi: 'लीटर', te: 'లీటర్' } },
  packet: { kind: 'count', show: { en: 'packet', ta: 'packet', hi: 'packet', te: 'packet' }, say: { en: 'packet', ta: 'பாக்கெட்', hi: 'पैकेट', te: 'ప్యాకెట్' } },
  piece: { kind: 'count', show: { en: 'pcs', ta: 'pcs', hi: 'pcs', te: 'pcs' }, say: { en: 'pieces', ta: 'பீஸ்', hi: 'पीस', te: 'పీస్' } },
};
const SMALL = {
  kg: { show: { en: 'g', ta: 'gram', hi: 'gram', te: 'gram' }, say: { en: 'grams', ta: 'கிராம்', hi: 'ग्राम', te: 'గ్రాములు' } },
  litre: { show: { en: 'ml', ta: 'ml', hi: 'ml', te: 'ml' }, say: { en: 'ml', ta: 'மில்லி', hi: 'मिली', te: 'మిల్లీ' } },
};

// Spoken unit -> [unit it is measured in, how many of those].
const SPOKEN_UNITS = [
  [['kg', 1], 'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilu', 'கிலோ', 'किलो', 'కిలో'],
  [['kg', 0.001], 'g', 'gram', 'grams', 'gm', 'gms', 'கிராம்', 'ग्राम', 'గ్రాము', 'గ్రాములు'],
  [['kg', 100], 'quintal', 'குவிண்டால்', 'क्विंटल', 'క్వింటాల్'],
  [['litre', 1], 'litre', 'liter', 'litres', 'liters', 'ltr', 'லிட்டர்', 'लीटर', 'లీటర్'],
  [['litre', 0.001], 'ml', 'மில்லி'],
  [['packet', 1], 'packet', 'packets', 'pack', 'packs', 'paaket', 'பாக்கெட்', 'पैकेट', 'ప్యాకెట్'],
  [['piece', 1], 'piece', 'pieces', 'pcs', 'bottle', 'bottles', 'box', 'boxes', 'பீஸ்', 'पीस', 'పీస్'],
  [['piece', 12], 'dozen', 'darjan', 'டஜன்', 'दर्जन', 'డజన్'],
];
const UNIT_EXACT = new Map();
const UNIT_SOUND = new Map();
for (const [info, ...words] of SPOKEN_UNITS) {
  for (const w of words) {
    UNIT_EXACT.set(transliterate(w).toLowerCase(), info);
    const sk = skeleton(w);
    if (sk.length >= 3) UNIT_SOUND.set(sk, info); // "kg" sounds like "k": short ones by spelling only
  }
}
/** Token -> { unit, factor } or null. */
export function spokenUnit(token) {
  const u = token && (UNIT_EXACT.get(token.latin) || UNIT_SOUND.get(token.sk));
  return u ? { unit: u[0], factor: u[1] } : null;
}

const FRACTIONS = new Map();
for (const [v, ...words] of [
  [0.5, 'half', 'arai', 'ara', 'adha', 'aadha', 'அரை', 'आधा', 'అర'],
  [0.25, 'quarter', 'kaal', 'paav', 'pavu', 'கால்', 'पाव', 'పావు'],
  [0.75, 'mukkal', 'mukkaal', 'முக்கால்', 'ముప్పావు'],
]) for (const w of words) FRACTIONS.set(skeleton(w), v);
export const spokenFraction = (token) => (token ? FRACTIONS.get(token.sk) ?? null : null);

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;

/** A quantity in the product's own unit, or null when it can't be converted (a packet of loose rice). */
export function toUnit(qty, from, to) {
  if (!from || from === to) return round3(qty);
  return UNITS[from]?.kind === 'count' && UNITS[to]?.kind === 'count' ? round3(qty) : null;
}

/** "2 kg", "500 g" on screen and for the voice. */
export function qtyText(qty, unit, lang = 'en') {
  const n = Number(qty);
  const small = SMALL[unit] && Math.abs(n) > 0 && Math.abs(n) < 1;
  const names = small ? SMALL[unit] : UNITS[unit] || UNITS.piece;
  const value = small ? Math.round(n * 1000) : round3(n);
  return { show: `${value} ${names.show[lang] || names.show.en}`, say: `${value} ${names.say[lang] || names.say.en}` };
}

// ── catalogue ────────────────────────────────────────────────────────────────

// Names are [shown, spoken]. Prices and levels are starting values the owner changes.
const item = (key, en, ta, hi, te, unit, price, low, opening, words) => ({
  key, unit, price, low, opening, names: { en: [en, en], ta, hi, te }, words: [en, ta, hi, te, ...words].flat(),
});
export const CATALOG = [
  item('rice', 'rice', ['arisi', 'அரிசி'], ['chawal', 'चावल'], ['biyyam', 'బియ్యం'], 'kg', 60, 20, 80, []),
  item('sugar', 'sugar', ['sakkarai', 'சர்க்கரை'], ['cheeni', 'चीनी'], ['chakkera', 'చక్కెర'], 'kg', 46, 5, 12, ['sarkarai', 'chini']),
  item('oil', 'oil', ['ennai', 'எண்ணெய்'], ['tel', 'तेल'], ['nune', 'నూనె'], 'litre', 150, 5, 14, ['nallennai']),
  item('dal', 'dal', ['paruppu', 'பருப்பு'], ['daal', 'दाल'], ['pappu', 'పప్పు'], 'kg', 140, 5, 18, ['thuvaram']),
  item('milk', 'milk', ['paal', 'பால்'], ['doodh', 'दूध'], ['paalu', 'పాలు'], 'packet', 28, 10, 30, []),
  item('flour', 'atta', ['maavu', 'மாவு'], ['aata', 'आटा'], ['pindi', 'పిండి'], 'kg', 50, 5, 15, ['flour']),
  item('rava', 'rava', ['ravai', 'ரவை'], ['suji', 'सूजी'], ['rava', 'రవ్వ'], 'kg', 50, 3, 8, []),
  item('salt', 'salt', ['uppu', 'உப்பு'], ['namak', 'नमक'], ['uppu', 'ఉప్పు'], 'kg', 25, 5, 12, []),
  item('egg', 'eggs', ['muttai', 'முட்டை'], ['ande', 'अंडे'], ['gudlu', 'గుడ్లు'], 'piece', 7, 24, 18, ['egg', 'anda']),
  item('onion', 'onion', ['vengayam', 'வெங்காயம்'], ['pyaaz', 'प्याज़'], ['ullipayalu', 'ఉల్లిపాయలు'], 'kg', 40, 5, 20, ['onions', 'pyaz']),
  item('tomato', 'tomato', ['thakkali', 'தக்காளி'], ['tamatar', 'टमाटर'], ['tamata', 'టమాటా'], 'kg', 40, 5, 10, ['tomatoes']),
  item('soap', 'soap', ['soap', 'சோப்பு'], ['sabun', 'साबुन'], ['sabbu', 'సబ్బు'], 'piece', 35, 10, 40, ['sopu']),
  item('biscuit', 'biscuit', ['biscuit', 'பிஸ்கட்'], ['biscuit', 'बिस्कुट'], ['biscuit', 'బిస్కెట్'], 'packet', 10, 20, 60, ['biscuits']),
  item('bread', 'bread', ['bread', 'பிரெட்'], ['bread', 'ब्रेड'], ['bread', 'బ్రెడ్'], 'packet', 45, 4, 12, []),
  item('tea', 'tea', ['tea thool', 'டீ தூள்'], ['chai patti', 'चाय पत्ती'], ['tea podi', 'టీ పొడి'], 'packet', 60, 5, 15, ['chai', 'चाय']),
  item('jaggery', 'jaggery', ['vellam', 'வெல்லம்'], ['gud', 'गुड़'], ['bellam', 'బెల్లం'], 'kg', 70, 3, 8, []),
];
const BY_KEY = new Map(CATALOG.map((c) => [c.key, c]));
const KEY_BY_SOUND = new Map();
for (const c of CATALOG) for (const w of c.words) if (!/\s/.test(w) && !KEY_BY_SOUND.has(skeleton(w))) KEY_BY_SOUND.set(skeleton(w), c.key);

/** Catalogue key of a spoken item word, or null. */
export const catalogKey = (word) => KEY_BY_SOUND.get(skeleton(word)) || null;

/** Fields of a new product for a spoken word. */
export function productFields(word, unit = null) {
  const c = BY_KEY.get(catalogKey(word));
  if (c) return { key: c.key, name: c.names.en[0], name_ta: c.names.ta[1], unit: c.unit, price: null, low_at: c.low };
  const latin = transliterate(String(word)).trim();
  return { key: null, name: latin.charAt(0).toUpperCase() + latin.slice(1), name_ta: latin === word ? null : word, unit: unit || 'piece', price: null, low_at: null };
}

const live = (products) => (products || []).filter((p) => !p.deleted_at);

/** The shop's product for a spoken word ("cheeni" finds sugar), or null. */
export function findProduct(word, products) {
  const sk = skeleton(word);
  if (!sk) return null;
  const list = live(products);
  const named = list.find((p) => skeleton(p.name) === sk || (p.name_ta && skeleton(p.name_ta) === sk));
  const key = KEY_BY_SOUND.get(sk);
  return named || (key && list.find((p) => p.key === key)) || null;
}

/** A product's name in a language: { show, say }. */
export function productName(p, lang = 'en') {
  const c = p.key && BY_KEY.get(p.key);
  if (c && p.name === c.names.en[0]) {
    const [show, say] = c.names[lang] || c.names.en;
    return { show, say };
  }
  return { show: p.name, say: (lang === 'ta' && p.name_ta) || p.name };
}

// ── sale lines ───────────────────────────────────────────────────────────────

/**
 * Spoken lines [{ word, qty, unit }] -> lines for an entry, in each product's own unit:
 *   { product_id, name, qty, unit, price }   qty null = not said, or can't be converted
 */
export function saleLines(lines, products) {
  return (lines || []).map((l) => {
    const p = (l.product_id && live(products).find((x) => x.id === l.product_id)) || findProduct(l.word ?? l.name, products);
    if (!p) return { product_id: null, name: l.word ?? l.name, qty: l.qty ?? null, unit: l.unit || null, price: null };
    const qty = l.qty == null ? null : toUnit(l.qty, l.unit, p.unit);
    return {
      product_id: p.id, name: l.word ?? l.name, qty, unit: qty == null && l.qty != null ? l.unit : p.unit, price: p.price ?? null,
      ...(qty == null && l.qty != null ? { said: l.qty } : {}),
    };
  });
}

/** Price of the whole sale from the price list, in whole rupees, or null if anything is unknown. */
export function quote(lines) {
  if (!lines?.length) return null;
  let total = 0;
  for (const l of lines) {
    if (!(l.qty > 0) || !(Number(l.price) > 0)) return null;
    total += l.qty * Number(l.price);
  }
  return Math.round(total) || null;
}

/** "2 kg sugar" / "sakkarai 2 kilo" for the lines that carry a quantity; null if none do. */
export function linesText(lines, products, lang = 'en') {
  const parts = (lines || []).filter((l) => (l.qty ?? l.said) > 0).map((l) => {
    const p = live(products).find((x) => x.id === l.product_id);
    const n = p ? productName(p, lang) : { show: l.name, say: l.name };
    const q = qtyText(l.qty ?? l.said, l.unit || 'piece', lang);
    return lang === 'ta' ? { show: `${n.show} ${q.show}`, say: `${n.say} ${q.say}` } : { show: `${q.show} ${n.show}`, say: `${q.say} ${n.say}` };
  });
  return parts.length ? { show: parts.map((x) => x.show).join(', '), say: parts.map((x) => x.say).join(', ') } : null;
}

/** Item text kept on the entry and shown in lists and statements: "sakkarai 2 kg". */
export const itemLabels = (lines) =>
  lines.map((l) => ((l.qty ?? l.said) > 0 ? `${l.name} ${qtyText(l.qty ?? l.said, l.unit || 'piece', 'en').show}` : l.name));

// ── stock ────────────────────────────────────────────────────────────────────

const isSale = (e) => isLive(e) && (e.type === 'credit' || e.type === 'cash');

/** product_id -> stock now. Products nobody has counted or received yet are not in the map. */
export function stockLevels(moves, entries) {
  const m = new Map();
  for (const v of moves || []) if (!v.deleted_at) m.set(v.product_id, (m.get(v.product_id) || 0) + Number(v.qty));
  for (const e of entries || []) {
    if (!e.lines?.length || !isSale(e)) continue;
    for (const l of e.lines) if (l.product_id && l.qty > 0 && m.has(l.product_id)) m.set(l.product_id, m.get(l.product_id) - Number(l.qty));
  }
  for (const [k, v] of m) m.set(k, round3(v));
  return m;
}

/** Products at or under their low level, emptiest first. */
export function lowStock(products, levels) {
  return live(products)
    .filter((p) => p.low_at != null && levels.has(p.id) && levels.get(p.id) <= Number(p.low_at))
    .map((p) => ({ product: p, qty: levels.get(p.id) }))
    .sort((a, b) => a.qty / (Number(a.product.low_at) || 1) - b.qty / (Number(b.product.low_at) || 1));
}

/** A product's stock history, newest first: received, corrected and sold, with the stock after each. */
export function stockHistory(productId, moves, entries) {
  const rows = [
    ...(moves || []).filter((v) => v.product_id === productId && !v.deleted_at).map((v) => ({ id: v.id, kind: v.kind, qty: Number(v.qty), at: v.created_at })),
    ...(entries || []).filter((e) => isSale(e) && e.lines?.length).flatMap((e) => {
      const qty = e.lines.reduce((s, l) => s + (l.product_id === productId ? Number(l.qty || 0) : 0), 0);
      return qty ? [{ id: e.id, kind: 'sale', qty: -qty, at: e.created_at, customer_id: e.customer_id }] : [];
    }),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  let run = 0;
  return rows.map((r) => ({ ...r, after: (run = round3(run + r.qty)) })).reverse();
}
