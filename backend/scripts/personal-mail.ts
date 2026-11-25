import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { askHidden } from '../src/cli/prompt.js';
import { loadConfig } from '../src/config.js';
import { ProviderMailGateway } from '../src/connectors/mail/gateway.js';
import { MAIL_ORIGIN } from '../src/connectors/mail/types.js';
import { hashPassword, SecretBox } from '../src/platform/crypto.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';
import { newId } from '../src/platform/ids.js';
import { serveMailFrontend } from '../src/platform/mail-frontend.js';
import { importSavedClientFromStdin, loadSavedSources, writeSeparateGoogleMailClient } from '../src/platform/saved-clients.js';
import { loadMasterKey, mailPaths, prepareMailDirectory, readGoogleClient } from '../src/platform/mail-local.js';

async function run() {
  if (process.platform !== 'darwin') throw new Error('本机邮箱使用 macOS 登录钥匙串，请在自己的 Mac 上运行。');
  process.umask(0o077);
  const paths = mailPaths();
  prepareMailDirectory(paths);
  const key = loadMasterKey(paths);
  const secrets = new SecretBox(key);
  const action = process.argv[2];
  if (action === 'saved-client') {
    await importSavedClientFromStdin(paths.directory, secrets, 'mac', process.argv.slice(3));
    return;
  }
  if (action === 'setup') {
    const db = new Db(paths.database);
    try {
      migrate(db, migrations);
      const hasOwner = () => !!db.get('SELECT 1 FROM owners LIMIT 1');
      if (hasOwner()) { console.log('本机工作台密码已设置，请打开 ' + MAIL_ORIGIN + '/connections 登录。'); return; }
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在 Mac 的交互终端设置密码。');
      const password = await askHidden('为本机 Stone House 设置密码（12 至 200 个字符，输入时隐藏）：');
      if (password.length < 12 || password.length > 200) throw new Error('密码长度应为 12 至 200 个字符。');
      if (await askHidden('再次输入密码：') !== password) throw new Error('两次输入不一致。');
      const hash = await hashPassword(password);
      db.tx(() => {
        if (hasOwner()) throw new Error('另一窗口已创建账号，请用该密码登录。');
        db.run('INSERT INTO owners(id, display_name, password_hash, created_at) VALUES(?,?,?,?)', [newId('own'), '我', hash, Date.now()]);
      });
      console.log('本机账户已就绪。打开 ' + MAIL_ORIGIN + '/connections 登录。');
    } finally { db.close(); }
    return;
  }
  if (action === 'google') {
    let file = process.argv[3];
    if (!file) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { file = (await rl.question('Google Web 客户端 JSON 文件的完整路径：')).trim(); }
      finally { rl.close(); }
    }
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
    catch { throw new Error('无法读取客户端 JSON 文件，请检查路径和文件格式。'); }
    writeSeparateGoogleMailClient(paths, secrets, parsed);
    console.log('Google 客户端已加密保存。打开 ' + MAIL_ORIGIN + '/connections 添加 Gmail。');
    return;
  }
  if (action !== 'start') throw new Error('请选择 setup、google、saved-client 或 start。');
  const googleClient = () => readGoogleClient(paths, secrets);
  const config = loadConfig({ NODE_ENV: 'development', DEV_AUTO_LOGIN: 'false', LOG_LEVEL: 'warn' }, {
    databasePath: paths.database, host: '127.0.0.1', port: 5174, credentialsKey: key, devRoutesEnabled: false,
  });
  const built = await buildApp(config, {
    mail: new ProviderMailGateway(googleClient), googleClient, savedSources: loadSavedSources(paths.directory, secrets, 'mac'),
  });
  try {
    serveMailFrontend(built.app, fileURLToPath(new URL('../../frontend/dist/', import.meta.url)));
    await built.app.listen({ host: '127.0.0.1', port: 5174 });
    built.startWorkers();
  } catch (err) {
    await built.close();
    throw err;
  }
  console.log('本机邮箱工作台已启动：' + MAIL_ORIGIN + '/connections');
  if (!built.ctx.db.get('SELECT 1 FROM owners LIMIT 1')) console.log('首次使用，请另开终端运行 npm --prefix backend run mail:setup。');
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await built.close();
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

run().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
