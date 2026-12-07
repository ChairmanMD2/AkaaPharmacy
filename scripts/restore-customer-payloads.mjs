import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';

const root = process.cwd();
const payloadRoot = path.join(root, 'deployment-payload');
const allowedRoots = new Set(['public', 'src', 'supabase', 'scripts']);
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

    if (entry.name.endsWith('.gz.b64')) {
      const relative = path.relative(payloadRoot, file).replace(/\.gz\.b64$/, '');
      const encoded = await readFile(file, 'utf8');
      if (!encoded.length || encoded.length % 4 !== 0) {
        throw new Error(`Compressed source payload is incomplete or corrupt: ${relative}`);
      }
      await restorePayload(file, relative, Buffer.from(encoded, 'base64'));
      continue;
    }

    if (entry.name.endsWith('.gz.b64.12')) {
      const splitPrefix = file.slice(0, -'.b64.12'.length);
      try {
        await readFile(`${splitPrefix}.b64`, 'utf8');
        continue;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      const prefix = file.slice(0, -'.b64.12'.length);
      const names = [
        ...Array.from({ length: 9 }, (_, index) => `${prefix}.b64.${index + 1}`),
        `${prefix}.b64.10a`,
        `${prefix}.b64.10b`,
        `${prefix}.b64.11`,
        `${prefix}.b64.12`,
      ];
      const parts = await Promise.all(names.map(name => readFile(name, 'utf8')));
      const encoded = parts.join('');
      if (encoded.length !== 20628 || encoded.length % 4 !== 0) {
        throw new Error(`CustomerShop source payload is incomplete or corrupt (${encoded.length} chars)`);
      }
      const relative = path.relative(payloadRoot, file).replace(/\.gz\.b64\.12$/, '');
      await restorePayload(file, relative, Buffer.from(encoded, 'base64'));
      continue;
    }

    if (/\.gz\.b64\./.test(entry.name)) continue;
    if (!entry.name.endsWith('.gz')) continue;

    const relative = path.relative(payloadRoot, file).slice(0, -3);
    await restorePayload(file, relative, await readFile(file));
  }
}

await restore(payloadRoot);
await import('../src/pages/finish-customer-shop.mjs');
await import('./patch-customer-order-ux.mjs');

// Keep customer Paystack initialization aligned with the server-side contract:
// the trusted endpoint requires the exact approved order total and uses the
// authenticated email for the gateway receipt. The API secret stays server-only.
const shopSourcePath = path.join(root, 'src/pages/CustomerShop.tsx');
let shopSource = await readFile(shopSourcePath, 'utf8');
const paystackInitFrom = "supabase.functions.invoke('paystack-init',{body:{action:'init',purpose:'order',order_id:o.id,callback_url:window.location.origin+'/shop/payment-return'}})";
const paystackInitTo = "supabase.functions.invoke('paystack-init',{body:{action:'init',purpose:'order',order_id:o.id,amount:Number(o.total),email:profile.email||undefined,callback_url:window.location.origin+'/shop/payment-return'}})";
const paystackInitMatches = shopSource.split(paystackInitFrom).length - 1;
if (paystackInitMatches === 1) {
  shopSource = shopSource.replace(paystackInitFrom, paystackInitTo);
} else if (!shopSource.includes(paystackInitTo)) {
  throw new Error('Customer Paystack checkout patch: expected exactly one initialization call, found ' + paystackInitMatches);
}
await writeFile(shopSourcePath, shopSource);
console.log('Customer Paystack checkout now sends the approved order total and signed-in customer email.');
const shopManifestPath = path.join(root, 'public/shop.webmanifest');
try {
  const shopManifest = JSON.parse(await readFile(shopManifestPath, 'utf8'));
  shopManifest.name = 'AKAA PHARMACY';
  shopManifest.short_name = 'AKAA PHARMACY';
  shopManifest.description = 'Shop medicines and track your orders with AKAA PHARMACY.';
  await writeFile(shopManifestPath, JSON.stringify(shopManifest, null, 2) + '\n');
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
if (restored !== 24) throw new Error(`Expected 24 source files, restored ${restored}`);
console.log(`Restored ${restored} source files, including the customer migrations, and applied the AKAA PHARMACY storefront patch.`);
