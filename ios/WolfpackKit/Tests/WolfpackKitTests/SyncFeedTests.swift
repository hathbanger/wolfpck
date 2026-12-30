import XCTest
@testable import WolfpackKit

final class SyncFeedTests: XCTestCase {
    private func event(_ id: String, thread: String = "t1", at: Double = 1, hidden: Int = 0, text: String? = nil) -> [String: Any] {
        ["id": id, "thread": thread, "task": NSNull(), "author": "owner", "kind": "text", "body": ["text": text ?? id], "at": at, "hidden": hidden]
    }

    private func window(events: [[String: Any]], cursors: [String: String] = [:], seq: Int? = 10) -> [String: Any] {
        var value: [String: Any] = ["rev": 5, "agents": [], "cards": [], "tasks": [], "roots": [], "liveMessages": [],
                                    "threads": [["id": "t1", "owner": "a1", "peer": NSNull(), "root": NSNull()]],
                                    "events": events, "eventHistory": cursors, "hiddenEvents": []]
        if let seq { value["syncSeq"] = seq }
        return value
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

    private func body(_ request: URLRequest) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:]
    }

    private func calls() -> [String] {
        StubProtocol.requests.compactMap { body($0)["action"] as? String }.filter { $0 != "unlock" }
    }

    private func serve(window: [String: Any], history: [String: Any]? = nil, sync: @escaping (Int) -> [String: Any]) {
        StubProtocol.handler = { request in
            let b = self.body(request), args = b["args"] as? [String: Any] ?? [:]
            switch b["action"] as? String {
            case "sync": return (200, self.json(["result": sync(args["since"] as? Int ?? -1)]))
            case "history": return (200, self.json(["result": history ?? [:]]))
            default: return (200, self.json(["result": window]))
            }
        }
    }

    private func snapshot(_ result: SnapshotResult) throws -> PackSnapshot {
        guard case .snapshot(let value) = result else { throw XCTSkip("expected a snapshot") }
        return value
    }

    func testAChangeIsFetchedFromTheFeedAndAppliedToTheWindow() async throws {
        let c = client()
        serve(window: window(events: [event("e1"), event("e2"), event("e3")])) { since in
            since == 10
                ? ["seq": 14, "events": [self.event("e2", text: "edited"), self.event("e3", hidden: 1), self.event("e4", at: 2)],
                   "removedEvents": ["e1"], "tasks": [], "roots": [], "cards": [["id": "c1", "task": "k1"]],
                   "conversationWork": [], "conversationTurns": [], "liveMessages": [["id": "m1", "thread": "t1"]]]
                : ["seq": 14, "events": [], "removedEvents": [], "tasks": [], "roots": [], "cards": [],
                   "conversationWork": [], "conversationTurns": [], "liveMessages": []]
        }
        _ = try await c.unlock()
        let first = try snapshot(try await c.snapshot(pack: "p1"))
        let synced = try snapshot(try await c.snapshot(pack: "p1", rev: first.rev))
        XCTAssertEqual(synced.events.map(\.id), ["e2", "e3", "e4"])
        XCTAssertEqual(synced.events.first?.text, "edited")
        XCTAssertEqual(synced.events[1].hidden, 1)
        XCTAssertEqual(synced.raw["hiddenEvents"]?.array, [.string("e3")])
        XCTAssertEqual(synced.raw["events"]?.array?.compactMap { $0["id"]?.string }, ["e2", "e3", "e4"])
        XCTAssertEqual(synced.cards.count, 1)
        XCTAssertEqual(synced.raw["liveMessages"]?.array?.count, 1)
        XCTAssertEqual(synced.raw["syncSeq"]?.number, 14)
        guard case .unchanged = try await c.snapshot(pack: "p1", rev: first.rev) else { return XCTFail("an empty delta changes nothing") }
        XCTAssertEqual(calls(), ["snapshot", "sync", "sync"])
        XCTAssertEqual(StubProtocol.requests.compactMap { (body($0)["args"] as? [String: Any])?["since"] as? Int }, [10, 14])
    }

    func testAReadWhoseResultWasDroppedDoesNotHideItsChange() async throws {
        let c = client()
        serve(window: window(events: [event("e1")])) { since in
            ["seq": 14, "rev": 6, "events": since == 10 ? [self.event("e2", at: 2)] : [], "removedEvents": [], "tasks": []]
        }
        _ = try await c.unlock()
        let first = try snapshot(try await c.snapshot(pack: "p1"))
        _ = try await c.snapshot(pack: "p1", rev: first.rev, held: first)
        guard case .snapshot(let again) = try await c.snapshot(pack: "p1", rev: first.rev, held: first) else {
            return XCTFail("the dropped change is sent again")
        }
        XCTAssertEqual(again.events.map(\.id), ["e1", "e2"])
        guard case .unchanged = try await c.snapshot(pack: "p1", rev: again.rev, held: again) else { return XCTFail("nothing new") }
    }

    func testOldEditsReachLoadedPagesAndOtherwiseWaitForTheirPage() async throws {
        let c = client()
        serve(window: window(events: [event("e5", at: 5), event("e6", at: 6)], cursors: ["t1": "e5"]),
              history: ["thread": "t1", "events": [event("e3", at: 3)], "historyBefore": "e3"]) { _ in
            ["seq": 11, "events": [self.event("e3", at: 3, text: "edited"), self.event("e1", at: 1), self.event("e7", at: 7)],
             "removedEvents": [], "tasks": [], "roots": [], "cards": [], "conversationWork": [], "conversationTurns": [], "liveMessages": []]
        }
        _ = try await c.unlock()
        let first = try snapshot(try await c.snapshot(pack: "p1"))
        _ = try await c.olderMessages(pack: "p1", thread: "t1")
        let synced = try snapshot(try await c.snapshot(pack: "p1", rev: first.rev))
        XCTAssertEqual(synced.events.map(\.id), ["e3", "e5", "e6", "e7"])
        XCTAssertEqual(synced.events.first?.text, "edited")
    }

    func testResetsUnknownChatsAndOldServersFallBackToTheWindow() async throws {
        for delta: [String: Any] in [["reset": true, "seq": 99],
                                     ["seq": 11, "events": [event("x1", thread: "t2")], "removedEvents": [], "tasks": []]] {
            let c = client()
            serve(window: window(events: [event("e1")])) { _ in delta }
            _ = try await c.unlock()
            let first = try snapshot(try await c.snapshot(pack: "p1"))
            _ = try await c.snapshot(pack: "p1", rev: first.rev)
            XCTAssertEqual(calls(), ["snapshot", "sync", "snapshot"])
        }
        let c = client()
        serve(window: window(events: [event("e1")], seq: nil)) { _ in [:] }
        _ = try await c.unlock()
        let first = try snapshot(try await c.snapshot(pack: "p1"))
        _ = try await c.snapshot(pack: "p1", rev: first.rev)
        _ = try await c.snapshot(pack: "p1")
        XCTAssertEqual(calls(), ["snapshot", "snapshot", "snapshot"])
    }

    func testSectionUpdatesAndMissingBaseRecoveryThroughClient() async throws {
        var initial = window(events: [event("first")], seq: nil)
        initial["pack"] = ["id": "p1", "name": "Before"]
        initial["sectionVersion"] = "one"
        var recovered = initial
        recovered["pack"] = ["id": "p1", "name": "Recovered"]
        recovered["sectionVersion"] = "four"
        recovered["rev"] = 8
        let c = client()
        var versions: [String?] = []
        StubProtocol.handler = { request in
            let args = self.body(request)["args"] as? [String: Any] ?? [:]
            let version = args["sectionVersion"] as? String
            versions.append(version)
            let result: [String: Any]
            if version == "one" {
                result = ["rev": 6, "sectionVersion": "two", "sectionPatch": ["base": "one", "set": ["pack": ["id": "p1", "name": "After"]], "remove": []]]
            } else if version == "two" {
                result = ["rev": 7, "sectionVersion": "three", "sectionPatch": ["base": "missed", "set": [:], "remove": []]]
            } else {
                result = versions.count == 1 ? initial : recovered
            }
            return (200, self.json(["result": result]))
        }
        _ = try await c.unlock()
        let first = try snapshot(try await c.snapshot(pack: "p1"))
        let second = try snapshot(try await c.snapshot(pack: "p1", rev: first.rev))
        XCTAssertEqual(second.raw["pack"]?["name"]?.string, "After")
        XCTAssertEqual(second.events.map(\.id), ["first"])
        let third = try snapshot(try await c.snapshot(pack: "p1", rev: second.rev))
        XCTAssertEqual(third.raw["pack"]?["name"]?.string, "Recovered")
        XCTAssertEqual(third.rev, 8)
        XCTAssertEqual(versions, [nil, "one", "two", nil])
    }

}
