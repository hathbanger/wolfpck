import Foundation
import XCTest
@testable import WolfpackKit

final class WolfpackDateTests: XCTestCase {
    private let locale = Locale(identifier: "en_GB")

    private var vienna: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Vienna")!
        return calendar
    }

    private func at(_ year: Int, _ month: Int, _ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        vienna.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    private func label(_ date: Date, _ style: WolfpackDate.Style = .timestamp, now: Date) -> String {
        WolfpackDate.label(date, style, relativeTo: now, calendar: vienna, locale: locale)
    }

    func testTheLastDayCountsBack() {
        let now = at(2026, 12, 23, 9)
        for (seconds, expected) in [(0, "Just now"), (59, "Just now"), (60, "1 min ago"), (600, "10 mins ago"),
                                    (3_599, "59 mins ago"), (3_600, "1 hour ago"), (10_800, "3 hours ago"),
                                    (86_399, "23 hours ago")] {
            for style in [WolfpackDate.Style.compact, .day, .timestamp, .message] {
                XCTAssertEqual(label(now.addingTimeInterval(-Double(seconds)), style, now: now), expected)
            }
        }
        XCTAssertEqual(WolfpackDate.label(now, inSentence: true, relativeTo: now), "just now")
    }

    func testOlderAndUpcomingDaysAreNamed() {
        let now = at(2026, 12, 23, 9)
        XCTAssertEqual(label(at(2026, 12, 22, 7, 15), now: now), "Yesterday, 07:15")
        XCTAssertEqual(label(at(2026, 12, 22, 7, 15), .message, now: now), "Yesterday, 07:15")
        XCTAssertEqual(label(at(2026, 12, 22, 7), .compact, now: now), "Yesterday")
        XCTAssertEqual(label(at(2026, 12, 23, 15), now: now), "Today, 15:00")
        XCTAssertEqual(label(at(2026, 12, 24, 0), now: now), "Tomorrow, 00:00")
        XCTAssertEqual(WolfpackDate.label(at(2026, 12, 24, 0), inSentence: true, relativeTo: now, calendar: vienna, locale: locale),
                       "tomorrow, 00:00")
    }

    func testYearAppearsOnlyWhenItDiffers() {
        let now = at(2026, 12, 23, 9)
        XCTAssertEqual(label(at(2026, 3, 4, 7), .day, now: now), "4 Mar")
        XCTAssertEqual(label(at(2025, 3, 4, 7), .day, now: now), "4 Mar 2025")
        XCTAssertEqual(label(at(2026, 12, 31, 1), .day, now: at(2027, 1, 1, 9)), "Yesterday")
    }

    func testDaylightSavingDayIsStillYesterday() {
        XCTAssertEqual(label(at(2026, 3, 28, 1), .day, now: at(2026, 3, 29, 12)), "Yesterday")
        XCTAssertEqual(label(at(2026, 10, 25, 0), .day, now: at(2026, 10, 26, 0)), "Yesterday")
    }

    func testBillingMonth() {
        XCTAssertEqual(WolfpackDate.billingMonth("2026-12", locale: locale), "December 2026")
        for value in ["2026-13", "2026", "26-12", "2026-12-01", ""] {
            XCTAssertNil(WolfpackDate.billingMonth(value, locale: locale))
        }
    }
}
