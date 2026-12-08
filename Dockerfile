# syntax=docker/dockerfile:1
# pr-guard CLI in a container.
#
#   docker build -t pr-guard .
#   docker run --rm -v "$PWD:/repo" -w /repo pr-guard analyze --diff ./changes.patch
#
# For the GitHub Action the runner uses dist/index.cjs directly, so this image
# exists for local and CI use where installing Node is not an option.

FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:20-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules

# The CLI only needs network access for the GitHub API, the model call and the
# optional link check; nothing is written to disk.
USER node
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["--help"]
