/**
 * Offline base-map tiles for the 足迹 map, served same-origin behind the owner
 * session so the map never asks a third-party tile server where you're looking.
 * One PMTiles file per name under TILES_DIR (default: <database dir>/tiles),
 * read with HTTP Range requests. Built by deploy/tiles/build-tiles.sh.
 */
import { open, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { errorResponses } from '../../platform/http.js';
import type { AppContext } from '../../context.js';

const NAME = /^[a-z0-9-]{1,40}\.pmtiles$/;
const MAX_CHUNK = 16 * 1024 * 1024;

export function tilesDir(ctx: AppContext): string | null {
  if (process.env.TILES_DIR) return process.env.TILES_DIR;
  const db = ctx.config.databasePath;
  return db && db !== ':memory:' ? join(dirname(db), 'tiles') : null;
}

export function registerTileRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.withTypeProvider<ZodTypeProvider>().get('/v1/life/tiles', {
    schema: {
      tags: ['life'],
      summary: '已安装的离线底图（足迹地图）。没有底图时地图只画路线',
      response: { 200: z.object({ items: z.array(z.string()) }), ...errorResponses },
    },
    handler: async () => {
      const dir = tilesDir(ctx);
      const names = dir ? await readdir(dir).catch(() => [] as string[]) : [];
      return { items: names.filter((n) => NAME.test(n)).sort() };
    },
  });

  app.route<{ Params: { name: string } }>({
    method: ['GET', 'HEAD'],
    url: '/v1/life/tiles/:name',
    schema: { hide: true },
    handler: async (req, reply) => {
      const dir = tilesDir(ctx);
      const { name } = req.params;
      if (!dir || !NAME.test(name)) return reply.status(404).send();
      const path = join(dir, name);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) return reply.status(404).send();
      reply.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=86400').type('application/octet-stream');
      const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (req.method === 'HEAD' && !range) return reply.header('content-length', info.size).status(200).send();
      if (!range) return reply.status(416).header('content-range', `bytes */${info.size}`).send();
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : info.size - 1, info.size - 1, start + MAX_CHUNK - 1);
      if (start > end) return reply.status(416).header('content-range', `bytes */${info.size}`).send();
      const fh = await open(path, 'r');
      try {
        const buf = Buffer.alloc(end - start + 1);
        await fh.read(buf, 0, buf.length, start);
        reply.status(206).header('content-range', `bytes ${start}-${end}/${info.size}`).header('content-length', buf.length);
        return req.method === 'HEAD' ? reply.send() : reply.send(buf);
      } finally {
        await fh.close();
      }
    },
  });
}
