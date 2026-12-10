// C-7 (full-ui-architect-spec §2): login card + 404 contract.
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

test('C-7: login error uses the danger summary recipe; 404 is style-free', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const loginHtml = read('web/templates/login.html');
  const renderLogin = sourceBetween(server, /fn render_login/, /fn render_calendar/);

  assert.match(renderLogin, /class="login-error"/);
  assert.match(renderLogin, /fa-exclamation-circle/);
  assert.match(renderLogin, /role="alert"/);
  assert.match(renderLogin, /aria-live="assertive"/);
  assert.doesNotMatch(renderLogin, /ui-state-error|ui-widget loginerrors/);

  // The last inline-style leaks on the server are gone.
  assert.doesNotMatch(server, /style="color: #1a73e8/);
  assert.doesNotMatch(server, /style="margin-top: 20px/);
  assert.match(server, /class="notfound-return"/);

  // Regression: the mirror stays style-free too.
  assert.doesNotMatch(loginHtml, /style="/);
});

test('C-7: login card restyle lives in the token layer', () => {
  const less = read('assets/less/caldaver.less');

  const base = cssBlock(less, '.loginform');
  assert.match(base, /width:\s*400px/);
  assert.doesNotMatch(base, /430px/);

  assert.match(
    less,
    /\.loginform \{[^}]*border-radius:\s*var\(--caldaver-radius-card\)[^}]*box-shadow:\s*var\(--caldaver-shadow-elev-1\)/
  );

  // Stacked labels at ALL widths.
  assert.match(less, /\.form-horizontal \.form-group \{[^}]*grid-template-columns:\s*1fr/);
  assert.match(less, /\.form-horizontal \.control-label \{[^}]*text-align:\s*left/);

  const logo = cssBlock(less, '.login-logo');
  assert.match(logo, /max-width:\s*220px/);
  assert.match(logo, /max-height:\s*48px/);

  assert.match(less, /\.notfound-return-wrap \{[^}]*var\(--caldaver-space-5\)/);
  assert.match(less, /\.notfound-return \{[\s\S]*?var\(--caldaver-color-primary\)/);
});