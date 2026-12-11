// Round-1 FIX-PLAN-ROUND1.md Item 2 (audit F-02, P0): the event delete
// confirmation must not render raw i18n keys. The deployed dictionary
// (translations_json in the Rust server) lacked labels.deleteevent and the
// recurrence-dialog keys, and t() returns the raw "domain.key" on a miss —
// the gibberish seen in dump 15. These tests pin the dictionary entries, the
// t_safe fallback guard, and the confirm copy.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function sourceBetween(source, startPattern, endPattern) {
  const start = source.search(startPattern);
  assert.notEqual(start, -1, `missing source start ${startPattern}`);
  const tail = source.slice(start);
  const end = tail.search(endPattern);
  assert.notEqual(end, -1, `missing source end ${endPattern}`);
  return tail.slice(0, end);
}

test('F-02: deployed dictionary carries the event-delete keys the UI asks for', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  // Labels used by event_delete_confirm / event_delete_recurrent_dialog
  assert.ok(server.includes('"labels.deleteevent"'), 'missing labels.deleteevent');
  assert.ok(server.includes('"labels.delete_only_this_repetition"'), 'missing labels.delete_only_this_repetition');
  assert.ok(server.includes('"labels.delete_all_repetitions"'), 'missing labels.delete_all_repetitions');
  // Message with the %title% substitution token
  assert.ok(server.includes('"messages.deleteevent_confirm"'), 'missing messages.deleteevent_confirm');
  assert.ok(server.includes('%title%'), 'missing %title% token');
  // Recurrence dialog info keys (previously missing -> raw-key gibberish)
  assert.ok(server.includes('"messages.info_delete_recurrent_event"'), 'missing messages.info_delete_recurrent_event');
  assert.ok(server.includes('"messages.info_delete_recurrent_event_first_instance"'),
    'missing messages.info_delete_recurrent_event_first_instance');
});

test('F-02: event delete confirm uses the templated message, never raw key + "?"', () => {
  const appJs = read('assets/js/app/app.js');
  const confirmBlock = sourceBetween(appJs,
    /var event_delete_confirm = function event_delete_confirm/,
    /var event_delete_proceed = function event_delete_proceed/);

  // The old copy: t('labels','deleteevent') + '?' — must be gone
  assert.doesNotMatch(confirmBlock, /t\('labels', 'deleteevent'\) \+ '\?'/);
  // New copy: templated confirm message with the event name substituted
  assert.match(confirmBlock, /deleteevent_confirm/);
  assert.match(confirmBlock, /%title%/);
  // Event name flows into the message (summary, with a generic fallback)
  assert.match(confirmBlock, /data\.summary/);
  // Title goes through the guarded translator with an English fallback
  assert.match(confirmBlock, /t_safe\('labels', 'deleteevent'/);
});

test('F-02: t_safe falls back to English when the dictionary misses a key', () => {
  const appJs = read('assets/js/app/app.js');
  const safeBlock = sourceBetween(appJs,
    /var t_safe = function t_safe/,
    /\nvar [a-z_]+ = function|\n\$\(|\n\/\*\*/);

  // Pattern contract: the guard compares the translation result against the
  // raw full key that t() returns on a miss, and yields the fallback instead.
  assert.match(safeBlock, /fallback/);
  assert.match(safeBlock, /\bt\(/);
  assert.match(safeBlock, /full_key|domain \+ '\.' \+ key/);

  // Behavioral check: exercise the guard logic against a miss and a hit.
  // t() returns "domain.key" verbatim when CaldaverConf.i18n lacks the key.
  const t = sourceBetween(appJs, /var t = function t/, /\n\};/) + '\n};';
  const sandbox = new Function('CaldaverConf', 'return (function() {' +
    t + '\n' + safeBlock + '\nreturn { t: t, t_safe: t_safe }; })()');
  const { t_safe } = sandbox({ i18n: { 'labels.save': 'Save' } });
  assert.equal(t_safe('labels', 'missing_key', {}, 'English fallback'), 'English fallback');
  assert.equal(t_safe('labels', 'save', {}), 'Save');
});

test('F-02: recurrence delete dialog title is guarded too', () => {
  const appJs = read('assets/js/app/app.js');
  const recBlock = sourceBetween(appJs,
    /var event_delete_recurrent_dialog = function event_delete_recurrent_dialog/,
    /var modify_event_handler = function modify_event_handler/);
  assert.match(recBlock, /t_safe\('labels', 'deleteevent'/);
  assert.doesNotMatch(recBlock, /title: t\('labels', 'deleteevent'\)/);
});