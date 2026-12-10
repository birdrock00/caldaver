const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

// T-8: design-token contract (architect-spec §2.1/§2.2/§2.3/T-8).
test('design tokens: tokens.less defines the new spacing/radius/color tokens', () => {
  const tokens = read('assets/less/tokens.less');
  // (a) spacing scale exists
  assert.match(tokens, /--caldaver-space-4:\s*16px/);
  assert.match(tokens, /--caldaver-radius-sm:\s*4px/);
  assert.match(tokens, /--caldaver-color-surface-sunken:\s*#f1f3f4/);
});

test('design tokens: tokens.less is imported by caldaver.less before any rule usage', () => {
  const less = read('assets/less/caldaver.less');
  // (b) tokens imported by caldaver.less before any rule usage
  assert.match(less, /@import\s+"tokens\.less";/);
  assert.ok(less.indexOf('@import "tokens.less";') < less.indexOf('body {'));
});

test('design tokens: Bootstrap 5 interop is mapped from caldaver tokens', () => {
  const tokens = read('assets/less/tokens.less');
  // (c) BS5 interop mapped from caldaver tokens
  assert.match(tokens, /--bs-body-bg:\s*var\(--caldaver-color-bg\)/);
  assert.match(tokens, /--bs-border-radius:\s*var\(--caldaver-radius-input\)/);
});

test('design tokens: dark additions merge into the existing dark :root block', () => {
  const less = read('assets/less/caldaver.less');
  // (d) dark additions merged into the existing dark :root block
  assert.match(less, /prefers-color-scheme:\s*dark\)[\s\S]*--caldaver-color-surface-sunken:\s*#0d1218/);
});

test('design tokens: redesigned dialog surfaces are hex-free', () => {
  const less = read('assets/less/caldaver.less');
  // (e) redesigned dialog surfaces are hex-free (contact-dialog slice)
  const cd = less.slice(less.indexOf('.contact-dialog {'), less.indexOf('.account-type-chooser'));
  assert.doesNotMatch(cd, /#[0-9a-fA-F]{3,6}\b/);
  assert.match(cd, /background:\s*var\(--caldaver-color-overlay\)/);
});