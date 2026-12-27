import XCTest
@testable import WolfpackUI

@MainActor final class ChatMomentsTests: XCTestCase {
    func testOnlyLatchUpdatesGetTheCard() {
        XCTAssertEqual(LatchUpdate("Latch · Proof already has access.")?.text, "Proof already has access.")
        XCTAssertNil(LatchUpdate("Latch is checking it."))
        XCTAssertNil(LatchUpdate("I asked. Latch · done"))
        XCTAssertNil(LatchUpdate("Latch · "))
    }

    func testTheBurstRisesThenFalls() {
        for piece in ChatCelebration.pieces {
            XCTAssertLessThan(ChatCelebration.position(piece, at: 0.2).y, 0.78)
            XCTAssertGreaterThan(ChatCelebration.position(piece, at: ChatCelebration.duration).y,
                                 ChatCelebration.position(piece, at: ChatCelebration.duration - 0.2).y)
        }
    }

    func testACelebrationIgnoresTouchesAndRemovesItself() async throws {
        for still in [false, true] {
            let host = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
            ChatCelebration.play(in: host, colors: Array(repeating: .red, count: 5), still: still)
            XCTAssertEqual(host.subviews.count, 1)
            XCTAssertNil(host.hitTest(CGPoint(x: 195, y: 422), with: nil)?.superview)
            try await Task.sleep(for: .seconds(ChatCelebration.duration + 0.5))
            XCTAssertTrue(host.subviews.isEmpty)
        }
    }

    func testFollowingStopsWhenTheTranscriptFlipsBetweenTwoHeights() {
        var motion = TranscriptFollowMotion()
        let start = Date(timeIntervalSince1970: 0)
        let flips = (0..<40).filter { step in
            motion.accepts(contentHeight: step.isMultiple(of: 2) ? 796 : 952, viewportHeight: 624, at: start.addingTimeInterval(Double(step) * 0.01))
        }
        XCTAssertEqual(flips, [0, 1, 2, 3])
        XCTAssertTrue(motion.accepts(contentHeight: 796, viewportHeight: 624, at: start.addingTimeInterval(3)))
    }

    func testFollowingKeepsUpWithNewTextAndTheKeyboard() {
        var motion = TranscriptFollowMotion()
        let start = Date(timeIntervalSince1970: 0)
        for step in 0..<30 {
            let now = start.addingTimeInterval(Double(step) * 0.01)
            XCTAssertTrue(motion.accepts(contentHeight: 800 + Double(step), viewportHeight: 624, at: now))
            XCTAssertTrue(motion.accepts(contentHeight: 700, viewportHeight: 624 - Double(step), at: now))
        }
    }

    func testAMessagePreviewsItsFirstLink() {
        XCTAssertEqual(LinkPreviewCard.firstLink("See https://example.com/a?b=1, then more.")?.absoluteString, "https://example.com/a?b=1")
        XCTAssertNil(LinkPreviewCard.firstLink("http://example.com"))
    }
}
