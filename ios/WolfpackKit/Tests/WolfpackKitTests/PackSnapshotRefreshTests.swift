import XCTest
@testable import WolfpackKit

final class PackSnapshotRefreshTests: XCTestCase {
    @MainActor func testActionCoversNoticeOrFetchesMissingRevision() async {
        for received in [2, 3] {
            let refresh = PackSnapshotRefresh()
            var revision = 1
            var requests = 0
            let (started, begin) = AsyncStream<Void>.makeStream()
            let (resume, finish) = AsyncStream<Void>.makeStream()
            let action = Task { @MainActor in
                await refresh.run(pack: "p", through: nil, current: { revision }) {
                    requests += 1
                    begin.finish()
                    for await _ in resume {}
                    revision = received
                }
            }
            for await _ in started {}
            let (joined, signal) = AsyncStream<Void>.makeStream()
            let notice = Task { @MainActor in
                await refresh.run(pack: "p", through: 3, current: {
                    signal.finish()
                    return revision
                }) {
                    requests += 1
                    revision = 3
                }
            }
            for await _ in joined {}
            XCTAssertEqual(requests, 1)
            var other = 0
            await refresh.run(pack: "other", through: 3, current: { nil }) { other += 1 }
            XCTAssertEqual(other, 1)
            finish.finish()
            await action.value
            await notice.value
            XCTAssertEqual(revision, 3)
            XCTAssertEqual(requests, received == 3 ? 1 : 2)
            await refresh.run(pack: "p", through: nil, current: { revision }) { requests += 1 }
            XCTAssertEqual(requests, received == 3 ? 2 : 3)
        }
    }

    @MainActor func testErrorsReleaseWaitersAndOldNoticesDoNoWork() async {
        let refresh = PackSnapshotRefresh()
        do {
            try await refresh.run(pack: "p", through: 3, current: { 1 }) { throw CancellationError() }
            XCTFail("Expected failure")
        } catch {}
        var requests = 0
        await refresh.run(pack: "p", through: 3, current: { 2 }) { requests += 1 }
        await refresh.run(pack: "p", through: 3, current: { 3 }) { requests += 1 }
        XCTAssertEqual(requests, 1)
    }
}
