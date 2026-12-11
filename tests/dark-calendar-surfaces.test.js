// Round-1 FIX-PLAN-ROUND1.md Item 5 (audit F-05, P1): in dark mode the
// calendar page stayed light — the Etar mobile block hardcodes light
// surfaces (#fafafa/#fff/#eee, plus !important hexes) at id-level
// specificity that the token-based dark block in caldaver.less cannot win.
// The fix re-declares every hardcoded surface with design tokens inside a
// prefers-color-scheme: dark block nested in the SAME <=900px media region,
// so light theme and desktop pixels are unchanged.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

const mobileLess = read('assets/less/caldaver-mobile.less');
const etarStart = mobileLess.indexOf('// Etar calendar surface.');
assert.notEqual(etarStart, -1, 'missing Etar block anchor');
const etarRegion = mobileLess.slice(etarStart);

const darkStart = etarRegion.search(/@media \(prefers-color-scheme: dark\)/);
const darkSection = darkStart === -1 ? '' : etarRegion.slice(darkStart);

test('F-05: a dark-mode block exists, scoped to the mobile calendar page', () => {
  assert.notEqual(darkStart, -1, 'missing prefers-color-scheme: dark block in caldaver-mobile.less');
  assert.match(darkSection, /@media \(prefers-color-scheme: dark\) \{\s*body\.caldaver-calendar-page \{/);
});

test('F-05: the dark block re-declares the hardcoded Etar surfaces with tokens', () => {
  // Page background + text
  assert.match(darkSection, /body\.caldaver-calendar-page \{[\s\S]*?background:\s*var\(--caldaver-color-bg\)/);
  assert.match(darkSection, /body\.caldaver-calendar-page \{[\s\S]*?color:\s*var\(--caldaver-color-text\)/);
  // Calendar surface
  assert.match(darkSection, /#calendar_view \{[\s\S]*?background:\s*var\(--caldaver-color-bg-elevated\)/);
  // Agenda rows beat the light rule's !important at equal specificity
  assert.match(darkSection, /\.fc-list-item \{[\s\S]*?background:\s*var\(--caldaver-color-bg-elevated\)\s*!important/);
  assert.match(darkSection, /\.fc-list-heading td \{[\s\S]*?background:\s*var\(--caldaver-color-bg-elevated\)/);
  assert.match(darkSection, /\.fc-list-heading td \{[\s\S]*?border-color:\s*var\(--caldaver-color-border\)/);
  // Muted heading/axis text tokens
  assert.match(darkSection, /\.fc-list-heading-main[\s\S]*?color:\s*var\(--caldaver-color-text-muted\)/);
  assert.match(darkSection, /\.fc-axis \{[\s\S]*?color:\s*var\(--caldaver-color-text-muted\)/);
  assert.match(darkSection, /\.fc-axis \{[\s\S]*?background:\s*var\(--caldaver-color-bg-hover\)/);
  // Month view surfaces
  assert.match(darkSection, /\.fc-month-view \{[\s\S]*?background:\s*var\(--caldaver-color-/);
  assert.match(darkSection, /\.fc-other-month[\s\S]*?background:\s*var\(--caldaver-color-surface-sunken\)\s*!important/);
});

test('F-05: the dark block stays inside the <=900px media region (desktop guard)', () => {
  const darkIdx = mobileLess.search(/@media \(prefers-color-scheme: dark\)/);
  assert.notEqual(darkIdx, -1, 'missing dark block');

  // Brace-depth scan (skipping // comments): at the dark block the depth must
  // be exactly 1 — nested inside the single @media (max-width: 900px) region
  // that wraps the Etar block — not at top level.
  let depth = 0;
  let lineComment = false;
  for (let i = 0; i < darkIdx; i += 1) {
    const ch = mobileLess[i];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (ch === '/' && mobileLess[i + 1] === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
  }
  assert.equal(depth, 1, 'dark block must be nested inside the max-width:900px media block');
});

test('F-05: light theme and desktop stylesheets keep their own dark handling', () => {
  const desktopLess = read('assets/less/caldaver.less');
  // The pre-existing token-based dark block is untouched by this fix
  assert.match(desktopLess, /@media \(prefers-color-scheme: dark\) \{/);
  // The Etar light block still carries the original light palette anchors
  assert.match(etarRegion, /background:\s*#fafafa/);
  assert.match(etarRegion, /#calendar_view \.fc-list-item \{[\s\S]*?background:\s*#fff !important/);
});