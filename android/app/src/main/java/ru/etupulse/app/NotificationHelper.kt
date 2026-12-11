package ru.etupulse.app

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.TreeSet
import java.util.concurrent.TimeUnit

object NotificationHelper {

    const val CHANNEL_LESSONS = "etu_lessons"
    const val CHANNEL_LK = "etu_lk"
    const val ACTION_LESSON_REMINDER = "ru.etupulse.app.ACTION_LESSON_REMINDER"
    const val ACTION_WIDGET_TICK = "ru.etupulse.app.ACTION_WIDGET_TICK"

    private const val PREFS_ALARMS = "etu_pulse_alarms"
    private const val KEY_ALARM_IDS = "alarm_req_codes"
    private const val LK_WORK_NAME = "etu_lk_alerts_work"
    private const val MAX_LESSON_ALARMS = 60
    private const val WIDGET_TICK_BASE = 900_000

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val lessonsChannel = NotificationChannel(
            CHANNEL_LESSONS,
            "Напоминания о парах",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Уведомления перед началом занятий"
        }
        val lkChannel = NotificationChannel(
            CHANNEL_LK,
            "Новое в ЛК",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Новые сообщения, объявления и уведомления ЛК ЛЭТИ"
        }
        nm.createNotificationChannel(lessonsChannel)
        nm.createNotificationChannel(lkChannel)
    }

    fun permissionState(context: Context): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return "granted"
        }
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        return if (granted) "granted" else "denied"
    }

    fun postNotification(
        context: Context,
        channelId: String,
        id: Int,
        title: String,
        body: String
    ): Boolean {
        if (permissionState(context) != "granted") return false
        ensureChannels(context)

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            context,
            id,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .build()

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(id, notif)
        return true
    }

    fun rescheduleAll(context: Context) {
        rescheduleLessons(context)
        rescheduleWidgetTicks(context)
        syncLkWork(context)
    }

    fun syncLkWork(context: Context) {
        val settings = NativeScheduleStore(context).loadSettings()
        val wm = WorkManager.getInstance(context)
        if (!settings.lkAlerts) {
            wm.cancelUniqueWork(LK_WORK_NAME)
            return
        }
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = PeriodicWorkRequestBuilder<LkAlertsWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        wm.enqueueUniquePeriodicWork(
            LK_WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            req
        )
    }

    fun rescheduleLessons(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val alarmPrefs = context.getSharedPreferences(PREFS_ALARMS, Context.MODE_PRIVATE)

        // Отменяем прошлые будильники напоминаний.
        val oldIds = alarmPrefs.getStringSet(KEY_ALARM_IDS, emptySet()).orEmpty()
        for (rawId in oldIds) {
            val reqCode = rawId.toIntOrNull() ?: continue
            val cancelIntent = Intent(context, LessonReminderReceiver::class.java).apply {
                action = ACTION_LESSON_REMINDER
            }
            val pi = PendingIntent.getBroadcast(
                context,
                reqCode,
                cancelIntent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pi != null) {
                am.cancel(pi)
                pi.cancel()
            }
        }

        val store = NativeScheduleStore(context)
        val settings = store.loadSettings()
        val schedule = store.loadSchedule()
        if (!settings.lessonReminders || schedule == null || permissionState(context) != "granted") {
            alarmPrefs.edit().remove(KEY_ALARM_IDS).apply()
            return
        }

        ensureChannels(context)
        val now = System.currentTimeMillis()
        val leadMs = settings.leadMinutes * 60_000L
        val upcoming = schedule.lessons
            .filter { it.startMs - leadMs > now + 2_000L }
            .sortedBy { it.startMs }
            .take(MAX_LESSON_ALARMS)

        val moscowTz = TimeZone.getTimeZone("Europe/Moscow")
        val tf = SimpleDateFormat("HH:mm", Locale.US).apply { timeZone = moscowTz }

        val newIds = HashSet<String>()
        upcoming.forEachIndexed { idx, lesson ->
            val triggerAt = lesson.startMs - leadMs
            val reqCode = 10_000 + idx
            newIds.add(reqCode.toString())

            val title = buildString {
                append("Через ").append(settings.leadMinutes).append(" мин: ").append(lesson.title)
                if (lesson.kind.isNotBlank()) append(" • ").append(lesson.kind)
            }
            val range = "${tf.format(Date(lesson.startMs))}–${tf.format(Date(lesson.endMs))}"
            val parts = mutableListOf(range)
            if (lesson.room.isNotBlank()) parts.add("ауд. ${lesson.room}")
            if (lesson.teacher.isNotBlank()) parts.add(lesson.teacher)

            val intent = Intent(context, LessonReminderReceiver::class.java).apply {
                action = ACTION_LESSON_REMINDER
                putExtra("notif_id", reqCode)
                putExtra("title", title)
                putExtra("body", parts.joinToString(", "))
            }
            val pi = PendingIntent.getBroadcast(
                context,
                reqCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
        }
        alarmPrefs.edit().putStringSet(KEY_ALARM_IDS, newIds).apply()
    }

    /**
     * Планирует неточные обновления виджета на ближайшие моменты начала/конца пар,
     * чтобы виджет переключался вовремя между парами даже помимо 30-минутного интервала.
     */
    fun rescheduleWidgetTicks(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        for (i in 0 until 8) {
            val pi = PendingIntent.getBroadcast(
                context,
                WIDGET_TICK_BASE + i,
                Intent(context, LessonReminderReceiver::class.java).apply { action = ACTION_WIDGET_TICK },
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pi != null) {
                am.cancel(pi)
                pi.cancel()
            }
        }

        val schedule = NativeScheduleStore(context).loadSchedule() ?: return
        val now = System.currentTimeMillis()
        val points = TreeSet<Long>()
        for (l in schedule.lessons) {
            if (l.startMs > now + 2_000L) points.add(l.startMs + 2_000L)
            if (l.endMs > now + 2_000L) points.add(l.endMs + 2_000L)
        }
        points.take(8).forEachIndexed { idx, ts ->
            val pi = PendingIntent.getBroadcast(
                context,
                WIDGET_TICK_BASE + idx,
                Intent(context, LessonReminderReceiver::class.java).apply { action = ACTION_WIDGET_TICK },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, ts, pi)
        }
    }
}
