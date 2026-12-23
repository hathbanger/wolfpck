import Foundation
import Observation

/// Calendar days follow the device time zone, including across daylight-saving changes.
public enum WolfpackDate {
    public enum Style { case compact, day, timestamp, message }

    /// Reads the current time and refreshes the calling view every minute.
    @MainActor
    public static func label(_ date: Date, _ style: Style = .timestamp, inSentence: Bool = false) -> String {
        WolfpackClock.shared.observe()
        return label(date, style, inSentence: inSentence, relativeTo: .now)
    }

    public static func label(_ date: Date, _ style: Style = .timestamp, inSentence: Bool = false, relativeTo now: Date,
                             calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent) -> String {
        let age = now.timeIntervalSince(date)
        if age >= 0 && age < 86_400 {
            if age < 60 { return inSentence ? "just now" : "Just now" }
            let hours = age >= 3_600
            let count = Int(age / (hours ? 3_600 : 60))
            return "\(count) \(hours ? "hour" : "min")\(count == 1 ? "" : "s") ago"
        }

        let start = calendar.startOfDay(for: now)
        let days = calendar.dateComponents([.day], from: start, to: calendar.startOfDay(for: date)).day
        let format = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        let clock = format.hour().minute()
        if days == 0 && (style == .compact || style == .message) { return date.formatted(clock) }

        let includeTime = style == .timestamp || style == .message
        if let days, (-1...1).contains(days) {
            let formatter = RelativeDateTimeFormatter()
            formatter.locale = locale
            formatter.calendar = calendar
            formatter.dateTimeStyle = .named
            formatter.formattingContext = inSentence ? .middleOfSentence : .beginningOfSentence
            let day = formatter.localizedString(from: DateComponents(day: days))
            return includeTime ? "\(day), \(date.formatted(clock))" : day
        }

        var absolute = format.month(.abbreviated).day()
        if !calendar.isDate(date, equalTo: now, toGranularity: .year) { absolute = absolute.year() }
        return date.formatted(includeTime ? absolute.hour().minute() : absolute)
    }

    /// The service supplies a Gregorian billing month in UTC, independent of the device zone.
    public static func billingMonth(_ value: String, locale: Locale = .autoupdatingCurrent) -> String? {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count == 4, parts[1].count == 2,
              let year = Int(parts[0]), year > 0, let month = Int(parts[1]), (1...12).contains(month) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        guard let date = calendar.date(from: DateComponents(year: year, month: month, day: 1)) else { return nil }
        return date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: .gmt).month(.wide).year())
    }
}

@MainActor @Observable
final class WolfpackClock {
    static let shared = WolfpackClock()
    private(set) var minute = 0

    private init() {
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60), tolerance: .seconds(5))
                self?.minute += 1
            }
        }
    }

    func observe() { _ = minute }
}
