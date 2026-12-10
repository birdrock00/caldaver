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
// T-2 (VARIANT A): account dialog field grouping — Server/Credentials/Mail
// <h3> headings carrying data-account-field, error banner relocated above the
// fields, refresh interval as a <select>, and the unconditional JS hardening
// (setRequired selector without input tag, scrollIntoView on error).
// ---------------------------------------------------------------------------
test('T-2: account dialog groups fields under scoped headings with select refresh interval', () => {
  const preferences = read('web/templates/preferences.html');
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  // audit T-2 regexes: section headings carry the scope attribute
  assert.match(preferences, /<h3[^>]*>[\s\S]*data-account-field="dav"/);
  assert.match(preferences, /<h3[^>]*>[\s\S]*data-account-field="email"/);
  assertRustContains(server, '<h3 class="account-dialog-section" data-account-field="dav"');
  // error banner sits above the fields, under the type chooser
  assert.ok(preferences.indexOf('id="mail_account_error"') < preferences.indexOf('id="account_label"'));
  // refresh interval is a select with the same name/id
  assert.match(preferences, /<select id="account_refresh_interval"[^>]*name="refresh_interval_minutes"/);
  assert.match(server, /<select id="account_refresh_interval"[^>]*name="refresh_interval_minutes"/);
  // JS hardening (unconditional half)
  const js = read('web/templates/parts/mailaccountjs.html');
  assert.match(js, /\[name="refresh_interval_minutes"\]/);
  assert.doesNotMatch(js, /input\[name="refresh_interval_minutes"\]/);
  assert.match(js, /scrollIntoView/);
});