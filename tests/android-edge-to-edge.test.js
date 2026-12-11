const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const res = 'android/app/src/main/res';
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test('M-7: values-night/styles.xml redefines AppTheme.NoActionBar with light nav icons off', () => {
  const night = read(`${res}/values-night/styles.xml`);
  assert.match(night, /<style name="AppTheme\.NoActionBar" parent="Theme\.AppCompat\.DayNight\.NoActionBar">/);
  assert.match(night, /<item name="android:windowLightNavigationBar">false<\/item>/);
  assert.match(night, /android:statusBarColor">@color\/colorPrimaryDark/);
  assert.match(night, /android:windowBackground">@color\/windowBackground/);
  assert.match(night, /android:navigationBarColor">@color\/navigationBarColor/);
});

test('M-7: night override contains no literal hex colors (resource refs only)', () => {
  const night = read(`${res}/values-night/styles.xml`);
  assert.doesNotMatch(night, /#[0-9a-fA-F]{3,8}\b/);
});

test('M-7: the deprecated edge-to-edge opt-out is never used', () => {
  for (const file of walk(path.join(root, res))) {
    if (!file.endsWith('.xml')) continue;
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /windowOptOutEdgeToEdgeEnforcement/, file);
  }
});