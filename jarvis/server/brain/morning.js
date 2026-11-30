// Morning briefing: one short, speakable summary of the day from every connected source, pulled
// in parallel with a time limit each. A source that fails is left out (and listed in data.skipped),
// never invented. Also sent automatically at a chosen time (notifications → Telegram / phone push).

const within = (p, ms = 8000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const hm = (iso) => String(iso).slice(11, 16);

export function greeting(lang, d = new Date()) {
  const h = d.getHours(); const he = lang === 'he';
  if (h < 5) return he ? 'לילה טוב' : 'Good night';
  if (h < 12) return he ? 'בוקר טוב' : 'Good morning';
  if (h < 17) return he ? 'צהריים טובים' : 'Good afternoon';
  return he ? 'ערב טוב' : 'Good evening';
}

export async function morningBriefing(s, { lang = 'he', now = new Date() } = {}) {
  const he = lang === 'he'; const I = s.integrations; const today = now.toISOString().slice(0, 10);
  const name = s.personality?.get?.()?.userName || '';
  const parts = {}; const skipped = [];
  const get = async (key, fn) => { try { parts[key] = await within(fn()); } catch (e) { skipped.push({ key, reason: e.message }); } };
  const dow = now.getDay(); // 4 Thu, 5 Fri, 6 Sat
  await Promise.all([
    get('hebrew', () => I.hebrewDate({ date: now })),
    get('weather', async () => { const w = await s.weather.current(); if (!w.available) throw new Error(w.reason); return w; }),
    get('fx', () => I.fxRate({ from: 'USD', to: 'ILS' })),
    get('news', () => I.headlines({ limit: 3 })),
    dow >= 4 && dow <= 5 ? get('shabbat', () => I.shabbat({ lang })) : null,
    get('holidays', async () => (await I.holidays({ days: 7, lang })).items),
  ].filter(Boolean));
  const ctx = { householdId: s.householdId, actor: 'briefing' };
  const events = s.productivity.eventsOn(today).sort((a, b) => a.start.localeCompare(b.start));
  const tasks = s.productivity.listTasks();
  const overdue = tasks.filter((t) => t.due && t.due.slice(0, 10) < today);
  const dueToday = tasks.filter((t) => t.due && t.due.slice(0, 10) === today);
  const reminders = s.store.all('reminders', (r) => !r.fired && r.at.slice(0, 10) === today);
  let bills = []; try { bills = s.wealth.upcomingBills(ctx, 3); } catch { /* no wealth data */ }
  const watch = s.markets?.watchlist?.() ?? [];
  const watchBuy = watch.filter((w) => w.lastAction === 'buy').map((w) => w.symbol);
  const watchAvoid = watch.filter((w) => w.lastAction === 'avoid').map((w) => w.symbol);

  const L = [];
  L.push(`${greeting(lang, now)}${name ? ` ${name}` : ''}! ${he ? 'היום' : 'Today is'} ${now.toLocaleDateString(he ? 'he-IL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}${parts.hebrew ? `, ${parts.hebrew.hebrew}` : ''}.`);
  if (parts.weather) { const w = parts.weather; L.push(he ? `מזג האוויר ב${w.location}: ${w.temperature} מעלות, ${w.textHe}, בין ${w.min} ל-${w.max}.` : `Weather in ${w.location}: ${w.temperature}°, ${w.text}, ${w.min}–${w.max}°.`); }
  L.push(events.length ? `${he ? 'ביומן' : 'Calendar'}: ${events.slice(0, 5).map((e) => `${e.allDay ? '' : `${hm(e.start)} `}${e.title}`).join(', ')}${events.length > 5 ? (he ? ` ועוד ${events.length - 5}` : ` and ${events.length - 5} more`) : ''}.` : (he ? 'אין אירועים ביומן היום.' : 'Nothing on the calendar today.'));
  if (dueToday.length || overdue.length) L.push(he ? `משימות: ${dueToday.length} להיום${overdue.length ? `, ${overdue.length} באיחור (${overdue[0].title})` : ''}.` : `Tasks: ${dueToday.length} due today${overdue.length ? `, ${overdue.length} overdue (${overdue[0].title})` : ''}.`);
  if (reminders.length) L.push(`${he ? 'תזכורות' : 'Reminders'}: ${reminders.map((r) => `${hm(r.at)} ${r.text}`).join(', ')}.`);
  if (bills.length) L.push(`${he ? 'חשבונות קרובים' : 'Bills due'}: ${bills.slice(0, 3).map((b) => `${b.name}${b.overdue ? (he ? ' (באיחור)' : ' (overdue)') : ''}`).join(', ')}.`);
  if (parts.shabbat?.candles) L.push(he ? `כניסת שבת ביום שישי ב-${hm(parts.shabbat.candles.date)}${parts.shabbat.parasha ? `, ${parts.shabbat.parasha.hebrew ?? parts.shabbat.parasha.title}` : ''}.` : `Shabbat candle lighting Friday at ${hm(parts.shabbat.candles.date)}.`);
  if (parts.holidays?.length) L.push(`${he ? 'השבוע' : 'This week'}: ${[...new Set(parts.holidays.map((h) => String(he && h.hebrew ? h.hebrew : h.title).split(':')[0]))].slice(0, 2).join(', ')}.`);
  if (parts.fx) L.push(he ? `הדולר: ${parts.fx.rate.toFixed(3)} שקל.` : `USD/ILS ${parts.fx.rate.toFixed(3)}.`);
  if (watch.length) L.push(he ? `רשימת המעקב: ${watchBuy.length ? `באזור קנייה ${watchBuy.join(', ')}` : 'אין מניה באזור קנייה'}${watchAvoid.length ? `; להימנע: ${watchAvoid.join(', ')}` : ''}.` : `Watchlist: ${watchBuy.length ? `buy zone ${watchBuy.join(', ')}` : 'nothing in the buy zone'}${watchAvoid.length ? `; avoid: ${watchAvoid.join(', ')}` : ''}.`);
  if (parts.news?.items?.length) L.push(`${he ? 'בחדשות' : 'Headlines'}: ${parts.news.items.slice(0, 3).map((i) => i.title).join(' · ')}.`);
  const focus = overdue[0]?.title ?? dueToday[0]?.title ?? events[0]?.title ?? null;
  if (focus) L.push(he ? `כדאי להתחיל מ: ${focus}.` : `Start with: ${focus}.`);
  return { text: L.join('\n'), data: { date: today, events, dueToday, overdue, reminders, bills, watch: { buy: watchBuy, avoid: watchAvoid }, ...parts }, skipped };
}

/** Settings for the automatic briefing. */
export const briefingSettings = (s) => ({ enabled: false, time: '07:30', ...s.store.getMeta('morning_briefing', {}) });
export function setBriefingSettings(s, b = {}) {
  const cur = briefingSettings(s);
  if ('time' in b && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time))) throw Object.assign(new Error('time as HH:MM'), { status: 400 });
  const next = { ...cur, ...('enabled' in b ? { enabled: !!b.enabled } : {}), ...('time' in b ? { time: b.time } : {}), ...('lang' in b ? { lang: b.lang === 'en' ? 'en' : 'he' } : {}) };
  s.store.setMeta('morning_briefing', next);
  return next;
}
/** Scheduler hook: sends the briefing once a day, at or after the chosen local time. */
export async function maybeSendBriefing(s, now = new Date()) {
  const st = briefingSettings(s);
  if (!st.enabled) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (st.lastSent === today || hhmm < st.time) return null;
  s.store.setMeta('morning_briefing', { ...st, lastSent: today });
  const b = await morningBriefing(s, { lang: st.lang ?? 'he', now });
  return s.notifications.send({ title: (st.lang ?? 'he') === 'he' ? '☀ תדריך הבוקר' : '☀ Morning briefing', body: b.text, priority: 'high', event: 'briefing' });
}
