# Image for apps/worker
FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

FROM base AS build
WORKDIR /repo
COPY . .
# pnpm deploy leaves a self-link to /repo/apps/worker, which points outside /out (and dangles in
# the final image); `docker cp` (the host installer copies /app out of this image) refuses
# symlinks like that, so drop every link that resolves outside /out.
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @pocketdesk/core build \
 && pnpm --filter @pocketdesk/worker build \
 && pnpm --filter @pocketdesk/worker deploy --prod --legacy /out \
 && find /out -type l -exec sh -c 'for l; do case "$(readlink -f "$l")" in /out/*) ;; *) rm -f "$l" ;; esac; done' sh {} +

FROM node:22-slim AS run
ENV NODE_ENV=production PORT=4000 HOST=0.0.0.0
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
