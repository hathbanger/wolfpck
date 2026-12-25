import Foundation
import XCTest
@testable import WolfpackKit

final class SlashCommandsTests: XCTestCase {
    private func commands() throws -> [SlashCommand] {
        let wire = """
        [
          {"id":"replay-inbox","kind":"skill","description":"Replay it","members":[{"id":"k","name":"Kestrel"}],"everyone":true},
          {"id":"verify-pins","kind":"extension","description":"Check pins",
           "members":[{"id":"k","name":"Kestrel"},{"id":"s","name":"Summit"}],"everyone":false}
        ]
        """
        return try JSONDecoder().decode([SlashCommand].self, from: Data(wire.utf8))
    }

    func testMenuOpensOnlyWhileTheLeadingNameIsBeingTyped() {
        XCTAssertEqual(SlashCommands.query(in: "/"), "")
        XCTAssertEqual(SlashCommands.query(in: "/Re-play_1.0"), "re-play_1.0")
        XCTAssertEqual(SlashCommands.query(in: "/notes"), "notes")
        for draft in ["", "hello", " /re", "see /re", "/re ", "/re\n", "/usr/bin", "/note", "/Goal"] {
            XCTAssertNil(SlashCommands.query(in: draft), draft)
        }
    }

    func testFilteringMatchesAnyPartOfTheName() throws {
        let all = try commands()
        XCTAssertEqual(SlashCommands.matches(all, query: "").map(\.id), ["replay-inbox", "verify-pins"])
        XCTAssertEqual(SlashCommands.matches(all, query: "inbox").map(\.id), ["replay-inbox"])
        XCTAssertEqual(SlashCommands.matches(all, query: "pin").map(\.id), ["verify-pins"])
        XCTAssertTrue(SlashCommands.matches(all, query: "missing").isEmpty)
    }

    func testPickingFillsTheCommandAndClosesTheMenu() throws {
        let text = SlashCommands.insertion(try commands()[0])
        XCTAssertEqual(text, "/replay-inbox ")
        XCTAssertNil(SlashCommands.query(in: text))
    }

    func testDetailNamesMembersOnlyWhenNotEveryoneCanUseIt() throws {
        XCTAssertEqual(try commands().map(\.detail), ["Replay it", "Kestrel, Summit only · Check pins"])
    }
}
