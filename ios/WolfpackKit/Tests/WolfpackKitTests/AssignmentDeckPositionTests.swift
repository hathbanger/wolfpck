import XCTest
@testable import WolfpackKit

final class AssignmentDeckPositionTests: XCTestCase {
    func testArrowsBrowseLargeDeckWithoutWrappingOrSkipping() throws {
        let ids = (1...57).map(String.init)
        let first = try XCTUnwrap(AssignmentDeckPosition(ids, selected: nil))
        XCTAssertEqual(first.id, "1")
        XCTAssertNil(first.previous)
        XCTAssertEqual(first.next, "2")
        let last = try XCTUnwrap(AssignmentDeckPosition(ids, selected: "57"))
        XCTAssertNil(last.next)
        XCTAssertEqual(last.previous, "56")
    }

    func testCommitRequiresDeliberateTravelEvenOnFastFlicks() {
        XCTAssertFalse(AssignmentDeckPosition.commits(distance: 30, velocity: 1500, width: 360))
        XCTAssertFalse(AssignmentDeckPosition.commits(distance: 100, velocity: 0, width: 360))
        XCTAssertTrue(AssignmentDeckPosition.commits(distance: 110, velocity: 0, width: 360))
        XCTAssertTrue(AssignmentDeckPosition.commits(distance: 85, velocity: 750, width: 360))
        XCTAssertFalse(AssignmentDeckPosition.commits(distance: 180, velocity: -400, width: 360))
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
