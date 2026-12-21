import Foundation

public struct Pack: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let icon: String?
    public let paused: Int?
    public let colorTheme: String?
    public var isPaused: Bool { (paused ?? 0) != 0 }

    public init(id: String, name: String, icon: String? = nil, paused: Int? = nil, colorTheme: String? = nil) {
        self.id = id
        self.name = name
        self.icon = icon
        self.paused = paused
        self.colorTheme = colorTheme
    }

    public func renamed(_ title: String) -> Self {
        .init(id: id, name: title, icon: icon, paused: paused, colorTheme: colorTheme)
    }

    public func colored(_ color: String) -> Self {
        .init(id: id, name: name, icon: icon, paused: paused, colorTheme: color)
    }
}

public struct Agent: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let role: String?
    public let avatar: String?
    public let color: String?
    public let pattern: String?
    public let glasses: String?
    public let portraitIndex: Int?
    public let description: String?
    public let specialties: String?
    public let ownership: String?
    public let dayToDay: String?
    public let denId: String?
    public let denName: String?
    public let denMission: String?

    enum CodingKeys: String, CodingKey {
        case id, name, role, avatar, color, pattern, glasses, description, specialties, ownership, dayToDay, denId, denName, denMission
        case portraitIndex = "portrait_index"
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

public struct ChatThread: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let owner: String
    public let peer: String?
    public let root: String?
    public let surface: String?

    public init(id: String, owner: String, peer: String?, root: String?, surface: String? = nil) {
        self.id = id
        self.owner = owner
        self.peer = peer
        self.root = root
        self.surface = surface
    }
}

public struct ChatEvent: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let thread: String
    public let task: String?
    public let author: String
    public let kind: String
    public let body: JSONValue
    public let at: Double
    public let hidden: Int?

    public var text: String? { body["text"]?.string }
    public var isOwner: Bool { author == "owner" }
    public var date: Date { Date(timeIntervalSince1970: at / 1000) }

    /// The fields the chat transcript needs when displaying a saved preview.
    public func transcriptPreview() -> Self {
        let keys = ["text", "groupRecipient", "files", "requestKey", "lane", "operator"]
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

public struct WorkTask: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let root: String
    public let owner: String
    public let thread: String
    public let parent: String?
    public let depth: Int
    public let state: String
    public let input: String
    public let started: Double?
    public let epoch: Int?
    public let displayTitle: String?

    enum CodingKeys: String, CodingKey {
        case id, root, owner, thread, parent, depth, state, input, started, epoch
        case displayTitle = "display_title"
    }

    public init(id: String, root: String, owner: String, thread: String, parent: String?, depth: Int,
                state: String, input: String, started: Double?, epoch: Int?, displayTitle: String? = nil) {
        self.id = id
        self.root = root
        self.owner = owner
        self.thread = thread
        self.parent = parent
        self.depth = depth
        self.state = state
        self.input = input
        self.started = started
        self.epoch = epoch
        self.displayTitle = displayTitle
    }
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
