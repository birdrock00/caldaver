// C-1 (full-ui-architect-spec §2): navbar unification contract.
// Static mirror/renderer convergence checks — no server required.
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

test('C-1: navbar user-menu and section-menu have a dismiss handler in both renderers', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const navbarHtml = read('web/templates/parts/navbar.html');

  assert.match(server, /function wireUserMenuDismiss/);
  assert.match(navbarHtml, /function wireUserMenuDismiss/);

  const handler = sourceBetween(navbarHtml, /function wireUserMenuDismiss/, /\n\}\)\(\);/);
  assert.match(handler, /Escape/);
  assert.match(handler, /\.open = false/);
  assert.match(handler, /focus\(\)/);
  assert.match(handler, /aria-expanded/);

  // Kept pin (ui-regressions.test.js): the legacy open-class is never revived.
  assert.doesNotMatch(navbarHtml, /class="mobile-calendar-open"/);
});

test('C-1: topbar loading spinner announces itself', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const navbarHtml = read('web/templates/parts/navbar.html');

  for (const [name, source] of [['lib.rs', server], ['navbar.html', navbarHtml]]) {
    const tag = source.match(/<p[^>]*id="loading"[^>]*>/);
    assert.ok(tag, `${name}: missing #loading tag`);
    assert.match(tag[0], /role="status"/, `${name}: #loading needs role="status"`);
    assert.match(tag[0], /aria-live="polite"/, `${name}: #loading needs aria-live="polite"`);
  }
});

test('C-1: one unified active-state block, token-based', () => {
  const less = read('assets/less/caldaver.less');

  const unified = less.match(
    /\.app-nav-item\.active,\s*\.contacts-nav-item\.active,\s*\.mail-account-tab\.active,\s*\.mobile-section-menu-list > a\.active,\s*\.mobile-section-menu > summary\.active,\s*\.caldaver-bottom-tab\.active\s*\{[^}]*\}/
  );
  assert.ok(unified, 'missing unified active-state selector block');
  assert.match(unified[0], /background:\s*var\(--caldaver-color-primary-soft\)/);
  assert.match(unified[0], /color:\s*var\(--caldaver-color-primary-strong\)/);

  assert.doesNotMatch(cssBlock(less, '.app-nav-item'), /#001d35|#c2e7ff/);
  assert.doesNotMatch(cssBlock(less, '.mail-account-tab'), /#d3e3fd/);
});

test('C-1: active desktop section links carry aria-current in both renderers', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const appnavHtml = read('web/templates/parts/appnav.html');

  const appnavRust = sourceBetween(server, /fn appnav\(/, /fn sidebrand\(/);
  assert.match(appnavRust, /aria-current/);
  assert.match(appnavHtml, /aria-current/);

  const mobileLinks = sourceBetween(server, /fn mobile_links\(/, /fn mobile_calendar_menu_script\(/);
  assert.match(mobileLinks, /aria-current/);
});