// JARVIS market brain: real daily prices → transparent technical analysis → a rule-based view
// (consider buying / wait / avoid) with every reason shown → a walk-forward backtest of the SAME
// rule on the stock's own history (vs buy-and-hold, with costs) → risk numbers (volatility,
// drawdown, ATR stop, position size). Watchlist alerts when the view changes; portfolio P/L.
//
// Honesty rules, enforced here:
//   * Analysis only. JARVIS never places orders or moves money (see wealth FORBIDDEN_FINANCIAL_ACTIONS).
//   * No invented data: every number comes from the price history that was fetched, with its source and date.
//   * The rule's parameters are fixed in code (not fitted to the stock), so the backtest is not
//     curve-fitted; it is still history, not a forecast, and the answer says so.
import { sma, rsi, macd, bollinger, atr, last, pct, volatility, maxDrawdown, trend } from './indicators.js';

export const DISCLAIMER = {
  he: 'זה ניתוח טכני אוטומטי לצורכי מידע, לא ייעוץ השקעות. ביצועי עבר אינם מבטיחים תשואה עתידית. ג׳ארוויס לא מבצע קניות או מכירות.',
  en: 'Automated technical analysis for information only, not investment advice. Past performance does not guarantee future returns. JARVIS never buys or sells.',
};
const NAMES = [[/אפל|apple/i, 'AAPL'], [/מיקרוסופט|microsoft/i, 'MSFT'], [/גוגל|אלפבית|google|alphabet/i, 'GOOGL'], [/אמזון|amazon/i, 'AMZN'], [/טסלה|tesla/i, 'TSLA'], [/אנבידיה|נבידיה|nvidia/i, 'NVDA'], [/מטא|פייסבוק|meta|facebook/i, 'META'], [/נטפליקס|netflix/i, 'NFLX'], [/טבע|teva/i, 'TEVA'], [/אינטל|intel/i, 'INTC'], [/\bamd\b|איי אם די/i, 'AMD'], [/פלנטיר|palantir/i, 'PLTR'], [/קוקה קולה|coca.?cola/i, 'KO'], [/ברקשייר|berkshire/i, 'BRK-B'], [/ג'?יי פי מורגן|jpmorgan/i, 'JPM'], [/וויקס|wix/i, 'WIX'], [/מאנדיי|monday\.com|מאנדיי דוט קום/i, 'MNDY'], [/צ'?ק פוינט|check point/i, 'CHKP'], [/אס אנד פי|s&p ?500|ספיי|\bspy\b/i, 'SPY'], [/נאסד"?ק|nasdaq|\bqqq\b/i, 'QQQ'], [/ביטקוין|bitcoin/i, 'BTC-USD']];
const STOP = new Set(['I', 'A', 'AN', 'THE', 'AND', 'OR', 'TO', 'BUY', 'SELL', 'IS', 'IT', 'MY', 'ME', 'DO', 'OK', 'USD', 'ILS', 'EUR', 'AI', 'CEO', 'ETF']);
/** Tickers named in text: known names (Hebrew/English) and upper-case symbols like NVDA, TEVA.TA. */
export function tickersIn(text) {
  // Explicit symbols win over names ("TEVA.TA" is not also "TEVA").
  const explicit = [...String(text ?? '').matchAll(/(?<![\w.])([A-Z]{1,5}(?:[.-][A-Z]{1,3})?)(?![\w.-])/g)].map((m) => m[1]).filter((x) => !STOP.has(x));
  const named = NAMES.filter(([re]) => re.test(text ?? '')).map(([, s]) => s).filter((s) => !explicit.some((e) => e === s || e.split(/[.-]/)[0] === s.split(/[.-]/)[0]));
  return [...new Set([...named, ...explicit])];
}

export class Markets {
  constructor(s) { this.s = s; this.mem = new Map(); }
  http(url, opts) { return this.s.integrations.http(url, opts); }

  // ---------------- data ----------------
  /** ~5 years of daily bars. Yahoo Finance chart API first (US, TASE ".TA", crypto), Stooq as fallback. */
  async history(symbol) {
    const sym = String(symbol ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9^][A-Z0-9.^=-]{0,14}$/.test(sym)) throw Object.assign(new Error(`not a ticker symbol: ${symbol}`), { status: 400 });
    const hit = this.mem.get(sym); if (hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
    const errors = [];
    for (const src of [() => this.yahoo(sym), () => this.stooq(sym)]) {
      try { const data = await src(); if (data.bars.length >= 60) { this.mem.set(sym, { at: Date.now(), data }); return data; } errors.push(`${data.source}: only ${data.bars.length} days`); }
      catch (e) { errors.push(e.message); }
    }
    throw Object.assign(new Error(`no price history for ${sym} (${errors.join(' | ')})`), { status: 502 });
  }
  async yahoo(sym) {
    const ua = typeof window === 'undefined' ? { 'user-agent': 'Mozilla/5.0 (JARVIS personal assistant)' } : {};
    const r = await this.http(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5y&interval=1d&includeAdjustedClose=true`, { headers: ua, timeout: 12000, browserOk: false });
    const res = r?.chart?.result?.[0]; if (!res) throw new Error(`yahoo: ${r?.chart?.error?.description ?? 'no data'}`);
    const q = res.indicators.quote[0]; const adj = res.indicators.adjclose?.[0]?.adjclose;
    const bars = res.timestamp.map((t, i) => {
      const f = adj?.[i] && q.close[i] ? adj[i] / q.close[i] : 1; // split/dividend adjusted
      return { date: new Date(t * 1000).toISOString().slice(0, 10), open: q.open[i] * f, high: q.high[i] * f, low: q.low[i] * f, close: (adj?.[i] ?? q.close[i]), volume: q.volume[i] ?? 0 };
    }).filter((b) => [b.open, b.high, b.low, b.close].every((x) => Number.isFinite(x) && x > 0));
    return { symbol: sym, name: res.meta.longName ?? res.meta.shortName ?? sym, currency: res.meta.currency ?? 'USD', exchange: res.meta.exchangeName ?? null, bars, source: 'Yahoo Finance' };
  }
  async stooq(sym) {
    const s = /[.]/.test(sym) ? sym.toLowerCase() : `${sym.toLowerCase()}.us`;
    const csv = String(await this.http(`https://stooq.com/q/d/l/?s=${encodeURIComponent(s)}&i=d`, { as: 'text', timeout: 12000, browserOk: false }));
    if (!/^Date,Open,High,Low,Close/i.test(csv)) throw new Error(`stooq: ${csv.slice(0, 60).trim() || 'no data'}`);
    const bars = csv.trim().split('\n').slice(1).map((l) => l.split(',')).map(([date, o, h, lo, c, v]) => ({ date, open: +o, high: +h, low: +lo, close: +c, volume: +(v ?? 0) })).filter((b) => b.close > 0).slice(-1300);
    return { symbol: sym, name: sym, currency: /\.TA$/i.test(sym) ? 'ILA' : 'USD', exchange: null, bars, source: 'Stooq' };
  }

  /** Latest price and day change only (for alerts), from the same cached history. */
  async analyzeLite(symbol) {
    const h = await this.history(symbol); const b = h.bars; const p = last(b).close; const prev = b[b.length - 2]?.close;
    return { symbol: h.symbol, price: Math.round(p * 100) / 100, d1: prev ? Math.round(pct(p, prev) * 100) / 100 : 0, date: last(b).date, currency: h.currency };
  }

  // ---------------- the rule ----------------
  /** Indicator series computed once; signals at day i use only data up to day i (no look-ahead). */
  static series(bars) {
    const c = bars.map((b) => b.close);
    return { c, s50: sma(c, 50), s200: sma(c, 200), r: rsi(c, 14), m: macd(c), bb: bollinger(c, 20, 2), a: atr(bars, 14) };
  }
  /** The view at day i: every signal with its vote, weight and reason; score −100…100. */
  static signalsAt(S, i, lang = 'he', market = null) {
    const he = lang === 'he'; const c = S.c; const x = c[i]; const sig = [];
    const add = (key, vote, w, he1, en1) => sig.push({ key, vote, weight: w, text: he ? he1 : en1 });
    const f = (n, d = 1) => Number(n).toFixed(d);
    const up = S.s200[i] != null && x > S.s200[i];
    if (S.s200[i] != null) add('trend200', up ? 1 : -1, 2, `המחיר ${up ? 'מעל ' : 'מתחת ל'}ממוצע 200 הימים (${f(pct(x, S.s200[i]))}%): מגמה ארוכה ${up ? 'עולה' : 'יורדת'}`, `Price ${up ? 'above' : 'below'} the 200-day average (${f(pct(x, S.s200[i]))}%): long-term ${up ? 'up' : 'down'}trend`);
    if (S.s50[i] != null && S.s200[i] != null) { const g = S.s50[i] > S.s200[i]; add('cross', g ? 1 : -1, 1, g ? 'ממוצע 50 מעל ממוצע 200 ("צלב זהב" פעיל)' : 'ממוצע 50 מתחת לממוצע 200 ("צלב מוות" פעיל)', g ? '50-day above 200-day average (golden cross in force)' : '50-day below 200-day average (death cross in force)'); }
    if (S.s50[i] != null) { const a = x > S.s50[i]; add('trend50', a ? 1 : -1, 1, `המחיר ${a ? 'מעל ' : 'מתחת ל'}ממוצע 50 הימים: מגמה בינונית ${a ? 'חיובית' : 'שלילית'}`, `Price ${a ? 'above' : 'below'} the 50-day average: medium-term ${a ? 'positive' : 'negative'}`); }
    if (i >= 126) { const mo = pct(c[i - 21], c[i - 126]); const v = mo > 10 ? 1 : mo < -10 ? -1 : 0; add('momentum', v, 1, `מומנטום 6 חודשים (בלי החודש האחרון): ${f(mo)}%`, `6-month momentum (excluding the last month): ${f(mo)}%`); }
    if (S.r[i] != null) { const r = S.r[i]; const v = r < 30 ? (up ? 1 : 0) : r > 75 ? -1 : 0; add('rsi', v, 1, r < 30 ? `RSI ${f(r, 0)}: מכירת יתר${up ? ' בתוך מגמה עולה (הזדמנות אפשרית)' : ' במגמה יורדת (זהירות: "סכין נופלת")'}` : r > 75 ? `RSI ${f(r, 0)}: קניית יתר, סיכון לתיקון` : `RSI ${f(r, 0)}: נייטרלי`, r < 30 ? `RSI ${f(r, 0)}: oversold${up ? ' within an uptrend (possible opportunity)' : ' in a downtrend (careful: falling knife)'}` : r > 75 ? `RSI ${f(r, 0)}: overbought, correction risk` : `RSI ${f(r, 0)}: neutral`); }
    if (S.m.hist[i] != null && S.m.hist[i - 3] != null) { const h = S.m.hist[i]; const rising = h > S.m.hist[i - 3]; const v = h > 0 && rising ? 1 : h < 0 && !rising ? -1 : 0; add('macd', v, 1, `MACD ${h > 0 ? 'חיובי' : 'שלילי'} ו${rising ? 'מתחזק' : 'נחלש'}`, `MACD ${h > 0 ? 'positive' : 'negative'} and ${rising ? 'strengthening' : 'weakening'}`); }
    if (S.bb[i]) { const b = S.bb[i].pctB; const v = b < 0 && up ? 1 : b > 1 ? -1 : 0; add('bollinger', v, 1, b < 0 ? 'מתחת לרצועת בולינגר התחתונה' : b > 1 ? 'מעל רצועת בולינגר העליונה (מתוח)' : `בתוך רצועות בולינגר (${f(b * 100, 0)}%)`, b < 0 ? 'Below the lower Bollinger band' : b > 1 ? 'Above the upper Bollinger band (stretched)' : `Inside the Bollinger bands (${f(b * 100, 0)}%)`); }
    if (i >= 252) { const hi = Math.max(...c.slice(i - 251, i + 1)); const off = pct(x, hi); const v = off > -5 && up ? 1 : off < -35 && !up ? -1 : 0; add('high52', v, 1, `${f(-off)}% מתחת לשיא 52 השבועות`, `${f(-off)}% below the 52-week high`); }
    if (market) add('market', market.up ? 1 : -1, 1, `השוק הרחב (S&P 500) ${market.up ? 'מעל ' : 'מתחת ל'}ממוצע 200: ${market.up ? 'רוח גבית' : 'רוח נגדית'}`, `Broad market (S&P 500) ${market.up ? 'above' : 'below'} its 200-day average: ${market.up ? 'tailwind' : 'headwind'}`);
    const max = sig.reduce((a, s) => a + s.weight, 0) || 1;
    const score = Math.round((sig.reduce((a, s) => a + s.vote * s.weight, 0) / max) * 100);
    return { score, signals: sig };
  }
  static action(score) { return score >= 35 ? 'buy' : score <= -35 ? 'avoid' : 'hold'; }

  /** Walk-forward backtest of the rule: long from the day after a "buy", flat after "avoid", 0.1% cost per switch. */
  static backtest(bars, S, { cost = 0.001, horizon = 20 } = {}) {
    const c = S.c; const start = 252; if (c.length < start + 40) return null;
    let pos = 0; let eq = 1; let peak = 1; let mdd = 0; let trades = 0; let daysIn = 0;
    const fwd = { buy: [], avoid: [] };
    for (let i = start; i < c.length - 1; i++) {
      const a = Markets.action(Markets.signalsAt(S, i, 'en').score);
      if (i + horizon < c.length && a !== 'hold') fwd[a].push(c[i + horizon] / c[i] - 1);
      const want = a === 'buy' ? 1 : a === 'avoid' ? 0 : pos;
      if (want !== pos) { eq *= 1 - cost; pos = want; trades++; }
      if (pos) { eq *= c[i + 1] / c[i]; daysIn++; }
      peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1);
    }
    const years = (c.length - 1 - start) / 252;
    const bh = c[c.length - 1] / c[start];
    const hit = (arr) => (arr.length ? { n: arr.length, positivePct: Math.round((arr.filter((r) => r > 0).length / arr.length) * 100), avgPct: Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 1000) / 10 } : { n: 0 });
    return {
      from: bars[start].date, to: bars[bars.length - 1].date, years: Math.round(years * 10) / 10,
      strategy: { totalPct: Math.round((eq - 1) * 1000) / 10, cagrPct: Math.round((eq ** (1 / years) - 1) * 1000) / 10, maxDrawdownPct: Math.round(mdd * 1000) / 10, trades, exposurePct: Math.round((daysIn / (c.length - 1 - start)) * 100) },
      buyAndHold: { totalPct: Math.round((bh - 1) * 1000) / 10, cagrPct: Math.round((bh ** (1 / years) - 1) * 1000) / 10, maxDrawdownPct: Math.round(maxDrawdown(c.slice(start)) * 10) / 10 },
      forward: { horizonDays: horizon, afterBuy: hit(fwd.buy), afterAvoid: hit(fwd.avoid) },
    };
  }

  async marketRegime() {
    try { const h = await this.history('SPY'); const c = h.bars.map((b) => b.close); const s = sma(c, 200); return { up: last(c) > last(s), date: last(h.bars).date }; } catch { return null; }
  }

  // ---------------- the answer ----------------
  async analyze(symbol, { lang = 'he', account = null, riskPct = 1 } = {}) {
    const h = await this.history(symbol);
    const bars = h.bars; const S = Markets.series(bars); const i = bars.length - 1;
    const market = h.symbol === 'SPY' ? null : await this.marketRegime();
    const now = Markets.signalsAt(S, i, lang, market);
    const action = Markets.action(now.score);
    const agree = now.signals.filter((s) => Math.sign(s.vote) === Math.sign(now.score)).reduce((a, s) => a + s.weight, 0) / (now.signals.reduce((a, s) => a + s.weight, 0) || 1);
    const bt = Markets.backtest(bars, S);
    const price = S.c[i]; const a = S.a[i];
    const stop = a ? Math.max(0, price - 2 * a) : null;
    const risk = { volatilityPct: Math.round(volatility(S.c) * 10) / 10, maxDrawdown1yPct: Math.round(maxDrawdown(S.c.slice(-252)) * 10) / 10, atr: a ? Math.round(a * 100) / 100 : null, stop: stop ? Math.round(stop * 100) / 100 : null, stopPct: stop ? Math.round(pct(stop, price) * 10) / 10 : null };
    if (account && stop && price > stop) { const sh = Math.floor((account * (riskPct / 100)) / (price - stop)); risk.position = { account, riskPct, shares: sh, value: Math.round(sh * price), maxLoss: Math.round(sh * (price - stop)) }; }
    // Confidence: how much the signals agree, and whether the rule had an edge on this stock's history.
    const edge = bt && bt.forward.afterBuy.n >= 10 && bt.forward.afterAvoid.n >= 5 ? bt.forward.afterBuy.avgPct - bt.forward.afterAvoid.avgPct : null;
    const confidence = Math.round(Math.min(95, Math.max(5, agree * 70 + (edge == null ? 0 : Math.max(-20, Math.min(25, edge * 3))))));
    const tr = trend(S.c, 126);
    const perf = { d1: pct(price, S.c[i - 1]), m1: i >= 21 ? pct(price, S.c[i - 21]) : null, m6: i >= 126 ? pct(price, S.c[i - 126]) : null, y1: i >= 252 ? pct(price, S.c[i - 252]) : null };
    const rec = { symbol: h.symbol, name: h.name, currency: h.currency, exchange: h.exchange, source: h.source, date: bars[i].date, price: Math.round(price * 100) / 100, perf: Object.fromEntries(Object.entries(perf).map(([k, v]) => [k, v == null ? null : Math.round(v * 10) / 10])),
      trend6m: { annualizedPct: tr.slope == null ? null : Math.round(tr.slope), r2: tr.r2 == null ? null : Math.round(tr.r2 * 100) / 100 },
      score: now.score, action, confidence, signals: now.signals, market, backtest: bt, risk, chart: bars.slice(-260).map((b, k) => ({ date: b.date, close: Math.round(b.close * 100) / 100, sma50: S.s50[bars.length - 260 + k] ?? null, sma200: S.s200[bars.length - 260 + k] ?? null })),
      disclaimer: DISCLAIMER[lang === 'he' ? 'he' : 'en'] };
    this.s.store.insert('market_analyses', { symbol: rec.symbol, date: rec.date, price: rec.price, score: rec.score, action, confidence });
    return rec;
  }

  // ---------------- watchlist & portfolio ----------------
  watchlist() { return this.s.store.all('market_watch'); }
  watch(symbol, actor = 'user') {
    const sym = String(symbol).toUpperCase();
    const cur = this.watchlist().find((w) => w.symbol === sym); if (cur) return cur;
    this.s.audit.log(actor, 'markets.watch', { symbol: sym });
    return this.s.store.insert('market_watch', { symbol: sym, lastAction: null, lastScore: null, checkedAt: null });
  }
  unwatch(id) { return this.s.store.remove('market_watch', id); }
  /** Re-analyzes the watchlist; a notification when a stock's view changes (e.g. hold → buy). */
  async scan({ lang = 'he' } = {}) {
    const out = [];
    for (const w of this.watchlist()) {
      try {
        const r = await this.analyze(w.symbol, { lang });
        const prev = w.lastAction; // read before the update (the store returns live records)
        const changed = prev && prev !== r.action;
        this.s.store.update('market_watch', w.id, { lastAction: r.action, lastScore: r.score, lastPrice: r.price, checkedAt: new Date().toISOString(), name: r.name });
        if (changed) await this.s.notifications.send({ title: `${r.symbol}: ${label(prev, lang)} → ${label(r.action, lang)}`, body: `${lang === 'he' ? 'ציון' : 'Score'} ${r.score} · ${r.price} ${r.currency}. ${r.disclaimer}`, priority: 'high', event: 'markets' });
        out.push({ symbol: r.symbol, action: r.action, score: r.score, price: r.price, changed: !!changed });
      } catch (e) { out.push({ symbol: w.symbol, error: e.message }); }
    }
    return out;
  }
  holdings() { return this.s.store.all('market_holdings'); }
  addHolding({ symbol, shares, avgPrice }, actor = 'user') {
    const sym = String(symbol ?? '').toUpperCase(); const q = Number(shares); const p = Number(avgPrice);
    if (!sym || !(q > 0) || !(p > 0)) throw Object.assign(new Error('symbol, shares > 0 and average price > 0 are required'), { status: 400 });
    this.s.audit.log(actor, 'markets.holding.add', { symbol: sym });
    return this.s.store.insert('market_holdings', { symbol: sym, shares: q, avgPrice: p });
  }
  removeHolding(id) { return this.s.store.remove('market_holdings', id); }
  async portfolio({ lang = 'he' } = {}) {
    const rows = [];
    for (const h of this.holdings()) {
      try { const d = await this.history(h.symbol); const px = last(d.bars).close; rows.push({ ...h, price: Math.round(px * 100) / 100, currency: d.currency, value: Math.round(px * h.shares * 100) / 100, cost: Math.round(h.avgPrice * h.shares * 100) / 100, plPct: Math.round(pct(px, h.avgPrice) * 10) / 10, date: last(d.bars).date }); }
      catch (e) { rows.push({ ...h, error: e.message }); }
    }
    const byCur = {}; for (const r of rows.filter((x) => x.value != null)) { const b = (byCur[r.currency] ??= { value: 0, cost: 0 }); b.value += r.value; b.cost += r.cost; }
    return { rows, totals: Object.entries(byCur).map(([currency, t]) => ({ currency, value: Math.round(t.value * 100) / 100, cost: Math.round(t.cost * 100) / 100, plPct: Math.round(pct(t.value, t.cost) * 10) / 10 })), disclaimer: DISCLAIMER[lang === 'he' ? 'he' : 'en'] };
  }
}
export const label = (a, lang = 'he') => ({ buy: lang === 'he' ? 'אזור קנייה' : 'buy zone', hold: lang === 'he' ? 'המתנה' : 'wait', avoid: lang === 'he' ? 'הימנעות' : 'avoid' }[a] ?? a ?? '—');

// ---------------- market scanner ----------------
// Fixed, visible universes (not cherry-picked after the fact). Symbols are Yahoo Finance tickers.
export const UNIVERSES = {
  us: { label: ['US large caps', 'מניות גדולות בארה״ב'], symbols: ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AVGO', 'BRK-B', 'JPM', 'V', 'UNH', 'XOM', 'LLY', 'MA', 'HD', 'COST', 'PG', 'NFLX', 'AMD', 'ADBE', 'CRM', 'KO', 'PEP', 'ORCL'] },
  il: { label: ['Tel Aviv leaders', 'מובילות בבורסה בתל אביב'], symbols: ['TEVA.TA', 'NICE.TA', 'ESLT.TA', 'LUMI.TA', 'POLI.TA', 'DSCT.TA', 'ICL.TA', 'BEZQ.TA', 'AZRG.TA', 'NVMI.TA', 'MZTF.TA', 'TSEM.TA'] },
  etf: { label: ['Index & sector ETFs', 'תעודות סל: מדדים וסקטורים'], symbols: ['SPY', 'QQQ', 'DIA', 'IWM', 'EFA', 'EEM', 'GLD', 'TLT', 'VNQ', 'XLE', 'XLK', 'XLV', 'XLF'] },
};

/** Analyzes a whole universe (4 at a time) and ranks it. Results are kept for 6 hours. */
Markets.prototype.screen = async function screen({ universe = 'us', lang = 'he', fresh = false } = {}) {
  const U = UNIVERSES[universe]; if (!U) throw Object.assign(new Error(`universe: ${Object.keys(UNIVERSES).join(', ')}`), { status: 400 });
  const key = `markets_screen_${universe}`;
  const cached = this.s.store.getMeta(key, null);
  if (!fresh && cached && Date.now() - Date.parse(cached.at) < 6 * 3600e3 && cached.lang === lang) return cached;
  const rows = []; const queue = [...U.symbols];
  const worker = async () => {
    while (queue.length) {
      const sym = queue.shift();
      try { const r = await this.analyze(sym, { lang }); rows.push({ symbol: r.symbol, name: r.name, price: r.price, currency: r.currency, score: r.score, action: r.action, confidence: r.confidence, y1: r.perf.y1, m1: r.perf.m1, top: r.signals.filter((x) => x.vote !== 0).sort((a, b) => Math.abs(b.vote * b.weight) - Math.abs(a.vote * a.weight)).slice(0, 2).map((x) => x.text), date: r.date }); }
      catch (e) { rows.push({ symbol: sym, error: e.message.slice(0, 160) }); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const ok = rows.filter((r) => !r.error).sort((a, b) => b.score - a.score || b.confidence - a.confidence);
  const out = { universe, label: U.label[lang === 'he' ? 1 : 0], at: new Date().toISOString(), lang, ranked: ok, failed: rows.filter((r) => r.error), counts: { buy: ok.filter((r) => r.action === 'buy').length, hold: ok.filter((r) => r.action === 'hold').length, avoid: ok.filter((r) => r.action === 'avoid').length }, disclaimer: DISCLAIMER[lang === 'he' ? 'he' : 'en'] };
  this.s.store.setMeta(key, out);
  return out;
};
