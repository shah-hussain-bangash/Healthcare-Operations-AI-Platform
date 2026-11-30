FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/app/data/operations.sqlite
COPY --chmod=0644 package.json package-lock.json ./
RUN --mount=type=secret,id=npm_ca \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi \
    && npm ci --omit=dev --ignore-scripts && npm cache clean --force \
    && install -d -m 0700 -o node -g node /app/data
COPY src ./src
COPY public ./public
COPY --chmod=0644 docs/healthcare-ai-capabilities-490.pdf ./docs/healthcare-ai-capabilities-490.pdf
RUN chmod -R a+rX /app/src /app/public /app/docs
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "src/server.js"]
