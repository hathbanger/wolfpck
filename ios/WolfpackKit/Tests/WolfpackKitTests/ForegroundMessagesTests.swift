import XCTest
@testable import WolfpackKit

final class ForegroundMessagesTests: XCTestCase {
    func testOnlyNewDirectMessagesInAnotherChatAlert() throws {
        func event(_ id: String, _ thread: String = "b-chat", _ author: String = "b", kind: String = "text",
                   body: JSONValue = .object(["text": .string("Hello")]), hidden: Int? = nil) -> ChatEvent {
            ChatEvent(id: id, thread: thread, task: nil, author: author, kind: kind, body: body, at: 1, hidden: hidden)
        }
        let agents = try JSONDecoder().decode([Agent].self, from: Data(#"[{"id":"a","name":"Agent A"},{"id":"b","name":"Agent B"}]"#.utf8))
        let threads = [ChatThread(id: "group", owner: "b", peer: nil, root: nil),
                       ChatThread(id: "a-chat", owner: "a", peer: nil, root: nil),
                       ChatThread(id: "b-chat", owner: "b", peer: nil, root: nil),
                       ChatThread(id: "pair", owner: "b", peer: "a", root: nil)]
        func snapshot(_ events: [ChatEvent]) -> PackSnapshot {
            PackSnapshot(rev: 1, agents: agents, threads: threads, events: events, tasks: [], cards: [],
                         raw: .object(["groups": .array([.object(["id": .string("group")])])]))
        }
        var feed = ForegroundMessages()
        let old = event("old")
        XCTAssertTrue(feed.receive(snapshot([old]), viewing: "a").isEmpty)

        // The sender has no owner prompt or task. The banner still points to this exact message.
        let fresh = snapshot([old, event("unsolicited"), event("active", "a-chat", "a"), event("peer", "pair"),
                              event("other-author", "b-chat", "a"), event("shared", "group"), event("owner", "b-chat", "owner"),
                              event("hidden", hidden: 1), event("activity", kind: "card"),
                              event("ack", body: .object(["text": .string("On it"), "acknowledgment": .bool(true)])),
                              event("empty", body: .object(["text": .string("  ")]))])
        let alerts = feed.receive(fresh, viewing: "a")
        XCTAssertEqual(alerts.map(\.id), ["unsolicited"])
        XCTAssertEqual(alerts.first?.sender, "Agent B")
        XCTAssertEqual(alerts.first?.member, "b")
        XCTAssertEqual(alerts.first?.thread, "b-chat")
        let alert = try XCTUnwrap(alerts.first)
        XCTAssertEqual(fresh.notificationMessageID(thread: alert.thread, event: alert.id), alert.id)
        XCTAssertNil(fresh.notificationMessageID(thread: "a-chat", event: alert.id))
        XCTAssertNil(fresh.notificationMessageID(thread: alert.thread, event: "hidden"))
        XCTAssertNil(fresh.notificationMessageID(thread: alert.thread, event: "missing"))
        XCTAssertNil(snapshot([old]).notificationMessageID(thread: alert.thread, event: alert.id))
        XCTAssertEqual(personalThreads(in: fresh)["b"]?.id, "b-chat")
        XCTAssertTrue(feed.receive(fresh, viewing: "b").isEmpty, "Reconnect and chat switching do not replay messages")
        XCTAssertTrue(feed.receive(snapshot([]), viewing: "a").isEmpty)
        XCTAssertTrue(feed.receive(fresh, viewing: "a").isEmpty, "An event ID remains seen if it leaves and re-enters the snapshot")

        feed = ForegroundMessages()
        XCTAssertTrue(feed.receive(fresh, viewing: "a").isEmpty, "Resuming from background starts with a silent baseline")
        XCTAssertEqual(feed.receive(snapshot(fresh.events + [event("next")]), viewing: "a").map(\.id), ["next"])

        var unread = ChatUnreadLedger()
        unread.receive(pack: "one", snapshot: snapshot([old]))
        XCTAssertEqual(unread.count(pack: "one"), 0)
        XCTAssertNil(unread.firstUnread(pack: "one", thread: "b-chat"))
        unread.receive(pack: "one", snapshot: fresh)
        XCTAssertEqual(unread.counts(pack: "one"), ["a-chat": 1, "b-chat": 1, "group": 1])
        XCTAssertEqual(unread.firstUnread(pack: "one", thread: "b-chat"), "unsolicited")
        XCTAssertEqual(unread.firstUnread(pack: "one", thread: "group"), "shared")
        unread.markRead(pack: "one", thread: "b-chat")
        XCTAssertNil(unread.firstUnread(pack: "one", thread: "b-chat"))
        unread.receive(pack: "other", snapshot: fresh)
        unread = try JSONDecoder().decode(ChatUnreadLedger.self, from: JSONEncoder().encode(unread))
        XCTAssertEqual(unread.count(pack: "other"), 0)
        XCTAssertEqual(unread.counts(pack: "one"), ["a-chat": 1, "group": 1])
        unread.receive(pack: "one", snapshot: snapshot(fresh.events + [event("next")]))
        XCTAssertEqual(unread.counts(pack: "one"), ["a-chat": 1, "b-chat": 1, "group": 1])
        XCTAssertEqual(unread.firstUnread(pack: "one", thread: "b-chat"), "next")
        unread.receive(pack: "one", snapshot: fresh)
        XCTAssertEqual(unread.counts(pack: "one"), ["a-chat": 1, "group": 1])
        XCTAssertNil(unread.firstUnread(pack: "one", thread: "b-chat"))
        unread.retain(packs: ["other"])
        XCTAssertEqual(unread.count(pack: "one"), 0)
    }
}
