// C-9 (full-ui-architect-spec §2): contacts cleanup contract — dead muted
// nav items removed, rich empty state converged, view-switch aria-pressed
// sync, muted CSS retired.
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

function tableHeaderSpans(source) {
  const header = source.match(/class="contacts-table-header">([\s\S]*?)<\/div>/);
  assert.ok(header, 'missing .contacts-table-header');
  return (header[1].match(/<span/g) || []).length;
}

test('C-9: dead muted nav items removed and empty state converged', () => {
  const server = read('rust/crates/caldaver-server/src/lib.rs');
  const cardsHtml = read('web/templates/cards.html');
  const cardsRust = sourceBetween(server, /fn render_cards/, /\nfn render_mail\(/);

  for (const [name, source] of [['lib.rs render_cards()', cardsRust], ['cards.html', cardsHtml]]) {
    assert.doesNotMatch(source, /contacts-nav-item muted/, `${name}: dead muted nav items must be gone`);
    // The removed items' icons/labels are gone too (the table header keeps a
    // "Labels" column span, so plain /Labels/ is not assertable here).
    assert.doesNotMatch(source, /Frequent/, `${name}: Frequent item must be gone`);
    assert.doesNotMatch(source, /fa-history/, `${name}: Frequent icon must be gone`);
    assert.doesNotMatch(source, /fa-tags/, `${name}: Labels nav icon must be gone`);

    assert.match(source, /id="contacts_empty_create"/, `${name}: empty-state create button`);
    assert.match(source, /empty-state/, `${name}: empty-state family class`);
    assert.match(source, /fa-user-plus/, `${name}: empty-state icon`);

    assert.match(source, /id="contact_count_nav"/);
    assert.match(source, /id="contact_create"/);
    assert.match(source, /data-view="list"/);
    assert.match(source, /data-view="cards"/);
    assert.equal(tableHeaderSpans(source), 6, `${name}: table header must keep 6 spans`);
  }
});

test('C-9: view switch syncs aria-pressed and muted CSS is gone', () => {
  const cardsJs = read('web/templates/parts/cardsjs.html');
  const less = read('assets/less/caldaver.less');

  const setView = sourceBetween(cardsJs, /function setContactView/, /\n  function /);
  assert.match(setView, /aria-pressed/);

  assert.doesNotMatch(less, /\.contacts-nav-item\.muted/);
  assert.match(
    less,
    /\.contacts-view-switch button\.active \{[^}]*var\(--caldaver-color-primary-soft\)/
  );
});