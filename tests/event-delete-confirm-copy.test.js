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
  // [F-02 r2] Round-1 read data.summary directly, but event objects carry
  // the name in data.title, so the device confirm always fell back to
  // "this event" (QA-ROUND1-SIGNOFF defect 1). The name now flows through
  // the event_delete_name resolver instead.
  assert.doesNotMatch(confirmBlock, /data\.summary/);
  assert.match(confirmBlock, /event_delete_name\(data\)/);
  // Title goes through the guarded translator with an English fallback
  assert.match(confirmBlock, /t_safe\('labels', 'deleteevent'/);
});

test('F-02 r2: the confirm string embeds the event title and degrades gracefully', () => {
  const appJs = read('assets/js/app/app.js');
  const nameBlock = sourceBetween(appJs,
    /var event_delete_name = function event_delete_name/,
    /var event_delete_confirm = function event_delete_confirm/);
  const confirmBlock = sourceBetween(appJs,
    /var event_delete_confirm = function event_delete_confirm/,
    /var event_delete_proceed = function event_delete_proceed/);
  const tBlock = sourceBetween(appJs, /var t = function t/, /\n\};/) + '\n};';
  const safeBlock = sourceBetween(appJs, /var t_safe = function t_safe/,
    /\nvar [a-z_]+ = function|\n\$\(|\n\/\*\*/);

  // The resolver walks title first (the field event objects actually carry),
  // then summary (summary-only payloads), then yields empty for the generic
  // confirm copy to stand in.
  assert.match(nameBlock, /data\.title/);
  assert.match(nameBlock, /data\.summary/);

  const sandbox = new Function('CaldaverConf', 'show_confirm',
    'return (function() {' + tBlock + '\n' + safeBlock + '\n' + nameBlock +
    '\n' + confirmBlock + '\nreturn { event_delete_confirm: event_delete_confirm }; })()');
  const dict = {
    'labels.delete': 'Delete',
    'labels.deleteevent': 'Delete event',
    'messages.deleteevent_confirm': 'Delete "%title%"? This cannot be undone.',
  };
  let captured = null;
  const { event_delete_confirm } = sandbox({ i18n: dict }, (params) => { captured = params; });

  // Title-carrying event (the real event-object shape): the confirm string
  // must embed the title.
  event_delete_confirm({ title: 'QA standup', rrule: undefined });
  assert.equal(captured.title, 'Delete event');
  assert.equal(captured.message, 'Delete "QA standup"? This cannot be undone.');

  // Summary-only payload: degrades to the summary value.
  event_delete_confirm({ summary: 'Legacy summary only' });
  assert.equal(captured.message, 'Delete "Legacy summary only"? This cannot be undone.');

  // Empty title falls through to a non-empty summary.
  event_delete_confirm({ title: '', summary: 'Fallback summary' });
  assert.equal(captured.message, 'Delete "Fallback summary"? This cannot be undone.');

  // Nameless object: generic copy stands in, never an empty quoted string.
  event_delete_confirm({});
  assert.equal(captured.message, 'Delete "this event"? This cannot be undone.');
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