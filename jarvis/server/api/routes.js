// The JARVIS HTTP API as a transport-independent router. The Node server (server/index.js)
// and the in-browser runtime (web/runtime) both call handle(); the routes are identical.
import { checkToken } from '../security/auth.js';
import { AGENTS } from '../agents/registry.js';
import { MEMORY_TYPES, PROVENANCE } from '../memory/memory.js';
import { scan } from '../proactive/engine.js';
import { FORBIDDEN_FINANCIAL_ACTIONS } from '../wealth/service.js';
import { applyOps, CAPABILITIES } from '../devices/devices.js';
import { systemMap } from '../system/engines.js';
import { workflowFromText } from '../automation/nl.js';
import { AUTONOMY } from '../security/policy.js';
import { detectLang } from '../lib/i18n.js';
import { evaluate } from '../tools/utility.js';
import { processInput } from '../brain/multimodal.js';
import { brainEvents, EVENT_TYPES } from '../brain/events.js';
import { failureStats } from '../brain/failures.js';
import { coverageReport } from '../brain/coverage.js';

export function createApi(s, token, opts = {}) {
  const routes = [];
  const r = (method, pattern, fn, scope = '*') => routes.push({ method, scope, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });
  const ctx = (req) => ({ actor: req.actor, householdId: req.householdId, month: req.query.get('month') ?? undefined });
  const rate = new Map();

  r('GET', '/api/health', () => ({ ok: true, name: 'J.A.R.V.I.S', version: '0.1.0' }));
  r('GET', '/api/status', () => ({
    providers: s.router.status(), route: { voice: s.router.route({ latency: 'realtime' }), deep: s.router.route({ complexity: 'high' }) },
    home: s.home.kind, bridge: { connected: !!s.bridge.connected(), info: s.bridge.info },
    pendingApprovals: s.store.all('approvals', (a) => a.status === 'pending').length,
    demoData: s.store.all('transactions', (t) => t.demo).length > 0,
  }));

  // --- JARVIS CORE ---
  r('POST', '/api/command', (req) => s.core.handle(String(req.body.text ?? '').slice(0, 20000), { conversationId: req.body.conversationId ?? (req.device ? `dev:${req.device.id}` : undefined), channel: req.body.channel ?? 'text', householdId: req.householdId, deviceId: req.device?.id ?? null }), 'command');
  r('GET', '/api/tasks/exec', () => s.store.all('tasks_exec').slice(-50).reverse().map(({ plan, ...t }) => ({ ...t, steps: plan?.steps.map((x) => ({ n: x.n, tool: x.tool, agent: x.agent, status: x.status, verified: x.verified })) })));
  r('GET', '/api/tasks/exec/:id', (req, p) => s.store.get('tasks_exec', p.id));
  r('POST', '/api/tasks/exec/:id/cancel', (req, p) => s.core.cancel(p.id));
  r('GET', '/api/approvals', () => s.store.all('approvals', (a) => a.status === 'pending'), 'approvals');
  r('POST', '/api/approvals/:id', (req, p) => s.core.decide(p.id, req.body.decision === 'approve' ? 'approve' : 'reject', req.actor), 'approvals');
  r('GET', '/api/agents', () => AGENTS.map((a) => {
    const mine = s.store.all('tasks_exec', (t) => t.plan?.agents.includes(a.id));
    return { ...a, activeTasks: mine.filter((t) => ['EXECUTING', 'AWAITING_APPROVAL', 'VERIFYING'].includes(t.state)).length,
      completed: mine.filter((t) => t.state === 'COMPLETED').length, failed: mine.filter((t) => t.state === 'FAILED').length,
      lastRun: mine.at(-1) ? { at: mine.at(-1).createdAt, state: mine.at(-1).state, objective: mine.at(-1).objective } : null };
  }));
  r('GET', '/api/autonomy', () => ({ level: s.policy.autonomy(), levels: AUTONOMY }));
  r('PUT', '/api/autonomy', (req) => { const l = s.policy.setAutonomy(req.body.level); s.audit.log(req.actor, 'policy.autonomy', { level: l }); return { level: l, levels: AUTONOMY }; });
  r('GET', '/api/settings/personality', () => s.personality.get());
  r('PUT', '/api/settings/personality', (req) => { const p = s.personality.set(req.body); s.audit.log(req.actor, 'settings.personality', { fields: Object.keys(req.body) }); return p; });

  // --- system map, metrics, developer console ---
  r('GET', '/api/system/map', () => systemMap(s));
  r('GET', '/api/system/metrics', () => s.metrics.system());
  r('GET', '/api/console', () => ({ ...s.metrics.console(), providers: s.router.status(), autonomy: s.policy.autonomy(),
    automationRuns: s.automations.runs().slice(0, 20).map(({ vars, ...x }) => x),
    devices: s.devices.list().map((d) => ({ id: d.id, name: d.name, kind: d.kind, revoked: d.revoked, lastSeenAt: d.lastSeenAt })),
    securityEvents: s.audit.list(500).filter((a) => a.outcome !== 'ok' || /^(approval|policy|device|privacy|permission)/.test(a.action)).slice(0, 40).map(({ detail, ...a }) => ({ ...a, detail: { tool: detail?.tool, id: detail?.id ?? detail?.approvalId } })),
    bridge: { connected: !!s.bridge.connected(), info: s.bridge.info } }));

  // --- devices & sync ---
  r('GET', '/api/devices', () => s.devices.list());
  r('GET', '/api/devices/capabilities', () => CAPABILITIES);
  r('POST', '/api/devices', (req) => s.devices.register(req.body));
  r('DELETE', '/api/devices/:id', (req, p) => ({ revoked: s.devices.revoke(p.id) }));
  r('POST', '/api/devices/push-token', (req) => {
    if (!req.device) throw Object.assign(new Error('call this with a device token'), { status: 400 });
    if (!/^ExponentPushToken\[[\w-]+\]$/.test(req.body.pushToken ?? '')) throw Object.assign(new Error('invalid Expo push token'), { status: 400 });
    s.store.update('devices', req.device.id, { pushToken: req.body.pushToken });
    const prefs = s.notifications.prefs();
    if (!prefs.channels.includes('push')) s.notifications.setPrefs({ channels: [...prefs.channels, 'push'] });
    return { ok: true };
  }, 'sync');
  r('GET', '/api/sync', (req) => s.devices.pull(req.device, req.query.get('since')), 'sync');
  r('POST', '/api/sync/push', (req) => applyOps(s, req.device ?? { id: 'master', kind: 'web' }, req.body.ops), 'sync');

  // --- watch (minimal payloads) ---
  r('GET', '/api/watch/glance', async (req) => {
    const lang = req.query.get('lang') === 'en' ? 'en' : 'he';
    const next = s.productivity.listEvents({ from: new Date().toISOString() })[0];
    const ap = s.store.all('approvals', (a) => a.status === 'pending');
    const pv = s.privacy.get();
    return { lang, status: ap.length ? 'approval' : 'idle', time: new Date().toISOString(),
      nextEvent: next ? { title: next.title, start: next.start } : null,
      tasks: s.productivity.listTasks().slice(0, 3).map((t) => ({ id: t.id, title: t.title })),
      approvals: ap.slice(0, 3).map((a) => ({ id: a.id, summary: a.summary, risk: a.risk })),
      unread: s.notifications.list({ unread: true }).length,
      bills: pv.financialAlertsOnWatch ? s.wealth.upcomingBills({ actor: 'watch', householdId: req.householdId }, 3).map((b) => ({ name: b.name, overdue: b.overdue })) : [],
      weather: await s.weather.current().then((w) => (w.available ? { t: w.temperature, text: lang === 'he' ? w.textHe : w.text } : null)) };
  }, 'watch');
  r('POST', '/api/watch/action', async (req) => {
    const b = req.body; const dev = req.device ?? { id: 'master', kind: 'watchos' };
    const op = (type, payload) => applyOps(s, dev, [{ opId: b.opId ?? `w_${Date.now()}_${Math.random()}`, type, payload, clientTime: b.clientTime }]).then((x) => x.results[0]);
    switch (b.action) {
      case 'add_reminder': return op('reminder.create', { text: b.text, at: b.at ?? new Date(Date.now() + 36e5).toISOString() });
      case 'add_task': return op('task.create', { title: b.text });
      case 'complete_task': return op('task.complete', { id: b.id });
      case 'shopping_add': return op('shopping.add', { item: b.text });
      case 'timer': { const m = Number(b.minutes); if (!(m > 0 && m <= 1440)) throw Object.assign(new Error('minutes 1-1440'), { status: 400 });
        return op('reminder.create', { text: b.text || `Timer ${m} min`, at: new Date(Date.now() + m * 6e4).toISOString() }); }
      case 'voice_note': return { status: 'applied', id: s.store.insert('voice_notes', { text: String(b.text).slice(0, 4000), device: dev.id }).id };
      case 'ask': return op('command', { text: b.text });
      case 'run_automation': { const wf = s.store.get('workflows', b.id); if (!wf?.enabled) throw Object.assign(new Error('workflow not found or disabled'), { status: 404 }); const run = await s.automations.run(wf.id, { from: 'watch' }); return { status: run.status, runId: run.id }; }
      case 'find_phone': {
        const phones = s.store.all('devices', (d) => ['ios', 'android'].includes(d.kind) && !d.revoked);
        if (!phones.length) return { status: 'unavailable', reason: 'no phone with the JARVIS app is registered' };
        await s.notifications.send({ title: 'Find my phone', body: `requested from ${dev.name ?? 'watch'}`, priority: 'critical', event: 'find_phone' });
        return { status: 'sent', note: 'The phone app plays an alert when it receives this critical notification.' };
      }
      default: throw Object.assign(new Error('unknown action'), { status: 400 });
    }
  }, 'watch');

  // --- health & wellness (consent-gated) ---
  r('POST', '/api/wellness/ingest', (req) => s.health.ingest(req.body.days, req.device?.kind ?? 'manual'), 'health');
  r('GET', '/api/wellness/summary', () => s.health.summary(), 'health');
  r('DELETE', '/api/wellness', () => ({ deleted: s.health.deleteAll() }));

  // --- privacy center ---
  r('GET', '/api/privacy', () => ({ settings: s.privacy.get(), inventory: s.privacy.inventory(), agents: AGENTS.map((a) => ({ id: a.id, name: a.name, dataScopes: a.dataScopes })) }));
  r('PUT', '/api/privacy', (req) => s.privacy.set(req.body));
  r('GET', '/api/privacy/export', () => s.privacy.exportAll());
  r('DELETE', '/api/privacy/voice', () => ({ deleted: s.privacy.deleteVoice() }));
  r('DELETE', '/api/privacy/domain/:domain', (req, p) => ({ deleted: s.memory.deleteDomain(p.domain) }));
  r('GET', '/api/voice/transcripts', () => s.store.all('voice_transcripts').slice(-100).reverse());

  // --- context ---
  r('GET', '/api/context/weather', () => s.weather.current());
  r('PUT', '/api/context/location', (req) => s.weather.setLocation(req.body));
  r('POST', '/api/presence', (req) => {
    const ev = { arrived_home: 'presence.arrived_home', left_home: 'presence.left_home' }[req.body.state];
    if (!ev) throw Object.assign(new Error('state must be arrived_home|left_home'), { status: 400 });
    return s.automations.emit(ev, { at: new Date().toISOString(), device: req.device?.id ?? null });
  }, 'command');

  // --- multimodal input ---
  r('POST', '/api/input', (req) => processInput(s, req.body, { actor: req.actor, householdId: req.householdId, device: req.device?.id ?? null }));

  // --- Family Wealth OS record keeping (the household's own books; nothing moves money) ---
  const minor = (v, field) => { const n = Math.round(Number(v) * 100); if (!Number.isFinite(n)) throw Object.assign(new Error(`${field} must be a number`), { status: 400 }); return n; };
  r('POST', '/api/wealth/transactions', (req) => s.wealth.record(ctx(req), { amount: req.body.kind === 'income' ? Math.abs(minor(req.body.amount, 'amount')) : -Math.abs(minor(req.body.amount, 'amount')), description: req.body.description, category: req.body.category, date: req.body.date }));
  r('DELETE', '/api/wealth/transactions/:id', (req, p) => ({ deleted: s.wealth.removeTransaction(ctx(req), p.id) }));
  r('POST', '/api/wealth/bills', (req) => s.wealth.addBill(ctx(req), { name: req.body.name, amount: minor(req.body.amount, 'amount'), dueDate: req.body.dueDate }));
  r('POST', '/api/wealth/bills/:id/paid', (req, p) => s.wealth.markBillPaid(ctx(req), p.id));
  r('POST', '/api/wealth/goals', (req) => s.wealth.addGoal(ctx(req), { name: req.body.name, target: minor(req.body.target, 'target'), saved: req.body.saved ? minor(req.body.saved, 'saved') : 0, deadline: req.body.deadline || null }));
  r('POST', '/api/wealth/goals/:id/contribute', (req, p) => s.wealth.contribute(ctx(req), p.id, minor(req.body.amount, 'amount')));
  r('PUT', '/api/wealth/budgets', (req) => s.wealth.setBudget(ctx(req), { category: req.body.category, limit: minor(req.body.limit, 'limit') }));
  r('POST', '/api/wealth/assets', (req) => s.wealth.addAsset(ctx(req), { name: req.body.name, type: req.body.type, value: minor(req.body.value, 'value') }));
  r('DELETE', '/api/wealth/demo', (req) => ({ removed: s.wealth.clearDemo(ctx(req)) }));

  // --- AI engines & studio ---
  const lang = (req) => (req.body.lang === 'en' || req.body.lang === 'he' ? req.body.lang : detectLang(JSON.stringify(req.body)));
  r('GET', '/api/ai/engines', () => ({ engines: s.ai.list(), ...s.ai.available() }));
  r('POST', '/api/ai/generate', (req) => s.ai.generate({ kind: req.body.kind, prompt: req.body.prompt, title: req.body.title, lang: lang(req) }));
  r('GET', '/api/ai/generated', () => s.store.all('generated').slice().reverse().map(({ content, ...g }) => ({ ...g, size: content.length })));
  r('GET', '/api/ai/generated/:id', (req, p) => s.store.get('generated', p.id));
  r('DELETE', '/api/ai/generated/:id', (req, p) => ({ deleted: s.store.remove('generated', p.id) }));
  r('POST', '/api/ai/generated/:id/to-calendar', (req, p) => {
    const g = s.store.get('generated', p.id);
    if (!g?.events?.length) throw Object.assign(new Error('no events in this file'), { status: 400 });
    return { added: g.events.filter((e) => e.title && !Number.isNaN(Date.parse(e.start))).map((e) => s.productivity.createEvent({ title: e.title, start: new Date(e.start).toISOString(), end: e.end ? new Date(e.end).toISOString() : null, location: e.location ?? null })).length };
  });
  r('POST', '/api/ai/apps', (req) => s.ai.buildApp({ prompt: req.body.prompt, lang: lang(req) }));
  r('GET', '/api/ai/apps', () => s.store.all('apps').slice().reverse().map(({ html, ...a }) => ({ ...a, size: html.length })));
  r('GET', '/api/ai/apps/:id', (req, p) => s.store.get('apps', p.id));
  r('DELETE', '/api/ai/apps/:id', (req, p) => ({ deleted: s.store.remove('apps', p.id) }));
  r('POST', '/api/ai/council', (req) => s.ai.council({ question: req.body.question, lang: lang(req) }));
  r('GET', '/api/ai/councils', () => s.store.all('councils').slice(-20).reverse());
  r('POST', '/api/ai/plan', (req) => s.ai.planRun({ goal: req.body.goal, lang: lang(req), execute: req.body.execute !== false, ctx: ctx(req) }));
  r('GET', '/api/ai/plans', () => s.store.all('plans').slice(-20).reverse());
  r('GET', '/api/ai/agents', () => s.store.all('custom_agents'));
  r('POST', '/api/ai/agents', (req) => (req.body.description && !req.body.instructions ? s.ai.designAgent({ description: req.body.description, lang: lang(req) }) : s.ai.createAgent(req.body)));
  r('DELETE', '/api/ai/agents/:id', (req, p) => ({ deleted: s.store.remove('custom_agents', p.id) }));

  // --- brain: learning, feedback, watchers, decisions ---
  r('GET', '/api/brain', () => {
    const tasks = s.store.all('tasks_exec').slice(-200);
    const fin = tasks.filter((x) => ['COMPLETED', 'FAILED'].includes(x.state));
    const toolUse = {};
    for (const x of tasks) for (const tl of x.plan?.tools ?? []) toolUse[tl] = (toolUse[tl] ?? 0) + 1;
    return {
      pipeline: ['intent', 'context', 'plan', 'permissions', 'approval', 'execute', 'verify', 'learn'],
      tasks: tasks.length, successPct: fin.length ? Math.round((fin.filter((x) => x.state === 'COMPLETED').length * 100) / fin.length) : null,
      avgMs: fin.length ? Math.round(fin.reduce((a, x) => a + (x.durationMs ?? 0), 0) / fin.length) : null,
      topTools: Object.entries(toolUse).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tool, n]) => ({ tool, n })),
      learning: { ...s.learning.stats(), queue: s.learning.queue(), enabled: s.learning.enabled() },
      watchers: s.watchers.list(), decisions: s.store.all('decisions').slice(-5).reverse(), engines: s.ai.list(),
    };
  });
  r('POST', '/api/brain/feedback', (req) => s.learning.feedback(req.body));
  r('POST', '/api/brain/learn/:id/approve', (req, p) => s.learning.approve(p.id));
  r('DELETE', '/api/brain/learn/:id', (req, p) => ({ deleted: s.learning.reject(p.id) }));
  r('POST', '/api/brain/suggestions/:id/apply', (req, p) => s.learning.applySuggestion(p.id));
  r('GET', '/api/brain/watchers', () => s.watchers.list());
  r('POST', '/api/brain/watchers', (req) => (req.body.text ? s.watchers.fromText(req.body.text, lang(req)) : s.watchers.create(req.body)));
  r('PATCH', '/api/brain/watchers/:id', (req, p) => s.store.update('watchers', p.id, { enabled: !!req.body.enabled }));
  r('DELETE', '/api/brain/watchers/:id', (req, p) => ({ deleted: s.store.remove('watchers', p.id) }));
  r('POST', '/api/brain/watchers/check', async () => ({ fired: await s.watchers.tick() }));
  r('GET', '/api/brain/metrics', async () => Object.fromEntries(await Promise.all(Object.entries((await import('../brain/watchers.js')).METRICS).map(async ([k, v]) => [k, { desc: v.desc, params: v.params }]))));
  r('POST', '/api/ai/decide', (req) => s.ai.decide({ question: req.body.question, lang: lang(req) }));
  r('GET', '/api/wealth/goal-odds', async (req) => (await s.tools['wealth.goal_odds'].run({}, { ...ctx(req), lang: 'en' })).data);

  // --- JARVIS BRAIN API v1 (versioned contract) ---
  const V = '/api/v1/brain';
  r('POST', `${V}/requests`, (req) => s.core.handle(String(req.body.text ?? '').slice(0, 20000), { conversationId: req.body.conversationId, channel: req.body.channel ?? 'text', householdId: req.householdId, deviceId: req.device?.id ?? null }), 'command');
  r('GET', `${V}/requests/:id`, (req, p) => s.store.get('tasks_exec', p.id));
  r('POST', `${V}/missions`, async (req) => (req.body.tasks ? s.missions.run(s.missions.create(req.body, { ...ctx(req), lang: lang(req) }).id) : s.missions.startFromGoal(String(req.body.goal ?? ''), { ...ctx(req), lang: lang(req) })));
  r('GET', `${V}/missions`, () => s.missions.list().slice(0, 50));
  r('GET', `${V}/missions/:id`, (req, p) => s.missions.get(p.id));
  r('POST', `${V}/missions/:id/pause`, (req, p) => s.missions.pause(p.id));
  r('POST', `${V}/missions/:id/resume`, (req, p) => s.missions.resume(p.id));
  r('POST', `${V}/missions/:id/cancel`, (req, p) => s.missions.cancel(p.id));
  r('POST', `${V}/approvals/:id/approve`, (req, p) => s.core.decide(p.id, 'approve', req.actor), 'approvals');
  r('POST', `${V}/approvals/:id/reject`, (req, p) => s.core.decide(p.id, 'reject', req.actor), 'approvals');
  r('GET', `${V}/capabilities`, (req) => (req.query.get('q') ? s.capabilities.search(req.query.get('q'), 10) : s.capabilities.list()));
  r('POST', `${V}/capabilities`, (req) => s.capabilities.register(req.body));
  r('GET', `${V}/capabilities/registrations`, () => s.store.all('capability_registrations').slice().reverse());
  r('POST', `${V}/capabilities/registrations/:id/approve`, (req, p) => s.capabilities.approve(p.id));
  r('DELETE', `${V}/capabilities/:id`, (req, p) => ({ disabled: s.capabilities.disable(p.id) }));
  r('POST', `${V}/agents`, (req) => (req.body.description && !req.body.instructions ? s.ai.designAgent({ description: req.body.description, lang: lang(req) }) : s.ai.createAgent(req.body)));
  r('GET', `${V}/agents`, () => [...AGENTS.map((a) => ({ ...a, kind: 'built-in' })), ...s.store.all('custom_agents').map((a) => ({ ...a, kind: 'custom' }))]);
  r('GET', `${V}/memory`, (req) => (req.query.get('q') ? s.memory.search(req.query.get('q'), { k: 20 }) : s.memory.list()));
  r('PATCH', `${V}/memory/:id`, (req, p) => s.memory.correct(p.id, req.body));
  r('GET', `${V}/executions`, (req) => s.store.all('tool_executions', (x) => !req.query.get('missionId') || x.missionId === req.query.get('missionId')).slice(-100).reverse());
  r('GET', `${V}/evidence/:taskId`, (req, p) => ({ task: s.store.get('tasks_exec', p.taskId), executions: s.store.all('tool_executions', (x) => x.taskId === p.taskId), failures: s.store.all('failures', (x) => x.taskId === p.taskId) }));
  r('POST', `${V}/evaluations`, async () => (await import('../brain/evaluation.js')).runEvaluation(s.store));
  r('GET', `${V}/evaluations`, () => s.store.all('evaluations').slice(-10).reverse().map(({ results, ...e }) => e));
  r('GET', `${V}/evaluations/:id`, (req, p) => s.store.get('evaluations', p.id));
  r('GET', `${V}/coverage`, () => coverageReport());
  r('GET', `${V}/failures`, () => failureStats(s.store));
  r('GET', `${V}/events`, (req) => ({ contract: { version: 1, types: EVENT_TYPES }, events: brainEvents(s.store, Number(req.query.get('n') ?? 100)) }));
  r('GET', `${V}/gateway`, () => s.router.gateway());
  r('PUT', `${V}/gateway/preferences`, (req) => { const p = s.router.setPreferences(req.body); s.store.setMeta('modelPrefs', p); s.audit.log(req.actor, 'models.preferences', p); return p; });
  r('POST', `${V}/analyze`, async (req) => {
    const { parse } = await import('../core/intent.js'); const { analyzeRequest } = await import('../brain/analyze.js');
    return analyzeRequest(String(req.body.text ?? ''), parse(String(req.body.text ?? ''), {}), s.tools);
  });

  // --- dedicated database (SQLite in server mode; browser storage in the web app) ---
  const noDb = () => ({ engine: s.store.onSave ? 'browser storage (claude.ai database or localStorage)' : 'in-memory / JSON file', sql: false });
  r('GET', '/api/db/status', () => (s.db ? { ...s.db.status(), sql: true } : noDb()));
  r('GET', '/api/db/integrity', () => (s.db ? s.db.integrity() : { result: 'n/a', note: 'no SQL database in this mode' }));
  r('POST', '/api/db/backup', (req) => { if (!s.db) throw Object.assign(new Error('backups need the server database'), { status: 409 }); const b = s.db.backup(); s.audit.log(req.actor, 'db.backup', b); return b; });
  r('POST', '/api/db/query', (req) => { if (!s.db) throw Object.assign(new Error('the SQL console needs the server database'), { status: 409 }); const out = s.db.query(req.body.sql, { limit: req.body.limit }); s.audit.log(req.actor, 'db.query', { rows: out.count }); return out; });

  // --- Digital World Engine ---
  const DW = '/api/worlds';
  const dwOwner = (req) => { if (req.actor !== 'user') throw Object.assign(new Error('only the owner can change digital worlds'), { status: 403 }); return req.actor; };
  r('GET', DW, () => s.worlds.overview());
  r('POST', DW, async (req) => { dwOwner(req); const w = await s.worlds.createSmart({ text: req.body.text, lang: req.body.lang, ai: req.body.ai === true }, req.actor); if (req.body.run !== false && w.status !== 'needs-input') s.worlds.startPipeline(w.id, req.actor); return w; });

  // --- AI across JARVIS ---
  r('GET', '/api/ai/status', async () => { const { aiAvailable } = await import('../ai/assist.js'); const route = s.router.route({ complexity: 'medium' }); return { available: aiAvailable(s), providers: Object.keys(s.router.providers), route: { tier: route.tier, model: route.model, degraded: !!route.degraded }, features: ['chat with tools', 'copilot on every screen', 'AI world designer', 'deep thinking', 'decisions', 'research with sources', 'vision', 'generators and app builder', 'model benchmarks'] }; });
  r('GET', '/api/ai/suggested', async (req) => { const { SUGGESTED } = await import('../ai/assist.js'); const k = SUGGESTED[req.query.get('screen')] ? req.query.get('screen') : 'default'; return SUGGESTED[k][req.query.get('lang') === 'en' ? 'en' : 'he']; });
  r('POST', '/api/ai/copilot', async (req) => (await import('../ai/assist.js')).copilot(s, { screen: String(req.body.screen ?? 'command').slice(0, 30), question: req.body.question, worldId: req.body.worldId, lang: req.body.lang === 'en' ? 'en' : 'he' }));
  r('GET', `${DW}/integrations`, (req) => s.worlds.integrations({ verify: req.query.get('verify') === '1' }));
  r('GET', `${DW}/:id`, (req, p) => s.worlds.dashboard(p.id));
  r('POST', `${DW}/:id/clarify`, (req, p) => { dwOwner(req); return s.worlds.clarify(p.id, String(req.body.answer ?? ''), req.actor); });
  r('PUT', `${DW}/:id/spec`, (req, p) => { dwOwner(req); return s.worlds.updateSpec(p.id, req.body, req.actor); });
  r('POST', `${DW}/:id/architect`, (req, p) => { dwOwner(req); return s.worlds.architect(p.id); });
  r('POST', `${DW}/:id/plan`, (req, p) => { dwOwner(req); return s.worlds.plan(p.id, req.actor); });
  r('POST', `${DW}/:id/run`, async (req, p) => { dwOwner(req); if (req.body.wait) return s.worlds.runPipeline(p.id, req.actor); return s.worlds.startPipeline(p.id, req.actor); });
  r('POST', `${DW}/:id/generate`, (req, p) => { dwOwner(req); return s.worlds.generate(p.id); });
  r('POST', `${DW}/:id/build`, (req, p) => { dwOwner(req); return s.worlds.build(p.id); });
  r('POST', `${DW}/:id/test`, (req, p) => { dwOwner(req); return s.worlds.test(p.id); });
  r('POST', `${DW}/:id/verify`, (req, p) => { dwOwner(req); return s.worlds.verify(p.id); });
  r('POST', `${DW}/:id/deploy`, (req, p) => { dwOwner(req); return s.worlds.deploy(p.id, { target: req.body.target ?? 'local-preview' }, req.actor); });
  r('POST', `${DW}/:id/stop`, (req, p) => { dwOwner(req); return s.worlds.stop(p.id, req.actor); });
  r('POST', `${DW}/:id/health`, (req, p) => s.worlds.healthCheck(p.id));
  r('POST', `${DW}/:id/kill`, (req, p) => { dwOwner(req); return s.worlds.kill(p.id, req.actor, req.body.release === true); });
  r('DELETE', `${DW}/:id`, (req, p) => { dwOwner(req); return s.worlds.archive(p.id, req.actor); });
  r('GET', `${DW}/:id/files`, (req, p) => s.worlds.files(p.id, req.query.get('version') ? Number(req.query.get('version')) : undefined).map(({ content, ...f }) => f));
  r('GET', `${DW}/:id/file`, (req, p) => { const f = s.worlds.files(p.id).find((x) => x.path === req.query.get('path')); if (!f) throw Object.assign(new Error('no such file'), { status: 404 }); return f; });
  r('GET', `${DW}/:id/tests/:runId`, (req, p) => { const t = s.store.get('world_test_runs', p.runId); if (!t || t.worldId !== p.id) throw Object.assign(new Error('not found'), { status: 404 }); return t; });
  r('GET', `${DW}/:id/logs`, (req, p) => s.worldRunner?.logs(p.id, 200) ?? []);

  // --- ML layer: neural intent router, categorizer, forecasting, anomalies, clustering ---
  const M = '/api/ml';
  r('GET', `${M}/status`, () => s.ml.status());
  r('GET', `${M}/models`, (req) => s.ml.models(req.query.get('name') ?? undefined));
  r('GET', `${M}/models/:id`, (req, p) => { const { weights, support, nb, ...m } = s.ml.get(p.id); return { ...m, intact: s.ml.intact(s.ml.get(p.id)), parameters: weights ? weights.W.reduce((a, w) => a + w.length, 0) + weights.b.reduce((a, b) => a + b.length, 0) : null }; });
  r('POST', `${M}/train/intent`, (req) => s.ml.trainIntent(req.actor, { hidden: req.body.hidden, epochs: req.body.epochs }).then(({ weights, support, ...m }) => m));
  r('POST', `${M}/train/categorizer`, (req) => { const { nb, ...m } = s.ml.trainCategorizer(req.actor); return m; });
  r('POST', `${M}/models/:id/promote`, (req, p) => s.ml.promote(p.id, req.actor));
  r('POST', `${M}/models/:id/propose-routing`, (req, p) => s.learn.proposeMlRouting(p.id, { threshold: req.body.threshold ?? 0.85, margin: req.body.margin ?? 0.5 }, req.actor));
  r('POST', `${M}/predict`, (req) => s.ml.predict(String(req.body.text ?? ''), { modelId: req.body.modelId }));
  r('GET', `${M}/categories`, () => s.ml.categorySuggestions());
  r('POST', `${M}/categories/:txId/apply`, (req, p) => s.ml.applyCategory(p.txId, req.actor));
  r('GET', `${M}/forecast`, (req) => s.ml.forecast({ horizon: Number(req.query.get('horizon') ?? 3) }));
  r('GET', `${M}/anomalies`, () => s.ml.anomalies());
  r('GET', `${M}/clusters`, () => s.ml.requestClusters());

  // --- personal knowledge graph ---
  r('GET', '/api/knowledge/graph', (req) => { return s.kg.graph({ limit: Number(req.query.get('limit') ?? 150) }); });
  r('POST', '/api/knowledge/graph/rebuild', () => s.kg.rebuild());
  r('GET', '/api/knowledge/graph/about', (req) => s.kg.about(req.query.get('name')) ?? { node: null, facts: [] });
  r('GET', '/api/knowledge/graph/path', (req) => s.kg.path(req.query.get('a'), req.query.get('b')));

  // --- AUTONOMOUS LEARNING & SELF-IMPROVEMENT API v1 ---
  const L = '/api/v1/learning';
  const owner = (req) => (req.actor === 'user' ? 'user' : req.actor);
  r('GET', `${L}/dashboard`, () => s.learn.dashboard());
  r('GET', `${L}/mode`, () => s.learn.modes());
  r('PUT', `${L}/mode`, (req) => s.learn.setMode(req.body.mode, owner(req)));
  r('GET', `${L}/performance`, (req) => s.learn.performance(Object.fromEntries(['days', 'channel', 'agent', 'tool', 'from', 'to', 'device', 'model', 'kind'].map((k) => [k, req.query.get(k) ?? undefined]))));
  r('POST', `${L}/performance/snapshot`, () => s.learn.snapshot());
  r('GET', `${L}/signals`, (req) => s.learn.signals({ windowDays: Number(req.query.get('days') ?? 14) }));
  r('POST', `${L}/analyze`, (req) => s.learn.analyze({ windowDays: Number(req.body.days ?? 14), min: Math.max(2, Number(req.body.min ?? 3)) }));
  r('GET', `${L}/patterns`, () => s.learn.patterns());
  r('POST', `${L}/patterns/:id/dismiss`, (req, p) => s.learn.dismissPattern(p.id, owner(req)));
  r('GET', `${L}/proposals`, (req) => s.learn.proposals(req.query.get('status') ?? undefined));
  r('POST', `${L}/proposals`, (req) => s.learn.createProposal({ ...req.body, createdBy: owner(req), type: 'manual' }));
  r('GET', `${L}/proposals/:id`, (req, p) => s.learn.proposal(p.id));
  r('POST', `${L}/proposals/:id/experiment`, (req, p) => s.learn.experiment(p.id, owner(req)));
  r('POST', `${L}/proposals/:id/request-approval`, (req, p) => s.learn.requestApproval(p.id, owner(req)));
  r('POST', `${L}/proposals/:id/approve`, (req, p) => (req.body.deploy ? s.learn.approveAndDeploy(p.id, owner(req)) : s.learn.approve(p.id, owner(req))));
  r('POST', `${L}/proposals/:id/deploy`, (req, p) => s.learn.deploy(p.id, owner(req)));
  r('GET', `${L}/approvals`, (req) => s.learn.approvals(req.query.get('status') ?? undefined));
  r('GET', `${L}/rollbacks`, () => s.store.all('rollback_records').slice().reverse());
  r('PUT', `${L}/auto-apply`, (req) => s.learn.setAutoApply(req.body.types, owner(req)));
  r('GET', `${L}/history`, (req) => s.learn.history(Number(req.query.get('n') ?? 200)));
  r('GET', `${L}/logs/:taskId`, (req, p) => s.learn.logs(p.taskId));
  r('GET', `${L}/versions/:target/compare`, (req, p) => s.learn.versions.compare(decodeURIComponent(p.target), req.query.get('a'), req.query.get('b')));
  r('POST', `${L}/regression`, (req) => s.learn.regression(owner(req)));
  r('GET', `${L}/regression`, () => s.store.all('regression_runs').slice(-10).reverse().map(({ cases, ...x }) => x));
  r('GET', `${L}/models/intelligence`, () => s.learn.modelIntelligence());
  r('POST', `${L}/models/evaluate`, (req) => s.learn.evaluateModels({ tiers: req.body.tiers, categories: req.body.categories }));
  r('POST', `${L}/models/propose-routing`, (req) => s.learn.proposeRouting(req.body.benchmarkId, owner(req)));
  r('GET', `${L}/agents/intelligence`, () => s.learn.agentIntelligence());
  r('POST', `${L}/agents/evaluate`, () => s.learn.snapshotAgents());
  r('GET', `${L}/missions`, async () => (await import('../learn/insight.js')).evaluateMissions(s));
  r('GET', `${L}/prompts`, async () => (await import('../learn/insight.js')).promptReport(s));
  r('GET', `${L}/knowledge`, () => s.learn.knowledge());
  r('POST', `${L}/knowledge/check-links`, (req) => s.learn.checkKnowledgeLinks(owner(req)));
  r('GET', `${L}/fwos/validation`, async () => (await import('../learn/insight.js')).financeValidation(s));
  r('GET', `${L}/security`, async () => (await import('../learn/insight.js')).securityMonitor(s, s.learn));
  r('GET', `${L}/lab`, () => ({ status: s.learn.devlab.status(), branches: s.learn.devlab.list() }));
  r('POST', `${L}/lab/branches`, (req) => s.learn.devlab.create(req.body, owner(req)));
  r('GET', `${L}/lab/branches/:id`, (req, p) => s.learn.devlab.get(p.id));
  r('PATCH', `${L}/lab/branches/:id`, (req, p) => s.learn.devlab.update(p.id, req.body, owner(req)));
  r('POST', `${L}/lab/branches/:id/generate`, (req, p) => s.learn.devlab.generate(p.id, owner(req)));
  r('POST', `${L}/lab/branches/:id/verify`, (req, p) => s.learn.devlab.verify(p.id, owner(req)));
  r('POST', `${L}/lab/branches/:id/install`, (req, p) => s.learn.devlab.install(p.id, owner(req)));
  r('POST', `${L}/lab/branches/:id/uninstall`, (req, p) => s.learn.devlab.uninstall(p.id, owner(req)));
  r('GET', `${L}/lab/scans`, () => s.store.all('security_scans').slice(-30).reverse());
  r('POST', `${L}/proposals/:id/reject`, (req, p) => s.learn.reject(p.id, owner(req), req.body.reason));
  r('GET', `${L}/experiments`, () => s.learn.experiments());
  r('GET', `${L}/experiments/:id`, (req, p) => s.learn.experimentReport(p.id));
  r('GET', `${L}/deployments`, () => s.learn.deployments());
  r('POST', `${L}/deployments/:id/rollback`, (req, p) => s.learn.rollback({ deploymentId: p.id }, owner(req)));
  r('GET', `${L}/versions`, () => s.learn.versions.targets());
  r('GET', `${L}/versions/:target`, (req, p) => s.learn.versions.history(decodeURIComponent(p.target)));
  r('POST', `${L}/versions/:target/rollback`, (req, p) => s.learn.rollback({ target: decodeURIComponent(p.target), toVersion: req.body.version ?? null }, owner(req)));
  r('POST', `${L}/feedback`, (req) => s.learning.feedback(req.body));
  r('GET', `${L}/feedback`, () => s.store.all('feedback').slice(-50).reverse());
  r('GET', `${L}/profile`, () => s.learn.profile());
  r('GET', `${L}/profile/export`, () => s.learn.exportProfile());
  r('PUT', `${L}/profile/categories/:id`, (req, p) => s.learn.setCategoryEnabled(p.id, req.body.enabled !== false, owner(req)));
  r('POST', `${L}/profile/items/:id/approve`, (req, p) => s.learn.approveProfileItem(p.id, owner(req)));
  r('PATCH', `${L}/profile/items/:id`, (req, p) => s.learn.correctProfileItem(p.id, req.body.value, owner(req)));
  r('DELETE', `${L}/profile/items/:id`, (req, p) => s.learn.deleteProfileItem(p.id, owner(req)));
  r('GET', `${L}/models`, () => s.learn.modelBenchmarks());
  r('POST', `${L}/models/benchmark`, () => s.learn.modelBenchmarks({ persist: true }));
  r('GET', `${L}/agents`, () => s.learn.agentEvaluations());
  r('GET', `${L}/research`, () => s.learn.research());
  r('GET', `${L}/freshness`, () => s.learn.freshness());
  r('GET', `${L}/fwos/categorization`, () => s.learn.fwosCategorization());
  r('POST', `${L}/fwos/categorization/:id/apply`, (req, p) => s.learn.applyCategorization(decodeURIComponent(p.id), owner(req)));
  r('GET', `${L}/suggestions`, (req) => s.learn.suggestions({ all: req.query.get('all') === '1' }));
  r('POST', `${L}/suggestions/:id/:action`, (req, p) => s.learn.suggestionAction(decodeURIComponent(p.id), p.action, owner(req), { until: req.body.until }));
  r('POST', `${L}/cycle`, () => s.learn.cycle());
  r('GET', `${L}/audit`, () => s.learn.audit());

  // --- notes & habits ---
  r('GET', '/api/notes', (req) => (req.query.get('q') ? s.productivity.searchNotes(req.query.get('q')) : s.productivity.listNotes()));
  r('POST', '/api/notes', (req) => s.productivity.addNote(req.body));
  r('DELETE', '/api/notes/:id', (req, p) => ({ deleted: s.store.remove('notes', p.id) }));
  r('GET', '/api/habits', () => s.productivity.habits());
  r('POST', '/api/habits/log', (req) => s.productivity.logHabit(req.body.name));
  r('DELETE', '/api/habits/:id', (req, p) => ({ deleted: s.store.remove('habits', p.id) }));
  r('POST', '/api/calc', (req) => ({ value: evaluate(String(req.body.expression ?? '')) }));


  // --- shopping ---
  r('GET', '/api/shopping', () => s.store.all('shopping'));
  r('POST', '/api/shopping', (req) => s.store.insert('shopping', { item: String(req.body.item ?? '').slice(0, 200), done: false }));
  r('POST', '/api/shopping/:id/toggle', (req, p) => { const x = s.store.get('shopping', p.id); return x ? s.store.update('shopping', x.id, { done: !x.done }) : null; });
  r('DELETE', '/api/shopping/:id', (req, p) => ({ deleted: s.store.remove('shopping', p.id) }));
  r('GET', '/api/models/route', (req) => s.router.route(Object.fromEntries(req.query)));

  // --- memory ---
  r('GET', '/api/memory', (req) => s.memory.list({ type: req.query.get('type') ?? undefined, workspace: req.query.get('workspace') ?? undefined }));
  r('GET', '/api/memory/meta', () => ({ types: MEMORY_TYPES, provenance: PROVENANCE }));
  r('GET', '/api/memory/search', (req) => s.memory.search(req.query.get('q') ?? '', { k: 10 }));
  r('GET', '/api/memory/export', () => s.memory.export());
  r('GET', '/api/memory/review', () => s.memory.pendingReview());
  r('POST', '/api/memory', (req) => s.memory.add({ ...req.body, source: 'user' }));
  r('PATCH', '/api/memory/:id', (req, p) => s.memory.correct(p.id, req.body));
  r('DELETE', '/api/memory/:id', (req, p) => ({ deleted: s.memory.delete(p.id) }));

  // --- documents ---
  r('GET', '/api/documents', () => s.documents.list().map(({ memoryIds, ...d }) => d));
  r('POST', '/api/documents', (req) => { const { memoryIds, ...d } = s.documents.add(req.body); return d; });
  r('GET', '/api/documents/search', (req) => s.documents.search(req.query.get('q') ?? ''));
  r('DELETE', '/api/documents/:id', (req, p) => ({ deleted: s.documents.delete(p.id) }));

  // --- Family Wealth OS ---
  r('GET', '/api/wealth/overview', (req) => s.wealth.overview(ctx(req)));
  r('GET', '/api/wealth/accounts', (req) => s.wealth.accounts(ctx(req)));
  r('GET', '/api/wealth/transactions', (req) => s.wealth.transactions(ctx(req), { month: req.query.get('month') ?? undefined }));
  r('GET', '/api/wealth/budgets', (req) => s.wealth.budgets(ctx(req)));
  r('GET', '/api/wealth/goals', (req) => s.wealth.goals(ctx(req)));
  r('GET', '/api/wealth/assets', (req) => s.wealth.assets(ctx(req)));
  r('GET', '/api/wealth/liabilities', (req) => s.wealth.liabilities(ctx(req)));
  r('GET', '/api/wealth/bills', (req) => s.wealth.upcomingBills(ctx(req)));
  r('GET', '/api/wealth/series', (req) => s.wealth.series(ctx(req), Math.min(24, Number(req.query.get('months') ?? 6))));
  r('GET', '/api/wealth/insights', (req) => s.wealth.analysis(ctx(req)).recommendations);
  r('GET', '/api/wealth/reports', (req) => s.wealth.report(ctx(req)));
  r('POST', '/api/wealth/analysis', (req) => s.wealth.analysis({ ...ctx(req), month: req.body.month }));
  r('POST', '/api/wealth/recommendations', (req) => {
    const a = s.wealth.analysis({ ...ctx(req), month: req.body.month });
    return { recommendations: a.recommendations, simulation: req.body.cuts ? s.wealth.simulate(ctx(req), req.body.cuts) : null, disclaimer: a.disclaimer };
  });
  r('POST', '/api/wealth/actions', (req) => {
    if (!FORBIDDEN_FINANCIAL_ACTIONS.includes(req.body.action)) throw Object.assign(new Error('unknown action'), { status: 400 });
    return s.wealth.guardAction(ctx(req), req.body.action);
  });
  r('POST', '/api/wealth/import', (req) => {
    // Import transactions from Family Wealth OS (or a CSV converted client-side).
    const list = Array.isArray(req.body.transactions) ? req.body.transactions : [];
    const added = [];
    for (const t of list) {
      if (!t.date || !t.description || !Number.isInteger(t.amount)) throw Object.assign(new Error('each transaction needs date, description and integer amount (minor units)'), { status: 400 });
      added.push(s.store.insert('transactions', { householdId: req.householdId, date: t.date, description: String(t.description), category: t.category ?? 'uncategorized', amount: t.amount }));
    }
    s.audit.log('user', 'wealth.import', { count: added.length });
    for (const t of added) s.automations.emit('wealth.transaction_imported', { transaction: t }).catch(() => {});
    return { imported: added.length };
  });

  // --- productivity ---
  r('GET', '/api/tasks', () => s.productivity.listTasks({ open: false }));
  r('POST', '/api/tasks', (req) => s.productivity.createTask(req.body));
  r('POST', '/api/tasks/:id/complete', (req, p) => s.productivity.completeTask(p.id));
  r('DELETE', '/api/tasks/:id', (req, p) => ({ deleted: s.store.remove('tasks', p.id) }));
  r('GET', '/api/events', (req) => s.productivity.listEvents({ from: req.query.get('from') ?? undefined, to: req.query.get('to') ?? undefined }));
  r('POST', '/api/events', (req) => s.productivity.createEvent(req.body));
  r('GET', '/api/reminders', () => s.store.all('reminders', (x) => !x.fired));
  r('GET', '/api/briefing/daily', async (req) => (await s.tools['briefing.daily'].run({}, ctx(req))).data);
  r('GET', '/api/briefing/weekly', async (req) => (await s.tools['briefing.weekly'].run({}, ctx(req))).data);
  r('GET', '/api/proactive', async (req) => scan({ ...s, ctx: ctx(req), prefs: s.store.getMeta('proactive', {}) }));
  r('GET', '/api/briefing/daily/:lang', async (req, p) => (await s.tools['briefing.daily'].run({}, { ...ctx(req), lang: p.lang === 'he' ? 'he' : 'en' })).data);

  // --- smart home ---
  r('GET', '/api/home/devices', () => s.home.devices());
  r('POST', '/api/home/command', (req) => s.core.handle(String(req.body.text), { householdId: req.householdId, conversationId: 'home' }));

  // --- automations ---
  r('GET', '/api/automations', () => s.automations.list());
  r('POST', '/api/automations', (req) => s.automations.create(req.body));
  r('POST', '/api/automations/from-text', (req) => {
    const wf = workflowFromText(String(req.body.text ?? ''), s.tools, s.policy);
    if (req.body.preview) return wf;
    return s.automations.create(wf);
  });
  r('PATCH', '/api/automations/:id', (req, p) => s.automations.update(p.id, req.body));
  r('DELETE', '/api/automations/:id', (req, p) => ({ deleted: s.automations.delete(p.id) }));
  r('POST', '/api/automations/:id/run', (req, p) => s.automations.run(p.id, req.body ?? {}));
  r('GET', '/api/automations/runs', (req) => s.automations.runs(req.query.get('workflowId') ?? undefined));
  r('POST', '/api/automations/runs/:id/approve', (req, p) => s.automations.approve(p.id, req.body.decision ?? 'approve'));
  r('POST', '/api/automations/runs/:id/cancel', (req, p) => s.automations.cancel(p.id));
  r('GET', '/api/tools', () => Object.values(s.tools).map((t) => ({ name: t.name, desc: t.desc, risk: typeof t.risk === 'function' ? 'dynamic' : t.risk })));

  // --- notifications ---
  r('GET', '/api/notifications', (req) => s.notifications.list({ unread: req.query.get('unread') === '1' }));
  r('POST', '/api/notifications/:id/read', (req, p) => s.notifications.markRead(p.id));
  r('GET', '/api/notifications/prefs', () => s.notifications.prefs());
  r('PUT', '/api/notifications/prefs', (req) => s.notifications.setPrefs(req.body));

  // --- security ---
  r('GET', '/api/security/audit', () => s.audit.list(300));
  r('GET', '/api/security/policy', () => s.policy.settings());
  r('PUT', '/api/security/policy', (req) => { s.policy.set(req.body.risk, req.body.mode); s.audit.log(req.actor, 'policy.change', { risk: req.body.risk, mode: req.body.mode }); return s.policy.settings(); });

  // --- integrations ---
  r('GET', '/api/integrations', () => [
    { id: 'anthropic', name: 'Claude (Anthropic)', category: 'AI providers', auth: 'API key (env)', status: s.router.providers.anthropic ? 'connected' : 'not_configured', permissions: ['text', 'vision', 'web search'] },
    { id: 'local', name: 'Local engine', category: 'AI providers', auth: 'none', status: 'connected', permissions: ['commands', 'memory'] },
    { id: 'home_assistant', name: 'Home Assistant', category: 'Smart home', auth: 'Long-lived token (env HA_URL/HA_TOKEN)', status: s.home.kind === 'home_assistant' ? 'connected' : 'demo', permissions: ['devices', 'services'] },
    { id: 'family_wealth_os', name: 'Family Wealth OS', category: 'Financial platforms', auth: 'Shared identity, household scope', status: s.store.all('transactions', (t) => !t.demo).length ? 'connected' : 'demo', permissions: ['read accounts', 'read transactions', 'analysis'] },
    { id: 'desktop_bridge', name: 'Desktop bridge', category: 'Computer control', auth: 'Bearer token + local allow-list', status: s.bridge.connected() ? 'connected' : 'disconnected', permissions: s.bridge.info?.capabilities ?? [], lastSeen: s.bridge.lastSeen ? new Date(s.bridge.lastSeen).toISOString() : null },
    { id: 'calendar', name: 'Google / Microsoft calendar', category: 'Calendar', auth: 'OAuth 2.0', status: 'available', permissions: [] },
    { id: 'email', name: 'Email (SMTP / Gmail)', category: 'Email', auth: 'OAuth 2.0', status: 'available', permissions: [] },
  ]);

  // --- real external integrations (server/integrations/hub.js) ---
  const IX = '/api/integrations/hub';
  r('GET', IX, () => s.integrations.list());
  r('PUT', `${IX}/:id`, (req, p) => s.integrations.configure(p.id, req.body, req.actor));
  r('DELETE', `${IX}/:id`, (req, p) => s.integrations.disconnect(p.id, req.actor));
  r('POST', `${IX}/:id/test`, (req, p) => s.integrations.test(p.id));
  r('POST', `${IX}/telegram/find-chat`, () => s.integrations.telegramFindChat());
  r('POST', `${IX}/telegram/send`, (req) => s.integrations.telegramSend({ text: req.body.text }));
  r('GET', `${IX}/make/scenarios`, () => s.integrations.makeScenarios());
  r('POST', `${IX}/make/run`, (req) => s.integrations.makeRun({ scenario: req.body.scenario, data: req.body.data }));
  r('POST', `${IX}/make/webhook`, (req) => s.integrations.makeWebhook({ name: req.body.name, payload: { text: req.body.text ?? 'test from JARVIS', test: !!req.body.test } }));
  r('GET', `${IX}/airtable/tables`, () => s.integrations.airtableTables());
  r('GET', `${IX}/airtable/records`, () => s.integrations.airtableList({ limit: 20 }));
  r('POST', `${IX}/inbound/create`, (req) => s.integrations.inboundCreate(req.actor));
  r('GET', '/api/knowledge/fx', (req) => s.integrations.fxRate({ from: req.query.get('from') ?? 'USD', to: req.query.get('to') ?? 'ILS', amount: Number(req.query.get('amount') ?? 1) }));
  r('GET', '/api/knowledge/wiki', (req) => s.integrations.wiki({ query: req.query.get('q') }));
  r('GET', '/api/knowledge/news', () => s.integrations.headlines({ limit: 8 }));
  // Incoming webhook: authenticated by its own secret URL token instead of the owner token.
  r('POST', '/api/hooks/in/:token', (req, p) => { if (!s.integrations.inboundCheck(p.token)) throw Object.assign(new Error('unknown hook'), { status: 404 }); return s.integrations.inboundHandle(req.body); }, 'hook');

  // --- morning briefing ---
  r('GET', '/api/briefing/settings', async () => (await import('../brain/morning.js')).briefingSettings(s));
  r('PUT', '/api/briefing/settings', async (req) => (await import('../brain/morning.js')).setBriefingSettings(s, req.body));
  r('POST', '/api/briefing/morning', async (req) => { const m = await import('../brain/morning.js'); const b = await m.morningBriefing(s, { lang: req.body.lang === 'en' ? 'en' : 'he' }); if (req.body.send) await s.notifications.send({ title: req.body.lang === 'en' ? '☀ Morning briefing' : '☀ תדריך הבוקר', body: b.text, priority: 'high', event: 'briefing' }); return b; });

  // --- market brain (analysis only; never trades) ---
  const MK = '/api/markets';
  const qlang = (req) => (req.query.get('lang') === 'en' ? 'en' : req.body?.lang === 'en' ? 'en' : 'he');
  r('GET', `${MK}/analyze/:symbol`, (req, p) => s.markets.analyze(decodeURIComponent(p.symbol), { lang: qlang(req), account: Number(req.query.get('account')) || null, riskPct: Number(req.query.get('risk')) || 1 }));
  r('GET', `${MK}/resolve`, async (req) => ({ symbols: (await import('../markets/engine.js')).tickersIn(String(req.query.get('q') ?? '')) }));
  r('GET', `${MK}/screen/:universe`, (req, p) => s.markets.screen({ universe: p.universe, lang: qlang(req), fresh: req.query.get('fresh') === '1' }));
  r('GET', `${MK}/watch`, () => s.markets.watchlist());
  r('POST', `${MK}/watch`, (req) => s.markets.watch(req.body.symbol, req.actor));
  r('DELETE', `${MK}/watch/:id`, (req, p) => ({ deleted: s.markets.unwatch(p.id) }));
  r('POST', `${MK}/scan`, (req) => s.markets.scan({ lang: qlang(req) }));
  r('GET', `${MK}/portfolio`, (req) => s.markets.portfolio({ lang: qlang(req) }));
  r('POST', `${MK}/holdings`, (req) => s.markets.addHolding(req.body, req.actor));
  r('DELETE', `${MK}/holdings/:id`, (req, p) => ({ deleted: s.markets.removeHolding(p.id) }));

  // --- desktop bridge protocol ---
  r('POST', '/api/bridge/poll', (req) => { s.bridge.heartbeat(req.body.info); return { commands: s.bridge.take() }; }, 'bridge');
  r('POST', '/api/bridge/result/:id', (req, p) => ({ accepted: s.bridge.result(p.id, req.body) }), 'bridge');

  // Credentials: the owner token (full access) or a per-device token (scoped, revocable).
  const authenticate = (header) => {
    if (opts.trustOwner || checkToken(token, header)) return { actor: 'user', device: null };
    const d = s.devices.authenticate(String(header ?? '').replace(/^Bearer\s+/i, ''));
    return d ? { actor: `device:${d.kind}:${d.id}`, device: d } : null;
  };

  /**
   * @param {{method:string, url:string, authorization?:string, body?:string|object}} r
   * @returns {Promise<{status:number, body:any}>}
   */
  async function handle({ method, url: rawUrl, authorization, body }) {
    const url = new URL(rawUrl, 'http://local');
    const t0 = Date.now();
    const done = (status, b) => { s.metrics.request(url.pathname, status, Date.now() - t0); return { status, body: b }; };
    let who = { actor: 'anonymous', device: null };
    if (url.pathname.startsWith('/api/hooks/in/')) {
      // own secret token in the URL; strict per-hook rate limit
      const nowMs = Date.now(); const hits = (rate.get('hook') ?? []).filter((x) => nowMs - x < 60e3); hits.push(nowMs); rate.set('hook', hits);
      if (hits.length > 30) return done(429, { error: 'rate limit exceeded' });
      who = { actor: 'webhook', device: null };
    } else if (url.pathname !== '/api/health') {
      who = authenticate(authorization);
      if (!who) return done(401, { error: 'unauthorized' });
      // Rate limit per credential: 300 requests per rolling minute.
      const key = who.device?.id ?? 'owner'; const nowMs = Date.now();
      const hits = (rate.get(key) ?? []).filter((x) => nowMs - x < 60e3); hits.push(nowMs); rate.set(key, hits);
      if (hits.length > (opts.rateLimit ?? 300)) return done(429, { error: 'rate limit exceeded' });
    }
    const route = routes.find((x) => x.method === method && x.re.test(url.pathname));
    if (!route) return done(404, { error: 'not found' });
    if (who.device && !s.devices.allowed(who.device, route.scope)) return done(403, { error: `device scope does not allow this endpoint (${route.scope})` });
    try {
      const req = {
        body: typeof body === 'string' ? (body ? JSON.parse(body) : {}) : (body ?? {}),
        query: url.searchParams,
        householdId: s.householdId, // single-household install; multi-tenant deployments resolve this from the session
        actor: who.actor, device: who.device,
      };
      const out = await route.fn(req, url.pathname.match(route.re).groups ?? {});
      return done(200, out ?? null);
    } catch (e) {
      return done(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message });
    }
  }

  return { handle, authenticate, routes };
}
