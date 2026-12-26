import Foundation

/// What the Pack page says about each section. Built only from data already read for that one Pack.
public enum PackPage {
    public struct Reading: Equatable, Sendable {
        public let count: Int
        public let caption: String
        public let lines: [String]
        public let attention: Bool

        public init(count: Int, caption: String, lines: [String] = [], attention: Bool = false) {
            self.count = count
            self.caption = caption
            self.lines = Array(lines.prefix(2))
            self.attention = attention
        }
    }

    /// A failed read keeps the last good value, so unknown, stale and zero stay different.
    public enum Load: Equatable, Sendable {
        case loading
        case ready(Reading, checked: Date?)
        case failed(last: Reading?, checked: Date?)

        public var reading: Reading? {
            switch self {
            case .loading: nil
            case .ready(let reading, _): reading
            case .failed(let last, _): last
            }
        }

        public var checked: Date? {
            switch self {
            case .loading: nil
            case .ready(_, let date): date
            case .failed(_, let date): date
            }
        }

        public func failing() -> Load { .failed(last: reading, checked: checked) }
    }

    /// The Pack's card counts these, so its page must too. Nil until the home feed has been read.
    public static func asks(_ work: MobileWork?, pack: String) -> [MobileWork.Decision]? {
        work.map { $0.decisions.filter { $0.pack == pack } }
    }

    public static func workCaption(active: Int, waiting: Int, queued: Int) -> String {
        if active + waiting + queued == 0 { return "No open work" }
        return "\(active) in progress" + (waiting > 0 ? " · \(waiting) waiting" : "") + " · \(queued) queued"
    }

    public static func headline(working: [String], needsYou: Int, queued: Int, paused: Bool) -> String {
        var parts: [String] = []
        if paused { parts.append("Paused") }
        if working.count == 1 { parts.append(working[0] + " is working") }
        else if working.count > 1 { parts.append("\(working.count) wolves are working") }
        if needsYou > 0 { parts.append(needsYou == 1 ? "1 thing needs you" : "\(needsYou) things need you") }
        if queued > 0 { parts.append("\(queued) queued") }
        return parts.isEmpty ? "All quiet right now" : parts.joined(separator: " · ")
    }

    public static func babysitting(_ value: PullRequestWatches) -> Reading {
        let open = value.watches.filter { !$0.finished }
        let failing = open.filter(\.checksFailed)
        let lines = (failing + open.filter { !$0.checksFailed }).map { watch in
            let checks = watch.checksFailed ? "checks failing"
                : watch.ci == "SUCCESS" ? "checks passed"
                : watch.ci == "PENDING" ? "checks running" : "checks not reported"
            return "#\(watch.number) \(checks) · \(watch.title)"
        }
        let caption = open.isEmpty ? "No pull requests being watched"
            : value.paused ? "Watching is paused"
            : failing.isEmpty ? "open" : "\(failing.count) with failing checks"
        return Reading(count: open.count, caption: caption, lines: lines, attention: !failing.isEmpty)
    }

    public static func issues(_ page: IssuePage) -> Reading {
        if !page.enabled { return Reading(count: 0, caption: "Issues are turned off") }
        return Reading(count: page.total, caption: page.total == 0 ? "No open issues" : "open",
                lines: page.issues.map { "#\($0.number) \($0.title)" })
    }

    public static func network(_ value: PackNetworkSnapshot) -> Reading {
        let moving = value.traffic.filter(\.isMoving).count
        let lines = value.traffic.prefix(2).map { item in
            "\(item.sender ?? "Someone") → \(item.recipient ?? "someone") · \(item.status)"
        }
        return Reading(count: moving, caption: value.traffic.isEmpty ? "No messages yet" : "moving now", lines: lines)
    }

    public static func routines(_ value: PackRoutines, now: Date = Date()) -> Reading {
        let items = value.items
        let attention = items.filter { $0.section == .attention }.count
        let next = items.compactMap { item in item.nextAt.map { (item, $0) } }.min { $0.1 < $1.1 }
        let live = items.filter { $0.section != .past }.count
        var lines: [String] = []
        if let next {
            let date = Date(timeIntervalSince1970: next.1 / 1000)
            let when = date <= now ? "due now" : date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
            lines.append("Next: \(when) · \(next.0.title)")
        }
        if attention > 0 { lines.append("\(attention) need attention") }
        return Reading(count: live, caption: live == 0 ? "No routines" : next == nil ? "none scheduled" : "routines",
                       lines: lines, attention: attention > 0)
    }

    public static func runbooks(_ value: PackRunbooks.Catalog) -> Reading {
        let attention = value.runbooks.filter { $0.health.state.needsAttention }.count
        return Reading(count: value.runbooks.count,
                       caption: value.runbooks.isEmpty ? "No runbooks" : attention > 0 ? "\(attention) need a look" : "runbooks",
                       lines: value.runbooks.map(\.title), attention: attention > 0)
    }

    public static func councils(_ value: PackCouncils) -> Reading {
        let sittings = value.series.flatMap { series in series.sittings.map { (series.name, $0) } }
        let meeting = sittings.filter { $0.1.latest?.isWorking == true }
        let lines = (meeting.isEmpty ? sittings : meeting).map { "\($0.0) · \($0.1.caption)" }
        return Reading(count: value.series.count,
                       caption: value.series.isEmpty ? "No councils" : meeting.isEmpty ? "councils" : "\(meeting.count) meeting now",
                       lines: lines)
    }

    public static func external(_ value: ExternalConversations) -> Reading {
        let recent = value.conversations.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
        return Reading(count: recent.count, caption: recent.isEmpty ? "No outside conversations" : "conversations",
                       lines: recent.map { "\($0.participant) · \($0.channel)" })
    }
}
