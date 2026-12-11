# Multi-stage multi-arch (linux/amd64 + linux/arm64) image for Vyrkyr Cockpit (Web + Hono Engine)
FROM node:24-bookworm-slim AS web-builder
WORKDIR /build/apps/web
COPY apps/web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web ./
RUN npm run build

FROM node:24-bookworm-slim AS server-builder
WORKDIR /build/apps/server
COPY apps/server/package*.json ./
RUN npm ci --no-audit --no-fund
COPY apps/server ./
RUN npm test && npm run typecheck && npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=server-builder /build/apps/server/package*.json ./apps/server/
WORKDIR /app/apps/server
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=server-builder /build/apps/server/dist ./dist
COPY --from=web-builder /build/apps/web/dist /app/apps/web/dist

WORKDIR /app
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/server.mjs"]
