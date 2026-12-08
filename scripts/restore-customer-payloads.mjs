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

// Reapply staff-stock custody changes after restoring the compressed deployment
// source snapshots. These are intentionally source patches (not generated files),
// so the build and the checked-in source stay in sync on every Vercel deployment.
const dbPath = path.join(root, 'src/lib/db.ts');
let dbSource = await readFile(dbPath, 'utf8');
if (!dbSource.includes("custody!: Table<StaffCustodySnapshot, string>;")) {
  if (!dbSource.includes('StaffCustodySnapshot')) {
    dbSource = dbSource.replace(
      "import type { Batch, Drug, PendingSale } from './types';",
      "import type { Batch, Drug, PendingSale, StaffCustodySnapshot } from './types';",
    );
  }
  dbSource = dbSource.replace(
    /  customer_orders!: Table<CustomerDraft, string>;\r?\n/,
    "  customer_orders!: Table<CustomerDraft, string>;\n  custody!: Table<StaffCustodySnapshot, string>;\n",
  );
  if (!dbSource.includes("custody!: Table<StaffCustodySnapshot, string>;")) {
    throw new Error('Staff custody Dexie patch: could not locate customer_orders table declaration');
  }
  if (!dbSource.includes("this.version(5).stores({")) {
    const constructorEnd = dbSource.lastIndexOf('\n  }\n}');
    if (constructorEnd < 0) throw new Error('Staff custody Dexie patch: could not locate AppDB constructor end');
    const versionFive = `
    this.version(5).stores({
      drugs: 'id, name, barcode',
      batches: 'id, drug_id, expiry_date',
      pending_sales: 'id, status, created_at',
      branches: 'id',
      outbox: 'id, status, created_at',
      cache: 'key',
      meta: 'key',
      customer_orders: 'id, user_id, status, created_at, order_id',
      custody: 'batch_id, drug_id, branch_id',
    });`;
    dbSource = dbSource.slice(0, constructorEnd) + versionFive + dbSource.slice(constructorEnd);
  }
  await writeFile(dbPath, dbSource);
}

const appPath = path.join(root, 'src/App.tsx');
let appSource = await readFile(appPath, 'utf8');
if (!appSource.includes("const StaffStock = lazy(() => import('./pages/StaffStock'));")) {
  const anchor = "const Inventory = lazy(() => import('./pages/Inventory'));";
  if (!appSource.includes(anchor)) throw new Error('Staff custody route patch: could not locate Inventory route import');
  appSource = appSource.replace(anchor, anchor + "\nconst StaffStock = lazy(() => import('./pages/StaffStock'));");
}
if (!appSource.includes('path="staff-stock"')) {
  const anchor = '<Route path="inventory" element={<Guard feature="inventory"><Inventory /></Guard>} />';
  if (!appSource.includes(anchor)) throw new Error('Staff custody route patch: could not locate Inventory route');
  appSource = appSource.replace(anchor, anchor + '\n          <Route path="staff-stock" element={<Guard feature="stock_custody"><StaffStock /></Guard>} />');
}
await writeFile(appPath, appSource);

const layoutPath = path.join(root, 'src/components/Layout.tsx');
let layoutSource = await readFile(layoutPath, 'utf8');
if (!layoutSource.includes('PackageCheck')) {
  const anchor = 'MapPinned, ServerCog, PauseCircle,';
  if (!layoutSource.includes(anchor)) throw new Error('Staff custody navigation patch: could not locate Layout icon imports');
  layoutSource = layoutSource.replace(anchor, anchor + ' PackageCheck,');
}
if (!layoutSource.includes("to: '/staff-stock'")) {
  const anchor = "{ to: '/inventory', label: 'Inventory', icon: Package, feature: 'inventory' },";
  if (!layoutSource.includes(anchor)) throw new Error('Staff custody navigation patch: could not locate Inventory navigation entry');
  layoutSource = layoutSource.replace(anchor, anchor + "\n  { to: '/staff-stock', label: 'Staff stock', icon: PackageCheck, feature: 'stock_custody' },");
}
// Branding is normalized after the compressed Layout snapshot is restored.
// This prevents the pre-branding name from reappearing in the main staff drawer
// on every Vercel build.
layoutSource = layoutSource
  .replace(/\\bAkaaPharmacy\\b/gi, 'AKAA PHARMACY')
  .replace(/\\bAkaa Pharmacy\\b/gi, 'AKAA PHARMACY');
if (!layoutSource.includes('AKAA PHARMACY')) {
  throw new Error('Main drawer branding patch: expected AKAA PHARMACY after normalization');
}

await writeFile(layoutPath, layoutSource);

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
