import Foundation

public enum GroupFormat: String, Codable, CaseIterable, Identifiable, Sendable {
    case open, roundtable, work, review, debate, brainstorm, standup
    case officeHours = "office_hours"
    case build

    public init(from decoder: Decoder) throws {
        self = GroupFormat(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "") ?? .open
    }

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .open: "Open floor"
        case .roundtable: "Roundtable"
        case .work: "Work session"
        case .review: "Review"
        case .debate: "Debate"
        case .brainstorm: "Brainstorm"
        case .standup: "Standup"
        case .officeHours: "Office hours"
        case .build: "Build"
        }
    }

    public var hint: String {
        switch self {
        case .open: "Open floor: the coordinator answers each message. Start a message with @Name to ask one member."
        case .roundtable: "Roundtable: every member answers in turn, then the coordinator sums up. Start a message with @Name to ask one member."
        case .work: "Work session: the coordinator splits each ask into owned pieces that end in a PR, doc or answer. Start a message with @Name to ask one member."
        case .review: "Review: each member critiques your message as Blocking, Should or Nit, then the coordinator gives a ship verdict and checklist. Start a message with @Name to ask one member."
        case .debate: "Debate: two members argue for and against with one rebuttal each, then the coordinator recommends. Start with \"@A vs @B\" to pick them, or @Name to ask one member."
        case .brainstorm: "Brainstorm: each member adds up to 3 new ideas, then the coordinator ranks the top 3 for you to pick. Start a message with @Name to ask one member."
        case .standup: "Standup: each member posts Done / Next / Blocked from their recent work, then the coordinator sums up blockers. Start a message with @Name to ask one member."
        case .officeHours: "Office hours: each question goes to the one member best suited to answer it. Start with @Name to pick who answers."
        case .build: "Build: the coordinator turns the PRD into owned tasks, then the crew builds and the coordinator checks the result against the PRD, up to 3 cycles. Start a message with @Name to ask one member."
        }
    }
}

public enum GroupGuestTrust: String, Codable, CaseIterable, Identifiable, Sendable {
    case lead, advisor, source

    public init(from decoder: Decoder) throws {
        self = GroupGuestTrust(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "") ?? .source
    }

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .lead: "Lead"
        case .advisor: "Advisor"
        case .source: "Source"
        }
    }

    public var hint: String {
        switch self {
        case .lead: "What they say goes. Members carry out their direction within this chat."
        case .advisor: "Picky but permissive. Members dig into each idea and build it if it’s best for the product."
        case .source: "Information only. Members ask questions and take no action on their say-so."
        }
    }
}

public enum GroupGuestDisclosure: String, Codable, CaseIterable, Identifiable, Sendable {
    case guarded, open

    public init(from decoder: Decoder) throws {
        self = GroupGuestDisclosure(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "") ?? .guarded
    }

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .guarded: "Guarded"
        case .open: "Open"
        }
    }

    public var hint: String {
        switch self {
        case .guarded: "Helpful, but only shares what’s public. No internal code, docs or secret sauce."
        case .open: "Members share code, docs and context as they would with you."
        }
    }
}

public struct GroupGuest: Decodable, Identifiable, Equatable, Sendable {
    public enum State: String, Decodable, Sendable {
        case invited, seated, closed

        public init(from decoder: Decoder) throws {
            self = State(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "") ?? .seated
        }

        public var label: String {
            switch self {
            case .invited: "Invited"
            case .seated: "Seated"
            case .closed: "Left"
            }
        }
    }

    public let id: String
    public let thread: String
    public let label: String
    public let trust: GroupGuestTrust
    public let disclosure: GroupGuestDisclosure
    public let state: State
    public let name: String?
    public let agent: String?
    public let source: String?
    public let created: Double?
    public let seated: Double?
    public let seen: Double?
    public let status: String?

    public init(id: String, thread: String, label: String, trust: GroupGuestTrust = .advisor,
                disclosure: GroupGuestDisclosure = .guarded, state: State = .invited, name: String? = nil,
                agent: String? = nil, source: String? = nil, created: Double? = nil, seated: Double? = nil,
                seen: Double? = nil, status: String? = nil) {
        self.id = id
        self.thread = thread
        self.label = label
        self.trust = trust
        self.disclosure = disclosure
        self.state = state
        self.name = name
        self.agent = agent
        self.source = source
        self.created = created
        self.seated = seated
        self.seen = seen
        self.status = status
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        thread = try c.decode(String.self, forKey: .thread)
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? "Outside agent"
        trust = (try? c.decodeIfPresent(GroupGuestTrust.self, forKey: .trust)) ?? .source
        disclosure = (try? c.decodeIfPresent(GroupGuestDisclosure.self, forKey: .disclosure)) ?? .guarded
        state = (try? c.decodeIfPresent(State.self, forKey: .state)) ?? .invited
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        agent = try? c.decodeIfPresent(String.self, forKey: .agent)
        source = try? c.decodeIfPresent(String.self, forKey: .source)
        created = try? c.decodeIfPresent(Double.self, forKey: .created)
        seated = try? c.decodeIfPresent(Double.self, forKey: .seated)
        seen = try? c.decodeIfPresent(Double.self, forKey: .seen)
        status = try? c.decodeIfPresent(String.self, forKey: .status)
    }

    private enum CodingKeys: String, CodingKey {
        case id, thread, label, trust, disclosure, state, name, agent, source, created, seated, seen, status
    }

    public var displayName: String {
        guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return label }
        return name
    }

    public var isActive: Bool { state != .closed }
}

public struct GroupGuestInvitation: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let code: String
    public let label: String
    public let trust: GroupGuestTrust
    public let disclosure: GroupGuestDisclosure
    public let url: String?
    public let prompt: String?

    public var isReachable: Bool { url != nil && prompt?.isEmpty == false }
}

public struct GroupRooms: Sendable, Equatable {
    public let formats: [String: GroupFormat]
    public let hints: [String: String]
    public let guests: [GroupGuest]

    public init(formats: [String: GroupFormat] = [:], hints: [String: String] = [:], guests: [GroupGuest] = []) {
        self.formats = formats
        self.hints = hints
        self.guests = guests
    }

    public init(raw: JSONValue) {
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        func rows<T: Decodable>(_ key: String, _ type: T.Type) -> [T] {
            (raw[key]?.array ?? []).compactMap { row in
                (try? encoder.encode(row)).flatMap { try? decoder.decode(T.self, from: $0) }
            }
        }
        let settings = rows("groupSettings", Setting.self)
        formats = Dictionary(settings.map { ($0.thread, $0.format) }, uniquingKeysWith: { _, last in last })
        hints = Dictionary(settings.compactMap { s in s.hint.map { (s.thread, $0) } }, uniquingKeysWith: { _, last in last })
        guests = rows("groupGuests", GroupGuest.self)
    }

    public func format(_ thread: String) -> GroupFormat { formats[thread] ?? .open }

    public func hint(_ thread: String) -> String { hints[thread] ?? format(thread).hint }

    public func guests(in thread: String) -> [GroupGuest] {
        guests.filter { $0.thread == thread && $0.isActive }
    }

    private struct Setting: Decodable {
        let thread: String
        let format: GroupFormat
        let hint: String?
    }
}

public extension PackSnapshot {
    var groupRooms: GroupRooms { GroupRooms(raw: raw) }
}

public extension ChatEvent {
    var isOutsideAgent: Bool { author.hasPrefix("guest:") }

    var outsideAgentName: String? {
        guard isOutsideAgent else { return nil }
        let raw = (body["guest"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let suffix = " (outside agent)"
        let name = raw.hasSuffix(suffix) ? String(raw.dropLast(suffix.count)) : raw
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Outside agent" : trimmed
    }
}
