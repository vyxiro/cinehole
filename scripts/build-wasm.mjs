import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initWabt from 'wabt';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const watPath = path.join(root, 'src', 'wasm', 'cinehole_core.wat');
const outDir = path.join(root, 'public', 'wasm');
const outWasm = path.join(outDir, 'cinehole_core.wasm');

const watSource = await fs.readFile(watPath, 'utf8');
const wabt = await initWabt();
const parsed = wabt.parseWat('cinehole_core.wat', watSource);
const { buffer } = parsed.toBinary({ log: false, canonicalize_lebs: true });
parsed.destroy();

if (!WebAssembly.validate(buffer)) {
  throw new Error('Compiled cinehole_core.wasm failed WebAssembly.validate');
}

await fs.mkdir(outDir, { recursive: true });
await fs.writeFile(outWasm, Buffer.from(buffer));
console.log(`Built & validated WASM module: ${outWasm} (${buffer.byteLength} bytes)`);
