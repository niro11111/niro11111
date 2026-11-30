// Morning briefing: every connected source in one speakable summary; a failing source is left out
// (and listed), never invented; the automatic briefing goes out once a day at the chosen time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { ModelRouter } from '../server/core/router.js';
import { DemoHomeAdapter } from '../server/home/smarthome.js';
import { morningBriefing, maybeSendBriefing, setBriefingSettings, greeting } from '../server/brain/morning.js';

function fakeFetch() {
  const json = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b), json: async () => b });
  return async (url) => {
    const u = new URL(url);
    if (u.hostname === 'api.open-meteo.com') return json({ current: { temperature_2m: 21.4, weather_code: 1, wind_speed_10m: 12, relative_humidity_2m: 60 }, daily: { temperature_2m_max: [24], temperature_2m_min: [15] } });
    if (u.pathname === '/converter') return json({ hebrew: 'כ״ט בְּכִסְלֵו תשפ״ז', hy: 5787, hm: 'Kislev', hd: 29, events: [] });
    if (u.pathname === '/hebcal') return json({ items: [{ category: 'holiday', title: 'Chanukah: 6 Candles', hebrew: 'חנוכה: ו׳ נרות', date: '2026-12-09' }] });
    if (u.pathname === '/shabbat') return json({ items: [{ category: 'candles', title: 'x', date: '2026-12-04T16:13:00+02:00' }, { category: 'havdalah', title: 'y', date: '2026-12-05T17:15:00+02:00' }] });
    if (u.hostname === 'api.frankfurter.dev') return json({ date: '2026-11-27', rates: { ILS: 3.3511 } });
    if (u.hostname === 'www.ynet.co.il') return { ok: true, status: 200, text: async () => '<rss><item><title>כותרת ראשית</title></item><item><title>כותרת שנייה</title></item></rss>' };
    throw new TypeError('fetch failed'); // BBC and anything else: unreachable
  };
}
const mk = () => createApp({ file: null, router: new ModelRouter(), home: new DemoHomeAdapter(), fetch: fakeFetch() });

test('briefing pulls weather, Hebrew date, calendar, tasks, rate, holidays, watchlist and news; skipped sources are listed', async () => {
  const s = await mk();
  const now = new Date(2026, 11, 3, 7, 30); // Thursday morning → Shabbat times included
  const day = '2026-12-03';
  s.store.insert('events', { title: 'פגישה עם רו״ח', start: `${day}T09:00:00.000Z`, end: `${day}T10:00:00.000Z`, source: 'ical' });
  s.productivity.createTask({ title: 'לחדש דרכון', due: `${day}T12:00:00.000Z` });
  s.store.insert('market_watch', { symbol: 'NVDA', lastAction: 'buy' });
  const b = await morningBriefing(s, { lang: 'he', now });
  for (const re of [/בוקר טוב/, /כ״ט בְּכִסְלֵו/, /21 מעלות/, /פגישה עם רו״ח/, /לחדש דרכון/, /3\.351/, /חנוכה/, /כניסת שבת ביום שישי ב-16:13/, /באזור קנייה NVDA/, /כותרת ראשית/]) assert.match(b.text, re);
  assert.ok(!b.skipped.some((x) => ['weather', 'fx', 'news', 'hebrew'].includes(x.key)), JSON.stringify(b.skipped));
  const t = await s.core.handle('בוקר טוב ג׳ארוויס', { householdId: s.householdId, conversationId: 't' });
  assert.equal(t.state, 'COMPLETED'); assert.match(t.response, /תדריך ליום/); assert.match(t.response, /מזג האוויר/);
});

test('a source that fails is left out, not invented', async () => {
  const s = await createApp({ file: null, router: new ModelRouter(), home: new DemoHomeAdapter(), fetch: async () => { throw new TypeError('fetch failed'); } });
  const b = await morningBriefing(s, { lang: 'en', now: new Date(2026, 11, 1, 8, 0) });
  assert.match(b.text, /Good morning/);
  assert.doesNotMatch(b.text, /Weather|USD\/ILS|Headlines/);
  assert.ok(['weather', 'fx', 'news'].every((k) => b.skipped.some((x) => x.key === k)));
  assert.equal(greeting('he', new Date(2026, 0, 1, 20)), 'ערב טוב');
});

test('automatic briefing: once a day, at or after the chosen time, as a notification', async () => {
  const s = await mk();
  assert.equal(await maybeSendBriefing(s, new Date(2026, 11, 1, 8, 0)), null, 'off by default');
  assert.throws(() => setBriefingSettings(s, { time: '7am' }), /HH:MM/);
  setBriefingSettings(s, { enabled: true, time: '07:30' });
  assert.equal(await maybeSendBriefing(s, new Date(2026, 11, 1, 7, 10)), null, 'not before the time');
  const n = await maybeSendBriefing(s, new Date(2026, 11, 1, 7, 31));
  assert.match(n.title, /תדריך הבוקר/); assert.match(n.body, /בוקר טוב/);
  assert.equal(await maybeSendBriefing(s, new Date(2026, 11, 1, 9, 0)), null, 'once a day');
  assert.ok(await maybeSendBriefing(s, new Date(2026, 11, 2, 7, 45)), 'next day again');
});
