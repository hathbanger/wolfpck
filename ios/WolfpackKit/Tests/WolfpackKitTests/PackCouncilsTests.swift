import Foundation
import XCTest
@testable import WolfpackKit

final class PackCouncilsTests: XCTestCase {
    func testRoomsAndHearingEvidenceStayScopedToTheirOriginalSitting() throws {
        let wire = """
        {
          "councils":[
            {"id":"a","name":"Release","series":"a","number":1,"title":""},
            {"id":"b","name":"Release","series":"b","number":1,"title":""},
            {"id":"a2","name":"Release","series":"a","number":2,"title":"Trial"},
            {"id":"removed","name":"Archived","series":"removed","number":1,"title":""}
          ],
          "agents":[{"id":"a1","name":"Lead"},{"id":"a2-agent","name":"Review"}],
          "threads":[{"id":"a","owner":"a1"},{"id":"b","owner":"a1"},{"id":"a2","owner":"a1"}],
          "councilMembers":[
            {"id":"a1","council":"a2","kind":"agent","chair":1,"name":"Lead","lens":"Proof"},
            {"id":"a2-agent","council":"a2","kind":"agent","chair":0,"name":"Proof","lens":"Product evidence"},
            {"id":"owner","council":"a2","kind":"human","chair":0,"name":"Owner","lens":""}
          ],
          "councilSessions":[
            {"id":"r1","council":"a","objective":"Earlier proposal","phase":"assessed","opened":1000},
            {"id":"r2","council":"a2","objective":"New proposal","phase":"debating","opened":2000,"round":2,"rounds":3},
            {"id":"rb","council":"b","objective":"Separate proposal","phase":"assessed","opened":2500}
          ],
          "councilHearings":[
            {"id":"hearing-2","session":"r2","council":"a2","name":"Guest","state":"open","closing":0,"status":"Reading"},
            {"id":"other-hearing","session":"rb","council":"b","name":"Other guest","state":"closed","closing":0,"status":""},
            {"id":"misplaced","session":"r2","council":"b","name":"Inconsistent record","state":"open","closing":0}
          ],
          "councilDocket":[
            {"id":"later","hearing":"hearing-2","n":2,"kind":"question","owner":"a1","title":"Is this recorded?", "answer":"Yes."},
            {"id":"first","hearing":"hearing-2","n":1,"kind":"blocker","owner":"a2-agent","title":"Proof is missing",
             "detail":"Which build passed?","answer":"The prior build.","ruling":"unproven","reason":"Use the shipping build."},
            {"id":"foreign","hearing":"other-hearing","n":1,"kind":"finding","owner":"a2-agent","title":"Other hearing evidence"}
          ],
          "councilReports":[
            {"id":"report-1","session":"r1","version":1,"markdown":"# Earlier proposal"},
            {"id":"report-b","session":"rb","version":1,"markdown":"# Separate proposal"}
          ],
          "events":[
            {"id":"shown","thread":"a2","author":"a1","kind":"text","at":3000,"body":{"text":"A visible Council reply."}},
            {"id":"hidden","thread":"a2","author":"a1","kind":"text","at":3010,"hidden":1,"body":{"text":"Hidden reply."}},
            {"id":"private","thread":"private","author":"a1","kind":"text","at":3020,"body":{"text":"Private reply."}},
            {"id":"outsider","thread":"a2","author":"unknown","kind":"text","at":3030,"body":{"text":"Unseated author."}}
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
        let councils = PackCouncils(snapshot: snapshot)
        XCTAssertEqual(councils.series.map(\.id), ["a", "b"])
        XCTAssertEqual(councils.series[0].sittings.map(\.id), ["a", "a2"])
        XCTAssertEqual(councils.series[0].sittings.first?.latest?.reports.map(\.id), ["report-1"])
        let sitting = try XCTUnwrap(councils.series[0].sittings.last)
        let review = try XCTUnwrap(sitting.latest)
        XCTAssertEqual(review.round, 2)
        XCTAssertTrue(review.isWorking)
        XCTAssertTrue(review.reports.isEmpty)
        XCTAssertEqual(review.hearings.map(\.id), ["hearing-2"])
        let points = try XCTUnwrap(review.hearings.first?.points)
        XCTAssertEqual(points.map(\.status), [.unproven, .answered])
        XCTAssertEqual(points.first?.detail, "Which build passed?")
        XCTAssertEqual(points.first?.answer, "The prior build.")
        XCTAssertEqual(points.first?.reason, "Use the shipping build.")
        XCTAssertEqual(sitting.seats.map(\.id), ["a1", "a2-agent"])
        XCTAssertEqual(sitting.mention(for: sitting.seats[0]), "lead")
        XCTAssertEqual(sitting.mention(for: sitting.seats[1]), "productevidence")
        XCTAssertEqual(PackCouncils.discussion(in: snapshot, sitting: sitting).map(\.id), ["shown"])
    }
}
