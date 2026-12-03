import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCalendar } from '../src/modules/calendar/service.js';
import { getAssignmentRow, toAssignmentSummary } from '../src/modules/campus/assignments.js';
import { listSubscriptions } from '../src/modules/ledger/subscriptions.js';
import { commitProposal, insertProposal, undoAction } from '../src/modules/ai/assistant.js';
import { hasLeakedToolMarkup, safeStreamingPrefix, stripLeakedToolMarkup } from '../src/modules/ai/redact-secrets.js';
import { sourceStatus } from '../src/modules/ai/source-access.js';
import { dryRunWriteTool, runReadTool } from '../src/modules/ai/tools.js';
import { runPiChat } from '../src/modules/personal-agent/pi.js';
import { ignoredArguments, readEvidenceRecord, readWorkspace } from '../src/modules/personal-agent/pi-workspace.js';
import { RunAudit } from '../src/modules/personal-agent/run-audit.js';
import { taskFromSource } from '../src/modules/tasks/service.js';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
let app: TestApp | undefined;
afterEach(async () => {
  const current = app;
  app = undefined;
  await current?.close();
});

function commitAndUndo(t: TestApp, toolName: string, args: Record<string, unknown>) {
  const dry = dryRunWriteTool(t.ctx, owner, toolName, args);
  const prop = insertProposal(t.ctx, owner, dry, [], 'chat');
  const committed = commitProposal(t.ctx, owner, prop.id);
  return {
    dry,
    prop,
    committed,
    undo() {
      const undoProp = undoAction(t.ctx, owner, committed.action.id);
      return commitProposal(t.ctx, owner, undoProp.id);
    },
  };
}

describe('HouseBot workspace read parity (6 blind spots)', () => {
  it('enriches daily tracks with semantic stay names and travel moves without leaking GPS coordinates', async () => {
    app = await makeApp();
    const day = '2026-11-18';
    const base = Date.parse(`${day}T09:00:00+08:00`);
    // Insert a custom place and a 20-minute stay there
    app.ctx.db.run(
      `INSERT INTO footprint_places (id, owner_id, name, kind, lat, lng, radius_m, blur, created_at, updated_at)
       VALUES ('plc_lib', ?, '深圳大学图书馆', 'custom', 22.533, 113.936, 120, 0, ?, ?)`,
      [owner, base, base],
    );
    for (let m = 0; m <= 20; m += 5) {
      app.ctx.db.run(
        `INSERT INTO footprint_points (owner_id, ts, lat, lng, accuracy_m, speed_mps, activity, source)
         VALUES (?, ?, 22.533, 113.936, 10, 0, 'still', 'overland')`,
        [owner, base + m * 60_000],
      );
    }
    const res = readWorkspace(app.ctx, owner, { domain: 'tracks', date: day });
    const items = (res.data as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(1);
    const stays = items[0]!.stays as Array<{ place: string; time: string; duration: string }>;
    expect(stays.some((s) => s.place === '深圳大学图书馆')).toBe(true);
    // Strict privacy invariant: raw coordinates never appear in model payload
    expect(JSON.stringify(res.data)).not.toContain('22.533');
    expect(JSON.stringify(res.data)).not.toContain('113.936');

    // Manual-visit-only date (no GPS points) is still readable and passes sourceStatus
    const visitDay = '2026-11-15';
    app.ctx.db.run(
      `INSERT INTO footprints (id, owner_id, visit_date, place, detail, source, created_at)
       VALUES ('fp_manual_1', ?, ?, '南山书城', '买书', 'manual', ?)`,
      [owner, visitDay, base],
    );
    const manualRes = readWorkspace(app.ctx, owner, { domain: 'tracks', date: visitDay });
    const manualItems = (manualRes.data as { items: Array<Record<string, unknown>> }).items;
    expect(manualItems).toHaveLength(1);
    expect(JSON.stringify(manualItems[0]!.visits)).toContain('南山书城');
    expect(sourceStatus(app.ctx, owner, manualRes.sourceRefs![0]!)).toBe('readable');

    // life domain includes atlasSummary without coordinates
    const life = readWorkspace(app.ctx, owner, { domain: 'life' });
    expect((life.data as Record<string, unknown>).atlasSummary).toBeTruthy();
    expect(JSON.stringify((life.data as Record<string, unknown>).atlasSummary)).not.toContain('"center"');
  });

  it('returns savedAt/savedDate on collections and supports Beijing date filtering', async () => {
    app = await makeApp();
    const day = '2026-11-18';
    const tsYesterday = Date.parse(`${day}T14:30:00+08:00`);
    const tsOlder = Date.parse('2026-11-10T10:00:00+08:00');
    const items = app.ctx.db.all<{ id: string }>('SELECT id FROM collection_items WHERE owner_id=? LIMIT 2', [owner]);
    expect(items.length).toBeGreaterThanOrEqual(2);
    app.ctx.db.run('UPDATE collection_items SET saved_at=? WHERE id=?', [tsYesterday, items[0]!.id]);
    app.ctx.db.run('UPDATE collection_items SET saved_at=? WHERE id=?', [tsOlder, items[1]!.id]);

    expect(ignoredArguments({ domain: 'collections', date: day })).toBeUndefined();
    const filtered = readWorkspace(app.ctx, owner, { domain: 'collections', date: day });
    const rows = (filtered.data as { items: Array<{ id: string; savedAt: number; savedDate: string }> }).items;
    expect(rows.some((r) => r.id === items[0]!.id && r.savedDate === day && r.savedAt === tsYesterday)).toBe(true);
    expect(rows.some((r) => r.id === items[1]!.id)).toBe(false);
  });

  it('exposes authorized email-backed tasks with SourceRef tracking and hides them on revocation', async () => {
    app = await makeApp();
    const mail = app.ctx.db.get<{ id: string; connection_id: string }>('SELECT id, connection_id FROM mail_messages WHERE owner_id=? LIMIT 1', [owner])!;
    const created = taskFromSource(app.ctx, owner, { source: { type: 'email', id: mail.id }, title: '跟进测试邮件待办' }).task;

    const tasksRes = readWorkspace(app.ctx, owner, { domain: 'tasks', query: '跟进测试邮件待办' });
    const listed = (tasksRes.data as { items: Array<{ id: string }> }).items;
    expect(listed.some((t) => t.id === created.id)).toBe(true);
    expect(tasksRes.sourceRefs?.some((r) => r.kind === 'email' && r.id === mail.id)).toBe(true);

    const record = readEvidenceRecord(app.ctx, owner, `/tasks/${created.id}`);
    expect((record.data as { title: string }).title).toBe('跟进测试邮件待办');
    expect(record.sourceRefs?.some((r) => r.kind === 'email' && r.id === mail.id)).toBe(true);

    // Revoking account read permission immediately hides the task
    app.ctx.db.run('UPDATE connections SET can_read=0 WHERE id=?', [mail.connection_id]);
    const afterRevoke = readWorkspace(app.ctx, owner, { domain: 'tasks', query: '跟进测试邮件待办' });
    expect((afterRevoke.data as { items: Array<{ id: string }> }).items.some((t) => t.id === created.id)).toBe(false);
    expect(() => readEvidenceRecord(app!.ctx, owner, `/tasks/${created.id}`)).toThrow();
  });

  it('exposes homelab apps/network/tailnet, campus course meetings and inbox pending items', async () => {
    app = await makeApp();
    const hl = readWorkspace(app.ctx, owner, { domain: 'homelab' });
    const hlData = hl.data as { apps: unknown[]; network: { paths: unknown[] }; tailnet: { nodes: unknown[] } };
    expect(Array.isArray(hlData.apps)).toBe(true);
    expect(Array.isArray(hlData.network.paths)).toBe(true);
    expect(Array.isArray(hlData.tailnet.nodes)).toBe(true);

    const campus = readWorkspace(app.ctx, owner, { domain: 'campus' });
    const campusData = campus.data as { currentWeek: number | null; courses: Array<{ name: string; teacher: string; meetings: Array<{ room: string; timeLabel: string }> }> };
    expect(campusData.courses.length).toBeGreaterThan(0);
    expect(campusData.courses.some((c) => c.meetings.length > 0 && !!c.meetings[0]!.room)).toBe(true);

    const inbox = readWorkspace(app.ctx, owner, { domain: 'inbox', limit: 20 });
    const inboxData = inbox.data as { counts: unknown[]; items: unknown[] };
    expect(Array.isArray(inboxData.counts)).toBe(true);
    expect(Array.isArray(inboxData.items)).toBe(true);
  });
});

describe('HouseBot workbench write parity (L1/L2 preview, commit and undo)', () => {
  it('creates, updates, deletes and undoes calendar events including recurrence', async () => {
    app = await makeApp();
    const created = commitAndUndo(app, 'create_calendar_event', {
      title: '每周 AI 组会',
      date: '2026-11-20',
      start: '15:30',
      end: '17:00',
      location: '致腾楼 502',
      recurrence: { freq: 'weekly', weekdays: [5] },
    });
    const eventId = created.committed.action.entityId;
    expect(buildCalendar(app.ctx, owner, 'day', '2026-11-20').items.some((i) => i.id === eventId && i.title === '每周 AI 组会')).toBe(true);

    const updated = commitAndUndo(app, 'update_calendar_event', {
      titleQuery: '每周 AI 组会',
      location: '汇星楼 301',
    });
    expect(buildCalendar(app.ctx, owner, 'day', '2026-11-20').items.find((i) => i.id === eventId)?.subtitle).toBe('汇星楼 301');
    updated.undo();
    expect(buildCalendar(app.ctx, owner, 'day', '2026-11-20').items.find((i) => i.id === eventId)?.subtitle).toBe('致腾楼 502');

    const deleted = commitAndUndo(app, 'delete_calendar_event', { eventId });
    expect(deleted.dry.tier).toBe('L2');
    expect(buildCalendar(app.ctx, owner, 'day', '2026-11-20').items.some((i) => i.id === eventId)).toBe(false);
    deleted.undo();
    expect(buildCalendar(app.ctx, owner, 'day', '2026-11-20').items.some((i) => i.id === eventId)).toBe(true);
  });

  it('creates multiple manual subscriptions, updates/deletes them with undo, and protects Calends subscriptions', async () => {
    app = await makeApp();
    const s1 = commitAndUndo(app, 'create_subscription', {
      name: '腾讯云新加坡服务器', amountYuan: 61, cycle: 'monthly', nextRenewalDate: '2026-12-20', category: '云服务',
    });
    const s2 = commitAndUndo(app, 'create_subscription', {
      name: '腾讯云新加坡云硬盘10GB', amountYuan: 3, cycle: 'monthly', nextRenewalDate: '2026-12-20', category: '云服务',
    });
    const s3 = commitAndUndo(app, 'create_subscription', {
      name: '腾讯云广州服务器', amountYuan: 35, cycle: 'monthly', nextRenewalDate: '2026-12-20', category: '云服务',
    });
    const subs = listSubscriptions(app.ctx, owner);
    expect(subs.find((s) => s.id === s1.committed.action.entityId)?.amountCents).toBe(6100);
    expect(subs.find((s) => s.id === s2.committed.action.entityId)?.amountCents).toBe(300);
    expect(subs.find((s) => s.id === s3.committed.action.entityId)?.amountCents).toBe(3500);

    const upd = commitAndUndo(app, 'update_subscription', { nameQuery: '腾讯云广州服务器', amountYuan: 38 });
    expect(listSubscriptions(app.ctx, owner).find((s) => s.id === s3.committed.action.entityId)?.amountCents).toBe(3800);
    upd.undo();
    expect(listSubscriptions(app.ctx, owner).find((s) => s.id === s3.committed.action.entityId)?.amountCents).toBe(3500);

    const del = commitAndUndo(app, 'delete_subscription', { subscriptionId: s2.committed.action.entityId });
    expect(del.dry.tier).toBe('L2');
    expect(listSubscriptions(app.ctx, owner).some((s) => s.id === s2.committed.action.entityId)).toBe(false);
    del.undo();
    expect(listSubscriptions(app.ctx, owner).some((s) => s.id === s2.committed.action.entityId)).toBe(true);

    // Calends subscription remains read-only
    const calendsSub = listSubscriptions(app.ctx, owner).find((s) => s.source === 'calends');
    if (calendsSub) {
      expect(() => dryRunWriteTool(app!.ctx, owner, 'update_subscription', { subscriptionId: calendsSub.id, amountYuan: 10 })).toThrow(/Calends/);
      expect(() => dryRunWriteTool(app!.ctx, owner, 'delete_subscription', { subscriptionId: calendsSub.id })).toThrow(/Calends/);
    }
  });

  it('updates assignment personal state, saves/deletes collections, and creates/updates trips with undo', async () => {
    app = await makeApp();
    // Assignment personal state (never alters source deadline or platform status)
    const row = app.ctx.db.get<{ id: string; deadline_at: number | null; platform_status: string }>('SELECT id, deadline_at, platform_status FROM assignments WHERE owner_id=? LIMIT 1', [owner])!;
    const beforePersonal = toAssignmentSummary(app.ctx, getAssignmentRow(app.ctx, owner, row.id)).personal;
    const nextHandled = !beforePersonal.handled;
    const personal = commitAndUndo(app, 'update_assignment_personal', { assignmentId: row.id, handled: nextHandled, reminderOffsetMinutes: 120 });
    const afterAsg = toAssignmentSummary(app.ctx, getAssignmentRow(app.ctx, owner, row.id));
    expect(afterAsg.personal.handled).toBe(nextHandled);
    expect(afterAsg.personal.reminderOffsetMinutes).toBe(120);
    expect(getAssignmentRow(app.ctx, owner, row.id).deadline_at).toBe(row.deadline_at);
    expect(getAssignmentRow(app.ctx, owner, row.id).platform_status).toBe(row.platform_status);
    personal.undo();
    expect(toAssignmentSummary(app.ctx, getAssignmentRow(app.ctx, owner, row.id)).personal.handled).toBe(beforePersonal.handled);

    // Collection save & delete
    const saved = commitAndUndo(app, 'save_collection', { url: 'https://example.com/agent-memory-notes', title: 'Agent Memory Notes', categories: ['AI'], personalNote: '重点阅读' });
    const colId = saved.committed.action.entityId;
    expect(app.ctx.db.get('SELECT 1 FROM collection_items WHERE id=?', [colId])).toBeTruthy();
    const delCol = commitAndUndo(app, 'delete_collection', { itemId: colId });
    expect(delCol.dry.tier).toBe('L2');
    expect(app.ctx.db.get('SELECT 1 FROM collection_items WHERE id=?', [colId])).toBeUndefined();
    delCol.undo();
    expect(app.ctx.db.get('SELECT 1 FROM collection_items WHERE id=?', [colId])).toBeTruthy();

    // Trip create & update
    const trip = commitAndUndo(app, 'create_trip', { city: '香港', startDate: '2026-11-10', endDate: '2026-11-12', title: '香港周末' });
    const tripId = trip.committed.action.entityId;
    expect(app.ctx.db.get<{ title: string }>('SELECT title FROM footprint_trips WHERE id=?', [tripId])?.title).toBe('香港周末');
    const updTrip = commitAndUndo(app, 'update_trip', { tripId, title: '香港深度游' });
    expect(app.ctx.db.get<{ title: string }>('SELECT title FROM footprint_trips WHERE id=?', [tripId])?.title).toBe('香港深度游');
    updTrip.undo();
    expect(app.ctx.db.get<{ title: string }>('SELECT title FROM footprint_trips WHERE id=?', [tripId])?.title).toBe('香港周末');
    expect(() => dryRunWriteTool(app!.ctx, owner, 'create_trip', { city: '香港', startDate: '2027-01-01', endDate: '2027-01-02' })).toThrow();
  });
});

describe('DeepSeek DSML leak guard and conversation title readability', () => {
  it('blocks DSML and raw XML tool-call markup from streaming prefix and final text', () => {
    const leaked = `< | | DSML | | calls>\n< | | DSML | | invoke name="read_workspace">\n< | | DSML | | parameter name="domain">collections</ | | DSML | | parameter>\n</ | | DSML | | invoke>\n</ | | DSML | | calls>`;
    expect(hasLeakedToolMarkup(leaked)).toBe(true);
    expect(stripLeakedToolMarkup(leaked)).toBe('');

    const fullwidth = `好的，我查了一下：<｜DSML｜function_calls><｜DSML｜invoke name="read_workspace"></｜DSML｜invoke></｜DSML｜function_calls>`;
    expect(hasLeakedToolMarkup(fullwidth)).toBe(true);
    expect(stripLeakedToolMarkup(fullwidth)).toBe('好的，我查了一下：');

    // Incremental streaming never flashes any DSML prefix
    let acc = '';
    for (const ch of `正常正文开始。<｜DSML｜calls><｜DSML｜invoke name="x">`) {
      acc += ch;
      const prefix = safeStreamingPrefix(acc);
      expect(prefix).not.toContain('DSML');
      expect(prefix).not.toContain('<');
    }
  });

  it('recovers automatically with a no-tools pass when the model leaks raw DSML instead of answering', async () => {
    app = await makeApp();
    const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'collections', date: '2026-11-18' })),
      fauxAssistantMessage('<｜DSML｜calls><｜DSML｜invoke name="read_workspace"><｜DSML｜parameter name="domain">collections</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜calls>'),
      fauxAssistantMessage('昨天收藏库暂无新增内容。'),
    ]);
    const deltas: string[] = [];
    const result = await runPiChat(
      app.ctx,
      owner,
      {
        skillScope: 'test-dsml',
        now: app.ctx.clock.now(),
        message: '我的收藏库昨天新增了哪些内容？',
        history: [],
        preferences: [],
        currentSources: () => [],
        observeSources: () => {},
        assertActive: () => {},
        related: () => [],
        audit: new RunAudit(app.ctx, 'run_dsml_test', () => Date.now(), owner, null, 'chat'),
        emit: (ev) => {
          if (ev.type === 'delta') deltas.push(ev.text);
        },
      },
      new AbortController().signal,
      { model: faux.getModel(), streamFn: faux.streamSimple },
    );
    expect(result.reply).toBe('昨天收藏库暂无新增内容。');
    expect(result.reply).not.toContain('DSML');
    expect(deltas.join('')).not.toContain('DSML');
    expect(faux.state.callCount).toBe(3);
  });

  it('preserves owner question as title even after reading personal sources and recovers legacy generic titles', async () => {
    let round = 0;
    const model = new ScriptedPiModel().chat(() =>
      round++ === 0
        ? { reply: '', toolCalls: [{ name: 'read_workspace', args: { domain: 'collections', limit: 1 } }] }
        : { reply: '已查到最近收藏。', toolCalls: [] },
    );
    app = await makeApp({}, { model });
    const res = await app.send('POST', '/v1/ai/assistant/turn', { message: '我昨天的收藏库新增了哪些内容？', conversationId: null });
    expect(res.status).toBe(200);
    const id = res.body.conversationId as string;

    // Newly created conversation keeps the owner's question instead of "HouseBot 对话"
    const list1 = (await app.get('/v1/ai/assistant/conversations')).body.items as Array<{ id: string; title: string }>;
    expect(list1.find((c) => c.id === id)?.title).toBe('我昨天的收藏库新增了哪些内容？');

    // Legacy DB row with "HouseBot 对话" also recovers readable title from its first user turn
    app.ctx.db.run("UPDATE assistant_conversations SET title='HouseBot 对话' WHERE id=?", [id]);
    const list2 = (await app.get('/v1/ai/assistant/conversations')).body.items as Array<{ id: string; title: string }>;
    expect(list2.find((c) => c.id === id)?.title).toBe('我昨天的收藏库新增了哪些内容？');
  });
});
