import { expect, it } from 'vitest';
import { makeApp } from './helpers.js';

it('preserves a concurrent task edit until deletion is confirmed for the current version', async () => {
  const app = await makeApp();
  try {
    const { body: task } = await app.send('POST', '/v1/tasks', { title: '校对报告' });
    const url = '/v1/tasks/' + task.id;
    const old = { 'if-match': '"' + task.version + '"' };
    const edited = await app.send('PATCH', url, { title: '重新校对报告' }, old);
    const staleDelete = await app.send('DELETE', url, undefined, old);
    expect(staleDelete.status).toBe(412);
    expect(staleDelete.body.error.details.current).toMatchObject({ title: '重新校对报告', version: edited.body.version });
    expect((await app.get(url)).body.title).toBe('重新校对报告');
    expect((await app.send('DELETE', url, undefined, { 'if-match': '"' + edited.body.version + '"' })).status).toBe(200);
    expect((await app.get(url)).status).toBe(404);
  } finally {
    await app.close();
  }
});
