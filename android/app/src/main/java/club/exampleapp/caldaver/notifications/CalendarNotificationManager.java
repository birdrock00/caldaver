package club.exampleapp.caldaver.notifications;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import java.util.List;

import club.exampleapp.caldaver.R;

public class CalendarNotificationManager {

    private static final String EXPIRED_CALENDAR_LABEL = "Expired events";

    private final Context context;
    private final NotificationManager notificationManager;

    public CalendarNotificationManager(Context context) {
        this.context = context;
        this.notificationManager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    public void postAlert(CalendarAlert alert) {
        if (notificationManager == null) return;
        ensureChannel(alert.getCalendarName());

        Intent tapIntent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (tapIntent == null) tapIntent = new Intent();
        tapIntent.putExtra("uid", alert.getUid());
        tapIntent.putExtra("startMillis", alert.getStartMillis());
        tapIntent.putExtra("endMillis", alert.getEndMillis());
        tapIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        // [M-5] Per-alert PendingIntent slot: identity is (requestCode, filterEquals) and
        // filterEquals ignores extras, so a shared code 0 lets FLAG_UPDATE_CURRENT
        // overwrite every alert's tap extras with the last posted alert's.
        int tapRequestCode = (int) (alert.getId() & 0x7fffffffL);
        PendingIntent contentIntent = PendingIntent.getActivity(context, tapRequestCode, tapIntent, flags);

        String channelId = channelIdFor(alert.getCalendarName());
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                .setContentTitle(alert.getTitle())
                .setContentText(formatTime(context, alert.getMinutes()))
                .setSmallIcon(R.drawable.ic_notification)
                .setContentIntent(contentIntent)
                .setAutoCancel(true);

        if (alert.getLocation() != null && !alert.getLocation().isEmpty()) {
            Intent mapIntent = new Intent(Intent.ACTION_VIEW);
            mapIntent.setData(android.net.Uri.parse("geo:0,0?q=" + alert.getLocation()));
            if (mapIntent.resolveActivity(context.getPackageManager()) != null) {
                PendingIntent mapPendingIntent = PendingIntent.getActivity(
                        context, 2, mapIntent, flags);
                builder.addAction(0, context.getString(R.string.notification_action_map), mapPendingIntent);
            }
        }

        notificationManager.notify((int) alert.getEventId(), builder.build());
    }

    public void postExpiredDigest(List<CalendarAlert> expired) {
        if (notificationManager == null || expired.isEmpty()) return;
        ensureExpiredChannel();

        String channelId = channelIdFor(EXPIRED_CALENDAR_LABEL);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                .setContentTitle(context.getString(R.string.notification_digest_title))
                .setContentText(context.getString(R.string.notification_digest_text, expired.size()))
                .setSmallIcon(R.drawable.ic_notification)
                .setAutoCancel(true);

        notificationManager.notify(Integer.MAX_VALUE, builder.build());
    }

    public void dismiss(long eventId) {
        notificationManager.cancel((int) eventId);
    }

    private void ensureChannel(String calendarName) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        String channelId = channelIdFor(calendarName);
        NotificationChannel existing = notificationManager.getNotificationChannel(channelId);
        if (existing != null) return;

        NotificationChannel channel = new NotificationChannel(
                channelId, calendarName, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(
                R.string.notification_channel_reminders_description, calendarName));
        notificationManager.createNotificationChannel(channel);
    }

    private void ensureExpiredChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        String channelId = channelIdFor(EXPIRED_CALENDAR_LABEL);
        NotificationChannel existing = notificationManager.getNotificationChannel(channelId);
        if (existing != null) return;

        NotificationChannel channel = new NotificationChannel(
                channelId,
                context.getString(R.string.notification_channel_expired_name),
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(context.getString(R.string.notification_channel_expired_description));
        notificationManager.createNotificationChannel(channel);
    }

    private static String channelIdFor(String calendarName) {
        return "caldaver_" + calendarName.replaceAll("[^a-zA-Z0-9]", "_");
    }

    private static String formatTime(Context context, int minutes) {
        int[] parts = AlertTimeFormatter.split(minutes);
        if (parts[0] > 0) {
            return context.getString(R.string.notification_time_in_days, parts[0]);
        }
        if (parts[1] > 0) {
            return context.getString(R.string.notification_time_in_hours_minutes, parts[1], parts[2]);
        }
        return context.getString(R.string.notification_time_in_minutes, parts[2]);
    }
}
