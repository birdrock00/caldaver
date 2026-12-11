// C-6 (full-ui-architect-spec §2): quick-chips port contract — mobile-only,
// aria-pressed toggle semantics, no tablist misuse, Etar hide-list amended.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function cssBlock(source, selector) {
  const start = source.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `missing CSS block for ${selector}`);
  const blockStart = source.indexOf('{', start);
  const blockEnd = source.indexOf('\n}', blockStart);
  assert.notEqual(blockEnd, -1, `missing CSS block end for ${selector}`);
  return source.slice(blockStart + 1, blockEnd);
}

function sourceBetween(source, startPattern, endPattern) {
  const start = source.search(startPattern);
  assert.notEqual(start, -1, `missing source start ${startPattern}`);
  const tail = source.slice(start);
  const end = tail.search(endPattern);
  assert.notEqual(end, -1, `missing source end ${endPattern}`);
  return tail.slice(0, end);
}

test('C-6: chips are ported to the live renderer with toggle semantics', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const calendar = read('web/templates/calendar.html');
  const renderCalendar = sourceBetween(server, /fn render_calendar/, /\nfn render_cards/);

  for (const [name, source] of [['lib.rs render_calendar()', renderCalendar], ['calendar.html', calendar]]) {
    assert.match(source, /calendar-quick-chip/, `${name}: chips must be ported`);
    assert.match(source, /aria-pressed="false"/, `${name}: chips need aria-pressed`);
    assert.match(source, /role="group"/, `${name}: chips wrapper needs role="group"`);
    for (const quick of ['today', 'tomorrow', 'week', 'next-week', 'month']) {
      assert.match(source, new RegExp(`data-quick="${quick}"`), `${name}: missing data-quick="${quick}"`);
    }
    assert.doesNotMatch(source, /role="tab"/, `${name}: tab role misuse must be gone`);
  }

  assert.doesNotMatch(calendar, /role="tablist"/);
});

test('C-6: wireQuickChips toggles aria-pressed and resets on view render', () => {
  const mobile = read('assets/js/app/mobile.js');

  const handler = sourceBetween(mobile, /function wireQuickChips/, /function decorateEvents/);
  assert.match(handler, /aria-pressed/);
  assert.doesNotMatch(handler, /aria-selected/);
  assert.match(handler, /'viewRender\.cdchips'/);
  // Jump logic kept.
  assert.match(handler, /gotoDate/);
  assert.match(handler, /applyView/);
});

test('C-6: chips are mobile-only and no longer in the Etar hide-list', () => {
  const less = read('assets/less/caldaver.less');
  const lessMobile = read('assets/less/caldaver-mobile.less');

  assert.match(less, /\.calendar-quick-chips\s*\{\s*display:\s*none;/);

  const etarBlock = sourceBetween(lessMobile, /\/\/ Etar calendar surface\./, /\n    #content \{/);
  assert.match(etarBlock, /display: none !important/);
  assert.doesNotMatch(etarBlock, /\.calendar-quick-chips/);
  assert.match(etarBlock, /#mobile_bottom_bar/);
  // [F-06 round-1] Intentionally reversed: the Etar hide-list no longer hides
  // the shared .caldaver-bottom-tabs nav (restored on all sections; see
  // tests/section-nav-bottom-tabs.test.js).
  assert.doesNotMatch(etarBlock, /\.caldaver-bottom-tabs/);
  assert.match(etarBlock, /#mobile_fab_add/);
  assert.match(etarBlock, /\.mobile-drawer-toggle/);

  // C5 44px touch-target pin kept.
  assert.match(cssBlock(lessMobile, '.calendar-quick-chip'), /min-height:\s*44px/);
});