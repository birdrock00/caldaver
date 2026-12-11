// Round-1 FIX-PLAN-ROUND1.md Item 10 (audit H-01/H-02 + F-23 fragment, P1):
// icon-only buttons had no accessible names (TalkBack read PUA glyphs:
// prefs wrench, refresh buttons, dialog button icons) and the event form
// inputs carried name= but no id=, so form_element_start's <label for=...>
// never associated (empty EditText names on device). The datepicker proxy
// input was still focus-openable (IME pops, dump 02). ARIA/id additions are
// visually inert; the form wire protocol (name=) is unchanged.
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
const appJs = read('assets/js/app/app.js');

test('H-01: icon-only buttons in the Rust renderer carry accessible names', () => {
  // Prefs wrench anchor: aria-label on the anchor, glyph hidden from AT
  const prefs = server.match(/<a class="prefs" href="\/preferences"[^>]*>[\s\S]*?<\/a>/);
  assert.ok(prefs, 'missing prefs anchor');
  assert.match(prefs[0], /aria-label="Preferences"/);
  assert.match(prefs[0], /<i[^>]*aria-hidden="true"/);

  // mobile_links() icons are decorative (the section icon is a {icon}
  // placeholder rendered per link; calendar + caret + placeholder = 3 in source)
  const mobileLinks = sourceBetween(server, /fn mobile_links\(active: &str\) -> String/, /fn mobile_calendar_menu_script\(/);
  const iconTags = mobileLinks.match(/<i class="fa [^"]*"[^>]*>/g) || [];
  assert.ok(iconTags.length >= 3, 'expected calendar + section icons in mobile_links');
  for (const tag of iconTags) {
    assert.match(tag, /aria-hidden="true"/, `icon missing aria-hidden: ${tag}`);
  }

  // Contacts / mail refresh buttons name themselves
  assert.match(server, /id="contacts_refresh"[^>]*aria-label="Refresh"/);
  assert.match(server, /id="mail_refresh"[^>]*aria-label="Refresh mail"/);
});

test('H-01: dialog button icon spans are hidden from assistive tech', () => {
  const icons = sourceBetween(appJs,
    /var add_button_icons = function add_button_icons/,
    /\n\/\*/);
  assert.match(icons, /prepend\('<span class="ui-button-icon-primary ui-icon '\+ j \+'"[^>]*aria-hidden="true"/);
});

test('H-02: event form inputs carry ids matching their label for= values', () => {
  const form = read('assets/templates/event_basic_form_part.dust');
  // form_element_start renders <label for="{for}">; the matching input must
  // carry the same id so the association exists. The time inputs share their
  // date-group label (no separate for= exists for start_time/end_time), so
  // they only need the id for the label-association pattern and autofill.
  for (const id of ['summary', 'location', 'start_date', 'end_date']) {
    assert.match(form, new RegExp(`for="${id}"`), `missing label for=${id}`);
    assert.match(form, new RegExp(`id="${id}"`), `missing input id=${id}`);
  }
  for (const id of ['start_time', 'end_time']) {
    assert.match(form, new RegExp(`id="${id}"`), `missing input id=${id}`);
  }
  // Wire protocol untouched: name= attributes still present
  for (const name of ['summary', 'location', 'start_date', 'start_time', 'end_date', 'end_time']) {
    assert.match(form, new RegExp(`name="${name}"`), `missing name=${name}`);
  }

  // Built template bundle carries the ids (npm run build:templates output;
  // dustc escapes the quotes inside its JS string literals)
  const templates = read('assets/templates/templates.js');
  assert.match(templates, /id=\\+"summary\\+"/);
  assert.match(templates, /id=\\+"start_time\\+"/);
});

test('H-02/F-23: the datepicker proxy input is readonly and non-focus-openable', () => {
  const datepicker = read('assets/templates/datepicker_button.dust');
  const input = datepicker.match(/<input[^>]*id="datepicker_fullcalendar"[^>]*>/);
  assert.ok(input, 'missing datepicker proxy input');
  assert.match(input[0], /readonly/);
  assert.match(input[0], /tabindex="-1"/);
  assert.match(input[0], /aria-hidden="true"/);

  // The init must not auto-open on focus; programmatic show() still drives it
  const init = sourceBetween(appJs, /\$\('#datepicker_fullcalendar'\) \.datepicker\(\{/, /\}\)/);
  assert.match(init, /showOn: 'none'/);
});