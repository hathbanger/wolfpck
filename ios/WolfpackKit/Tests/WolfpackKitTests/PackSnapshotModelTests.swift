import XCTest
@testable import WolfpackKit

final class PackSnapshotModelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    func testModelsAcceptAnOlderServerThatOmitsOptionalFields() throws {
        XCTAssertNil(try decode(Agent.self, #"{"id":"a","name":"Ada"}"#).portraitIndex)
        XCTAssertNil(try decode(ChatThread.self, #"{"id":"t","owner":"a"}"#).peer)
        XCTAssertFalse(try decode(Pack.self, #"{"id":"p","name":"Pack"}"#).isPaused)
        XCTAssertNil(try decode(ChatEvent.self, #"{"id":"e","thread":"t","author":"owner","kind":"text","body":{},"at":1}"#).hidden)
        XCTAssertNil(try decode(WorkTask.self, #"{"id":"w","root":"r","owner":"a","thread":"t","depth":0,"state":"queued","input":"Go"}"#).displayTitle)
    }

    func testModelsIgnoreFieldsFromANewerServerAndAcceptNulls() throws {
        let agent = try decode(Agent.self, #"{"id":"a","name":"Ada","color":null,"portrait_index":3,"later":{"nested":true}}"#)
        XCTAssertEqual(agent.portraitIndex, 3)
        XCTAssertNil(agent.color)
        let result = try SnapshotHistory.snapshot(from: Data(#"{"rev":4,"agents":[{"id":"a","name":"Ada"}],"laterSection":[1]}"#.utf8), enveloped: false)
        guard case .snapshot(let snapshot) = result else { return XCTFail("Expected a snapshot") }
        XCTAssertEqual(snapshot.agents.map(\.id), ["a"])
        XCTAssertTrue(snapshot.threads.isEmpty)
        XCTAssertNil(snapshot.raw[.threads])
    }
}
