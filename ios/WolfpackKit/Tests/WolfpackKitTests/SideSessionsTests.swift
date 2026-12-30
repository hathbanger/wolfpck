import Foundation
import XCTest
@testable import WolfpackKit

final class SideSessionsTests: XCTestCase {
    private func json(_ text: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    private func list() throws -> SideSessionList {
        try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[
          {"id":"a","goal":"Watch the release","state":"sleeping","thread":"ta","missing":null,"waitingFor":[{"on":"pull_request"},{"on":"job"}]},
          {"id":"b","goal":"Land the fix","state":"working","thread":"tb","lastSaid":"Running tests"},
          {"id":"c","goal":"Get access","state":"stuck","thread":"tc","missing":"Access to staging","waitingFor":[]},
          {"id":"d","goal":"Pick a name","state":"needs you","thread":"td","lastSaid":"Which name?"},
          {"id":"e","goal":"Old one","state":"returned","thread":"te","outcome":"Done","ended":"2026-12-29T10:00:00.000Z"},
          {"id":"f","goal":"From a newer server","state":"dreaming","thread":"tf"}
        ]}
        """)))
    }

    func testSessionsThatNeedSomebodyComeFirstAndSayWhatTheyWaitFor() throws {
        let list = try list()
        XCTAssertEqual(list.open.map(\.id), ["d", "c", "b", "a"])
        XCTAssertEqual(list.open.map(\.wait), ["Which name?", "Access to staging", nil, "a pull request or a teammate"])
        XCTAssertEqual(list.ended.map(\.id), ["e"])
    }

    func testTheStripShowsThreeLinesAndKeepsItsHeightWhileTyping() throws {
        let open = try list().open
        XCTAssertEqual(SideSessions.strip(open, held: nil).shown.map(\.id), ["d", "c", "b"])
        XCTAssertEqual(SideSessions.strip(open, held: nil).more, 1)
        XCTAssertEqual(SideSessions.strip(open, held: nil, most: 1).more, 3)
        XCTAssertEqual(SideSessions.strip(open, held: 1).more, 3)
        XCTAssertEqual(SideSessions.strip(open, held: 0).lines, 0)
        XCTAssertEqual(SideSessions.strip([], held: 2).lines, 2)
        XCTAssertEqual(SideSessions.strip([], held: nil).lines, 0)
    }

    func testOnlySideWithItsOwnNameIsTheCommand() {
        XCTAssertEqual(SideSessions.goal(in: " /side "), "")
        XCTAssertEqual(SideSessions.goal(in: "/Side  watch\nit "), "watch\nit")
        for text in ["/sidebar", "/sides x", "see /side", "side", ""] { XCTAssertNil(SideSessions.goal(in: text), text) }
    }

    func testTheRecordSaysTheGoalAndTheCurrentWaitOnce() throws {
        let record = try XCTUnwrap(SideRecord(json("""
        {"id":"c","thread":"tc","goal":"Get access","state":"stuck","open":true,"from":60,"entries":[
          {"type":"outcome","from":"system","at":"2026-12-29T10:00:00.000Z","text":"Get access"},
          {"type":"text","from":"owner","at":"2026-12-29T10:00:01.500Z","text":"Use staging"},
          {"type":"call","tool":"web.fetch","outcome":"failed","summary":"Opened the page"},
          {"type":"wait","missing":"The build","ended":"2026-12-29T10:01:00.000Z"},
          {"type":"text","from":"agent","hidden":"Hidden, because access to it was removed."},
          {"type":"stuck","outcome":"Access to staging"},
          {"type":"return","outcome":"Halfway","open":[{"what":"Deploy","next":"Ask"}]},
          {"type":"wait","missing":"Access to staging","stuck":true}
        ]}
        """)))
        XCTAssertEqual(record.missing, "Access to staging")
        XCTAssertEqual(record.entries.map(\.id), [61, 62, 63, 64, 66])
        XCTAssertEqual(record.entries.map(\.content), [
            .said("Use staging", mine: true),
            .note("Opened the page", failed: true),
            .note("Waited for: The build", failed: false),
            .note("Hidden, because access to it was removed.", failed: false),
            .returned("Halfway", open: ["Deploy"]),
        ])
        XCTAssertEqual(record.entries[0].at?.timeIntervalSince1970, 1_798_538_401.5)
        XCTAssertTrue(record.canEnd)
    }

    @MainActor func testAnUnconfirmedSendGoesOutAgainUnderItsKey() async throws {
        let drafts = SideDrafts()
        var keys: [String] = []
        func send(_ text: String, _ error: WolfpackError?) async {
            _ = try? await drafts.send(to: "chat", [text]) { key in
                keys.append(key)
                if let error { throw error }
            }
        }
        await send("one", .unreachable)
        await send("one", .server(status: 502, code: "HTTP 502"))
        await send("one", .server(status: 400, code: "Side sessions are off in this Pack."))
        await send("one", .unreachable)
        await send("two", nil)
        await send("two", nil)
        XCTAssertEqual(keys[0], keys[1])
        XCTAssertEqual(keys[1], keys[2])
        XCTAssertEqual(Set(keys[2...]).count, 4)
    }
}
