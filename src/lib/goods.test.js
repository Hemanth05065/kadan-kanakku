// Goods: quantities, the price list, stock, cash sales and the sales summary, from the spoken
// sentence to the entry that is saved.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { parseLocal, linesFromText } from './localParser.js';
import { buildNameIndex } from './names.js';
import { generateGoods } from './seed.js';
import { stockLevels, stockHistory, findProduct, saleLines, quote } from './products.js';
import { balances, todayStats } from './ledger.js';
import { decide, todayAnswer, EMPTY_CONVO } from '../voice/decide.js';
import { mergeParses } from '../voice/nlu.js';
import { planReply } from '../voice/voicePack.js';
import { handsFreeShouldAct } from '../voice/vad.js';
import { setReplyVariety } from '../i18n/index.js';
import * as store from './store.js';
import { clearAll } from './db.js';

setReplyVariety(false);
const customers = [
  { id: 'c1', name: 'Murugan', name_ta: 'முருகன் அண்ணா', honorific: 'anna' },
  { id: 'c3', name: 'Ravi', name_ta: 'ரவி' },
];
const index = buildNameIndex(customers);
const { products, moves } = generateGoods('s1');
const id = (key) => products.find((p) => p.key === key).id;
const p = (text) => parseLocal(text, { index, products });
const ctx = (extra = {}) => ({ customers, aliases: [], entries: [], products, moves, index, replyLang: 'auto', lastUndoable: () => null, justSaved: null, ...extra });
const say = (text, convo = EMPTY_CONVO, c = ctx()) => decide({ ...p(text), transcript: text }, convo, c);
const goods = (text) => p(text).lines.map((l) => [products.find((x) => x.id === l.product_id)?.key ?? l.word, l.qty]);

describe('quantities and units', () => {
  it.each([
    ['Sold 2 kg sugar to Ravi on credit', [['sugar', 2]]],
    ['ரவிக்கு ரெண்டு கிலோ சர்க்கரை கடன்', [['sugar', 2]]],
    ['रवि को दो किलो चीनी उधार', [['sugar', 2]]],
    ['Ravi chakkera 2 kilo appu', [['sugar', 2]]],
    ['Ravi ku arai kilo sakkarai kadan', [['sugar', 0.5]]],
    ['Ravi ko aadha kilo cheeni udhaar', [['sugar', 0.5]]],
    ['Ravi ki dedh kilo aata udhaar', [['flour', 1.5]]],
    ['Ravi two and a half kilo sugar credit', [['sugar', 2.5]]],
    ['Ravi 1/2 kg sugar credit', [['sugar', 0.5]]],
    ['Ravi 500 gram paruppu kadan', [['dal', 0.5]]],
    ['Ravi 1 dozen muttai kadan', [['egg', 12]]],
    ['Murugan anna 2 kilo arisi 1 litre ennai kadan', [['rice', 2], ['oil', 1]]],
    ['Murugan anna arisi 2 kilo ennai 1 litre kadan', [['rice', 2], ['oil', 1]]],
    ['Ravi 5 soap kadan', [['soap', 5]]],
    ['Ravi 20 biscuit kadan', [['biscuit', null]]], // ₹20 of biscuits
  ])('%s', (text, expected) => {
    expect(p(text).intent).toBe('credit');
    expect(goods(text)).toEqual(expected);
  });

  it('keeps the price apart from the quantity', () => {
    expect(p('Ravi, two kilo arisi, 120, kadan')).toMatchObject({ amount: 120, lines: [{ qty: 2 }] });
    expect(p('Ravi 20 biscuit kadan').amount).toBe(20);
    const each = p('Ravi 2 kg sugar 45 rupees per kilo credit');
    expect(each.amount).toBe(90);
    expect(each.confidence).toBeLessThan(0.8); // worked out, so it is asked back
  });

  it('reads item text typed in the form', () => {
    expect(linesFromText('sugar 2 kg, arisi, Horlicks 3 packet').map((l) => l.qty)).toEqual([2, null, 3]);
  });
});

describe('which book a sentence belongs to', () => {
  it.each([
    ['Received 50 kg rice stock', 'stock_in'],
    ['50 kilo arisi sarakku vandhuchu', 'stock_in'],
    ['50 kilo chawal stock aaya', 'stock_in'],
    ['50 kilo biyyam stock vachindi', 'stock_in'],
    ['sakkarai iruppu 20 kilo dhaan', 'stock_set'],
    ['Sold 2 kg sugar for cash', 'cash_sale'],
    ['sakkarai 2 kilo vithen', 'cash_sale'],
    ['2 kilo cheeni 90 nakad', 'cash_sale'],
    ['Ravi paid 500 cash', 'payment'],
    ['Received 500 from Ravi', 'payment'],
    ['sakkarai stock evlo?', 'query_stock'],
    ['tell me sugar stock', 'query_stock'],
    ['cheeni kitni bachi hai', 'query_stock'],
    ['what is running low', 'query_low'],
    ['sugar price 48', 'set_price'],
    ['sugar price evlo', 'query_price'],
    ["read out today's sales summary", 'query_today'],
    ['aaj ki bikri batao', 'query_today'],
  ])('%s -> %s', (text, intent) => expect(p(text).intent).toBe(intent));

  it('goods given to a customer are never taken for money received', () => {
    expect(p('Ravi ko do kilo cheeni udhaar di').intent).toBe('credit');
    const gave = p('gave Ravi 2 kg sugar');
    expect(gave.intent).toBe('credit');
    expect(gave.confidence).toBeLessThan(0.8);
  });

  it('hands-free ignores a customer asking for goods', () => {
    expect(handsFreeShouldAct(p('arisi evlo?'))).toBe(false);
    expect(handsFreeShouldAct(p('arisi stock evlo?'))).toBe(true);
    expect(handsFreeShouldAct(p('Received 50 kg rice stock'))).toBe(true);
  });
});

describe('the challenge sentence', () => {
  it('"Sold 2 kg sugar to Ravi on credit" is priced, charged and counted', () => {
    const a = say('Sold 2 kg sugar to Ravi on credit');
    expect(a.kind).toBe('pending_save');
    expect(a.reply.show).toBe('Ravi, 2 kg sugar, 92 rupees credit. Total pending 92.');
    expect(a.entry).toMatchObject({ type: 'credit', customer_id: 'c3', amount: 92, items: ['sugar 2 kg'] });
    const saved = { ...a.entry, id: 'e1' };
    expect(stockLevels(moves, [saved]).get(id('sugar'))).toBe(10);
    expect(stockLevels(moves, [{ ...saved, deleted_at: 'now' }]).get(id('sugar'))).toBe(12); // undo puts it back
  });
  it('the amount said wins over the price list', () => {
    expect(say('Ravi 2 kilo sakkarai 80 kadan').entry.amount).toBe(80);
  });
  it('asks for the amount when there is no price', () => {
    const c = ctx({ products: products.map((x) => ({ ...x, price: null })) });
    const a = say('Ravi 2 kilo sakkarai kadan', EMPTY_CONVO, c);
    expect(a.awaiting).toBe('amount');
    const b = say('90', a.convo, c);
    expect(b.entry).toMatchObject({ amount: 90, lines: [{ qty: 2 }] });
  });
  it('asks who when no name was said', () => {
    const a = say('2 kg sugar on credit');
    expect(a.awaiting).toBe('customer');
    expect(say('Ravi', a.convo).entry).toMatchObject({ customer_id: 'c3', amount: 92 });
  });
  it('warns when the sale leaves an item running low', () => {
    expect(say('Ravi 8 kilo sakkarai kadan').reply.show).toContain('Sarakku kammi: sakkarai 4 kilo.');
  });
  it('a quantity in the wrong unit is charged but not counted', () => {
    const a = say('Ravi 2 packet sakkarai 90 kadan');
    expect(a.entry.lines[0].qty).toBeNull();
    expect(a.reply.show).toContain('iruppu maathala');
    expect(stockLevels(moves, [{ ...a.entry, id: 'x' }]).get(id('sugar'))).toBe(12);
  });
  it('goods are read back in full, never dropped by the recorded voice', () => {
    expect(planReply(say('Ravi 2 kilo sakkarai kadan').reply, () => true)).toBeNull();
  });
});

describe('stock and prices by voice', () => {
  it('goods received', () => {
    const a = say('Received 50 kg rice stock');
    expect(a.reply.show).toBe('rice: 50 kg added. Stock now 130 kg.');
    expect(a.stock).toMatchObject([{ product_id: id('rice'), kind: 'in', qty: 50 }]);
  });
  it('asks when it is not clear whether goods came or were counted', () => {
    const a = say('sugar stock 20 kg');
    expect(a.awaiting).toBe('confirm_stock');
    expect(say('yes', a.convo)).toMatchObject({ kind: 'save', stock: [{ kind: 'count', qty: 20 }] });
    expect(say('no', a.convo).kind).toBe('answer');
  });
  it('answers stock, price and what is low', () => {
    expect(say('sakkarai stock evlo?').reply.show).toBe('sakkarai 12 kilo irukku.');
    expect(say('sugar price evlo').reply.show).toContain('46');
    expect(say('what is running low').reply.show).toBe('Running low: eggs 18 pcs.');
  });
  it('sets a price', () => {
    expect(say('sugar price 48')).toMatchObject({ kind: 'pending_save', price: { product_id: id('sugar'), price: 48 } });
  });
});

describe('cash sales and the daily summary', () => {
  it('cash counts as sales, never as a balance or money owed', () => {
    const a = say('Sold 5 kg rice for cash');
    expect(a.reply.show).toBe('5 kg rice, 300 rupees cash sale.');
    expect(a.entry).toMatchObject({ type: 'cash', customer_id: null, amount: 300 });
    const entries = [
      { ...a.entry, id: 'e1', created_at: new Date().toISOString() },
      { id: 'e2', type: 'credit', customer_id: 'c3', amount: 92, status: 'confirmed', created_at: new Date().toISOString() },
    ];
    expect(todayStats(entries)).toMatchObject({ cash: 300, credit: 92, payment: 0 });
    expect([...balances(entries)]).toEqual([['c3', 92]]);
    expect(todayAnswer(ctx({ entries }), 'en').reply.show)
      .toBe('Sales today 392, 300 of it cash. Today 92 credit, 0 received. Total pending 92. Running low: eggs 18 pcs.');
  });
});

describe('LLM and grammar together', () => {
  const base = { customer_name: 'Ravi', customer_id: 'c3', items: ['sugar'], yes_no: null, language: 'en', confidence: 0.95 };
  const local = p('Sold 2 kg sugar to Ravi on credit');
  it('the same goods in another language agree', () => {
    const m = mergeParses({ ...base, intent: 'credit', amount: null, lines: [{ item: 'cheeni', qty: 2, unit: 'kg' }] }, local);
    expect(m.confidence).toBe(0.95);
  });
  it('a different quantity, or an amount nobody said, is asked back', () => {
    expect(mergeParses({ ...base, intent: 'credit', amount: null, lines: [{ item: 'sugar', qty: 20, unit: 'kg' }] }, local).confidence).toBeLessThan(0.8);
    expect(mergeParses({ ...base, intent: 'credit', amount: 2, lines: [] }, local).confidence).toBeLessThan(0.8);
    expect(mergeParses({ ...base, intent: 'payment', amount: 2, lines: [] }, local).confidence).toBeLessThan(0.8);
  });
  // These are mistakes Qwen 2.5 7B made when we scored it.
  const both = (text, llm) => mergeParses({ ...base, customer_id: null, customer_name: null, lines: [], amount: null, ...llm }, parseLocal(text, { index }), index);
  it('drops a price the LLM made up, so the price list is used, and asks', () => {
    const m = both('Ravi-ku rendu kilo sakkarai kadan', { intent: 'credit', customer_id: 'c3', customer_name: 'Ravi', amount: 200 });
    expect(m).toMatchObject({ amount: null, customer_id: 'c3' });
    expect(m.confidence).toBeLessThan(0.8);
  });
  it('asks with the amount and the book the grammar heard when the LLM has others', () => {
    const paid = both('Ravi ne do sau diye', { intent: 'payment', customer_id: 'c3', customer_name: 'Ravi', amount: 250 });
    expect(paid.amount).toBe(200);
    expect(paid.confidence).toBeLessThan(0.8);
    const sold = both('Ravi garu moodu kilo biyyam appu', { intent: 'cash_sale', customer_id: 'c3', customer_name: 'Ravi' });
    expect(sold.intent).toBe('credit');
    expect(sold.confidence).toBeLessThan(0.8);
  });
  it('does not put a new customer on the nearest account', () => {
    const m = both('Karthik thambi 50 kadan', { intent: 'credit', customer_id: 'c1', customer_name: 'Murugan', amount: 50 });
    expect(m.customer_id).toBeNull();
    expect(m.customer_name.toLowerCase()).toBe('karthik');
    expect(m.confidence).toBeLessThan(0.8);
  });
  it('keeps the account when the name was only heard a little wrong', () => {
    const m = both('Ravee 50 kadan', { intent: 'credit', customer_id: 'c3', customer_name: 'Ravi', amount: 50 });
    expect(m).toMatchObject({ customer_id: 'c3', confidence: 0.95 });
  });
  it('keeps the price the grammar heard, and the report the owner asked for', () => {
    expect(both('Sugar price 48', { intent: 'set_price' })).toMatchObject({ intent: 'set_price', amount: 48 });
    expect(both('Indru virpanai evlo', { intent: 'query_balance' }).intent).toBe('query_today');
  });
});

describe('the store', () => {
  beforeEach(async () => {
    await clearAll();
    await store.resetDemo();
  });
  const level = (key) => {
    const s = store.getState();
    return stockLevels(s.moves, s.entries).get(findProduct(key, s.products).id);
  };

  it('receives, corrects and undoes stock', async () => {
    const row = await store.addStock([{ product_id: findProduct('rice', store.getState().products).id, kind: 'in', qty: 50 }, { product_id: findProduct('sugar', store.getState().products).id, kind: 'in', qty: 3 }]);
    expect([level('rice'), level('sugar')]).toEqual([130, 15]);
    await store.undoRow(row.id); // both goods of the sentence
    expect([level('rice'), level('sugar')]).toEqual([80, 12]);
    await store.addStock([{ product_id: findProduct('sugar', store.getState().products).id, kind: 'count', qty: 9 }]);
    expect(level('sugar')).toBe(9);
  });

  it('adds an item it has never heard of', async () => {
    const a = decide({ ...parseLocal('Received 10 packets Horlicks', { products }), transcript: 'x' }, EMPTY_CONVO, ctx());
    await store.addStock(a.stock);
    expect(level('Horlicks')).toBe(10);
  });

  it('sales before the first count do not make the stock wrong', async () => {
    const maggi = await store.addProduct({ name: 'Maggi', unit: 'packet' });
    await store.addEntry({ type: 'cash', amount: 30, lines: saleLines([{ word: 'Maggi', qty: 2, unit: 'packet' }], store.getState().products) });
    await store.addStock([{ product_id: maggi.id, kind: 'count', qty: 24 }]);
    expect(level('Maggi')).toBe(24);
    const s = store.getState();
    expect(stockHistory(maggi.id, s.moves, s.entries)[0].after).toBe(24);
  });

  it('"cancel" after a price change puts the old price back', async () => {
    const sugar = findProduct('sugar', store.getState().products);
    await store.setPrice({ product_id: sugar.id, price: 48 });
    expect(quote(saleLines([{ word: 'sugar', qty: 2, unit: 'kg' }], store.getState().products))).toBe(96);
    await store.undoRow(store.lastUndoable().id);
    expect(findProduct('sugar', store.getState().products).price).toBe(46);
  });
});
