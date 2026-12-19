import Foundation
import XCTest
@testable import WolfpackKit

final class LibraryMarkdownTests: XCTestCase {
    func testDocumentBlocksKeepStructureAndStableHeadingLinks() throws {
        let source = """
        # First steps!

        Make **one** change.

        1. Open a Pack
           - Read the task

        > Keep the receipt.

        ```
        check the receipt
        ```

        | Task | Result |
        | --- | --- |
        | Review | Passed |

        ![Diagram](diagram.png)

        ## First steps!
        """

        let blocks = LibraryMarkdown.blocks(in: source)
        let headings = blocks.compactMap { block -> String? in
            if case .heading(_, let anchor) = block.style { return anchor }
            return nil
        }
        XCTAssertEqual(headings, ["first-steps", "first-steps-1"])
        XCTAssertTrue(blocks.contains { if case .list(let marker, let depth) = $0.style { return marker == "1." && depth == 1 }; return false })
        XCTAssertTrue(blocks.contains { if case .list(let marker, let depth) = $0.style { return marker == "•" && depth == 2 }; return false })
        XCTAssertTrue(blocks.contains { if case .quote = $0.style { return true }; return false })
        XCTAssertTrue(blocks.contains { if case .code = $0.style { return String($0.text.characters) == "check the receipt\n" }; return false })
        let rows = try XCTUnwrap(blocks.compactMap { block -> [LibraryMarkdown.Row]? in
            if case .table(let rows) = block.style { return rows }
            return nil
        }.first)
        XCTAssertEqual(rows.map { $0.cells.map { String($0.characters) } }, [["Task", "Result"], ["Review", "Passed"]])
        XCTAssertTrue(rows[0].header)
        XCTAssertTrue(blocks.contains { if case .image(let url) = $0.style { return url.relativeString == "diagram.png" }; return false })
        XCTAssertTrue(blocks[1].text.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true })
    }

    func testLibraryLinksStayRelativeToTheDocument() {
        let source = "docs/inside/Runbook.md"
        func document(_ reference: String) -> LibraryDocumentRoute? {
            LibraryDocumentRoute.document(from: source, link: URL(string: reference)!)
        }

        XCTAssertEqual(document("#first-steps"), .init(path: source, heading: "first-steps"))
        XCTAssertEqual(document("../Hand%20off.md#verify"), .init(path: "docs/Hand off.md", heading: "verify"))
        XCTAssertEqual(document("../../README"), .init(path: "README"))
        XCTAssertNil(document("../../../private.md"))
        XCTAssertNil(document("%2e%2e/%2e%2e/%2e%2e/private.md"))
        XCTAssertNil(document("../.hidden/Notes.md"))
        XCTAssertNil(document("/README.md"))
        XCTAssertNil(document("//host/README.md"))
        XCTAssertNil(document("file:///README.md"))
        XCTAssertNil(document("Notes.swift"))
        XCTAssertFalse(LibraryDocumentRoute.webLink(URL(string: "wolfpack://signout")!))
        XCTAssertFalse(LibraryDocumentRoute.webLink(URL(string: "https://user@example.com/")!))
        XCTAssertTrue(LibraryDocumentRoute.webLink(URL(string: "https://example.com/")!))
        XCTAssertEqual(LibraryDocumentRoute.image(from: source, link: URL(string: "../diagram.png")!), "docs/diagram.png")
        XCTAssertNil(LibraryDocumentRoute.image(from: source, link: URL(string: "https://example.com/p.png")!))
    }

    func testRepeatedHeadingsAvoidExistingNumberedAnchors() {
        let report = "# Checkpoints\n\n## Checkpoints-1\n\n## Checkpoints\n\n### Checkpoints-1"
        let anchors = LibraryMarkdown.blocks(in: report).compactMap { block -> String? in
            guard case .heading(_, let anchor) = block.style else { return nil }
            return anchor
        }
        XCTAssertEqual(anchors, ["checkpoints", "checkpoints-1", "checkpoints-2", "checkpoints-1-1"])
    }

    func testReplyPreviewKeepsCompleteLeadingBlocks() {
        let report = """
        ### Release check

        The two clients reconnected.

        ```text
        accepted = same_request_key
        ```

        The full report includes the retry receipt.
        """
        let blocks = LibraryMarkdown.blocks(in: report)
        let preview = LibraryMarkdown.replyPreview(in: blocks)
        XCTAssertEqual(preview.map { String($0.text.characters) }, ["Release check", "The two clients reconnected."])
        XCTAssertEqual(String(blocks.last!.text.characters), "The full report includes the retry receipt.")
        let long = LibraryMarkdown.blocks(in: String(repeating: "An unbroken block of evidence. ", count: 40))
        XCTAssertTrue(LibraryMarkdown.replyPreview(in: long).isEmpty)
    }

    func testChatKeepsLinkLabelsAndOnlyOpensWebURLs() throws {
        let source = "[Runbook](https://example.test/runbook), [Local](docs/README.md), [Private](file:///private.txt)."
        let chat = try XCTUnwrap(LibraryMarkdown.blocks(in: source, webLinksOnly: true).first)
        XCTAssertEqual(String(chat.text.characters), "Runbook, Local, Private.")
        XCTAssertEqual(chat.text.runs.compactMap(\.link?.absoluteString), ["https://example.test/runbook"])
        let document = try XCTUnwrap(LibraryMarkdown.blocks(in: source).first)
        XCTAssertTrue(document.text.runs.contains { $0.link?.relativeString == "docs/README.md" })
    }

    func testOwnerPageLinksAreOptInAndDoNotChangePublicPages() throws {
        let id = String(repeating: "1a", count: 24)
        let privateLink = "#owner-page/" + id
        let publicLink = "https://wolfpck.app/p/report"
        let source = "[Private](\(privateLink)) [Public](\(publicLink)) [Bad](#owner-page/short) [Other](#heading)"
        let ordinary = try XCTUnwrap(LibraryMarkdown.blocks(in: source, webLinksOnly: true).first)
        let owner = try XCTUnwrap(LibraryMarkdown.blocks(in: source, webLinksOnly: true, ownerPageLinks: true).first)
        XCTAssertEqual(ordinary.text.runs.compactMap(\.link?.absoluteString), [publicLink])
        XCTAssertEqual(owner.text.runs.compactMap(\.link?.absoluteString), [privateLink, publicLink])
        XCTAssertEqual(owner.text.runs.compactMap { $0.link.flatMap(WolfpackOwnerPage.id(for:)) }, [id])
        for target in [privateLink + "/extra", "#OWNER-PAGE/" + id, "#owner-page/" + id.uppercased(),
                       "https://example.test/" + privateLink, "//example.test/" + privateLink] {
            XCTAssertNil(WolfpackOwnerPage.id(for: try XCTUnwrap(URL(string: target))))
        }
        XCTAssertNil(WolfpackOwnerPage.id(for: try XCTUnwrap(URL(string: privateLink, relativeTo: URL(string: publicLink)))))
    }

}
