const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'web/public/index.html'), 'utf8');

test('M-6: legacy accent #20639b is fully gone from the setup page', () => {
  assert.doesNotMatch(html, /#20639b/i);
});

test('M-6: setup page uses design tokens #1a73e8 (primary) and #1456b8 (primary-strong)', () => {
  assert.match(html, /#1a73e8/);
  assert.match(html, /#1456b8/);
});

test('M-6: submit CTA is a pill (border-radius: 999px)', () => {
  assert.match(html, /id="server_url_submit"/);
  assert.match(html, /border-radius:\s*999px/);
});

test('M-6: URL input uses radius-input 8px', () => {
  assert.match(html, /input\s*\{[^}]*border-radius:\s*8px/);
});

test('M-6: setup card uses radius-card 12px', () => {
  assert.match(html, /main\s*\{[^}]*border-radius:\s*12px/s);
});

test('M-6: safe-area padding mechanism retained', () => {
  assert.match(html, /env\(safe-area-inset-top\)/);
  assert.match(html, /env\(safe-area-inset-right\)/);
  assert.match(html, /env\(safe-area-inset-bottom\)/);
  assert.match(html, /env\(safe-area-inset-left\)/);
});

test('M-6: touch targets meet 48px', () => {
  assert.match(html, /min-height:\s*48px/);
});

test('P-02: light-mode submit button uses the AA-contrast page-local token', () => {
  assert.match(html, /--setup-button-bg:\s*#1967d2/);
  const buttonStart = html.search(/\n {6}button \{\n {8}align-items/);
  assert.ok(buttonStart !== -1, 'button rule not found');
  const buttonRule = html.slice(buttonStart, html.indexOf('}', buttonStart));
  assert.match(buttonRule, /background: var\(--setup-button-bg\)/);
  assert.doesNotMatch(buttonRule, /#1a73e8/);
  assert.match(html, /#1a73e8/, 'other #1a73e8 uses must remain');
});