import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';

const root = process.cwd();
const payloadRoot = path.join(root, 'deployment-payload');
const allowedRoots = new Set(['public', 'src', 'supabase']);
let restored = 0;

async function restore(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await restore(file);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.gz')) continue;
    const relative = path.relative(payloadRoot, file).slice(0, -3);
    if (!allowedRoots.has(relative.split(path.sep)[0])) {
      throw new Error(`Refusing unexpected source payload: ${relative}`);
    }
    const target = path.resolve(root, relative);
    const check = path.relative(root, target);
    if (check.startsWith('..') || path.isAbsolute(check)) {
      throw new Error(`Source payload escapes project root: ${relative}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, gunzipSync(await readFile(file)));
    restored += 1;
  }
}

await restore(payloadRoot);
if (restored !== 20) throw new Error(`Expected 20 source files, restored ${restored}`);
console.log(`Restored ${restored} source files from the committed deployment payload.`);
