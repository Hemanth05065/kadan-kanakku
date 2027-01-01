// Scoring shared by the in-app Accuracy lab and scripts/eval-*.mjs.
import { tokenize } from './numbers.js';
import { catalogKey } from './products.js';
import { parseLocal } from './localParser.js';
import { buildNameIndex, resolveName, displayName } from './names.js';

/**
 * Word error rate between what was said and what was heard, compared by sound skeleton so
 * script and spelling differences don't count as errors (முருகன் = Murugan, 240 = 240).
 */
export function wordErrorRate(reference, hypothesis) {
  const ref = tokenize(reference).map((t) => t.sk).filter(Boolean);
  const hyp = tokenize(hypothesis).map((t) => t.sk).filter(Boolean);
  if (!ref.length) return hyp.length ? 1 : 0;
  let prev = Array.from({ length: hyp.length + 1 }, (_, i) => i);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[hyp.length] / ref.length;
}

/** Customers of the evaluation set, with stable ids. */
export function evalCustomers(data) {
  return data.customers.map((c, i) => ({ id: `c${i + 1}`, ...c }));
}

/** Understand a transcript against the evaluation customers and compare with the expected command. */
export function scoreUnderstanding(expected, transcript, customers, parse = null) {
  const index = buildNameIndex(customers);
  const p = parse || parseLocal(transcript, { index, defaultLang: 'ta' });
  let who = null;
  if (p.customer_id) who = customers.find((c) => c.id === p.customer_id)?.name ?? null;
  else if (p.customer_name) {
    const r = resolveName(p.customer_name, index);
    who = r.status === 'match' ? r.customer.name : r.status === 'none' ? `new:${displayName(p.customer_name)}` : 'ambiguous';
  }
  const intent = p.intent === expected.intent;
  const amount = (p.amount ?? null) === (expected.amount ?? null) || Number(p.amount) === Number(expected.amount);
  const customer = String(who ?? '').toLowerCase() === String(expected.customer ?? '').toLowerCase();
  // Goods, where the case lists them: every item and its quantity must be right.
  const sig = (pairs) => pairs.filter(([, q]) => q > 0).map(([w, q]) => `${catalogKey(w) || w}:${Number(q)}`).sort().join('|');
  const goods = !expected.goods || sig(expected.goods) === sig((p.lines || []).map((l) => [l.word ?? l.item, l.qty]));
  const exact = intent && amount && customer && goods;
  // Credit and payment are never saved silently without a known customer: the app asks who it
  // is, which of two, or whether to add the new name.
  const asksWho = (!who || who === 'ambiguous' || who.startsWith('new:')) && ['credit', 'payment'].includes(p.intent);
  const silentWrong = !exact && !asksWho && ['credit', 'payment', 'cash_sale', 'stock_in', 'stock_set', 'set_price'].includes(p.intent) && (p.confidence ?? 0) >= 0.8 && Number(p.amount) <= 2000;
  return { intent, amount, customer, goods, exact, silentWrong, got: { intent: p.intent, customer: who, amount: p.amount ?? null, confidence: p.confidence } };
}
