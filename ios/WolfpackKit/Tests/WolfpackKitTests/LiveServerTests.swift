import XCTest
@testable import WolfpackKit

/// Runs against a real wolfpackd when WOLFPACK_LIVE_URL and WOLFPACK_LIVE_CODE (a fresh pairing code) are set.
final class LiveServerTests: XCTestCase {
    func testPairsReadsSendsAndStreams() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["WOLFPACK_LIVE_URL"].flatMap(URL.init(string:)), let code = env["WOLFPACK_LIVE_CODE"] else {
            throw XCTSkip("Set WOLFPACK_LIVE_URL and WOLFPACK_LIVE_CODE to run against a real server")
        }
        let client = WolfpackClient(config: ServerConfig(api: url, passkeyOrigin: "http://localhost", rpId: "localhost"), store: MemoryTokenStore())
        try await client.pair(code: code, name: "WolfpackKit live test")
        let session = try await client.deviceSession()
        XCTAssertEqual(session.device.name, "WolfpackKit live test")
        let packs = try await client.packs()
        let pack = try XCTUnwrap(packs.first)
        guard case .snapshot(let snap) = try await client.snapshot(pack: pack.id) else { return XCTFail("expected a snapshot") }
        guard case .unchanged = try await client.snapshot(pack: pack.id, rev: snap.rev) else { return XCTFail("expected unchanged at the current rev") }
        let thread = try XCTUnwrap(snap.threads.first { $0.peer == nil })

        let stream = try await client.events()
        var iterator = stream.makeAsyncIterator()
        let first = try await iterator.next()
        XCTAssertEqual(first, .hello)
        try await client.sendMessage(pack: pack.id, thread: thread.id, text: "Hello from the iOS client")
        var changed = false
        for _ in 0..<20 {
            if case .changed(let p, let rev)? = try await iterator.next(), p == pack.id, rev > snap.rev { changed = true; break }
        }
        XCTAssertTrue(changed, "a change event arrives for the Pack after sending")
        guard case .snapshot(let after) = try await client.snapshot(pack: pack.id, rev: snap.rev) else { return XCTFail("expected a new snapshot") }
        XCTAssertTrue(after.events.contains { $0.isOwner && $0.text == "Hello from the iOS client" })
    }
}
