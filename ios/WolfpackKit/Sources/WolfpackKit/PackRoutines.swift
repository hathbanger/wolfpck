import Foundation

public struct PackRoutines: Decodable, Equatable, Sendable {
    public struct Preset: Decodable, Equatable, Sendable {
        public struct Schedule: Decodable, Equatable, Sendable {
            public let member: String
            public let name: String
            public let clock: String
            public let zone: String
            public let weekdays: Int
            public let hourly: Int?
            public let enabled: Int
            public let available: Int
            public let nextAt: Double

            enum CodingKeys: String, CodingKey {
                case member, name, clock, zone, weekdays, hourly, enabled, available
                case nextAt = "next_at"
            }
        }

        public struct Run: Decodable, Equatable, Identifiable, Sendable {
            public let task: String
            public let thread: String
            public let state: String
            public let outcome: String?
            public let summary: String?
            public let scheduled: Double
            public let finished: Double?
            public let recoveredAt: Double?

            public var id: String { task }
            public var status: String { recoveredAt == nil ? outcome ?? state : "recovered" }
        }

        public let routine: Schedule?
        public let runs: [Run]
    }

    public struct Chat: Decodable, Equatable, Sendable {
        public let id: String
        public let member: String
        public let name: String
        public let thread: String
        public let title: String?
        public let instruction: String
        public let everyMinutes: Int
        public let occurrences: Int?
        public let nextAt: Double?
        public let status: String
        public let lastRun: String?
        public let watchTitle: String?
        public let watchCondition: String?
        public let watchStatus: String?
        public let watchObservation: String?
    }

    public struct Watch: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let thread: String
        public let title: String
        public let url: String
        public let status: String
        public let minutes: Int
        public let next: Double?
        public let checked: Double?
        public let summary: String
        public let error: String?
    }

    public let presets: [String: Preset]
    public let chatRoutines: [Chat]
    public let watches: [Watch]

    public enum Section: String, CaseIterable, Sendable {
        case attention = "Needs attention"
        case working = "In progress"
        case scheduled = "Scheduled"
        case paused = "Paused"
        case past = "Past routines"
    }

    public enum Item: Identifiable, Equatable, Sendable {
        case preset(String, Preset.Schedule?, [Preset.Run])
        case chat(Chat)
        case watch(Watch)

        public var id: String {
            switch self {
            case .preset(let key, _, _): "preset-" + key
            case .chat(let chat): "chat-" + chat.id
            case .watch(let watch): "watch-" + watch.id
            }
        }

        public var name: String? {
            switch self {
            case .preset(_, let schedule, _): schedule?.name
            case .chat(let chat): chat.name
            case .watch(let watch): watch.name
            }
        }

        public var title: String {
            switch self {
            case .preset("sentry-pr-triage", _, _): return "Sentry & open PRs"
            case .preset("github-issue-triage", _, _): return "GitHub issue triage"
            case .preset(let key, _, _): return PackRoutines.statusLabel(key)
            case .chat(let chat):
                if let title = chat.watchTitle ?? chat.title { return title }
                let line = chat.instruction.split(whereSeparator: \.isNewline).first?.trimmingCharacters(in: .whitespaces) ?? ""
                if line.isEmpty { return "Chat routine" }
                return line.count <= 100 ? line : String(line.prefix(99)) + "…"
            case .watch(let watch): return watch.title.isEmpty ? "GitHub watch" : watch.title
            }
        }

        public var nextAt: Double? {
            switch self {
            case .preset(_, let schedule, _): schedule.flatMap { $0.enabled == 1 && $0.available == 1 ? $0.nextAt : nil }
            case .chat(let chat): chat.status == "scheduled" ? chat.nextAt : nil
            case .watch(let watch): watch.status == "watching" ? watch.next : nil
            }
        }

        public var section: Section {
            switch self {
            case .preset(_, let schedule, let runs):
                if runs.first.map({ Self.isWorking($0.state) }) == true { return .working }
                guard let schedule else { return .past }
                if schedule.available != 1 { return .attention }
                if schedule.enabled != 1 { return .paused }
                return runs.first.map { Self.needsAttention($0.status) } == true ? .attention : .scheduled
            case .chat(let chat):
                if chat.status == "stopped" { return .past }
                if chat.status == "paused" { return .paused }
                if Self.needsAttention(chat.lastRun ?? chat.status) { return .attention }
                if chat.status == "finishing" || Self.isWorking(chat.lastRun ?? "") { return .working }
                if chat.status == "watching" && chat.watchStatus == "blocked" { return .attention }
                return ["scheduled", "watching"].contains(chat.status) ? .scheduled : .past
            case .watch(let watch):
                switch watch.status {
                case "paused": return .paused
                case "watching": return watch.error == nil ? .scheduled : .attention
                default: return .past
                }
            }
        }

        public var status: String {
            switch self {
            case .preset(_, let schedule, let runs):
                if section == .working, let run = runs.first { return run.state }
                guard let schedule else { return "ended" }
                if schedule.available != 1 { return "agent_unavailable" }
                if schedule.enabled != 1 { return "paused" }
                return section == .attention ? runs.first?.status ?? "attention" : "scheduled"
            case .chat(let chat):
                if section == .attention && chat.watchStatus == "blocked" && chat.lastRun == "completed" { return "blocked" }
                if section == .working || section == .attention { return chat.lastRun ?? chat.status }
                if chat.status == "watching" { return "waiting_for_change" }
                return chat.status
            case .watch(let watch):
                return section == .attention ? "check_failed" : watch.status
            }
        }

        fileprivate var lastActivity: Double? {
            switch self {
            case .preset(_, _, let runs): runs.first.map { $0.finished ?? $0.scheduled }
            case .watch(let watch): watch.checked
            case .chat: nil
            }
        }

        private static func needsAttention(_ status: String) -> Bool {
            ["failed", "partial", "attention", "interrupted", "blocked", "waiting_for_input", "waiting_for_approval"].contains(status)
        }

        private static func isWorking(_ status: String) -> Bool {
            ["queued", "running", "waiting_for_teammate"].contains(status)
        }
    }

    public var items: [Item] {
        let saved = presets.compactMap { key, preset -> Item? in
            guard preset.routine != nil || !preset.runs.isEmpty else { return nil }
            return .preset(key, preset.routine, preset.runs)
        }
        let items = saved + chatRoutines.map(Item.chat) + watches.map(Item.watch)
        // A routine whose agent is busy is retried every moment, and a watch polls often. Their times can't decide the order.
        let soon = Date().timeIntervalSince1970 * 1000 + 2_000
        func time(_ item: Item) -> Double {
            guard let next = item.nextAt else { return .infinity }
            if case .watch = item { return 0 }
            return next <= soon ? 0 : next
        }
        return items.sorted { lhs, rhs in
            let left = time(lhs)
            let right = time(rhs)
            if left != right { return left < right }
            let leftActivity = lhs.lastActivity ?? 0
            let rightActivity = rhs.lastActivity ?? 0
            if leftActivity != rightActivity { return leftActivity > rightActivity }
            if lhs.title == rhs.title { return lhs.id < rhs.id }
            return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
        }
    }

    public static func statusLabel(_ status: String) -> String {
        switch status {
        case "agent_unavailable": "Agent unavailable"
        case "attention": "Needs review"
        case "check_failed", "failed": "Check failed"
        case "running": "Running"
        case "finishing": "Finishing last run"
        case "waiting_for_input": "Needs your answer"
        case "waiting_for_change": "Waiting for change"
        case "waiting_for_approval": "Needs approval"
        case "waiting_for_teammate": "Waiting for a teammate"
        case "ended", "finished": "Finished"
        case "partial": "Partial check"
        default: status.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").capitalized
        }
    }

    public struct ChatDestination: Equatable, Sendable {
        public let member: String
        public let thread: String
        public let entry: String?
    }

    public enum Result: Sendable {
        case presetRun(task: String)
        case chatRoutine(id: String)
    }

    /// The chat already in this Pack is the only destination. Quiet checks and
    /// runs with a hidden reply still have a chat, without a message to jump to.
    public static func chat(in snapshot: PackSnapshot, thread id: String, result: Result? = nil) -> ChatDestination? {
        guard let thread = personalThreads(in: snapshot).values.first(where: { $0.id == id }),
              snapshot.agents.contains(where: { $0.id == thread.owner }) else { return nil }
        let reply = result.flatMap { result in
            snapshot.events.last { event in
                guard event.thread == id, event.author == thread.owner, event.kind == "text",
                      (event.hidden ?? 0) == 0, event.text?.isEmpty == false,
                      event.body["acknowledgment"]?.bool != true,
                      event.body["consultationOpening"]?.bool != true,
                      event.body["forwardedFrom"] == nil else { return false }
                switch result {
                case .presetRun(let task): return event.task == task
                case .chatRoutine(let id): return event.body["routineId"]?.string == id
                }
            }
        }
        return ChatDestination(member: thread.owner, thread: id, entry: reply?.id)
    }
}
