FROM node:22-slim

LABEL org.opencontainers.image.source="https://github.com/Eas00000n/OpenFish" \
      org.opencontainers.image.description="OpenFish — self-hosted AI companion server and web UI" \
      org.opencontainers.image.licenses="MITNC-1.0"

WORKDIR /app

# Install root + web workspace dependencies first for better layer caching
COPY package.json package-lock.json ./
COPY web/package.json ./web/package.json
RUN npm install --no-audit --no-fund

# Copy server and web sources (avoids copying local node_modules/dist)
COPY tsconfig.json ./
COPY src ./src
COPY web/index.html web/vite.config.ts web/tsconfig.json ./web/
COPY web/mock ./web/mock
COPY web/public ./web/public
COPY web/src ./web/src

# Build the web UI
RUN npm run build -w web

# Keep persistent data, workspace, and Linux Trash outside the container layer
ENV OPENFISH_HOME=/data \
    OPENFISH_WORKSPACE=/workspace \
    OPENFISH_LAN=1 \
    XDG_DATA_HOME=/data/.local/share \
    NODE_ENV=production

RUN mkdir -p /data/.local/share /workspace

VOLUME ["/data", "/workspace"]
EXPOSE 5210

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5210/api/ping').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
