import Foundation
import XCTest
@testable import WolfpackKit

final class PackNetworkTests: XCTestCase {
    func testCountsSeparateDeliveredMessagesFromReceiptsAndPendingWork() throws {
        let json = """
        {
          "flow": [
            {"state":"persisted","kind":"answer","n":4},
            {"state":"persisted","kind":"receipt","n":9},
            {"state":"awaiting_receipt","kind":"question","n":1},
            {"state":"unknown","kind":"answer","n":2},
            {"state":"expired","kind":"question","n":1}
          ],
          "traffic": [
            {"id":"sending","state":"awaiting_receipt","kind":"question","tries":2,"queued":2000,"confirmed":null,
             "sender":"Cairn","recipient":"Iris","senderId":"cairn","recipientId":"iris"},
            {"id":"done","state":"persisted","kind":"answer","tries":1,"queued":1000,"confirmed":3000,
             "sender":"Iris","recipient":"Cairn"},
            {"id":"unknown","state":"unknown","kind":null,"tries":1,"sender":null,"recipient":null}
          ]
        }
        """
        let data = try JSONDecoder().decode(PackNetworkSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(data.delivered, 4)
        XCTAssertEqual(data.pending, 3)
        XCTAssertEqual(data.traffic.map(\.status), ["Awaiting receipt", "Delivered", "Unconfirmed"])
        XCTAssertEqual(data.traffic.map(\.label), ["Question", "Reply", "Message"])
        XCTAssertEqual(data.traffic.map(\.isMoving), [true, false, false])
        XCTAssertEqual(data.traffic[0].date, Date(timeIntervalSince1970: 2))
        XCTAssertEqual(data.traffic[1].date, Date(timeIntervalSince1970: 3))
    }
}
