import XCTest
@testable import WolfpackKit

final class AssignmentDeckPositionTests: XCTestCase {
    func testBrowseLargeDeckWithoutWrappingOrSkipping() throws {
        let ids = (1...57).map(String.init)
        let first = try XCTUnwrap(AssignmentDeckPosition(ids, selected: nil))
        XCTAssertEqual(first.id, "1")
        XCTAssertNil(first.destination(movingRight: true, distance: 120, velocity: 0))
        XCTAssertEqual(first.destination(movingRight: false, distance: 300, velocity: 800), "2")
        let last = try XCTUnwrap(AssignmentDeckPosition(ids, selected: "57"))
        XCTAssertEqual(last.index, 56)
        XCTAssertNil(last.next)
        XCTAssertEqual(last.destination(movingRight: true, distance: 30, velocity: 600), "56")
        XCTAssertNil(last.destination(movingRight: true, distance: 30, velocity: 10))
        XCTAssertNil(last.destination(movingRight: true, distance: 8, velocity: 900))
    }

    func testLiveChangesKeepSelectionOrNearestSlot() {
        let before = ["a", "b", "c"]
        XCTAssertEqual(AssignmentDeckPosition(["c", "a", "b"], selected: "b", replacing: before)?.index, 2)
        XCTAssertEqual(AssignmentDeckPosition(["a", "c"], selected: "b", replacing: before)?.id, "c")
        XCTAssertEqual(AssignmentDeckPosition(["a", "b"], selected: "c", replacing: before)?.id, "b")
        XCTAssertNil(AssignmentDeckPosition([], selected: "a", replacing: before))
        let only = AssignmentDeckPosition(["a"], selected: "missing")
        XCTAssertEqual(only?.id, "a")
        XCTAssertNil(only?.next)
        XCTAssertNil(only?.previous)
    }
}
