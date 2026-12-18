import Foundation
import XCTest
@testable import WolfpackKit

final class SavedChatMessageTests: XCTestCase {
    func testSavedReferencesOnlyResolveCurrentVisibleMessagesInTheirThread() throws {
        let wire = """
        {
          "agents":[{"id":"scout","name":"Scout"}],
          "threads":[{"id":"chat","owner":"scout"},{"id":"peer","owner":"scout","peer":"rook"},{"id":"council","owner":"scout"}],
          "councils":[{"id":"council"}],
          "events":[
            {"id":"visible","thread":"chat","author":"scout","kind":"text","at":1,"body":{"text":"Current text"}},
            {"id":"hidden","thread":"chat","author":"scout","kind":"text","at":2,"hidden":1,"body":{"text":"Old text"}},
            {"id":"private","thread":"peer","author":"scout","kind":"text","at":3,"body":{"text":"Private consultation"}},
            {"id":"ruling","thread":"council","author":"scout","kind":"text","at":4,"body":{"text":"Council text"}},
            {"id":"removed","thread":"chat","author":"archived","kind":"text","at":5,"body":{"text":"Archived wolf"}}
          ]
        }
        """
        let decoder = JSONDecoder()
        let raw = try decoder.decode(JSONValue.self, from: Data(wire.utf8))
        func read<T: Decodable>(_ type: T.Type, _ name: String) throws -> [T] {
            try decoder.decode([T].self, from: JSONEncoder().encode(raw[name] ?? .array([])))
        }
        let snapshot = try PackSnapshot(rev: 1, agents: read(Agent.self, "agents"),
                                        threads: read(ChatThread.self, "threads"), events: read(ChatEvent.self, "events"),
                                        tasks: [], cards: [], raw: raw)
        func reference(_ thread: String, _ event: String) -> SavedChatMessage {
            .init(id: .init(pack: "pack", thread: thread, event: event))
        }
        let original = reference("chat", "visible")
        let items = [original, reference("other", "visible"), reference("chat", "hidden"), reference("chat", "deleted"),
                     reference("peer", "private"), reference("council", "ruling"), reference("chat", "removed")]
        let result = SavedChatMessage.visibleEvents(in: snapshot, for: items)
        XCTAssertEqual(Array(result.keys), [original.id])
        XCTAssertEqual(result[original.id]?.text, "Current text")
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(items), as: UTF8.self).contains("Current text"))
    }
}
