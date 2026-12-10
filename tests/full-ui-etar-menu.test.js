// C-2 (full-ui-architect-spec §2): Etar view popup keyboard model contract.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function sourceBetween(source, startPattern, endPattern) {
  const start = source.search(startPattern);
  assert.notEqual(start, -1, `missing source start ${startPattern}`);
  const tail = source.slice(start);
  const end = tail.search(endPattern);
  assert.notEqual(end, -1, `missing source end ${endPattern}`);
  return tail.slice(0, end);
}

test('C-2: Etar popup implements the ARIA menu keyboard model', () => {
  const mobile = read('assets/js/app/mobile.js');

  const handler = sourceBetween(mobile, /function wireEtarPopupKeys/, /\n  function /);
  assert.match(handler, /ArrowDown/);
  assert.match(handler, /ArrowUp/);
  assert.match(handler, /Home/);
  assert.match(handler, /End/);
  assert.match(handler, /Escape/);
  assert.match(handler, /tabindex/);
  assert.match(handler, /focus\(\)/);
  assert.match(handler, /#mobile_calendar_more_action/);

  // The handler must be wired, not just defined.
  assert.match(mobile, /wireEtarPopupKeys\(\)/);
});

test('C-2: overflow trigger announces menu semantics in both renderers', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const navbarHtml = read('web/templates/parts/navbar.html');

  for (const [name, source] of [['lib.rs', server], ['navbar.html', navbarHtml]]) {
    const tag = source.match(/<button[^>]*id="mobile_calendar_more_action"[^>]*>/);
    assert.ok(tag, `${name}: missing #mobile_calendar_more_action button`);
    assert.match(tag[0], /aria-haspopup="menu"/, `${name}: trigger needs aria-haspopup="menu"`);
    assert.match(tag[0], /aria-expanded="false"/, `${name}: trigger needs aria-expanded="false"`);
  }
});