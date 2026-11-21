# Image for apps/worker
FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

FROM base AS build
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @pocketdesk/core build \
 && pnpm --filter @pocketdesk/worker build \
 && pnpm --filter @pocketdesk/worker deploy --prod --legacy /out

FROM node:22-slim AS run
ENV NODE_ENV=production PORT=4000 HOST=0.0.0.0
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
