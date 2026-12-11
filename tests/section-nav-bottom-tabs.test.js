// Round-1 FIX-PLAN-ROUND1.md Item 7 (audit F-06 + H-03, P1): section
// switching on phones moves from the top-right corner into the bottom thumb
// arc by restoring the shared bottom tab bar (Calendar/Contacts/Mail/
// Preferences) on ALL four sections. The Twig renderer already includes the
// partial; the gaps were (a) the Rust server (deployed path) never rendering
// the nav and (b) the calendar page's Etar block hiding it. Desktop is
// protected: .caldaver-bottom-tabs is display:none by default and only
// flexes <=900px (judge-verdict M-001 desktop guard stays).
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
const mobileLess = read('assets/less/caldaver-mobile.less');
const etar = mobileLess.slice(mobileLess.indexOf('// Etar calendar surface.'));

test('F-06: the Rust renderer has a bottom_tabs nav mirroring the Twig partial', () => {
  assert.match(server, /fn bottom_tabs\(active: &str\) -> String/);
  const fn = sourceBetween(server, /fn bottom_tabs\(active: &str\) -> String/, /\nfn /);
  assert.match(fn, /<nav class="caldaver-bottom-tabs" aria-label="Sections">/);
  // Same four tabs, icons and data-section hooks as bottom_bar.html
  // (the Rust fn builds them from a tuple table: data-section="{name}")
  for (const fragment of [
    'data-section="{name}"',
    '("calendar", "/", "fa-calendar", "Calendar")',
    '("cards", "/cards", "fa-book", "Contacts")',
    '("mail", "/mail", "fa-envelope", "Mail")',
    '("preferences", "/preferences", "fa-cog", "Preferences")',
    'fa {icon}',
    'aria-current=\\"page\\"',
  ]) {
    assert.ok(fn.includes(fragment), `bottom_tabs missing ${fragment}`);
  }
});

test('F-06: every section page renders the bottom tabs with its own active state', () => {
  const calendar = sourceBetween(server, /fn render_calendar\(/, /fn render_cards\(/);
  const cards = sourceBetween(server, /fn render_cards\(/, /fn render_mail\(/);
  const mail = sourceBetween(server, /fn render_mail\(/, /fn render_mail_read\(/);
  const prefs = sourceBetween(server, /fn render_preferences\(/, /fn preferences_accounts_section\(/);

  assert.match(calendar, /bottom_tabs\(\s*"calendar"\s*\)|bottom_tabs\("calendar"\)/);
  assert.match(cards, /bottom_tabs\("cards"\)/);
  assert.match(mail, /bottom_tabs\("mail"\)/);
  assert.match(prefs, /bottom_tabs\("preferences"\)/);
});

test('F-06: the section menu gains a Preferences fallback entry', () => {
  const mobileLinks = sourceBetween(server, /fn mobile_links\(active: &str\) -> String/, /fn mobile_calendar_menu_script\(/);
  assert.match(mobileLinks, /\("preferences", "\/preferences", "fa-cog", "Preferences"\)/);
});

test('F-06: the Etar block stops hiding the tab bar and clears space for it', () => {
  // Hide-list rule keeps the other three hidden but no longer the tabs
  const hideList = etar.match(/#mobile_bottom_bar,[^}]*\{[^}]*\}/);
  assert.ok(hideList, 'missing mobile quick-action hide-list rule');
  assert.doesNotMatch(hideList[0], /\.caldaver-bottom-tabs/,
    'the shared tab bar must not be hidden on the calendar page (F-06)');
  assert.match(hideList[0], /#mobile_bottom_bar/);
  assert.match(hideList[0], /#mobile_fab_add/);
  assert.match(hideList[0], /\.mobile-drawer-toggle/);
  assert.match(hideList[0], /display: none !important/);

  // Content clears the 56dp bar + safe area; FAB clears the bar too
  assert.match(etar, /#content \{[^}]*padding-bottom: ~"calc\(56px \+ env\(safe-area-inset-bottom\)\)" !important/);
  assert.match(etar, /#shortcut_add_event\.create-event-button \{[\s\S]*?bottom: ~"calc\(72px \+ env\(safe-area-inset-bottom\)\)"/);
});

test('F-06: Twig parity — section menu lists Preferences, bottom-bar partial unchanged', () => {
  const navbar = read('web/templates/parts/navbar.html');
  const sectionMenu = sourceBetween(navbar, /<nav class="mobile-section-menu-list"/, /<\/nav>/);
  assert.match(sectionMenu, /generate\('preferences'\)/);
  assert.match(sectionMenu, /fa-cog/);
  assert.match(sectionMenu, /labels\.preferences/);

  const bottomBar = read('web/templates/parts/bottom_bar.html');
  assert.match(bottomBar, /<nav class="caldaver-bottom-tabs" aria-label="Sections">/);
});

test('F-06: desktop protection — the tab component stays hidden above the phone breakpoint', () => {
  // Base rule (outside any media query) keeps the component display:none;
  // only the <=900px rules flex it.
  const baseIdx = mobileLess.search(/\.caldaver-bottom-tabs \{/);
  assert.notEqual(baseIdx, -1);
  const baseRule = mobileLess.slice(baseIdx, mobileLess.indexOf('}', baseIdx));
  assert.match(baseRule, /display:\s*none/);
  assert.doesNotMatch(mobileLess.slice(0, baseIdx), /@media[^{]*\{\s*[^}]*\.caldaver-bottom-tabs \{[^}]*display:\s*flex/);
});