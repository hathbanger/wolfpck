import Foundation
import XCTest
@testable import WolfpackKit

final class ReplyDeliveryTests: XCTestCase {
    func testDeliveryNotesNeverIncludeCachedSummaries() throws {
        let rows = try JSONDecoder().decode([JSONValue].self, from: Data("""
        [{"result":"a","ownerSummary":"Finished. Full record is on the card."},
         {"result":"b","deliveryState":"blocked","deliveryDetail":"Access required.","ownerSummary":"Done."},
         {"result":"c","deliveryState":"waiting","deliveryDetail":"Waiting on checks."},
         {"result":"d","deliveryState":"unverified","deliveryDetail":"Delivery unconfirmed."},
         {"result":null,"deliveryState":"waiting","deliveryDetail":"No reply yet."}]
        """.utf8))
        XCTAssertEqual(ReplyDelivery.byReply(rows), ["b": "Access required.", "c": "Waiting on checks.", "d": "Delivery unconfirmed."])
    }

    func testVerifiedDeliveryClearsTheOldWarning() throws {
        let work = try JSONDecoder().decode([JSONValue].self, from: Data("""
        [{"id":"a","result":"reply","deliveryState":"waiting","deliveryDetail":"Waiting on checks."},
         {"id":"a","result":"reply","deliveryState":"verified","deliveryDetail":"Delivered."}]
        """.utf8))
        let key = try XCTUnwrap(SyncFeed.sections.first { $0.name == "conversationWork" }).key
        let merged = SyncFeed.upsert([work[1]], into: [work[0]], key: key)
        XCTAssertEqual(merged, [work[1]])
        XCTAssertTrue(ReplyDelivery.byReply(merged).isEmpty)
    }
}
