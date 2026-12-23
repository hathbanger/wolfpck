import Foundation

/// What one Pack is doing right now, for the Packs side of the Chats screen.
public struct PackDen: Identifiable, Sendable {
    public enum WolfState: Int, Sendable { case asking, working, queued, resting, unknown }

    public struct Wolf: Identifiable, Sendable {
        public let contact: MobileNavigation.Contact
        public let state: WolfState
        public let isAlpha: Bool
        public var id: String { contact.member }
    }

    public struct Line: Identifiable, Sendable {
        public enum Kind: Sendable { case asks, working, finished }
        public let id: String
        public let kind: Kind
        public let agent: String
        public let title: String
        public let date: Date?
        public let target: CommandCenterHome.Target
    }

    public let project: MobileNavigation.Project
    public let wolves: [Wolf]
    public let lines: [Line]
    public let needs: Int
    public let running: Int
    public let queued: Int
    public let known: Bool

    public var id: String { project.id }
    public var isLively: Bool { needs > 0 || running > 0 || queued > 0 }

    /// Packs that need the owner come first, then busy ones, then the most recently finished.
    public static func dens(in directory: MobileNavigation, home: CommandCenterHome?, now: Date = Date()) -> [PackDen] {
        let cards = Dictionary((home?.packs ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let decisions = Dictionary(grouping: home?.mobileWork?.decisions ?? [], by: \.pack)
        let finished = Dictionary(grouping: home?.mobileWork?.finished ?? [], by: \.pack)
        let work = Dictionary(grouping: home?.work ?? [], by: \.pack)
        let dens = directory.packs.map { project -> (den: PackDen, latest: Date) in
            let card = cards[project.id]
            let asks = decisions[project.id] ?? []
            let tasks = work[project.id] ?? []
            let running = tasks.filter { $0.state != "queued" }
            let queued = tasks.filter { $0.state == "queued" }
            // The work feed is capped across Packs. Never call a wolf idle when its work may be missing.
            let complete = card.map { $0.running <= running.count && $0.queued <= queued.count } ?? false
            var seen = Set<String>()
            let contacts = ((project.alpha.map { [$0] } ?? []) + (project.contacts ?? [])).filter { seen.insert($0.member).inserted }
            let wolves = contacts.map { contact -> Wolf in
                let state: WolfState
                if asks.contains(where: { $0.thread == contact.thread || $0.agent == contact.name }) { state = .asking }
                else if running.contains(where: { $0.avatarKey == contact.member }) { state = .working }
                else if queued.contains(where: { $0.avatarKey == contact.member }) { state = .queued }
                else { state = complete ? .resting : .unknown }
                return Wolf(contact: contact, state: state, isAlpha: contact.member == project.alpha?.member)
            }
            let ordered = wolves.enumerated().sorted {
                ($0.element.state.rawValue, $0.offset) < ($1.element.state.rawValue, $1.offset)
            }.map(\.element)

            var lines = asks.prefix(2).map {
                Line(id: "ask/" + $0.id, kind: .asks, agent: $0.agent, title: $0.title, date: Self.date($0.at), target: $0.target)
            }
            lines += running.prefix(max(0, 3 - lines.count)).map {
                Line(id: "work/" + $0.id, kind: .working, agent: $0.agent, title: $0.title, date: Self.date($0.at), target: $0.target)
            }
            let last = finished[project.id]?.max { $0.at < $1.at }
            if lines.isEmpty, let last, let date = Self.date(last.at), now.timeIntervalSince(date) < 7 * 86_400 {
                lines = [Line(id: "done/" + last.id, kind: .finished, agent: last.agent, title: last.title, date: date, target: last.target)]
            }
            return (PackDen(project: project, wolves: ordered, lines: lines, needs: asks.count,
                            running: card?.running ?? 0, queued: card?.queued ?? 0, known: card != nil),
                    last.flatMap { Self.date($0.at) } ?? .distantPast)
        }
        func rank(_ den: PackDen) -> Int {
            den.needs > 0 ? 0 : den.running > 0 ? 1 : den.queued > 0 ? 2 : den.project.paused == true ? 4 : 3
        }
        return dens.enumerated().sorted { left, right in
            let (a, b) = (left.element, right.element)
            if rank(a.den) != rank(b.den) { return rank(a.den) < rank(b.den) }
            if a.latest != b.latest { return a.latest > b.latest }
            return left.offset < right.offset
        }.map(\.element.den)
    }

    private static func date(_ milliseconds: Double) -> Date? {
        milliseconds > 0 ? Date(timeIntervalSince1970: milliseconds / 1000) : nil
    }

    public var status: String {
        var parts: [String] = []
        if project.paused == true { parts.append("Paused") }
        if needs > 0 { parts.append(needs == 1 ? "1 needs you" : "\(needs) need you") }
        if running > 0 { parts.append("\(running) working") }
        if queued > 0 { parts.append("\(queued) queued") }
        if parts.isEmpty && known { parts.append("Resting") }
        return parts.joined(separator: " · ")
    }

    /// One plain sentence for the top of the page.
    public static func briefing(_ dens: [PackDen]) -> (title: String, detail: String) {
        let needs = dens.reduce(0) { $0 + $1.needs }
        let running = dens.reduce(0) { $0 + $1.running }
        let title: String
        if needs > 0 { title = needs == 1 ? "1 thing needs you" : "\(needs) things need you" }
        else if running > 0 { title = "Nothing needs you" }
        else { title = "All quiet" }
        func names(_ matches: [PackDen]) -> String {
            let names = matches.map(\.project.name)
            return names.count <= 2 ? names.joined(separator: " and ") : "\(names[0]), \(names[1]) and \(names.count - 2) more"
        }
        var detail: [String] = []
        if needs > 0 { detail.append("Waiting in \(names(dens.filter { $0.needs > 0 })).") }
        if running > 0 { detail.append("\(running) working in \(names(dens.filter { $0.running > 0 })).") }
        if detail.isEmpty { detail.append("No work is running.") }
        return (title, detail.joined(separator: " "))
    }
}
