// C-5 (full-ui-architect-spec §2): mobile chrome tokenization + FAB pressed
// state contract.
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

test('C-5: injectStyles is token-only and geometry-preserving', () => {
  const mobile = read('assets/js/app/mobile.js');

  const slice = sourceBetween(
    mobile,
    /function injectStyles/,
    /style\.id = 'mobile_enhancements_css'/
  );

  // Zero hex literals — the dark-mode leak fix (design-language §1 C-5).
  assert.doesNotMatch(slice, /#[0-9a-fA-F]{3}/);
  assert.match(slice, /var\(--caldaver-color-primary\)/);
  assert.match(slice, /var\(--caldaver-color-overlay\)/);

  // Geometry pins kept verbatim (sidebar-fab-refactor contract).
  assert.match(slice, /min-height:56px/);
  assert.match(slice, /bottom:72px/);
  assert.match(slice, /right:16px/);
  assert.match(slice, /width:84%/);
  assert.match(slice, /max-width:320px/);
  assert.match(slice, /z-index:2400/);
  assert.match(slice, /z-index:2450/);
  assert.match(slice, /z-index:2600/);
});

test('C-5: desktop FAB gains a pressed elevation state', () => {
  const less = read('assets/less/caldaver.less');

  assert.match(
    less,
    /#shortcut_add_event\.create-event-button:active[\s\S]*?scale\(\.96\)/
  );

  // Regression guard: the pinned base block keeps its blue literal.
  const base = cssBlock(less, '#shortcut_add_event.create-event-button');
  assert.match(base, /background:\s*#1a73e8/);
});