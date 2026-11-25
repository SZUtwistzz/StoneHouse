import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { maintainGithub } from '../src/modules/portfolio/routes.js';

const hour = 3_600_000;

async function open(path: string, request: typeof fetch) {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }, {
    databasePath: path, devAutoLogin: true, devRoutesEnabled: false,
  });
  const app = await buildApp(config, { githubFetch: request });
  app.ctx.db.run("INSERT OR IGNORE INTO owners(id,display_name,password_hash,created_at) VALUES('owner','测试','unused',0)");
  const connect = async (username: string) => {
    const res = await app.app.inject({ method: 'POST', url: '/v1/portfolio/github/connect',
      headers: { 'idempotency-key': randomUUID() }, payload: { username } });
    expect(res.statusCode).toBe(202);
    await app.ctx.jobs.drain();
    return res.json().id as string;
  };
  return { ...app, connect };
}

describe('GitHub 后台同步', () => {
  it('resumes after restart, coalesces due jobs and persists rate limits while the browser is closed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stone-github-'));
    const path = join(root, 'system.db');
    const now = Date.now();
    let limited = false;
    let profileCalls = 0;
    const request: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.pathname === '/users/selected') {
        profileCalls++;
        if (limited) return Response.json({}, { status: 429, headers: { 'retry-after': '7200' } });
        return Response.json({ login: 'selected', html_url: 'https://github.com/selected' });
      }
      expect(url.pathname).toBe('/users/selected/repos');
      expect(url.searchParams.get('type')).toBe('owner');
      return Response.json([{ id: 101, full_name: 'selected/public', name: 'public', html_url: 'https://github.com/selected/public', private: false }]);
    };
    let client = await open(path, request);
    try {
      client.ctx.clock.pin(now);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(0);
      const id = await client.connect('selected');
      expect(profileCalls).toBe(1);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(0);
      client.ctx.clock.pin(now + 6 * hour);
      limited = true;
      maintainGithub(client.ctx);
      maintainGithub(client.ctx);
      const manual = await client.app.inject({ method: 'POST', url: `/v1/connections/${id}/sync`,
        headers: { 'idempotency-key': randomUUID() } });
      expect(manual.statusCode).toBe(202);
      expect(manual.json().jobId).toBeNull();
      expect(await client.ctx.jobs.drain()).toBe(1);
      expect(profileCalls).toBe(2);
      expect(client.ctx.db.get('SELECT last_error_code FROM connections WHERE id=?',[id])).toMatchObject({ last_error_code:'GITHUB_RATE_LIMITED' });
      expect(client.ctx.db.get('SELECT count(*) AS n FROM github_repos WHERE removed_at IS NULL')).toMatchObject({ n:1 });
      await client.close();
      client = await open(path, request);
      client.ctx.clock.pin(now + 7 * hour);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(0);
      limited = false;
      client.ctx.clock.pin(now + 8 * hour);
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      client.startWorkers();
      await vi.waitFor(() => expect(profileCalls).toBe(3));
      await vi.waitFor(() => expect(client.ctx.db.get('SELECT last_error_code FROM connections WHERE id=?',[id])).toMatchObject({ last_error_code:null }));
      client.ctx.clock.pin(now + 14 * hour);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(profileCalls).toBe(4);
      expect(client.ctx.db.get('SELECT count(*) AS n FROM github_repos')).toMatchObject({ n:1 });
    } finally {
      await client.close();
      vi.useRealTimers();
      rmSync(root, { recursive:true, force:true });
    }
  });

  it.each([
    ['repo-list-404', 'GITHUB_PARTIAL_PAGE_FAILED'],
    ['malformed-link', 'GITHUB_INVALID_RESPONSE'],
    ['skipped-page', 'GITHUB_INVALID_RESPONSE'],
    ['foreign-owner', 'GITHUB_INVALID_RESPONSE'],
    ['secondary-limit', 'GITHUB_RATE_LIMITED'],
  ])('keeps earlier candidates during %s and retries the complete list', async (problem, errorCode) => {
    const repo = (name: string, id: number, owner = 'selected') =>
      ({ id, full_name: `${owner}/${name}`, name, html_url: `https://github.com/${owner}/${name}`, private: false });
    const first = repo('first', 1), last = repo('last', 2);
    let mode = 'ok';
    const next = '<https://api.github.com/user/42/repos?page=2>; rel="next"';
    const client = await open(':memory:', async input => {
      const url = new URL(String(input));
      if (url.pathname === '/users/selected') return Response.json({ login:'selected', html_url:'https://github.com/selected' });
      if (url.searchParams.get('page') === '1') {
        if (mode === 'repo-list-404') return Response.json({}, { status: 404 });
        const link = mode === 'malformed-link' ? 'missing-url; rel="next"' : mode === 'skipped-page' ? next.replace('page=2','page=3') : next;
        return Response.json([first], { headers: { link } });
      }
      if (mode === 'secondary-limit') return Response.json({ message: 'You have exceeded a secondary rate limit.' },
        { status: 403, headers: { 'retry-after': '7200', 'x-ratelimit-remaining': '12' } });
      return Response.json(mode === 'foreign-owner' ? [repo('not-mine', 3, 'different')] : [last]);
    });
    const now = Date.now();
    client.ctx.clock.pin(now);
    try {
      const id = await client.connect('selected');
      const state = () => client.ctx.db.get('SELECT status,can_read,last_error_code,last_success_at FROM connections WHERE id=?', [id]);
      const candidates = () => client.ctx.db.all<{name:string}>('SELECT name FROM github_repos WHERE removed_at IS NULL ORDER BY external_id').map(r => r.name);
      expect(candidates()).toEqual(['first','last']);
      mode = problem!;
      client.ctx.clock.pin(now + 6 * hour);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(1);
      expect(state()).toMatchObject({ status:'ok', can_read:1, last_error_code:errorCode, last_success_at:now });
      expect(candidates()).toEqual(['first','last']);
      mode = 'ok';
      const retry = problem === 'secondary-limit' ? 2 * hour : 5 * 60_000;
      client.ctx.clock.pin(now + 6 * hour + retry - 1);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(0);
      client.ctx.clock.pin(now + 6 * hour + retry);
      maintainGithub(client.ctx);
      expect(await client.ctx.jobs.drain()).toBe(1);
      expect(state()).toMatchObject({ status:'ok', can_read:1, last_error_code:null });
      expect(candidates()).toEqual(['first','last']);
    } finally { await client.close(); }
  });

  it('only polls the explicitly selected real account, pauses missing names and retries transient first sync failures', async () => {
    const seen: string[] = [];
    let failure = 503;
    const client = await open(':memory:', async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/repos')) return Response.json([]);
      seen.push(path);
      return failure ? Response.json({}, { status:failure }) : Response.json({ login:'selected', html_url:'https://github.com/selected' });
    });
    const now = Date.now();
    client.ctx.clock.pin(now);
    const tick = async (offset: number) => {
      client.ctx.clock.pin(now + offset);
      maintainGithub(client.ctx);
      return client.ctx.jobs.drain();
    };
    try {
      await client.connect('selected');
      expect(await tick(60_000)).toBe(0);
      expect(await tick(5 * 60_000)).toBe(1);
      expect(await tick(10 * 60_000)).toBe(0);
      failure = 0;
      expect(await tick(15 * 60_000)).toBe(1);
      client.ctx.clock.pin(now + 7 * hour);
      maintainGithub(client.ctx);
      client.ctx.db.run("DELETE FROM owner_settings WHERE key='github.activeConnectionId'");
      expect(await client.ctx.jobs.drain()).toBe(1);
      expect(seen).toHaveLength(3);
      expect(await tick(7 * hour)).toBe(0);
      failure = 404;
      const missing = await client.connect('missing');
      expect(await tick(72 * hour)).toBe(0);
      expect(seen).toEqual(['/users/selected','/users/selected','/users/selected','/users/missing']);
      client.ctx.db.run("UPDATE connections SET status='disconnected' WHERE id=?", [missing]);
      expect(await tick(100 * hour)).toBe(0);
    } finally { await client.close(); }
  });
});
