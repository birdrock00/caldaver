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
// ---------------------------------------------------------------------------
// Round 2 (QA-ROUND1-SIGNOFF defects H-01/H-02): the deployed DOM still read
// out PUA glyphs (mobile_calendar_more_action NAF, section-menu \uf0c9 hint,
// "\uf00c Save"/"\uf014 Delete" dialog verbs, \uf0da disclosure chevrons) and
// the event form EditTexts stayed unnamed on Android WebView despite the
// round-1 label[for] pairing. The dialog-verb and disclosure glyphs came from
// CSS ::before content, which Chromium exposes as accessible text; they move
// to real <i> elements hidden from AT. The form controls get aria-label on
// the input itself — the association Android's WebView a11y tree reliably
// exposes — in addition to label[for].
// ---------------------------------------------------------------------------

const templateFiles = fs.readdirSync(path.join(root, 'assets/templates'))
  .filter(name => name.endsWith('.dust'))
  .sort();

function faIconTags(source) {
  return source.match(/<i class="fa [^"]*"[^>]*>/g) || [];
}

test('H-01 r2: every FontAwesome glyph in the Rust renderers and dust templates is aria-hidden', () => {
  const sources = [['rust/crates/caldaver-server/src/lib.rs', server]];
  for (const name of templateFiles) {
    sources.push([`assets/templates/${name}`, read(`assets/templates/${name}`)]);
  }
  for (const [where, source] of sources) {
    for (const tag of faIconTags(source)) {
      assert.match(tag, /aria-hidden="true"/,
        `${where}: decorative glyph must be hidden from AT: ${tag}`);
    }
  }
});

test('H-01 r2: no button-like element renders bare PUA glyphs as its accessible name', () => {
  const sources = [['rust/crates/caldaver-server/src/lib.rs', server]];
  for (const name of templateFiles) {
    sources.push([`assets/templates/${name}`, read(`assets/templates/${name}`)]);
  }
  const controlPattern = /<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  for (const [where, source] of sources) {
    let match;
    while ((match = controlPattern.exec(source)) !== null) {
      const [full, tag, attrs, inner] = match;
      // Visible text = inner markup minus decorative icon elements minus tags
      const visible = inner
        .replace(/<i class="fa [^"]*"[^>]*>\s*<\/i>/g, '')
        .replace(/<[^>]+>/g, '')
        .trim();
      const named = visible.length > 0
        || /aria-label="/.test(attrs)
        || /\btitle="/.test(attrs);
      assert.ok(named,
        `${where}: <${tag}> exposes only a glyph and has no accessible name: ${full.slice(0, 140)}`);
    }
  }
});

test('H-01 r2: calendar toolbar and section-menu controls stay named with hidden glyphs', () => {
  // The device dump flagged mobile_calendar_more_action as NAF and read the
  // section-menu summary's glyph as its hint (\uf0c9).
  const more = server.match(/<button[^>]*id="mobile_calendar_more_action"[^>]*>/);
  assert.ok(more, 'missing mobile_calendar_more_action button');
  assert.match(more[0], /aria-label="More"/);
  const date = server.match(/<button[^>]*id="mobile_calendar_date_action"[^>]*>/);
  assert.ok(date, 'missing mobile_calendar_date_action button');
  assert.match(date[0], /aria-label="Choose date"/);
  const sections = server.match(/<summary aria-label="Sections">(<i[^>]*>)/);
  assert.ok(sections, 'missing section-menu summary');
  assert.match(sections[1], /aria-hidden="true"/);
  // Both toolbar glyphs sit inside their named buttons and are hidden.
  const toolbar = sourceBetween(server, /mobile-calendar-toolbar-action/, /#\.to_string\(\)/);
  for (const tag of faIconTags(toolbar)) {
    assert.match(tag, /aria-hidden="true"/, `toolbar glyph missing aria-hidden: ${tag}`);
  }
});

test('H-01 r2: dialog verb and disclosure glyphs come from aria-hidden elements, not CSS content', () => {
  // CSS ::before content is exposed to Chromium's accessibility tree, so
  // TalkBack read "\uf00c Save", "\uf014 Delete" and the \uf0da chevrons.
  const less = read('assets/less/caldaver.less');
  assert.doesNotMatch(less, /content:\s*"\\f00c"/, 'Save glyph must not be CSS content');
  assert.doesNotMatch(less, /content:\s*"\\f014"/, 'Delete glyph must not be CSS content');
  assert.doesNotMatch(less, /content:\s*"\\f0da"/, 'disclosure chevron must not be CSS content');

  // The dialog verb glyphs are now prepended as real AT-hidden elements.
  assert.match(appJs, /var add_dialog_button_glyphs = function add_dialog_button_glyphs/);
  const glyphBlock = sourceBetween(appJs,
    /var add_dialog_button_glyphs = function add_dialog_button_glyphs/,
    /\n\/\*/);
  assert.match(glyphBlock, /aria-hidden="true"/);
  assert.match(glyphBlock, /fa-check/);
  assert.match(glyphBlock, /fa-trash/);
  // Both dialog factories (show_dialog + show_confirm) apply them.
  assert.equal((appJs.match(/add_dialog_button_glyphs\(/g) || []).length, 3);

  // Every dialog-disclosure <summary> carries a real hidden caret element.
  const editDialog = read('assets/templates/event_edit_dialog.dust');
  assert.equal((editDialog.match(/dialog-disclosure-caret/g) || []).length, 3);
  const modifyDialog = read('assets/templates/calendar_modify_dialog.dust');
  assert.equal((modifyDialog.match(/dialog-disclosure-caret/g) || []).length, 2);
  for (const name of ['event_edit_dialog.dust', 'calendar_modify_dialog.dust']) {
    for (const tag of faIconTags(read(`assets/templates/${name}`))) {
      assert.match(tag, /aria-hidden="true"/, `${name}: glyph missing aria-hidden: ${tag}`);
    }
  }
});

test('H-02 r2: every editable control in the event form part carries aria-label', () => {
  // label[for] + id pairing shipped in round 1 but Android WebView's a11y
  // tree still exposed the EditTexts unnamed; aria-label on the control
  // itself is the association the bridge reliably exposes.
  const form = read('assets/templates/event_basic_form_part.dust');
  const controls = form.match(/<(input|select|textarea)\b[^>]*>/g) || [];
  assert.ok(controls.length >= 8, 'expected the event form controls');
  for (const tag of controls) {
    if (/type="hidden"/.test(tag)) {
      continue;
    }
    assert.match(tag, /aria-label="/, `editable control missing aria-label: ${tag}`);
    const label = tag.match(/aria-label="([^"]*)"/);
    assert.ok(label && label[1].trim().length > 0, `empty aria-label: ${tag}`);
  }
  // Wire protocol + round-1 label pairing untouched.
  for (const id of ['summary', 'location', 'start_date', 'end_date', 'start_time', 'end_time']) {
    assert.match(form, new RegExp(`id="${id}"`), `missing input id=${id}`);
  }
});
