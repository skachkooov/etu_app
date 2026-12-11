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

class NextLessonWidgetProvider : AppWidgetProvider() {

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
            val ids = mgr.getAppWidgetIds(ComponentName(context, NextLessonWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildRemoteViews(context)
            for (id in ids) {
                mgr.updateAppWidget(id, views)
            }
        }

        private fun buildRemoteViews(context: Context): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_next_lesson)

            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context,
                777,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_root, pi)

            val schedule = NativeScheduleStore(context).loadSchedule()
            if (schedule == null || schedule.lessons.isEmpty()) {
                views.setTextViewText(R.id.w_badge, "ЛЭТИ Пульс")
                views.setInt(R.id.w_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                views.setTextColor(R.id.w_badge, Color.parseColor("#8FB8FF"))
                views.setTextViewText(R.id.w_time, "")
                views.setTextViewText(R.id.w_group, "")
                views.setTextViewText(R.id.w_title, "Откройте приложение, чтобы загрузить расписание")
                views.setViewVisibility(R.id.w_sub, View.GONE)
                views.setViewVisibility(R.id.w_next_container, View.GONE)
                return views
            }

            val now = System.currentTimeMillis()
            val ordered = schedule.lessons.sortedBy { it.startMs }
            val active = ordered.firstOrNull { it.startMs <= now && it.endMs > now }
            val future = ordered.filter { it.startMs > now }
            val primary = active ?: future.firstOrNull()
            val isNow = active != null

            views.setTextViewText(R.id.w_group, if (schedule.group.isNotBlank()) "гр. ${schedule.group}" else "")

            if (primary == null) {
                views.setTextViewText(R.id.w_badge, "ЛЭТИ Пульс")
                views.setInt(R.id.w_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                views.setTextColor(R.id.w_badge, Color.parseColor("#8FB8FF"))
                views.setTextViewText(R.id.w_time, "")
                views.setTextViewText(R.id.w_title, "Пар в ближайшие дни нет")
                views.setViewVisibility(R.id.w_sub, View.GONE)
                views.setViewVisibility(R.id.w_next_container, View.GONE)
                return views
            }

            val moscowTz = TimeZone.getTimeZone("Europe/Moscow")
            val tf = SimpleDateFormat("HH:mm", Locale.US).apply { timeZone = moscowTz }
            val df = SimpleDateFormat("E, d MMM", Locale("ru")).apply { timeZone = moscowTz }

            fun dayLabel(ms: Long): String? {
                val cNow = Calendar.getInstance(moscowTz).apply { timeInMillis = now }
                val cTarget = Calendar.getInstance(moscowTz).apply { timeInMillis = ms }
                if (cNow.get(Calendar.YEAR) == cTarget.get(Calendar.YEAR) &&
                    cNow.get(Calendar.DAY_OF_YEAR) == cTarget.get(Calendar.DAY_OF_YEAR)
                ) return null
                cNow.add(Calendar.DAY_OF_YEAR, 1)
                if (cNow.get(Calendar.YEAR) == cTarget.get(Calendar.YEAR) &&
                    cNow.get(Calendar.DAY_OF_YEAR) == cTarget.get(Calendar.DAY_OF_YEAR)
                ) return "Завтра"
                return df.format(Date(ms))
            }

            val badgeText = if (isNow) "Сейчас" else (dayLabel(primary.startMs) ?: "Ближайшая")
            views.setTextViewText(R.id.w_badge, badgeText)
            if (isNow) {
                views.setInt(R.id.w_badge, "setBackgroundResource", R.drawable.widget_badge_now_bg)
                views.setTextColor(R.id.w_badge, Color.parseColor("#30D158"))
            } else {
                views.setInt(R.id.w_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                views.setTextColor(R.id.w_badge, Color.parseColor("#8FB8FF"))
            }

            views.setTextViewText(
                R.id.w_time,
                "${tf.format(Date(primary.startMs))}–${tf.format(Date(primary.endMs))}"
            )
            views.setTextViewText(R.id.w_title, primary.title)

            val subParts = mutableListOf<String>()
            if (primary.kind.isNotBlank()) subParts.add(primary.kind)
            if (primary.room.isNotBlank()) subParts.add("ауд. ${primary.room}")
            if (primary.teacher.isNotBlank()) subParts.add(primary.teacher)
            if (subParts.isNotEmpty()) {
                views.setTextViewText(R.id.w_sub, subParts.joinToString(" • "))
                views.setViewVisibility(R.id.w_sub, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.w_sub, View.GONE)
            }

            val following = if (isNow) future.take(2) else future.drop(1).take(2)
            if (following.isEmpty()) {
                views.setViewVisibility(R.id.w_next_container, View.GONE)
            } else {
                views.setViewVisibility(R.id.w_next_container, View.VISIBLE)
                fun formatNext(l: NativeLesson): String {
                    val dl = dayLabel(l.startMs)
                    val timeStr = if (dl != null) "$dl ${tf.format(Date(l.startMs))}" else tf.format(Date(l.startMs))
                    val rmStr = if (l.room.isNotBlank()) " • ауд. ${l.room}" else ""
                    return "$timeStr  ${l.title}$rmStr"
                }
                views.setTextViewText(R.id.w_next_1, formatNext(following[0]))
                if (following.size > 1) {
                    views.setTextViewText(R.id.w_next_2, formatNext(following[1]))
                    views.setViewVisibility(R.id.w_next_2, View.VISIBLE)
                } else {
                    views.setViewVisibility(R.id.w_next_2, View.GONE)
                }
            }
            return views
        }
    }
}
