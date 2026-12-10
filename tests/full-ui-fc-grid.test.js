// C-4 (full-ui-architect-spec §2): FullCalendar grid tokenization contract.
// CSS-only change; asserts caldaver.less declarations.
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

test('C-4: FC grid token sweep', () => {
  const less = read('assets/less/caldaver.less');

  // Today cell wash moves from #f8fbff to the primary-soft token; the
  // .ui-state-highlight sibling selector is kept.
  assert.match(
    less,
    /#calendar_view \.fc-today,\s*#calendar_view \.ui-state-highlight \{[\s\S]*?background:\s*var\(--caldaver-color-primary-soft\)/
  );

  // Now indicator: 2px danger line + arrow (new rules; none existed before).
  const nowIndicator = less.match(/#calendar_view \.fc-now-indicator[^{]*\{[^}]*\}/);
  assert.ok(nowIndicator, 'missing .fc-now-indicator rule');
  assert.match(nowIndicator[0], /var\(--caldaver-color-danger\)/);
  assert.match(less, /border-top-width:\s*2px/);
  assert.match(
    less,
    /#calendar_view \.fc-now-indicator-line \{[\s\S]*?var\(--caldaver-color-danger\)/
  );
  assert.match(
    less,
    /#calendar_view \.fc-now-indicator-arrow \{[\s\S]*?var\(--caldaver-color-danger\)/
  );

  // Column headers: 13px/500 muted, no uppercase transform.
  const header = cssBlock(less, '#calendar_view .fc-day-header');
  assert.match(header, /font-size:\s*var\(--caldaver-font-size-sm\)/);
  assert.match(header, /font-weight:\s*500/);
  assert.doesNotMatch(header, /text-transform/);
});

test('C-4: agenda list rows get the shared recipe', () => {
  const less = read('assets/less/caldaver.less');

  // Desktop-scoped agenda rows (not the body.caldaver-calendar-page Etar
  // block): ≥48px rows with a divider-token bottom border.
  const row = less.match(/#calendar_view \.fc-list-item td \{[^}]*\}/);
  assert.ok(row, 'missing desktop #calendar_view .fc-list-item td rule');
  const minHeight = row[0].match(/min-height:\s*(\d+)px/);
  assert.ok(minHeight, 'missing min-height on agenda rows');
  assert.ok(parseInt(minHeight[1], 10) >= 48, 'agenda rows must be ≥48px');
  assert.match(row[0], /border-bottom:\s*1px solid var\(--caldaver-color-divider\)/);

  // Day heading rows: 12px/500 muted via tokens.
  const heading = less.match(/#calendar_view \.fc-list-heading td \{[^}]*\}/);
  assert.ok(heading, 'missing #calendar_view .fc-list-heading td rule');
  assert.match(heading[0], /font-size:\s*var\(--caldaver-font-size-xs\)/);
  assert.match(heading[0], /font-weight:\s*500/);
  assert.match(heading[0], /var\(--caldaver-color-text-muted\)/);
});