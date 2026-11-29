FROM node:24-bookworm-slim AS backend
WORKDIR /build/backend
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libsqlite3-dev && rm -rf /var/lib/apt/lists/*
COPY backend/package*.json ./
RUN npm ci
COPY backend/tsconfig*.json ./
COPY backend/src ./src
COPY backend/test/private-journal.test.ts ./test/
COPY backend/test/fixtures/private-journal.mjs ./test/fixtures/
RUN mkdir -p /usr/local/lib/stonehouse && gcc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -fstack-protector-strong -D_FORTIFY_SOURCE=2 -shared -pthread -Wl,-z,defs,-z,relro,-z,now src/platform/db/native/stonehousejournal.c -o /usr/local/lib/stonehouse/stonehousejournal.so && chmod 0555 /usr/local/lib/stonehouse/stonehousejournal.so
RUN npm run build && npm test -- --testTimeout=30000 test/private-journal.test.ts && mkdir /tmp/stonehouse-journal-smoke && NODE_ENV=production STONE_HOUSE_CLOUD=1 node test/fixtures/private-journal.mjs docker-smoke /tmp/stonehouse-journal-smoke && rm -r /tmp/stonehouse-journal-smoke && npm prune --omit=dev

FROM node:24-bookworm-slim AS web
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY contracts/api-types.ts ../contracts/
COPY contracts/samples ../contracts/samples
COPY frontend/src ./src
COPY frontend/public ./public
COPY frontend/scripts/footprint-map-frame.ts ./scripts/
COPY frontend/tsconfig.json frontend/vite.config.ts frontend/index.html ./
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production STONE_HOUSE_CLOUD=1
WORKDIR /app
COPY --from=backend /usr/local/lib/stonehouse/stonehousejournal.so /usr/local/lib/stonehouse/stonehousejournal.so
COPY --chown=node:node --from=backend /build/backend/package.json ./
COPY --chown=node:node --from=backend /build/backend/dist ./dist
COPY --chown=node:node --from=backend /build/backend/node_modules ./node_modules
COPY --chown=node:node --from=web /build/frontend/dist ./web
USER node
HEALTHCHECK --interval=20s --timeout=4s CMD node -e "require('http').get({host:'127.0.0.1',port:5175,path:'/v1/health',headers:{Host:process.env.STONE_HOUSE_PUBLIC==='1'?'stonehousedesk.cn':'localhost:5175'}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "dist/cli/cloud-mail.js"]
