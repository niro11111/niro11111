// Markets screen: analyze a stock (view, reasons, chart, backtest, risk), watchlist with alerts,
// portfolio with live P/L. Analysis only: there is no buy or sell button anywhere, by design.
import { api, esc, toast, $, $$, local } from './api.js';
import { getLang } from './i18n.js';

const he = () => getLang() === 'he';
const L = (en, h) => (he() ? h : en);
const n = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? '—' : Number(x).toLocaleString('en', { maximumFractionDigits: d }));
const sg = (x) => (x == null ? '—' : `<span class="${x >= 0 ? 'ok' : 'err'}">${x >= 0 ? '+' : ''}${n(x, 1)}%</span>`);
const ACT = { buy: ['ok', 'Buy zone', 'אזור קנייה', 'The signals mostly point up. Consider buying, with a stop.', 'רוב הסימנים חיוביים. אפשר לשקול קנייה, עם נקודת יציאה.'], hold: ['warn', 'Wait', 'המתנה', 'Mixed signals. Better to wait for a clearer picture.', 'סימנים מעורבים. עדיף לחכות לתמונה ברורה יותר.'], avoid: ['bad', 'Avoid', 'הימנעות', 'The signals mostly point down. Not a time to buy; holders should consider protection.', 'רוב הסימנים שליליים. לא זמן לקנות; למחזיקים כדאי לשקול הגנה.'] };

/** Price chart: close, 50-day and 200-day averages over the last year. */
function priceChart(rows) {
  const w = 760; const h = 240; const p = { l: 52, r: 10, t: 10, b: 22 };
  const vals = rows.flatMap((d) => [d.close, d.sma50, d.sma200]).filter((v) => v != null);
  const max = Math.max(...vals) * 1.02; const min = Math.min(...vals) * 0.98;
  const x = (i) => p.l + (i * (w - p.l - p.r)) / Math.max(1, rows.length - 1);
  const y = (v) => p.t + (1 - (v - min) / (max - min)) * (h - p.t - p.b);
  const line = (k, c, wd) => { const pts = rows.map((d, i) => (d[k] == null ? null : `${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`)).filter(Boolean); return pts.length > 1 ? `<polyline points="${pts.join(' ')}" fill="none" stroke="${c}" stroke-width="${wd}" stroke-linejoin="round"/>` : ''; };
  let g = '';
  for (let i = 0; i <= 4; i++) { const v = min + ((max - min) * i) / 4; g += `<line x1="${p.l}" x2="${w - p.r}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" stroke-opacity=".08"/><text x="${p.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11">${esc(n(v, v < 10 ? 2 : 0))}</text>`; }
  for (const i of [0, Math.floor(rows.length / 2), rows.length - 1]) g += `<text x="${x(i)}" y="${h - 5}" text-anchor="middle" font-size="11">${esc(rows[i].date.slice(2))}</text>`;
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="price chart" dir="ltr">${g}${line('sma200', '#ff9f43', 1.6)}${line('sma50', '#a78bfa', 1.6)}${line('close', '#2ee6ff', 2.2)}</svg>
    <div class="row xs muted" style="gap:14px"><span style="color:#2ee6ff">━ ${L('price', 'מחיר')}</span><span style="color:#a78bfa">━ ${L('50-day avg', 'ממוצע 50')}</span><span style="color:#ff9f43">━ ${L('200-day avg', 'ממוצע 200')}</span></div>`;
}

function analysisHTML(r) {
  const a = ACT[r.action]; const bt = r.backtest;
  return `<div class="grid">
    <div class="c8 panel glass corner"><h2>${esc(r.name)} <span class="muted">(${esc(r.symbol)})</span> <span class="right xs muted">${esc(r.source)} · ${esc(r.date)}</span></h2>
      <div class="row" style="gap:18px;align-items:baseline"><b style="font-size:2rem">${n(r.price)}</b><span>${esc(r.currency)}</span>
        <span class="xs">${L('1D', 'יום')} ${sg(r.perf.d1)} · ${L('1M', 'חודש')} ${sg(r.perf.m1)} · ${L('6M', 'חצי שנה')} ${sg(r.perf.m6)} · ${L('1Y', 'שנה')} ${sg(r.perf.y1)}</span></div>
      ${priceChart(r.chart)}</div>
    <div class="c4 panel glass corner"><h2>${L('The view', 'המסקנה')}</h2>
      <div class="verdict ${a[0]}"><b>${he() ? a[2] : a[1]}</b><span>${L('score', 'ציון')} ${r.score} · ${L('confidence', 'ביטחון')} ${r.confidence}%</span></div>
      <p class="small">${he() ? a[4] : a[3]}</p>
      <div class="scorebar" aria-label="score ${r.score}"><i style="inset-inline-start:${(r.score + 100) / 2}%"></i></div><div class="row xs muted" style="justify-content:space-between"><span>−100</span><span>0</span><span>+100</span></div>
      <form id="mkAlert" class="row xs" style="margin-top:12px;gap:6px"><span>🔔 ${L('Alert me when the price', 'התרע כשהמחיר')}</span><select name="op"><option value="<">${L('drops below', 'יורד מתחת ל')}</option><option value=">">${L('rises above', 'עולה מעל')}</option></select><input name="value" type="number" step="any" min="0" required style="max-width:90px" value="${esc(String(Math.round(r.price * 0.95 * 100) / 100))}"><button class="btn xs">${L('Set', 'הגדר')}</button></form>
      <p class="xs muted" style="margin-top:10px">⚠ ${esc(r.disclaimer)}</p></div>
    <div class="c6 panel glass corner"><h2>${L('Why: every signal', 'למה: כל הסימנים')}</h2><ul class="list">${r.signals.map((s) => `<li class="small"><b class="${s.vote > 0 ? 'ok' : s.vote < 0 ? 'err' : 'muted'}">${s.vote > 0 ? '▲' : s.vote < 0 ? '▼' : '•'}</b> ${esc(s.text)} <span class="xs muted">×${s.weight}</span></li>`).join('')}</ul></div>
    <div class="c6 col"><div class="panel glass corner"><h2>${L('Historical test of this rule', 'בדיקה היסטורית של הכלל')}</h2>
      ${bt ? `<table class="tbl small"><thead><tr><th></th><th>${L('This rule', 'הכלל הזה')}</th><th>${L('Buy & hold', 'קנה והחזק')}</th></tr></thead><tbody>
        <tr><td>${L('Total return', 'תשואה כוללת')}</td><td>${sg(bt.strategy.totalPct)}</td><td>${sg(bt.buyAndHold.totalPct)}</td></tr>
        <tr><td>${L('Per year', 'לשנה')}</td><td>${sg(bt.strategy.cagrPct)}</td><td>${sg(bt.buyAndHold.cagrPct)}</td></tr>
        <tr><td>${L('Max drawdown', 'ירידה מקסימלית')}</td><td>${n(bt.strategy.maxDrawdownPct, 1)}%</td><td>${n(bt.buyAndHold.maxDrawdownPct, 1)}%</td></tr>
        <tr><td>${L('Time invested', 'זמן בהשקעה')}</td><td>${bt.strategy.exposurePct}%</td><td>100%</td></tr></tbody></table>
        <p class="xs">${L(`After a "buy" signal, ${bt.forward.horizonDays} trading days later the stock was up ${bt.forward.afterBuy.positivePct ?? '—'}% of the time (avg ${n(bt.forward.afterBuy.avgPct, 1)}%, ${bt.forward.afterBuy.n} days); after "avoid": ${bt.forward.afterAvoid.positivePct ?? '—'}% (avg ${n(bt.forward.afterAvoid.avgPct, 1)}%).`, `אחרי סימן "קנייה", כעבור ${bt.forward.horizonDays} ימי מסחר המניה הייתה גבוהה יותר ב-${bt.forward.afterBuy.positivePct ?? '—'}% מהמקרים (ממוצע ${n(bt.forward.afterBuy.avgPct, 1)}%, ${bt.forward.afterBuy.n} ימים); אחרי "הימנעות": ${bt.forward.afterAvoid.positivePct ?? '—'}% (ממוצע ${n(bt.forward.afterAvoid.avgPct, 1)}%).`)}</p>
        <p class="xs muted">${L(`${bt.from} → ${bt.to}, ${bt.strategy.trades} switches, 0.1% cost each. The rule's settings are fixed (not tuned to this stock). History, not a forecast.`, `${bt.from} עד ${bt.to}, ${bt.strategy.trades} מעברים, עלות 0.1% לכל אחד. הגדרות הכלל קבועות (לא הותאמו למניה הזו). זו היסטוריה, לא תחזית.`)}</p>` : `<p class="muted small">${L('Not enough history.', 'אין מספיק היסטוריה.')}</p>`}</div>
      <div class="panel glass corner"><h2>${L('Risk', 'סיכון')}</h2><div class="kv small">
        <span class="muted">${L('Annual volatility', 'תנודתיות שנתית')}</span><b>${n(r.risk.volatilityPct, 1)}%</b>
        <span class="muted">${L('Max drawdown, last year', 'ירידה מקסימלית בשנה האחרונה')}</span><b>${n(r.risk.maxDrawdown1yPct, 1)}%</b>
        <span class="muted">${L('Technical stop (2×ATR)', 'נקודת יציאה טכנית (2×ATR)')}</span><b>${n(r.risk.stop)} (${n(r.risk.stopPct, 1)}%)</b>
        <label for="mkAcc">${L('Position size for an account of', 'גודל פוזיציה לתיק של')}</label><div class="row"><input id="mkAcc" type="number" min="0" step="1000" value="${local.get('mkAccount', '')}" placeholder="100000" style="max-width:140px"><select id="mkRisk">${[0.5, 1, 2].map((x) => `<option ${x === local.get('mkRisk', 1) ? 'selected' : ''}>${x}</option>`).join('')}</select><span class="xs">% ${L('risk', 'סיכון')}</span></div>
        <span></span><span id="mkPos" class="small">${r.risk.position ? L(`${r.risk.position.shares} shares ≈ ${n(r.risk.position.value, 0)}; loss at the stop ≈ ${n(r.risk.position.maxLoss, 0)}`, `${r.risk.position.shares} מניות ≈ ${n(r.risk.position.value, 0)}; הפסד בנקודת היציאה ≈ ${n(r.risk.position.maxLoss, 0)}`) : ''}</span></div></div></div>
  </div>`;
}

export async function marketsView(v) {
  v.innerHTML = `<div class="panel glass corner" style="margin-bottom:14px"><form id="mkF" class="row"><input id="mkQ" class="grow" dir="auto" placeholder="${L('Ticker or name: AAPL, NVDA, TEVA.TA, Tesla, אפל…', 'סימול או שם: AAPL, NVDA, TEVA.TA, טסלה, אפל…')}" value="${esc(local.get('mkLast', ''))}"><button class="btn primary">${L('Analyze', 'נתח')}</button><button type="button" id="mkWatch" class="btn">${L('+ Watch', '+ למעקב')}</button></form>
    <p class="xs muted" style="margin:8px 0 0">${L('Real daily prices (Yahoo Finance, Stooq fallback). Technical analysis with every reason shown and a historical test. Not investment advice. JARVIS never buys or sells.', 'מחירים יומיים אמיתיים (Yahoo Finance, ו-Stooq כגיבוי). ניתוח טכני עם כל הסיבות ובדיקה היסטורית. לא ייעוץ השקעות. ג׳ארוויס לא קונה ולא מוכר.')}</p></div>
    <div id="mkOut"></div>
    <div class="panel glass corner" style="margin-top:14px"><h2>🔎 ${L('Market scanner', 'סורק שוק')} <span class="right row" style="gap:6px">${[['us', L('US large caps', 'ארה״ב')], ['il', L('Tel Aviv', 'תל אביב')], ['etf', L('ETFs', 'תעודות סל')]].map(([k, t]) => `<button class="btn sm" data-scr="${k}">${t}</button>`).join('')}</span></h2><div id="mkScr" class="small muted">${L('Pick a market: every stock is analyzed with the same rule and ranked (takes about a minute the first time, then kept for 6 hours).', 'בחרו שוק: כל מניה מנותחת באותו כלל ומדורגת (בפעם הראשונה בערך דקה, ואז נשמר ל-6 שעות).')}</div></div>
    <div class="grid" style="margin-top:14px"><div class="c6 panel glass corner"><h2>👁 ${L('Watchlist', 'רשימת מעקב')} <span class="right"><button id="mkScan" class="btn sm">${L('Check now', 'בדוק עכשיו')}</button></span></h2><div id="mkWl" class="small"></div><p class="xs muted">${L('Checked twice a day; you get a notification (and Telegram/phone push if connected) when a view changes.', 'נבדקת פעמיים ביום; כשהמסקנה משתנה תקבלו התראה (וגם לטלגרם/לטלפון אם מחוברים).')}</p></div>
      <div class="c6 panel glass corner"><h2>💼 ${L('My portfolio', 'התיק שלי')}</h2><div id="mkPf" class="small"></div>
        <form id="mkH" class="row" style="margin-top:8px"><input name="symbol" placeholder="AAPL" dir="ltr" style="max-width:90px" required><input name="shares" type="number" step="any" min="0" placeholder="${L('shares', 'כמות')}" style="max-width:90px" required><input name="avgPrice" type="number" step="any" min="0" placeholder="${L('avg price', 'מחיר ממוצע')}" style="max-width:110px" required><button class="btn sm">${L('Add', 'הוסף')}</button></form></div></div>`;
  const out = $('#mkOut', v);
  const run = async () => {
    const q = $('#mkQ').value.trim(); if (!q) return;
    local.set('mkLast', q);
    const sym = (await api(`/api/markets/resolve?q=${encodeURIComponent(q)}`).catch(() => null))?.symbols?.[0] ?? q.toUpperCase().replace(/\s+/g, '');
    out.innerHTML = `<div class="panel glass">${L('Analyzing', 'מנתח')} ${esc(sym)}…</div>`;
    try {
      const acc = Number(local.get('mkAccount', 0)) || ''; const risk = local.get('mkRisk', 1);
      const r = await api(`/api/markets/analyze/${encodeURIComponent(sym)}?lang=${getLang()}&account=${acc}&risk=${risk}`);
      out.innerHTML = analysisHTML(r);
      $('#mkAlert').onsubmit = async (e) => {
        e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
        try { await api('/api/brain/watchers', { method: 'POST', body: { metric: 'stock_price', params: { symbol: r.symbol }, op: f.op, value: Number(f.value), label: `${r.symbol} ${f.op} ${f.value}` } }); toast(L('Alert set. Checked every few minutes; you get one notification when it crosses.', 'ההתראה הוגדרה. נבדקת כל כמה דקות; תקבלו התראה אחת כשהמחיר חוצה את הסף.')); }
        catch (err) { toast(err.message); }
      };
      $('#mkAcc').onchange = (e) => { local.set('mkAccount', Number(e.target.value) || ''); run(); };
      $('#mkRisk').onchange = (e) => { local.set('mkRisk', Number(e.target.value)); run(); };
    } catch (e) { out.innerHTML = `<div class="panel glass err">✕ ${esc(e.message)}</div>`; }
  };
  $('#mkF').onsubmit = (e) => { e.preventDefault(); run(); };
  const wl = async () => {
    const list = await api('/api/markets/watch');
    $('#mkWl').innerHTML = list.length ? `<table class="tbl"><tbody>${list.map((w) => `<tr><td><a href="#" data-sym="${esc(w.symbol)}"><b>${esc(w.symbol)}</b></a> <span class="xs muted">${esc(w.name ?? '')}</span></td><td>${w.lastAction ? `<span class="tag xs ${ACT[w.lastAction][0]}">${he() ? ACT[w.lastAction][2] : ACT[w.lastAction][1]}</span> ${w.lastScore}` : '<span class="muted xs">—</span>'}</td><td>${n(w.lastPrice)}</td><td><button class="btn xs" data-unwatch="${esc(w.id)}" aria-label="remove">✕</button></td></tr>`).join('')}</tbody></table>` : `<p class="muted">${L('Empty. Analyze a stock and press "+ Watch".', 'ריקה. נתחו מניה ולחצו "+ למעקב".')}</p>`;
  };
  const pf = async () => {
    const p = await api(`/api/markets/portfolio?lang=${getLang()}`);
    $('#mkPf').innerHTML = p.rows.length ? `<table class="tbl"><thead><tr><th>${L('Stock', 'מניה')}</th><th>${L('Qty', 'כמות')}</th><th>${L('Price', 'מחיר')}</th><th>${L('Value', 'שווי')}</th><th>P/L</th><th></th></tr></thead><tbody>${p.rows.map((r) => `<tr><td><b>${esc(r.symbol)}</b></td><td>${n(r.shares, 4)}</td><td>${r.error ? `<span class="err xs">${esc(r.error.slice(0, 60))}</span>` : n(r.price)}</td><td>${n(r.value)} ${esc(r.currency ?? '')}</td><td>${sg(r.plPct)}</td><td><button class="btn xs" data-rmh="${esc(r.id)}" aria-label="remove">✕</button></td></tr>`).join('')}</tbody></table>${p.totals.map((t) => `<p><b>${L('Total', 'סה״כ')}: ${n(t.value)} ${esc(t.currency)}</b> (${sg(t.plPct)})</p>`).join('')}` : `<p class="muted">${L('No holdings yet.', 'אין אחזקות עדיין.')}</p>`;
  };
  $('#mkWatch').onclick = async () => { const q = $('#mkQ').value.trim(); if (!q) return; try { await api('/api/markets/watch', { method: 'POST', body: { symbol: q.toUpperCase() } }); toast(L('Added to the watchlist', 'נוסף לרשימת המעקב')); wl(); } catch (e) { toast(e.message); } };
  $('#mkScan').onclick = async () => { $('#mkScan').disabled = true; try { const r = await api('/api/markets/scan', { method: 'POST', body: { lang: getLang() } }); const ch = r.filter((x) => x.changed).length; toast(L(`${r.length} checked, ${ch} changed`, `נבדקו ${r.length}, השתנו ${ch}`)); } catch (e) { toast(e.message); } $('#mkScan').disabled = false; wl(); };
  $('#mkH').onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { await api('/api/markets/holdings', { method: 'POST', body: f }); e.target.reset(); pf(); } catch (err) { toast(err.message); } };
  v.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-sym]'); if (s) { e.preventDefault(); $('#mkQ').value = s.dataset.sym; run(); return; }
    const u = e.target.closest('[data-unwatch]'); if (u) { await api(`/api/markets/watch/${u.dataset.unwatch}`, { method: 'DELETE' }); wl(); return; }
    const h = e.target.closest('[data-rmh]'); if (h) { await api(`/api/markets/holdings/${h.dataset.rmh}`, { method: 'DELETE' }); pf(); return; }
    const sc = e.target.closest('[data-scr]'); if (sc) {
      $('#mkScr').innerHTML = `<span class="muted">${L('Scanning…', 'סורק…')}</span>`;
      try {
        const r = await api(`/api/markets/screen/${sc.dataset.scr}?lang=${getLang()}`);
        $('#mkScr').innerHTML = `<p class="xs muted">${esc(r.label)} · ${r.ranked.length} ${L('analyzed', 'נותחו')} · ${r.counts.buy} ${he() ? ACT.buy[2] : ACT.buy[1]} · ${r.counts.hold} ${he() ? ACT.hold[2] : ACT.hold[1]} · ${r.counts.avoid} ${he() ? ACT.avoid[2] : ACT.avoid[1]} · ${esc(r.at.slice(0, 16).replace('T', ' '))}</p>
          <table class="tbl"><thead><tr><th>#</th><th>${L('Stock', 'מניה')}</th><th>${L('View', 'מסקנה')}</th><th>${L('Score', 'ציון')}</th><th>${L('1Y', 'שנה')}</th><th>${L('Main reason', 'סיבה עיקרית')}</th></tr></thead><tbody>${r.ranked.map((x, i) => `<tr><td>${i + 1}</td><td><a href="#" data-sym="${esc(x.symbol)}"><b>${esc(x.symbol)}</b></a> <span class="xs muted">${esc(x.name ?? '')}</span></td><td><span class="tag xs ${ACT[x.action][0]}">${he() ? ACT[x.action][2] : ACT[x.action][1]}</span></td><td>${x.score}</td><td>${sg(x.y1)}</td><td class="xs">${esc(x.top?.[0] ?? '')}</td></tr>`).join('')}</tbody></table>
          ${r.failed.length ? `<p class="xs err">${L('No data', 'אין נתונים')}: ${r.failed.map((x) => esc(x.symbol)).join(', ')}</p>` : ''}<p class="xs muted">⚠ ${esc(r.disclaimer)}</p>`;
      } catch (err) { $('#mkScr').innerHTML = `<span class="err">✕ ${esc(err.message)}</span>`; }
    }
  });
  wl().catch(() => {}); pf().catch(() => {});
  if ($('#mkQ').value) run();
}
