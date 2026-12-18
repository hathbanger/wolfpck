import Foundation
import XCTest
@testable import WolfpackKit

final class RecentChatMessagesTests: XCTestCase {
    func testPreviewsComeFromVisibleConversationMessagesOnly() throws {
        let wire = """
        [
          {"id":"a","thread":"scout","author":"scout","kind":"text","at":1,"body":{"text":"The first map."}},
          {"id":"b","thread":"scout","author":"owner","kind":"text","at":2,"body":{"text":"Update the trail.\\nUse the south ridge."}},
          {"id":"c","thread":"scout","author":"scout","kind":"text","at":3,"hidden":1,"body":{"text":"Hidden"}},
          {"id":"d","thread":"scout","author":"removed","kind":"text","at":4,"body":{"text":"Archived author"}},
          {"id":"e","thread":"group","author":"rook","kind":"text","at":5,"body":{"text":"The old group message."}},
          {"id":"f","thread":"group","author":"owner","kind":"upload","at":6,"body":{"files":[{"name":"Trail map.pdf","hash":"sample"}]}},
          {"id":"g","thread":"group","author":"rook","kind":"card","at":7,"body":{"text":"Decision details"}},
          {"id":"h","thread":"private","author":"rook","kind":"text","at":8,"body":{"text":"Private consultation"}}
        ]
        """
        let events = try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
        let agents = try JSONDecoder().decode([Agent].self, from: Data(#"[{"id":"scout","name":"Scout"},{"id":"rook","name":"Rook"}]"#.utf8))
        let snapshot = PackSnapshot(rev: 1, agents: agents, threads: [], events: events,
                                    tasks: [], cards: [], raw: .object([:]))
        let result = RecentChatMessage.latest(in: snapshot, threads: ["scout", "group", "empty"])
        XCTAssertEqual(result.keys.sorted(), ["group", "scout"])
        XCTAssertEqual(result["scout"]?.text, "Update the trail. Use the south ridge.")
        XCTAssertEqual(result["scout"]?.isOwner, true)
        XCTAssertEqual(result["group"]?.text, "Trail map.pdf")
        XCTAssertEqual(result["group"]?.date, events[5].date)
    }

    func testOwnerPreviewsSkipRepliesAndHiddenMessages() throws {
        let wire = #"""
        [
          {"id":"a","thread":"scout","author":"owner","kind":"upload","at":1,"body":{"files":[{"name":"Trail map.pdf","hash":"sample"}]}},
          {"id":"b","thread":"scout","author":"owner","kind":"text","at":2,"hidden":1,"body":{"text":"Hidden"}},
          {"id":"c","thread":"scout","author":"scout","kind":"text","at":3,"body":{"text":"Found it."}},
          {"id":"d","thread":"rook","author":"scout","kind":"text","at":4,"body":{"text":"Unsolicited update."}}
        ]
        """#
        let events = try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
        let agents = try JSONDecoder().decode([Agent].self, from: Data(#"[{"id":"scout","name":"Scout"}]"#.utf8))
        let snapshot = PackSnapshot(rev: 1, agents: agents, threads: [], events: events,
                                    tasks: [], cards: [], raw: .object([:]))
        let result = RecentChatMessage.latest(in: snapshot, threads: ["scout", "rook"], ownerOnly: true)
        XCTAssertEqual(result.keys.sorted(), ["scout"])
        XCTAssertEqual(result["scout"]?.text, "Trail map.pdf")
        XCTAssertEqual(result["scout"]?.date, events[0].date)
    }
}
