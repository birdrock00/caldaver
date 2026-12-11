const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const res = 'android/app/src/main/res';
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test('M-2: no bitmap PNGs remain under any res/drawable* directory', () => {
  const pngs = walk(path.join(root, res))
    .filter((f) => f.includes('/drawable') && f.endsWith('.png'));
  assert.deepEqual(pngs, [], 'vector-only constraint: no bitmaps under drawable*');
});

test('M-2: splash vector mark exists with the tricolor stripes', () => {
  assert.ok(exists(`${res}/drawable/splash_logo.xml`));
  const vector = read(`${res}/drawable/splash_logo.xml`);
  assert.match(vector, /android:viewportWidth="24"/);
  assert.equal((vector.match(/<path /g) || []).length, 3);
});

test('M-2: @drawable/splash is a centered layer-list fallback, not a stretched bare vector', () => {
  assert.ok(exists(`${res}/drawable/splash.xml`));
  const layer = read(`${res}/drawable/splash.xml`);
  assert.match(layer, /<layer-list/);
  assert.match(layer, /@color\/splashBackground/);
  assert.match(layer, /@drawable\/splash_logo/);
  assert.match(layer, /android:gravity="center"/);
});

test('M-2: launch theme wires core-splashscreen AND native API 31+ splash attrs', () => {
  const styles = read(`${res}/values/styles.xml`);
  assert.match(styles, /name="windowSplashScreenBackground">@color\/splashBackground/);
  assert.match(styles, /name="windowSplashScreenAnimatedIcon">@drawable\/splash_logo/);
  assert.match(styles, /android:windowSplashScreenBackground">@color\/splashBackground/);
  assert.match(styles, /android:windowSplashScreenAnimatedIcon">@drawable\/splash_logo/);
  assert.match(styles, /android:background">@drawable\/splash</);
});

test('M-2: density/orientation splash directories are gone', () => {
  for (const dir of fs.readdirSync(path.join(root, res))) {
    assert.ok(!/^drawable-(land|port)-/.test(dir), `stale splash directory ${dir} still exists`);
  }
});