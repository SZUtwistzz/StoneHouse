import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MailProviderError, type MailGateway, type MailHeader } from '../src/connectors/mail/types.js';
import { createSession } from '../src/modules/auth/routes.js';

/** Contract snapshots exercise the actual account, sync and read routes against an in-memory upstream. */
export async function exportMailSamples(directory: string) {
  const sample: MailHeader = {
    externalId: '1:17', subject: '课程工作坊报名说明', fromName: '示例课程组', fromEmail: 'course@example.invalid',
    preview: '', receivedAt: Date.now() - 3600_000, unread: true, attachments: [],
  };
  let available = false;
  const mailbox: MailGateway = {
    async verifyImap() {},
    async sync() { return { snapshot: true, messages: [sample], removed: [], cursor: 'fixture-1' }; },
    async readBody() {
      if (!available) throw new MailProviderError('temporary', 'fixture offline');
      return { body: '本周四的工作坊在二楼举行。', attachments: [{ name: '工作坊议程.pdf', size: '' }] };
    },
    async exchangeGoogle() { throw Error('fixture: unused'); },
    async revokeGoogle() { return false; },
  };
  const {ctx, app, close} = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, {
    databasePath: ':memory:', credentialsKey: Buffer.alloc(32, 9), devAutoLogin: false, devRoutesEnabled: false,
  }), { mail: mailbox });
  try {
    ctx.db.run('INSERT INTO owners (id, display_name, created_at) VALUES (?,?,?)', ['sample-owner','示例账号',Date.now()]);
    const token = createSession(ctx, 'sample-owner', 'cookie', '本机示例').token;
    const headers = { host:'127.0.0.1:5174', cookie:'sh_mail_session=' + token };
    const add = await app.inject({method:'POST', url:'/v1/mail/accounts/imap', headers:{...headers,'idempotency-key':randomUUID()},
      payload:{provider:'netease',email:'stonehouse-fixture@163.com',authCode:'fixture-only'}});
    if (add.statusCode !== 200) throw Error('Synthetic mail account could not be created');
    await ctx.jobs.drain();
    const list = await app.inject({method:'GET',url:'/v1/mail',headers});
    const id = list.json().items[0].id;
    async function capture(name:string, url:string, expected:number, note:string, method:'GET'|'POST' = 'GET') {
      const res = await app.inject({method,url,headers:{...headers,'idempotency-key':randomUUID()}});
      if (res.statusCode !== expected) throw Error(name + ' returned ' + res.statusCode);
      writeFileSync(join(directory,name+'.json'),JSON.stringify({note,request:{method,url},response:{status:res.statusCode,body:res.json()}},null,2)+'\n');
    }
    const connection = add.json().connection.id;
    await capture('46-mail-personal-setup','/v1/mail/setup',200,'本机工作台，尚未导入 Google Web 客户端；示例服务商使用合成数据');
    await capture('46-mail-connected','/v1/connections/'+connection,200,'已验证的只读邮箱连接，使用虚构账号和测试服务商');
    await capture('10-mail-unopened','/v1/mail/'+id,200,'只读取本机元数据，正文尚未下载');
    await capture('10-mail-body-unavailable','/v1/mail/'+id+'/body',503,'示例邮箱离线，未缓存的正文仍可重试');
    available = true;
    await capture('10-mail-body-cached','/v1/mail/'+id+'/body',200,'显式打开后的纯文本及附件名称');
    await capture('46-mail-disconnected','/v1/mail/accounts/'+connection+'/disconnect',200,'本机凭据已移除，服务商授权可在官方入口撤销','POST');
  } finally { await close(); }
}
