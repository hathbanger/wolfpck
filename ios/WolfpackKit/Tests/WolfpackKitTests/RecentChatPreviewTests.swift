import Foundation
import XCTest
@testable import WolfpackKit

final class RecentChatPreviewTests: XCTestCase {
    private func recent(_ preview: String?) throws -> CommandCenterHome.RecentChat {
        var payload = ["pack": "pack", "packName": "Pack", "thread": "thread", "title": "Wolf"]
        payload["preview"] = preview
        return try JSONDecoder().decode(CommandCenterHome.RecentChat.self, from: JSONEncoder().encode(payload))
    }

    func testKeepsMarkdownLinkLabelWithoutDestinationAndPreservesWireValue() throws {
        let source = "**Merged** [PR #1091](https://github.com/acme/app/pull/1091)."
        let chat = try recent(source)
        XCTAssertEqual(chat.plainPreview, "Merged PR #1091.")
        XCTAssertEqual(chat.preview, source)
    }

    func testLegacyTruncationInLinkDestination() throws {
        let chat = try recent("See [PR #1091](https://example.com/a-long-destina")
        XCTAssertEqual(chat.plainPreview, "See PR #1091")
    }

    func testBareAndAutolinkURLsBecomePlainPlaceholders() throws {
        let chat = try recent("See https://example.com/pull/1091, then <https://example.com/log>.")
        XCTAssertEqual(chat.plainPreview, "See Link, then Link.")
    }

    func testPlainTextAttachmentLabelsAndMissingPreviews() throws {
        XCTAssertEqual(try recent("2 attachments").plainPreview, "2 attachments")
        XCTAssertEqual(try recent("  Hello\n   world  ").plainPreview, "Hello world")
        XCTAssertNil(try recent("   ").plainPreview)
        XCTAssertNil(try recent(nil).plainPreview)
    }
}
