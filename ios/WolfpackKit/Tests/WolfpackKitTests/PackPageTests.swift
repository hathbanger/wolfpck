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

    func testAsksMatchThePackCardAndWorkAddsUp() throws {
        let work = try JSONDecoder().decode(MobileWork.self, from: Data("""
        {"finished":[],"decisions":[
          {"id":"1","pack":"a","packName":"A","agent":"Juniper","task":"t","thread":"h","title":"Which page?","detail":"","state":"waiting_for_input","at":2},
          {"id":"2","pack":"a","packName":"A","agent":"Wren","task":"u","thread":"i","title":"Review icons","detail":"","state":"blocked","at":1},
          {"id":"3","pack":"b","packName":"B","agent":"Ash","task":"v","thread":"j","title":"Publish?","detail":"","state":"blocked","at":1}]}
        """.utf8))
        XCTAssertEqual(PackPage.asks(work, pack: "a")?.map(\.title), ["Which page?", "Review icons"])
        XCTAssertNil(PackPage.asks(nil, pack: "a"))
        XCTAssertEqual(PackPage.workCaption(active: 1, waiting: 2, queued: 0), "1 in progress · 2 waiting · 0 queued")
        XCTAssertEqual(PackPage.workCaption(active: 0, waiting: 0, queued: 0), "No open work")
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
