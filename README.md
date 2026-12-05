---
title: CineHole
emoji: 🎬
colorFrom: purple
colorTo: indigo
sdk: docker
app_port: 7860
---

# CineHole

Full-stack web media streaming client & extension engine with pre-loaded SkyStream, Nuvio, and Stremio libraries, a local WebAssembly search/packet worker, God-Speed mirror racing, accurate IMDb + year search, Dual-Audio/multi-language switching, and a VLC-grade HTTP range cache + FFmpeg live remux engine.

## Quick Start (Local)

```bash
npm install
npm run bootstrap   # Pre-installs SkyStream, Nuvio & Stremio libraries
npm run build       # Compiles WASM core + TypeScript + Vite bundle
npm start
```

Open `http://localhost:4747` (`npm run dev` runs Vite HMR on `:5173` alongside the Express server on `:4747`).

## Best Free Cloud Hosting Options

Because CineHole uses a stateful Node.js 22 backend, HLS/range streaming proxy, SSE live search/stream racing, and `ffmpeg` / `ffprobe` for VLC Live Remux, **container-based hosts** work far better than static or serverless hosts (like Vercel/Netlify).

| Platform | Free Specs | Best For | Cold Start / Sleep |
| --- | --- | --- | --- |
| **Hugging Face Spaces (Docker)** | **16 GB RAM, 2 vCPU** | Best overall performance & zero OOM risk | Sleeps after 48h inactivity |
| **Koyeb (Free Web Service)** | 512 MB RAM, Docker | Direct GitHub auto-deploy (no card needed) | Scales to zero when idle |
| **Render (Free Web Service)** | 512 MB RAM, Docker (`render.yaml`) | One-click GitHub Blueprint deploy | Sleeps after 15m idle (~30–50s wake) |
| **Oracle Cloud Always Free** | Up to **24 GB RAM / 4 ARM vCPU** | 24/7 always-on server (requires card verification) | Never sleeps |

### Deploy via Docker (Any Host)

```bash
docker build -t cinehole .
docker run -p 7860:7860 cinehole
```

Health check endpoint: `GET /api/health`.
