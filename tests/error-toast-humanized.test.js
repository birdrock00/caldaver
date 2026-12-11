// Round-1 FIX-PLAN-ROUND1.md Item 9 (audit F-08, P1): the calendar partial
// error toast interpolated the raw CalDAV error — a calendar UUID (href tail),
// the HTTP status, and the protocol message incl. internal URLs (dump 04) —
// and a failed load still rendered "Nothing on your calendar. Tap + to add
// an event." via the count-driven empty state. The toast is humanized (no
// raw protocol data in user-facing text), a calendar-load-failed body state
// gets its own copy that wins over the empty state, and the empty watcher
// recovers on the next successful render.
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

const appJs = read('assets/js/app/app.js');
const toastFn = sourceBetween(appJs,
  /var show_calendar_partial_errors = function show_calendar_partial_errors/,
  /var send_form = function send_form/);

test('F-08: the partial-error toast never exposes protocol data', () => {
  // Raw HTTP status / protocol message must not appear anywhere in the toast
  // builder any more (they used to be concatenated into the freeow body).
  assert.doesNotMatch(toastFn, /entry\.status/);
  assert.doesNotMatch(toastFn, /entry\.message/);

  // The freeow call arguments carry only humanized copy + the display name
  const freeowCall = toastFn.match(/\$\('#popup'\)\.freeow\(([\s\S]*?)\);/);
  assert.ok(freeowCall, 'missing freeow toast call');
  assert.doesNotMatch(freeowCall[1], /\bhref\b|trimmed|\blabel\b/);
  assert.match(freeowCall[1], /Couldn't load some events/);
  assert.match(freeowCall[1], /couldn't be loaded|couldn\\'t be loaded|couldn’t be loaded/i);

  // The calendar name resolves to a display name with a generic fallback
  assert.match(toastFn, /one of your calendars/);
  // De-duplication survives the rewrite
  assert.match(toastFn, /calendar_partial_error_keys/);
  // Failure is announced to the rest of the UI
  assert.match(toastFn, /calendar-load-failed/);
});

test('F-08: the empty-state watcher respects the failed-load state', () => {
  const mobileJs = read('assets/js/app/mobile.js');
  const watcher = sourceBetween(mobileJs,
    /function watchCalendarEmpty\(\)/,
    /function wireQuickChips\(\)/);
  // Failed load: do not claim the calendar is empty
  assert.match(watcher, /calendar-load-failed/);
  // Recovery: visible events remove the failed marker
  assert.match(watcher, /classList\.remove\('calendar-load-failed'\)|classList\.remove\("calendar-load-failed"\)/);
});

test('F-08: a failed load shows distinct copy that beats the empty state', () => {
  const mobileLess = read('assets/less/caldaver-mobile.less');
  assert.match(mobileLess,
    /body\.calendar-load-failed #calendar_view::after \{[\s\S]*?content: "Some events couldn't be loaded\./);
  // The combined-class override guarantees failed copy wins over empty copy
  assert.match(mobileLess,
    /body\.calendar-load-failed\.calendar-empty #calendar_view::after/);
});