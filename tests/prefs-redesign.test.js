const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function compactRust(source) {
  return source.replace(/\s+/g, ' ').replace(/\s*\.\s*/g, '.');
}

function assertRustContains(source, snippet) {
  assert.match(compactRust(source), new RegExp(snippet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+')));
}

// ---------------------------------------------------------------------------
// T-1 (VARIANT A): preferences page restyle — sticky save bar with dirty
// indicator + Discard, section rail, fieldset ids, Accessibility/Storage
// convergence on the Rust side, danger group for disable_javascript.
// Wire protocol (input names) must stay intact.
// ---------------------------------------------------------------------------
test('T-1: prefs page has savebar, dirty indicator, rail, and section ids (mirror + Rust)', () => {
  const preferences = read('web/templates/preferences.html');
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const appJs = read('assets/js/app/app.js');
  // savebar with dirty indicator precedes the form (audit T-1 regex)
  assert.match(preferences, /<div class="prefs-savebar"[\s\S]*id="prefs_unsaved_indicator"[\s\S]*id="prefs_form"/);
  assertRustContains(server, 'class="prefs-savebar"'); // same pattern as ui-regressions helper
  assertRustContains(server, 'id="prefs_unsaved_indicator"');
  // danger group + rail + section ids
  assert.match(preferences, /id="prefs-section-advanced"[\s\S]*disable_javascript/);
  assert.match(preferences, /<nav class="prefs-rail"/);
  for (const id of ['prefs-section-general', 'prefs-section-calendars', 'prefs-section-accessibility', 'prefs-section-storage']) {
    assert.match(preferences, new RegExp(`id="${id}"`));
    assertRustContains(server, `id="${id}"`);
  }
  // wire protocol intact
  for (const n of ['disable_javascript', 'show_week_nb', 'show_now_indicator', 'date_format', 'time_format', 'weekstart']) {
    assert.match(preferences, new RegExp(`name="${n}"`));
  }
  // dirty-guard extension wired
  assert.match(appJs, /#prefs_unsaved_indicator/);
  assert.match(appJs, /prefs_discard/);
});