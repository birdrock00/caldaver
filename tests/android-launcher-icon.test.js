const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const res = 'android/app/src/main/res';
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

test('M-3: anydpi-v26 adaptive icons use the vector foreground in @drawable/', () => {
  for (const file of ['mipmap-anydpi-v26/ic_launcher.xml', 'mipmap-anydpi-v26/ic_launcher_round.xml']) {
    const xml = read(`${res}/${file}`);
    assert.match(xml, /<foreground android:drawable="@drawable\/ic_launcher_foreground"\/>/, file);
    assert.match(xml, /<background android:drawable="@color\/ic_launcher_background"\/>/, file);
    assert.doesNotMatch(xml, /@mipmap\/ic_launcher_foreground/, file);
  }
});

test('M-3: vector launcher foreground exists with the tricolor mark', () => {
  assert.ok(exists(`${res}/drawable/ic_launcher_foreground.xml`));
  const vector = read(`${res}/drawable/ic_launcher_foreground.xml`);
  assert.match(vector, /<vector /);
  assert.match(vector, /android:viewportWidth="108"/);
  const paths = vector.match(/<path /g) || [];
  assert.equal(paths.length, 3);
});

test('M-3: adaptive background stays white', () => {
  assert.match(read(`${res}/values/ic_launcher_background.xml`), /<color name="ic_launcher_background">#FFFFFF<\/color>/);
});

test('M-3: stock teal drawable and Capacitor robot foreground are deleted', () => {
  assert.ok(!exists(`${res}/drawable/ic_launcher_background.xml`));
  assert.ok(!exists(`${res}/drawable-v24/ic_launcher_foreground.xml`));
});

test('M-3: no stock teal #26A69A remains anywhere under res/', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  for (const file of walk(path.join(root, res))) {
    if (!/\.(xml|json)$/.test(file)) continue;
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /#26A69A/i, file);
  }
});