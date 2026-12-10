const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function sourceBetween(source, startRe, endRe) {
  const m = source.match(startRe);
  assert.ok(m, `missing start marker: ${startRe}`);
  const rest = source.slice(m.index);
  const e = rest.match(endRe);
  assert.ok(e, `missing end marker: ${endRe}`);
  return rest.slice(0, e.index);
}

// ---------------------------------------------------------------------------
// App-wide polish (design-language §3.2): inline style="..." attributes
// bypass the --caldaver-* token layer by definition. The login page (Twig
// mirror + Rust render_login) and the About modal (mobile.js) still carry
// them; the styles must move into token-based CSS classes instead.
// ---------------------------------------------------------------------------

test('polish: login markup carries no inline style attributes (mirror + Rust)', () => {
  const login = read('web/templates/login.html');
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  assert.doesNotMatch(login, /style="/);
  const renderLogin = sourceBetween(server, /fn render_login/, /fn render_calendar/);
  assert.doesNotMatch(renderLogin, /style="/);
});

test('polish: About modal markup carries no inline style attributes', () => {
  const mobile = read('assets/js/app/mobile.js');
  const about = sourceBetween(mobile, /function wireAboutTrigger/, /function escapeHtml/);
  assert.doesNotMatch(about, /style="/);
});

test('polish: de-inlineed login/About styles live in the token layer', () => {
  const less = read('assets/less/caldaver.less');
  const mobile = read('assets/js/app/mobile.js');
  const about = sourceBetween(mobile, /function wireAboutTrigger/, /function escapeHtml/);
  // Logo sizing moved out of the <img style="..."> attribute.
  assert.match(less, /\.login-logo\s*\{[^}]*max-width:\s*220px/);
  // Password row positioning + toggle button chrome moved to classes.
  assert.match(less, /\.login-password-wrap\s*\{[^}]*position:\s*relative/);
  assert.match(less, /\.login-pw-toggle\s*\{[^}]*position:\s*absolute/);
  // Both toggles (mirror #login_pw_toggle, Rust #toggle_password) share the class.
  assert.match(read('web/templates/login.html'), /class="login-pw-toggle"/);
  assert.match(sourceBetween(read('rust/crates/caldaver-server/src/lib.rs'), /fn render_login/, /fn render_calendar/), /class="login-pw-toggle"/);
  // About modal title/meta rows use classes instead of inline styles.
  assert.match(about, /class="caldaver-about-title"/);
  assert.match(about, /class="caldaver-about-meta"/);
  assert.match(less, /\.caldaver-about-title\s*\{/);
  assert.match(less, /\.caldaver-about-meta\s*\{/);
});