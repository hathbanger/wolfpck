import Foundation
import XCTest
@testable import WolfpackKit

final class TaskFollowUpsTests: XCTestCase {
    private func events(_ wire: String) throws -> [ChatEvent] {
        try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
    }

    func testOnlyTheLatestFollowUpAfterTheAnchorCarriesTheTaskStatus() throws {
        let timeline = try events(#"""
        [
          {"id":"early","thread":"t","task":"w1","author":"owner","kind":"text","at":0,"body":{"text":"Draft"}},
          {"id":"ask","thread":"t","task":"w1","author":"owner","kind":"text","at":1,"body":{"text":"Move the icons"}},
          {"id":"reply","thread":"t","task":"w1","author":"dibs","kind":"text","at":2,"body":{"text":"On it"}},
          {"id":"more","thread":"t","task":"w1","author":"owner","kind":"text","at":3,"body":{"text":"Keep them 16px"}},
          {"id":"steered","thread":"t","author":"owner","kind":"text","at":4,"body":{"text":"Use brand blue","steeredTask":"w1"}},
          {"id":"chat","thread":"t","author":"owner","kind":"text","at":5,"body":{"text":"Thanks"}},
          {"id":"other","thread":"t","task":"w2","author":"owner","kind":"text","at":6,"body":{"text":"Review PR 12"}}
        ]
        """#)
        XCTAssertEqual(TaskFollowUps.task(of: timeline[4]), "w1")
        XCTAssertNil(TaskFollowUps.task(of: timeline[2]))
        XCTAssertNil(TaskFollowUps.task(of: timeline[5]))
        XCTAssertEqual(TaskFollowUps.latest(in: timeline, anchors: ["w1": "ask", "w2": "other"]), ["steered": "w1"])
        XCTAssertEqual(TaskFollowUps.latest(in: Array(timeline.prefix(3)), anchors: ["w1": "ask"]), [:])
    }

    func testAnOperatorStartedTaskRowFoldsIntoTheOperatorRun() {
        struct Row { let id: String; let lane: String? }
        let rows = [Row(id: "ask", lane: nil), Row(id: "op", lane: "Claude Code"), Row(id: "op-task", lane: "Claude Code"),
                    Row(id: "receipt", lane: "Claude Code"), Row(id: "owner-task", lane: nil)]
        let runs = OperatorLane.runs(rows, id: \.id, label: \.lane)
        XCTAssertEqual(runs["op-task"], .init(head: "op", label: "Claude Code", ids: ["op", "op-task", "receipt"]))
        XCTAssertNil(runs["owner-task"])
    }
}
