package ru.etupulse.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.view.View
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class ExamCountdownWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildRemoteViews(context))
        }
    }

    companion object {
        fun updateAll(context: Context) {
            val mgr = AppWidgetManager.getInstance(context)
            val ids = mgr.getAppWidgetIds(ComponentName(context, ExamCountdownWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildRemoteViews(context)
            for (id in ids) {
                mgr.updateAppWidget(id, views)
            }
        }

        private fun moscowMidnightMs(ms: Long, tz: TimeZone): Long {
            val cal = Calendar.getInstance(tz).apply {
                timeInMillis = ms
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            return cal.timeInMillis
        }

        private fun buildRemoteViews(context: Context): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_exam_countdown)

            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context,
                778,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.w_ex_root, pi)

            val schedule = NativeScheduleStore(context).loadSchedule()
            val moscowTz = TimeZone.getTimeZone("Europe/Moscow")
            val todayMid = moscowMidnightMs(System.currentTimeMillis(), moscowTz)

            if (schedule == null) {
                views.setTextViewText(R.id.w_ex_badge, "Экзамены")
                views.setInt(R.id.w_ex_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                views.setTextColor(R.id.w_ex_badge, Color.parseColor("#8FB8FF"))
                views.setTextViewText(R.id.w_ex_date, "")
                views.setTextViewText(R.id.w_ex_group, "")
                views.setTextViewText(R.id.w_ex_title, "Откройте приложение, чтобы загрузить сессию")
                views.setViewVisibility(R.id.w_ex_sub, View.GONE)
                views.setViewVisibility(R.id.w_ex_next_container, View.GONE)
                return views
            }

            views.setTextViewText(R.id.w_ex_group, if (schedule.group.isNotBlank()) "гр. ${schedule.group}" else "")

            val upcoming = schedule.exams
                .filter { moscowMidnightMs(it.timestampMs, moscowTz) >= todayMid }
                .sortedBy { it.timestampMs }

            val primary = upcoming.firstOrNull()
            if (primary == null) {
                views.setTextViewText(R.id.w_ex_badge, "Сессия")
                views.setInt(R.id.w_ex_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                views.setTextColor(R.id.w_ex_badge, Color.parseColor("#8FB8FF"))
                views.setTextViewText(R.id.w_ex_date, "")
                views.setTextViewText(R.id.w_ex_title, "Ближайших экзаменов нет")
                views.setViewVisibility(R.id.w_ex_sub, View.GONE)
                views.setViewVisibility(R.id.w_ex_next_container, View.GONE)
                return views
            }

            val targetMid = moscowMidnightMs(primary.timestampMs, moscowTz)
            val diffDays = ((targetMid - todayMid + 43_200_000L) / 86_400_000L).toInt().coerceAtLeast(0)

            when (diffDays) {
                0 -> {
                    views.setTextViewText(R.id.w_ex_badge, "Сегодня")
                    views.setInt(R.id.w_ex_badge, "setBackgroundResource", R.drawable.widget_badge_now_bg)
                    views.setTextColor(R.id.w_ex_badge, Color.parseColor("#30D158"))
                }
                1 -> {
                    views.setTextViewText(R.id.w_ex_badge, "Завтра")
                    views.setInt(R.id.w_ex_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                    views.setTextColor(R.id.w_ex_badge, Color.parseColor("#8FB8FF"))
                }
                else -> {
                    views.setTextViewText(R.id.w_ex_badge, "Через $diffDays дн.")
                    views.setInt(R.id.w_ex_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                    views.setTextColor(R.id.w_ex_badge, Color.parseColor("#8FB8FF"))
                }
            }

            val df = SimpleDateFormat("d MMM", Locale("ru")).apply { timeZone = moscowTz }
            val tf = SimpleDateFormat("HH:mm", Locale.US).apply { timeZone = moscowTz }

            val dateText = if (primary.dateLabel.isNotBlank()) {
                if (primary.timeLabel.isNotBlank()) "${primary.dateLabel} в ${primary.timeLabel}" else primary.dateLabel
            } else {
                "${df.format(Date(primary.timestampMs))} в ${tf.format(Date(primary.timestampMs))}"
            }
            views.setTextViewText(R.id.w_ex_date, dateText)
            views.setTextViewText(R.id.w_ex_title, primary.title)

            val subParts = mutableListOf<String>()
            if (primary.room.isNotBlank()) subParts.add("ауд. ${primary.room}")
            if (primary.teacher.isNotBlank()) subParts.add(primary.teacher)
            if (subParts.isNotEmpty()) {
                views.setTextViewText(R.id.w_ex_sub, subParts.joinToString(" • "))
                views.setViewVisibility(R.id.w_ex_sub, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.w_ex_sub, View.GONE)
            }

            val following = upcoming.drop(1).take(2)
            if (following.isEmpty()) {
                views.setViewVisibility(R.id.w_ex_next_container, View.GONE)
            } else {
                views.setViewVisibility(R.id.w_ex_next_container, View.VISIBLE)
                fun formatNext(ex: NativeExam): String {
                    val dStr = ex.dateLabel.ifBlank { df.format(Date(ex.timestampMs)) }
                    val rmStr = if (ex.room.isNotBlank()) " • ауд. ${ex.room}" else ""
                    return "$dStr  ${ex.title}$rmStr"
                }
                views.setTextViewText(R.id.w_ex_next_1, formatNext(following[0]))
                if (following.size > 1) {
                    views.setTextViewText(R.id.w_ex_next_2, formatNext(following[1]))
                    views.setViewVisibility(R.id.w_ex_next_2, View.VISIBLE)
                } else {
                    views.setViewVisibility(R.id.w_ex_next_2, View.GONE)
                }
            }
            return views
        }
    }
}
