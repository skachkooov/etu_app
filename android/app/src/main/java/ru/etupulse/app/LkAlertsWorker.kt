package ru.etupulse.app

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class LkAlertsWorker(
    appContext: Context,
    params: WorkerParameters
) : Worker(appContext, params) {

    override fun doWork(): Result {
        return try {
            EtuBackend(applicationContext).checkLkAlerts()
            NotificationHelper.rescheduleLessons(applicationContext)
            Result.success()
        } catch (_: Exception) {
            Result.success()
        }
    }
}
