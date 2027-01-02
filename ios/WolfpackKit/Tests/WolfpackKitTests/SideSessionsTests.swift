import Foundation
import XCTest
@testable import WolfpackKit

final class SideSessionsTests: XCTestCase {
    private func json(_ text: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    func testExternalDependencyRemainsInTheStripWithItsReason() throws {
        let list = try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[{"id":"q","goal":"Verify the release","state":"stuck","externalBlocker":true,
         "missing":"Awaiting the upstream release."}]}
        """)))
        let quest = try XCTUnwrap(list.open.first)
        XCTAssertEqual(quest.label(at: Date()), "Blocked")
        XCTAssertEqual(quest.wait, "Awaiting the upstream release.")
        XCTAssertTrue(list.ended.isEmpty)
    }

    func testReloadDropsInaccessibleReports() throws {
        let original = try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[{"id":"old","goal":"Earlier","state":"returned","ended":"yesterday",
         "chatReturn":{"id":"r","text":"Earlier report."}}]}
        """)))
        XCTAssertEqual(original.ended.first?.chatReturn?.text, "Earlier report.")
        let reloaded = try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[{"id":"old","goal":"Earlier","state":"returned","ended":"yesterday"}]}
        """)))
        XCTAssertNil(reloaded.ended.first?.chatReturn)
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

    func testWaitingQuestStaysInTheStripAndOpensItsRecord() throws {
        let item = """
        {"id":"q","thread":"tq","goal":"Watch the PR","state":"waiting","open":true,"from":0,"entries":[],
         "waitingOn":[{"name":"Porter","state":"queued","at":1800000000000}]}
        """
        let list = try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[{"id":"a","goal":"Build","state":"working"},\(item),{"id":"b","goal":"Pick","state":"needs you"}]}
        """)))
        XCTAssertEqual(SideSessions.strip(list.open, held: nil).shown.map(\.id), ["b", "q", "a"])
        let side = try XCTUnwrap(list.open.first { $0.id == "q" })
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(side.label(at: start.addingTimeInterval(-60)), "Waiting on Porter")
        XCTAssertEqual(side.label(at: start.addingTimeInterval(59)), "Waiting on Porter")
        XCTAssertEqual(side.label(at: start.addingTimeInterval(60)), "Waiting on Porter · 1m")
        XCTAssertEqual(side.label(at: start.addingTimeInterval(143 * 60)), "Waiting on Porter · 2h 23m")
        XCTAssertEqual(side.wait, "Question queued")
        XCTAssertFalse(side.state.needsAttention)
        let record = try XCTUnwrap(SideRecord(json(item)))
        XCTAssertEqual(record.session, side)
        XCTAssertTrue(record.canEnd)
    }

    func testWaitingLabelsHandleMissingDatesAndRevealOnlyTheOldestQuestionStatus() throws {
        let side = try XCTUnwrap(SideSession(json("""
        {"id":"q","goal":"Watch","state":"waiting","waitingOn":[
          {"name":"Maya","state":"paused","at":null},{"name":"Lee","state":"running","at":1800000000000}]}
        """)))
        XCTAssertEqual(side.label(at: .now), "Waiting on Maya +1")
        XCTAssertEqual(side.wait, "Question paused")
        let empty = try XCTUnwrap(SideSession(json("""
        {"id":"e","goal":"Watch","state":"waiting","lastSaid":"Private note"}
        """)))
        XCTAssertEqual(empty.label(at: .now), "Waiting for a teammate")
        XCTAssertNil(empty.wait)
        let changed = try XCTUnwrap(SideSession(json("""
        {"id":"q","goal":"Watch","state":"working","waitingOn":[{"name":"Maya","state":"paused"}]}
        """)))
        XCTAssertEqual(changed.label(at: .now), "Working")
        XCTAssertNil(changed.wait)
    }

    func testRestingIdeaIsReadableAsAnEndedSession() throws {
        let item = """
        {"id":"i","thread":"ti","goal":"Explore","state":"resting","ended":"2026-12-29T10:00:00.000Z",
         "open":false,"from":0,"entries":[]}
        """
        let list = try XCTUnwrap(SideSessionList(json("""
        {"on":true,"sides":[\(item)]}
        """)))
        XCTAssertTrue(list.open.isEmpty)
        let record = try XCTUnwrap(SideRecord(json(item)))
        XCTAssertEqual(list.ended.first, record.session)
        XCTAssertEqual(record.state.label, "Resting")
        XCTAssertFalse(record.canEnd)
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
