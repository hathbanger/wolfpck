import Foundation
import XCTest
@testable import WolfpackKit

final class PersonalChatProvenanceTests: XCTestCase {
    private func event(_ id: String, task: String? = nil, author: String = "owner", kind: String = "text",
                       thread: String = "cleo", fields: [String: JSONValue] = [:]) -> ChatEvent {
        .init(id: id, thread: thread, task: task, author: author, kind: kind,
              body: .object(["text": .string("Fixture message")].merging(fields) { _, field in field }), at: 1, hidden: nil)
    }

    func testReadbackShapePreservesThreeUnmarkedOwnerRequests() {
        let operational = (1...5).map { event("operator-\($0)", task: "task-\($0)", fields: ["lane": .string("operator")]) }
        let human = (6...8).map { event("owner-\($0)", task: "task-\($0)") }
        let instruction = event("instruction", task: "task-9", fields: ["addedInstruction": .bool(true)])
        let routine = event("routine", fields: ["routine": .string("routine-id")])
        let events = operational + human + [instruction, routine]
        // The ninth assignment has no owner origin. It cannot supply an inline request.
        XCTAssertEqual(events.filter(PersonalChatProvenance.isHumanRequest).map(\.id), human.map(\.id))
        XCTAssertEqual(PersonalChatProvenance.latestRequest(in: events)?.id, "owner-8")
        XCTAssertTrue(PersonalChatProvenance.isOperational(event("reply", task: "task-1", author: "cleo"), origin: operational[0]))
        XCTAssertFalse(PersonalChatProvenance.isOperational(event("reply", task: "task-8", author: "cleo"), origin: human[2]))
        XCTAssertFalse(PersonalChatProvenance.isOperational(event("human", task: "task-1"), origin: operational[0]))
    }

    func testOnlyCurrentHumanReplyRecoveryStaysInTranscript() {
        let earlier = event("earlier")
        let latest = event("latest")
        let operatorRequest = event("operator", fields: ["lane": .string("operator")])
        XCTAssertTrue(PersonalChatProvenance.groupsReplyRecovery(earlier, latestHumanRequest: latest.id))
        XCTAssertFalse(PersonalChatProvenance.groupsReplyRecovery(latest, latestHumanRequest: latest.id))
        XCTAssertTrue(PersonalChatProvenance.groupsReplyRecovery(operatorRequest, latestHumanRequest: latest.id))
        XCTAssertTrue(PersonalChatProvenance.groupsReplyRecovery(operatorRequest, latestHumanRequest: nil))
        XCTAssertTrue(PersonalChatProvenance.isHumanRequest(earlier))
        XCTAssertTrue(PersonalChatProvenance.isHumanRequest(latest))
    }

    func testWorkTaskDecodesDisplayTitleAndLegacySnapshot() throws {
        let brief = "Please deploy the exact verified release once the checks finish."
        let fields: [String: Any] = ["id": "task", "root": "root", "owner": "cleo", "thread": "cleo", "depth": 0,
                                     "state": "queued", "input": brief, "epoch": 1]
        let legacy = try JSONDecoder().decode(WorkTask.self, from: JSONSerialization.data(withJSONObject: fields))
        XCTAssertNil(legacy.displayTitle)
        XCTAssertEqual(legacy.input, brief)
        let updated = fields.merging(["display_title": "Deploy the verified release"]) { _, incoming in incoming }
        let labeled = try JSONDecoder().decode(WorkTask.self, from: JSONSerialization.data(withJSONObject: updated))
        XCTAssertEqual(labeled.displayTitle, "Deploy the verified release")
        XCTAssertEqual(labeled.id, legacy.id)
        XCTAssertEqual(labeled.input, brief)
    }

    func testActivityFollowsOnlyTheVisibleCorrelatedAcknowledgement() {
        let request = event("request", task: "task")
        let match = event("ack", author: "cleo", fields: ["acknowledgment": .bool(true), "conversationTurn": .string(request.id)])
        let otherTurn = event("other", author: "cleo", fields: ["acknowledgment": .bool(true), "conversationTurn": .string("previous")])
        let otherAuthor = event("peer", author: "anvil", fields: ["acknowledgment": .bool(true), "conversationTurn": .string(request.id)])
        let operational = event("operator-ack", author: "cleo", fields: ["acknowledgment": .bool(true), "conversationTurn": .string(request.id), "lane": .string("operator")])
        XCTAssertEqual(PersonalChatProvenance.activityAnchor(for: request, acknowledgement: nil, member: "cleo"), request.id)
        XCTAssertEqual(PersonalChatProvenance.activityAnchor(for: request, acknowledgement: match, member: "cleo"), match.id)
        XCTAssertEqual(PersonalChatProvenance.activityAnchor(for: request, acknowledgement: otherTurn, member: "cleo"), request.id)
        XCTAssertEqual(PersonalChatProvenance.activityAnchor(for: request, acknowledgement: otherAuthor, member: "cleo"), request.id)
        XCTAssertEqual(PersonalChatProvenance.activityAnchor(for: request, acknowledgement: operational, member: "cleo"), request.id)
    }

    func testOnlyExactTopLevelRequestCanAnchorActivity() {
        let task = WorkTask(id: "task", root: "root", owner: "cleo", thread: "cleo", parent: nil,
                            depth: 0, state: "queued", input: "Fixture", started: nil, epoch: 1)
        let origin = event("request", task: task.id, kind: "upload")
        XCTAssertTrue(PersonalChatProvenance.ownsActivity(origin, task: task, origin: origin.id))
        XCTAssertTrue(PersonalChatProvenance.ownsActivity(origin, task: task, origin: nil))
        XCTAssertFalse(PersonalChatProvenance.ownsActivity(event("request", task: task.id, thread: "elsewhere"), task: task, origin: origin.id))
        XCTAssertFalse(PersonalChatProvenance.ownsActivity(event("unrelated"), task: task, origin: nil))
        XCTAssertFalse(PersonalChatProvenance.ownsActivity(event("new", task: task.id), task: task, origin: origin.id))
    }
}
