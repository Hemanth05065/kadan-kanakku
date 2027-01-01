// Understanding = open LLM (server) + deterministic Tamil/English grammar (on device).
// The LLM handles messy phrasing; the grammar catches number and name slips and keeps
// working with no internet. Disagreements lower confidence, which makes the app confirm aloud.
import { getState } from '../lib/store.js';
import { parseLocal } from '../lib/localParser.js';
import { buildNameIndex, resolveName } from '../lib/names.js';
import { serverAvailable, callFunction, NotConfigured } from './server.js';
import { catalogKey } from '../lib/products.js';
import { PACKS } from '../i18n/index.js';

function compactCustomers(customers, aliases) {
  const byId = new Map();
  for (const a of aliases) {
    if (a.deleted_at) continue;
    if (!byId.has(a.customer_id)) byId.set(a.customer_id, []);
    byId.get(a.customer_id).push(a.alias);
  }
  return customers
    .filter((c) => !c.deleted_at)
    .map((c) => ({ id: c.id, name: c.name, ...(c.name_ta ? { name_ta: c.name_ta } : {}), ...(byId.get(c.id) ? { aliases: byId.get(c.id) } : {}) }));
}

/** Same goods in the same quantities, whichever language each engine wrote them in. */
function sameGoods(a, b) {
  const sig = (lines) => lines.filter((l) => l.qty > 0).map((l) => `${catalogKey(l.word) || l.word.toLowerCase()}:${Number(l.qty)}`).sort().join('|');
  return sig(a) === sig(b);
}

const SALES = ['credit', 'cash_sale'];
const GOODS = [...SALES, 'stock_in', 'stock_set'];
const QUESTIONS = ['query_balance', 'query_top', 'query_today', 'query_collect', 'query_stock', 'query_low', 'query_price'];

export function mergeParses(llm, local, index = []) {
  if (!llm) return local;
  const llmLines = (llm.lines || []).filter((l) => l?.item).map((l) => ({ word: l.item, qty: l.qty ?? null, unit: l.unit ?? null }));
  const out = { ...llm, lines: llmLines, source: 'llm' };
  // The LLM missed what the grammar is sure about -> use the grammar.
  if (llm.intent === 'unclear' && local.intent !== 'unclear' && local.confidence >= 0.8) return { ...local, source: 'local' };
  // Two different questions: the grammar knows the shop's fixed phrases, and no entry is at stake.
  if (QUESTIONS.includes(llm.intent) && QUESTIONS.includes(local.intent) && llm.intent !== local.intent && local.confidence >= 0.8) return { ...local, source: 'local' };
  // The LLM picked an account whose name is not the one that was heard (a new customer put on
  // the nearest name): give a clearly heard name back to the app's own matching, and ask.
  if (out.customer_id && local.customer_name && index.length) {
    const own = resolveName(local.customer_name, index);
    if (own.status === 'none' || (own.status === 'match' && own.customer.id !== out.customer_id)) {
      out.confidence = Math.min(out.confidence, 0.7);
      if (local.confidence >= 0.8) Object.assign(out, { customer_id: own.customer?.id ?? null, customer_name: local.customer_name });
    }
  }
  if (['credit', 'payment', 'cash_sale', 'set_price'].includes(out.intent)) {
    if (out.amount == null && local.amount != null) {
      out.amount = local.amount;
      out.confidence = Math.min(out.confidence, 0.75);
    } else if (local.amount != null && out.amount != null && Number(out.amount) !== Number(local.amount) && (local.amountFromDigits || local.confidence >= 0.8)) {
      // The grammar read another amount, in digits or words: never save silently.
      out.confidence = Math.min(out.confidence, 0.6);
      if (local.confidence >= 0.8) out.amount = local.amount;
    }
  }
  if (GOODS.includes(out.intent)) {
    const heard = (local.lines || []).some((l) => l.qty > 0);
    if (heard && llmLines.some((l) => l.qty > 0) && !sameGoods(llmLines, local.lines)) out.confidence = Math.min(out.confidence, 0.6);
    if (heard || !llmLines.length) out.lines = local.lines || [];
    // No price was heard, yet the LLM has one: it read the quantity as rupees or made it up.
    // Leave it to the price list, and ask in case a price was said that the grammar missed.
    if (SALES.includes(out.intent) && heard && local.amount == null && out.amount != null) {
      out.confidence = Math.min(out.confidence, 0.7);
      if (local.confidence >= 0.8) out.amount = null;
    }
  } else if (!llmLines.length) out.lines = local.lines || [];
  // Money in, goods in and sales change different books: when the engines disagree, ask, and
  // offer the grammar's reading, which was right far more often when we scored both.
  if ([...GOODS, 'payment'].includes(out.intent) && local.intent !== out.intent && local.confidence >= 0.8 && local.intent !== 'unclear') return { ...local, confidence: Math.min(out.confidence, 0.6), source: 'local' };
  if (!out.customer_name && local.customer_name) out.customer_name = local.customer_name;
  if (!out.items?.length && local.items?.length) out.items = local.items;
  if (!out.yes_no && local.yes_no) out.yes_no = local.yes_no;
  return out;
}

export async function understand(transcript, context = null) {
  const s = getState();
  const index = buildNameIndex(s.customers, s.aliases);
  const defaultLang = PACKS[s.settings.replyLang] ? s.settings.replyLang : (s.settings.speechLang || 'en-IN').slice(0, 2);
  const local = parseLocal(transcript, { index, defaultLang, products: s.products });

  let llm = null;
  if (serverAvailable('understand')) {
    try {
      llm = await callFunction('understand', {
        transcript,
        customers: compactCustomers(s.customers, s.aliases),
        products: s.products.filter((p) => !p.deleted_at).map((p) => p.name).slice(0, 200),
        context,
      }, 10000);
    } catch (err) {
      if (!(err instanceof NotConfigured)) console.warn('LLM failed, using on-device grammar', err);
    }
  }
  return { ...mergeParses(llm, local, index), transcript };
}
