import XCTest
@testable import WolfpackUI

@MainActor final class AssignmentOutboxTests: XCTestCase {
    private func key(_ id: String, _ revision: Int = 1) -> AssignmentVersion {
        .init(id: id, attempt: nil, workshop: nil, input: nil, revision: revision, status: .needsInput, failed: false)
    }

    private struct Offline: LocalizedError {
        var errorDescription: String? { "Offline" }
    }

    func testIndependentSwipesCanFinishInReverseOrderAndRetryOnlyTheFailure() async {
        let queue = AssignmentOutbox()
        let first = key("one"), second = key("two")
        let started = expectation(description: "first started")
        var resume: CheckedContinuation<Void, Never>?
        queue.submit(.workshop, for: first) {
            await withCheckedContinuation { resume = $0; started.fulfill() }
            throw Offline()
        }
        XCTAssertFalse(queue.visible(first))
        queue.submit(.cancel, for: first) { XCTFail("Already sending") }
        let done = expectation(description: "second finished")
        queue.submit(.deny, for: second) { done.fulfill() }
        XCTAssertFalse(queue.visible(second))
        await fulfillment(of: [started, done], timeout: 2)
        XCTAssertTrue(queue.sending(first))
        XCTAssertFalse(queue.sending(second))
        resume?.resume()
        for _ in 0..<100 where queue.sending(first) { await Task.yield() }
        XCTAssertTrue(queue.visible(first))
        XCTAssertEqual(queue.failure(first), .init(action: .workshop, message: "Offline"))
        XCTAssertFalse(queue.visible(second))
        let retry = expectation(description: "retry finished")
        queue.submit(.workshop, for: first) { retry.fulfill() }
        XCTAssertNil(queue.failure(first))
        await fulfillment(of: [retry], timeout: 2)
        XCTAssertFalse(queue.visible(first))
        XCTAssertFalse(queue.sending(first))
    }

    func testLateFailureCannotResurrectAnObsoleteAttempt() async {
        let queue = AssignmentOutbox()
        let old = key("one"), new = key("one", 2)
        let done = expectation(description: "old attempt finished")
        queue.submit(.cancel, for: old) { done.fulfill(); throw Offline() }
        queue.retire([old], keeping: [new])
        XCTAssertTrue(queue.visible(new))
        await fulfillment(of: [done], timeout: 2)
        XCTAssertNil(queue.failure(old))
        XCTAssertNil(queue.failure(new))
    }
}
