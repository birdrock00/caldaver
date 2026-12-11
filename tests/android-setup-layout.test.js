const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'web/public/index.html'), 'utf8');

function ruleSlice(selector) {
  const start = html.indexOf(selector + ' {');
  assert.ok(start !== -1, `missing rule ${selector}`);
  const end = html.indexOf('}', start);
  return html.slice(start, end);
}

test('C-02: setup brand text column can shrink instead of overflowing the card', () => {
  assert.match(html, /class="brand-copy"/, 'text column must carry the brand-copy class');
  const copyRule = ruleSlice('.brand-copy');
  assert.match(copyRule, /flex: 1 1 0/);
  assert.match(copyRule, /min-width: 0/);
});

test('C-02: setup logo is width-constrained relative to the card', () => {
  assert.match(ruleSlice('.brand img'), /max-width: 40%/);
});

test('C-02: brand stacks vertically on narrow viewports', () => {
  assert.match(html, /@media \(max-width: 479px\)[\s\S]*flex-direction: column/s);
});

test('C-02/M-01: page and card guard against horizontal panning', () => {
  const bodyRule = ruleSlice('body');
  assert.match(bodyRule, /overflow-x: clip/);
  const mainRule = ruleSlice('main');
  assert.match(mainRule, /overflow-x: clip/);
});

test('M-05: disclosure summary meets the 48dp touch-target minimum', () => {
  const summaryRule = ruleSlice('details.explain summary');
  assert.match(summaryRule, /min-height: 48px/);
  assert.match(summaryRule, /padding-block/);
  assert.doesNotMatch(summaryRule, /display: flex/, 'flex display drops the summary marker in Chromium');
});

test('M-05: inline explain link grows its hit box', () => {
  const linkRule = ruleSlice('details.explain a');
  // padding-block alone cannot guarantee 48dp on an inline box whose line
  // height varies by font size, so the 48px minimum height must be explicit;
  // inline-flex + align-items keeps the text visually inline while centering
  // it inside that hit box.
  assert.match(linkRule, /min-height: 48px/);
  assert.match(linkRule, /display: inline-flex/);
  assert.match(linkRule, /align-items: center/);
});

test('M-05: existing 48px input/button targets are not regressed', () => {
  assert.match(html, /min-height: 48px/);
});

test('P-05: short landscape viewports top-align the card so submit stays reachable', () => {
  assert.match(html, /@media \(max-height: 600px\) and \(orientation: landscape\)[\s\S]*align-items: flex-start/s);
});