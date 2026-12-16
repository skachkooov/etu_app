import WidgetKit
import SwiftUI

struct ScheduleWidgetEntry: TimelineEntry {
    let date: Date
    let group: String
    let active: SharedLesson?
    let upcoming: [SharedLesson]
    let hasData: Bool
}

struct ScheduleTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> ScheduleWidgetEntry {
        let now = Date()
        let sample = SharedLesson(
            id: "sample",
            startMs: now.addingTimeInterval(-600).timeIntervalSince1970 * 1000,
            endMs: now.addingTimeInterval(4800).timeIntervalSince1970 * 1000,
            title: "Высшая математика",
            kind: "Лекция",
            room: "3301",
            teacher: "Иванов И.И."
        )
        return ScheduleWidgetEntry(
            date: now,
            group: "4101",
            active: sample,
            upcoming: [],
            hasData: true
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (ScheduleWidgetEntry) -> Void) {
        completion(makeEntry(at: Date(), schedule: SharedStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleWidgetEntry>) -> Void) {
        let now = Date()
        let schedule = SharedStore.load()
        var points: [Date] = [now]

        if let lessons = schedule?.lessons {
            for lesson in lessons {
                if lesson.start > now { points.append(lesson.start) }
                if lesson.end > now { points.append(lesson.end) }
            }
        }

        let sortedPoints = Array(Set(points)).sorted().prefix(24)
        let entries = sortedPoints.map { makeEntry(at: $0, schedule: schedule) }
        let lastDate = sortedPoints.last ?? now
        let nextRefresh = max(now.addingTimeInterval(30 * 60), lastDate.addingTimeInterval(60))
        completion(Timeline(entries: entries, policy: .after(nextRefresh)))
    }

    private func makeEntry(at date: Date, schedule: SharedSchedule?) -> ScheduleWidgetEntry {
        guard let schedule, !schedule.lessons.isEmpty else {
            return ScheduleWidgetEntry(
                date: date,
                group: schedule?.group ?? "",
                active: nil,
                upcoming: [],
                hasData: false
            )
        }
        let ordered = schedule.lessons.sorted { $0.startMs < $1.startMs }
        let active = ordered.first { $0.start <= date && $0.end > date }
        let future = ordered.filter { $0.start > date }
        return ScheduleWidgetEntry(
            date: date,
            group: schedule.group,
            active: active,
            upcoming: Array(future.prefix(3)),
            hasData: true
        )
    }
}

struct EtuPulseWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    var entry: ScheduleWidgetEntry

    var body: some View {
        Group {
            if !entry.hasData {
                emptyView
            } else if family == .accessoryRectangular {
                lockScreenView
            } else if family == .systemSmall {
                smallView
            } else {
                mediumView
            }
        }
        .containerBackground(for: .widget) {
            LinearGradient(
                colors: [
                    Color(red: 0.06, green: 0.09, blue: 0.18),
                    Color(red: 0.11, green: 0.15, blue: 0.30)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    private var emptyView: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 4) {
                Circle()
                    .fill(Color(red: 0.31, green: 0.49, blue: 1.0))
                    .frame(width: 7, height: 7)
                Text("ЛЭТИ Пульс")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white.opacity(0.9))
            }
            Spacer(minLength: 0)
            Text("Откройте приложение, чтобы загрузить расписание")
                .font(.caption)
                .foregroundStyle(.white.opacity(0.75))
                .lineLimit(3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var smallView: some View {
        let primary = entry.active ?? entry.upcoming.first
        let isNow = entry.active != nil
        return VStack(alignment: .leading, spacing: 5) {
            if let lesson = primary {
                HStack(spacing: 4) {
                    Text(isNow ? "Сейчас" : (SharedFormat.dayLabel(for: lesson.start, relativeTo: entry.date) ?? "Следующая"))
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            (isNow ? Color.green : Color(red: 0.31, green: 0.49, blue: 1.0)).opacity(0.25),
                            in: Capsule()
                        )
                        .foregroundStyle(isNow ? Color.green : Color(red: 0.56, green: 0.72, blue: 1.0))
                    Spacer(minLength: 0)
                    if !entry.group.isEmpty {
                        Text(entry.group)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.55))
                    }
                }
                Text(SharedFormat.timeRange(lesson))
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(.white.opacity(0.85))
                Text(lesson.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(2)
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    if !lesson.kind.isEmpty {
                        Text(lesson.kind)
                            .lineLimit(1)
                    }
                    if !lesson.room.isEmpty {
                        Text("ауд. \(lesson.room)")
                            .lineLimit(1)
                    }
                }
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.7))
            } else {
                Spacer(minLength: 0)
                Text("Пар в ближайшие дни нет")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white.opacity(0.75))
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var mediumView: some View {
        let primary = entry.active ?? entry.upcoming.first
        let isNow = entry.active != nil
        let nextList: [SharedLesson] = isNow
            ? Array(entry.upcoming.prefix(2))
            : Array(entry.upcoming.dropFirst().prefix(2))

        return VStack(alignment: .leading, spacing: 6) {
            if let lesson = primary {
                HStack(spacing: 6) {
                    Text(isNow ? "Сейчас" : (SharedFormat.dayLabel(for: lesson.start, relativeTo: entry.date) ?? "Ближайшая"))
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(
                            (isNow ? Color.green : Color(red: 0.31, green: 0.49, blue: 1.0)).opacity(0.25),
                            in: Capsule()
                        )
                        .foregroundStyle(isNow ? Color.green : Color(red: 0.56, green: 0.72, blue: 1.0))
                    Text(SharedFormat.timeRange(lesson))
                        .font(.caption.monospacedDigit().weight(.bold))
                        .foregroundStyle(.white)
                    Spacer(minLength: 0)
                    if !lesson.room.isEmpty {
                        Text("ауд. \(lesson.room)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.8))
                    }
                    if !entry.group.isEmpty {
                        Text("• \(entry.group)")
                            .font(.caption2)
                            .foregroundStyle(.white.opacity(0.55))
                    }
                }

                Text(lesson.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                let subParts = [lesson.kind, lesson.teacher].filter { !$0.isEmpty }
                if !subParts.isEmpty {
                    Text(subParts.joined(separator: " • "))
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.72))
                        .lineLimit(1)
                }

                if !nextList.isEmpty {
                    Divider().background(.white.opacity(0.16))
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(nextList.enumerated()), id: \.offset) { _, next in
                            HStack(spacing: 6) {
                                let dLabel = SharedFormat.dayLabel(for: next.start, relativeTo: entry.date)
                                Text(dLabel.map { "\($0) \(SharedFormat.time(next.start))" } ?? SharedFormat.time(next.start))
                                    .font(.caption2.monospacedDigit().weight(.semibold))
                                    .foregroundStyle(.white.opacity(0.65))
                                Text(next.title)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.white.opacity(0.9))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                if !next.room.isEmpty {
                                    Text(next.room)
                                        .font(.caption2)
                                        .foregroundStyle(.white.opacity(0.6))
                                }
                            }
                        }
                    }
                } else {
                    Spacer(minLength: 0)
                }
            } else {
                Spacer(minLength: 0)
                Text("Пар в ближайшие дни нет")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.8))
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var lockScreenView: some View {
        let primary = entry.active ?? entry.upcoming.first
        let isNow = entry.active != nil
        return VStack(alignment: .leading, spacing: 2) {
            if let lesson = primary {
                HStack(spacing: 4) {
                    Text(isNow ? "Сейчас" : SharedFormat.time(lesson.start))
                        .font(.caption2.weight(.bold))
                    if !lesson.room.isEmpty {
                        Text("ауд. \(lesson.room)")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                Text(lesson.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(2)
            } else {
                Text("ЛЭТИ Пульс")
                    .font(.caption2.weight(.bold))
                Text("Пар нет")
                    .font(.caption2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct EtuPulseWidget: Widget {
    let kind: String = SharedStore.widgetKind

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ScheduleTimelineProvider()) { entry in
            EtuPulseWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Ближайшая пара")
        .description("Показывает текущую и следующие пары группы ЛЭТИ.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct ExamWidgetEntry: TimelineEntry {
    let date: Date
    let group: String
    let upcoming: [SharedExam]
    let hasSchedule: Bool
}

struct ExamTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> ExamWidgetEntry {
        let now = Date()
        let sample = SharedExam(
            id: "sample",
            timestampMs: now.addingTimeInterval(3 * 86400).timeIntervalSince1970 * 1000,
            dateLabel: SharedFormat.shortDate(now.addingTimeInterval(3 * 86400)),
            timeLabel: "10:00",
            title: "Высшая математика",
            room: "3301",
            teacher: "Иванов И.И."
        )
        return ExamWidgetEntry(date: now, group: "4101", upcoming: [sample], hasSchedule: true)
    }

    func getSnapshot(in context: Context, completion: @escaping (ExamWidgetEntry) -> Void) {
        completion(makeEntry(at: Date(), schedule: SharedStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ExamWidgetEntry>) -> Void) {
        let now = Date()
        let schedule = SharedStore.load()
        let nextMid = SharedFormat.nextMoscowMidnight(after: now).addingTimeInterval(5)
        let entries = [
            makeEntry(at: now, schedule: schedule),
            makeEntry(at: nextMid, schedule: schedule)
        ]
        let nextRefresh = min(nextMid.addingTimeInterval(60), now.addingTimeInterval(6 * 3600))
        completion(Timeline(entries: entries, policy: .after(nextRefresh)))
    }

    private func makeEntry(at date: Date, schedule: SharedSchedule?) -> ExamWidgetEntry {
        guard let schedule else {
            return ExamWidgetEntry(date: date, group: "", upcoming: [], hasSchedule: false)
        }
        let todayStart = SharedFormat.moscowStartOfDay(for: date)
        let future = (schedule.exams ?? [])
            .filter { SharedFormat.moscowStartOfDay(for: $0.date) >= todayStart }
            .sorted { $0.timestampMs < $1.timestampMs }
        return ExamWidgetEntry(
            date: date,
            group: schedule.group,
            upcoming: Array(future.prefix(3)),
            hasSchedule: true
        )
    }
}

struct EtuPulseExamWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    var entry: ExamWidgetEntry

    var body: some View {
        Group {
            if !entry.hasSchedule {
                emptyView
            } else if family == .accessoryRectangular {
                lockScreenView
            } else if family == .systemSmall {
                smallView
            } else {
                mediumView
            }
        }
        .containerBackground(for: .widget) {
            LinearGradient(
                colors: [
                    Color(red: 0.06, green: 0.09, blue: 0.18),
                    Color(red: 0.11, green: 0.15, blue: 0.30)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    private func countdownInfo(for exam: SharedExam) -> (label: String, isToday: Bool) {
        let days = max(0, SharedFormat.dayDiff(to: exam.date, relativeTo: entry.date))
        switch days {
        case 0: return ("Сегодня", true)
        case 1: return ("Завтра", false)
        default: return ("Через \(days) дн.", false)
        }
    }

    private func dateTimeText(for exam: SharedExam) -> String {
        if !exam.dateLabel.isEmpty {
            return exam.timeLabel.isEmpty ? exam.dateLabel : "\(exam.dateLabel) в \(exam.timeLabel)"
        }
        return "\(SharedFormat.shortDate(exam.date)) в \(SharedFormat.time(exam.date))"
    }

    private var emptyView: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 4) {
                Circle()
                    .fill(Color(red: 0.31, green: 0.49, blue: 1.0))
                    .frame(width: 7, height: 7)
                Text("Экзамены")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white.opacity(0.9))
            }
            Spacer(minLength: 0)
            Text("Откройте приложение, чтобы загрузить сессию")
                .font(.caption)
                .foregroundStyle(.white.opacity(0.75))
                .lineLimit(3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var smallView: some View {
        return VStack(alignment: .leading, spacing: 5) {
            if let exam = entry.upcoming.first {
                let info = countdownInfo(for: exam)
                HStack(spacing: 4) {
                    Text(info.label)
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            (info.isToday ? Color.green : Color(red: 0.31, green: 0.49, blue: 1.0)).opacity(0.25),
                            in: Capsule()
                        )
                        .foregroundStyle(info.isToday ? Color.green : Color(red: 0.56, green: 0.72, blue: 1.0))
                    Spacer(minLength: 0)
                    if !entry.group.isEmpty {
                        Text(entry.group)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.55))
                    }
                }
                Text(dateTimeText(for: exam))
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(.white.opacity(0.85))
                Text(exam.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(2)
                Spacer(minLength: 0)
                if !exam.room.isEmpty {
                    Text("ауд. \(exam.room)")
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.7))
                        .lineLimit(1)
                }
            } else {
                Spacer(minLength: 0)
                Text("Ближайших экзаменов нет")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white.opacity(0.75))
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var mediumView: some View {
        let nextList = Array(entry.upcoming.dropFirst().prefix(2))
        return VStack(alignment: .leading, spacing: 6) {
            if let exam = entry.upcoming.first {
                let info = countdownInfo(for: exam)
                HStack(spacing: 6) {
                    Text(info.label)
                        .font(.caption2.weight(.bold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(
                            (info.isToday ? Color.green : Color(red: 0.31, green: 0.49, blue: 1.0)).opacity(0.25),
                            in: Capsule()
                        )
                        .foregroundStyle(info.isToday ? Color.green : Color(red: 0.56, green: 0.72, blue: 1.0))
                    Text(dateTimeText(for: exam))
                        .font(.caption.monospacedDigit().weight(.bold))
                        .foregroundStyle(.white)
                    Spacer(minLength: 0)
                    if !exam.room.isEmpty {
                        Text("ауд. \(exam.room)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.8))
                    }
                    if !entry.group.isEmpty {
                        Text("• \(entry.group)")
                            .font(.caption2)
                            .foregroundStyle(.white.opacity(0.55))
                    }
                }

                Text(exam.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                if !exam.teacher.isEmpty {
                    Text(exam.teacher)
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.72))
                        .lineLimit(1)
                }

                if !nextList.isEmpty {
                    Divider().background(.white.opacity(0.16))
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(nextList.enumerated()), id: \.offset) { _, next in
                            HStack(spacing: 6) {
                                Text(next.dateLabel.isEmpty ? SharedFormat.shortDate(next.date) : next.dateLabel)
                                    .font(.caption2.monospacedDigit().weight(.semibold))
                                    .foregroundStyle(.white.opacity(0.65))
                                Text(next.title)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.white.opacity(0.9))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                if !next.room.isEmpty {
                                    Text(next.room)
                                        .font(.caption2)
                                        .foregroundStyle(.white.opacity(0.6))
                                }
                            }
                        }
                    }
                } else {
                    Spacer(minLength: 0)
                }
            } else {
                Spacer(minLength: 0)
                Text("Ближайших экзаменов нет")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.8))
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var lockScreenView: some View {
        return VStack(alignment: .leading, spacing: 2) {
            if let exam = entry.upcoming.first {
                let info = countdownInfo(for: exam)
                HStack(spacing: 4) {
                    Text(info.label)
                        .font(.caption2.weight(.bold))
                    if !exam.room.isEmpty {
                        Text("ауд. \(exam.room)")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                Text(exam.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(2)
            } else {
                Text("Сессия ЛЭТИ")
                    .font(.caption2.weight(.bold))
                Text("Экзаменов нет")
                    .font(.caption2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct EtuPulseExamWidget: Widget {
    let kind: String = SharedStore.examWidgetKind

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ExamTimelineProvider()) { entry in
            EtuPulseExamWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("До экзамена")
        .description("Обратный отсчёт до ближайшего экзамена ЛЭТИ.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

@main
struct EtuPulseWidgetBundle: WidgetBundle {
    var body: some Widget {
        EtuPulseWidget()
        EtuPulseExamWidget()
    }
}
