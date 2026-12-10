// C-3 (full-ui-architect-spec §2): calendar sidebar card recipe contract.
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

test('C-3: shared-calendars card drops BS3 panel vocabulary in both renderers', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const sidebarHtml = read('web/templates/parts/sidebar.html');
  const sidebarRust = sourceBetween(
    server,
    /fn calendar_sidebar\(\) -> String \{/,
    /\nfn calendar_bottom/
  );

  for (const [name, source] of [['sidebar.html', sidebarHtml], ['lib.rs calendar_sidebar()', sidebarRust]]) {
    assert.doesNotMatch(source, /panel panel-default|panel-heading|panel-title|panel-body/, `${name}: BS3 panel vocabulary must be gone`);
    assert.match(source, /shared-calendars-title/, `${name}: missing .shared-calendars-title`);
    assert.match(source, /shared-calendars-body/, `${name}: missing .shared-calendars-body`);
    assert.match(source, /id="shared_calendar_list"/);
    assert.match(source, /class="block calendar_list shared_calendars calendar-sidebar-section"/);
    assert.match(source, /id="shared_calendar_add"[\s\S]*fa-plus/);
    assert.match(source, /id="toggle_all_shared_calendars"/);
    assert.match(source, /<ul class="fa-ul">/);
    assert.match(source, /calendar-list-loading/);
    assert.match(source, /class="pseudobutton/);
  }
});

test('C-3: sidebar card CSS is token-based and the cog is touch-visible', () => {
  const less = read('assets/less/caldaver.less');
  const lessMobile = read('assets/less/caldaver-mobile.less');

  const card = cssBlock(less, '.calendar-sidebar-section');
  assert.match(card, /border-radius:\s*var\(--caldaver-radius-card\)/);
  assert.match(card, /border:\s*1px solid var\(--caldaver-color-border\)/);
  assert.doesNotMatch(card, /#[0-9a-fA-F]{3}/);

  assert.match(
    lessMobile,
    /@media \(hover:\s*none\)[\s\S]*?\.cfg\s*\{[\s\S]*?opacity:\s*1/
  );
});