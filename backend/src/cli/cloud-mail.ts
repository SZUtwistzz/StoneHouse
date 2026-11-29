import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MAIL_ORIGIN, PUBLIC_WORKBENCH } from '../connectors/mail/types.js';
import { cloudChangke } from '../connectors/changke/browser.js';
import { buildApp } from '../app.js';
import { cloudChatDatabase, importFeishuClient, loadFeishuClient } from '../platform/feishu-cloud.js';
import { loadConfig } from '../config.js';
import { ProviderMailGateway } from '../connectors/mail/gateway.js';
import { SecretBox } from '../platform/crypto.js';
import { serveMailFrontend } from '../platform/mail-frontend.js';
import { importSavedClientFromStdin, loadSavedSources, writeSeparateGoogleMailClient } from '../platform/saved-clients.js';
import { readGoogleClient } from '../platform/mail-local.js';
import { approveSecondaryQqPrivateReplies, CreateEdgeSchema, EDGE_CHANNELS, createEdge, rotateEdgeToken } from '../modules/bridge/service.js';

import { loadPushConfig } from '../modules/ops/push.js';

process.umask(0o077);
if (process.env.STONE_HOUSE_CLOUD !== '1') throw new Error('Start using the private cloud Compose configuration.');
const paths = { directory: '/data', database: '/data/mail.db', google: '/data/google-client.enc' };
const domainAccess = process.env.STONE_HOUSE_DOMAIN_ACCESS === '1';
const enrolledTotp = PUBLIC_WORKBENCH || domainAccess ? readFileSync('/data/owner-totp', 'utf8').trim() : undefined;
if ((PUBLIC_WORKBENCH || domainAccess) && !/^[A-Z2-7]{32}$/.test(enrolledTotp ?? '')) throw new Error('手机验证器密钥格式无效。');
const config = loadConfig({
  NODE_ENV: 'production', LOG_LEVEL: 'warn', DATABASE_PATH: paths.database,
  CREDENTIALS_KEY: readFileSync('/run/secrets/credentials', 'utf8').trim(),
  AI_PROVIDER: process.env.AI_PROVIDER, AI_MODEL: process.env.AI_MODEL, AI_EFFORT: process.env.AI_EFFORT,
  AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
}, {
  host: '127.0.0.1', port: 5175, cookieSecure: MAIL_ORIGIN !== 'http://localhost:5175',
  ownerTotp: PUBLIC_WORKBENCH ? enrolledTotp : undefined, domainTotp: domainAccess ? enrolledTotp : undefined,
});
const secrets = new SecretBox(config.credentialsKey);
const feishuPath = '/data/feishu-client.enc';
const feishuCallback = MAIL_ORIGIN + '/v1/chat/oauth/feishu/callback';
if (process.argv[2] === 'saved-client') {
  if (PUBLIC_WORKBENCH) throw new Error('请在私有工作台导入收藏来源。');
  await importSavedClientFromStdin(paths.directory, secrets, 'cloud', process.argv.slice(3));
} else if (process.argv[2] === 'google') {
  let google: unknown;
  try { google = JSON.parse(readFileSync(0, 'utf8')); } catch { throw new Error('Google 客户端配置无效。'); }
  writeSeparateGoogleMailClient(paths, secrets, google);
  console.log('Google OAuth client saved.');
} else if (process.argv[2] === 'feishu') {
  if (process.argv.length !== 3 || process.stdin.isTTY) throw new Error('请仅通过标准输入传入飞书应用配置。');
  const chunks:Buffer[] = [];
  let size=0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) throw new Error('飞书配置文件过大。');
    chunks.push(chunk);
  }
  importFeishuClient(feishuPath, secrets, Buffer.concat(chunks).toString('utf8'), feishuCallback);
  console.log('飞书应用配置已加密保存。');
} else if (process.argv[2] === 'approve-qq-private-replies') {
  if (PUBLIC_WORKBENCH || process.stdin.isTTY || process.argv.length !== 4 || process.argv[3] !== '--confirm') {
    throw new Error('仅限私有工作台管理员：approve-qq-private-replies --confirm，从标准输入核对已绑定的小号。');
  }
  const account = readFileSync(0, 'utf8').trim();
  if (!/^[1-9][0-9]{4,11}$/.test(account)) throw new Error('小号格式无效。');
  const chatDatabasePath = cloudChatDatabase(process.env.STONE_HOUSE_CHAT_ATTESTATION);
  if (!chatDatabasePath) throw new Error('独立聊天卷未就绪。');
  const built = await buildApp(config, { mail: new ProviderMailGateway(() => null), chatDatabasePath });
  try {
    const owners = built.ctx.db.all<{ id: string }>('SELECT id FROM owners');
    if (owners.length !== 1) throw new Error('需要唯一的工作台所有者。');
    approveSecondaryQqPrivateReplies(built.ctx, owners[0]!.id, account);
    console.log('QQ 小号已允许本人回复已有私聊。');
  } finally {
    await built.close();
  }
} else if (process.argv[2] === 'edge') {
  // 广州节点：edge create qq [wechat]  新建节点并签发令牌；edge token <节点 ID>  换发令牌（旧令牌立即失效）
  const [action, ...rest] = process.argv.slice(3);
  const mainQq = action === 'create' && rest.length === 1 && rest[0] === 'qq-main';
  const targets = mainQq ? ['qq'] : rest;
  const channels = targets.filter((c): c is (typeof EDGE_CHANNELS)[number] => (EDGE_CHANNELS as readonly string[]).includes(c));
  if (!(action === 'create' && channels.length && channels.length === rest.length) && !(action === 'token' && rest.length === 1)) {
    throw new Error('用法：edge create qq [wechat] ｜ edge create qq-main ｜ edge token <节点 ID>');
  }
  const chatDatabasePath = cloudChatDatabase(process.env.STONE_HOUSE_CHAT_ATTESTATION);
  if (!chatDatabasePath) throw new Error('QQ / 微信接入需要已核对的独立聊天卷。');
  const googleClient = () => readGoogleClient(paths, secrets);
  const built = await buildApp(config, { mail: new ProviderMailGateway(googleClient), googleClient, chatDatabasePath });
  try {
    const owner = built.ctx.db.get<{ id: string }>('SELECT id FROM owners ORDER BY created_at LIMIT 1');
    if (!owner) throw new Error('尚未创建工作台账号。');
    const edgeId = action === 'create' ? createEdge(built.ctx, owner.id, CreateEdgeSchema.parse(mainQq ? { channels, name: '广州 QQ 大号', qqAccountRole: 'main_read_only' } : { channels })).id : rest[0]!;
    const { token } = rotateEdgeToken(built.ctx, owner.id, edgeId, `cli-${randomUUID()}`);
    console.log(`节点：${edgeId}`);
    console.log(`令牌（只显示这一次，填入广州节点的安装脚本）：${token}`);
  } finally {
    await built.close();
  }
} else {
  const googleClient = () => readGoogleClient(paths, secrets);
  const chatDatabasePath = cloudChatDatabase(process.env.STONE_HOUSE_CHAT_ATTESTATION);
  if (process.env.STONE_HOUSE_CHAT_ATTESTATION && !chatDatabasePath) console.warn('独立聊天卷未通过核对，已仅启动邮箱工作台。');
  const built = await buildApp(config, { mail: new ProviderMailGateway(googleClient), googleClient,
    savedSources: PUBLIC_WORKBENCH ? {} : loadSavedSources(paths.directory, secrets, 'cloud'),
    pushConfig: domainAccess ? loadPushConfig : undefined,
    changke: cloudChangke(process.env), chatDatabasePath, feishuConfig: () => loadFeishuClient(feishuPath,secrets,feishuCallback) });
  serveMailFrontend(built.app, '/app/web');
  await built.app.listen({ host: config.host, port: config.port });
  built.startWorkers();
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void built.close());
}
