import { useMemo, useState } from 'react';
import { BiLabel, Button, Empty, Money, Sheet, useT } from '../components/ui.jsx';
import { useStore, useLedger, addProduct, updateProduct, removeProduct, addStock, addCommonProducts } from '../lib/store.js';
import { UNITS, productName, qtyText, stockHistory, productFields } from '../lib/products.js';
import { dayLabel, timeLabel } from '../lib/util.js';

const field = 'min-h-14 w-full rounded-2xl border-2 border-stone-300 bg-white px-4 text-lg';
const number = (s) => (String(s).trim() === '' ? null : Number(String(s).replace(/,/g, '')));
const ok = (n) => n === null || (Number.isFinite(n) && n >= 0);
const MOVE = { in: 'stock_in', count: 'stock_count', sale: 'sold' };

/** Names and quantities the way the screen language writes them. */
function useGoodsText() {
  const { lang } = useT();
  const pick = (x) => (lang === 'en' ? x.show : x.say);
  return { nameOf: (p) => pick(productName(p, lang)), qtyOf: (q, unit) => pick(qtyText(q, unit, lang)), lang };
}

/** One item: its price, warning level, goods received, a corrected count, and every movement. */
function ProductSheet({ product, onClose }) {
  const s = useStore();
  const L = useLedger();
  const { t, tt } = useT();
  const { nameOf, qtyOf, lang } = useGoodsText();
  const [f, setF] = useState({
    name: product?.name || '', unit: product?.unit || 'kg', price: product?.price ?? '', low_at: product?.low_at ?? '',
  });
  const [qty, setQty] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const price = number(f.price);
  const low = number(f.low_at);
  const valid = f.name.trim() && ok(price) && ok(low);
  const n = number(qty);
  const history = useMemo(() => (product ? stockHistory(product.id, s.moves, s.entries).slice(0, 20) : []), [product, s.moves, s.entries]);
  const level = product && L.stock.get(product.id);
  const move = async (kind) => {
    await addStock([{ product_id: product.id, kind, qty: n }]);
    setQty('');
  };

  return (
    <Sheet open onClose={onClose} title={product ? nameOf(product) : <BiLabel k="add_product" />}>
      <div className="space-y-4">
        {product && (
          <section className="space-y-2 rounded-2xl bg-white p-3 shadow-sm">
            <p className="text-3xl font-extrabold text-leaf-900">{level === undefined ? <BiLabel k="not_counted" className="text-lg" /> : qtyOf(level, product.unit)}</p>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-stone-600">{t('quantity')} ({UNITS[product.unit].show[lang]})</span>
              <input className={field} value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" placeholder="50" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <Button className="text-base" disabled={!(n > 0)} onClick={() => move('in')}><BiLabel k="stock_in" className="items-center" /></Button>
              <Button className="text-base" variant="secondary" disabled={n === null || !ok(n)} onClick={() => move('count')}><BiLabel k="stock_count" className="items-center" /></Button>
            </div>
          </section>
        )}
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            const fields = { name: f.name.trim(), unit: f.unit, price: price || null, low_at: low };
            if (product) await updateProduct(product.id, fields);
            else await addProduct({ ...productFields(fields.name, f.unit), ...fields });
            onClose();
          }}
        >
          {!product && (
            <label className="block space-y-1"><BiLabel k="name" className="text-sm font-semibold text-stone-600" />
              <input className={field} value={f.name} onChange={set('name')} placeholder="Horlicks" autoFocus />
            </label>
          )}
          <div className={`grid gap-3 ${history.length ? 'grid-cols-2' : 'grid-cols-3'}`}>
            {!history.length && ( /* changing the unit later would change what every old quantity means */
              <label className="block space-y-1"><BiLabel k="unit" className="text-sm font-semibold text-stone-600" />
                <select className={field} value={f.unit} onChange={set('unit')}>
                  {Object.keys(UNITS).map((u) => <option key={u} value={u}>{UNITS[u].show[lang]}</option>)}
                </select>
              </label>
            )}
            <label className="block space-y-1"><BiLabel k="price" className="text-sm font-semibold text-stone-600" />
              <input className={field} value={f.price} onChange={set('price')} inputMode="decimal" placeholder="₹" />
            </label>
            <label className="block space-y-1"><BiLabel k="low_at" className="text-sm font-semibold text-stone-600" />
              <input className={field} value={f.low_at} onChange={set('low_at')} inputMode="decimal" placeholder="5" />
            </label>
          </div>
          <Button type="submit" className="w-full" disabled={!valid}>{tt('save')}</Button>
        </form>
        {history.length > 0 && (
          <section className="space-y-1">
            <h3 className="font-bold text-stone-700"><BiLabel k="history" /></h3>
            <ul className="divide-y divide-stone-200">
              {history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block font-semibold">{t(MOVE[h.kind])}{h.customer_id ? ` · ${L.customerById.get(h.customer_id)?.name || ''}` : ''}</span>
                    <span className="text-stone-500">{dayLabel(h.at, lang)} {timeLabel(h.at)}</span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    <span className={`block font-bold ${h.qty < 0 ? 'text-red-700' : 'text-leaf-700'}`}>{h.qty > 0 ? '+' : ''}{qtyOf(h.qty, product.unit)}</span>
                    <span className="text-stone-500">= {qtyOf(h.after, product.unit)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {product && (
          <Button
            variant="ghost"
            className="w-full text-red-700"
            onClick={async () => {
              if (!confirm(`${t('delete')} ${product.name}?`)) return;
              await removeProduct(product.id);
              onClose();
            }}
          >
            {tt('delete')}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

export default function Stock() {
  const s = useStore();
  const L = useLedger();
  const { t, tt } = useT();
  const { nameOf, qtyOf, lang } = useGoodsText();
  const [openId, setOpenId] = useState(null); // product id, or 'new'
  const lowIds = new Set(L.low.map((x) => x.product.id));
  const list = s.products
    .filter((p) => !p.deleted_at)
    .sort((a, b) => lowIds.has(b.id) - lowIds.has(a.id) || a.name.localeCompare(b.name));
  const open = list.find((p) => p.id === openId);

  return (
    <div className="mx-auto max-w-lg space-y-3 px-4 pb-44 pt-3">
      <h1 className="text-xl font-extrabold text-leaf-900"><BiLabel k="stock" /></h1>
      <p className="rounded-xl bg-leaf-50 px-3 py-2 text-sm text-leaf-900">🎙 {t('stock_say')}</p>
      {list.length ? (
        <ul className="space-y-2">
          {list.map((p) => {
            const level = L.stock.get(p.id);
            const low = lowIds.has(p.id);
            return (
              <li key={p.id}>
                <button type="button" onClick={() => setOpenId(p.id)} className={`flex w-full items-center justify-between gap-3 rounded-2xl bg-white p-3 text-left shadow-sm active:bg-stone-50 ${low ? 'ring-1 ring-red-300' : ''}`}>
                  <span className="min-w-0">
                    <span className="block truncate text-lg font-semibold">{nameOf(p)}</span>
                    <span className="block text-sm text-stone-500">
                      {p.price ? <><Money value={p.price} /> / {UNITS[p.unit].show[lang]}</> : t('no_price')}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block text-xl font-extrabold tabular-nums ${low ? 'text-red-700' : 'text-leaf-800'}`}>{level === undefined ? '—' : qtyOf(level, p.unit)}</span>
                    {low && <span className="text-xs font-semibold text-red-700">{t('low_stock')}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <Empty k="no_products" />
          <Button className="w-full" onClick={addCommonProducts}>{tt('load_common')}</Button>
        </>
      )}
      <button
        type="button"
        onClick={() => setOpenId('new')}
        className="fixed bottom-24 right-5 z-30 flex h-16 items-center gap-2 rounded-full bg-amber-500 px-6 text-lg font-bold text-ink shadow-xl"
      >
        + <BiLabel k="add_product" />
      </button>
      {(open || openId === 'new') && <ProductSheet key={openId} product={open || null} onClose={() => setOpenId(null)} />}
    </div>
  );
}
