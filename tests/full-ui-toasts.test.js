// C-10 (full-ui-architect-spec §2): toast unification on the #popup freeow
// hook — mounts in all shells, showPopup helper in the JS partials, unified
// toast DOM + mobile placement.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

const MOUNT = /id="popup" class="freeow freeow-top-right"/;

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

test('C-10: all four shells expose the freeow toast mount', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');

  const mailRegion = sourceBetween(server, /fn render_mail\(/, /fn render_mail_read/);
  const mailReadRegion = sourceBetween(server, /fn render_mail_read/, /fn render_preferences/);
  const cardsRegion = sourceBetween(server, /fn render_cards/, /\nfn render_mail\(/);
  assert.match(mailRegion, MOUNT, 'render_mail missing #popup mount');
  assert.match(mailReadRegion, MOUNT, 'render_mail_read missing #popup mount');
  assert.match(cardsRegion, MOUNT, 'render_cards missing #popup mount');

  // The calendar shell keeps its existing mount (calendar_bottom).
  const calendarBottom = sourceBetween(server, /fn calendar_bottom/, /fn translations_json/);
  assert.match(calendarBottom, MOUNT);

  for (const file of ['web/templates/mail.html', 'web/templates/mail_message.html', 'web/templates/cards.html']) {
    assert.match(read(file), MOUNT, `${file} missing #popup mount`);
  }
});

test('C-10: mail/cards partials define the showPopup helper', () => {
  for (const file of [
    'web/templates/parts/mailjs.html',
    'web/templates/parts/mailmessagejs.html',
    'web/templates/parts/cardsjs.html'
  ]) {
    const partial = read(file);
    assert.match(partial, /function showPopup/, `${file}: missing showPopup helper`);
    assert.match(partial, /popup_error/, `${file}: missing popup_error class`);
    assert.match(partial, /popup_success/, `${file}: missing popup_success class`);
    assert.match(partial, /role['"],\s*['"]status|role.{0,10}status/, `${file}: toast needs role=status`);
  }
});

test('C-10: toast DOM recipe + mobile placement', () => {
  const less = read('assets/less/caldaver.less');
  const appJs = read('assets/js/app/app.js');

  assert.match(less, /\.toast-glyph/);
  assert.match(less, /\.freeow \.icon \{[^}]*display:\s*none/);
  assert.match(less, /\.freeow[\s\S]*calc\(64px \+ env\(safe-area-inset-top\)\)/);

  const showError = sourceBetween(appJs, /var show_error =/, /var show_success/);
  assert.match(showError, /template:/);
  assert.match(showError, /fa-exclamation-circle/);

  const showSuccess = sourceBetween(appJs, /var show_success =/, /var should_ignore_event_load_error/);
  assert.match(showSuccess, /template:/);
  assert.match(showSuccess, /fa-check-circle/);
});