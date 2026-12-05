import type { StreamSource } from '../types';

let worker: Worker | null = null;
let seq = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let wasmActiveFlag = false;

function getWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  worker = new Worker(new URL('../workers/cineholeWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const p = pending.get(ev.data.id);
    if (!p) return;
    pending.delete(ev.data.id);
    if (ev.data.ok) p.resolve(ev.data.result);
    else p.reject(new Error(ev.data.error || 'Worker error'));
  };
  return worker;
}

function callWorker<T>(type: string, payload: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('Web Worker unsupported'));
  const id = seq++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
    });
    if (transfer?.length) w.postMessage({ id, type, payload }, transfer);
    else w.postMessage({ id, type, payload });
  });
}

export async function initLocalWasmEngine(): Promise<boolean> {
  try {
    const res = await callWorker<{ wasmActive: boolean }>('ping', {});
    wasmActiveFlag = Boolean(res.wasmActive);
    return wasmActiveFlag;
  } catch {
    return false;
  }
}

export function isLocalWasmActive(): boolean {
  return wasmActiveFlag;
}

export async function filterAndRankWithWasm<T extends { title?: string; name?: string }>(
  query: string,
  items: T[],
): Promise<T[]> {
  if (!query.trim() || items.length === 0) return items;
  try {
    const idxs = await callWorker<number[]>('filterScore', {
      query,
      items: items.map((item, idx) => ({ idx, text: item.title || item.name || '' })),
    });
    return idxs.map((i) => items[i]).filter(Boolean);
  } catch {
    const q = query.toLowerCase();
    return items.filter((item) => (item.title || item.name || '').toLowerCase().includes(q));
  }
}

export async function rankStreamsInWorker(streams: StreamSource[]): Promise<StreamSource[]> {
  if (streams.length <= 1) return streams;
  try {
    const idxs = await callWorker<number[]>('rankStreams', { streams });
    return idxs.map((i) => streams[i]).filter(Boolean);
  } catch {
    return streams;
  }
}

export async function scanTsSegmentWasm(buffer: ArrayBuffer): Promise<{ syncFrames: number; wasmActive: boolean }> {
  return callWorker<{ syncFrames: number; wasmActive: boolean }>('scanTs', { buffer }, [buffer]);
}
