import Foundation
import XCTest
@testable import WolfpackKit

final class OperatorLaneTests: XCTestCase {
    func testConsecutiveOperatorMessagesAndReceiptsFoldIntoOneRun() throws {
        let wire = #"""
        [
          {"id":"a","thread":"t","author":"owner","kind":"text","at":1,"body":{"text":"Rebase PR 12","lane":"operator","operator":"Claude Code"}},
          {"id":"b","thread":"t","author":"anvil","kind":"text","at":2,"body":{"text":"Rebased.","lane":"operator","operator":"Claude Code"}},
          {"id":"c","thread":"t","author":"owner","kind":"text","at":3,"body":{"text":"What shipped today?"}},
          {"id":"d","thread":"t","author":"owner","kind":"text","at":4,"body":{"text":"Deploy","lane":"operator"}},
          {"id":"e","thread":"t","author":"owner","kind":"text","at":5,"body":{"text":"Status","lane":"operator","operator":"Codex"}},
          {"id":"f","thread":"t","author":"owner","kind":"card","at":6,"body":{"text":"Card","lane":"operator"}}
        ]
        """#
        let events = try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
        XCTAssertEqual(events.map(\.operatorLane), ["Claude Code", "Claude Code", nil, "Operator", "Codex", nil])
        let runs = OperatorLane.runs(events, id: \.id, label: \.operatorLane)
        XCTAssertEqual(runs["b"], .init(head: "a", label: "Claude Code", ids: ["a", "b"]))
        XCTAssertNil(runs["c"])
        XCTAssertEqual(runs["d"]?.ids, ["d"])
        XCTAssertEqual(runs["e"]?.head, "e")
        XCTAssertEqual(runs["a"]?.summary, "Claude Code · 2 updates")
        XCTAssertEqual(runs["d"]?.summary, "Operator · 1 update")
        XCTAssertEqual(events[0].transcriptPreview().operatorLane, "Claude Code")
    }
    func testOperatorLaneRepliesNeitherAlertCountAsUnreadNorBecomePreviews() throws {
        let agents = try JSONDecoder().decode([Agent].self, from: Data(#"[{"id":"anvil","name":"Anvil"}]"#.utf8))
        let threads = [ChatThread(id: "t", owner: "anvil", peer: nil, root: nil)]
        func event(_ id: String, _ author: String, _ text: String, operator label: String? = nil) -> ChatEvent {
            var body: [String: JSONValue] = ["text": .string(text)]
            if let label { body["lane"] = .string("operator"); body["operator"] = .string(label) }
            return ChatEvent(id: id, thread: "t", task: nil, author: author, kind: "text", body: .object(body), at: 1, hidden: nil)
        }
        func snapshot(_ events: [ChatEvent]) -> PackSnapshot {
            PackSnapshot(rev: 1, agents: agents, threads: threads, events: events, tasks: [], cards: [], raw: .object([:]))
        }
        let base = [event("ask", "owner", "What shipped?"), event("answer", "anvil", "The parser fix.")]
        let quiet = base + [event("op", "owner", "Rebase PR 12", operator: "Codex"),
                            event("receipt", "anvil", "Rebased at abc123.", operator: "Codex")]
        var feed = ForegroundMessages()
        XCTAssertTrue(feed.receive(snapshot(base), viewing: nil).isEmpty)
        XCTAssertTrue(feed.receive(snapshot(quiet), viewing: nil).isEmpty)
        var unread = ChatUnreadLedger()
        unread.receive(pack: "p", snapshot: snapshot(base))
        unread.receive(pack: "p", snapshot: snapshot(quiet))
        XCTAssertEqual(unread.count(pack: "p", thread: "t"), 0)
        unread.receive(pack: "p", snapshot: snapshot(quiet + [event("real", "anvil", "Your release is live.")]))
        XCTAssertEqual(unread.firstUnread(pack: "p", thread: "t"), "real")
        let preview = RecentChatMessage.latest(in: snapshot(quiet), threads: ["t"])["t"]
        XCTAssertEqual(preview?.text, "The parser fix.")
        XCTAssertEqual(RecentChatMessage.latest(in: snapshot(quiet), threads: ["t"], ownerOnly: true)["t"]?.text, "What shipped?")
    }
}
