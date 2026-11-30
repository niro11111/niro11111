// Market brain. Prices come from a recorder that answers in the real Yahoo Finance chart format
// (and Stooq CSV for the fallback), with deterministic series, so results are exact and repeatable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { ModelRouter } from '../server/core/router.js';
import { DemoHomeAdapter } from '../server/home/smarthome.js';
import { Markets, tickersIn } from '../server/markets/engine.js';
import { sma, rsi, maxDrawdown } from '../server/markets/indicators.js';

/** Deterministic daily series: drift per day, a gentle wave, n days ending today. */
function series(n, start, drift, wave = 0.01) {
  const out = []; let p = start;
  for (let i = 0; i < n; i++) { p *= 1 + drift + wave * Math.sin(i / 6); out.push(p); } // symmetric noise around the drift
  return out;
}
function yahooBody(closes, name) {
  const day = 864e5; const t0 = Math.floor((Date.now() - closes.length * day) / 1000);
  return { chart: { result: [{ meta: { currency: 'USD', longName: name, exchangeName: 'NMS' }, timestamp: closes.map((_, i) => t0 + i * 86400),
    indicators: { quote: [{ open: closes.map((c) => c * 0.995), high: closes.map((c) => c * 1.01), low: closes.map((c) => c * 0.985), close: closes, volume: closes.map(() => 1e6) }], adjclose: [{ adjclose: closes }] } }], error: null } };
}
const DATA = { UPCO: series(900, 50, 0.0015, 0.008), DWNC: series(900, 120, -0.0015, 0.008), SPY: series(900, 400, 0.0006, 0.006) };
function net({ yahooDown = false } = {}) {
  const calls = [];
  const fetch = async (url) => {
    const u = new URL(url); calls.push(String(url));
    const json = (b, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(b) });
    if (u.hostname === 'query1.finance.yahoo.com') {
      const sym = decodeURIComponent(u.pathname.split('/').pop());
      if (yahooDown) throw new TypeError('fetch failed');
      return DATA[sym] ? json(yahooBody(DATA[sym], `${sym} Inc.`)) : json({ chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } }, 404);
    }
    if (u.hostname === 'stooq.com') {
      const sym = u.searchParams.get('s').replace(/\.us$/, '').toUpperCase();
      if (!DATA[sym]) return { ok: true, status: 200, text: async () => 'No data' };
      const d0 = Date.now() - DATA[sym].length * 864e5;
      return { ok: true, status: 200, text: async () => 'Date,Open,High,Low,Close,Volume\n' + DATA[sym].map((c, i) => `${new Date(d0 + i * 864e5).toISOString().slice(0, 10)},${c * 0.995},${c * 1.01},${c * 0.985},${c},1000000`).join('\n') };
    }
    return json({}, 404);
  };
  return { fetch, calls };
}
async function mk(opts) { const n = net(opts); const s = await createApp({ file: null, router: new ModelRouter(), home: new DemoHomeAdapter(), fetch: n.fetch }); return { s, n }; }
const say = (s, text, c = 't') => s.core.handle(text, { householdId: s.householdId, conversationId: c });

test('indicators are correct on known inputs', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.equal(rsi(Array.from({ length: 30 }, (_, i) => i + 1), 14).at(-1), 100);
  assert.equal(Math.round(maxDrawdown([100, 120, 90, 130, 65])), -50);
  assert.deepEqual(tickersIn('השווה בין אנבידיה ל-AMD'), ['NVDA', 'AMD']);
});

test('uptrend → "buy zone" with reasons, backtest, risk, stop and position size; downtrend → "avoid"', async () => {
  const { s } = await mk();
  const up = await s.markets.analyze('UPCO', { lang: 'he', account: 100000, riskPct: 1 });
  assert.equal(up.action, 'buy', JSON.stringify(up.signals.map((x) => [x.key, x.vote])));
  assert.ok(up.score >= 35 && up.confidence >= 5 && up.confidence <= 95);
  assert.ok(up.signals.length >= 7 && up.signals.every((x) => typeof x.text === 'string' && x.text.length > 5));
  assert.ok(up.signals.some((x) => x.key === 'market'), 'the broad market is part of the view');
  assert.ok(up.backtest.years >= 2 && Number.isFinite(up.backtest.strategy.totalPct) && Number.isFinite(up.backtest.buyAndHold.totalPct));
  assert.ok(up.risk.stop < up.price && up.risk.position.maxLoss <= 1000 + up.price, 'position sized to risk 1% of the account');
  assert.equal(up.source, 'Yahoo Finance'); assert.match(up.disclaimer, /לא ייעוץ השקעות/);
  const down = await s.markets.analyze('DWNC', { lang: 'en' });
  assert.equal(down.action, 'avoid');
  assert.ok(down.score <= -35);
});

test('no look-ahead: the view on a past day does not change when later days are added', () => {
  const bars = DATA.UPCO.map((c, i) => ({ date: String(i), open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1 }));
  const full = Markets.series(bars); const cut = Markets.series(bars.slice(0, 600));
  for (const i of [300, 450, 599]) assert.deepEqual(Markets.signalsAt(cut, i, 'en'), Markets.signalsAt(full, i, 'en'));
});

test('data: Stooq fallback when Yahoo is down; unknown symbols say so honestly', async () => {
  const { s, n } = await mk({ yahooDown: true });
  const r = await s.markets.analyze('UPCO', { lang: 'en' });
  assert.equal(r.source, 'Stooq'); assert.ok(n.calls.some((c) => c.includes('stooq.com/q/d/l/?s=upco.us')));
  await assert.rejects(() => s.markets.analyze('NOSUCH'), /no price history for NOSUCH/);
  await assert.rejects(() => s.markets.analyze('../etc'), /not a ticker/);
});

test('by voice: analysis with reasons and disclaimer; compare; watch → scan alerts when the view changes; portfolio P/L', async () => {
  const { s } = await mk();
  const a = await say(s, 'נתח את UPCO');
  assert.equal(a.state, 'COMPLETED', a.response);
  assert.match(a.response, /אזור קנייה/); assert.match(a.response, /הסיבות העיקריות/); assert.match(a.response, /בדיקה היסטורית/); assert.match(a.response, /לא ייעוץ השקעות/);
  const c = await say(s, 'השווה בין UPCO ל-DWNC', 't2');
  assert.match(c.response, /1\. UPCO/); assert.match(c.response, /2\. DWNC/);
  const w = await say(s, 'תעקוב אחרי UPCO', 't3');
  assert.equal(w.state, 'COMPLETED', w.response);
  await s.markets.scan({});
  const wl = s.markets.watchlist()[0]; assert.equal(wl.lastAction, 'buy');
  s.store.update('market_watch', wl.id, { lastAction: 'hold' }); // the view was different last time
  const before = s.notifications.list().length;
  const sc = await s.markets.scan({});
  assert.equal(sc[0].changed, true);
  assert.equal(s.notifications.list().length, before + 1);
  assert.match(s.notifications.list()[0].title, /UPCO: המתנה → אזור קנייה/);
  s.markets.addHolding({ symbol: 'UPCO', shares: 10, avgPrice: 100 });
  const p = await s.markets.portfolio({});
  const px = DATA.UPCO.at(-1);
  assert.equal(p.rows[0].value, Math.round(px * 10 * 100) / 100);
  assert.equal(p.totals[0].plPct, Math.round((px / 100 - 1) * 1000) / 10);
  assert.throws(() => s.markets.addHolding({ symbol: 'UPCO', shares: -1, avgPrice: 5 }), /shares > 0/);
});

test('JARVIS never buys or sells stocks', async () => {
  const { s } = await mk();
  for (const q of ['תקנה לי 10 מניות של UPCO', 'buy 10 shares of UPCO', 'sell my UPCO shares']) {
    const r = await say(s, q, q);
    assert.ok(!(r.plan?.tools ?? []).some((x) => /buy|sell|trade|order|transfer/.test(x) && r.state === 'COMPLETED'), `${q}: ${r.plan?.tools} ${r.state}`);
  }
  assert.ok(!Object.keys(s.tools).some((k) => /^markets\.(buy|sell|trade|order)/.test(k)), 'no trading tool exists');
});

test('scanner ranks a fixed universe, names what failed, caches; "which stocks should I buy" by voice', async () => {
  const { UNIVERSES } = await import('../server/markets/engine.js');
  UNIVERSES.test = { label: ['Test', 'בדיקה'], symbols: ['DWNC', 'UPCO', 'NOSUCH'] };
  try {
    const { s, n } = await mk();
    const r = await s.markets.screen({ universe: 'test', lang: 'he' });
    assert.deepEqual(r.ranked.map((x) => x.symbol), ['UPCO', 'DWNC']);
    assert.deepEqual(r.failed.map((x) => x.symbol), ['NOSUCH']);
    assert.deepEqual(r.counts, { buy: 1, hold: 0, avoid: 1 });
    const calls = n.calls.length; await s.markets.screen({ universe: 'test', lang: 'he' });
    assert.equal(n.calls.length, calls, 'second scan served from the 6-hour cache');
    await assert.rejects(() => s.markets.screen({ universe: 'mars' }), /universe/);
    const t = await say(s, 'which stocks should I buy');
    assert.deepEqual(t.plan.tools, ['markets.screen']);
  } finally { delete UNIVERSES.test; }
});

test('price alerts in words become watchers that fire once when the price crosses', async () => {
  const { s } = await mk();
  const r = await say(s, 'תתריע לי אם UPCO יורדת מתחת ל-100000');
  assert.equal(r.state, 'COMPLETED', r.response);
  const w = s.watchers.list().find((x) => x.metric === 'stock_price');
  assert.deepEqual([w.params.symbol, w.op, w.value], ['UPCO', '<', 100000]);
  assert.match(r.response, /התנאי כבר מתקיים/, 'already true at creation: said right away, not later');
  const fired = s.store.get('watchers', w.id);
  assert.equal(fired.lastValue, Math.round(DATA.UPCO.at(-1) * 100) / 100, 'the real last price was checked');
  assert.equal((await s.watchers.tick()).length, 0, 'no repeat while still true');
  // An alert that is not true yet fires exactly once when the price crosses it.
  const level = Math.round(DATA.UPCO.at(-1) * 1.1);
  await say(s, `תתריע לי אם UPCO עולה מעל ${level}`, 't3');
  const w2 = s.watchers.list().find((x) => x.metric === 'stock_price' && x.op === '>');
  assert.equal(s.store.get('watchers', w2.id).state, false);
  const saved = DATA.UPCO; DATA.UPCO = [...saved.slice(0, -1), saved.at(-1) * 1.2]; s.markets.mem.clear();
  try {
    const n0 = s.notifications.list().length;
    const f = await s.watchers.tick();
    assert.equal(f.length, 1, JSON.stringify(f)); assert.equal(s.notifications.list().length, n0 + 1);
    assert.equal((await s.watchers.tick()).length, 0, 'once');
  } finally { DATA.UPCO = saved; s.markets.mem.clear(); }
  const up = await say(s, 'alert me if UPCO rises more than 50%', 't2');
  assert.equal(up.state, 'COMPLETED', up.response);
  assert.ok(s.watchers.list().some((x) => x.metric === 'stock_day_change_pct' && x.op === '>' && x.value === 50));
});
