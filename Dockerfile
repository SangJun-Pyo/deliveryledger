FROM node:22-bookworm AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/hsp/package.json packages/hsp/
COPY apps/seller/package.json apps/seller/
COPY apps/buyer/package.json apps/buyer/
COPY apps/ledger/package.json apps/ledger/
COPY apps/dashboard/package.json apps/dashboard/
RUN pnpm install --frozen-lockfile
COPY . .

FROM base AS services
CMD ["node_modules/.bin/tsx", "scripts/serve.ts"]

FROM base AS dashboard-build
RUN pnpm --filter @dl/dashboard build

# No keys and no source of the other services in the public image.
FROM node:22-bookworm-slim AS dashboard
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=dashboard-build /app/apps/dashboard/.next/standalone ./
COPY --from=dashboard-build /app/apps/dashboard/.next/static ./apps/dashboard/.next/static
COPY --from=dashboard-build /app/apps/dashboard/public ./apps/dashboard/public
USER node
CMD ["node", "apps/dashboard/server.js"]
