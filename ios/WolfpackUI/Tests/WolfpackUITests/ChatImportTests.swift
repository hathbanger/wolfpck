import UIKit
import XCTest
@testable import WolfpackUI

@MainActor final class ChatImportTests: XCTestCase {
    let member = WolfpackMember(id: "m", name: "Scout", color: "blue")
    let prior = WolfpackChatAttachment(id: "f", name: "Review.md", type: "text/markdown", size: 2, hash: "test")

    func testRecentsUseVisibleSentFilesAndAgentPageLinksOnly() throws {
        let link = "[Build report](#owner-page/" + String(repeating: "a", count: 48) + ")"
        let second = "[Next steps](#owner-page/" + String(repeating: "b", count: 48) + ")"
        let entries: [WolfpackChatEntry] = [
            .init(id: "1", content: .reply(member, link)),
            .init(id: "2", content: .attachments([prior], caption: nil, delivery: nil)),
            .init(id: "3", content: .reply(member, second + " [invalid](#owner-page/no)")),
            .init(id: "4", content: .attachments([prior], caption: nil, delivery: nil)),
            .init(id: "5", content: .attachments([prior], caption: nil, delivery: .sending)),
            .init(id: "6", content: .owner(link)),
        ]
        XCTAssertEqual(ChatImport.files(in: entries).map(\.event), ["4"])
        XCTAssertEqual(ChatImport.canvases(in: entries).map(\.link), [second,link])
        XCTAssertTrue(ChatImport.files(in: []).isEmpty)
    }

    func testStagingIsOrderedAndPreservesTheDraft() async throws {
        let bytes = UIGraphicsImageRenderer(size: .init(width: 20, height: 20)).pngData { context in
            context.fill(.init(x: 0, y: 0, width: 20, height: 20))
        }
        let draft = WolfpackChatDraft(text: "Keep me", quote: .init(id: "id", sender: "m", text: "Q"),
                                      groupRecipient: "m", nextPhotoNumber: 4)
        let previous = ChatImport.RecentFile(file: prior, event: "event")
        let selection = ChatImport(items: [
            .photo(bytes),
            .previous(previous) { event, hash in
                XCTAssertEqual(event, "event")
                XCTAssertEqual(hash, "test")
                return Data("Hi".utf8)
            },
            .photo(bytes),
        ])
        let result = try await selection.prepare(for: draft)
        XCTAssertEqual(result.attachments.map(\.name), ["Photo 4.png", "Review.md", "Photo 5.png"])
        XCTAssertEqual(result.attachments[1].data, Data("Hi".utf8))
        XCTAssertEqual(result.nextPhotoNumber, 6)
        XCTAssertEqual(result.text, draft.text)
        XCTAssertEqual(result.quote, draft.quote)
        XCTAssertEqual(result.groupRecipient, draft.groupRecipient)
        XCTAssertTrue(draft.attachments.isEmpty)
    }

    func testWholeSelectionRejectsCountAndByteOverflowsAndCancellation() async throws {
        let file = WolfpackChatAttachment(name: "Audio clip.m4a", type: "audio/mp4",
                                          data: Data(repeating: 1, count: WolfpackChatAttachment.maxFileBytes))
        let draft = WolfpackChatDraft(attachments: [file])
        for (count,expected) in [(8, WolfpackChatAttachment.ImportError.tooMany), (2, .tooLarge)] {
            let request = ChatImport(items: Array(repeating: .attachment(file), count: count))
            do {
                _ = try await request.prepare(for: draft)
                XCTFail("Accepted invalid selection")
            } catch { XCTAssertEqual(error as? WolfpackChatAttachment.ImportError, expected) }
        }
        let task = Task { try await ChatImport(items: [.attachment(file)]).prepare(for: draft) }
        task.cancel()
        do { _ = try await task.value; XCTFail("Staged after cancellation") }
        catch is CancellationError {}
        XCTAssertEqual(draft.attachments, [file])
    }
}
