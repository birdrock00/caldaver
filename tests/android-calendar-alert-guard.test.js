const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const repository = read('android/app/src/main/java/club/exampleapp/caldaver/notifications/AndroidCalendarAlertRepository.java');
const receiver = read('android/app/src/main/java/club/exampleapp/caldaver/notifications/CalendarReminderReceiver.java');
const plugin = read('android/app/src/main/java/club/exampleapp/caldaver/notifications/CaldaverNotificationsPlugin.java');
const activity = read('android/app/src/main/java/club/exampleapp/caldaver/MainActivity.java');

test('C-01: calendar repository gates provider access on READ_CALENDAR and survives runtime failures', () => {
  assert.match(repository, /checkSelfPermission\(Manifest\.permission\.READ_CALENDAR\)/,
    'fetchVisibleAlerts must check READ_CALENDAR before querying the provider');
  assert.match(repository, /catch \(RuntimeException/,
    'a SecurityException from the provider must not escape fetchVisibleAlerts');
  const snoozeRegion = repository.slice(repository.indexOf('public void snooze'));
  assert.ok(snoozeRegion.length > 0, 'snooze method not found');
  assert.match(snoozeRegion, /checkSelfPermission\(Manifest\.permission\.WRITE_CALENDAR\)/,
    'snooze must check WRITE_CALENDAR before inserting a reminder');
  assert.match(snoozeRegion, /catch \(RuntimeException/,
    'a SecurityException from the reminder insert must not escape snooze');
});

test('C-01: reminder receiver background work cannot crash the process', () => {
  const start = receiver.indexOf('executor.execute');
  const end = receiver.indexOf('pendingResult.finish()', start);
  assert.ok(start !== -1 && end !== -1, 'executor.execute / pendingResult.finish() region not found');
  const region = receiver.slice(start, end);
  assert.match(region, /catch \(RuntimeException/,
    'handleIntent failures on the pool thread must be caught, not propagated');
});

test('C-01: notification plugin reports and requests READ_CALENDAR alongside POST_NOTIFICATIONS', () => {
  const start = plugin.indexOf('public void requestPermissions');
  const end = plugin.indexOf('openExactAlarmSettings', start);
  assert.ok(start !== -1 && end !== -1, 'requestPermissions region not found');
  const region = plugin.slice(start, end);
  assert.match(region, /Manifest\.permission\.READ_CALENDAR/);
  assert.match(region, /calendarGranted/, 'response must include the calendarGranted key');
});

test('C-01: MainActivity requests calendar permission before any provider access', () => {
  assert.match(activity, /READ_CALENDAR/);
  assert.match(activity, /ActivityResultLauncher|registerForActivityResult/);
});