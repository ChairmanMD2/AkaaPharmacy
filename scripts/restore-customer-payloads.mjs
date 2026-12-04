import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';

const root = process.cwd();
const payloadRoot = path.join(root, 'deployment-payload');
const allowedRoots = new Set(['public', 'src', 'supabase']);
let restored = 0;

async function restorePayload(file, relative, compressed) {
  if (!allowedRoots.has(relative.split(path.sep)[0])) {
    throw new Error(`Refusing unexpected source payload: ${relative}`);
  }
  const target = path.resolve(root, relative);
  const check = path.relative(root, target);
  if (check.startsWith('..') || path.isAbsolute(check)) {
    throw new Error(`Source payload escapes project root: ${relative}`);
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, gunzipSync(compressed));
  restored += 1;
}

async function restore(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await restore(file);
      continue;
    }
    if (!entry.isFile()) continue;

    // CustomerShop is split into small text blobs to keep Git transport safe.
    // Reassemble the six base64 parts and restore the exact same .tsx source.
    if (entry.name.endsWith('.gz.b64.6')) {
      const partPrefix = file.slice(0, -1);
      const parts = await Promise.all(
        Array.from({ length: 6 }, (_, index) => readFile(`${partPrefix}${index + 1}`, 'utf8'))
      );
      const encoded = parts.join('');
      if (encoded.length !== 20628 || encoded.length % 4 !== 0) {
        throw new Error('CustomerShop source payload is incomplete or corrupt');
      }
      const relative = path.relative(payloadRoot, file).replace(/\.gz\.b64\.6$/, '');
      await restorePayload(file, relative, Buffer.from(encoded, 'base64'));
      continue;
    }

    // Numbered text parts are consumed only by the final .6 part above.
    if (/\.gz\.b64\.\d+$/.test(entry.name)) continue;
    if (!entry.name.endsWith('.gz')) continue;

    const relative = path.relative(payloadRoot, file).slice(0, -3);
    await restorePayload(file, relative, await readFile(file));
  }
}

await restore(payloadRoot);
if (restored !== 20) throw new Error(`Expected 20 source files, restored ${restored}`);
console.log(`Restored ${restored} source files from the committed deployment payload.`);
