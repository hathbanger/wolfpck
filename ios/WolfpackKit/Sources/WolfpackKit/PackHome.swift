import Foundation

public enum PackHome {
    public struct Story: Identifiable, Equatable, Sendable {
        public enum Kind: Sendable { case milestone, blocker, decision }
        public let id: String
        public let kind: Kind
        public let summary: String
        public let date: Date
        public let member: String
        public let thread: String
        public let entry: String
    }

    public static func iconURL(icon: String?, server: URL) -> URL? {
        guard let icon, icon.range(of: #"\AGi[A-Za-z0-9]+\z"#, options: .regularExpression) != nil else { return nil }
        let slug = icon.map { $0.isUppercase ? "-" + $0.lowercased() : String($0) }.joined()
        return server.appendingPathComponent("game-icons").appendingPathComponent(slug + ".svg")
    }

    /// Only read the selected Pack's existing viewer snapshot. Each story requires an
    /// exact visible chat anchor; never use task inputs, tool output or teammate threads.
    public static func stories(in snapshot: PackSnapshot, now: Date = Date()) -> [Story] {
        let threads = personalThreads(in: snapshot)
        let agents = Set(snapshot.agents.map(\.id))
        let events = Dictionary(grouping: snapshot.events.compactMap { event -> (String, ChatEvent)? in
            guard (event.hidden ?? 0) == 0, let task = event.task else { return nil }
            return (task, event)
        }, by: { $0.0 })
        let cards = Dictionary(snapshot.cards.compactMap { row -> (String, JSONValue)? in
            row["id"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
        let approvals = Dictionary((snapshot.raw["operations"]?.array ?? []).compactMap { row -> (String, JSONValue)? in
            guard row["kind"]?.string == "team.assignment" else { return nil }
            return row["id"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
        let cutoff = now.addingTimeInterval(-7 * 24 * 60 * 60)
        let stories = snapshot.tasks.compactMap { task -> Story? in
            guard agents.contains(task.owner), threads[task.owner]?.id == task.thread else { return nil }
            let updates = (events[task.id] ?? []).map { $0.1 }
                .filter { $0.thread == task.thread && ($0.isOwner || $0.author == task.owner) }
                .sorted { $0.at > $1.at }
            func story(_ event: ChatEvent, _ kind: Story.Kind, _ lead: String, _ detail: String?) -> Story? {
                guard event.date >= cutoff, event.date <= now else { return nil }
                let sentence = detail.flatMap { firstSentence($0, limit: 280 - lead.count - 1) }
                return Story(id: task.id, kind: kind, summary: sentence.map { lead + " " + $0 } ?? lead,
                             date: event.date, member: task.owner, thread: task.thread, entry: event.id)
            }
            if task.state == "waiting_for_input", let event = updates.first(where: { event in
                guard event.kind == "card", let id = event.body["id"]?.string, let card = cards[id] else { return false }
                return card["task"]?.string == task.id && card["kind"]?.string == "input" && card["state"]?.string == "pending"
                    && card["version"]?.number.flatMap({ Int(exactly: $0) }) != nil
                    && card["scope"]?["question"]?.string?.isEmpty == false
            }), let id = event.body["id"]?.string {
                return story(event, .blocker, "Work is waiting on your answer.", cards[id]?["scope"]?["question"]?.string)
            }
            if let event = updates.first(where: { event in
                guard event.kind == "approval", let id = event.body["id"]?.string, let row = approvals[id] else { return false }
                return row["args"]?["question"]?.string?.isEmpty == false
            }), let id = event.body["id"]?.string, let row = approvals[id] {
                let question = row["args"]?["question"]?.string
                switch row["state"]?.string {
                case "pending" where task.state == "waiting_for_approval":
                    return story(event, .blocker, "The assignment needs your approval.", question)
                case "completed" where task.state != "completed":
                    return story(event, .decision, "The assignment was approved.", question)
                case "denied":
                    return story(event, .decision, "The assignment was declined.", question)
                default: break
                }
            }
            guard task.state == "completed" || task.state == "failed",
                  let reply = updates.first(where: { event in
                      event.kind == "text" && event.author == task.owner && event.text?.isEmpty == false
                          && event.body["acknowledgment"]?.bool != true
                          && event.body["consultationOpening"]?.bool != true
                          && event.body["forwardedFrom"] == nil
                  }) else { return nil }
            if task.state == "failed" {
                return story(reply, .blocker, "Work stopped before it finished.", reply.text)
            }
            guard let text = reply.text, let outcome = firstSentence(text, limit: 280),
                  reply.date >= cutoff, reply.date <= now else { return nil }
            return Story(id: task.id, kind: .milestone, summary: outcome, date: reply.date,
                         member: task.owner, thread: task.thread, entry: reply.id)
        }
        return Array(stories.sorted {
            if ($0.kind == .blocker) != ($1.kind == .blocker) { return $0.kind == .blocker }
            if $0.date != $1.date { return $0.date > $1.date }
            return $0.id < $1.id
        }.prefix(12))
    }

    // Pick a complete, short line of prose; do not truncate long reports or surface logs or code blocks.
    private static func firstSentence(_ text: String, limit: Int) -> String? {
        guard let line = text.split(whereSeparator: \.isNewline).first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) else { return nil }
        let clean = line.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: .whitespaces)
        guard let first = clean.first, first.isLetter,
              !clean.contains("`"), !clean.contains("http"), !clean.contains("["),
              clean.range(of: #"^(?:ERROR|WARN|INFO|DEBUG)\b"#, options: .regularExpression) == nil,
              let range = clean.range(of: #"^.+?[.!?](?=\s|$)"#, options: .regularExpression) else { return nil }
        let sentence = String(clean[range])
        return sentence.count <= limit ? sentence : nil
    }
}
