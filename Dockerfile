FROM node:24-alpine

WORKDIR /app
COPY package.json tsconfig.json ./
COPY migrations ./migrations
COPY src ./src
COPY public ./public

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3400
ENV DATABASE_PATH=/app/data/celestial-meet.sqlite
ENV PRIVATE_STORAGE_DIR=/app/data/private

RUN mkdir -p /app/data/private

EXPOSE 3400

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3400) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.ts"]
