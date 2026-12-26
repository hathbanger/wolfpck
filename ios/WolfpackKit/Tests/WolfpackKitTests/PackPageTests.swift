import XCTest
@testable import WolfpackKit

final class PackPageTests: XCTestCase {
    func testFailureKeepsTheLastReadingAndUnknownIsNotZero() {
        let checked = Date(timeIntervalSince1970: 100)
        let ready = PackPage.Load.ready(.init(count: 0, caption: "No open issues"), checked: checked)
        XCTAssertNil(PackPage.Load.loading.reading)
        XCTAssertNil(PackPage.Load.loading.failing().reading)
        XCTAssertEqual(ready.failing().reading?.count, 0)
        XCTAssertEqual(ready.failing().failing().checked, checked)
        XCTAssertNotEqual(ready.failing(), ready)
    }

    func testHeadline() {
        XCTAssertEqual(PackPage.headline(working: [], needsYou: 0, queued: 0, paused: false), "All quiet right now")
        XCTAssertEqual(PackPage.headline(working: ["Kestrel"], needsYou: 1, queued: 0, paused: false),
                       "Kestrel is working · 1 thing needs you")
        XCTAssertEqual(PackPage.headline(working: ["A", "B"], needsYou: 2, queued: 3, paused: true),
                       "Paused · 2 wolves are working · 2 things need you · 3 queued")
    }

    func testNetworkCountsOnlyMovingMessages() throws {
        let value = try JSONDecoder().decode(PackNetworkSnapshot.self, from: Data("""
        {"flow":[],"traffic":[
          {"id":"1","state":"attempting","tries":1,"sender":"Bolt","recipient":"Iris"},
          {"id":"2","state":"persisted","tries":1}]}
        """.utf8))
        let reading = PackPage.network(value)
        XCTAssertEqual(reading.count, 1)
        XCTAssertEqual(reading.lines.first, "Bolt → Iris · Sending")
        let empty = try JSONDecoder().decode(PackNetworkSnapshot.self, from: Data(#"{"flow":[],"traffic":[]}"#.utf8))
        XCTAssertEqual(PackPage.network(empty).caption, "No messages yet")
    }

    func testEmptyRoutines() throws {
        let value = try JSONDecoder().decode(PackRoutines.self,
                                             from: Data(#"{"presets":{},"chatRoutines":[],"watches":[]}"#.utf8))
        XCTAssertEqual(PackPage.routines(value), .init(count: 0, caption: "No routines"))
    }
}
