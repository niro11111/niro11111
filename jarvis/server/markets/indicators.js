// Technical indicators on daily closes (arrays oldest → newest). Pure functions, no dependencies.
export const last = (a) => a[a.length - 1];
export function sma(v, n) { const out = Array(v.length).fill(null); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; } return out; }
export function ema(v, n) { const out = Array(v.length).fill(null); const k = 2 / (n + 1); let e = null; for (let i = 0; i < v.length; i++) { if (i === n - 1) e = v.slice(0, n).reduce((a, b) => a + b, 0) / n; else if (i >= n) e = v[i] * k + e * (1 - k); out[i] = e; } return out; }
/** Wilder RSI. */
export function rsi(v, n = 14) {
  const out = Array(v.length).fill(null); if (v.length <= n) return out;
  let g = 0; let l = 0;
  for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n; out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < v.length; i++) { const d = v[i] - v[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  return out;
}
export function macd(v, f = 12, s = 26, sig = 9) {
  const a = ema(v, f); const b = ema(v, s);
  const line = v.map((_, i) => (a[i] != null && b[i] != null ? a[i] - b[i] : null));
  const start = line.findIndex((x) => x != null);
  const sigLine = Array(v.length).fill(null);
  if (start >= 0) { const e = ema(line.slice(start), sig); e.forEach((x, i) => { sigLine[start + i] = x; }); }
  return { line, signal: sigLine, hist: line.map((x, i) => (x != null && sigLine[i] != null ? x - sigLine[i] : null)) };
}
export function bollinger(v, n = 20, k = 2) {
  const m = sma(v, n);
  return v.map((_, i) => { if (m[i] == null) return null; const w = v.slice(i - n + 1, i + 1); const sd = Math.sqrt(w.reduce((a, x) => a + (x - m[i]) ** 2, 0) / n); return { mid: m[i], upper: m[i] + k * sd, lower: m[i] - k * sd, pctB: sd ? (v[i] - (m[i] - k * sd)) / (2 * k * sd) : 0.5 }; });
}
/** Average true range from {high, low, close} bars. */
export function atr(bars, n = 14) {
  const tr = bars.map((b, i) => (i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))));
  const out = Array(bars.length).fill(null); let a = null;
  for (let i = 0; i < tr.length; i++) { if (i === n - 1) a = tr.slice(0, n).reduce((x, y) => x + y, 0) / n; else if (i >= n) a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
}
export const pct = (a, b) => (b ? (a / b - 1) * 100 : null);
export function dailyReturns(v) { const r = []; for (let i = 1; i < v.length; i++) r.push(v[i] / v[i - 1] - 1); return r; }
export function volatility(v, days = 252) { const r = dailyReturns(v.slice(-days - 1)); if (r.length < 2) return null; const m = r.reduce((a, b) => a + b, 0) / r.length; return Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(252) * 100; }
export function maxDrawdown(v) { let peak = -Infinity; let dd = 0; for (const x of v) { peak = Math.max(peak, x); dd = Math.min(dd, x / peak - 1); } return dd * 100; }
/** Annualized slope (%/year) of a log-price linear regression over the last n days, with R². */
export function trend(v, n = 126) {
  const y = v.slice(-n).map(Math.log); const k = y.length; if (k < 20) return { slope: null, r2: null };
  const xm = (k - 1) / 2; const ym = y.reduce((a, b) => a + b, 0) / k;
  let sxy = 0; let sxx = 0; let syy = 0; for (let i = 0; i < k; i++) { sxy += (i - xm) * (y[i] - ym); sxx += (i - xm) ** 2; syy += (y[i] - ym) ** 2; }
  const b = sxy / sxx; return { slope: (Math.exp(b * 252) - 1) * 100, r2: syy ? (sxy * sxy) / (sxx * syy) : 0 };
}
