import Foundation
@testable import WolfpackKit
import XCTest

final class ShareHandoffTests: XCTestCase {
    func testSuggestionMatchesOnlyTheExactConversationInTheCurrentSession() {
        let first = ShareHandoff.Recipient(pack: "first", packName: "First Pack", thread: "one", member: "a", name: "Alpha")
        let second = ShareHandoff.Recipient(pack: "second", packName: "Second Pack", thread: "two", member: "b", name: "Alpha")
        let profile = ShareHandoff.Profile(server: URL(string: "https://wolfpack.example")!, device: "phone", recipients: [first, second])
        XCTAssertEqual(profile.suggestedRecipient("phone/second/two"), second)
        for stale in [nil, "Alpha", "second/two", "old-session/second/two", "phone/first/two"] {
            XCTAssertNil(profile.suggestedRecipient(stale))
        }
    }

    func testQueuedShareKeepsItsStableKeyAndAuthenticatedDestination() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try XCTUnwrap(ShareHandoff.Store(container: directory))
        let server = try XCTUnwrap(URL(string: "https://wolfpack.example"))
        let recipient = ShareHandoff.Recipient(pack: "pack", packName: "Pack", thread: "thread",
                                               member: "agent", name: "Agent")
        let profile = ShareHandoff.Profile(server: server, device: "phone", recipients: [recipient])
        let content = Data("Shared document".utf8)
        let shared = ShareHandoff.Delivery(id: UUID(), profile: profile, recipient: recipient, text: "Review this",
                                           files: [.init(name: "Document.txt", data: content)])
        XCTAssertThrowsError(try store.enqueue(shared))
        try store.saveProfile(profile)
        try store.enqueue(shared)
        try store.enqueue(shared)

        let otherPhone = ShareHandoff.Profile(server: server, device: "different-phone")
        let otherServer = ShareHandoff.Profile(server: URL(string: "https://other.example")!, device: "phone")
        XCTAssertTrue(store.pending(otherPhone).isEmpty)
        XCTAssertTrue(store.pending(otherServer).isEmpty)
        XCTAssertEqual(store.pending(profile).map(\.id), [shared.id])
        let delivery = try XCTUnwrap(store.pending(profile).first)
        XCTAssertEqual(delivery.recipient, recipient)
        XCTAssertEqual(delivery.files.first?.data, content)

        let changed = ShareHandoff.Recipient(pack: "pack", packName: "Pack", thread: "thread",
                                             member: "different-agent", name: "Agent")
        try store.saveProfile(.init(server: server, device: "phone", recipients: [changed]))
        XCTAssertThrowsError(try store.enqueue(shared))
        store.remove(shared.id)
        XCTAssertTrue(store.pending(profile).isEmpty)
    }
}
