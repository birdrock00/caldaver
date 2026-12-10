const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

// ---------------------------------------------------------------------------
// T-6: event edit dialog — tabs → native disclosure sections (architect-spec
// §2.7, §3 T-6). Three <details data-disclosure> sections replace the four
// Bootstrap-3 tabs; the JS-bound #tabs-recurrence id survives on the repeat
// <details>; the basic form part gets a datetime-split; repeat-form.js opens
// its disclosure before showing hidden controls.
// ---------------------------------------------------------------------------
test('T-6: event editor replaces tabs with disclosures', () => {
  const dust = read('assets/templates/event_edit_dialog.dust');
  assert.doesNotMatch(dust, /data-toggle="tab"/);
  assert.doesNotMatch(dust, /nav-tabs/);
  const disclosures = dust.match(/data-disclosure="(repeat|reminders|privacy)"/g) || [];
  assert.equal(disclosures.length, 3);
  assert.match(dust, /id="tabs-recurrence"/); // JS hook id preserved on <details>
  assert.doesNotMatch(dust, /applyclass="form-horizontal"/);
  // wire ids untouched
  assert.match(dust, /applyid="event_edit_form"/);
  const basic = read('assets/templates/event_basic_form_part.dust');
  assert.match(basic, /name="summary"/);
  assert.match(basic, /class="form-control autogrow"/);
  assert.match(basic, /class="datetime-split"/);
  assert.match(basic, /class="start_date/); // JS-bound classes kept
  assert.match(basic, /class="start_time/);
  assert.match(basic, /class="end_date/);
  assert.match(basic, /class="end_time/);
  // repeat-form opens its disclosure before touching hidden controls
  const rf = read('assets/js/app/repeat-form.js');
  assert.match(rf, /prop\('open', true\)/);
});