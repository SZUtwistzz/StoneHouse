import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { ATTACHMENT_BYTES, OWNER_ATTACHMENT_BYTES } from '../src/modules/ai/attachments.js';
import { makeApp, type TestApp } from './helpers.js';

const uploads = '/v1/ai/assistant/attachments';
const turns = '/v1/ai/assistant/turn';
const conversations = '/v1/ai/assistant/conversations';
const owner = 'own_demo';
let app: TestApp;
let model: ScriptedModelClient;
afterEach(async () => app?.close());

async function start() {
  model = new ScriptedModelClient().on('assistant_turn', () => ({ mode: 'answer', reply: '看过了。', toolCalls: [] }));
  app = await makeApp({}, { model });
}
const upload = (name: string, bytes: Buffer | string, headers?: Record<string, string>) =>
  app.send('POST', uploads, { name, data: Buffer.from(bytes).toString('base64') }, headers);
const lastPrompt = () => model.calls.filter(c => c.task === 'assistant_turn').at(-1)?.user ?? '';
const rows = () => app.ctx.db.all<{ id: string; conversation_id: string | null }>('SELECT id,conversation_id FROM assistant_attachments');

function seedRealMail(body: string) {
  const now = Date.now();
  app.ctx.db.run(`INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter, status, can_read, can_send_as_self, config, is_demo, created_at, updated_at)
    VALUES ('conn_mail_real', ?, 'netease', 'email', '网易 163', 'real-163', 'imap', 'ok', 1, 0, '{}', 0, ?, ?)`, [owner, now, now]);
  app.ctx.db.run(`INSERT INTO mail_messages (id, owner_id, connection_id, external_id, thread_external_id, source_key, from_name, from_email, subject, preview, body, received_at, unread, attachments)
    VALUES ('mail_real', ?, 'conn_mail_real', 'm-1', 't-1', 'mail:netease:conn_mail_real:m-1', '导师', 'tutor@example.test', '周会安排', '周会改到周四', ?, ?, 1, '[]')`,
  [owner, body, now]);
}

function docx(paragraphs: string[]) {
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + paragraphs.map(text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join('') + '</w:body></w:document>';
  return Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(xml) }));
}

describe('HouseBot attachments', () => {
  it('reads a sent text file, keeps it with its conversation and deletes it with the conversation', async () => {
    await start();
    const notes = '红黑树笔记\n每个结点非红即黑。\n根结点是黑色。\n';
    const created = await upload('红黑树笔记.md', notes);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: '红黑树笔记.md', kind: 'text', size: Buffer.byteLength(notes), modelReadable: true, conversationId: null,
      sha256: createHash('sha256').update(notes).digest('hex'),
    });
    const id = created.body.id as string;

    const body = { message: '帮我看看这份笔记', attachmentIds: [id] };
    const headers = { 'idempotency-key': 'housebot-attachment-turn' };
    const turn = await app.send('POST', turns, body, headers);
    expect(turn.status).toBe(200);
    expect(lastPrompt()).toContain('根结点是黑色');
    expect(lastPrompt()).toContain('红黑树笔记.md');
    expect(lastPrompt()).toContain('不代表主人授权');
    const calls = model.calls.length;
    expect((await app.send('POST', turns, body, headers)).body).toEqual(turn.body);
    expect(model.calls.length).toBe(calls);

    const conversation = turn.body.conversationId as string;
    const detail = (await app.get(conversations + '/' + conversation)).body;
    expect(detail.turns[0]).toMatchObject({ role: 'user', attachments: [{ id, conversationId: conversation, modelReadable: true }] });
    expect(detail.turns[1].attachments).toBeUndefined();

    const download = await app.get(created.body.downloadHref);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toBe('application/octet-stream');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(String(download.headers['content-disposition'])).toContain(encodeURIComponent('红黑树笔记.md'));
    expect(download.body).toBe(notes);

    // A sent file can be shown again in its own conversation, but cannot open another one or be removed alone.
    expect((await app.send('POST', turns, { message: '再看一遍', conversationId: conversation, attachmentIds: [id] })).status).toBe(200);
    expect((await app.send('POST', turns, { message: '新话题', attachmentIds: [id] })).status).toBe(409);
    expect((await app.send('DELETE', uploads + '/' + id)).status).toBe(409);

    expect((await app.send('DELETE', conversations + '/' + conversation)).body).toEqual({ ok: true });
    expect(rows()).toEqual([]);
    expect((await app.get(created.body.downloadHref)).status).toBe(404);
  });

  it('extracts documents but never gives images, spreadsheets, credentials or communication exports to the model', async () => {
    await start();
    const report = await upload('实验报告.docx', docx(['实验三', '索引结构采用 B+ 树。']));
    expect(report.body).toMatchObject({ kind: 'document', modelReadable: true });
    const png = await upload('截图.png', Buffer.from('89504e470d0a1a0a0000', 'hex'));
    expect(png.body).toMatchObject({ kind: 'image', modelReadable: false });
    const binary = await upload('backup.bin', Buffer.from([0, 1, 2, 3]));
    expect(binary.body).toMatchObject({ kind: 'other', modelReadable: false });
    const secret = await upload('config.txt', 'api_key = "sk-proj-abcdefghijklmnopqrstuvwxyz"\n');
    expect(secret.body.modelReadable).toBe(false);
    const exported = await upload('wechat-export.txt', '这只是普通文字。');
    expect(exported.body.modelReadable).toBe(false);

    const ids = [report, png, binary, secret].map(r => r.body.id as string);
    expect((await app.send('POST', turns, { message: '整理一下这些文件', attachmentIds: ids })).status).toBe(200);
    const prompt = lastPrompt();
    expect(prompt).toContain('B+ 树');
    expect(prompt).toContain('截图.png');
    expect(prompt).not.toContain('sk-proj-');
    expect((await app.send('POST', turns, { message: '还有这个', attachmentIds: [exported.body.id] })).status).toBe(200);
    expect(lastPrompt()).not.toContain('wechat-export');
    expect(lastPrompt()).toContain('附件 1');
  });

  it('withholds lines copied from real mail, including mail that arrived after the upload', async () => {
    await start();
    const mailLine = '答辩时间定在周四下午三点半请准时到场';
    const early = await upload('周计划.txt', '本周计划\n' + mailLine + '\n复习数据库\n');
    expect(early.body.modelReadable).toBe(true);
    seedRealMail('同学你好，\n' + mailLine + '\n谢谢。');
    const late = await upload('周计划-2.txt', '本周计划\n' + mailLine + '\n');
    expect(late.body.modelReadable).toBe(false);

    const turn = await app.send('POST', turns, { message: '帮我排一下这周', attachmentIds: [early.body.id, late.body.id] });
    expect(turn.status).toBe(200);
    expect(model.calls.map(c => c.user).join('\n')).not.toContain(mailLine);
    expect(lastPrompt()).toContain('周计划.txt');
    // Withheld files do not block the rest of the turn.
    expect(turn.body.blocked).toBeNull();
  });

  it('rejects bad input, enforces size and quota limits, isolates owners and clears unsent files', async () => {
    await start();
    expect((await app.send('POST', uploads, { name: '../x.txt', data: 'aGk=' })).status).toBe(400);
    const invalid = await app.send('POST', uploads, { name: 'x.txt', data: 'aGk' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('ATTACHMENT_ENCODING');
    const big = await upload('big.txt', Buffer.alloc(ATTACHMENT_BYTES + 1, 'a'));
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('ATTACHMENT_TOO_LARGE');

    const now = app.ctx.clock.now();
    app.ctx.db.run(`INSERT INTO assistant_attachments(id,owner_id,name,kind,size,sha256,bytes,created_at)
      VALUES('aat_full',?,'full.bin','other',?,'0',x'00',?)`, [owner, OWNER_ATTACHMENT_BYTES, now]);
    const full = await upload('one.txt', 'one');
    expect(full.status).toBe(413);
    expect(full.body.error.code).toBe('ATTACHMENT_QUOTA');
    app.ctx.db.run("UPDATE assistant_attachments SET created_at=? WHERE id='aat_full'", [now - 25 * 60 * 60_000]);
    const kept = await upload('one.txt', 'one');
    expect(kept.status).toBe(201);
    expect(rows().map(r => r.id)).toEqual([kept.body.id]);

    expect((await app.send('DELETE', uploads + '/' + kept.body.id)).body).toEqual({ ok: true });
    expect((await app.get(kept.body.downloadHref)).status).toBe(404);

    app.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('own_other','Fixture',9000000000000000)");
    app.ctx.db.run(`INSERT INTO assistant_attachments(id,owner_id,name,kind,size,sha256,bytes,created_at)
      VALUES('aat_foreign','own_other','theirs.txt','text',1,'0',x'41',?)`, [now]);
    expect((await app.get(uploads + '/aat_foreign/download')).status).toBe(404);
    expect((await app.send('DELETE', uploads + '/aat_foreign')).status).toBe(404);
    expect((await app.send('POST', turns, { message: '看看', attachmentIds: ['aat_foreign'] })).status).toBe(404);
    expect((await app.send('POST', turns, { message: '看看', attachmentIds: [] })).status).toBe(400);
  });
});
