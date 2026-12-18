import Foundation
import XCTest
@testable import WolfpackKit

final class PackRoutinesTests: XCTestCase {
    func testOverviewKeepsPausedSchedulesAndRecoveredChecksDistinct() throws {
        let wire = """
        {
          "presets": {
            "sentry-pr-triage": {"routine": null, "runs": []},
            "github-issue-triage": {
              "routine": {"member":"agent","name":"Flint","clock":"09:00","zone":"Europe/Vienna",
                          "weekdays":1,"enabled":0,"available":1,"next_at":1800},
              "runs":[{"task":"task","thread":"chat","state":"completed","outcome":"failed",
                       "scheduled":1000,"finished":1100,"summary":"Read failed","recoveredAt":1200}]
            }
          },
          "chatRoutines":[
            {"id":"paused","member":"agent","name":"Flint","thread":"chat","instruction":"Paused project check",
             "everyMinutes":30,"occurrences":4,"status":"paused","nextAt":null,"lastRun":"waiting_for_input"},
            {"id":"end","member":"agent","name":"Flint","thread":"chat","instruction":"One review",
             "everyMinutes":30,"occurrences":1,"status":"ended","nextAt":null,"lastRun":"completed"},
            {"id":"later","member":"agent","name":"Flint","thread":"chat","instruction":"Daily review",
             "everyMinutes":1440,"occurrences":7,"status":"scheduled","nextAt":3000,"lastRun":null},
            {"id":"sooner","member":"agent","name":"Flint","thread":"chat","instruction":"Next review",
             "everyMinutes":60,"occurrences":null,"status":"scheduled","nextAt":2000,"lastRun":"waiting_for_input"}
          ],
          "watches":[{"id":"watch","name":"Flint","thread":"chat","status":"watching","title":"A new pull request",
                      "url":"https://github.com/example/repo/pull/42","minutes":30,"summary":"Open",
                      "next":2100,"checked":1100,"error":"Unavailable"}]
        }
        """
        let data = try JSONDecoder().decode(PackRoutines.self, from: Data(wire.utf8))
        let otherItems = data.items.filter { $0.id != "chat-paused" }
        XCTAssertEqual(otherItems.map(\.id), ["chat-sooner", "watch-watch", "chat-later", "preset-github-issue-triage", "chat-end"])
        XCTAssertEqual(otherItems.map(\.section), [.attention, .attention, .scheduled, .paused, .past])
        XCTAssertNil(otherItems[3].nextAt)
        let custom = try XCTUnwrap(data.items.first { $0.id == "chat-paused" })
        XCTAssertEqual(custom.section, .paused)
        XCTAssertEqual(custom.status, "paused")
        XCTAssertNil(custom.nextAt)
        XCTAssertEqual(data.presets["github-issue-triage"]?.runs.first?.status, "recovered")
        XCTAssertEqual(PackRoutines.statusLabel(data.items[0].status), "Needs your answer")
    }

    func testChatDestinationsUseAVisibleReplyFromAnExactRunInAPersonalChat() throws {
        let wire = """
        {
          "agents":[{"id":"agent","name":"Flint"},{"id":"peer","name":"Iris"}],
          "threads":[{"id":"chat","owner":"agent"},{"id":"private","owner":"agent","peer":"peer"},
                     {"id":"group","owner":"peer"}],
          "groups":[{"id":"group"}],
          "events":[
            {"id":"reply","thread":"chat","task":"checked","author":"agent","kind":"text","at":1,
             "body":{"text":"The checks passed.","routineId":"nightly"}},
            {"id":"private-result","thread":"private","task":"checked","author":"agent","kind":"text","at":2,
             "body":{"text":"Private info.","routineId":"nightly"}},
            {"id":"hidden","thread":"chat","task":"checked","author":"agent","kind":"text","at":3,"hidden":1,
             "body":{"text":"Hidden info.","routineId":"nightly"}},
            {"id":"opening","thread":"chat","task":"checked","author":"agent","kind":"text","at":4,
             "body":{"text":"I’ll run it.","acknowledgment":true,"routineId":"nightly"}},
            {"id":"forwarded","thread":"chat","task":"checked","author":"agent","kind":"text","at":5,
             "body":{"text":"A teammate’s reply.","forwardedFrom":"peer","routineId":"nightly"}},
            {"id":"unrelated","thread":"chat","task":"different","author":"agent","kind":"text","at":6,
             "body":{"text":"An unrelated update.","routineId":"weekly"}}
          ]
        }
        """
        let raw = try JSONDecoder().decode(JSONValue.self, from: Data(wire.utf8))
        func read<T: Decodable>(_ type: T.Type, _ key: String) throws -> T {
            try JSONDecoder().decode(type, from: JSONEncoder().encode(raw[key]))
        }
        let snapshot = try PackSnapshot(rev: 1, agents: read([Agent].self, "agents"),
                                        threads: read([ChatThread].self, "threads"), events: read([ChatEvent].self, "events"),
                                        tasks: [], cards: [], raw: raw)
        let expected = PackRoutines.ChatDestination(member: "agent", thread: "chat", entry: "reply")
        XCTAssertEqual(PackRoutines.chat(in: snapshot, thread: "chat", result: .presetRun(task: "checked")), expected)
        XCTAssertEqual(PackRoutines.chat(in: snapshot, thread: "chat", result: .chatRoutine(id: "nightly")), expected)
        XCTAssertEqual(PackRoutines.chat(in: snapshot, thread: "chat", result: .presetRun(task: "quiet")),
                       .init(member: "agent", thread: "chat", entry: nil))
        XCTAssertNil(PackRoutines.chat(in: snapshot, thread: "private", result: .presetRun(task: "checked")))
        XCTAssertNil(PackRoutines.chat(in: snapshot, thread: "group"))
        XCTAssertNil(PackRoutines.chat(in: snapshot, thread: "other-pack"))
    }
}
