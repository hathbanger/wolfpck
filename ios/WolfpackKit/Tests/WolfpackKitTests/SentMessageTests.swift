import Foundation
import XCTest
@testable import WolfpackKit

final class SentMessageTests: XCTestCase {
    private func tasks(_ wire: String) throws -> [WorkTask] {
        try JSONDecoder().decode([WorkTask].self, from: Data(wire.utf8))
    }

    private func events(_ wire: String) throws -> [ChatEvent] {
        try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
    }

    private func task(_ id: String, root: String, thread: String = "chat", sends: String? = nil) -> String {
        #"{"id":"\#(id)","root":"\#(root)","owner":"ada","thread":"\#(thread)","depth":0,"state":"completed","input":"Go""#
            + (sends.map { #","sends":"# + $0 } ?? "") + "}"
    }

    private func send(_ state: String, to: String = "Tim", channel: String = "telegram", text: String = "We ship Thursday.") -> String {
        #"{"recipient":"\#(to)","channel":"\#(channel)","text":"\#(text)","state":"\#(state)","at":1}"#
    }

    private let chat = #"""
    [{"id":"ask","thread":"chat","task":"lead","author":"owner","kind":"text","at":1,"body":{"text":"tell tim"}},
     {"id":"first","thread":"chat","task":"lead","author":"ada","kind":"text","at":2,"body":{"text":"On it"}},
     {"id":"done","thread":"chat","task":"resumed","author":"ada","kind":"text","at":3,"body":{"text":"Done"}},
     {"id":"later","thread":"chat","author":"owner","kind":"text","at":4,"body":{"text":"thanks"}}]
    """#

    func testEveryStateSaysWhatHappenedAndAnUnknownOneNeverReadsAsSent() throws {
        let states = ["sent", "sending", "assigned", "unconfirmed", "rejected", "unavailable", "deleted", "something new"]
        let list = try tasks("[" + task("lead", root: "r", sends: "[" + states.map { send($0) }.joined(separator: ",") + "]") + "]")
        let shown = try XCTUnwrap(SentMessage.byEvent(tasks: list, events: events(chat), thread: "chat")["first"])
        XCTAssertEqual(shown.map(\.label), [
            "Sent to Tim on Telegram", "Sending to Tim on Telegram", "Handed over for Tim on Telegram. Not sent yet.",
            "Not confirmed: message to Tim on Telegram. Check that conversation.", "Not sent to Tim on Telegram",
            "Not sent to Tim on Telegram", "Deleted: message to Tim on Telegram",
            "Not confirmed: message to Tim on Telegram. Check that conversation.",
        ])
        XCTAssertEqual(Set(shown.map(\.id)).count, states.count)
        XCTAssertEqual(shown[0].text, "We ship Thursday.")
    }

    func testItFollowsTheJobsLastReplyAlsoWhenTheLeadResumed() throws {
        let list = try tasks("[" + task("lead", root: "r", sends: "[" + send("sent", to: "me", channel: "slack") + "]") + ","
            + task("resumed", root: "r") + "]")
        let shown = try SentMessage.byEvent(tasks: list, events: events(chat), thread: "chat")
        XCTAssertEqual(shown.mapValues { $0.map(\.label) }, ["done": ["Sent to you on Slack"]])
        let waiting = try SentMessage.byEvent(tasks: list, events: Array(events(chat).prefix(1)), thread: "chat")
        XCTAssertEqual(Array(waiting.keys), ["ask"])
    }

    func testAnotherChatNeverShowsTheMessage() throws {
        let list = try tasks("[" + task("lead", root: "r", sends: "[" + send("sent") + "]") + ","
            + task("child", root: "r", thread: "teammate") + "]")
        let teammate = try events(#"[{"id":"x","thread":"teammate","task":"child","author":"ana","kind":"text","at":2,"body":{"text":"Sent"}}]"#)
        XCTAssertEqual(SentMessage.byEvent(tasks: list, events: teammate, thread: "teammate"), [:])
        XCTAssertEqual(SentMessage.byEvent(tasks: list, events: teammate, thread: "chat"), [:])
    }

    func testAnOlderServerOrAnOddReceiptLeavesTheChatAsItWas() throws {
        for sends in [nil, "null", "[]", "{}", #""text""#, #"[{"state":"sent"}, 4]"#] {
            let list = try tasks("[" + task("lead", root: "r", sends: sends) + "]")
            XCTAssertEqual(try SentMessage.byEvent(tasks: list, events: events(chat), thread: "chat"), [:], sends ?? "missing")
        }
    }

    func testLongTextIsMarkedAndKeptWhole() throws {
        let text = Array(repeating: "Numbers are up.", count: 40).joined(separator: " ")
        let list = try tasks("[" + task("lead", root: "r", sends: "[" + send("sent", text: text) + "]") + "]")
        let shown = try XCTUnwrap(SentMessage.byEvent(tasks: list, events: events(chat), thread: "chat")["first"]?.first)
        XCTAssertTrue(shown.isLong)
        XCTAssertEqual(shown.text, text)
    }
}
