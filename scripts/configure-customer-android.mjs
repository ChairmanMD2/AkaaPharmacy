import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const NL = String.fromCharCode(10);
const android = path.join(process.cwd(), 'android');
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
  if (!manifest.includes('android:name="' + permission + '"')) {
    manifest = manifest.replace('<application', '    <uses-permission android:name="' + permission + '" />' + NL + '    <application');
  }
}

const applicationStart = manifest.indexOf('<application');
const applicationEnd = manifest.indexOf('>', applicationStart);
if (applicationStart < 0 || applicationEnd < 0) throw new Error('AndroidManifest.xml has no application element.');
let applicationTag = manifest.slice(applicationStart, applicationEnd + 1);
for (const [name, value] of [
  ['android:allowBackup', 'false'],
  ['android:usesCleartextTraffic', 'false'],
  ['android:enableOnBackInvokedCallback', 'true'],
]) {
  const attribute = new RegExp(name + '="[^"]*"');
  if (attribute.test(applicationTag)) applicationTag = applicationTag.replace(attribute, name + '="' + value + '"');
  else applicationTag = applicationTag.slice(0, -1) + ' ' + name + '="' + value + '">';
}
manifest = manifest.slice(0, applicationStart) + applicationTag + manifest.slice(applicationEnd + 1);
await writeFile(manifestPath, manifest);

const values = path.join(app, 'src/main/res/values');
await mkdir(values, { recursive: true });
const stringsPath = path.join(values, 'strings.xml');
let strings = await readFile(stringsPath, 'utf8');
const appNameStart = strings.indexOf('<string name="app_name">');
if (appNameStart >= 0) {
  const appNameEnd = strings.indexOf('</string>', appNameStart);
  if (appNameEnd < 0) throw new Error('The app_name string resource is malformed.');
  strings = strings.slice(0, appNameStart) + '<string name="app_name">AKAA PHARMACY</string>' + strings.slice(appNameEnd + '</string>'.length);
} else {
  strings = strings.replace('</resources>', '    <string name="app_name">AKAA PHARMACY</string>' + NL + '</resources>');
}
await writeFile(stringsPath, strings);

const res = path.join(app, 'src/main/res');
await mkdir(path.join(res, 'drawable'), { recursive: true });
await mkdir(path.join(res, 'mipmap-anydpi-v26'), { recursive: true });
const foreground = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
  '    android:width="108dp" android:height="108dp"',
  '    android:viewportWidth="108" android:viewportHeight="108">',
  '    <path android:fillColor="#FFFFFFFF"',
  '        android:pathData="M42,16h24v26h26v24H66v26H42V66H16V42h26z" />',
  '</vector>',
  '',
].join(NL);
await writeFile(path.join(res, 'drawable/ic_launcher_foreground.xml'), foreground);

const adaptive = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
  '    <background android:drawable="@color/ic_launcher_background" />',
  '    <foreground android:drawable="@drawable/ic_launcher_foreground" />',
  '</adaptive-icon>',
  '',
].join(NL);
await writeFile(path.join(res, 'mipmap-anydpi-v26/ic_launcher.xml'), adaptive);
await writeFile(path.join(res, 'mipmap-anydpi-v26/ic_launcher_round.xml'), adaptive);

const colorsPath = path.join(values, 'colors.xml');
let colors = '';
try { colors = await readFile(colorsPath, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
if (!colors) colors = '<?xml version="1.0" encoding="utf-8"?>' + NL + '<resources>' + NL + '</resources>' + NL;
if (!colors.includes('name="ic_launcher_background"')) {
  colors = colors.replace('</resources>', '    <color name="ic_launcher_background">#078B50</color>' + NL + '</resources>');
}
await writeFile(colorsPath, colors);

console.log('Configured AKAA PHARMACY Android permissions, privacy-safe backup settings, app label and green pharmacy launcher icon.');
