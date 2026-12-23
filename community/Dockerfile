# Build recipe for production deployment (Node 22+ / 24 Alpine, non-root).
FROM node:24.14.1-alpine
WORKDIR /app
COPY --chown=node:node package.json server.mjs ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
COPY --chown=node:node scripts/runtime.mjs ./scripts/runtime.mjs
COPY --chown=node:node scripts/maintenance.mjs ./scripts/maintenance.mjs
USER node
ENV NODE_ENV=production STORAGE_BACKEND=postgres PORT=55840 BIND_ADDRESS=0.0.0.0
EXPOSE 55840
CMD ["node", "server.mjs"]
