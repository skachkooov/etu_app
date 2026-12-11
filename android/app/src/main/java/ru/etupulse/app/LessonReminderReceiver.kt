package ru.etupulse.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class LessonReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            NotificationHelper.ACTION_LESSON_REMINDER -> {
                val id = intent.getIntExtra("notif_id", 1001)
                val title = intent.getStringExtra("title").orEmpty()
                val body = intent.getStringExtra("body").orEmpty()
                if (title.isNotBlank()) {
                    NotificationHelper.postNotification(
                        context,
                        NotificationHelper.CHANNEL_LESSONS,
                        id,
                        title,
                        body
                    )
                }
                NextLessonWidgetProvider.updateAll(context)
            }
            NotificationHelper.ACTION_WIDGET_TICK -> {
                NextLessonWidgetProvider.updateAll(context)
                NotificationHelper.rescheduleWidgetTicks(context)
            }
        }
    }
}
