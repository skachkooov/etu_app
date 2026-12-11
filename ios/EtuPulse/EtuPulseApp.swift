import SwiftUI
import UserNotifications

@main
struct EtuPulseApp: App {
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // Делегат и BGTask должны быть настроены до окончания запуска приложения.
        UNUserNotificationCenter.current().delegate = NotificationDelegate.shared
        EtuNotifications.registerBackgroundTask()
        EtuNotifications.scheduleLkRefreshIfEnabled()
    }

    var body: some Scene {
        WindowGroup {
            WebAppView()
                .ignoresSafeArea()
        }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .active {
                // Окно из ~60 ближайших напоминаний сдвигается со временем.
                Task { await ReminderScheduler.shared.reschedule() }
            }
        }
    }
}
