// Round-1 FIX-PLAN-ROUND1.md Item 1 (audit F-01, P0): duration pills and the
// wall-clock round-trip must not shift start/end times. The old path
// CaldaverDateAndTime.getMoment(wallClockStr, tz) let moment-timezone fall
// back to js-Date, which interprets the wall clock as UTC, so a 10:15 PM
// field in America/Los_Angeles came back as 02:15 PM. These tests pin the
// parseWallClock/wallClockFormat helpers and the pill arithmetic that the
// event dialog handlers use, device-timezone independent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

// Loads moment + moment-timezone + datetime.js into a vm context, mirroring
// the repo's jsdom-free harness style (see tests/android-first-run.test.js).
function loadDatetimeContext() {
  const ctx = { console };
  ctx.window = ctx;
  vm.runInNewContext(read('assets/js/core/001-moment.js'), ctx);
  vm.runInNewContext(read('assets/js/core/002-moment-timezone.min.js'), ctx);
  ctx.CaldaverUserPrefs = { time_format: '12', date_format: 'mdy' };
  vm.runInNewContext(read('assets/js/app/datetime.js'), ctx);
  return ctx;
}

const LA = 'America/Los_Angeles';

test('F-01: wallClockFormat builds the form wall-clock format from prefs at call time', () => {
  const ctx = loadDatetimeContext();
  const D = ctx.CaldaverDateAndTime;

  assert.equal(typeof D.wallClockFormat, 'function');
  assert.equal(D.wallClockFormat(), 'MM/DD/YYYY hh:mm A');
  assert.equal(typeof D.dateOnlyFormat, 'function');
  assert.equal(D.dateOnlyFormat(), 'MM/DD/YYYY');

  // Prefs are read at call time, so a format change is honored
  ctx.CaldaverUserPrefs.date_format = 'dmy';
  ctx.CaldaverUserPrefs.time_format = '24';
  assert.equal(D.wallClockFormat(), 'DD/MM/YYYY HH:mm');
  assert.equal(D.dateOnlyFormat(), 'DD/MM/YYYY');
});

test('F-01: parseWallClock parses the wall clock in the target zone, never via the UTC fallback', () => {
  const ctx = loadDatetimeContext();
  const D = ctx.CaldaverDateAndTime;
  const fmt = D.wallClockFormat();

  const m = D.parseWallClock('12/10/2026 10:15 PM', fmt, LA);

  // Wall clock is preserved when formatted back in the form zone...
  assert.equal(m.format('hh:mm A'), '10:15 PM');
  assert.equal(m.format('MM/DD/YYYY'), '12/10/2026');
  // ...and the instant is anchored in LA, not in the device zone. The offset
  // anchor is computed from an unambiguous ISO string, so this holds whatever
  // the device timezone is.
  const laOffset = ctx.moment.tz('2026-12-10T12:00:00Z', LA).utcOffset();
  assert.equal(m.utcOffset(), laOffset);
  assert.equal(m.utcOffset(), -480); // LA in December (PST)

  // Date-only variant for the all-day range handler
  const d = D.parseWallClock('12/10/2026', D.dateOnlyFormat(), LA);
  assert.equal(d.format('MM/DD/YYYY'), '12/10/2026');
});

test('F-01: pill arithmetic keeps wall-clock fields stable (audit numbers)', () => {
  const ctx = loadDatetimeContext();
  const D = ctx.CaldaverDateAndTime;

  // Mirrors the .event-duration-pill handler in assets/js/app/app.js:
  // parse both fields in the form zone, apply the delta to the end, bump the
  // start only when the end would move before it, write back in the same zone.
  function pillShift(startStr, endStr, tz, delta) {
    const fmt = D.wallClockFormat();
    const start = D.parseWallClock(startStr, fmt, tz);
    const end = D.parseWallClock(endStr, fmt, tz);
    end.add(delta, 'minutes');
    if (end.isBefore(start)) {
      start.add(delta, 'minutes');
    }
    return {
      startDate: D.extractDate(start, tz),
      startTime: D.extractTime(start, tz),
      endDate: D.extractDate(end, tz),
      endTime: D.extractTime(end, tz)
    };
  }

  // +30 on a 10:15 PM / 11:15 PM pair: end becomes 11:45 PM, start untouched,
  // no date roll.
  const plus30 = pillShift('12/10/2026 10:15 PM', '12/10/2026 11:15 PM', LA, 30);
  assert.deepEqual(plus30, {
    startDate: '12/10/2026',
    startTime: '10:15 PM',
    endDate: '12/10/2026',
    endTime: '11:45 PM'
  });

  // +60 from the same pair rolls only the end date forward by one day.
  const plus60 = pillShift('12/10/2026 10:15 PM', '12/10/2026 11:15 PM', LA, 60);
  assert.equal(plus60.endDate, '12/11/2026');
  assert.equal(plus60.endTime, '12:15 AM');
  assert.equal(plus60.startDate, '12/10/2026');
  assert.equal(plus60.startTime, '10:15 PM');

  // A negative delta large enough to invert duration bumps the start too.
  const minus90 = pillShift('12/10/2026 10:15 PM', '12/10/2026 11:15 PM', LA, -90);
  assert.equal(minus90.endDate, '12/10/2026');
  assert.equal(minus90.endTime, '09:45 PM');
  assert.equal(minus90.startDate, '12/10/2026');
  assert.equal(minus90.startTime, '08:45 PM');
});

test('F-01: extractDate/extractTime without a timezone argument stay device-local (desktop parity)', () => {
  const ctx = loadDatetimeContext();
  const D = ctx.CaldaverDateAndTime;
  const m = ctx.moment('2026-12-10T22:15:00');

  // Byte-identical to the pre-fix behavior: format() on a plain device-local
  // moment with the pref formats.
  assert.equal(D.extractTime(m), ctx.moment(m).format(ctx.CaldaverDateAndTime.momentFormat['12']));
  assert.equal(D.extractDate(m), ctx.moment(m).format(ctx.CaldaverDateAndTime.momentFormat['mdy']));
});

test('F-01: the old no-format parse path is the documented defect (repro guard)', () => {
  const ctx = loadDatetimeContext();
  const D = ctx.CaldaverDateAndTime;

  // Old path: moment.tz(wallClockStr, tz) with no explicit format falls back
  // to js-Date and shifts the wall clock (10:15 PM -> 02:15 PM under an
  // LA form zone). The fixed helper must NOT behave like this.
  const oldPath = ctx.moment.tz('12/10/2026 10:15 PM', LA);
  assert.notEqual(oldPath.format('hh:mm A'), '10:15 PM');

  const fixed = D.parseWallClock('12/10/2026 10:15 PM', D.wallClockFormat(), LA);
  assert.equal(fixed.format('hh:mm A'), '10:15 PM');
});

test('F-01: event dialog handlers use the wall-clock helpers with an explicit zone', () => {
  const appJs = read('assets/js/app/app.js');

  // Pill handler parses with parseWallClock + wallClockFormat (never the
  // lossy getMoment-on-wall-clock path) and writes back with the form zone.
  const pillBlock = appJs.match(/\$\(where\)\.on\('click', '\.event-duration-pill\[data-delta\]', function\(\) \{[\s\S]*?\n  \}\);/);
  assert.ok(pillBlock, 'missing duration pill handler');
  assert.match(pillBlock[0], /parseWallClock\(startStr, CaldaverDateAndTime\.wallClockFormat\(\), tz\)/);
  assert.match(pillBlock[0], /parseWallClock\(endStr, CaldaverDateAndTime\.wallClockFormat\(\), tz\)/);
  assert.match(pillBlock[0], /extractDate\(end, tz\)/);
  assert.match(pillBlock[0], /extractTime\(end, tz\)/);

  // All-day range handler parses the date-only string in the form zone.
  const allDayBlock = appJs.match(/\$\(where\)\.on\('click', '\.all-day-range button\[data-range\]', function\(\) \{[\s\S]*?\n  \}\);/);
  assert.ok(allDayBlock, 'missing all-day range handler');
  assert.match(allDayBlock[0], /parseWallClock\(startStr, CaldaverDateAndTime\.dateOnlyFormat\(\), tz\)/);
  assert.match(allDayBlock[0], /extractDate\(end, tz\)/);
});