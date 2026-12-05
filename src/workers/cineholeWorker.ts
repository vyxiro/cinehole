// CineHole Off-Main-Thread WebAssembly + Media Worker

interface WasmExports {
  memory: WebAssembly.Memory;
  fnv1a32: (ptr: number, len: number) => number;
  scanTsPackets: (ptr: number, len: number) => number;
  fuzzyScore: (qPtr: number, qLen: number, tPtr: number, tLen: number) => number;
  streamRankScore: (qualScore: number, latencyMs: number, formatBonus: number) => number;
}

const enc = new TextEncoder();
let wasmExports: WasmExports | null = null;
let wasmInitPromise: Promise<boolean> | null = null;

async function ensureWasm(): Promise<boolean> {
  if (wasmExports) return true;
  if (wasmInitPromise) return wasmInitPromise;
  wasmInitPromise = (async () => {
    try {
      let result: WebAssembly.WebAssemblyInstantiatedSource;
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          result = await WebAssembly.instantiateStreaming(fetch('/wasm/cinehole_core.wasm'));
        } catch {
          const buf = await (await fetch('/wasm/cinehole_core.wasm')).arrayBuffer();
          result = await WebAssembly.instantiate(buf);
        }
      } else {
        const buf = await (await fetch('/wasm/cinehole_core.wasm')).arrayBuffer();
        result = await WebAssembly.instantiate(buf);
      }
      wasmExports = result.instance.exports as unknown as WasmExports;
      return true;
    } catch {
      return false;
    }
  })();
  return wasmInitPromise;
}

function writePairToWasm(qBytes: Uint8Array, tBytes: Uint8Array): { qPtr: number; tPtr: number } {
  if (!wasmExports) return { qPtr: 0, tPtr: 0 };
  const needed = qBytes.length + tBytes.length + 1024;
  if (needed > wasmExports.memory.buffer.byteLength) {
    const pages = Math.ceil((needed - wasmExports.memory.buffer.byteLength) / 65536);
    wasmExports.memory.grow(pages);
  }
  const mem = new Uint8Array(wasmExports.memory.buffer);
  const qPtr = 0;
  const tPtr = Math.max(512, qBytes.length + 16);
  mem.set(qBytes, qPtr);
  mem.set(tBytes, tPtr);
  return { qPtr, tPtr };
}

function scoreTitleWasm(query: string, title: string): number {
  if (!query) return 1;
  if (!wasmExports) {
    const q = query.toLowerCase();
    const t = title.toLowerCase();
    if (t === q) return 1000;
    if (t.startsWith(q)) return 850;
    if (t.includes(q)) return 550;
    return 0;
  }
  const qb = enc.encode(query);
  const tb = enc.encode(title);
  const { qPtr, tPtr } = writePairToWasm(qb, tb);
  return wasmExports.fuzzyScore(qPtr, qb.length, tPtr, tb.length);
}

self.onmessage = async (ev: MessageEvent<{ id: number; type: string; payload: Record<string, unknown> }>) => {
  const { id, type, payload } = ev.data;
  try {
    const wasmActive = await ensureWasm();

    if (type === 'ping') {
      self.postMessage({ id, ok: true, result: { wasmActive } });
      return;
    }

    if (type === 'filterScore') {
      const query = String(payload.query || '').trim();
      const items = (payload.items as Array<{ idx: number; text: string }>) || [];
      if (!query) {
        self.postMessage({ id, ok: true, result: items.map((x) => x.idx) });
        return;
      }
      const scored = items
        .map((x) => ({ idx: x.idx, score: scoreTitleWasm(query, x.text) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);
      self.postMessage({ id, ok: true, result: scored.map((x) => x.idx) });
      return;
    }

    if (type === 'rankStreams') {
      const streams = (payload.streams as Array<{
        url: string;
        quality?: string;
        latencyMs?: number;
        verified?: boolean;
        source?: string;
      }>) || [];
      const seen = new Set<number>();
      const scored: Array<{ idx: number; rank: number }> = [];
      streams.forEach((s, idx) => {
        if (wasmExports) {
          const ub = enc.encode(s.url || '');
          const { qPtr } = writePairToWasm(ub, new Uint8Array(0));
          const h = wasmExports.fnv1a32(qPtr, ub.length);
          if (seen.has(h)) return;
          seen.add(h);
          const qt = `${s.quality || ''} ${s.source || ''}`.toLowerCase();
          const qualScore = /2160|4k/.test(qt) ? 400 : /1080/.test(qt) ? 310 : /720/.test(qt) ? 220 : 180;
          const fmt = /\.m3u8/i.test(s.url) ? 45 : /\.mp4/i.test(s.url) ? 25 : 0;
          const rank =
            wasmExports.streamRankScore(qualScore, s.latencyMs ?? 1500, fmt) + (s.verified ? 100_000 : 0);
          scored.push({ idx, rank });
        } else {
          scored.push({ idx, rank: (s.verified ? 1000 : 0) - (s.latencyMs ?? 1500) });
        }
      });
      scored.sort((a, b) => b.rank - a.rank);
      self.postMessage({ id, ok: true, result: scored.map((x) => x.idx) });
      return;
    }

    if (type === 'scanTs') {
      const buf = new Uint8Array(payload.buffer as ArrayBuffer);
      let count = 0;
      if (wasmExports) {
        const needed = buf.length + 64;
        if (needed > wasmExports.memory.buffer.byteLength) {
          const pages = Math.ceil((needed - wasmExports.memory.buffer.byteLength) / 65536);
          wasmExports.memory.grow(pages);
        }
        const mem = new Uint8Array(wasmExports.memory.buffer);
        mem.set(buf, 0);
        count = wasmExports.scanTsPackets(0, buf.length);
      }
      self.postMessage({ id, ok: true, result: { syncFrames: count, wasmActive } });
      return;
    }

    self.postMessage({ id, ok: false, error: `Unknown worker task: ${type}` });
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err as Error).message });
  }
};
