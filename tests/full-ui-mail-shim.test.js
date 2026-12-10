// D1 (qa-report-phase2 §5.4): the runtime mail partial's `$` is a vanilla
// querySelector shim (mailjs.html:18-20) — no jQuery methods may be called
// on `$()` results. commit 0cb48b80 introduced `$('#mail_refresh').attr(...)`
// which throws on every inbox load and blanks the panel.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

// Strip fetch-Response usages (e.g. `response.text()`) that share a method
// name with jQuery but are not called on a `$()` result. We only flag
// `<expr>).<method>(` where the expression directly contains `$(`. The
// method list excludes real Element methods (focus, blur, remove, append,
// prepend, before, after, click, …) so native DOM calls are not flagged.
const JQUERY_ONLY = /\$\([^)]*\)\s*\.(attr|css|on|addClass|removeClass|toggleClass|val|html|find|trigger|data|prop|show|hide)\s*\(/g;

function jqueryOnlyOnDollar(source) {
  const hits = [];
  source.replace(JQUERY_ONLY, (match) => {
    hits.push(match);
    return match;
  });
  return hits;
}

test('D1: mailjs partial never calls jQuery-only methods on the shim $', () => {
  const mailjs = read('web/templates/parts/mailjs.html');

  // The shim itself must stay a bare querySelector wrapper.
  assert.match(mailjs, /function \$\(selector\) \{\s*return document\.querySelector\(selector\);/);

  const hits = jqueryOnlyOnDollar(mailjs);
  assert.deepEqual(
    hits,
    [],
    `jQuery-only call(s) on the shim $: ${hits.join(', ')}`
  );
});

test('D1: aria-busy refresh handler exists in shim-safe form', () => {
  const mailjs = read('web/templates/parts/mailjs.html');

  // The C-8 contract (aria-busy toggle on #mail_refresh) must survive the
  // fix — assert the toggle exists via setAttribute or classList.
  assert.match(
    mailjs,
    /\$\('#mail_refresh'\)[\s\S]{0,120}(setAttribute\('aria-busy'|classList\.)/,
    '#mail_refresh aria-busy toggle missing or not shim-safe'
  );
});

test('D1: other phase-2 partials stay shim-safe too', () => {
  for (const file of ['web/templates/parts/mailmessagejs.html', 'web/templates/parts/cardsjs.html']) {
    const hits = jqueryOnlyOnDollar(read(file));
    assert.deepEqual(hits, [], `${file}: jQuery-only call(s) on shim $: ${hits.join(', ')}`);
  }
});