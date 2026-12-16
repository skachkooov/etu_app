package ru.etupulse.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class NativeLesson(
    val id: String,
    val startMs: Long,
    val endMs: Long,
    val title: String,
    val kind: String,
    val room: String,
    val teacher: String
)

data class NativeExam(
    val id: String,
    val timestampMs: Long,
    val dateLabel: String,
    val timeLabel: String,
    val title: String,
    val room: String,
    val teacher: String
)

data class NativeSchedule(
    val group: String,
    val updatedMs: Long,
    val lessons: List<NativeLesson>,
    val exams: List<NativeExam> = emptyList()
)

data class NativeSettings(
    val lessonReminders: Boolean = false,
    val leadMinutes: Int = 10,
    val lkAlerts: Boolean = false
)

class NativeScheduleStore(context: Context) {

    private val prefs = context.getSharedPreferences("etu_pulse_native", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_SCHEDULE = "synced_schedule"
        private const val KEY_REMINDERS = "lesson_reminders"
        private const val KEY_LEAD = "lead_minutes"
        private const val KEY_LK_ALERTS = "lk_alerts"
        private const val KEY_BASE_MSGS = "lk_base_messages"
        private const val KEY_BASE_ANNS = "lk_base_announcements"
        private const val KEY_BASE_NOTIFS = "lk_base_notifications"

        fun clampLead(minutes: Int): Int = minutes.coerceIn(5, 60)
    }

    fun loadSettings(): NativeSettings = NativeSettings(
        lessonReminders = prefs.getBoolean(KEY_REMINDERS, false),
        leadMinutes = clampLead(prefs.getInt(KEY_LEAD, 10)),
        lkAlerts = prefs.getBoolean(KEY_LK_ALERTS, false)
    )

    fun saveSettings(s: NativeSettings) {
        prefs.edit()
            .putBoolean(KEY_REMINDERS, s.lessonReminders)
            .putInt(KEY_LEAD, clampLead(s.leadMinutes))
            .putBoolean(KEY_LK_ALERTS, s.lkAlerts)
            .apply()
    }

    fun saveSchedule(schedule: NativeSchedule) {
        val arr = JSONArray()
        for (l in schedule.lessons) {
            arr.put(JSONObject().apply {
                put("id", l.id)
                put("startMs", l.startMs)
                put("endMs", l.endMs)
                put("title", l.title)
                put("kind", l.kind)
                put("room", l.room)
                put("teacher", l.teacher)
            })
        }
        val exArr = JSONArray()
        for (ex in schedule.exams) {
            exArr.put(JSONObject().apply {
                put("id", ex.id)
                put("timestampMs", ex.timestampMs)
                put("dateLabel", ex.dateLabel)
                put("timeLabel", ex.timeLabel)
                put("title", ex.title)
                put("room", ex.room)
                put("teacher", ex.teacher)
            })
        }
        val obj = JSONObject().apply {
            put("group", schedule.group)
            put("updatedMs", schedule.updatedMs)
            put("lessons", arr)
            put("exams", exArr)
        }
        prefs.edit().putString(KEY_SCHEDULE, obj.toString()).apply()
    }

    fun loadSchedule(): NativeSchedule? {
        val raw = prefs.getString(KEY_SCHEDULE, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching {
            val obj = JSONObject(raw)
            val arr = obj.optJSONArray("lessons") ?: JSONArray()
            val list = ArrayList<NativeLesson>(arr.length())
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val s = item.optLong("startMs", 0L)
                val e = item.optLong("endMs", 0L)
                if (e <= s) continue
                list.add(
                    NativeLesson(
                        id = item.optString("id", s.toString()),
                        startMs = s,
                        endMs = e,
                        title = item.optString("title", ""),
                        kind = item.optString("kind", ""),
                        room = item.optString("room", ""),
                        teacher = item.optString("teacher", "")
                    )
                )
            }
            list.sortBy { it.startMs }
            val exArr = obj.optJSONArray("exams") ?: JSONArray()
            val exams = ArrayList<NativeExam>(exArr.length())
            for (i in 0 until exArr.length()) {
                val item = exArr.optJSONObject(i) ?: continue
                val ts = item.optLong("timestampMs", 0L)
                if (ts <= 0L) continue
                exams.add(
                    NativeExam(
                        id = item.optString("id", ts.toString()),
                        timestampMs = ts,
                        dateLabel = item.optString("dateLabel", ""),
                        timeLabel = item.optString("timeLabel", ""),
                        title = item.optString("title", ""),
                        room = item.optString("room", ""),
                        teacher = item.optString("teacher", "")
                    )
                )
            }
            exams.sortBy { it.timestampMs }
            NativeSchedule(
                group = obj.optString("group", ""),
                updatedMs = obj.optLong("updatedMs", 0L),
                lessons = list,
                exams = exams
            )
        }.getOrNull()
    }

    fun resetLkBaseline() {
        prefs.edit()
            .remove(KEY_BASE_MSGS)
            .remove(KEY_BASE_ANNS)
            .remove(KEY_BASE_NOTIFS)
            .apply()
    }

    /**
     * Обновляет сохранённую базу счётчика. Возвращает true только если база уже была
     * и новое значение стало строго больше прежнего.
     */
    fun updateCounterAndCheckGrowth(type: String, newValue: Int?): Boolean {
        if (newValue == null) return false
        val key = when (type) {
            "messages" -> KEY_BASE_MSGS
            "announcements" -> KEY_BASE_ANNS
            else -> KEY_BASE_NOTIFS
        }
        val hadBase = prefs.contains(key)
        val prev = prefs.getInt(key, 0)
        prefs.edit().putInt(key, newValue).apply()
        return hadBase && newValue > prev
    }
}
