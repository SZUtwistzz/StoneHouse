import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ingestInbound } from '../src/modules/messaging/service.js';
import {
  executeMaterialScript, inspectTaskMaterial, listAuthorizedFiles, listTaskMaterials, requestTaskMaterial, rerunMaterialScript,
} from '../src/modules/personal-agent/materials.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { assignmentContext, delegate, findAssignment } from '../src/modules/personal-agent/store.js';
import { DEMO_PASSWORD } from '../src/scenarios/demo-1119.js';
import { makeApp } from './helpers.js';

it('checks folder, file, snapshot and run names on the Web connection before projecting them in the isolated assistant', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sh-material-names-'));
  const seeded = await makeApp({}, { dbPath: join(dir, 'main.db') });
  const config = seeded.ctx.config;
  await seeded.close();
  const web = await buildApp(config, { chatDatabasePath: join(dir, 'chat.db') });
  const worker = await buildApp(config, { assistantWorker:true });
  try {
    const {ctx} = web;
    const owner = 'own_demo';
    const folderMarker = 'sk-fixtureFolder381';
    const fileMarker = 'sk-fixtureFile839';
    const privateName = fileMarker + '.md';
    const visibleFile = '实验指南.txt';
    const visibleFolder = '课程资料';
    expect(ctx.db.chatStorageReady).toBe(true);
    expect(worker.ctx.db.chatStorageReady).toBe(false);
    ctx.db.run("UPDATE connections SET is_demo=0,adapter='edge',status='ok',can_read=1 WHERE id='conn_wechat'");
    const conv = ctx.db.get<{external_id:string}>("SELECT external_id FROM conversations WHERE connection_id='conn_wechat' LIMIT 1")!;
    for (const text of [folderMarker,fileMarker]) ctx.db.tx(() => ingestInbound(ctx,owner,'conn_wechat',{
      conversationExternalId:conv.external_id,externalId:randomUUID(),authorName:'测试来源',text,sentAt:Date.now(),
    }));
    expect(ctx.db.get('SELECT 1 FROM messages WHERE text=?',[fileMarker])).toBeDefined();
    expect(worker.ctx.db.get('SELECT 1 FROM messages WHERE text=?',[fileMarker])).toBeUndefined();
    const task = delegate(ctx,owner,{title:'准备实验',instruction:'整理已授权的课程材料'});
    const signIn=await web.app.inject({method:'POST',url:'/v1/auth/login',payload:{password:DEMO_PASSWORD,mode:'cookie',deviceName:'合成设备'}});
    const cookie=String(signIn.headers['set-cookie']).split(';')[0]!;
    const host='localhost:5175';
    const sum=(data:string)=>createHash('sha256').update(data).digest('hex');
    async function handoff(label:string,name:string) {
      const grant=await web.app.inject({method:'POST',url:'/v1/assistant/file-grants',headers:{host,cookie,'idempotency-key':randomUUID()},payload:{label,kind:'course'}});
      expect(grant.statusCode).toBe(201);
      const {id,token}=grant.json();
      const headers={host,authorization:'Bearer '+token};
      const data='说明普通实验的操作步骤。';
      const inventory=await web.app.inject({method:'POST',url:'/v1/ingest/assistant-files/inventory',headers,
        payload:{revision:0,files:[{key:sum(name),name,sha256:sum(data),size:Buffer.byteLength(data)}]}});
      expect(inventory.statusCode).toBe(200);
      const file=ctx.db.get<{id:string}>('SELECT id FROM agent_material_files WHERE grant_id=?',[id])!;
      requestTaskMaterial(worker.ctx,owner,task,file.id);
      const poll=await web.app.inject({method:'GET',url:'/v1/ingest/assistant-files/pending',headers});
      const up=await web.app.inject({method:'POST',url:'/v1/ingest/assistant-files/snapshot',headers,
        payload:{requestId:poll.json().requests[0].id,data:Buffer.from(data).toString('base64')}});
      expect(up.statusCode).toBe(200);
      return {file:file.id,snapshot:up.json().snapshotId as string};
    }
    const secret=await handoff(folderMarker,privateName);
    const ordinary=await handoff(visibleFolder,visibleFile);
    const spec={script:'return "ok";',params:{},inputIds:[secret.snapshot]};
    const hiddenRun=await executeMaterialScript(ctx,owner,task,{...spec,name:privateName});
    const normalRun=await executeMaterialScript(ctx,owner,task,{...spec,name:'实验结果.txt'});

    const catalogue=listTaskMaterials(worker.ctx,owner,task);
    expect(catalogue.files.find(item=>item.id===ordinary.file)).toMatchObject({name:visibleFile,folder:visibleFolder});
    expect(catalogue.snapshots.find(item=>item.id===ordinary.snapshot)?.name).toBe(visibleFile);
    expect(catalogue.runs.find(item=>item.id===normalRun.id)?.name).toBe('实验结果.txt');
    expect(catalogue.files.some(item=>item.id===secret.file)).toBe(true);
    expect(catalogue.snapshots.some(item=>item.id===secret.snapshot)).toBe(true);
    expect(catalogue.runs.some(item=>item.id===hiddenRun.id)).toBe(true);
    const projected = JSON.stringify(catalogue);
    expect(projected.includes(folderMarker) || projected.includes(fileMarker)).toBe(false);
    expect(listAuthorizedFiles(worker.ctx,owner,folderMarker)).toEqual([]);
    expect(listAuthorizedFiles(worker.ctx,owner,fileMarker)).toEqual([]);
    expect(listTaskMaterials(worker.ctx,owner,task,fileMarker)).toEqual({files:[],snapshots:[],runs:[]});
    expect((await inspectTaskMaterial(worker.ctx,owner,task,secret.snapshot)).name).not.toContain(fileMarker);
    const replay = await rerunMaterialScript(worker.ctx,owner,task,hiddenRun.id);
    expect(replay.artifact).not.toBeNull();
    expect(JSON.stringify([replay.name,replay.artifact?.name,replay.inputs.map(i=>i.name)]).includes(fileMarker)).toBe(false);
    const original = await web.app.inject({method:'GET',url:'/v1/assistant/runs/'+hiddenRun.id,headers:{cookie}});
    expect(original.json().name).toBe(privateName);

    const faux=createFauxCore({provider:'fixture',models:[{id:'deepseek-flash'}],tokensPerSecond:1e9});
    let modelRounds=0;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('list_materials',{})),
      context=>{
        const sent=JSON.stringify(context.messages);
        expect(sent.includes(folderMarker) || sent.includes(fileMarker)).toBe(false);
        expect(sent).toContain(visibleFile);
        modelRounds++;
        return fauxAssistantMessage(fauxToolCall('inspect_material',{snapshotId:secret.snapshot}));
      },
      context=>{
        expect(JSON.stringify(context.messages).includes(fileMarker)).toBe(false);
        modelRounds++;
        return fauxAssistantMessage(fauxToolCall('finish_work',{decision:{kind:'wait',reason:'等待其他材料',nextCheckAt:ctx.clock.now()+3600000}}));
      },
    ]);
    const driver=createPiDriver(worker.ctx,{model:faux.getModel(),streamFn:faux.streamSimple});
    await driver.execute(owner,{now:ctx.clock.now(),preferences:[],reason:'owner',periodAt:null,task:assignmentContext(worker.ctx,findAssignment(worker.ctx,owner,task)!)},new AbortController().signal);
    expect(modelRounds).toBe(2);

    // Emulate rows predating the new metadata review registry. Raw names still exist for
    // owner downloads. The worker has neither their receipts nor access to the private store.
    ctx.db.run('DELETE FROM agent_material_model_names WHERE owner_id=?',[owner]);
    const old=JSON.stringify(listTaskMaterials(worker.ctx,owner,task));
    expect(old.includes(visibleFolder) || old.includes(visibleFile) || old.includes('实验结果.txt')).toBe(false);
    expect((await inspectTaskMaterial(worker.ctx,owner,task,ordinary.snapshot)).name).not.toBe(visibleFile);
  } finally {
    await worker.close(); await web.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
