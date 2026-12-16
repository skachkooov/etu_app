import Foundation

// Общий код приложения и виджета (подключён в оба таргета через project.yml).
// Хранилище расписания: файл в контейнере App Group; если группа недоступна
// (сайдлоад с бесплатным Apple ID без капабилити) — fallback на Documents приложения.

struct SharedLesson: Codable, Hashable {
    let id: String
    let startMs: Double
    let endMs: Double
    let title: String
    let kind: String
    let room: String
    let teacher: String

    var start: Date { Date(timeIntervalSince1970: startMs / 1000.0) }
    var end: Date { Date(timeIntervalSince1970: endMs / 1000.0) }
}

struct SharedExam: Codable, Hashable {
    let id: String
    let timestampMs: Double
    let dateLabel: String
    let timeLabel: String
    let title: String
    let room: String
    let teacher: String

    var date: Date { Date(timeIntervalSince1970: timestampMs / 1000.0) }
}

struct SharedSchedule: Codable {
    var group: String
    var updatedMs: Double
    var lessons: [SharedLesson]
    var exams: [SharedExam]?
}

enum SharedStore {
    static let appGroupID = "group.ru.etupulse.app"
    static let widgetKind = "EtuPulseScheduleWidget"
    static let examWidgetKind = "EtuPulseExamWidget"
    private static let fileName = "schedule.json"

    private static var fileURL: URL? {
        let fm = FileManager.default
        if let container = fm.containerURL(forSecurityApplicationGroupIdentifier: appGroupID) {
            return container.appendingPathComponent(fileName)
        }
        if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
            return docs.appendingPathComponent(fileName)
        }
        return nil
    }

    @discardableResult
    static func save(_ schedule: SharedSchedule) -> Bool {
        guard let url = fileURL else { return false }
        do {
            let data = try JSONEncoder().encode(schedule)
            try data.write(to: url, options: .atomic)
            return true
        } catch {
            return false
        }
    }

    static func load() -> SharedSchedule? {
        guard let url = fileURL,
              let data = try? Data(contentsOf: url),
              let schedule = try? JSONDecoder().decode(SharedSchedule.self, from: data) else {
            return nil
        }
        return schedule
    }
}

enum SharedFormat {
    static let moscow: TimeZone = TimeZone(identifier: "Europe/Moscow") ?? .current

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = moscow
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.timeZone = moscow
        f.dateFormat = "E, d MMM"
        return f
    }()

    private static let shortDateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.timeZone = moscow
        f.dateFormat = "d MMM"
        return f
    }()

    private static var calendar: Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = moscow
        return cal
    }

    static func time(_ date: Date) -> String {
        timeFormatter.string(from: date)
    }

    static func shortDate(_ date: Date) -> String {
        shortDateFormatter.string(from: date)
    }

    static func moscowStartOfDay(for date: Date) -> Date {
        calendar.startOfDay(for: date)
    }

    static func nextMoscowMidnight(after date: Date) -> Date {
        let start = calendar.startOfDay(for: date)
        return calendar.date(byAdding: .day, value: 1, to: start) ?? date.addingTimeInterval(86400)
    }

    static func dayDiff(to target: Date, relativeTo reference: Date) -> Int {
        let startRef = calendar.startOfDay(for: reference)
        let startTarget = calendar.startOfDay(for: target)
        return calendar.dateComponents([.day], from: startRef, to: startTarget).day ?? 0
    }

    static func timeRange(_ lesson: SharedLesson) -> String {
        "\(time(lesson.start))–\(time(lesson.end))"
    }

    /// nil — сегодня; «Завтра»; иначе «пн, 12 дек».
    static func dayLabel(for date: Date, relativeTo reference: Date) -> String? {
        let cal = calendar
        if cal.isDate(date, inSameDayAs: reference) { return nil }
        if let tomorrow = cal.date(byAdding: .day, value: 1, to: reference),
           cal.isDate(date, inSameDayAs: tomorrow) {
            return "Завтра"
        }
        return dayFormatter.string(from: date)
    }
}
