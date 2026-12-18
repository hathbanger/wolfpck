import Foundation
import XCTest
@testable import WolfpackKit

final class LibrarianExchangeTests: XCTestCase {
    func testReplyReadsNotesAndTypedFollowUps() throws {
        let json = """
        {"id":"question-1","question":"What should I check?","answer":"Keep the receipt.",
         "notes":"Read the **saved receipt**.","next":[{"text":"Where is it stored?","kind":"deeper","keys":["doc/handoffs.md"]},
         {"text":"Who reads the receipt?","kind":"sideways"},{"text":"Which guides disagree?","kind":"tidy"},
         {"text":"Do retries use the same receipt?","kind":"wild"}],"sources":[],"pending":false}
        """
        let reply = try JSONDecoder().decode(LibrarianExchange.self, from: Data(json.utf8))

        XCTAssertEqual(reply.answer, "Keep the receipt.")
        XCTAssertEqual(reply.notes, "Read the **saved receipt**.")
        XCTAssertEqual(reply.next?.map(\.kind), ["deeper", "sideways", "tidy", "wild"])
        XCTAssertEqual(reply.next?.first?.text, "Where is it stored?")
        XCTAssertEqual(reply.next?.first?.keys, ["doc/handoffs.md"])
        XCTAssertNil(reply.next?.last?.keys)
    }

    func testOlderSavedReplyLoadsWithoutNotesOrFollowUps() throws {
        let json = """
        {"id":"older","question":"What changed?","answer":"The review is ready.","sources":[],"pending":false}
        """
        let reply = try JSONDecoder().decode(LibrarianExchange.self, from: Data(json.utf8))

        XCTAssertEqual(reply.answer, "The review is ready.")
        XCTAssertNil(reply.notes)
        XCTAssertNil(reply.next)
    }
}
