const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

test('M-1: values-night/colors.xml overrides chrome colors with design bg dark #11161c', () => {
  const nightPath = 'android/app/src/main/res/values-night/colors.xml';
  assert.ok(exists(nightPath), 'missing values-night/colors.xml');
  const night = read(nightPath);
  assert.match(night, /<color name="colorPrimaryDark">#11161c<\/color>/);
  assert.match(night, /<color name="windowBackground">#11161c<\/color>/);
  assert.match(night, /<color name="splashBackground">#11161c<\/color>/);
  assert.match(night, /<color name="navigationBarColor">#11161c<\/color>/);
});

test('M-1: values/colors.xml light palette stays untouched', () => {
  const light = read('android/app/src/main/res/values/colors.xml');
  assert.match(light, /<color name="colorPrimary">#1a73e8<\/color>/);
  assert.match(light, /<color name="colorPrimaryDark">#1558b0<\/color>/);
  assert.match(light, /<color name="windowBackground">#ffffff<\/color>/);
  assert.match(light, /<color name="splashBackground">#ffffff<\/color>/);
  assert.match(light, /<color name="navigationBarColor">#ffffff<\/color>/);
});

test('M-1: styles.xml keeps @color/ references and contains no literal hex colors', () => {
  const styles = read('android/app/src/main/res/values/styles.xml');
  assert.match(styles, /android:windowBackground">@color\/windowBackground/);
  assert.match(styles, /android:navigationBarColor">@color\/navigationBarColor/);
  assert.doesNotMatch(styles, /#[0-9a-fA-F]{3,8}\b/);
});

test('M-1: capacitor.config.json WebView background matches the setup page light canvas', () => {
  const config = JSON.parse(read('capacitor.config.json'));
  assert.equal(config.android.backgroundColor, '#f6f8fb');
});