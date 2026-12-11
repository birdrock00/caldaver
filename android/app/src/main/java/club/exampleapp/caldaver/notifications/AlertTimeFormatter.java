package club.exampleapp.caldaver.notifications;

/** Pure arithmetic for reminder "in X" copy; resource-backed wording lives in CalendarNotificationManager. */
final class AlertTimeFormatter {

    private AlertTimeFormatter() {}

    /** @return {days, hours, minutes} for a total-minutes duration (e.g. 125 -> {0, 2, 5}). */
    static int[] split(int minutes) {
        return new int[] { minutes / 1440, (minutes % 1440) / 60, minutes % 60 };
    }
}