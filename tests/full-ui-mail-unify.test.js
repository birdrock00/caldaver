// C-8 (full-ui-architect-spec §2): mail inbox unify contract — empty states
// converge on the mirror recipe, one reader-toolbar system, compose footer
// safe-area, refresh aria-busy.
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

test('C-8: mail inbox empty states converge on the mirror recipe', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const region = sourceBetween(server, /fn render_mail\(/, /fn render_mail_read/);

  const emptyTag = region.match(/<div id="mail_empty"[^>]*>/);
  assert.ok(emptyTag, 'missing #mail_empty');
  assert.match(emptyTag[0], /class="[^"]*empty-state/);
  assert.match(region, /mail-empty-add-account/);
  assert.match(region, /href="\/preferences"/);

  assert.match(region, /id="mail_compose_empty"/);

  // Copy honesty: the loading string appears exactly once.
  const occurrences = region.match(/Checking the IMAP server/g) || [];
  assert.equal(occurrences.length, 1);

  const loadingTag = region.match(/<div id="mail_loading"[^>]*>/);
  assert.ok(loadingTag, 'missing #mail_loading');
  assert.match(loadingTag[0], /aria-live="polite"/);

  const errorTag = region.match(/<div id="mail_error"[^>]*>/);
  assert.ok(errorTag, 'missing #mail_error');
  assert.match(errorTag[0], /role="alert"/);
  assert.match(errorTag[0], /aria-live="assertive"/);

  for (const id of ['mail_empty', 'mail_loading', 'mail_no_messages', 'mail_error', 'mail_rows']) {
    assert.match(region, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});

test('C-8: reader toolbar + compose footer share one system', () => {
  const less = read('assets/less/caldaver.less');

  const nav = cssBlock(less, '.mail-reader-toolbar-nav');
  assert.match(nav, /border-radius:\s*var\(--caldaver-radius-input\)/);

  // One icon-button system: 40px desktop controls.
  const toolbar = cssBlock(less, '.mail-reader-toolbar');
  assert.match(toolbar, /width:\s*40px/);
  assert.match(toolbar, /height:\s*40px/);

  // Mobile compose footer: sticky + safe-area inside the 900px media block.
  const mediaStart = less.indexOf('@media (max-width: 900px)');
  assert.notEqual(mediaStart, -1);
  const mobileBlock = less.slice(mediaStart);
  assert.match(
    mobileBlock,
    /\.mail-compose-footer[\s\S]*?position:\s*sticky[\s\S]*?env\(safe-area-inset-bottom\)/
  );
});

test('C-8: refresh button announces busy state; empty-state compose is wired', () => {
  const mailJs = read('web/templates/parts/mailjs.html');

  assert.match(mailJs, /aria-busy/);
  assert.match(
    mailJs,
    /getElementById\('mail_compose_empty'\)[\s\S]{0,300}openComposeScreen/
  );
});