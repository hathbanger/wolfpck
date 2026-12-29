import Foundation
import XCTest
@testable import WolfpackKit

final class PackInboxTests: XCTestCase {
    func testDecisionsLinkToTheirOriginalConversationAndHideCredentialDetails() throws {
        let snapshot = try decode("""
        {
          "agents":[{"id":"scout","name":"Scout"},{"id":"lead","name":"Lead"}],
          "threads":[{"id":"chat","owner":"lead"},{"id":"work","owner":"scout"}],
          "tasks":[
            {"id":"question","root":"active","owner":"lead","thread":"chat","depth":0,"state":"waiting_for_input","input":""},
            {"id":"delegate","root":"active","owner":"scout","thread":"work","parent":"question","depth":1,"state":"waiting_for_input","input":""},
            {"id":"stopped","root":"stale","owner":"lead","thread":"chat","depth":0,"state":"waiting_for_input","input":""}
          ],
          "roots":[{"id":"active","cancelled":0},{"id":"stale","cancelled":1}],
          "cards":[
            {"id":"normal","task":"question","state":"pending","kind":"input","version":1,"scope":{"question":"Which route?"}},
            {"id":"secret","task":"question","state":"pending","kind":"secret","version":1,"scope":{"question":"Private prompt"}},
            {"id":"delegated","task":"delegate","state":"pending","kind":"input","version":1,
             "scope":{"question":"Should I proceed?","assignmentQuestion":true,"originThread":"chat"}},
            {"id":"cancelled","task":"stopped","state":"pending","kind":"input","version":1,"scope":{"question":"Ignore me"}},
            {"id":"answered","task":"question","state":"submitted","kind":"input","version":1,"scope":{"question":"Already answered"}}
          ],
          "events":[
            {"id":"q","thread":"chat","task":"question","author":"lead","kind":"card","at":1,"body":{"id":"normal"}},
            {"id":"s","thread":"chat","task":"question","author":"lead","kind":"card","at":2,"body":{"id":"secret"}},
            {"id":"d","thread":"chat","task":"delegate","author":"scout","kind":"card","at":3,"body":{"id":"delegated"}},
            {"id":"duplicate","thread":"work","task":"delegate","author":"scout","kind":"card","at":4,"body":{"id":"delegated"}},
            {"id":"cancelled","thread":"chat","task":"stopped","author":"lead","kind":"card","at":5,"body":{"id":"cancelled"}},
            {"id":"answered","thread":"chat","task":"question","author":"lead","kind":"card","at":6,"body":{"id":"answered"}}
          ]
        }
        """)
        let items = PackInbox.items(in: snapshot)
        XCTAssertEqual(items.map(\.id), ["d", "s", "q"])
        XCTAssertEqual(items.map(\.member), ["scout", "lead", "lead"])
        XCTAssertEqual(items.map(\.thread), ["chat", "chat", "chat"])
        XCTAssertEqual(items.map(\.opensOnPhone), [true, false, true])
        XCTAssertEqual(items.map(\.title), ["Should I proceed?", "Provide a credential", "Which route?"])
        XCTAssertNil(items[1].detail)
    }

    func testDelegatedQuestionUsesOnlyVisibleOriginAndRetainsRecordedAnswer() throws {
        func snapshot(state: String, taskState: String) throws -> PackSnapshot {
            try decode("""
            {
              "tasks":[{"id":"child","root":"active","owner":"scout","thread":"worker","parent":"lead-task",
                        "depth":1,"state":"\(taskState)","input":""}],
              "cards":[{"id":"decision","task":"child","state":"\(state)","kind":"input","version":2,
                        "scope":{"question":"Which route?","assignmentQuestion":true,"originThread":"lead"},
                        "answer":{"answer":"North"}}],
              "events":[
                {"id":"a","thread":"lead","task":"child","author":"scout","kind":"card","at":1,"body":{"id":"decision"}},
                {"id":"b","thread":"worker","task":"child","author":"scout","kind":"card","at":2,"body":{"id":"decision"}},
                {"id":"c","thread":"other","task":"child","author":"scout","kind":"card","at":3,"body":{"id":"decision"}},
                {"id":"d","thread":"lead","task":"child","author":"scout","kind":"card","at":4,"hidden":1,"body":{"id":"decision"}},
                {"id":"e","thread":"lead","task":"other","author":"scout","kind":"card","at":5,"body":{"id":"decision"}}
              ]
            }
            """)
        }
        func projected(_ snapshot: PackSnapshot, cancelled: Bool = false) throws -> [PackOwnerQuestion?] {
            let task = try XCTUnwrap(snapshot.tasks.first)
            let card = try XCTUnwrap(snapshot.cards.first)
            return snapshot.events.map { PackOwnerQuestion(card: card, task: task, event: $0, rootCancelled: cancelled) }
        }
        let waiting = try snapshot(state: "pending", taskState: "waiting_for_input")
        XCTAssertEqual(try projected(waiting), [.pending, nil, nil, nil, nil])
        XCTAssertTrue(try projected(waiting, cancelled: true).allSatisfy { $0 == nil })
        XCTAssertEqual(try projected(snapshot(state: "pending", taskState: "running")), [.pending, nil, nil, nil, nil])
        XCTAssertTrue(try projected(snapshot(state: "pending", taskState: "completed")).allSatisfy { $0 == nil })
        XCTAssertTrue(try projected(snapshot(state: "screened", taskState: "running")).allSatisfy { $0 == nil })
        XCTAssertEqual(try projected(snapshot(state: "submitted", taskState: "queued")), [.answered("North"), nil, nil, nil, nil])
    }

    func testRoutedBuildDecisionUsesOriginalVersionedCardAndLeavesOtherDecisionPending() throws {
        func snapshot(state: String) throws -> PackSnapshot {
            try decode("""
            {
              "agents":[{"id":"bolt","name":"Bolt"},{"id":"lead","name":"Lead"}],
              "threads":[{"id":"bolt-chat","owner":"bolt"},{"id":"build-session","owner":"worker"},{"id":"lead-chat","owner":"lead"}],
              "tasks":[
                {"id":"build","root":"r1","owner":"worker","thread":"build-session","depth":0,"state":"waiting_for_input","input":""},
                {"id":"other","root":"r2","owner":"lead","thread":"lead-chat","depth":0,"state":"waiting_for_input","input":""}
              ],
              "cards":[
                {"id":"original","task":"build","state":"\(state)","kind":"input","version":7,
                 "scope":{"question":"Where should Bolt check?","assignmentQuestion":true,"originThread":"bolt-chat",
                          "context":"Repository A","answers":["Run the canary for repository A","Wait for CI","Skip the rollout"],
                          "answerLabels":["Canary","Wait","Skip"]}},
                {"id":"genuine","task":"other","state":"pending","kind":"input","version":1,
                 "scope":{"question":"Which report?","answers":["Paper","PDF"]}}
              ],
              "events":[
                {"id":"initial","thread":"build-session","task":"build","author":"worker","kind":"card","at":1,"body":{"id":"original"}},
                {"id":"mirror","thread":"bolt-chat","task":"build","author":"bolt","kind":"card","at":2,
                 "body":{"id":"original","routedBuildQuestion":true}},
                {"id":"other-event","thread":"lead-chat","task":"other","author":"lead","kind":"card","at":3,"body":{"id":"genuine"}}
              ]
            }
            """)
        }
        let pending = PackInbox.items(in: try snapshot(state: "pending"))
        XCTAssertEqual(pending.map(\.id), ["other-event", "mirror"])
        let routed = try XCTUnwrap(pending.last)
        XCTAssertEqual(routed.thread, "bolt-chat")
        XCTAssertEqual(routed.member, "bolt")
        XCTAssertTrue(routed.opensOnPhone)
        XCTAssertEqual(routed.detail, "Repository A")
        let question = try XCTUnwrap(routed.inlineQuestion)
        XCTAssertEqual(question.card, "original")
        XCTAssertEqual(question.version, 7)
        XCTAssertEqual(question.choices.map(\.label), ["Canary", "Wait", "Skip"])
        XCTAssertEqual(question.choices.map(\.answer), ["Run the canary for repository A", "Wait for CI", "Skip the rollout"])
        XCTAssertEqual(PackInbox.items(in: try snapshot(state: "submitted")).map(\.inlineQuestion?.card), ["genuine"])
    }

    func testInlineRequiresOrdinaryCompleteChoicesAndNeverTruncates() throws {
        let cases: [(String, [String], [String])] = [
            (#""answers":["  exact  "],"answerLabels":["Short"]"#, ["Short"], ["  exact  "]),
            (#""answers":["A","B"],"answerLabels":["Same","Same"]"#, ["A","B"], ["A","B"]),
            (#""answers":["A","B"],"answerLabels":[null,"B"]"#, ["A","B"], ["A","B"]),
            (#""answers":[]"#, [], []),
            (#""answers":["A","B","C","D"]"#, [], []),
            (#""answers":["A",null]"#, [], []),
            (#""answers":["A","A"]"#, [], []),
            (#""answers":["A"," "]"#, [], []),
            (#""answers":["A"],"behaviorDecision":true"#, [], []),
            (#""answers":["A"],"packMessageBody":true"#, [], [])
        ]
        for (fields, labels, answers) in cases {
            let wire = """
            {
              "agents":[{"id":"bolt","name":"Bolt"}],"threads":[{"id":"chat","owner":"bolt"}],
              "tasks":[{"id":"work","root":"r","owner":"bolt","thread":"chat","depth":0,"state":"waiting_for_input","input":""}],
              "cards":[{"id":"card","task":"work","state":"pending","kind":"input","version":1,
                        "scope":{"question":"Which direction?",\(fields)}}],
              "events":[{"id":"event","thread":"chat","task":"work","author":"bolt","kind":"card","at":1,"body":{"id":"card"}}]
            }
            """
            let item = try XCTUnwrap(PackInbox.items(in: try decode(wire)).first, fields)
            XCTAssertTrue(item.opensOnPhone, fields)
            XCTAssertEqual(item.inlineQuestion?.choices.map(\.label) ?? [], labels, fields)
            XCTAssertEqual(item.inlineQuestion?.choices.map(\.answer) ?? [], answers, fields)
        }
    }

    func testUpdatesKeepTheirReviewedStateAndIgnoreHiddenOrRecoveredItems() throws {
        let snapshot = try decode("""
        {
          "agents":[{"id":"scout","name":"Scout"}],
          "threads":[{"id":"chat","owner":"scout"}],
          "tasks":[
            {"id":"scan","root":"r","owner":"scout","thread":"chat","depth":0,"state":"completed","input":""},
            {"id":"retry","root":"r","owner":"scout","thread":"chat","depth":0,"state":"completed","input":""}
          ],
          "routineChat":{"notices":{"scan":{"outcome":"completed"},"retry":{"outcome":"failed","recoveredAt":10}}},
          "inboxUpdates":[
            {"id":"pr","source":"github.watch","reviewed":1,"title":"Fix the build","number":42,"url":"https://github.com/x/y/pull/42"},
            {"id":"win","source":"pack.win"},
            {"id":"hidden","source":"pack.win"},
            {"id":"sentry","source":"sentry-pr-triage"},
            {"id":"recovered","source":"github-issue-triage"}
          ],
          "events":[
            {"id":"pr","thread":"chat","author":"scout","kind":"text","at":1,
             "body":{"text":"[#42](https://github.com/x/y/pull/42) · Tests passed."}},
            {"id":"win","thread":"chat","author":"scout","kind":"text","at":2,"body":{"text":"Verified the trail map."}},
            {"id":"hidden","thread":"chat","author":"scout","kind":"text","at":3,"hidden":1,"body":{"text":"Hidden"}},
            {"id":"sentry","thread":"chat","task":"scan","author":"scout","kind":"text","at":4,
             "body":{"text":"1 newly flagged Sentry issue has no explicit reference in the 2 open PRs checked."}},
            {"id":"recovered","thread":"chat","task":"retry","author":"scout","kind":"text","at":5,"body":{"text":"Old failure"}}
          ]
        }
        """)
        let items = PackInbox.items(in: snapshot)
        XCTAssertEqual(items.map(\.id), ["sentry", "win", "pr"])
        XCTAssertEqual(items.map(\.category), [.update, .update, .reviewed])
        XCTAssertEqual(items.map(\.title), ["1 Sentry issue to review", "Verified win", "#42 · Fix the build"])
        XCTAssertEqual(items.map(\.detail), ["No explicit reference found in 2 open PRs.", "Verified the trail map.", "Tests passed."])
    }

    private func decode(_ wire: String) throws -> PackSnapshot {
        let decoder = JSONDecoder()
        let raw = try decoder.decode(JSONValue.self, from: Data(wire.utf8))
        func read<T: Decodable>(_ type: T.Type, _ key: String) throws -> [T] {
            try decoder.decode([T].self, from: JSONEncoder().encode(raw[key] ?? .array([])))
        }
        return try PackSnapshot(rev: 1, agents: read(Agent.self, "agents"),
                                threads: read(ChatThread.self, "threads"), events: read(ChatEvent.self, "events"),
                                tasks: read(WorkTask.self, "tasks"), cards: raw["cards"]?.array ?? [], raw: raw)
    }
}
