// Click-through check of the running app, the way a judge would use it: a fresh browser with
// nothing cached, the demo shop, typed commands, every screen, the UPI QR, the full demo
// conversation, another language, and offline.
//
//   node scripts/smoke.mjs [url]          (default http://localhost:8080/)
//
// Needs Chrome and playwright-core (not an app dependency): npm i --no-save playwright-core,
// or point PLAYWRIGHT_CORE at its index.mjs.
import { pathToFileURL } from 'node:url';

const URL_ = process.argv[2] || 'http://localhost:8080/';
const pw = process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : 'playwright-core';
const { chromium } = await import(pw);

const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome' });
const context = await browser.newContext({ viewport: { width: 400, height: 860 }, locale: 'en-IN' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
page.on('dialog', (d) => d.accept());

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`  ✗ ${name}: ${String(err.message || err).split('\n')[0]}`);
    await page.screenshot({ path: `smoke-fail-${results.length}.png` }).catch(() => {});
  }
}
const see = (text, timeout = 15000) => page.getByText(text).first().waitFor({ timeout });
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const go = async (hash) => {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(400);
};
const rupees = (s) => Number(String(s).replace(/[^\d]/g, ''));
const totalPending = async () => rupees(await page.locator('button', { hasText: 'Total pending' }).first().innerText());
async function waitTotal(value, timeout = 8000) {
  await page.waitForFunction((v) => {
    const el = [...document.querySelectorAll('button')].find((x) => x.innerText.includes('Total pending'));
    return el && Number(el.innerText.replace(/[^\d]/g, '')) === v;
  }, value, { timeout });
}
async function typeCommand(text) {
  const box = page.locator('input[placeholder="Murugan anna 240 kadan"]');
  if (!(await box.isVisible().catch(() => false))) await page.getByRole('button', { name: /Type instead/ }).click();
  await box.fill(text);
  await box.press('Enter');
}

console.log(`Checking ${URL_}`);

await step('Main screen opens with the demo shop, no keys', async () => {
  await page.goto(URL_);
  for (const t of ['Total pending', 'Hold to talk', 'Play demo', 'Collect today', 'Hands-free']) await see(t);
  expect((await totalPending()) > 0, 'total pending is zero');
});

let before = 0;
await step('Typed credit is read back, then saved after the countdown', async () => {
  before = await totalPending();
  await typeCommand('Murugan anna 240 kadan');
  await see(/Murugan anna, 240 roobaai kadan/);
  expect((await totalPending()) === before, 'saved before the countdown');
  await see('✓ Saved', 12000);
  await waitTotal(before + 240);
});

await step('Undo takes the entry back out', async () => {
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitTotal(before);
});

await step('Typed payment lowers the total by 500', async () => {
  const t = await totalPending();
  await typeCommand('Lakshmi akka 500 kuduthaanga');
  await see(/Lakshmi akka 500 kuduthaar/);
  await waitTotal(t - 500, 12000);
});

await step('English balance question is answered', async () => {
  await typeCommand('How much does Selvi owe?');
  await see(/Selvi akka owes 2,150/);
});

await step('A big amount is asked back, and saved only after Yes', async () => {
  const t = await totalPending();
  await typeCommand('Selvi akka 2500 kadan');
  await see(/Selvi akka, 2,500-nu sonneenga, sariya\?/);
  await page.waitForTimeout(4000);
  expect((await totalPending()) === t, 'saved before the owner said yes');
  await page.getByRole('button', { name: /^Yes/ }).first().click();
  await waitTotal(t + 2500, 12000);
});

await step('Unknown name offers to add a new customer', async () => {
  await typeCommand('Ganesh 150 kadan');
  await see(/Ganesh pudhu customer-a\? Save pannattuma\?/);
  await page.getByRole('button', { name: /^No/ }).first().click();
});

await step('A sale with a quantity is priced, charged and taken off the stock', async () => {
  const t = await totalPending();
  await typeCommand('Sold 2 kg sugar to Ravi on credit');
  await see(/Ravi, 2 kg sugar, 92 rupees credit/);
  await waitTotal(t + 92, 12000);
  await typeCommand('sugar stock evlo?');
  await see(/sakkarai 10 kilo irukku/);
  await typeCommand('last entry cancel');
  await waitTotal(t);
  await typeCommand('sugar stock evlo?');
  await see(/sakkarai 12 kilo irukku/);
});

await step('Goods received and a cash sale', async () => {
  const t = await totalPending();
  await typeCommand('Received 50 kg rice stock');
  await see(/rice: 50 kg added\. Stock now 130 kg/);
  await page.waitForTimeout(3500);
  await typeCommand('Sold 5 kg rice for cash');
  await see(/5 kg rice, 300 rupees cash sale/);
  await see('₹300 cash', 12000);
  expect((await totalPending()) === t, 'a cash sale changed what customers owe');
  await go('#/stock');
  await see('125 kg');
  await go('#/');
});

await step('The summary reads sales, cash and what is running low', async () => {
  await typeCommand("read out today's sales summary");
  await see(/Sales today .*300 of it cash.*Total pending.*Running low: eggs 18 pcs/);
});

await step('Customers list and search', async () => {
  await go('#/customers');
  for (const n of ['Murugan', 'Lakshmi', 'Ravi', 'Selvi', 'Murugesan', 'Fathima']) await see(n);
  await page.locator('input[placeholder="Search"]').fill('Ravi');
  await page.waitForTimeout(300);
  expect(!(await page.getByText('Lakshmi').first().isVisible().catch(() => false)), 'search did not filter');
  await page.locator('input[placeholder="Search"]').fill('');
});

await step('Customer page and statement', async () => {
  await page.getByText('Murugan', { exact: false }).first().click();
  await see('Statement');
  await page.getByRole('button', { name: /Statement/ }).click();
  await see('Closing balance');
});

await step('UPI ID saved in Settings', async () => {
  await go('#/settings');
  const upi = page.locator('input[placeholder="yourshop@okaxis"]');
  await upi.fill('demokadai@example');
  await upi.blur();
  await page.waitForTimeout(300);
});

let payUrl = null;
await step('"Show the QR" opens a UPI QR for the balance', async () => {
  await go('#/');
  await typeCommand('Murugan anna-ku QR kaattu');
  await see('Scan to pay');
  expect(await page.locator('svg path').count() > 0, 'no QR drawn');
  const href = await page.getByRole('link', { name: /Send pay link/ }).getAttribute('href');
  expect(/wa\.me/.test(href), 'pay link is not a WhatsApp link');
  payUrl = decodeURIComponent(href).match(/https?:\/\/\S+#\/pay\?d=\S+/)?.[0];
  expect(payUrl, 'no pay page link in the message');
  await page.getByRole('button', { name: 'Close' }).click();
});

await step('Pay page opens from the link', async () => {
  const p2 = await context.newPage();
  await p2.goto(payUrl); // the app builds it from its own address, so it works under a subpath too
  await p2.getByText('Pay with a UPI app').first().waitFor({ timeout: 10000 });
  await p2.close();
});

await step('Collect today lists who to ask, with a WhatsApp reminder', async () => {
  await see('Collect today');
  await see('Murugesan');
  const href = await page.locator('a[href*="wa.me"]').first().getAttribute('href');
  expect(decodeURIComponent(href).includes('#/pay?d='), 'reminder has no pay link');
});

await step('Tamil screen language, then back to English', async () => {
  await go('#/settings');
  await page.getByRole('button', { name: 'Tamil', exact: true }).first().click();
  await go('#/');
  await see('மொத்த பாக்கி');
  await go('#/settings');
  await page.getByRole('button', { name: /English/ }).first().click();
  await go('#/');
  await see('Total pending');
});

await step('Play demo runs the whole counter conversation', async () => {
  await page.getByRole('button', { name: /Play demo/ }).click();
  await see('1/19');
  await see('19/19', 240000);
  await page.getByRole('button', { name: /Play demo/ }).waitFor({ timeout: 60000 });
});

await step('Works offline after the first visit', async () => {
  await page.evaluate(() => navigator.serviceWorker?.ready.then(() => true));
  await page.reload();
  await see('Total pending');
  await context.setOffline(true);
  await page.reload();
  await see('Total pending');
  const t = await totalPending();
  await typeCommand('Ravi 60 kadan');
  await waitTotal(t + 60, 12000);
  await context.setOffline(false);
});

await step('No errors in the page', async () => {
  expect(errors.length === 0, errors.join(' | '));
});

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
