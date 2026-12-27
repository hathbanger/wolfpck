import Foundation
import XCTest
@testable import WolfpackKit

final class SenderRunTests: XCTestCase {
    private func continuations(_ turns: [SenderRun.Turn]) -> [Int] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let ids = SenderRun.continuations(Array(turns.indices), id: { String($0) }, turn: { turns[$0] },
                                          calendar: calendar)
        return turns.indices.filter { ids.contains(String($0)) }
    }

    private func owner(_ seconds: TimeInterval) -> SenderRun.Turn { .owner(Date(timeIntervalSince1970: seconds)) }

    func testOwnerMessagesInARowNameTheSenderOnce() {
        XCTAssertEqual(continuations([owner(0), owner(1), owner(2)]), [1, 2])
    }

    func testAnotherSenderStartsANewRunAndAStatusRowDoesNot() {
        XCTAssertEqual(continuations([owner(0), .other, owner(1), .status, owner(2)]), [4])
        XCTAssertEqual(continuations([.status, owner(0)]), [])
    }

    func testALongPauseOrANewDayStartsANewRun() {
        XCTAssertEqual(continuations([owner(0), owner(600), owner(1_200), owner(1_801)]), [1, 2])
        XCTAssertEqual(continuations([owner(86_399), owner(86_401)]), [])
    }

    func testAMessageWithoutATimeStaysInTheRun() {
        XCTAssertEqual(continuations([owner(0), .owner(nil), owner(601)]), [1])
    }
}
