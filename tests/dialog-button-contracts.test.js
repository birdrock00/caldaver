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

// ---------------------------------------------------------------------------
// T-3: calendar modify dialog — [data-primary] migration, button reorder,
// danger zone leaves the button pane, tabs become disclosures, stacked form
// labels, native color companion (architect-spec §2.5, §2.8, §3 T-3).
// ---------------------------------------------------------------------------
test('T-3: dialog button contracts — [data-primary], reorder, disclosures, color field', () => {
  const appJs = read('assets/js/app/app.js');
  const modifyDust = read('assets/templates/calendar_modify_dialog.dust');
  const modifyBlock = sourceBetween(appJs,
    /var calendar_modify_dialog = function calendar_modify_dialog/,
    /var calendar_delete_dialog = function calendar_delete_dialog/);
  // [data-primary] infrastructure exists in the dialog factory
  const factory = sourceBetween(appJs, /var show_dialog = function show_dialog/, /var open_event_edit_dialog/);
  assert.match(factory, /cd-enter-target/);
  assert.match(factory, /\[data-primary\]/);
  // modify dialog: Cancel before Save, no destructive button in the pane
  assert.ok(modifyBlock.indexOf("'cancel'") < modifyBlock.indexOf("'save'"));
  assert.doesNotMatch(modifyBlock, /btn-icon-calendar-delete/);
  assert.doesNotMatch(modifyBlock, /'text': t\('labels', 'deletecalendar'\)/);
  // delete moved into the template danger zone, wired from JS
  assert.match(modifyDust, /calendar-delete-trigger/);
  assert.match(modifyBlock, /calendar-delete-trigger/);
  // no tabs remain in this dialog
  assert.doesNotMatch(modifyDust, /data-toggle="tab"/);
  assert.match(modifyDust, /<details[^>]*id="tabs-share"[^>]*class="[^"]*dialog-disclosure|<details[^>]*class="[^"]*dialog-disclosure"[^>]*id="tabs-share"/);
  // color field: native color companion, text input keeps wire name
  const basic = read('assets/templates/calendar_basic_form_part.dust');
  assert.match(basic, /input type="color"/);
  assert.doesNotMatch(basic, /<\/p>\s*<\/a>/); // stray </p> fixed
});
// ---------------------------------------------------------------------------
// T-4: calendar delete dialog — alert-style confirm recipe (architect-spec
// §3 T-4): structured confirm body, no invalid <p><div> nesting, danger
// button with a specific verb ("Delete", not "Yes"), Cancel as Enter target.
// ---------------------------------------------------------------------------
test('T-4: calendar delete dialog is an alert-style confirm', () => {
  const appJs = read('assets/js/app/app.js');
  const del = read('assets/templates/calendar_delete_dialog.dust');
  assert.match(del, /class="delete_confirm_body"/);
  assert.doesNotMatch(del, /<p>\s*<div class="calendar_color"/); // invalid nesting gone
  assert.match(del, /confirm-icon-chip/);
  const delBlock = sourceBetween(appJs,
    /var calendar_delete_dialog = function calendar_delete_dialog/,
    /var shared_calendar_remove_dialog/);
  assert.match(delBlock, /cd-btn-danger/);
  assert.match(delBlock, /cd-enter-target/);
  assert.doesNotMatch(delBlock, /t\('labels', 'yes'\)/); // specific verb, not "Yes"
});

// ---------------------------------------------------------------------------
// T-5: recurrent-event delete chooser — Cancel button + danger split
// (architect-spec §3 T-5): destructive-first order, "Delete all" danger,
// explicit Cancel as the safe Enter target, alert-recipe chip in the dust.
// ---------------------------------------------------------------------------
test('T-5: recurrent delete chooser has Cancel and a danger split', () => {
  const appJs = read('assets/js/app/app.js');
  const recBlock = sourceBetween(appJs,
    /var event_delete_recurrent_dialog = function event_delete_recurrent_dialog/,
    /var modify_event_handler/);
  assert.match(recBlock, /'text': t\('labels', 'cancel'\)/);        // third button
  assert.match(recBlock, /cd-btn-danger/);                          // all-repetitions danger
  assert.ok(recBlock.indexOf("'cancel'") > recBlock.indexOf('delete_all_repetitions')); // Cancel trails
  const rec = read('assets/templates/event_delete_recurrent_dialog.dust');
  assert.match(rec, /confirm-icon-chip/);
});

// ---------------------------------------------------------------------------
// T-7: replace native window.confirm() for event delete (and the styled
// replacement for contact delete) — architect-spec §3 T-7: generic
// confirm_dialog template + show_confirm factory; the Capacitor dial path
// in cardsjs must NOT regress.
// ---------------------------------------------------------------------------
test('T-7: show_confirm replaces window.confirm for event and contact delete', () => {
  const appJs = read('assets/js/app/app.js');
  assert.doesNotMatch(appJs, /window\.confirm\(t\('labels', 'deleteevent'\)/);
  assert.match(appJs, /var show_confirm = function show_confirm/);
  const confirmDust = read('assets/templates/confirm_dialog.dust');
  assert.match(confirmDust, /id="confirm_dialog"/);
  assert.match(confirmDust, /confirm_body/);
  const cardsJs = read('web/templates/parts/cardsjs.html');
  assert.doesNotMatch(cardsJs, /window\.confirm\('Delete '/);
  assert.match(cardsJs, /showStyledConfirm|confirmDeleteDialog/);   // styled replacement exists
  assert.match(cardsJs, /okButtonTitle:\s*'Dial'/);                  // Capacitor dial path NOT regressed
});
