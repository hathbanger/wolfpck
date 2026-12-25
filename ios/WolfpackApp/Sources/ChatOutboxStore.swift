import CryptoKit
import Foundation
import OSLog
import WolfpackKit
import WolfpackUI

struct OutgoingMessage: Codable, Sendable {
    var id = UUID().uuidString
    let pack: String
    let thread: String
    var text: String
    let recipient: WolfpackMember?
    let quote: WolfpackChatEntry.Quote?
    let attachments: [WolfpackChatAttachment]
    let issue: RepositoryIssueDetail.Context?
    let previousOwner: String?
    let groupRecipient: WolfpackMember?
    // Saved with the send key, so a retry after a relaunch carries the same tags.
    var mentions: [AgentMention]?
    var created = Date()
    var delivery: WolfpackChatEntry.Delivery = .sending
    var receipt: String?
    var retriedAfterReconnect = false
    // Older entries have no record of whether the request left the phone.
    var transmissionStarted: Bool?

    var displayText: String { recipient.map { "Ask " + $0.name + ": " + text } ?? text }
    var canEdit: Bool { transmissionStarted == false && (delivery == .waitingForConnection || delivery == .paused) }
    var canDiscard: Bool {
        switch delivery {
        case .failed, .chooseTeammate: true
        case .paused: canEdit
        default: false
        }
    }
}

struct ChiefHandoffDraft: Codable, Sendable {
    let pack: String
    let thread: String
    let event: String
    let revision: String
    let key: String
    let note: String
}

/// One protected file per unconfirmed send. The command key stays with the
/// payload, so reopening a chat cannot submit a second copy of the message.
actor ChatOutboxStore {
    struct Scope: Sendable {
        let directory: URL

        init(server: URL, device: String) {
            let hash = SHA256.hash(data: Data((server.absoluteString + "\n" + device).utf8))
            let key = hash.map { String(format: "%02x", $0) }.joined()
            directory = URL.applicationSupportDirectory.appendingPathComponent("ChatOutbox", isDirectory: true)
                .appendingPathComponent(key, isDirectory: true)
        }

        func file(_ id: String) -> URL {
            directory.appendingPathComponent(id).appendingPathExtension("plist")
        }

        func chiefFile(pack: String, thread: String, event: String) -> URL {
            let hash = SHA256.hash(data: Data([pack,thread,event].joined(separator: "/").utf8))
            return directory.appendingPathComponent(hash.map { String(format: "%02x", $0) }.joined())
                .appendingPathExtension("chief-forward")
        }
    }

    private var cleared: Set<URL> = []
    private let logger = Logger(subsystem: "dev.wolfpck.app", category: "Outbox")

    func load(_ scope: Scope) throws -> [OutgoingMessage] {
        let files: [URL]
        do {
            files = try FileManager.default.contentsOfDirectory(at: scope.directory, includingPropertiesForKeys: nil,
                                                                options: .skipsHiddenFiles)
        } catch let problem as CocoaError where [.fileNoSuchFile, .fileReadNoSuchFile].contains(problem.code) {
            return []
        }
        let decoder = PropertyListDecoder()
        return files.filter { $0.pathExtension == "plist" }.compactMap { file in
            do {
                let message = try decoder.decode(OutgoingMessage.self, from: Data(contentsOf: file))
                guard message.id == file.deletingPathExtension().lastPathComponent,
                      UUID(uuidString: message.id) != nil else { return nil }
                return message
            } catch {
                logger.error("Could not read one saved send.")
                return nil
            }
        }.sorted { ($0.created, $0.id) < ($1.created, $1.id) }
    }

    func save(_ message: OutgoingMessage, in scope: Scope) throws {
        try saveProtected(message, to: scope.file(message.id), in: scope)
    }

    private func saveProtected(_ value: some Encodable, to file: URL, in scope: Scope) throws {
        guard !cleared.contains(scope.directory) else { throw ChatOutboxError() }
        var directory = scope.directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)

        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        try encoder.encode(value).write(to: file, options: [.atomic, .completeFileProtection])
    }

    func chiefDraft(pack: String, thread: String, event: String, in scope: Scope) throws -> ChiefHandoffDraft? {
        do {
            return try PropertyListDecoder().decode(ChiefHandoffDraft.self,
                from: Data(contentsOf: scope.chiefFile(pack: pack, thread: thread, event: event)))
        } catch let problem as CocoaError where [.fileNoSuchFile, .fileReadNoSuchFile].contains(problem.code) {
            return nil
        }
    }

    func saveChiefDraft(_ draft: ChiefHandoffDraft, in scope: Scope) throws -> ChiefHandoffDraft {
        if let prior = try chiefDraft(pack: draft.pack, thread: draft.thread, event: draft.event, in: scope) { return prior }
        try saveProtected(draft, to: scope.chiefFile(pack: draft.pack, thread: draft.thread, event: draft.event), in: scope)
        return draft
    }

    func finishChiefDraft(_ draft: ChiefHandoffDraft, in scope: Scope) throws {
        if try chiefDraft(pack: draft.pack, thread: draft.thread, event: draft.event, in: scope)?.key == draft.key {
            try delete(scope.chiefFile(pack: draft.pack, thread: draft.thread, event: draft.event))
        }
    }

    func remove(_ ids: Set<String>, from scope: Scope) {
        for id in ids {
            do { try discard(id, from: scope) }
            catch { logger.error("Could not remove a saved send.") }
        }
    }

    func discard(_ id: String, from scope: Scope) throws {
        try delete(scope.file(id))
    }

    func clear(_ scope: Scope) {
        cleared.insert(scope.directory)
        do { try delete(scope.directory) }
        catch { logger.error("Could not clear the outbox.") }
    }

    private func delete(_ url: URL) throws {
        do { try FileManager.default.removeItem(at: url) }
        catch let problem as CocoaError where [.fileNoSuchFile, .fileReadNoSuchFile].contains(problem.code) {}
    }
}

struct ChatOutboxError: LocalizedError {
    var errorDescription: String? { "Wolfpack couldn’t save this message on your iPhone. Try again." }
}

struct QueuedEditUnavailable: LocalizedError {
    var errorDescription: String? { "This queued message is no longer available to edit." }
}

struct QueuedDiscardError: LocalizedError {
    var errorDescription: String? { "Wolfpack couldn’t discard this message. Try again." }
}
