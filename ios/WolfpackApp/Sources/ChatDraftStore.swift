import CryptoKit
import OSLog
import SwiftUI
import WolfpackKit
import WolfpackUI

/// The composer follows the conversation, independent of the lifetime of a chat view.
@MainActor
final class ChatDraftStore {
    @Observable final class Slot {
        var draft: WolfpackChatDraft
        @ObservationIgnored var attachmentRevision: UUID?

        init(_ draft: WolfpackChatDraft, attachmentRevision: UUID?) {
            self.draft = draft
            self.attachmentRevision = attachmentRevision
        }
    }

    private struct SavedDraft: Codable, Sendable {
        let text: String
        let quote: WolfpackChatEntry.Quote?
        let groupRecipient: String?
        let attachmentRevision: UUID?
        let nextPhotoNumber: Int?
        let mentions: [AgentMention]?

        init(_ draft: WolfpackChatDraft, attachmentRevision: UUID?) {
            text = draft.text
            quote = draft.quote
            groupRecipient = draft.groupRecipient
            self.attachmentRevision = attachmentRevision
            nextPhotoNumber = attachmentRevision.map { _ in draft.nextPhotoNumber }
            mentions = draft.mentions.isEmpty ? nil : draft.mentions
        }

        var isEmpty: Bool { text.isEmpty && quote == nil && groupRecipient == nil && attachmentRevision == nil }
    }

    private struct PendingDraft: Sendable {
        let record: SavedDraft
        let attachments: [WolfpackChatAttachment]
        let pruneAttachments: Bool
    }

    private static let writer = DispatchQueue(label: "dev.wolfpck.chat-drafts", qos: .utility)
    private nonisolated static let logger = Logger(subsystem: "dev.wolfpck.app", category: "Drafts")
    private var slots: [URL: Slot] = [:]
    private var pending: [URL: PendingDraft] = [:]
    private var writeTask: Task<Void, Never>?

    func binding(server: URL, device: String, pack: String, thread: String) -> Binding<WolfpackChatDraft> {
        let url = directory(server: server, device: device)
            .appendingPathComponent(Self.key([pack, thread]), isDirectory: false)
        let slot: Slot
        if let existing = slots[url] {
            slot = existing
        } else {
            let saved = (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(SavedDraft.self, from: $0) }
            let attachments = saved?.attachmentRevision.map { Self.readAttachments(of: url, revision: $0) } ?? []
            slot = Slot(.init(text: saved?.text ?? "", quote: saved?.quote, groupRecipient: saved?.groupRecipient,
                              attachments: attachments, nextPhotoNumber: saved?.nextPhotoNumber ?? 1,
                              mentions: saved?.mentions ?? []),
                        attachmentRevision: attachments.isEmpty ? nil : saved?.attachmentRevision)
            slots[url] = slot
        }
        return Binding {
            slot.draft
        } set: { [weak self] value in
            guard let self, self.slots[url] === slot, slot.draft != value else { return }
            let attachmentsChanged = slot.draft.attachments != value.attachments
            if attachmentsChanged {
                slot.attachmentRevision = value.attachments.isEmpty ? nil : UUID()
            }
            slot.draft = value
            let saved = SavedDraft(value, attachmentRevision: slot.attachmentRevision)
            self.pending[url] = PendingDraft(record: saved, attachments: value.attachments,
                                             pruneAttachments: attachmentsChanged)
            if saved.isEmpty || attachmentsChanged { self.flush() }
            else { self.scheduleWrite() }
        }
    }

    func flush() {
        writeTask?.cancel()
        writeTask = nil
        let writes = pending
        pending.removeAll()
        guard !writes.isEmpty else { return }
        Self.writer.async {
            for (file, draft) in writes {
                do {
                    try Self.write(draft, to: file)
                } catch {
                    Self.logger.error("Could not save an iPhone chat draft.")
                }
            }
        }
    }

    private nonisolated static func readAttachments(of draft: URL, revision: UUID) -> [WolfpackChatAttachment] {
        do {
            let file = attachmentFile(of: draft, revision: revision)
            return try PropertyListDecoder().decode([WolfpackChatAttachment].self, from: Data(contentsOf: file))
        } catch {
            logger.error("Could not read the attachments in an iPhone draft.")
            return []
        }
    }

    private nonisolated static func write(_ draft: PendingDraft, to file: URL) throws {
        let disk = FileManager.default
        let attachmentFolder = file.appendingPathExtension("attachments")
        let retained = draft.record.attachmentRevision.map { attachmentFile(of: file, revision: $0) }
        if draft.record.isEmpty {
            if disk.fileExists(atPath: file.path) { try disk.removeItem(at: file) }
        } else {
            var folder = file.deletingLastPathComponent()
            try disk.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)

            // Write new bytes before publishing the metadata that references them.
            // Text edits reuse the existing attachment file.
            if let retained, !disk.fileExists(atPath: retained.path) {
                try disk.createDirectory(at: attachmentFolder, withIntermediateDirectories: true)
                let encoder = PropertyListEncoder()
                encoder.outputFormat = .binary
                try encoder.encode(draft.attachments).write(to: retained, options: [.atomic, .completeFileProtection])
            }
            try JSONEncoder().encode(draft.record).write(to: file, options: [.atomic, .completeFileProtection])
        }

        guard draft.record.isEmpty || draft.pruneAttachments, disk.fileExists(atPath: attachmentFolder.path) else { return }
        if let retained {
            let files = try disk.contentsOfDirectory(at: attachmentFolder, includingPropertiesForKeys: nil)
            for old in files where old.lastPathComponent != retained.lastPathComponent { try disk.removeItem(at: old) }
        } else {
            try disk.removeItem(at: attachmentFolder)
        }
    }

    private nonisolated static func attachmentFile(of draft: URL, revision: UUID) -> URL {
        draft.appendingPathExtension("attachments").appendingPathComponent(revision.uuidString).appendingPathExtension("plist")
    }

    func clear(server: URL, device: String) {
        let folder = directory(server: server, device: device)
        slots = slots.filter { $0.key.deletingLastPathComponent() != folder }
        pending = pending.filter { $0.key.deletingLastPathComponent() != folder }
        Self.writer.async {
            if FileManager.default.fileExists(atPath: folder.path) {
                do { try FileManager.default.removeItem(at: folder) }
                catch { Self.logger.error("Could not clear the iPhone chat drafts.") }
            }
        }
    }

    private func scheduleWrite() {
        writeTask?.cancel()
        writeTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            self?.flush()
        }
    }

    private func directory(server: URL, device: String) -> URL {
        URL.applicationSupportDirectory.appendingPathComponent("ChatDrafts", isDirectory: true)
            .appendingPathComponent(Self.key([server.absoluteString, device]), isDirectory: true)
    }

    private static func key(_ parts: [String]) -> String {
        SHA256.hash(data: Data(parts.joined(separator: "\n").utf8))
            .map { String(format: "%02x", $0) }
            .joined()
    }
}
