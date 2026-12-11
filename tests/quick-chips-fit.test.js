// Round-1 FIX-PLAN-ROUND1.md Item 6 (audit F-03, P1): five fixed chips in a
// no-scrollbar overflow-x row render the last chip ("This month") as a 16px
// sliver at 363dp with no partial-chip affordance. Sizing alone cannot fit
// ~410dp of labeled content, so the fix is layout: the row wraps to a second
// line in portrait — every chip fully visible, 44dp targets intact. Landscape
// keeps one row (all five fit). Desktop chips are display:none (pinned in
// caldaver.less); tests/full-ui-quick-chips.test.js C-6 stays green.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function ruleBlock(source, selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{[^}]*\\}');
  const match = source.match(re);
  assert.ok(match, `missing rule for ${selector}`);
  return match[0];
}

const mobileLess = read('assets/less/caldaver-mobile.less');

test('F-03: the quick-chip row wraps so no chip is clipped to a sliver', () => {
  const chipsRow = ruleBlock(mobileLess, '.calendar-quick-chips');
  assert.match(chipsRow, /flex-wrap:\s*wrap/);
  // The overflow-x row stays as a harmless fallback for narrow landscape
  assert.match(chipsRow, /overflow-x:\s*auto/);
});

test('F-03: chips keep their fixed size and 44dp touch targets', () => {
  const chip = ruleBlock(mobileLess, '.calendar-quick-chip');
  assert.match(chip, /flex:\s*0 0 auto/);
  assert.match(chip, /min-height:\s*44px/);
});