FROM node:22-bookworm-slim

# Install ffmpeg + ffprobe for VLC Live Remux engine and CA certs for HTTPS scraping
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first for Docker layer caching
COPY package.json package-lock.json ./
RUN npm ci

# Copy application source & build WASM + Vite bundle
COPY . .
RUN npm run build

# Pre-bake all 71 SkyStream + 454 Nuvio + 50 Stremio libraries into image for <1s cold starts
# Ensure /app/data is writable for non-root cloud containers (e.g. Hugging Face uid 1000)
RUN mkdir -p /app/data/vlc-cache \
  && (node server/bootstrap.mjs || true) \
  && chmod -R 777 /app/data

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=300"
# HF Spaces expects 7860 by default; Render/Koyeb/Railway inject PORT automatically
ENV PORT=7860

EXPOSE 7860

CMD ["npm", "start"]
