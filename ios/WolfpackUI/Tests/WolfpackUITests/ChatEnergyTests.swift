import UIKit
import XCTest
import WolfpackKit
@testable import WolfpackUI

@MainActor final class ChatEnergyTests: XCTestCase {
    func testAssignmentSummaryTracksChangesToStatusFailureAndOrder() {
        let cache = AssignmentSummaryCache()
        let stopped = WolfpackChatWorkItem(id: "a", title: "Test", progress: .init(status: .stopping), failure: nil, destination: nil)
        let active = WolfpackChatWorkItem(id: "a", title: "Test", progress: .init(status: .working), failure: nil, destination: nil)
        let review = WolfpackChatWorkItem(id: "b", title: "Review", progress: .init(status: .inReview), failure: nil, destination: nil)
        let failed = WolfpackChatWorkItem(id: "b", title: "Review", progress: .init(status: .inReview),
                                         failure: .init(id: "f", content: .owner("Blocked")), destination: nil)
        let first = cache.summary(for: [review, active])
        XCTAssertTrue(first.hasWorking)
        XCTAssertEqual(first.tones, [.working, .review])
        XCTAssertEqual(cache.summary(for: [review, active]).label, first.label)
        let next = cache.summary(for: [review, stopped])
        XCTAssertFalse(next.hasWorking)
        XCTAssertEqual(next.pulsing, 1)
        XCTAssertNotEqual(first.label, next.label)
        let attention = cache.summary(for: [failed, stopped])
        XCTAssertEqual(attention.tones, [.working, .attention])
        XCTAssertTrue(attention.label.contains("1 needs attention"))
        XCTAssertEqual(cache.summary(for: [stopped, failed]).ids, ["a", "b"])
        XCTAssertEqual(cache.summary(for: []).label, "Work history")
    }

    private let key = ChatPhotoCache.Key(pack: "p", thread: "t", event: "e", hash: "file")

    private func image() -> Data {
        UIGraphicsImageRenderer(size: .init(width: 20, height: 20)).pngData { context in
            context.fill(.init(x: 0, y: 0, width: 20, height: 20))
        }
    }

    func testSharedDownloadsThumbnailSizesAndScope() async throws {
        let cache = ChatPhotoCache()
        let bytes = image()
        var calls = 0
        let first = Task { @MainActor in
            try await cache.photo(key, size: 10) { calls += 1; await Task.yield(); return bytes }
        }
        let second = try await cache.photo(key, size: 10) { calls += 1; await Task.yield(); return bytes }
        let original = try await first.value
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(original.0, bytes)
        XCTAssertTrue(original.1 === second.1)
        let resized = try await cache.photo(key, size: 6) { calls += 1; return bytes }
        XCTAssertEqual(resized.1.cgImage?.width, 6)
        XCTAssertEqual(calls, 1)
        let other = ChatPhotoCache.Key(pack: "p", thread: "other", event: "e", hash: "file")
        _ = try await cache.photo(other, size: 10) { calls += 1; return bytes }
        XCTAssertEqual(calls, 2)
        cache.clear()
        _ = try await cache.photo(key, size: 10) { calls += 1; return bytes }
        XCTAssertEqual(calls, 3)
    }

    func testEvictionAndHiddenEventDuringDownload() async throws {
        let bytes = image()
        for cache in [ChatPhotoCache(byteLimit: 1), ChatPhotoCache(decodedLimit: 1)] {
            var calls = 0
            for _ in 0..<2 {
                _ = try await cache.photo(key, size: 10) { calls += 1; return bytes }
            }
            XCTAssertEqual(calls, 2)
        }
        let cache = ChatPhotoCache()
        let snapshot = PackSnapshot(rev: 2, agents: [], threads: [], events: [], tasks: [], cards: [], raw: .object([:]))
        do {
            _ = try await cache.photo(key, size: 10) {
                cache.retainVisible(in: snapshot, pack: "p")
                return bytes
            }
            XCTFail("A removed event must not repopulate the cache")
        } catch is CancellationError {}
        var reloaded = false
        _ = try await cache.photo(key, size: 10) { reloaded = true; return bytes }
        XCTAssertTrue(reloaded)
    }
}
