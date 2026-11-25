// Adds the opt-in collection overview showcase to the local simulation database (127.0.0.1:5173).
// Idempotent. Never point this at a production database.
import { fileURLToPath } from 'node:url';
import { createLocalWorkbench } from './local-workbench.js';
import { seedCollectionShowcase } from '../src/scenarios/collection-showcase.js';

const db = fileURLToPath(new URL('../data/integration/workbench.db', import.meta.url));
const built = await createLocalWorkbench(db);
try {
  const owner = built.ctx.db.get<{ id: string }>('SELECT id FROM owners ORDER BY created_at LIMIT 1');
  if (!owner) throw new Error('本机模拟数据库里没有所有者');
  const r = seedCollectionShowcase(built.ctx, owner.id);
  console.log(r.added ? `已加入 ${r.items} 条收藏（本机模拟数据库）` : '本机模拟数据库已包含收藏视觉验收数据，未重复写入');
} finally {
  await built.close();
}
