# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/renderer/Dockerfile .
# As apps/api/Dockerfile, with the Chromium that Playwright pins in the image (ADR 0018).

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# No prompts and no git hook installation (lefthook) inside the image build.
ENV CI=true
RUN npm install -g pnpm@10.33.0 turbo@2.11.10
WORKDIR /app

FROM base AS prune
COPY . .
RUN turbo prune @vetora/renderer --docker

FROM base AS build
COPY --from=prune /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY --from=prune /app/out/full/ .
RUN pnpm turbo run build --filter=@vetora/renderer

FROM base AS deploy
ENV NODE_ENV=production
ENV NODE_OPTIONS=--enable-source-maps
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers
COPY --from=prune /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod
# The browser and the system libraries it links to: as root, before the code, so a change to a document keeps the layer.
RUN pnpm --filter @vetora/renderer exec playwright-core install --with-deps --only-shell chromium
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/i18n/dist ./packages/i18n/dist
COPY --from=build /app/packages/ui/dist ./packages/ui/dist
COPY --from=build /app/packages/ui/styles ./packages/ui/styles
COPY --from=build /app/packages/ui/fonts ./packages/ui/fonts
COPY --from=build /app/packages/documents/dist ./packages/documents/dist
COPY --from=build /app/apps/renderer/dist ./apps/renderer/dist
USER node
EXPOSE 3100
CMD ["node", "apps/renderer/dist/index.js"]
