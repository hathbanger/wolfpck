import Foundation
import XCTest
@testable import WolfpackKit

final class OwnerReplySummaryTests: XCTestCase {
    func testSummaryBelongsOnlyToItsReply() throws {
        let rows = try JSONDecoder().decode([JSONValue].self, from: Data("""
        [{"id":"a","result":"reply","ownerSummary":"Fixed; not merged."},
         {"id":"b","result":"short","ownerSummary":null},
         {"id":"c","result":"older-server"},
         {"id":"d","result":null,"ownerSummary":"Not delivered."},
         {"id":"e","result":"blank","ownerSummary":""}]
        """.utf8))
        XCTAssertEqual(OwnerReplySummary.byReply(rows), ["reply": "Fixed; not merged."])
    }

    func testLateSummaryReplacesItsWorkRow() throws {
        let work = try JSONDecoder().decode([JSONValue].self, from: Data("""
        [{"id":"a","result":"reply","ownerSummary":null},{"id":"a","result":"reply","ownerSummary":"Fixed; not merged."}]
        """.utf8))
        let key = try XCTUnwrap(SyncFeed.sections.first { $0.name == "conversationWork" }).key
        let merged = SyncFeed.upsert([work[1]], into: [work[0]], key: key)
        XCTAssertEqual(merged, [work[1]])
        XCTAssertEqual(OwnerReplySummary.byReply(merged), ["reply": "Fixed; not merged."])
    }
}
