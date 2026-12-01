import { candidateMaterialProof } from '../src/modules/personal-agent/materials-runs.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import type { SourceRef } from '../src/modules/ai/source-access.js';
import { createHash } from 'node:crypto';
import { delegate } from '../src/modules/personal-agent/store.js';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../src/scenarios/demo-1119.js';
import { makeApp, type TestApp } from './helpers.js';
import {
  assertDeliveryRuns,
  executeMaterialScript,
  inspectTaskMaterial,
  listTaskMaterials,
  requestTaskMaterial,
  rerunMaterialScript,
} from '../src/modules/personal-agent/materials.js';

let app: TestApp;
let owner: string;
let task: string;
const privateHost = { host: 'localhost:5175', cookie: '' };
const publicHost = { host: 'stonehousedesk.cn' };
const path = '/v1/assistant/file-grants';
const ingest = '/v1/ingest/assistant-files';
const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const body = 'score\n10\n20\n';
const file = {
  key: digest('opaque-device-key'),
  name: 'scores.csv',
  sha256: digest(body),
  size: Buffer.byteLength(body),
};
beforeEach(async () => {
  app = await makeApp();
  const login = await app.send('POST', '/v1/auth/login', {
    password: DEMO_PASSWORD,
    deviceName: '测试',
    mode: 'cookie',
  });
  privateHost.cookie = String(login.headers['set-cookie']).split(';')[0]!;
  owner = app.ctx.db.get<{ id: string }>('SELECT id FROM owners')!.id;
  task = (await app.send('POST', '/v1/assistant/tasks', { title: '合计', instruction: '汇总成绩' })).body.taskId;
});
afterEach(async () => {
  await app.close();
});

async function authorize() {
  const result = await app.send('POST', path, { label: '数据库实验', kind: 'course' }, privateHost);
  expect(result.status).toBe(201);
  const auth = { ...privateHost, authorization: 'Bearer ' + result.body.token };
  return { auth, grant: result.body.id as string };
}

async function snapshot(name = file.name, bytes = Buffer.from(body), refs: SourceRef[] = []) {
  const entryData = { ...file, name, sha256: digest(bytes), size: bytes.length };
  const { auth, grant } = await authorize();
  const submit = await app.send('POST', ingest + '/inventory', { revision: 0, files: [entryData] }, auth);
  expect(submit.status).toBe(200);
  const indexed = app.ctx.db.get<{ id: string }>(
    'SELECT id FROM agent_material_files WHERE grant_id=? AND file_key=?',
    [grant, entryData.key],
  )!;
  const entry = listTaskMaterials(app.ctx, owner, task).files.find((f) => f.id === indexed.id);
  expect(entry).toBeDefined();
  expect(requestTaskMaterial(app.ctx, owner, task, entry!.id, refs)).toEqual({ state: 'requested', snapshotId: null });
  const { body: poll } = await app.get(ingest + '/pending', auth);
  const delivery = { requestId: poll.requests[0].id, data: bytes.toString('base64') };
  const up = await app.send('POST', ingest + '/snapshot', delivery, auth);
  expect(up.status).toBe(200);
  expect((await app.send('POST', ingest + '/snapshot', delivery, auth)).body).toEqual(up.body);
  return { ...(up.body as { snapshotId: string }), auth, grant, fileId: entry!.id };
}

function syntheticPdf(phrase: string) {
  const stream = 'BT /F1 12 Tf 40 720 Td (' + phrase + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let payload = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, obj] of objects.entries()) {
    offsets.push(Buffer.byteLength(payload));
    payload += index + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const pos = Buffer.byteLength(payload);
  payload +=
    'xref\n0 6\n0000000000 65535 f \n' +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, '0') + ' 00000 n \n')
      .join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
    pos +
    '\n%%EOF';
  return Buffer.from(payload);
}
function packageParts(main: string, type: string) {
  return {
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/' +
        main +
        '" ContentType="application/vnd.openxmlformats-officedocument.' +
        type +
        '.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="' +
        main +
        '"/></Relationships>',
    ),
  };
}
function syntheticDocx(paragraphs: string[]) {
  const xml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.map((text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join('') +
    '</w:body></w:document>';
  return Buffer.from(
    zipSync({ ...packageParts('word/document.xml', 'wordprocessingml.document'), 'word/document.xml': strToU8(xml) }),
  );
}

describe('按需交接与不可变材料', () => {
  it('私有入口先判 Host，令牌只回显一次且只能服务自己的授权', async () => {
    const payload = { label: '课程', kind: 'course' };
    const headers = { ...privateHost, 'idempotency-key': 'grant-create-once' };
    expect((await app.send('POST', path, payload, publicHost)).status).toBe(404);
    expect((await app.get(ingest + '/pending', publicHost)).status).toBe(404);
    const first = await app.send('POST', path, payload, headers);
    const again = await app.send('POST', path, payload, headers);
    expect(first.body.token).toMatch(/^shi_/);
    expect(again.body).toEqual({ id: first.body.id });
    expect(JSON.stringify(app.ctx.db.all('SELECT * FROM idempotency_keys'))).not.toContain(first.body.token);
    expect((await app.get(ingest + '/pending', privateHost)).status).toBe(401);
    expect((await app.get('/v1/tasks', { authorization: 'Bearer ' + first.body.token })).status).toBe(401);
    const auth = { ...privateHost, authorization: 'Bearer ' + first.body.token };
    expect(
      (
        await app.send(
          'POST',
          ingest + '/inventory',
          { revision: 0, files: [{ ...file, name: '../scores.csv' }] },
          auth,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.send(
          'POST',
          ingest + '/inventory',
          { revision: 0, files: [{ ...file, name: 'credentials.json' }] },
          auth,
        )
      ).status,
    ).toBe(400);
  });
  it('正文仅在有请求后保存，离线期间变更只接收匹配版本，撤销保留旧快照', async () => {
    const s = await snapshot();
    expect((await app.get(ingest + '/pending', s.auth)).body.requests).toEqual([]);
    const since = app.ctx.events.latestSeq(owner);
    const changed = { ...file, sha256: digest('x'), size: 1 };
    await app.send('POST', ingest + '/inventory', { revision: 1, files: [changed] }, s.auth);
    requestTaskMaterial(app.ctx, owner, task, s.fileId);
    const req = (await app.get(ingest + '/pending', s.auth)).body.requests[0];
    expect(
      (
        await app.send(
          'POST',
          ingest + '/snapshot',
          { requestId: req.id, data: Buffer.from(body).toString('base64') },
          s.auth,
        )
      ).status,
    ).toBe(409);
    expect((await app.send('DELETE', path + '/' + s.grant, undefined, privateHost)).status).toBe(200);
    expect((await app.get(ingest + '/pending', s.auth)).status).toBe(401);
    expect(listTaskMaterials(app.ctx, owner, task).snapshots.map((x) => x.id)).toContain(s.snapshotId);
    expect(listTaskMaterials(app.ctx, owner, task).files).toHaveLength(0);
    expect(app.ctx.events.since(owner, since).map((e) => e.type)).toContain('assistant.material.unavailable');
    expect(
      app.ctx.events
        .since(owner, 0)
        .filter((e) => e.type === 'assistant.material.ready')
        .map((e) => e.entityId),
    ).toEqual([task]);
  });
  it('从课程 PDF 和 DOCX 在本地读到修订内容，含受保护文本的文档只返回元信息', async () => {
    const pdf = await snapshot('lab.pdf', syntheticPdf('Worksheet revised to section three'));
    const word = await snapshot('guide.docx', syntheticDocx(['实验三改为提交五道题。', '请从第二章开始。']));
    expect((await inspectTaskMaterial(app.ctx, owner, task, pdf.snapshotId)).preview).toContain('Worksheet revised');
    expect((await inspectTaskMaterial(app.ctx, owner, task, word.snapshotId)).preview).toContain('五道题');
    const output = await executeMaterialScript(app.ctx, owner, task, {
      name: 'extract.txt',
      params: {},
      inputIds: [word.snapshotId],
      script: 'return String(inputs[0].text.includes("五道题"));',
    });
    expect(output.artifact?.sha256).toBe(digest('true'));
    await expect(inspectTaskMaterial(app.ctx, owner, task, output.artifact!.id)).rejects.toThrow();
    const blocked = await snapshot('notes.docx', syntheticDocx(['实验说明', 'Message-ID: synthetic-mail-id']));
    expect(await inspectTaskMaterial(app.ctx, owner, task, blocked.snapshotId)).toMatchObject({
      kind: 'metadata',
      preview: null,
    });
  });
  it('入站由工作台核验真实来源，聊天卷离线期间保存的原件不会在另一进程放行外发', async () => {
    const db = app.ctx.db;
    db.run("UPDATE connections SET is_demo=0 WHERE owner_id=? AND category='chat'", [owner]);
    const s = await snapshot('original.txt', Buffer.from('独立课程作业，已上传。'));
    expect(
      db.get<{ preview_allowed: number }>('SELECT preview_allowed FROM agent_material_snapshots WHERE id=?', [
        s.snapshotId,
      ])?.preview_allowed,
    ).toBe(0);
    db.run("UPDATE connections SET is_demo=1 WHERE owner_id=? AND category='chat'", [owner]);
    const result = await inspectTaskMaterial(app.ctx, owner, task, s.snapshotId);
    expect(result).toMatchObject({ kind: 'metadata', preview: null });
    const calc = await executeMaterialScript(app.ctx, owner, task, {
      name: 'counter.txt',
      inputIds: [s.snapshotId],
      params: {},
      script: 'return String(inputs.length);',
    });
    expect(calc.artifact?.sha256).toBe(digest('1'));
  });
  it('丢失租约的脚本不会发布产物，新租约可独立执行同一个请求', async () => {
    const lease = (id: string) =>
      app.ctx.db.run("UPDATE personal_agent_tasks SET state='running',lease_id=?,lease_until=? WHERE task_id=?", [
        id,
        Date.now() + 60_000,
        task,
      ]);
    const spec = { name: 'proof.txt', script: 'return "完成";', inputIds: [], params: {} };
    lease('old-lease');
    const stale = executeMaterialScript(app.ctx, owner, task, spec);
    const refused = expect(stale).rejects.toThrow();
    lease('current-lease');
    const active = await executeMaterialScript(app.ctx, owner, task, spec);
    await refused;
    expect(active.artifact?.sha256).toBe(digest('完成'));
    expect(listTaskMaterials(app.ctx, owner, task).runs.map((row) => row.id)).toEqual([active.id]);

    let stopped = false;
    const late = executeMaterialScript(app.ctx, owner, task, { ...spec, name: 'late.txt' }, () => {
      if (stopped) throw Error('stopped');
    });
    stopped = true;
    await expect(late).rejects.toThrow();
    expect(listTaskMaterials(app.ctx, owner, task).runs.map((row) => row.id)).toEqual([active.id]);
  });
  it('新任务引用早期原件和产物，清单可复跑，错误、外属和非本任务结果不能交付', async () => {
    const s = await snapshot();
    const spec = {
      name: 'summary.txt',
      inputIds: [s.snapshotId],
      params: { scale: 2 },
      script:
        "return String(inputs[0].text.trim().split('\\n').slice(1).reduce((sum,n) => sum + Number(n), 0) * params.scale);",
    };
    const first = await executeMaterialScript(app.ctx, owner, task, spec);
    expect(first.status).toBe('succeeded');
    const ordered = await executeMaterialScript(app.ctx, owner, task, {
      ...spec,
      params: { b: 1, a: 2 },
      script: 'return Object.keys(params).join(",");',
    });
    expect(ordered.artifact?.sha256).toBe(digest('a,b'));
    expect(first.artifact?.sha256).toBe(digest('60'));
    expect((await executeMaterialScript(app.ctx, owner, task, spec)).id).toBe(first.id);
    const again = (await app.send('POST', '/v1/assistant/runs/' + first.id + '/rerun')).body;
    expect(again.rerunOf).toBe(first.id);
    expect(again.id).not.toBe(first.id);
    expect(again.artifact.sha256).toBe(first.artifact?.sha256);
    expect((await app.get(first.artifact!.downloadHref)).body).toBe(60);
    const other = (await app.send('POST', '/v1/assistant/tasks', { title: '续算', instruction: '使用上次的结果' })).body
      .taskId;
    const cross = await executeMaterialScript(app.ctx, owner, other, {
      ...spec,
      inputIds: [first.artifact!.id],
      script: 'return inputs[0].text + "!";',
    });
    expect(cross.artifact?.sha256).toBe(digest('60!'));
    expect(cross.inputs[0]?.taskId).toBe(task);
    expect((await rerunMaterialScript(app.ctx, owner, other, first.id)).artifact?.sha256).toBe(first.artifact!.sha256);
    expect(() => assertDeliveryRuns(app.ctx, owner, other, [first.id])).toThrow();
    expect(() => assertDeliveryRuns(app.ctx, 'another-owner', task, [first.id])).toThrow();
    expect(() => assertDeliveryRuns(app.ctx, owner, task, [first.id])).not.toThrow();
    await expect(executeMaterialScript(app.ctx, 'another-owner', task, spec)).rejects.toThrow();
    app.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', ['second', '第二位测试所有者', 0]);
    const foreign = delegate(app.ctx, 'second', { title: '自己的课程', instruction: '整理材料' });
    await expect(
      executeMaterialScript(app.ctx, 'second', foreign, { ...spec, inputIds: [s.snapshotId] }),
    ).rejects.toThrow();
    await expect(
      executeMaterialScript(app.ctx, 'second', foreign, { ...spec, inputIds: [first.artifact!.id] }),
    ).rejects.toThrow();
    await expect(inspectTaskMaterial(app.ctx, 'second', foreign, s.snapshotId)).rejects.toThrow();
    const escaped = await executeMaterialScript(app.ctx, owner, task, {
      ...spec,
      script: "return [typeof process,typeof require,typeof fetch, typeof Worker, typeof WebAssembly].join('/');",
    });
    expect(escaped.artifact?.sha256).toBe(digest(Array(5).fill('undefined').join('/')));
    const stuck = await executeMaterialScript(app.ctx, owner, task, { ...spec, script: 'while (true) {}' });
    expect(stuck.status).toBe('failed');
    expect(() => assertDeliveryRuns(app.ctx, owner, task, [stuck.id])).toThrow();
  });
});

it('source-bound file snapshots propagate access to derived script results', async () => {
  const ref = readPersonal(app.ctx, owner, { domain: 'email', limit: 1 }).sourceRefs![0]!;
  const snap = await snapshot('scores.csv', Buffer.from(body), [ref]);
  const run = await executeMaterialScript(app.ctx, owner, task, {
    name: 'sum.txt',
    script: 'return inputs[0].text;',
    params: {},
    inputIds: [snap.snapshotId],
  });
  expect((await app.get(run.artifact!.downloadHref)).status).toBe(200);
  app.ctx.db.run('UPDATE mail_messages SET body_state=? WHERE id=? AND owner_id=?', ['removed', ref.id, owner]);
  app.ctx.events.record(owner, 'mail.updated', 'mail', ref.id);
  expect((await app.get(run.artifact!.downloadHref)).status).toBe(404);
  expect((await app.get('/v1/assistant/materials/' + snap.snapshotId + '/download')).status).toBe(404);
  await expect(inspectTaskMaterial(app.ctx, owner, task, snap.snapshotId)).rejects.toThrow();
  expect(listTaskMaterials(app.ctx, owner, task).snapshots).toEqual([]);
  expect(
    app.ctx.db.get('SELECT length(bytes) AS n FROM agent_material_snapshots WHERE id=?', [snap.snapshotId]),
  ).toEqual({ n: 0 });
});

it('valid PDF, DOCX, PPTX and XLSX outputs can be independently checked against their stored bytes', async () => {
  const xml = (s: string) => strToU8(s);
  const slide = Buffer.from(
    zipSync({
      ...packageParts('ppt/presentation.xml', 'presentationml.presentation'),
      'ppt/presentation.xml': xml(
        '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
      ),
      'ppt/_rels/presentation.xml.rels': xml(
        '<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
      ),
      'ppt/slides/slide1.xml': xml(
        '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>Deck total 38</a:t></a:r></a:p></p:sld>',
      ),
    }),
  );
  const workbook = Buffer.from(
    zipSync({
      ...packageParts('xl/workbook.xml', 'spreadsheetml.sheet'),
      'xl/workbook.xml': xml(
        '<workbook xmlns:r="urn:r"><sheets><sheet name="Summary" sheetId="1" r:id="r1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': xml(
        '<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': xml('<sst><si><t>Workbook total</t></si></sst>'),
      'xl/worksheets/sheet1.xml': xml(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>38</v></c></row></sheetData></worksheet>',
      ),
    }),
  );
  for (const [name, bytes, matches] of [
    ['report.pdf', syntheticPdf('PDF total 38'), ['PDF total 38']],
    ['report.docx', syntheticDocx(['Word total 38']), ['Word total 38']],
    ['report.pptx', slide, ['Deck total 38']],
    ['report.xlsx', workbook, ['Workbook total', '38']],
  ] as const) {
    const run = await executeMaterialScript(app.ctx, owner, task, {
      name,
      script: 'return {base64:params.data};',
      params: { data: bytes.toString('base64') },
      inputIds: [],
    });
    const proof = await candidateMaterialProof(app.ctx, owner, task, run.id);
    expect(proof?.sha256, name).toBe(digest(bytes));
    for (const str of matches) expect(proof!.excerpt).toContain(str);
    expect(proof!.coverage).toMatchObject({ kind: 'full_text', omittedCharacters: 0 });
  }
});
