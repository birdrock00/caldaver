// Round-1 FIX-PLAN-ROUND1.md Item 4 (audit F-04, P0): the sticky dialog
// footer settled at the viewport bottom ON TOP of the scroll content and
// swallowed taps meant for the duration pills / all-day switch (one tap hit
// Cancel and destroyed the dialog). The phone event sheet becomes a flex
// column: titlebar, flexible scrolling content, footer takes its own row —
// overlap impossible by construction. Mobile-only (<=900px); desktop dialog
// styling lives in assets/less/caldaver.less and stays untouched.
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

function ruleBlock(region, selectorPattern) {
  const re = new RegExp(selectorPattern + '\\s*\\{[^}]*\\}');
  const match = region.match(re);
  assert.ok(match, `missing rule matching ${selectorPattern}`);
  return match[0];
}

const mobileLess = read('assets/less/caldaver-mobile.less');
const dialogBlock = sourceBetween(mobileLess,
  /\/\/ \[M-030 \/ M-031\] Event editor as a full-screen sheet/,
  /\/\/ \[M-033/);

test('F-04: the phone event sheet is a flex column, not a stacked 100vh block', () => {
  const dialogRule = ruleBlock(dialogBlock,
    'body \\.ui-dialog\\[aria-describedby\\]\\[aria-labelledby\\]:not\\(\\.ui-dialog-buttonset-only\\)');
  assert.match(dialogRule, /display:\s*flex\s*!important/);
  assert.match(dialogRule, /flex-direction:\s*column/);
});

test('F-04: dialog content flexes instead of a hardcoded calc(100vh - 80px)', () => {
  const contentRule = ruleBlock(dialogBlock, 'body \\.ui-dialog \\.ui-dialog-content');
  assert.match(contentRule, /flex:\s*1 1 auto/);
  assert.match(contentRule, /height:\s*auto\s*!important/);
  assert.match(contentRule, /min-height:\s*0/);
  // The hardcoded heights that caused the overlap are gone
  assert.doesNotMatch(contentRule, /calc\(100[dv]h - 80px\)/);
  // Scrolling stays on the content pane
  assert.match(contentRule, /max-height:\s*none\s*!important/);
  assert.match(contentRule, /overflow-y:\s*auto\s*!important/);
});

test('F-04: the footer is a flex row item, no longer sticky over the content', () => {
  const footerRule = ruleBlock(dialogBlock, 'body \\.ui-dialog \\.ui-dialog-buttonpane');
  assert.doesNotMatch(footerRule, /position:\s*sticky/);
  assert.doesNotMatch(footerRule, /bottom:\s*0/);
  // Border/padding survive; buttons keep their flex row + 44px targets
  assert.match(footerRule, /border-top/);
  assert.match(footerRule, /padding:\s*12px 16px\s*!important/);
  const buttonRule = ruleBlock(dialogBlock,
    'body \\.ui-dialog \\.ui-dialog-buttonpane \\.ui-button');
  assert.match(buttonRule, /min-height:\s*44px/);
});

test('F-04: the full-screen sheet behaviour stays inside the <=900px block', () => {
  const desktopLess = read('assets/less/caldaver.less');
  // The phone sheet rules must not exist in the desktop stylesheet
  assert.doesNotMatch(desktopLess, /ui-dialog-buttonset-only/);
  // And the flex-column sheet lives only in the mobile file's <=900px region
  assert.match(dialogBlock, /@media \(max-width: 900px\)/);
});