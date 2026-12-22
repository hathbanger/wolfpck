import XCTest
@testable import WolfpackKit

final class ExternalConversationUpdatesTests: XCTestCase {
    @MainActor func testHandshakeStopsPollingAndEachBurstQueuesJustOneRead() async throws {
        let feed = ExternalConversationUpdates(fallback: .milliseconds(5))
        let connection = feed.connected()
        let marker = try XCTUnwrap(EventStreamParser.decode(#"{"type":"externalConversations"}"#))
        feed.receive(marker, on: connection)
        var calls = 0
        let watching = Task { @MainActor in
            await feed.follow {
                calls += 1
                if calls == 2 {
                    for _ in 0..<20 { feed.receive(marker, on: connection) }
                }
                return true
            }
        }
        defer { watching.cancel() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(calls, 1)
        feed.receive(marker, on: connection)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(calls, 3)
        feed.disconnected(connection)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertGreaterThan(calls, 4)
        let next = feed.connected()
        feed.receive(marker, on: next)
        try await Task.sleep(for: .milliseconds(30))
        let afterReconnect = calls
        feed.disconnected(connection)
        feed.receive(marker, on: connection)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(calls, afterReconnect)
        watching.cancel()
        await watching.value
        feed.receive(marker, on: next)
        XCTAssertEqual(calls, afterReconnect)
    }

    @MainActor func testOldServersFailedReadsAndMissedHeartbeatsFallBack() async throws {
        let feed = ExternalConversationUpdates(fallback: .milliseconds(5), timeout: .milliseconds(40))
        let id = feed.connected()
        feed.receive(.hello, on: id)
        feed.receive(.other(type: "ping"), on: id)
        var calls = 0
        var success = true
        let watching = Task { @MainActor in
            await feed.follow {
                calls += 1
                return success
            }
        }
        defer { watching.cancel() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertGreaterThan(calls, 1)
        let before = calls
        success = false
        feed.receive(.other(type: "externalConversations"), on: id)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertGreaterThan(calls, before + 1)
        success = true
        feed.receive(.other(type: "externalConversations"), on: id)
        let after = calls
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertGreaterThan(calls, after + 1)
    }

    private func page(_ ids: [String], before: Int?) throws -> ExternalConversations {
        let rows = ids.map { ["id": $0, "direction": "incoming", "text": "row"] }
        let json: [String: Any] = ["messages": rows, "conversations": [], "before": before as Any]
        return try JSONDecoder().decode(ExternalConversations.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func window(_ result: ExternalConversations) -> ExternalConversations.Window {
        .init(messages: result.messages, before: result.before)
    }

    func testReplacingExternalPageKeepsEarlierHistoryButDropsRemovedReplies() async throws {
        let old = try window(page(["2","4","4-legacy-brief","5"], before: 2))
        let next = try page(["4","6"], before: 4)
        let updated = try await next.updating(old, recheckHistory: false) { _ in throw WolfpackError.invalidResponse }
        XCTAssertEqual(updated.messages.map(\.id), ["2","4","6"])
        let removed = try page([], before: nil)
        let empty = try await removed.updating(old, recheckHistory: false) { _ in throw WolfpackError.invalidResponse }
        XCTAssertTrue(empty.messages.isEmpty)
    }

    func testReconnectAcrossMoreThanTwoPagesLeavesNoGap() async throws {
        let old = try window(page((21...100).map(String.init), before: 21))
        let latest = try page((201...280).map(String.init), before: 201)
        var requests: [Int] = []
        let updated = try await latest.updating(old, recheckHistory: false) { cursor in
            requests.append(cursor)
            return try self.page(((cursor - 80)..<cursor).map(String.init), before: cursor - 80)
        }
        XCTAssertEqual(requests, [201,121])
        XCTAssertEqual(updated.messages.map(\.id), (21...280).map(String.init))
        XCTAssertEqual(updated.before, 21)
        let oldest = try page((1...20).map(String.init), before: nil).prepending(to: updated)
        XCTAssertEqual(oldest.messages.map(\.id), (1...280).map(String.init))
        XCTAssertNil(oldest.before)
    }

    @MainActor func testVisibilityChangeReloadsOlderLinkedRows() async throws {
        let feed = ExternalConversationUpdates()
        let id = feed.connected()
        feed.receive(.other(type: "externalConversations"), on: id)
        let previous = feed.historyRevision
        feed.receive(.other(type: "externalHistory"), on: id)
        let old = try window(page(["1","2","2-legacy-brief","3","4"], before: nil))
        let newest = try page(["3","4"], before: 3)
        let next = try await newest.updating(old, recheckHistory: previous != feed.historyRevision) { cursor in
            XCTAssertEqual(cursor, 3)
            return try self.page(["1"], before: nil)
        }
        XCTAssertEqual(next.messages.map(\.id), ["1","3","4"])
    }

    func testRestoredRowsBeforeFirstVisibleMessageReappear() async throws {
        let old = try window(page(["3","4"], before: nil))
        let latest = try page(["3","4"], before: 3)
        let updated = try await latest.updating(old, recheckHistory: true) { cursor in
            XCTAssertEqual(cursor, 3)
            return try self.page(["1","2"], before: nil)
        }
        XCTAssertEqual(updated.messages.map(\.id), ["1","2","3","4"])
        XCTAssertNil(updated.before)
    }

    @MainActor func testOlderPullToRefreshCannotReplaceLiveDirectory() async throws {
        let requests = ExternalConversationRequests()
        let result = try page([], before: nil)
        let (entered, begin) = AsyncStream<Void>.makeStream()
        let (release, finish) = AsyncStream<Void>.makeStream()
        let pull = Task { @MainActor in
            try await requests.load {
                begin.finish()
                for await _ in release {}
                return result
            }
        }
        for await _ in entered {}
        let live = try await requests.load { result }
        finish.finish()
        let stale = try await pull.value
        XCTAssertNotNil(live)
        XCTAssertNil(stale)
    }
}
