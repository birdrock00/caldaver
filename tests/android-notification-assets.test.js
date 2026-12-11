const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const manager = read('android/app/src/main/java/club/exampleapp/caldaver/notifications/CalendarNotificationManager.java');
const strings = read('android/app/src/main/res/values/strings.xml');
const iconPath = 'android/app/src/main/res/drawable/ic_notification.xml';

test('M-4: monochrome 24dp notification vector exists with a single flat fill', () => {
  assert.ok(fs.existsSync(path.join(root, iconPath)), 'missing ic_notification.xml');
  const icon = read(iconPath);
  assert.match(icon, /android:width="24dp"/);
  assert.match(icon, /android:viewportWidth="24"/);
  const fills = icon.match(/android:fillColor="[^"]+"/g) || [];
  assert.ok(fills.length > 0);
  assert.equal(new Set(fills).size, 1, 'small icon must be single flat fill for system tinting');
});

test('M-4: manager uses the branded small icon, never the system placeholder', () => {
  assert.doesNotMatch(manager, /android\.R\.drawable\.ic_dialog_info/);
  const refs = manager.match(/setSmallIcon\(R\.drawable\.ic_notification\)/g) || [];
  assert.equal(refs.length, 2, 'both postAlert and postExpiredDigest must set the branded icon');
});

test('M-4: expired digest channel is LOW importance and channel defaults are not forced', () => {
  assert.doesNotMatch(manager, /DEFAULT_ALL/);
  assert.match(manager, /IMPORTANCE_LOW/);
  assert.match(manager, /IMPORTANCE_HIGH/, 'reminder channels stay HIGH');
});

test('M-4: all externalized notification strings exist in strings.xml', () => {
  for (const key of [
    'notification_channel_reminders_description',
    'notification_channel_expired_name',
    'notification_channel_expired_description',
    'notification_digest_title',
    'notification_digest_text',
    'notification_action_map',
    'notification_time_in_minutes',
    'notification_time_in_hours_minutes',
    'notification_time_in_days'
  ]) {
    assert.match(strings, new RegExp(`<string name="${key}">`), `missing string ${key}`);
  }
});

test('M-4: manager pulls user-facing copy from resources, not literals', () => {
  for (const key of [
    'notification_channel_reminders_description',
    'notification_channel_expired_name',
    'notification_channel_expired_description',
    'notification_digest_title',
    'notification_digest_text',
    'notification_action_map',
    'notification_time_in_minutes',
    'notification_time_in_hours_minutes',
    'notification_time_in_days'
  ]) {
    assert.ok(manager.includes(`R.string.${key}`), `manager must reference R.string.${key}`);
  }
  assert.doesNotMatch(manager, /"Reminders for "/);
  assert.doesNotMatch(manager, /"Past events"/);
  assert.doesNotMatch(manager, /event\(s\) have ended/);
  assert.doesNotMatch(manager, /addAction\(0, "Map"/);
  assert.doesNotMatch(manager, /"In "/);
});

test('M-4: expired digest channel is actually created before posting', () => {
  assert.match(manager, /ensureExpiredChannel\(\)/);
});

test('M-5: tap PendingIntent no longer shares the single requestCode slot 0', () => {
  assert.doesNotMatch(manager, /PendingIntent\.getActivity\(context, 0, tapIntent/);
});

test('M-5: tap PendingIntent requestCode is derived from the per-alert row id', () => {
  assert.match(manager, /alert\.getId\(\) & 0x7fffffffL/);
  assert.match(manager, /PendingIntent\.getActivity\(context, tapRequestCode, tapIntent/);
});