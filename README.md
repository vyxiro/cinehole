# CineHole

**Live App:** https://cinehole.onrender.com/  
**GitHub Repository:** https://github.com/vyxiro/cinehole

Full-stack web media streaming client & extension engine with pre-loaded SkyStream, Nuvio, and Stremio libraries, a local WebAssembly search/packet worker, fast mirror racing, accurate IMDb + year search, Dual-Audio/multi-language switching, private cookie-isolated watch history, and adaptive HLS / FFmpeg compatibility playback.

## Disclaimer

> **CineHole does NOT host, upload, store, distribute, or publish any copyrighted or pirated media content.**
>
> CineHole is strictly a client interface and stream-service aggregator that mixes publicly indexed third-party metadata APIs, community add-ons, and external streaming providers on the user's request. All video streams, metadata, and artwork originate from independent third-party hosts outside CineHole's control. Any copyright or DMCA takedown requests should be directed to the respective third-party hosting providers.

## Quick Start (Local)

```bash
npm install
npm run bootstrap   # Pre-installs SkyStream, Nuvio & Stremio libraries
npm run build       # Compiles WASM core + TypeScript + Vite bundle
npm start
```

Open `http://localhost:4747` (`npm run dev` runs Vite HMR on `:5173` alongside the Express server on `:4747`).

## Best Free Cloud Hosting Options

Because CineHole uses a stateful Node.js 22 backend, HLS/range streaming proxy, SSE live search/stream racing, and `ffmpeg` / `ffprobe` for VLC Live Remux, use a **Docker container host**:

| Platform | Free Specs | Credit Card? | Notes |
| --- | --- | --- | --- |
| **Render (Free Web Service)** | 512 MB RAM, Docker (`render.yaml`) | **No card needed** | Auto-deploys from GitHub with `ffmpeg`; sleeps after 15m idle |
| **Koyeb (Free Web Service)** | 512 MB RAM, Docker | Card required (hold check) | Scales to zero after 1h idle |
| **Oracle Cloud Always Free** | Up to **24 GB RAM / 4 ARM vCPU** | Card verification required | 24/7 always-on VM, never sleeps |

*(Note: Hugging Face Spaces Docker SDK & Cloudflare/Vercel serverless functions do not fit for free Docker + long-lived FFmpeg streaming.)*

### Deploy via Docker (Any Host)

```bash
docker build -t cinehole .
docker run -p 7860:7860 cinehole
```

Health check endpoint: `GET /api/health`.
