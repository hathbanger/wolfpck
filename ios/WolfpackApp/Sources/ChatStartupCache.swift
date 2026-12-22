import CryptoKit
import Foundation
import OSLog
import WolfpackKit

/// A protected preview of the last open conversation, and the last Pack view the
/// runtime sent for each recently opened Pack, so a Pack opens before the network
/// answers. The runtime's view replaces both on connect.
actor ChatStartupCache {
    struct Scope: Sendable {
        let file: URL
        let role: String
        var unreadFile: URL { file.deletingPathExtension().appendingPathExtension("unread.json") }
        var readingFile: URL { file.deletingPathExtension().appendingPathExtension("reading.json") }
        var selectionsFile: URL { file.deletingPathExtension().appendingPathExtension("selections.json") }
        var savedMessagesFile: URL { file.deletingPathExtension().appendingPathExtension("saved-messages.json") }
        var navigationFile: URL { file.deletingPathExtension().appendingPathExtension("navigation.json") }
        var packsFolder: URL { file.deletingPathExtension().appendingPathExtension("packs").appendingPathComponent(role, isDirectory: true) }

        init(server: URL, session: DeviceSession) {
            let hash = SHA256.hash(data: Data((server.absoluteString + "\n" + session.device.id).utf8))
            let key = hash.map { String(format: "%02x", $0) }.joined()
            file = URL.applicationSupportDirectory.appendingPathComponent("ChatStartup", isDirectory: true)
                .appendingPathComponent(key).appendingPathExtension("json")
            role = session.device.role
        }
    }

    struct Preview: Codable, Sendable, Equatable {
        let pack: WolfpackKit.Pack
        let thread: ChatThread
        let role: String
        let agents: [Agent]
        let events: [ChatEvent]
        let group: JSONValue?
        let groupRecipients: Bool

        var snapshot: PackSnapshot {
            .init(rev: 0, agents: agents, threads: [thread], events: events, tasks: [], cards: [],
                  raw: .object(["groups": .array(group.map { [$0] } ?? []), "groupRecipients": .bool(groupRecipients)]))
        }
    }

    private let logger = Logger(subsystem: "dev.wolfpck.app", category: "ChatStartup")
    private var cleared: Set<URL> = []
    private var lastPreview: (file: URL, value: Preview)?
    private var packSaves: [URL: Date] = [:]
    private static let packLimit = 6
    private static let packSaveInterval: TimeInterval = 20

    private func packFile(_ pack: String, in scope: Scope) -> URL? {
        guard let id = UUID(uuidString: pack) else { return nil }
        return scope.packsFolder.appendingPathComponent(id.uuidString.lowercased()).appendingPathExtension("json")
    }

    func loadSnapshot(pack: String, in scope: Scope) -> PackSnapshot? {
        guard !cleared.contains(scope.file), let file = packFile(pack, in: scope),
              let data = try? Data(contentsOf: file) else { return nil }
        return PackSnapshot.cached(from: data)
    }

    func saveSnapshot(_ raw: JSONValue, pack: String, in scope: Scope, now: Date = .now) {
        guard !Task.isCancelled, !cleared.contains(scope.file), let file = packFile(pack, in: scope) else { return }
        if let last = packSaves[file], now.timeIntervalSince(last) < Self.packSaveInterval { return }
        packSaves[file] = now
        do {
            try write(raw, to: file)
            let folder = file.deletingLastPathComponent()
            let saved = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
            let byAge = saved.sorted {
                let a = (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let b = (try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return a > b
            }
            for old in byAge.dropFirst(Self.packLimit) { remove(old) }
        } catch {
            logger.error("Could not save the Pack view.")
        }
    }

    private struct NavigationRecord: Codable {
        let role: String
        let navigation: MobileNavigation
    }

    func loadNavigation(_ scope: Scope) -> MobileNavigation? {
        guard !cleared.contains(scope.file), let data = try? Data(contentsOf: scope.navigationFile),
              let record = try? JSONDecoder().decode(NavigationRecord.self, from: data),
              record.role == scope.role else { return nil }
        return record.navigation
    }

    func saveNavigation(_ navigation: MobileNavigation, in scope: Scope) {
        guard !Task.isCancelled, !cleared.contains(scope.file) else { return }
        do {
            try write(NavigationRecord(role: scope.role, navigation: navigation), to: scope.navigationFile)
        } catch { logger.error("Could not save the chat directory.") }
    }

    func clearNavigation(_ scope: Scope) {
        remove(scope.navigationFile)
    }

    private struct UnreadRecord: Codable {
        let role: String
        let ledger: ChatUnreadLedger
    }

    typealias ReadingPositions = [String: [String: String]]

    private struct ReadingRecord: Codable {
        let role: String
        let positions: ReadingPositions
    }

    typealias ConversationSelections = [String: String]

    private struct SelectionRecord: Codable {
        let role: String
        let selections: ConversationSelections
    }

    func loadSelections(_ scope: Scope) -> ConversationSelections? {
        guard !cleared.contains(scope.file), let data = try? Data(contentsOf: scope.selectionsFile),
              let value = try? JSONDecoder().decode(SelectionRecord.self, from: data),
              value.role == scope.role else { return nil }
        return value.selections
    }

    func saveSelections(_ selections: ConversationSelections, in scope: Scope) {
        guard !Task.isCancelled, !cleared.contains(scope.file) else { return }
        do {
            try write(SelectionRecord(role: scope.role, selections: selections), to: scope.selectionsFile)
        } catch {
            logger.error("Could not save chat selections.")
        }
    }

    private struct SavedMessagesRecord: Codable {
        let role: String
        let messages: [SavedChatMessage]
    }

    func loadSavedMessages(_ scope: Scope) throws -> [SavedChatMessage] {
        guard !cleared.contains(scope.file) else { throw WolfpackError.signedOut }
        do {
            let data = try Data(contentsOf: scope.savedMessagesFile)
            let record = try JSONDecoder().decode(SavedMessagesRecord.self, from: data)
            return record.role == scope.role ? record.messages : []
        } catch let problem as CocoaError where [.fileNoSuchFile, .fileReadNoSuchFile].contains(problem.code) {
            return []
        }
    }

    func setSavedMessage(_ message: SavedChatMessage, saved: Bool, in scope: Scope) throws {
        var messages = try loadSavedMessages(scope)
        if saved {
            if messages.contains(where: { $0.id == message.id }) { return }
            messages.insert(message, at: 0)
        } else {
            messages.removeAll { $0.id == message.id }
        }
        try write(SavedMessagesRecord(role: scope.role, messages: messages), to: scope.savedMessagesFile)
    }

    func loadReading(_ scope: Scope) -> ReadingPositions? {
        guard !cleared.contains(scope.file), let data = try? Data(contentsOf: scope.readingFile),
              let value = try? JSONDecoder().decode(ReadingRecord.self, from: data),
              value.role == scope.role else { return nil }
        return value.positions
    }

    func saveReading(_ positions: ReadingPositions, in scope: Scope) {
        guard !Task.isCancelled, !cleared.contains(scope.file) else { return }
        do {
            try write(ReadingRecord(role: scope.role, positions: positions), to: scope.readingFile)
        } catch {
            logger.error("Could not save chat reading positions.")
        }
    }

    func loadUnread(_ scope: Scope) -> ChatUnreadLedger? {
        guard !cleared.contains(scope.file), let data = try? Data(contentsOf: scope.unreadFile),
              let value = try? JSONDecoder().decode(UnreadRecord.self, from: data),
              value.role == scope.role else { return nil }
        return value.ledger
    }

    func saveUnread(_ ledger: ChatUnreadLedger, in scope: Scope) {
        guard !Task.isCancelled, !cleared.contains(scope.file) else { return }
        do {
            try write(UnreadRecord(role: scope.role, ledger: ledger), to: scope.unreadFile)
        } catch {
            logger.error("Could not save unread messages.")
        }
    }

    func load(_ scope: Scope) -> Preview? {
        guard !cleared.contains(scope.file),
              let data = try? Data(contentsOf: scope.file),
              let value = try? JSONDecoder().decode(Preview.self, from: data),
              value.role == scope.role else { return nil }
        lastPreview = (scope.file, value)
        return value
    }

    func save(pack: WolfpackKit.Pack, thread: ChatThread, snapshot: PackSnapshot, in scope: Scope) {
        guard !Task.isCancelled, !cleared.contains(scope.file), thread.peer == nil, thread.surface == nil,
              snapshot.raw["councils"]?.array?.contains(where: { $0["id"]?.string == thread.id }) != true else { return }
        let group = snapshot.raw["groups"]?.array?.first { $0["id"]?.string == thread.id }
        let roster = (group?["members"]?.string).flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) }
        let memberIDs = Set((roster ?? []) + [thread.owner])
        let agents = snapshot.agents.filter { memberIDs.contains($0.id) }
        guard !agents.isEmpty else { return }
        let visible = snapshot.events.reversed().lazy.filter { event in
            event.thread == thread.id && event.hidden != 1 && (event.kind == "text" || event.kind == "upload")
            && (event.isOwner || memberIDs.contains(event.author) || (group != nil && event.isOutsideAgent))
        }
        let events = Array(visible.prefix(80).reversed().map { $0.transcriptPreview() })
        let value = Preview(pack: pack, thread: thread, role: scope.role, agents: agents, events: events,
                            group: group, groupRecipients: snapshot.raw["groupRecipients"]?.bool == true)
        // A Pack revision can change without altering this thread's protected preview.
        if lastPreview?.file == scope.file, lastPreview?.value == value { return }
        do {
            try write(value, to: scope.file)
            lastPreview = (scope.file, value)
        } catch {
            logger.error("Could not save the recent chat preview.")
        }
    }

    private func write(_ value: some Encodable, to file: URL) throws {
        var directory = file.deletingLastPathComponent()
        if !FileManager.default.fileExists(atPath: directory.path) {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
        }
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtection])
    }

    func clear(_ scope: Scope, signingOut: Bool = false) {
        if lastPreview?.file == scope.file { lastPreview = nil }
        if signingOut {
            cleared.insert(scope.file)
            remove(scope.unreadFile)
            remove(scope.readingFile)
            remove(scope.selectionsFile)
            remove(scope.savedMessagesFile)
            remove(scope.file.deletingPathExtension().appendingPathExtension("packs"))
            packSaves = [:]
        }
        remove(scope.navigationFile)
        remove(scope.file)
    }

    private func remove(_ file: URL) {
        do { try FileManager.default.removeItem(at: file) }
        catch let problem as CocoaError where [.fileNoSuchFile, .fileReadNoSuchFile].contains(problem.code) {}
        catch { logger.error("Could not remove saved chat data.") }
    }
}
