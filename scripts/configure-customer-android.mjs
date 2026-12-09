import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const android = path.join(root, 'android');
const app = path.join(android, 'app');
const manifestPath = path.join(app, 'src/main/AndroidManifest.xml');

let manifest = await readFile(manifestPath, 'utf8');
const permissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
];
for (const permission of permissions) {
  const tag = `<uses-permission android:name="${permission}" />`;
  if (!manifest.includes(`android:name="${permission}"`)) {
    manifest = manifest.replace('<application', `    ${tag}\n    <application`);
  }
}

const appTag = manifest.match(/<application\\b([^>]*)>/);
if (!appTag) throw new Error('AndroidManifest.xml has no application element.');
let appAttributes = appTag[1];
for (const [name, value] of [
  ['android:allowBackup', 'false'],
  ['android:usesCleartextTraffic', 'false'],
  ['android:enableOnBackInvokedCallback', 'true'],
]) {
  const escaped = name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&');
  const re = new RegExp(`\\s${escaped}="[^"]*"`);
  if (re.test(appAttributes)) appAttributes = appAttributes.replace(re, ` ${name}="${value}"`);
  else appAttributes += ` ${name}="${value}"`;
}
manifest = manifest.replace(appTag[0], `<application${appAttributes}>`);
await writeFile(manifestPath, manifest);

const stringsPath = path.join(app, 'src/main/res/values/strings.xml');
let strings = await readFile(stringsPath, 'utf8');
if (/<string name="app_name">[\\s\\S]*?<\\/string>/.test(strings)) {
  strings = strings.replace(/<string name="app_name">[\\s\\S]*?<\\/string>/, '<string name="app_name">AKAA PHARMACY</string>');
} else {
  strings = strings.replace('</resources>', '    <string name="app_name">AKAA PHARMACY</string>\\n</resources>');
}
await writeFile(stringsPath, strings);

const res = path.join(app, 'src/main/res');
await mkdir(path.join(res, 'drawable'), { recursive: true });
await mkdir(path.join(res, 'mipmap-anydpi-v26'), { recursive: true });
const foreground = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#FFFFFFFF"
        android:pathData="M42,16h24v26h26v24H66v26H42V66H16V42h26z" />
</vector>
`;
await writeFile(path.join(res, 'drawable/ic_launcher_foreground.xml'), foreground);

const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
await writeFile(path.join(res, 'mipmap-anydpi-v26/ic_launcher.xml'), adaptive);
await writeFile(path.join(res, 'mipmap-anydpi-v26/ic_launcher_round.xml'), adaptive);

const colorsPath = path.join(res, 'values/colors.xml');
let colors = '';
try { colors = await readFile(colorsPath, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
if (!colors) colors = '<?xml version="1.0" encoding="utf-8"?>\\n<resources>\\n</resources>\\n';
if (!colors.includes('name="ic_launcher_background"')) {
  colors = colors.replace('</resources>', '    <color name="ic_launcher_background">#078B50</color>\\n</resources>');
}
await writeFile(colorsPath, colors);

console.log('Configured AKAA PHARMACY Android permissions, privacy-safe backup settings, app label and green pharmacy launcher icon.');
