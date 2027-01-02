import Foundation

/// One side session as the chat's strip and list show it.
public struct SideSession: Equatable, Identifiable, Sendable {
    public enum State: String, Sendable {
        case working, waiting, sleeping, stuck, needsYou = "needs you", returning, stopping, returned, stopped, resting

        public var label: String {
            switch self {
            case .working: "Working"
            case .waiting: "Waiting for a teammate"
            case .sleeping: "Asleep"
            case .stuck: "Stuck"
            case .needsYou: "Needs you"
            case .returning: "Reporting back"
            case .stopping: "Stopping"
            case .returned: "Brought back"
            case .stopped: "Stopped"
            case .resting: "Resting"
            }
        }

        public var needsAttention: Bool { self == .needsYou || self == .stuck }
        public var isEnding: Bool { self == .returning || self == .stopping }

        fileprivate var order: Int {
            switch self {
            case .needsYou: 0
            case .stuck: 1
            case .waiting: 2
            case .working: 3
            case .returning: 4
            case .stopping: 5
            case .sleeping: 6
            case .returned, .stopped, .resting: 7
            }
        }
    }

    struct Wait: Equatable, Sendable {
        let on: String
        let at: Date?
    }

    public let id: String
    public let goal: String
    public let state: State
    public let ended: Bool
    public let goalMet: Bool?
    public struct ChatReturn: Equatable, Sendable {
        public let id: String
        public let text: String
    }
    public let chatReturn: ChatReturn?
    public let externalBlocker: Bool
    let missing: String?
    let lastSaid: String?
    let waits: [Wait]
    private let question: Question?

    // The server lists outstanding questions oldest first. Only the first supplies the clock and status.
    private struct Question: Equatable, Sendable {
        let who: String
        let since: Date?
        let phase: String

        init?(_ questions: [JSONValue]) {
            guard let first = questions.first, let name = first["name"]?.string, !name.isEmpty else { return nil }
            who = questions.count == 1 ? name : "\(name) +\(questions.count - 1)"
            since = first["at"]?.number.map { Date(timeIntervalSince1970: $0 / 1000) }
            phase = switch first["state"]?.string {
            case "queued": "Question queued"
            case "awaiting_delivery": "Sending question"
            case "running": "Checking now"
            case "waiting_for_approval": "Needs approval"
            case "waiting_for_input": "Needs an answer"
            case "paused": "Question paused"
            case "waiting_for_teammate": "Waiting for another teammate"
            case "completed": "Returning answer"
            default: "Reply pending"
            }
        }
    }

    public func label(at now: Date) -> String {
        if externalBlocker && (state == .sleeping || state == .stuck) { return "Blocked" }
        guard let question else { return state.label }
        let label = "Waiting on " + question.who
        guard let since = question.since,
              let minutes = Int(exactly: (now.timeIntervalSince(since) / 60).rounded(.down)), minutes > 0 else { return label }
        return label + (minutes < 60 ? " · \(minutes)m" : " · \(minutes / 60)h \(minutes % 60)m")
    }

    init?(_ value: JSONValue) {
        guard let id = value["id"]?.string, let goal = value["goal"]?.string,
              let state = value["state"]?.string.flatMap(State.init) else { return nil }
        self.id = id
        self.goal = goal
        self.state = state
        ended = value["ended"]?.string != nil
        goalMet = value["met"]?.bool
        externalBlocker = value["externalBlocker"]?.bool == true
        if let result = value["chatReturn"], let id = result["id"]?.string, let text = result["text"]?.string {
            chatReturn = .init(id: id, text: text)
        } else {
            chatReturn = nil
        }
        question = state == .waiting ? Question(value["waitingOn"]?.array ?? []) : nil
        missing = value["missing"]?.string
        lastSaid = value["lastSaid"]?.string
        waits = (value["waitingFor"]?.array ?? []).compactMap { wait in
            wait["on"]?.string.map { Wait(on: $0, at: SideSessions.date(wait["at"])) }
        }
    }

    /// What it waits for, or what it asked.
    public var wait: String? {
        switch state {
        case .waiting:
            return question?.phase
        case .needsYou:
            return lastSaid
        case .sleeping, .stuck:
            if let missing, !missing.isEmpty { return missing }
            let names = waits.compactMap { wait -> String? in
                switch wait.on {
                case "pull_request": "a pull request"
                case "job": "a teammate"
                case "time": wait.at?.formatted(date: .omitted, time: .shortened)
                default: nil
                }
            }
            return names.isEmpty ? nil : names.joined(separator: " or ")
        default:
            return nil
        }
    }
}

public struct SideSessionList: Equatable, Sendable {
    public let on: Bool
    /// The sessions that need somebody come first.
    public let open: [SideSession]
    public let ended: [SideSession]

    init?(_ value: JSONValue) {
        guard let rows = value["sides"]?.array else { return nil }
        let sides = rows.compactMap(SideSession.init)
        on = value["on"]?.bool == true
        open = sides.enumerated().filter { !$0.element.ended }
            .sorted { ($0.element.state.order, $0.offset) < ($1.element.state.order, $1.offset) }.map(\.element)
        ended = sides.filter(\.ended)
    }
}

/// The record of one side session: its newest entries, or everything from `from`.
public struct SideRecord: Equatable, Sendable {
    public struct Entry: Equatable, Identifiable, Sendable {
        public enum Content: Equatable, Sendable {
            case said(String, mine: Bool)
            case returned(String, open: [String])
            /// A step, an earlier wait or a system line.
            case note(String, failed: Bool)
        }

        public let id: Int
        public let at: Date?
        public let content: Content
    }

    public let session: SideSession
    public var id: String { session.id }
    public var goal: String { session.goal }
    public var state: SideSession.State { session.state }
    public let thread: String
    public let open: Bool
    public let from: Int
    public let missing: String?
    public let entries: [Entry]

    public var canEnd: Bool { open && !state.isEnding }

    init?(_ value: JSONValue) {
        guard let session = SideSession(value), let thread = value["thread"]?.string,
              let rows = value["entries"]?.array, let from = value["from"]?.number.flatMap({ Int(exactly: $0) }) else { return nil }
        self.session = session
        self.thread = thread
        self.from = from
        open = value["open"]?.bool == true
        let waiting = session.state == .sleeping || session.state == .stuck
            ? rows.lastIndex { $0["type"]?.string == "wait" && $0["ended"]?.string == nil } : nil
        missing = waiting.flatMap { rows[$0]["missing"]?.string }
        // The state above the record already says what it waits for now, and the goal.
        entries = rows.enumerated().compactMap { at, row in
            guard at != waiting, !(row["from"]?.string == "system" && row["text"]?.string == session.goal),
                  let content = Self.content(row) else { return nil }
            return Entry(id: from + at, at: SideSessions.date(row["at"]), content: content)
        }
    }

    private static func content(_ row: JSONValue) -> Entry.Content? {
        if let hidden = row["hidden"]?.string { return .note(hidden, failed: false) }
        switch row["type"]?.string {
        case "stuck":
            return nil
        case "call":
            guard let text = row["summary"]?.string.flatMap({ $0.isEmpty ? nil : $0 }) ?? row["tool"]?.string else { return nil }
            return .note(text, failed: !["ok", "pending"].contains(row["outcome"]?.string ?? ""))
        case "wait":
            guard let missing = row["missing"]?.string else { return nil }
            return .note((row["stuck"]?.bool == true ? "Was stuck on: " : "Waited for: ") + missing, failed: false)
        case "return":
            guard let outcome = row["outcome"]?.string, !outcome.isEmpty else { return nil }
            return .returned(outcome, open: (row["open"]?.array ?? []).compactMap { $0["what"]?.string })
        default:
            guard let text = row["text"]?.string, !text.isEmpty else { return nil }
            return row["from"]?.string == "system" ? .note(text, failed: false) : .said(text, mine: row["from"]?.string == "owner")
        }
    }
}

public enum SideSessions {
    public enum Ending: String, Sendable { case bringBack = "bring_back", stop }

    /// The goal typed after `/side`, empty when it stands alone. Nil for any other message.
    public static func goal(in text: String) -> String? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.lowercased().hasPrefix("/side") else { return nil }
        let rest = text.dropFirst(5)
        guard rest.first.map(\.isWhitespace) ?? true else { return nil }
        return rest.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// At most `most` lines. While somebody types, `held` keeps the height, so nothing under their eyes moves.
    public static func strip(_ open: [SideSession], held: Int?, most: Int = 3) -> (lines: Int, shown: [SideSession], more: Int) {
        let lines = held ?? min(open.count, most)
        let shown = Array(open.prefix(lines))
        return (lines, shown, lines == 0 ? 0 : open.count - shown.count)
    }

    static func date(_ value: JSONValue?) -> Date? {
        value?.string.flatMap { try? Date($0, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) }
    }
}

/// What was typed for side sessions and not yet confirmed. The same text goes out again under its key, so it cannot arrive twice.
@MainActor public final class SideDrafts {
    private struct Attempt { let content: [String]; let key: String }
    private var attempts: [String: Attempt] = [:]
    public var texts: [String: String] = [:]

    public init() {}

    /// `place` is the chat or side session the text goes to.
    public func send<T>(to place: String, _ content: [String], _ work: (String) async throws -> T) async throws -> T {
        let attempt = attempts[place].flatMap { $0.content == content ? $0 : nil } ?? .init(content: content, key: UUID().uuidString.lowercased())
        attempts[place] = attempt
        do {
            let result = try await work(attempt.key)
            forget(attempt, at: place)
            return result
        } catch {
            if let problem = error as? WolfpackError, case .server = problem,
               !problem.isTransientConnectionFailure, !problem.canRetryMessageOnReconnect {
                forget(attempt, at: place)
            }
            throw error
        }
    }

    private func forget(_ attempt: Attempt, at place: String) {
        if attempts[place]?.key == attempt.key { attempts[place] = nil }
    }
}

extension WolfpackClient {
    public func sideSessions(pack: String, thread: String, returnIDs: [String] = []) async throws -> SideSessionList {
        var args: [String: JSONValue] = ["pack": .string(pack), "thread": .string(thread), "chat": .bool(true)]
        if !returnIDs.isEmpty { args["returnIds"] = .array(returnIDs.map(JSONValue.string)) }
        guard let list = SideSessionList(try await command(.sideList, args, timeout: 12))
        else { throw WolfpackError.invalidResponse }
        return list
    }

    public func sideRecord(pack: String, id: String, from: Int?) async throws -> SideRecord {
        var args: [String: JSONValue] = ["pack": .string(pack), "id": .string(id)]
        if let from { args["from"] = .number(Double(from)) }
        guard let record = SideRecord(try await command(.sideRead, args, timeout: 12)) else { throw WolfpackError.invalidResponse }
        return record
    }

    public func endSideSession(pack: String, id: String, how: SideSessions.Ending) async throws {
        _ = try await command(.sideEnd, ["pack": .string(pack), "id": .string(id), "how": .string(how.rawValue)], timeout: 12)
    }
}
