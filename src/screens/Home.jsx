import { useEffect, useMemo, useState } from 'react';
import { BiLabel, Money, SyncBadge, Empty, useT } from '../components/ui.jsx';
import { MicButton, LevelBar, VoicePanel, HandsFreeButton, HandsFreeToggle } from '../components/MicPanel.jsx';
import { EntryRow, EntryEditor, ReviewCard } from '../components/entries.jsx';
import { useStore, useLedger, updateEntry, updateCustomer, addAlias, resetDemo } from '../lib/store.js';
import { collectionList } from '../lib/collect.js';
import { reminderLink } from '../lib/whatsapp.js';
import { productName, qtyText } from '../lib/products.js';
import { money } from '../lib/util.js';
import { payRequest } from '../lib/upi.js';
import { PaySheet } from '../components/Pay.jsx';
import { DEMO_SCRIPT } from '../voice/demoScript.js';

/** Goods at or under their warning level. */
function LowStock({ low, go }) {
  const { lang } = useT();
  if (!low.length) return null;
  return (
    <button type="button" onClick={() => go('#/stock')} className="flex w-full items-center gap-3 rounded-2xl bg-white p-3 text-left shadow-sm ring-1 ring-red-300">
      <span className="text-2xl" aria-hidden>📦</span>
      <span className="min-w-0 flex-1">
        <BiLabel k="low_stock" className="font-bold text-red-800" />
        <span className="block text-sm text-stone-600">
          {low.slice(0, 4).map(({ product, qty }) => `${productName(product, lang)[lang === 'en' ? 'show' : 'say']} ${qtyText(Math.max(0, qty), product.unit, lang)[lang === 'en' ? 'show' : 'say']}`).join(' · ')}
        </span>
      </span>
    </button>
  );
}

function Stat({ k, value, tone }) {
  return (
    <div className={`rounded-2xl p-3 shadow-sm ${tone}`}>
      <BiLabel k={k} className="text-sm font-semibold" />
      <p className="mt-1 text-2xl font-extrabold"><Money value={value} /></p>
    </div>
  );
}

/** Who to ask for money today, why, and a one-tap WhatsApp reminder for each. */
function CollectCard({ flow, go }) {
  const s = useStore();
  const { t, lang } = useT();
  const list = useMemo(() => collectionList(s.customers, s.entries, new Date(), { limit: 4 }), [s.customers, s.entries]);
  if (!list.length) return null;
  const reason = (r) => t(r.k).replace('{n}', r.k === 'r_still_buying' ? money(r.n) : r.n);
  return (
    <section className="space-y-2 rounded-2xl bg-amber-50 p-3 shadow-sm ring-1 ring-amber-400/50">
      <div className="flex items-center justify-between">
        <h2 className="font-bold text-amber-900"><BiLabel k="collect_today" /></h2>
        <button type="button" onClick={flow.speakCollect} aria-label="Read the list aloud" className="min-h-11 rounded-full bg-white px-4 text-lg shadow-sm ring-1 ring-amber-400/50">
          🔊
        </button>
      </div>
      <ul className="space-y-2">
        {list.map((c) => (
          <li key={c.id} className="flex items-center gap-2 rounded-xl bg-white p-2 pl-3 shadow-sm">
            <button type="button" onClick={() => go(`#/customer/${c.id}`)} className="min-w-0 flex-1 text-left">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate font-semibold">{c.name}{c.honorific ? ` ${c.honorific}` : ''}</span>
                <Money value={c.balance} className="shrink-0 font-bold text-red-800" />
              </span>
              <span className="block text-xs leading-snug text-stone-600">{c.reasons.map(reason).join(' · ')}</span>
            </button>
            <a
              href={reminderLink(c, c.balance, s.shop?.name || 'our shop', lang, { payUrl: payRequest(c, c.balance, s.settings, s.shop?.name || '')?.page })}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => updateCustomer(c.id, { last_reminded_at: new Date().toISOString() })}
              aria-label={`WhatsApp reminder to ${c.name}`}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-xl text-white shadow-sm"
            >
              💬
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Home({ flow, go }) {
  const s = useStore();
  const L = useLedger();
  const { t, en } = useT();
  const [review, setReview] = useState(null); // { initial, entry }
  const { ui } = flow;

  // Desktop / keyboard: hold Space to talk.
  useEffect(() => {
    const typing = (e) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
    const down = (e) => { if (e.code === 'Space' && !e.repeat && !typing(e)) { e.preventDefault(); flow.pressStart(); } };
    const up = (e) => { if (e.code === 'Space' && !typing(e)) { e.preventDefault(); flow.pressEnd(); } };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [flow.pressStart, flow.pressEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const idleView = ui.phase === 'idle' && !ui.reply && !ui.heard;
  const hf = ui.handsFree;

  // Hands-free listens only on this screen, where its replies and Undo button are visible.
  useEffect(() => () => flow.stopHandsFree(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mx-auto flex h-[calc(100dvh-4.75rem)] max-w-lg flex-col">
      <header className="flex items-center justify-between px-4 pt-3">
        <div>
          <h1 className="text-xl font-extrabold text-leaf-900">{t('app_name')}</h1>
          <p className="text-sm text-stone-500">{s.shop?.name}</p>
        </div>
        <div className="flex items-center gap-2">
          {s.mode === 'local' && !ui.demo && (
            <button
              type="button"
              className="rounded-full bg-amber-500 px-3 py-1.5 text-sm font-bold text-ink shadow"
              onClick={async () => {
                if (!confirm('Reset the demo shop and play the demo conversation?')) return;
                await resetDemo();
                flow.runDemo(DEMO_SCRIPT);
              }}
            >
              ▶ {t('play_demo')}
            </button>
          )}
          <SyncBadge />
        </div>
      </header>

      {ui.demo && (
        <div className="mx-4 mt-2 flex items-center gap-3 rounded-2xl bg-ink px-4 py-2 text-white shadow-lg">
          <span className="rounded-full bg-amber-500 px-2 text-xs font-bold text-ink">{ui.demo.step}/{ui.demo.total}</span>
          <span className="min-w-0 flex-1 text-sm leading-tight">{ui.demo.note}</span>
          <button type="button" className="rounded-lg bg-white/15 px-3 py-1 text-sm font-semibold" onClick={flow.stopDemo}>
            ■ {t('stop')}
          </button>
        </div>
      )}

      <main className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 flex items-center justify-between rounded-2xl bg-amber-50 p-3 text-amber-900 shadow-sm">
            <BiLabel k="today_sales" className="text-sm font-semibold" />
            <p className="text-right">
              <span className="text-2xl font-extrabold"><Money value={L.today.credit + L.today.cash} /></span>
              <span className="block text-xs"><Money value={L.today.cash} /> {t('cash')}</span>
            </p>
          </div>
          <Stat k="today_credit" value={L.today.credit} tone="bg-red-50 text-red-900" />
          <Stat k="today_payment" value={L.today.payment} tone="bg-leaf-50 text-leaf-900" />
          <button type="button" onClick={() => go('#/customers')} className="col-span-2 rounded-2xl bg-leaf-800 p-3 text-left text-white shadow-sm">
            <BiLabel k="total_pending" className="text-sm font-semibold" />
            <p className="mt-1 text-3xl font-extrabold"><Money value={L.pending} /></p>
          </button>
          <button
            type="button"
            onClick={flow.speakSummary}
            className="col-span-2 flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-white font-semibold text-leaf-800 shadow-sm ring-1 ring-leaf-700/20"
          >
            🔊 <BiLabel k="today_summary" className="items-center" />
          </button>
        </div>

        <LowStock low={L.low} go={go} />

        <CollectCard flow={flow} go={go} />

        {L.review.length > 0 && (
          <section className="space-y-2">
            <h2 className="flex items-center gap-2 font-bold text-amber-900">
              <span className="rounded-full bg-amber-500 px-2 text-sm text-white">{L.review.length}</span>
              <BiLabel k="needs_review" />
            </h2>
            <ul className="space-y-2">
              {L.review.slice(0, 5).map((e) => (
                <ReviewCard key={e.id} entry={e} onEdit={(initial) => setReview({ initial, entry: e })} />
              ))}
            </ul>
          </section>
        )}

        <section className="space-y-2">
          <h2 className="font-bold text-stone-700"><BiLabel k="recent" /></h2>
          {L.recent.length ? (
            <ul className="space-y-2">
              {L.recent.map((e) => (
                <EntryRow key={e.id} entry={e} customer={L.customerById.get(e.customer_id)} onClick={e.customer_id ? () => go(`#/customer/${e.customer_id}`) : undefined} />
              ))}
            </ul>
          ) : (
            <Empty k="no_entries" />
          )}
        </section>
      </main>

      <div className="shrink-0 space-y-3 border-t border-stone-200 bg-paper/95 px-4 pb-3 pt-3 backdrop-blur">
        <div className="max-h-[42dvh] overflow-y-auto">
          <VoicePanel flow={flow} />
        </div>
        <div className="flex flex-col items-center gap-2">
          <LevelBar level={ui.level} active={ui.phase === 'recording' || Boolean(hf)} />
          <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center">
            <span />
            {hf ? (
              <HandsFreeButton phase={ui.phase} level={ui.level} onStop={() => flow.stopHandsFree()} />
            ) : (
              <MicButton phase={ui.phase} onStart={flow.pressStart} onEnd={flow.pressEnd} />
            )}
            <div className="flex justify-center">
              {!hf && !ui.demo && ui.phase !== 'recording' && <HandsFreeToggle onStart={flow.startHandsFree} />}
            </div>
          </div>
          {hf ? (
            ui.phase !== 'recording' && (
              <p className="text-center text-sm text-stone-600">
                <span className="block text-base font-semibold text-leaf-900">{t('hf_listening')}</span>
                {t('hf_tap_stop')} · <span className="text-xs">{en(hf.detector === 'silero' ? 'hf_ai_detector' : 'hf_basic_detector')}</span>
              </p>
            )
          ) : (
            <>
              {idleView && <BiLabel k="hold_to_talk" className="items-center text-base font-semibold text-leaf-900" />}
              {ui.phase === 'recording' && <BiLabel k="release_to_send" className="items-center text-base font-semibold text-red-700" />}
            </>
          )}
        </div>
      </div>

      {ui.payFor && L.customerById.get(ui.payFor.customerId) && (
        <PaySheet customer={L.customerById.get(ui.payFor.customerId)} amount={ui.payFor.amount} onClose={flow.closePay} go={go} />
      )}
      {ui.manual && (
        <EntryEditor
          key={`manual-${ui.manual.clipKey || 'new'}`}
          open
          initial={ui.manual}
          onSubmit={(fields) => flow.completeManual(fields, ui.manual)}
          onClose={flow.closeManual}
        />
      )}
      {review && (
        <EntryEditor
          key={`review-${review.entry.id}`}
          open
          title="needs_review"
          initial={review.initial}
          onClose={() => setReview(null)}
          onSubmit={async (fields) => {
            await updateEntry(review.entry.id, { ...fields, status: 'confirmed', review_reason: null });
            if (review.initial.customer_name && review.initial.customer_id !== fields.customer_id) {
              await addAlias(fields.customer_id, review.initial.customer_name);
            }
            setReview(null);
          }}
        />
      )}
    </div>
  );
}
