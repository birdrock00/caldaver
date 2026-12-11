// Round-1 FIX-PLAN-ROUND1.md Item 8 (audit F-07, P1): the shared navbar()
// emitted the two mobile calendar toolbar actions (Choose date, More) on
// EVERY page regardless of the `active` parameter it already receives —
// on phones they leaked into contacts/mail/preferences (dumps 19/25/27/33).
// Desktop was safe only by CSS accident (mobile-only show rules). The fix
// gates the markup in both renderers plus a CSS backstop. Calendar page
// markup is unchanged; the leaked controls are the only loss elsewhere.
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

const server = read('rust/crates/caldaver-server/src/lib.rs');
const navbarFn = sourceBetween(server,
  /fn navbar\(state: &AppState, session: &Session, active: &str\) -> String/,
  /\nfn bottom_tabs\(/);

test('F-07: the Rust navbar emits calendar toolbar actions only when active == "calendar"', () => {
  // The format string references a computed placeholder, not the raw <li>s
  assert.match(navbarFn, /\{toolbar_actions\}/);
  assert.match(navbarFn, /toolbar_actions = if active == "calendar"/);

  // Both toolbar ids live inside the calendar-only branch
  const branchStart = navbarFn.indexOf('toolbar_actions = if active == "calendar" {');
  assert.notEqual(branchStart, -1);
  const branchEnd = navbarFn.indexOf('} else {', branchStart);
  assert.notEqual(branchEnd, -1);
  const branch = navbarFn.slice(branchStart, branchEnd);
  assert.match(branch, /mobile_calendar_date_action/);
  assert.match(branch, /mobile_calendar_more_action/);
  assert.match(branch, /mobile-calendar-toolbar-action/);

  // Nothing else in the fn hardcodes the toolbar ids outside the branch
  const outside = navbarFn.slice(0, branchStart) + navbarFn.slice(branchEnd);
  assert.doesNotMatch(outside, /mobile_calendar_date_action|mobile_calendar_more_action/);
});

test('F-07: the Twig navbar wraps the same two actions in a calendar conditional', () => {
  const navbar = read('web/templates/parts/navbar.html');
  const actions = sourceBetween(navbar,
    /<ul class="nav navbar-nav navbar-right topbar-actions" id="usermenu">/,
    /class="prefs"/);

  const ifIdx = actions.search(/\{%\s*if active_section\|default\('calendar'\) == 'calendar' %\}/);
  const endifIdx = actions.search(/\{%\s*endif %\}/);
  assert.notEqual(ifIdx, -1, 'missing calendar conditional around toolbar actions');
  assert.notEqual(endifIdx, -1, 'missing endif for the calendar conditional');
  assert.ok(ifIdx < endifIdx);

  const dateIdx = actions.indexOf('mobile_calendar_date_action');
  const moreIdx = actions.indexOf('mobile_calendar_more_action');
  assert.ok(dateIdx > ifIdx && dateIdx < endifIdx, 'date action outside conditional');
  assert.ok(moreIdx > ifIdx && moreIdx < endifIdx, 'more action outside conditional');
});

test('F-07: a CSS backstop hides the actions outside the calendar page', () => {
  const mobileLess = read('assets/less/caldaver-mobile.less');
  assert.match(mobileLess,
    /body:not\(\.caldaver-calendar-page\) \.mobile-calendar-toolbar-action \{\s*display: none !important;/);
});