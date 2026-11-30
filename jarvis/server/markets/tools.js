// Market tools for the agents. Analysis and bookkeeping only: none of them can trade.
import { RISK } from '../security/policy.js';
import { label, tickersIn } from './engine.js';

const he = (ctx) => ctx.lang === 'he';
const n = (x, d = 2) => (x == null ? '—' : Number(x).toLocaleString('en', { maximumFractionDigits: d }));
const sgn = (x) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${n(x, 1)}%`);

export function summarize(r, lang = 'he') {
  const H = lang === 'he';
  const top = [...r.signals].sort((a, b) => Math.abs(b.vote * b.weight) - Math.abs(a.vote * a.weight)).slice(0, 4);
  const bt = r.backtest;
  return [
    `${r.name} (${r.symbol}) · ${n(r.price)} ${r.currency} · ${r.date}`,
    `${H ? 'מסקנה' : 'View'}: ${label(r.action, lang)} · ${H ? 'ציון' : 'score'} ${r.score} · ${H ? 'ביטחון' : 'confidence'} ${r.confidence}%`,
    `${H ? 'שינוי' : 'Change'}: ${H ? 'חודש' : '1M'} ${sgn(r.perf.m1)} · ${H ? 'חצי שנה' : '6M'} ${sgn(r.perf.m6)} · ${H ? 'שנה' : '1Y'} ${sgn(r.perf.y1)}`,
    `${H ? 'הסיבות העיקריות' : 'Main reasons'}:`, ...top.map((s) => `${s.vote > 0 ? '▲' : s.vote < 0 ? '▼' : '•'} ${s.text}`),
    bt ? `${H ? `בדיקה היסטורית (${bt.years} שנים, אותו כלל)` : `Backtest (${bt.years} years, same rule)`}: ${H ? 'הכלל' : 'rule'} ${sgn(bt.strategy.totalPct)} (${H ? 'ירידה מקסימלית' : 'max DD'} ${n(bt.strategy.maxDrawdownPct, 1)}%) ${H ? 'מול קנה-והחזק' : 'vs buy & hold'} ${sgn(bt.buyAndHold.totalPct)} (${n(bt.buyAndHold.maxDrawdownPct, 1)}%)` : (H ? 'אין מספיק היסטוריה לבדיקה היסטורית.' : 'Not enough history for a backtest.'),
    r.risk.stop ? `${H ? 'סיכון' : 'Risk'}: ${H ? 'תנודתיות שנתית' : 'annual volatility'} ${n(r.risk.volatilityPct, 1)}% · ${H ? 'סטופ טכני (2×ATR)' : 'technical stop (2×ATR)'} ${n(r.risk.stop)} (${n(r.risk.stopPct, 1)}%)` : '',
    `${H ? 'מקור' : 'Source'}: ${r.source}. ${r.disclaimer}`,
  ].filter(Boolean).join('\n');
}

export function marketTools(s, def) {
  const M = () => s.markets;
  def('markets.analyze', { risk: RISK.READ, desc: 'Technical analysis of a stock with a buy/wait/avoid view, reasons, backtest and risk (never trades)', input: { symbol: { type: 'string', required: true } }, run: async (a, ctx) => {
    const r = await M().analyze(a.symbol, { lang: ctx.lang, account: a.account, riskPct: a.riskPct });
    return { data: r, summary: summarize(r, ctx.lang) };
  } });
  def('markets.compare', { risk: RISK.READ, desc: 'Compare several stocks by score', input: { symbols: { type: 'array', required: true } }, run: async (a, ctx) => {
    const rows = [];
    for (const sym of a.symbols.slice(0, 8)) { try { const r = await M().analyze(sym, { lang: ctx.lang }); rows.push(r); } catch (e) { rows.push({ symbol: sym, error: e.message }); } }
    const ok = rows.filter((r) => !r.error).sort((x, y) => y.score - x.score);
    return { data: rows.map(({ chart, ...r }) => r), summary: `${ok.map((r, i) => `${i + 1}. ${r.symbol}: ${label(r.action, ctx.lang)} (${r.score}) · ${n(r.price)} ${r.currency} · ${he(ctx) ? 'שנה' : '1Y'} ${sgn(r.perf.y1)}`).join('\n')}${rows.filter((r) => r.error).map((r) => `\n✕ ${r.symbol}: ${r.error}`).join('')}\n${ok[0]?.disclaimer ?? ''}` };
  } });
  def('markets.watch', { risk: RISK.WRITE, desc: 'Add stocks to the watchlist (alerts when the view changes)', input: { symbols: { type: 'array', required: true } }, run: async (a, ctx) => {
    const added = a.symbols.map((x) => M().watch(x, ctx.actor));
    return { data: added, summary: he(ctx) ? `נוספו לרשימת המעקב: ${added.map((w) => w.symbol).join(', ')}. אבדוק אותן פעמיים ביום ואתריע כשהמסקנה משתנה.` : `Watching ${added.map((w) => w.symbol).join(', ')}. Checked twice a day; you get an alert when the view changes.` };
  }, verify: (r) => r.data.every((w) => !!s.store.get('market_watch', w.id)) });
  def('markets.scan', { risk: RISK.READ, desc: 'Re-analyze the watchlist now', input: {}, run: async (a, ctx) => {
    const rows = await M().scan({ lang: ctx.lang });
    return { data: rows, summary: rows.length ? rows.map((r) => (r.error ? `✕ ${r.symbol}: ${r.error}` : `${r.symbol}: ${label(r.action, ctx.lang)} (${r.score})${r.changed ? (he(ctx) ? ' ← השתנה' : ' ← changed') : ''}`)).join('\n') : (he(ctx) ? 'רשימת המעקב ריקה. אמרו למשל "עקוב אחרי אנבידיה".' : 'The watchlist is empty. Say e.g. "watch NVDA".') };
  } });
  def('markets.screen', { risk: RISK.READ, desc: 'Scan a fixed universe of stocks/ETFs and rank them by the JARVIS score', input: { universe: { type: 'string', enum: ['us', 'il', 'etf'] } }, run: async (a, ctx) => {
    const r = await M().screen({ universe: a.universe ?? 'us', lang: ctx.lang });
    const H = he(ctx); const line = (x, i) => `${i + 1}. ${x.symbol} · ${label(x.action, ctx.lang)} (${x.score}, ${H ? 'ביטחון' : 'conf.'} ${x.confidence}%) · ${H ? 'שנה' : '1Y'} ${sgn(x.y1)}${x.top?.[0] ? ` · ${x.top[0]}` : ''}`;
    const buys = r.ranked.filter((x) => x.action === 'buy'); const avoid = r.ranked.filter((x) => x.action === 'avoid').slice(-3).reverse();
    return { data: r, summary: [`${r.label}: ${r.ranked.length} ${H ? 'נבדקו' : 'checked'} · ${r.counts.buy} ${label('buy', ctx.lang)} · ${r.counts.hold} ${label('hold', ctx.lang)} · ${r.counts.avoid} ${label('avoid', ctx.lang)}`,
      buys.length ? `${H ? 'הכי חזקות עכשיו' : 'Strongest now'}:\n${buys.slice(0, 6).map(line).join('\n')}` : (H ? 'אף מניה לא באזור קנייה כרגע. לפעמים התשובה הנכונה היא לחכות.' : 'Nothing is in the buy zone right now. Sometimes the right answer is to wait.'),
      avoid.length ? `${H ? 'הכי חלשות' : 'Weakest'}: ${avoid.map((x) => `${x.symbol} (${x.score})`).join(', ')}` : '',
      r.failed.length ? `${H ? 'לא התקבלו נתונים' : 'No data'}: ${r.failed.map((x) => x.symbol).join(', ')}` : '',
      `${H ? 'נכון ל' : 'As of'} ${r.at.slice(0, 16).replace('T', ' ')}. ${r.disclaimer}`].filter(Boolean).join('\n') };
  } });
  def('markets.portfolio', { risk: RISK.READ, desc: 'My stock holdings with live value and profit/loss', input: {}, run: async (a, ctx) => {
    const p = await M().portfolio({ lang: ctx.lang });
    return { data: p, summary: p.rows.length ? `${p.rows.map((r) => (r.error ? `✕ ${r.symbol}: ${r.error}` : `${r.symbol}: ${r.shares} × ${n(r.price)} = ${n(r.value)} ${r.currency} (${sgn(r.plPct)})`)).join('\n')}\n${p.totals.map((t) => `${he(ctx) ? 'סה״כ' : 'Total'}: ${n(t.value)} ${t.currency} (${sgn(t.plPct)})`).join('\n')}` : (he(ctx) ? 'אין אחזקות רשומות. הוסיפו במסך שוק ההון.' : 'No holdings yet. Add them on the Markets screen.') };
  } });
}
export { tickersIn };
