import Foundation

public enum PackInbox {
    public struct Item: Identifiable, Equatable, Sendable {
        public enum Category: Equatable, Sendable { case decision, update, reviewed }
        public enum Source: String, Sendable {
            case question = "Question"
            case approval = "Approval"
            case review = "Review"
            case github = "GitHub"
            case sentry = "Sentry"
            case workshop = "Workshop"
            case pack = "Pack"
        }

        public let id: String
        public let thread: String
        public let member: String
        public let date: Date
        public let category: Category
        public let source: Source
        public let title: String
        public let detail: String?
        public let opensOnPhone: Bool
        public let inlineQuestion: PackOwnerQuestion.Inline?
    }

    /// Read existing snapshot records so an iPhone can use the same reviewed state as desktop.
    public static func items(in snapshot: PackSnapshot) -> [Item] {
        let members = Set(snapshot.agents.map(\.id))
        let threads = Dictionary(snapshot.threads.filter { members.contains($0.owner) }.map { ($0.id, $0) },
                                 uniquingKeysWith: { first, _ in first })
        let tasks = Dictionary(snapshot.tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let cards = keyed(snapshot.cards)
        let approvals = keyed(snapshot.raw[.operations]?.array ?? [])
        let reports = keyed(snapshot.raw[.reports]?.array ?? [])
        let updates = keyed(snapshot.raw[.inboxUpdates]?.array ?? [])
        let notices = snapshot.raw[.routineChat]?["notices"]
        let cancelled = PackOwnerQuestion.cancelledRoots(in: snapshot)

        return snapshot.events.reversed().compactMap { event -> Item? in
            guard (event.hidden ?? 0) == 0, let thread = threads[event.thread] else { return nil }
            let task = event.task.flatMap { tasks[$0] }
            let author = event.kind == "text" || flag(event.body["routedBuildQuestion"]) ? event.author : task?.owner
            let member = author.flatMap { members.contains($0) ? $0 : nil } ?? thread.owner
            func item(_ category: Item.Category, _ source: Item.Source, _ title: String,
                      detail: String? = nil, opensOnPhone: Bool = true,
                      inlineQuestion: PackOwnerQuestion.Inline? = nil) -> Item {
                .init(id: event.id, thread: thread.id, member: member, date: event.date, category: category,
                      source: source, title: title, detail: detail, opensOnPhone: opensOnPhone, inlineQuestion: inlineQuestion)
            }

            if event.kind == "text", let update = updates[event.id], let source = update["source"]?.string,
               let text = event.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let category: Item.Category = flag(update["reviewed"]) ? .reviewed : .update
                switch source {
                case "github.watch":
                    let number = update["number"]?.number.flatMap { Int(exactly: $0) }
                    let ref = number.map { "#\($0)" }
                    let title = [ref, update["title"]?.string].compactMap { $0 }
                        .filter { !$0.isEmpty }.joined(separator: " · ")
                    let prefix = ref.flatMap { ref in update["url"]?.string.map { "[\(ref)](\($0)) · " } }
                    let detail = prefix.map { text.hasPrefix($0) ? String(text.dropFirst($0.count)) : text } ?? text
                    return item(category, .github, title.isEmpty ? "GitHub watch update" : title, detail: detail)
                case "pack.win":
                    return item(category, .pack, "Verified win", detail: text)
                case "workshop.release":
                    return item(category, .workshop, update["title"]?.string ?? "Workshop release",
                                detail: event.body["releaseDetail"]?.string ?? text)
                default:
                    guard let task, let notice = notices?[task.id],
                          (notice["recoveredAt"]?.number ?? 0) == 0 else { return nil }
                    let failed = notice["outcome"]?.string == "failed"
                    if source == "github-issue-triage" {
                        return item(category, .github, failed ? "GitHub issue triage failed" : "GitHub issue triage",
                                    detail: failed ? "Open the check for the error and retry options." :
                                        event.body["githubDigest"]?["repository"]?.string ?? firstLine(text))
                    }
                    guard source == "sentry-pr-triage" else { return nil }
                    let counts = sentryCounts(event.body, text: text)
                    let title = counts.map { "\($0.issues) Sentry " + ($0.issues == 1 ? "issue" : "issues") + " to review" }
                    return item(category, .sentry, failed ? "Sentry triage check failed" : title ?? "New Sentry findings",
                                detail: failed ? "Open the check for the error and retry options." : counts.map {
                                    "No explicit reference found in \($0.pulls) open " + ($0.pulls == 1 ? "PR." : "PRs.")
                                })
                }
            }

            guard let task, !cancelled.contains(task.root), let id = event.body["id"]?.string else { return nil }
            switch event.kind {
            case "card":
                guard let card = cards[id], card["task"]?.string == task.id, PackOwnerQuestion.canAnswer(card, task: task),
                      card["state"]?.string == "pending", let scope = card["scope"] else { return nil }
                if flag(scope["assignmentQuestion"]) {
                    if let origin = scope["originThread"]?.string {
                        guard origin == event.thread else { return nil }
                    } else if task.parent != nil && task.thread == event.thread {
                        return nil
                    }
                }
                if card["kind"]?.string == "secret" {
                    return item(.decision, .question, "Provide a credential", opensOnPhone: false)
                }
                let question = scope["question"]?.string.flatMap { $0.isEmpty ? nil : $0 }
                let status = PackOwnerQuestion(card: card, task: task, event: event, rootCancelled: false)
                let inline = PackOwnerQuestion.Inline(card: card, status: status)
                return item(.decision, .question, question ?? "Choose an option",
                            detail: inline == nil ? nil : scope["context"]?.string,
                            opensOnPhone: status == .pending, inlineQuestion: inline)
            case "approval":
                guard let approval = approvals[id], approval["state"]?.string == "pending",
                      let kind = approval["kind"]?.string,
                      task.state == "waiting_for_approval" || kind == "coding.edit" else { return nil }
                let args = approval["args"]
                switch kind {
                case "team.assignment":
                    let question = args?["question"]?.string
                    return item(.decision, .approval, "Approve background assignment", detail: question,
                                opensOnPhone: task.thread == event.thread && question?.isEmpty == false)
                case "coding.edit":
                    return item(.decision, .approval, "Review a proposed patch", detail: args?["path"]?.string, opensOnPhone: false)
                case "note.edit":
                    return item(.decision, .approval, "Review note edits", detail: args?["name"]?.string, opensOnPhone: false)
                case "grant.use":
                    return item(.decision, .approval, "Review credential access", opensOnPhone: false)
                default:
                    return item(.decision, .approval, "Review an approval", opensOnPhone: false)
                }
            case "report" where task.state == "review_pending":
                guard reports[id]?["status"]?.string == "proposed" else { return nil }
                return item(.decision, .review, "Review a teammate’s contribution", opensOnPhone: false)
            default:
                return nil
            }
        }.sorted { $0.date > $1.date }
    }

    private static func keyed(_ rows: [JSONValue]) -> [String: JSONValue] {
        Dictionary(rows.compactMap { row in row["id"]?.string.map { ($0, row) } }, uniquingKeysWith: { first, _ in first })
    }

    private static func flag(_ value: JSONValue?) -> Bool { value?.bool == true || value?.number == 1 }

    private static func firstLine(_ text: String) -> String? {
        text.split(whereSeparator: \.isNewline).first.map { String($0.prefix(240)) }
    }

    private static func sentryCounts(_ body: JSONValue, text: String) -> (issues: Int, pulls: Int)? {
        if let digest = body["digest"], let issues = digest["issues"]?.array,
           let number = digest["pulls"]?.number, let pulls = Int(exactly: number) {
            return (issues.count, pulls)
        }
        guard let line = firstLine(text),
              let range = line.range(of: #"^\d+ newly flagged Sentry issues? (?:has|have) no explicit reference in the \d+ open PRs? checked\."#,
                                     options: .regularExpression) else { return nil }
        let counts = line[range].split { !$0.isNumber }.compactMap { Int($0) }
        guard counts.count == 2 else { return nil }
        return (counts[0], counts[1])
    }
}
