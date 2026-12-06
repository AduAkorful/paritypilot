FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* && corepack enable

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/protocol/package.json ./packages/protocol/package.json

FROM manifests AS workspace
RUN pnpm install --frozen-lockfile
COPY backend ./backend
COPY frontend ./frontend
COPY packages ./packages

FROM workspace AS migrations
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@paritypilot/backend", "migrate"]

FROM workspace AS frontend-runtime
ARG NEXT_PUBLIC_BACKEND_URL
ARG NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com
ARG NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION=0
RUN test -n "$NEXT_PUBLIC_BACKEND_URL" && pnpm --filter frontend build && chown -R node:node /app/frontend/.next
ENV NODE_ENV=production
USER node
WORKDIR /app/frontend
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3000"]

# The backend is the last stage, so a host that builds this file with no target named gets the API.
FROM manifests AS backend-production
RUN pnpm install --frozen-lockfile --prod --filter '@paritypilot/backend...'
COPY backend/src ./backend/src
COPY backend/prisma ./backend/prisma
COPY packages ./packages

FROM workspace AS backend-generated
COPY --from=backend-production /app /runtime
RUN DATABASE_URL=file:./dev.db \
    node /app/backend/node_modules/prisma/build/index.js generate --schema /runtime/backend/prisma/schema.prisma

FROM base AS backend-runtime
COPY --from=backend-generated /runtime /app
ENV NODE_ENV=production
USER node
WORKDIR /app/backend
# The schema is applied on every start; an applied migration is skipped.
CMD ["sh", "-c", "node --import tsx src/migrate.ts && exec node --import tsx src/index.ts"]
