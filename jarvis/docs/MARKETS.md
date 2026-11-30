# Market brain (`server/markets/`)

JARVIS analyzes stocks and says what the data shows: **buy zone**, **wait** or **avoid**, with every reason, a historical test of the same rule, and risk numbers.

It **never buys or sells**. There is no trading tool, and the money-movement ban in Family Wealth OS stays in force. This is technical analysis, not investment advice.

## Say / screen

| Say | What happens |
|---|---|
| "נתח את מניית אפל", "should I buy NVDA", "מה דעתך על TEVA.TA" | Full analysis |
| "השווה בין אנבידיה ל-AMD" | Ranking by score |
| "תעקוב אחרי מיקרוסופט וגוגל" | Watchlist. It is re-checked twice a day, and a notification is sent when a view changes (also to Telegram or phone push if connected). |
| "סרוק את רשימת המעקב" | Checks the watchlist now |
| "אילו מניות כדאי לקנות עכשיו", "סרוק את השוק בתל אביב", "מה תעודות הסל הכי חזקות" | **Scanner**: analyzes a fixed, visible universe with the same rule and ranks it: US large caps (25), Tel Aviv leaders (12), index & sector ETFs (13). Symbols that returned no data are named. Results are kept for 6 hours. When nothing is in the buy zone, it says so. |
| "תתריע לי אם NVDA יורדת מתחת ל-150", "alert me if TSLA drops more than 5%", "תודיע לי כשטבע הופכת לקנייה" | **Price alerts** as watchers. They are checked every 5 minutes and notify once when the condition becomes true; if it is already true when set, the reply says so right away. On the screen: 🔔 in the view card. |
| "מה מצב התיק שלי" | Holdings at live prices, with profit/loss per currency |

The **📈 Markets** screen has the same functions: a search box, the view with a score bar, a one-year price chart with the 50- and 200-day averages, every signal, the historical test, risk, and a position-size calculator. It also holds the watchlist and the portfolio. It has no buy or sell button.

## Data

- **Sources:** daily prices, about 5 years, split- and dividend-adjusted. The source is Yahoo Finance's chart API (US stocks, Tel Aviv `.TA`, crypto such as `BTC-USD`), with Stooq as a fallback.
- **No invented numbers:** the source and the date are shown on every answer. If both sources fail, the answer says so, with each source's error.
- **Cache:** 30 minutes.
- **Where it works:** these sources do not allow browser calls. Prices therefore work in the server (`npm start`, or the HTML file connected to the server), not in a standalone HTML file or inside claude.ai.

## The rule

Each signal votes −1, 0 or +1 and has a weight. The score is the weighted sum scaled to −100…+100.
- **Buy zone:** score ≥ +35
- **Avoid:** score ≤ −35
- **Wait:** anything in between

| Signal | Weight | What it measures |
|---|---|---|
| Price vs 200-day average | 2 | long-term trend |
| 50-day vs 200-day average | 1 | golden cross / death cross |
| Price vs 50-day average | 1 | medium-term trend |
| 6-month momentum (excluding the last month) | 1 | over +10% / under −10% |
| RSI(14) | 1 | under 30 inside an uptrend = opportunity; in a downtrend = "falling knife", no vote; over 75 = overbought |
| MACD histogram and its direction | 1 | momentum strengthening / weakening |
| Bollinger bands (20, 2) | 1 | below the lower band inside an uptrend / stretched above the upper band |
| Distance from the 52-week high | 1 | near the high in an uptrend / far below it in a downtrend |
| S&P 500 vs its 200-day average | 1 | market tailwind or headwind |

**Confidence** (5–95%) combines how far the signals agree with whether the rule had an edge on this stock historically (average 20-day return after "buy" minus after "avoid").

## Historical test

The same rule is applied day by day over the stock's history.
- **Positions:** long from the day after "buy", out after "avoid", unchanged on "wait".
- **Costs:** 0.1% per switch.
- **Compared with buy-and-hold:**
  - total and yearly return
  - maximum drawdown
  - time invested
  - how often the stock was higher 20 trading days after each signal
- **Not curve-fitted:** the rule's settings are fixed in code, not tuned per stock.
- **No look-ahead:** a test checks that the view on a past day does not change when later days are added.

Two limits:
- It is still history, not a forecast.
- The historical test uses the stock's own signals only; today's view also counts the market signal.

## Risk

- Annual volatility
- Maximum drawdown in the last year
- A technical stop at 2×ATR(14) below the price
- Position size, if you enter an account size and a risk percentage: the number of shares so that a stop-out loses only that percentage

## Verification

| Check | Result |
|---|---|
| `tests/markets.test.js` (6 tests) | Indicators on known inputs; a recorded uptrend gives "buy zone" with reasons, backtest, stop and size, and a downtrend gives "avoid"; no look-ahead; Stooq fallback; honest errors for unknown symbols; voice commands; watchlist alert on a change; portfolio P/L; no trading tool and no purchase executed |
| `tests/e2e/ui.e2e.mjs` | The screen in a real browser: view, every signal, chart, test, position size, watchlist, portfolio, no trade buttons |
| Live prices | Not tested from this environment: adding the price sites to its network was declined. On your computer the sources are called directly. |
