FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY web ./web
COPY extension ./extension
COPY scripts ./scripts
ARG RELAY_EXTENSION_ORIGIN
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/app/data PORT=3912
RUN mkdir -p /app/data && chown node:node /app/data && chmod 0700 /app/data
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3912
CMD ["node", "server/start.js"]
