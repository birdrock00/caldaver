const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const activity = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/club/exampleapp/caldaver/MainActivity.java'),
  'utf8'
);

test('M-02: MainActivity registers a back-press callback that exits at the root screen', () => {
  assert.match(activity, /import androidx\.activity\.OnBackPressedCallback;/);
  assert.match(activity, /getOnBackPressedDispatcher\(\)\.addCallback/);
  assert.match(activity, /OnBackPressedCallback/);
  assert.match(activity, /canGoBack\(\)/, 'post-setup WebView history must be navigable via Back');
  assert.match(activity, /finish\(\)/, 'Back at the root screen must exit the app');
});