import Foundation

extension Pack {
    public var isPaused: Bool { (paused ?? 0) != 0 }

    public func renamed(_ title: String) -> Self {
        .init(id: id, name: title, icon: icon, paused: paused, colorTheme: colorTheme)
    }

    public func withIcon(_ symbol: String) -> Self {
        .init(id: id, name: name, icon: symbol, paused: paused, colorTheme: colorTheme)
    }

    public func colored(_ color: String) -> Self {
        .init(id: id, name: name, icon: icon, paused: paused, colorTheme: color)
    }
}

public struct AgentWorkExample: Decodable, Equatable, Identifiable, Sendable {
    public let kind: String
    public let title: String
    public let thread: String
    public let event: String?
    public var id: String { kind + "/" + source }
    private let source: String

    private enum CodingKeys: String, CodingKey {
        case kind, title, thread, event
        case source = "id"
    }
}

extension ChatEvent {
    public var text: String? { body["text"]?.string }
    public var isOwner: Bool { author == "owner" }
    public var date: Date { Date(timeIntervalSince1970: at / 1000) }

    /// The fields the chat transcript needs when displaying a saved preview.
    public func transcriptPreview() -> Self {
        let keys = ["text", "mentions", "groupRecipient", "files", "requestKey", "lane", "operator"]
        var fields = Dictionary(uniqueKeysWithValues: keys.compactMap { key in body[key].map { (key, $0) } })
        if case .object(var quote) = body["quote"] {
            if quote["issue"] != nil { quote["issue"] = .bool(true) }
            fields["quote"] = .object(quote)
        }
        return .init(id: id, thread: thread, task: nil, author: author, kind: kind,
                     body: .object(fields), at: at, hidden: hidden)
    }
}

public struct LinkedChatMessage: Sendable {
    public let thread: String
    public let event: String

    public init(thread: String, event: String) {
        self.thread = thread
        self.event = event
    }
}

extension JSONValue {
    public subscript(section: PackSnapshotSection) -> JSONValue? { self[section.rawValue] }
}

/// One Pack's view. The full payload has many more keys; `raw` keeps all of them for screens that need more.
public struct PackSnapshot: Sendable {
    public let rev: Int
    public let agents: [Agent]
    public let threads: [ChatThread]
    public let events: [ChatEvent]
    public let tasks: [WorkTask]
    public let cards: [JSONValue]
    public let raw: JSONValue
    public let olderCursors: [String: String]
    public let pinnedEvents: Set<String>

    public init(rev: Int, agents: [Agent], threads: [ChatThread], events: [ChatEvent],
                tasks: [WorkTask], cards: [JSONValue], raw: JSONValue, olderCursors: [String: String] = [:],
                pinnedEvents: Set<String> = []) {
        self.olderCursors = olderCursors
        self.pinnedEvents = pinnedEvents
        self.rev = rev
        self.agents = agents
        self.threads = threads
        self.events = events
        self.tasks = tasks
        self.cards = cards
        self.raw = raw
    }
}

public enum SnapshotResult: Sendable {
    case unchanged(rev: Int)
    case snapshot(PackSnapshot)
}

public struct DeviceSession: Codable, Hashable, Sendable {
    public struct Device: Codable, Hashable, Sendable {
        public let id: String
        public let name: String
        public let role: String
        public let control: Bool
    }
    public struct Access: Codable, Hashable, Sendable {
        public let remote: Bool
        public let lockdown: Bool
    }
    public let device: Device
    public let access: Access
}

public enum ServerEvent: Equatable, Sendable {
    case hello
    case changed(pack: String, rev: Int)
    case data(pack: String)
    case desktopPresence(connected: Bool)
    case other(type: String)
}
