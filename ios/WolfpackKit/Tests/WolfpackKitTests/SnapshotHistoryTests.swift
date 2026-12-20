import XCTest
@testable import WolfpackKit

final class SnapshotHistoryTests: XCTestCase {
    private func event(_ id: String, thread: String = "t1", task: String? = nil) -> [String: Any] {
        ["id": id, "thread": thread, "task": task ?? NSNull(), "author": "owner", "kind": "text", "body": ["text": id], "at": 1, "hidden": 0]
    }

    private func window(rev: Int, events: [[String: Any]], cursors: [String: String], hidden: [String] = []) -> [String: Any] {
        ["rev": rev, "agents": [], "cards": [], "tasks": [], "roots": [],
         "threads": [["id": "t1", "owner": "a1", "peer": NSNull(), "root": NSNull()]],
         "events": events, "eventHistory": cursors, "hiddenEvents": hidden]
    }

    private func json(_ value: Any) -> Data { try! JSONSerialization.data(withJSONObject: value) }

    private func client() -> WolfpackClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubProtocol.self]
        StubProtocol.requests = []
        let store = MemoryTokenStore(SessionTokens(access: String(repeating: "a", count: 43), refresh: "r1"))
        return WolfpackClient(config: ServerConfig(api: URL(string: "https://api.example.test")!, passkeyOrigin: "https://example.test", rpId: "example.test"),
                              store: store, session: URLSession(configuration: config))
    }

    private func args(_ request: URLRequest) -> [String: Any] {
        let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
        return (body?["args"] as? [String: Any]) ?? [:]
    }

    private func action(_ request: URLRequest) -> String? {
        ((try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any])?["action"] as? String
    }

    func testOlderPagesMergeBeforeTheWindowAndSurviveTheWindowMovingOn() async throws {
        let c = client()
        var current = window(rev: 1, events: [event("e3"), event("e4")], cursors: ["t1": "e3"])
        StubProtocol.handler = { request in
            if self.action(request) == "history" {
                let before = self.args(request)["before"] as? String
                if before == "e3" { return (200, self.json(["result": ["thread": "t1", "events": [self.event("e1"), self.event("e2")], "historyBefore": "e1"]])) }
                return (200, self.json(["result": ["thread": "t1", "events": [self.event("e0")], "historyBefore": NSNull()]]))
            }
            return (200, self.json(["result": current]))
        }
        _ = try await c.unlock()
        guard case .snapshot(let first) = try await c.snapshot(pack: "p1") else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(self.args(StubProtocol.requests[0])["history"] as? String, "window")
        XCTAssertEqual(first.olderCursors["t1"], "e3")

        let paged = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertEqual(paged?.events.map(\.id), ["e1", "e2", "e3", "e4"])
        XCTAssertEqual(paged?.olderCursors["t1"], "e1")

        current = window(rev: 2, events: [event("e4"), event("e5")], cursors: ["t1": "e4"], hidden: ["e2"])
        guard case .snapshot(let moved) = try await c.snapshot(pack: "p1", rev: 1) else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(moved.events.map(\.id), ["e1", "e2", "e3", "e4", "e5"])
        XCTAssertEqual(moved.events.first { $0.id == "e2" }?.hidden, 1)
        XCTAssertEqual(moved.olderCursors["t1"], "e1")

        let rest = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertEqual(rest?.events.map(\.id), ["e0", "e1", "e2", "e3", "e4", "e5"])
        XCTAssertNil(rest?.olderCursors["t1"])
        let none = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertNil(none)
    }

    func testLoadingThroughAMessageAsksTheServerForThatRange() async throws {
        let c = client()
        StubProtocol.handler = { request in
            if self.action(request) == "history" {
                return (200, self.json(["result": ["thread": "t1", "events": [self.event("e1"), self.event("e2")], "historyBefore": "e1"]]))
            }
            return (200, self.json(["result": self.window(rev: 1, events: [self.event("e3")], cursors: ["t1": "e3"])]))
        }
        _ = try await c.unlock()
        _ = try await c.snapshot(pack: "p1")
        let loaded = try await c.messages(pack: "p1", thread: "t1", through: "e1")
        XCTAssertEqual(loaded?.events.map(\.id), ["e1", "e2", "e3"])
        let request = try XCTUnwrap(StubProtocol.requests.last)
        XCTAssertEqual(args(request)["through"] as? String, "e1")
        XCTAssertEqual(args(request)["before"] as? String, "e3")
    }

    func testAThreadThatFitsTheWindowHasNoOlderCursor() async throws {
        let c = client()
        StubProtocol.handler = { _ in (200, self.json(["result": self.window(rev: 1, events: [self.event("e1")], cursors: [:])])) }
        _ = try await c.unlock()
        guard case .snapshot(let value) = try await c.snapshot(pack: "p1") else { return XCTFail("expected a snapshot") }
        XCTAssertNil(value.olderCursors["t1"])
        let older = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertNil(older)
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    func testAnOldPinnedEventStaysOutOfTheTranscriptUntilItsPageLoadsThenTakesItsPlace() async throws {
        let c = client()
        StubProtocol.handler = { request in
            if self.action(request) == "history" {
                return (200, self.json(["result": ["thread": "t1", "events": [self.event("e1"), self.event("e2")], "historyBefore": NSNull()]]))
            }
            return (200, self.json(["result": self.window(rev: 1, events: [self.event("e1"), self.event("e3"), self.event("e4")], cursors: ["t1": "e3"])]))
        }
        _ = try await c.unlock()
        guard case .snapshot(let first) = try await c.snapshot(pack: "p1") else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(first.pinnedEvents, ["e1"])
        XCTAssertEqual(first.events.map(\.id), ["e1", "e3", "e4"])
        let paged = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertEqual(paged?.events.map(\.id), ["e1", "e2", "e3", "e4"])
        XCTAssertEqual(paged?.pinnedEvents, [])
    }

    func testTheChatListIsFetchedSeparatelyAndNeverBecomesTheWindow() async throws {
        let c = client()
        var list: [String: Any] = window(rev: 3, events: [event("e9")], cursors: [:])
        list["history"] = "list"
        StubProtocol.handler = { request in
            self.args(request)["history"] as? String == "list" ? (200, self.json(["result": list])) : (400, self.json(["error": "Invalid input"]))
        }
        _ = try await c.unlock()
        let first = try await c.chatList(pack: "p1")
        XCTAssertEqual(first?.events.map(\.id), ["e9"])
        let older = try await c.olderMessages(pack: "p1", thread: "t1")
        XCTAssertNil(older)
        list["history"] = NSNull()
        let unsupported = try await c.chatList(pack: "p1")
        XCTAssertNil(unsupported)
    }

    func testServerSearchReturnsMatches() async throws {
        let c = client()
        StubProtocol.handler = { _ in
            (200, self.json(["result": ["matches": [["id": "e9", "thread": "t1", "at": 1797102179881, "text": "old plan"]]]]))
        }
        _ = try await c.unlock()
        let matches = try await c.searchMessages(pack: "p1", query: "plan")
        XCTAssertEqual(matches.map(\.id), ["e9"])
        XCTAssertEqual(args(StubProtocol.requests[0])["query"] as? String, "plan")
    }

    func testACachedSnapshotRoundTripsThroughItsRawValue() throws {
        let raw = try JSONDecoder().decode(JSONValue.self, from: json(window(rev: 4, events: [event("e1")], cursors: ["t1": "e1"])))
        let cached = try XCTUnwrap(PackSnapshot.cached(from: JSONEncoder().encode(raw)))
        XCTAssertEqual(cached.rev, 4)
        XCTAssertEqual(cached.events.map(\.id), ["e1"])
        XCTAssertEqual(cached.olderCursors, ["t1": "e1"])
    }
}
