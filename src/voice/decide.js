// The conversation brain. Pure: (parse, conversation, ledger context) -> action.
// The voice hook carries out the action (speak, count down, save, ask, open the form).
//
// Rules from the field:
//  • complete + confident (>= 0.8) + not large  -> confirm aloud, auto-save after 3 s
//  • large (> ₹2,000) or unsure                  -> "1,500-nu sonneenga, sariya?" first
//  • something missing                           -> ONE short question, then listen
//  • unknown name                                -> offer to add a new customer
//  • two names sound alike                       -> "Murugan anna-va, Murugesan-a?"
//  • corrections are remembered as aliases
//  • goods with a quantity                       -> priced from the price list, taken off the stock
//  • two failures                                -> "type it" + manual form; the clip goes to Needs review
import { LIMITS } from '../lib/config.js';
import { reply, PACKS } from '../i18n/index.js';
import { resolveName, buildNameIndex, displayName, tamilName, nativeNameFor } from '../lib/names.js';
import { balanceOf, balances, todayStats, totalPending } from '../lib/ledger.js';
import { collectionList } from '../lib/collect.js';
import { saleLines, quote, linesText, itemLabels, findProduct, productFields, productName, toUnit, qtyText, UNITS, stockLevels, lowStock } from '../lib/products.js';
import { fmt, sayNum } from '../lib/util.js';
import { skeleton } from '../lib/translit.js';
import { tokenize } from '../lib/numbers.js';
import { nameKeyOf } from './voicePack.js';

export const EMPTY_CONVO = Object.freeze({ awaiting: null, pending: null, failures: 0 });

const label = (c) => (c.honorific ? `${c.name} ${c.honorific}` : c.name);
// Speak the native-script name when it is in the reply language's script (முருகன் அண்ணா for Tamil).
const sayName = (c, lang) => nativeNameFor(c.name_ta, lang) || label(c);
const spokenShow = (s) => displayName(s) || s;
const spokenSay = (s, lang) => nativeNameFor(tamilName(s), lang) || spokenShow(s);

const FIRST = new Set(['first', 'mutal', 'mutalla', 'motal', 'motalla', 'mutalatu', 'mutalavatu', 'mutalil'].map(skeleton));
const SECOND = new Set(['second', 'rentavatu', 'rentamatu', 'rentavatu', 'iranṭavatu', 'irantavatu', 'aduttatu', 'next'].map(skeleton));

function pickLang(parse, convo, ctx) {
  if (PACKS[ctx.replyLang]) return ctx.replyLang;
  if (convo.awaiting && convo.pending?.lang) return convo.pending.lang;
  return PACKS[parse.language] ? parse.language : 'ta';
}

const r = (key, lang, params) => reply(key, lang, params);

function ask(key, params, awaiting, pending, convo, options = []) {
  return {
    kind: 'ask',
    reply: r(key, pending.lang, params),
    awaiting,
    options,
    convo: { awaiting, pending, failures: convo.failures },
  };
}

const answer = (key, lang, params = {}, extra = {}) => ({ kind: 'answer', reply: r(key, lang, params), convo: { ...EMPTY_CONVO }, ...extra });

/** Several replies said one after the other, as one. */
function together(...list) {
  const all = list.filter(Boolean);
  if (all.length === 1) return all[0];
  return { ...all[0], show: all.map((x) => x.show).join(' '), say: all.map((x) => x.say).join(' '), chain: all };
}

const YES_NO = [{ value: 'yes', label: 'yes' }, { value: 'no', label: 'no' }];

function newPending(parse, lang) {
  return {
    intent: parse.intent,
    customer_name: parse.customer_name || null,
    llm_customer_id: parse.customer_id || null,
    customer_id: null,
    amount: parse.amount ?? null,
    items: parse.items || [],
    lines: parse.lines || [],
    confidence: parse.confidence ?? 0.5,
    lang,
    transcripts: parse.transcript ? [parse.transcript] : [],
    clipKey: parse.clipKey ?? null,
    clarified: false,
    confirmed: false,
  };
}

const withUtterance = (p, parse, patch = {}) => ({
  ...p,
  ...patch,
  transcripts: parse.transcript ? [...p.transcripts, parse.transcript] : p.transcripts,
});

export function toEntryFields(p, lines = []) {
  const counted = lines.some((l) => (l.qty ?? l.said) > 0);
  return {
    customer_id: p.customer_id,
    type: p.intent === 'cash_sale' ? 'cash' : p.intent,
    amount: Number(p.amount),
    items: counted ? itemLabels(lines) : p.items || [],
    lines: counted ? lines : [],
    transcript: p.transcripts.join(' → ') || null,
    confidence: p.clarified || p.confirmed ? Math.max(p.confidence, 0.8) : p.confidence,
    lang: p.lang,
    source: 'voice',
    status: 'confirmed',
  };
}

// ── goods: sales with quantities, stock and prices ──────────────────────────

const levelsOf = (ctx) => stockLevels(ctx.moves, ctx.entries);

/** A product named in a reply: { item, itemSay }. */
const named = (p, lang) => {
  const n = productName(p, lang);
  return { item: n.show, itemSay: n.say };
};
const withQty = (key, qty, unit, lang) => {
  const q = qtyText(qty, unit, lang);
  return { [key]: q.show, [`${key}Say`]: q.say };
};

function lowReply(list, lang) {
  if (!list.length) return null;
  const parts = list.slice(0, 3).map(({ product, qty }) => ({ n: productName(product, lang), q: qtyText(Math.max(0, qty), product.unit, lang) }));
  return r('stock_low', lang, {
    list: parts.map((x) => `${x.n.show} ${x.q.show}`).join(', '),
    listSay: parts.map((x) => `${x.n.say} ${x.q.say}`).join(', '),
  });
}

/** What a sale means for the shelf: goods it could not count, and goods it leaves running low. */
function shelfNotes(lines, lang, ctx) {
  const products = ctx.products || [];
  const notes = [];
  const odd = lines.find((l) => l.product_id && l.said > 0);
  if (odd) {
    const p = products.find((x) => x.id === odd.product_id);
    notes.push(r('stock_unit', lang, { ...named(p, lang), unit: UNITS[p.unit].show[lang], unitSay: UNITS[p.unit].say[lang] }));
  }
  const levels = levelsOf(ctx);
  const sold = new Set();
  for (const l of lines) {
    if (!l.product_id || !(l.qty > 0) || !levels.has(l.product_id)) continue;
    levels.set(l.product_id, Math.round((levels.get(l.product_id) - l.qty) * 1000) / 1000);
    sold.add(l.product_id);
  }
  notes.push(lowReply(lowStock(products.filter((x) => sold.has(x.id)), levels), lang));
  return notes;
}

/** Amount and wording of a sale's goods. The amount said always wins over the price list. */
function goodsOf(p, ctx) {
  const lines = saleLines(p.lines, ctx.products);
  const what = linesText(lines, ctx.products, p.lang);
  const amount = Number(p.amount) > 0 ? Number(p.amount) : quote(lines);
  return { lines, what, amount };
}

/** Sold for cash: no customer, no balance. */
function evaluateCash(p, convo, ctx) {
  const { lang } = p;
  const { lines, what, amount } = goodsOf(p, ctx);
  if (!(amount > 0)) return ask('ask_amount', {}, 'amount', { ...p, amount: null }, convo);
  p = { ...p, amount };
  const names = lines.map((l) => {
    const prod = (ctx.products || []).find((x) => x.id === l.product_id);
    return prod ? productName(prod, lang) : { show: l.name, say: l.name };
  });
  const join = (k) => names.map((n) => n[k]).join(', ');
  const params = {
    what: what?.show || join('show') || '₹', whatSay: what?.say || join('say'),
    amt: fmt(amount), amtSay: sayNum(amount), amtN: amount,
  };
  if (!names.length) params.what = params.whatSay = PACKS[lang].labels.cash_sale;
  const unsure = (p.confidence ?? 0) < LIMITS.CONFIDENCE_OK && !p.clarified;
  if (!p.confirmed && (amount > LIMITS.LARGE_AMOUNT || unsure)) return ask('confirm_cash', params, 'confirm', p, convo, YES_NO);
  return {
    kind: p.confirmed ? 'save' : 'pending_save',
    reply: together(r('cash_saved', lang, params), ...shelfNotes(lines, lang, ctx)),
    entry: toEntryFields({ ...p, customer_id: null }, lines),
    clipKey: p.clipKey,
    convo: { ...EMPTY_CONVO },
  };
}

/** Goods received, or a count corrected: "Received 50 kg rice stock", "sugar stock 20 kg dhaan". */
function evaluateStock(p, convo, ctx) {
  const { lang } = p;
  const levels = levelsOf(ctx);
  const set = p.intent === 'stock_set';
  const moves = [];
  for (const l of p.lines.filter((x) => x.qty > 0 || (set && x.qty === 0))) {
    const product = findProduct(l.word, ctx.products);
    const shown = product || productFields(l.word, l.unit);
    const qty = toUnit(l.qty, l.unit, shown.unit);
    if (qty == null) return answer('stock_unit', lang, { ...named(shown, lang), unit: UNITS[shown.unit].show[lang], unitSay: UNITS[shown.unit].say[lang] });
    moves.push({ product_id: product?.id || null, product: product ? null : shown, shown, kind: set ? 'count' : 'in', qty });
  }
  if (!moves.length) return fail(convo, lang, 'unclear');
  const say = (key) => together(...moves.map((m) => r(key, lang, {
    ...named(m.shown, lang),
    ...withQty('qty', m.qty, m.shown.unit, lang),
    ...withQty('total', Math.round(((levels.get(m.product_id) || 0) + m.qty) * 1000) / 1000, m.shown.unit, lang),
  })));
  if (!p.confirmed && (p.confidence ?? 0) < LIMITS.CONFIDENCE_OK) {
    return { kind: 'ask', reply: say(set ? 'confirm_stock_set' : 'confirm_stock_in'), awaiting: 'confirm_stock', options: YES_NO, convo: { awaiting: 'confirm_stock', pending: p, failures: convo.failures } };
  }
  return {
    kind: p.confirmed ? 'save' : 'pending_save',
    reply: say(set ? 'stock_fixed' : 'stock_added'),
    stock: moves.map(({ shown, ...m }) => ({ ...m, transcript: p.transcripts.join(' → ') || null, lang })),
    clipKey: p.clipKey,
    convo: { ...EMPTY_CONVO },
  };
}

const priceParams = (product, amount, lang) => ({
  ...named(product, lang), amt: fmt(amount), amtSay: sayNum(amount), unit: UNITS[product.unit].show[lang], unitSay: UNITS[product.unit].say[lang],
});

function setPrice(p, ctx) {
  const { lang } = p;
  const l = p.lines[0];
  const product = findProduct(l.word, ctx.products);
  const shown = product || productFields(l.word, l.unit);
  const per = l.qty > 0 ? toUnit(l.qty, l.unit, shown.unit) : 1;
  if (!per) return answer('stock_unit', lang, { ...named(shown, lang), unit: UNITS[shown.unit].show[lang], unitSay: UNITS[shown.unit].say[lang] });
  const price = Math.round((Number(p.amount) / per) * 100) / 100;
  return {
    kind: 'pending_save',
    reply: r('price_set', lang, priceParams(shown, price, lang)),
    price: { product_id: product?.id || null, product: product ? null : shown, price, lang },
    clipKey: p.clipKey,
    convo: { ...EMPTY_CONVO },
  };
}

/** "Sugar stock evlo?" and "sugar price evlo?" */
function goodsAnswer(parse, ctx, lang) {
  const levels = levelsOf(ctx);
  const answers = (parse.lines || []).slice(0, 3).map((l) => {
    const p = findProduct(l.word, ctx.products);
    const shown = p || productFields(l.word);
    if (parse.intent === 'query_price') {
      return p && Number(p.price) > 0 ? r('price_set', lang, priceParams(p, Number(p.price), lang)) : r('price_unknown', lang, named(shown, lang));
    }
    if (!p || !levels.has(p.id)) return r('stock_unknown', lang, named(shown, lang));
    return r('stock_is', lang, { ...named(p, lang), ...withQty('total', Math.max(0, levels.get(p.id)), p.unit, lang) });
  });
  if (!answers.length) return fail(EMPTY_CONVO, lang, 'unclear', parse);
  return { kind: 'answer', reply: together(...answers), convo: { ...EMPTY_CONVO } };
}

/** Continue a pending command once everything we know is filled in. */
export function evaluate(p, convo, ctx) {
  const lang = p.lang;
  if (p.intent === 'cash_sale') return evaluateCash(p, convo, ctx);
  if (p.intent === 'stock_in' || p.intent === 'stock_set') return evaluateStock(p, convo, ctx);
  if (!p.customer_id) {
    if (!p.customer_name) return ask('ask_who', {}, 'customer', p, convo);
    const res = resolveName(p.customer_name, ctx.index, p.llm_customer_id);
    if (res.status === 'match') {
      p = { ...p, customer_id: res.customer.id };
    } else if (res.status === 'ambiguous') {
      const [a, b] = res.candidates;
      return ask(
        'ask_which',
        { a: label(a), aSay: sayName(a, lang), aKey: nameKeyOf(a), b: label(b), bSay: sayName(b, lang), bKey: nameKeyOf(b) },
        'choice',
        { ...p, candidates: [a.id, b.id] },
        convo,
        [{ value: `id:${a.id}`, label: label(a) }, { value: `id:${b.id}`, label: label(b) }, { value: 'new', label: 'new_customer' }],
      );
    } else if (res.status === 'weak') {
      const [a] = res.candidates;
      return ask(
        'ask_is_it',
        { a: label(a), aSay: sayName(a, lang), aKey: nameKeyOf(a) },
        'choice',
        { ...p, candidates: [a.id] },
        convo,
        [{ value: `id:${a.id}`, label: label(a) }, { value: 'new', label: 'new_customer' }],
      );
    } else {
      const params = { name: spokenShow(p.customer_name), nameSay: spokenSay(p.customer_name, lang) };
      if (p.intent === 'query_balance' || p.intent === 'show_pay') return answer('no_account', lang, params);
      return ask('ask_new_customer', params, 'new_customer', p, convo, YES_NO);
    }
  }

  const c = ctx.customers.find((x) => x.id === p.customer_id);
  if (!c) return answer('try_again', lang);
  const bal = balanceOf(ctx.entries, c.id);
  const who = { name: label(c), nameSay: sayName(c, lang), nameKey: nameKeyOf(c) };

  if (p.intent === 'query_balance') {
    const key = bal > 0 ? 'balance' : bal < 0 ? 'advance' : 'balance_zero';
    return answer(key, lang, { ...who, total: fmt(Math.abs(bal)), totalSay: sayNum(Math.abs(bal)), totalN: Math.abs(bal) }, { customerId: c.id });
  }
  if (p.intent === 'add_customer') return answer('customer_exists', lang, who, { customerId: c.id });

  if (p.intent === 'show_pay') {
    const amt = Number(p.amount) > 0 ? Number(p.amount) : bal;
    if (!(amt > 0)) {
      const key = bal < 0 ? 'advance' : 'balance_zero';
      return answer(key, lang, { ...who, total: fmt(Math.abs(bal)), totalSay: sayNum(Math.abs(bal)), totalN: Math.abs(bal) }, { customerId: c.id });
    }
    if (!ctx.upi) return answer('upi_missing', lang);
    return answer('pay_qr', lang, { ...who, amt: fmt(amt), amtSay: sayNum(amt), amtN: amt }, { kind: 'show_pay', customerId: c.id, amount: amt });
  }

  const goods = p.intent === 'credit' ? goodsOf(p, ctx) : { lines: [], what: null, amount: p.amount };
  if (goods.amount > 0) p = { ...p, amount: goods.amount };
  if (!(Number(p.amount) > 0)) return ask('ask_amount', {}, 'amount', { ...p, amount: null }, convo);

  const amount = Number(p.amount);
  const total = bal + (p.intent === 'credit' ? amount : -amount);
  const params = { ...who, amt: fmt(amount), amtSay: sayNum(amount), amtN: amount, total: fmt(total), totalSay: sayNum(total), totalN: total,
    ...(goods.what ? { what: goods.what.show, whatSay: goods.what.say } : {}) };
  const unsure = (p.confidence ?? 0) < LIMITS.CONFIDENCE_OK && !p.clarified;
  if (!p.confirmed && (amount > LIMITS.LARGE_AMOUNT || unsure)) {
    return ask(goods.what ? 'confirm_credit' : 'confirm_amount', params, 'confirm', p, convo, YES_NO);
  }
  return {
    kind: p.confirmed ? 'save' : 'pending_save',
    reply: together(r(p.intent === 'credit' ? 'credit_saved' : 'payment_saved', lang, params), ...shelfNotes(goods.lines, lang, ctx)),
    entry: toEntryFields(p, goods.lines),
    clipKey: p.clipKey,
    customerId: c.id,
    convo: { ...EMPTY_CONVO },
  };
}

/** After the owner agreed to add a new customer. */
export function afterCustomerAdded(p, customer, ctx) {
  const lang = p.lang;
  const added = r('customer_added', lang, { name: label(customer), nameSay: sayName(customer, lang), nameKey: nameKeyOf(customer) });
  if (!['credit', 'payment', 'query_balance'].includes(p.intent)) return { kind: 'answer', reply: added, convo: { ...EMPTY_CONVO } };
  const next = evaluate({ ...p, customer_id: customer.id, clarified: true }, EMPTY_CONVO, ctx);
  return { ...next, reply: together(added, ...(next.reply.chain || [next.reply])) };
}

export function fail(convo, lang, reason, parse = null) {
  const failures = (convo.failures || 0) + 1;
  if (failures >= LIMITS.MAX_FAILURES) {
    const p = convo.pending;
    return {
      kind: 'manual',
      reply: r('failed_twice', lang),
      review: reason,
      prefill: {
        type: p?.intent === 'payment' ? 'payment' : p?.intent === 'cash_sale' ? 'cash' : 'credit',
        customer_id: p?.customer_id || null,
        // Only names from a recognised command; a garbled word is not a customer.
        customer_name: p?.customer_name || (parse && parse.intent !== 'unclear' ? parse.customer_name : null) || null,
        amount: p?.amount ?? parse?.amount ?? null,
        items: itemLabels(saleLines(p?.lines || parse?.lines, [])).length ? itemLabels(saleLines(p?.lines || parse?.lines, [])) : p?.items || parse?.items || [],
      },
      convo: { ...EMPTY_CONVO },
    };
  }
  const key = reason === 'noisy' || reason === 'quiet' ? 'come_closer' : convo.awaiting === 'amount' ? 'ask_amount' : 'try_again';
  return { kind: 'fail', reply: r(key, lang), review: reason, convo: { ...convo, failures } };
}

function topAnswer(ctx, lang) {
  const bal = balances(ctx.entries);
  const top = ctx.customers
    .filter((c) => !c.deleted_at && (bal.get(c.id) || 0) > 0)
    .sort((a, b) => bal.get(b.id) - bal.get(a.id))
    .slice(0, 3);
  if (!top.length) return answer('top_none', lang);
  return answer('top', lang, {
    list: top.map((c) => `${label(c)} ${fmt(bal.get(c.id))}`).join(', '),
    listSay: top.map((c) => `${sayName(c, lang)} ${sayNum(bal.get(c.id))}`).join(', '),
    items: top.map((c) => ({ nameKey: nameKeyOf(c), n: bal.get(c.id) })),
  });
}

/** "Indru vasool: Selvi akka 2,150, Murugesan 380." Who to ask for money today (see lib/collect.js). */
export function collectAnswer(ctx, lang, now = new Date()) {
  const list = collectionList(ctx.customers, ctx.entries, now, { limit: 3 });
  if (!list.length) return answer('collect_none', lang);
  return answer('collect_list', lang, {
    list: list.map((c) => `${label(c)} ${fmt(c.balance)}`).join(', '),
    listSay: list.map((c) => `${sayName(c, lang)} ${sayNum(c.balance)}`).join(', '),
    items: list.map((c) => ({ nameKey: nameKeyOf(c), n: c.balance })),
  });
}

/**
 * "Indru virpanai 3,840, adhula rokkam 500. Indru 3,340 kadan, 100 varavu. Mottham baaki 8,400.
 * Sarakku kammi: muttai 18 pcs." Sales are left out for a ledger with no goods and no cash sales.
 */
export function todayAnswer(ctx, lang) {
  const s = todayStats(ctx.entries);
  const total = totalPending(balances(ctx.entries));
  const sales = s.credit + s.cash;
  const first = s.cash > 0 || ctx.products?.length
    ? r('sales_today', lang, { sales: fmt(sales), salesSay: sayNum(sales), salesN: sales, cash: fmt(s.cash), cashSay: sayNum(s.cash), cashN: s.cash })
    : null;
  const ledger = r('today_summary', lang, {
    credit: fmt(s.credit), creditSay: sayNum(s.credit),
    payment: fmt(s.payment), paymentSay: sayNum(s.payment),
    total: fmt(total), totalSay: sayNum(total),
    creditN: s.credit, paymentN: s.payment, totalN: total,
  });
  return { kind: 'answer', reply: together(first, ledger, lowReply(lowStock(ctx.products, levelsOf(ctx)), lang)), convo: { ...EMPTY_CONVO } };
}

function isFreshCommand(parse) {
  const named = Boolean(parse.customer_name || parse.customer_id);
  if (['credit', 'payment'].includes(parse.intent)) return named && parse.amount != null;
  if (parse.intent === 'query_balance' || parse.intent === 'add_customer' || parse.intent === 'show_pay') return named;
  if (parse.intent === 'cash_sale') return parse.amount != null || Boolean(parse.lines?.length);
  if (['stock_in', 'stock_set', 'set_price', 'query_stock', 'query_price', 'query_low'].includes(parse.intent)) return true;
  return parse.intent === 'query_top' || parse.intent === 'query_today' || parse.intent === 'query_collect';
}

function ordinal(parse) {
  for (const t of tokenize(parse.transcript || '')) {
    if (FIRST.has(t.sk)) return 0;
    if (SECOND.has(t.sk)) return 1;
  }
  if (!parse.customer_name && (parse.amount === 1 || parse.amount === 2)) return parse.amount - 1;
  return null;
}

function handleAwaiting(parse, convo, ctx, lang) {
  const p = convo.pending;
  const cancel = () => answer('not_saved', lang);
  const isNo = parse.intent === 'confirm_no' || parse.yes_no === 'no';
  const isYes = parse.intent === 'confirm_yes' || (parse.yes_no === 'yes' && !isNo);
  if (parse.intent === 'undo_last') return cancel();

  switch (convo.awaiting) {
    case 'amount':
      if (parse.amount > 0) return evaluate(withUtterance(p, parse, { amount: parse.amount, clarified: true, clipKey: parse.clipKey ?? p.clipKey }), convo, ctx);
      if (isNo) return cancel();
      return fail(convo, lang, 'unclear', parse);

    case 'confirm_stock':
      if (isYes) return evaluate(withUtterance(p, parse, { confirmed: true }), convo, ctx);
      if (isNo) return cancel();
      return fail(convo, lang, 'unclear', parse);

    case 'customer':
      if (parse.customer_name || parse.customer_id) {
        return evaluate(withUtterance(p, parse, {
          customer_name: parse.customer_name,
          llm_customer_id: parse.customer_id,
          customer_id: null,
          amount: p.amount ?? parse.amount ?? null,
          clarified: true,
        }), convo, ctx);
      }
      if (isNo) return cancel();
      return fail(convo, lang, 'unclear', parse);

    case 'choice': {
      const cands = p.candidates || [];
      let chosen = null;
      if (parse.choiceId === 'new') {
        return { kind: 'add_customer', customer: { name: spokenShow(p.customer_name), name_ta: tamilName(p.customer_name) }, pending: p, convo: { ...EMPTY_CONVO } };
      }
      if (parse.choiceId) chosen = parse.choiceId;
      if (!chosen && (parse.customer_name || parse.customer_id)) {
        const candCustomers = ctx.customers.filter((c) => cands.includes(c.id));
        const local = resolveName(parse.customer_name || '', buildNameIndex(candCustomers, ctx.aliases), parse.customer_id);
        if (local.status === 'match') chosen = local.customer.id;
        else if (parse.customer_id && cands.includes(parse.customer_id)) chosen = parse.customer_id;
        else {
          const any = resolveName(parse.customer_name || '', ctx.index, parse.customer_id);
          if (any.status === 'match') chosen = any.customer.id;
        }
      }
      if (!chosen) {
        const o = ordinal(parse);
        if (o !== null && cands[o]) chosen = cands[o];
      }
      if (!chosen && isYes && cands.length === 1) chosen = cands[0];
      if (chosen) {
        const next = evaluate(withUtterance(p, parse, { customer_id: chosen, clarified: true }), convo, ctx);
        return { ...next, aliases: p.customer_name ? [{ customerId: chosen, spoken: p.customer_name }] : [] };
      }
      if (isNo) {
        const params = { name: spokenShow(p.customer_name), nameSay: spokenSay(p.customer_name, lang) };
        return ask('ask_new_customer', params, 'new_customer', p, convo, YES_NO);
      }
      return fail(convo, lang, 'unclear', parse);
    }

    case 'new_customer': {
      if (isYes || parse.choiceId === 'new') {
        return { kind: 'add_customer', customer: { name: spokenShow(p.customer_name), name_ta: tamilName(p.customer_name) }, pending: p, convo: { ...EMPTY_CONVO } };
      }
      // "Illa, Murugan" - they meant someone we already know: learn the alias.
      if (parse.customer_name || parse.customer_id || parse.choiceId) {
        const res = parse.choiceId
          ? { status: 'match', customer: ctx.customers.find((c) => c.id === parse.choiceId) }
          : resolveName(parse.customer_name || '', ctx.index, parse.customer_id);
        if (res.status === 'match' && res.customer) {
          const next = evaluate(withUtterance(p, parse, { customer_id: res.customer.id, clarified: true }), convo, ctx);
          return { ...next, aliases: [{ customerId: res.customer.id, spoken: p.customer_name }] };
        }
      }
      if (isNo) return cancel();
      return fail(convo, lang, 'unclear', parse);
    }

    case 'confirm':
      if (parse.amount > 0 && !isNo) {
        if (Number(parse.amount) === Number(p.amount)) return evaluate(withUtterance(p, parse, { confirmed: true }), convo, ctx);
        return evaluate(withUtterance(p, parse, { amount: parse.amount, clarified: true, clipKey: parse.clipKey ?? p.clipKey }), convo, ctx);
      }
      if (isYes) return evaluate(withUtterance(p, parse, { confirmed: true }), convo, ctx);
      if (isNo) return ask('ask_amount', {}, 'amount', { ...p, amount: null }, convo);
      return fail(convo, lang, 'unclear', parse);

    default:
      return null;
  }
}

/**
 * Main entry. `parse` is the merged understanding of one utterance (or a quick-reply tap),
 * `convo` the conversation so far, `ctx` = { customers, aliases, entries, index, replyLang,
 * lastUndoable(), justSaved }.
 */
export function decide(parse, convo, ctx) {
  const lang = pickLang(parse, convo, ctx);
  if (convo.awaiting && convo.pending && !isFreshCommand(parse)) {
    const handled = handleAwaiting(parse, convo, ctx, lang);
    if (handled) return handled;
  }
  const failures = convo.awaiting ? 0 : convo.failures;
  const base = { ...EMPTY_CONVO, failures };

  switch (parse.intent) {
    case 'credit':
    case 'payment':
    case 'query_balance':
    case 'show_pay':
    case 'cash_sale':
    case 'stock_in':
    case 'stock_set':
      return evaluate(newPending(parse, lang), base, ctx);
    case 'add_customer': {
      const p = newPending(parse, lang);
      if (!p.customer_name) return ask('ask_who', {}, 'customer', p, base);
      const res = resolveName(p.customer_name, ctx.index);
      if (res.status === 'match' && res.score >= 0.97) {
        return answer('customer_exists', lang, { name: label(res.customer), nameSay: sayName(res.customer, lang), nameKey: nameKeyOf(res.customer) });
      }
      const params = { name: spokenShow(p.customer_name), nameSay: spokenSay(p.customer_name, lang) };
      return ask('ask_new_customer', params, 'new_customer', p, base, YES_NO);
    }
    case 'set_price':
      return parse.lines?.length && Number(parse.amount) > 0 ? setPrice(newPending(parse, lang), ctx) : fail(base, lang, 'unclear', parse);
    case 'query_stock':
    case 'query_price':
      return goodsAnswer(parse, ctx, lang);
    case 'query_low': {
      const low = lowReply(lowStock(ctx.products, levelsOf(ctx)), lang);
      return low ? { kind: 'answer', reply: low, convo: { ...EMPTY_CONVO } } : answer('stock_low_none', lang);
    }
    case 'query_top':
      return topAnswer(ctx, lang);
    case 'query_today':
      return todayAnswer(ctx, lang);
    case 'query_collect':
      return collectAnswer(ctx, lang);
    case 'undo_last': {
      const e = ctx.lastUndoable();
      return e ? { kind: 'undo', entryId: e.id, reply: r('undo_done', lang), convo: { ...EMPTY_CONVO } } : answer('nothing_to_undo', lang);
    }
    case 'confirm_no':
      if (ctx.justSaved) return { kind: 'undo', entryId: ctx.justSaved, reply: r('undo_done', lang), convo: { ...EMPTY_CONVO } };
      return answer('ok', lang);
    case 'confirm_yes':
      return answer('ok', lang);
    default:
      return fail(base, lang, 'unclear', parse);
  }
}
