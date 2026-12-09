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

// Matches the customer storefront's existing green, white Rx-cross and red x logo.
const foreground = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
  '    android:width="108dp" android:height="108dp"',
  '    android:viewportWidth="64" android:viewportHeight="64">',
  '    <path android:fillColor="#FFFFFFFF" android:pathData="M24,8h16v16h16v16H40v16H24V40H8V24h16z" />',
  '    <path android:fillColor="#FF078B50" android:pathData="M26.5,23.5h5.1c4.2,0 6.4,2.2 6.4,5.5s-2.2,5.6-6.4,5.6h-2.7v6.9h-2.4z M31.5,32.5c2.7,0 4.1,-1.1 4.1,-3.5s-1.4,-3.4 -4.1,-3.4h-2.6v6.9z" />',
  '    <path android:fillColor="#FFC82E24" android:pathData="M29,43h2.7l3.9,5.5 3.8,-5.5h2.8l-5.2,7.3 5.5,7.7h-2.8l-4.1,-5.9 -4.1,5.9h-2.8l5.5,-7.7z" />',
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

// Capacitor already supplies ic_launcher_background.xml. Update that resource
// in place so we do not define the same Android resource twice.
const backgroundPath = path.join(values, 'ic_launcher_background.xml');
let backgroundXml = '';
try { backgroundXml = await readFile(backgroundPath, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
if (backgroundXml) {
  const start = backgroundXml.indexOf('<color name="ic_launcher_background">');
  if (start >= 0) {
    const end = backgroundXml.indexOf('</color>', start);
    if (end < 0) throw new Error('The Android launcher background colour is malformed.');
    backgroundXml = backgroundXml.slice(0, start) + '<color name="ic_launcher_background">#078B50</color>' + backgroundXml.slice(end + '</color>'.length);
  } else {
    backgroundXml = backgroundXml.replace('</resources>', '    <color name="ic_launcher_background">#078B50</color>' + NL + '</resources>');
  }
  await writeFile(backgroundPath, backgroundXml);
} else {
  const colorsPath = path.join(values, 'colors.xml');
  let colors = '';
  try { colors = await readFile(colorsPath, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (!colors) colors = '<?xml version="1.0" encoding="utf-8"?>' + NL + '<resources>' + NL + '</resources>' + NL;
  if (!colors.includes('name="ic_launcher_background"')) {
    colors = colors.replace('</resources>', '    <color name="ic_launcher_background">#078B50</color>' + NL + '</resources>');
  }
  await writeFile(colorsPath, colors);
}

console.log('Configured AKAA PHARMACY Android permissions, privacy-safe backup settings, app label and branded adaptive launcher icon.');
