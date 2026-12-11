import Foundation
import UserNotifications
import BackgroundTasks

// MARK: - Settings

struct NativeSettings {
    var lessonReminders: Bool
    var leadMinutes: Int
    var lkAlerts: Bool
}

enum NativeSettingsStore {
    private static let remindersKey = "native.lessonReminders"
    private static let leadKey = "native.leadMinutes"
    private static let lkAlertsKey = "native.lkAlerts"

    static func clampLead(_ value: Int) -> Int {
        min(60, max(5, value))
    }

    static func load() -> NativeSettings {
        let d = UserDefaults.standard
        let lead = (d.object(forKey: leadKey) as? Int) ?? 10
        return NativeSettings(
            lessonReminders: d.bool(forKey: remindersKey),
            leadMinutes: clampLead(lead),
            lkAlerts: d.bool(forKey: lkAlertsKey)
        )
    }

    static func save(_ settings: NativeSettings) {
        let d = UserDefaults.standard
        d.set(settings.lessonReminders, forKey: remindersKey)
        d.set(clampLead(settings.leadMinutes), forKey: leadKey)
        d.set(settings.lkAlerts, forKey: lkAlertsKey)
    }
}

// MARK: - Notification center delegate (показ в foreground)

final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationDelegate()

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }
}

// MARK: - Helpers

enum EtuNotifications {
    static let lessonPrefix = "etu.lesson."
    static let refreshTaskId = "ru.etupulse.app.lkrefresh"

    static let lkMessagesKey = "native.lkAlert.messages"
    static let lkAnnouncementsKey = "native.lkAlert.announcements"
    static let lkNotificationsKey = "native.lkAlert.notifications"

    /// "granted" | "denied" | "unknown"
    static func permission() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return "granted"
        case .denied:
            return "denied"
        case .notDetermined:
            return "unknown"
        @unknown default:
            return "unknown"
        }
    }

    /// Запрашивает разрешение (если ещё не запрашивалось) и возвращает, выдано ли оно.
    static func requestPermission() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        if granted { return true }
        return await permission() == "granted"
    }

    static func resetLkBaseline() {
        let d = UserDefaults.standard
        d.removeObject(forKey: lkMessagesKey)
        d.removeObject(forKey: lkAnnouncementsKey)
        d.removeObject(forKey: lkNotificationsKey)
    }

    static func post(id: String, title: String, body: String, delay: TimeInterval?) async -> Bool {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        var trigger: UNNotificationTrigger?
        if let delay {
            trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, delay), repeats: false)
        }
        let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        do {
            try await UNUserNotificationCenter.current().add(request)
            return true
        } catch {
            return false
        }
    }

    // MARK: Background refresh (best-effort)

    static func registerBackgroundTask() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshTaskId, using: nil) { task in
            handleRefresh(task)
        }
    }

    static func scheduleLkRefreshIfEnabled() {
        if NativeSettingsStore.load().lkAlerts {
            let request = BGAppRefreshTaskRequest(identifier: refreshTaskId)
            request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
            try? BGTaskScheduler.shared.submit(request)
        } else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshTaskId)
        }
    }

    private static func handleRefresh(_ task: BGTask) {
        // Следующий запуск планируем сразу — iOS сама решает, когда его выполнить.
        scheduleLkRefreshIfEnabled()
        let work = Task {
            _ = await EtuNativeBackend.shared.checkLkAlerts()
            await ReminderScheduler.shared.reschedule()
            task.setTaskCompleted(success: !Task.isCancelled)
        }
        task.expirationHandler = {
            work.cancel()
        }
    }
}

// MARK: - Lesson reminders

actor ReminderScheduler {
    static let shared = ReminderScheduler()

    private let maxScheduled = 60

    func reschedule() async {
        let center = UNUserNotificationCenter.current()

        // Удаляем только наши прежние запросы.
        let pending = await center.pendingNotificationRequests()
        let ours = pending.map { $0.identifier }.filter { $0.hasPrefix(EtuNotifications.lessonPrefix) }
        if !ours.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: ours)
        }

        let settings = NativeSettingsStore.load()
        guard settings.lessonReminders, let schedule = SharedStore.load() else { return }
        guard await EtuNotifications.permission() == "granted" else { return }

        let lead = TimeInterval(settings.leadMinutes * 60)
        let now = Date()
        let upcoming = schedule.lessons
            .filter { $0.start.addingTimeInterval(-lead).timeIntervalSince(now) > 2 }
            .sorted { $0.startMs < $1.startMs }
            .prefix(maxScheduled)

        for lesson in upcoming {
            let fire = lesson.start.addingTimeInterval(-lead)
            let interval = fire.timeIntervalSinceNow
            if interval < 1 { continue }

            var title = "Через \(settings.leadMinutes) мин: \(lesson.title)"
            if !lesson.kind.isEmpty { title += " • \(lesson.kind)" }

            var parts = [SharedFormat.timeRange(lesson)]
            if !lesson.room.isEmpty { parts.append("ауд. \(lesson.room)") }
            if !lesson.teacher.isEmpty { parts.append(lesson.teacher) }

            let content = UNMutableNotificationContent()
            content.title = title
            content.body = parts.joined(separator: ", ")
            content.sound = .default
            content.threadIdentifier = "etu.lessons"

            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
            let id = "\(EtuNotifications.lessonPrefix)\(lesson.id).\(Int64(lesson.startMs))"
            let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
            try? await center.add(request)
        }
    }
}
