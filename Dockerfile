FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/daemon/package.json packages/daemon/
RUN npm ci --no-audit --no-fund
COPY packages packages
RUN npx tsc -b packages/core packages/daemon && npm prune --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/core/package.json packages/core/package.json
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/daemon/package.json packages/daemon/package.json
COPY --from=build /app/packages/daemon/dist packages/daemon/dist
# Home Assistant add-on: reads /data/options.json (root only) and the MQTT service of the Supervisor
FROM runtime AS addon
CMD ["node", "packages/daemon/dist/addon.js"]

# Default target (docker compose): plain daemon configured through environment variables
FROM runtime AS daemon
USER node
CMD ["node", "packages/daemon/dist/main.js"]
