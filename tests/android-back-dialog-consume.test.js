// Round-1 FIX-PLAN-ROUND1.md Item 3 (audit F-09, P1): Android BACK must let
// the web layer close open dialogs/popups before stepping history. The native
// gate previously did web.canGoBack() ? goBack() : finish() unconditionally,
// so BACK under an open dialog destroyed the dialog and could log the user
// out (dump-00b incident). Root-exit behavior must be preserved (pinned by
// tests/android-back-exits-root.test.js, which stays unmodified).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('F-09: MainActivity consults the web layer before stepping history', () => {
  const activity = read('android/app/src/main/java/club/exampleapp/caldaver/MainActivity.java');

  // The native handler asks the page whether an overlay consumed the press
  assert.match(activity, /evaluateJavascript/);
  assert.match(activity, /CaldaverAndroidBack/);
  assert.match(activity, /consumeBack/);

  // Root-exit fallbacks preserved (android-back-exits-root.test.js contract)
  assert.match(activity, /canGoBack\(\)/);
  assert.match(activity, /finish\(\)/);
});

test('F-09: app.js exports CaldaverAndroidBack.consumeBack over the overlay closer', () => {
  const appJs = read('assets/js/app/app.js');
  assert.match(appJs, /window\.CaldaverAndroidBack = \{/);
  const exportBlock = appJs.match(/window\.CaldaverAndroidBack = \{[\s\S]*?\};/);
  assert.ok(exportBlock, 'missing CaldaverAndroidBack export');
  assert.match(exportBlock[0], /consumeBack: function\(\)/);
  // Delegates to the existing overlay/dialog closer, not a reimplementation
  assert.match(exportBlock[0], /close_open_overlay_or_menu\(\)/);
});