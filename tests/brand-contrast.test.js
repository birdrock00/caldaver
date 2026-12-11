// Round-1 FIX-PLAN-ROUND1.md Item 18 (audit F-20, H-01/H-02 brand contrast):
// the mobile calendar chrome was white-on-teal at 2.17:1 / 2.26:1 (fails AA
// text 4.5:1 and the 3:1 non-text bar). The teal is re-branded to a darker
// AA-compliant token; blue stays the UI primary. The teal existed only in the
// <=900px mobile block, so desktop is untouched by design. Contrast ratios
// are computed here from the token hexes (no deps) so the contract can never
// silently regress to a failing pair.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function hexToRgb(hex) {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  assert.ok(m, `not a 6-digit hex: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(m[1].slice(i - 1, i + 1), 16));
}

// WCAG 2.x relative luminance + contrast ratio
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(hexA, hexB) {
  const la = luminance(hexA);
  const lb = luminance(hexB);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function token(tokensLess, name) {
  const m = tokensLess.match(new RegExp('--caldaver-' + name + ':\\s*(#[0-9a-fA-F]{6})\\s*;'));
  assert.ok(m, `missing token --caldaver-${name}`);
  return m[1];
}

test('F-20: brand tokens exist and pass WCAG AA against white', () => {
  const tokensLess = read('assets/less/tokens.less');
  const brand = token(tokensLess, 'calendar-brand');
  const onBrand = token(tokensLess, 'on-calendar-brand');
  const pressed = token(tokensLess, 'calendar-brand-pressed');

  // White text on the brand surface (topbar title, FAB icon): AA text 4.5:1
  // and the 3:1 non-text bar both apply to the icon.
  assert.ok(contrast(onBrand, brand) >= 4.5,
    `white-on-brand contrast ${contrast(onBrand, brand).toFixed(2)} < 4.5`);
  assert.ok(contrast(onBrand, brand) >= 3.0);
  // Pressed shade keeps the same guarantee (state feedback stays readable)
  assert.ok(contrast(onBrand, pressed) >= 4.5,
    `white-on-pressed contrast ${contrast(onBrand, pressed).toFixed(2)} < 4.5`);
});

test('F-20: mobile topbar and FAB use the brand tokens, not the failing teals', () => {
  const mobileLess = read('assets/less/caldaver-mobile.less');
  // Scope to the Etar block: the overlay-time FAB display:none rule earlier
  // in the file shares the selector.
  const etar = mobileLess.slice(mobileLess.indexOf('// Etar calendar surface.'));

  const topbar = etar.match(/\.caldaver-topbar\.navbar\s*\{[\s\S]*?\n    \}/);
  assert.ok(topbar, 'missing topbar rule');
  assert.match(topbar[0], /background:\s*var\(--caldaver-calendar-brand\)/);
  assert.doesNotMatch(topbar[0], /#41c3b1/i);
  // The translucent day-label color (worse than solid white) is replaced by
  // the solid on-brand token
  assert.match(mobileLess, /#mobile_calendar_toolbar_day\s*\{[\s\S]*?color:\s*var\(--caldaver-on-calendar-brand\)/);

  const fab = etar.match(/#shortcut_add_event\.create-event-button\s*\{[\s\S]*?\n    \}/);
  assert.ok(fab, 'missing FAB rule');
  assert.match(fab[0], /background:\s*var\(--caldaver-calendar-brand\)/);
  assert.match(fab[0], /i\s*\{\s*color:\s*var\(--caldaver-on-calendar-brand\)/);
  assert.match(fab[0], /&:active\s*\{\s*background:\s*var\(--caldaver-calendar-brand-pressed\)/);
  assert.doesNotMatch(fab[0], /#1dc1ab|#19aa97/i);
});

test('F-20: the failing teals are gone from the mobile chrome rules (decorative use allowed)', () => {
  const mobileLess = read('assets/less/caldaver-mobile.less');
  // Only the decorative week-number teal may remain (not a contrast failure;
  // noted in the fix plan as intentionally left as-is this round). Strip the
  // week-number rule, then no failing literal may survive anywhere.
  let scan = mobileLess;
  // Decorative week-number teal (pinned as-is by etar-mobile-parity.test.js)
  scan = scan.replace(/#calendar_view \.fc-month-view \.fc-week-number,[\s\S]*?\}\n/, '');
  // Decorative active-view accent (plan: left as-is this round)
  scan = scan.replace(/\.etar-calendar-view\.active\s*\{[\s\S]*?\n    \}/, '');
  // Event-colour fallbacks behind var(--caldaver-fc-event-color, ...)
  scan = scan.replace(/var\(--caldaver-fc-event-color, #41c3b1\)/gi, '');
  const literals = scan.match(/#41c3b1|#1dc1ab|#19aa97/gi) || [];
  assert.deepEqual(literals, [], `unexpected literal teal remaining: ${literals.join(', ')}`);
});