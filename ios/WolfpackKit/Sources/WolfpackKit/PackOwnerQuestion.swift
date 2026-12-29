import Foundation

public enum PackOwnerQuestion: Equatable, Sendable {
    case pending
    case answered(String)

    public init?(card: JSONValue, task: WorkTask, event: ChatEvent, rootCancelled: Bool) {
        guard event.kind == "card", (event.hidden ?? 0) == 0, event.task == task.id,
              card["kind"]?.string == "input", card["task"]?.string == task.id,
              let id = card["id"]?.string, event.body["id"]?.string == id,
              card["version"]?.number.flatMap({ Int(exactly: $0) }) != nil,
              let scope = card["scope"], let question = scope["question"]?.string, !question.isEmpty else { return nil }

        let delegated = scope["assignmentQuestion"]?.bool == true || scope["assignmentQuestion"]?.number == 1
        let origin = delegated ? scope["originThread"]?.string : nil
        if let origin {
            // The worker and lead can both have an event for the same card. Only the original chat owns the action.
            guard event.thread == origin else { return nil }
        } else {
            guard event.thread == task.thread, !delegated || task.parent == nil else { return nil }
        }

        switch card["state"]?.string {
        case "pending" where Self.canAnswer(card, task: task) && !rootCancelled:
            self = .pending
        case "submitted":
            // Keep the receipt on the original card, including a card mirrored from a worker.
            guard let answer = card["answer"]?["answer"]?.string, !answer.isEmpty else { return nil }
            self = .answered(answer)
        default:
            return nil
        }
    }

    /// An agent keeps working after it asks, so an assignment question stays open until its task ends.
    static func canAnswer(_ card: JSONValue, task: WorkTask) -> Bool {
        let asked = card["scope"]?["assignmentQuestion"]
        return task.state == "waiting_for_input" || (asked?.bool == true || asked?.number == 1)
            && !["completed", "cancelled", "failed"].contains(task.state)
    }

    /// Only small, ordinary owner questions can be answered without opening the whole card.
    public struct Inline: Equatable, Sendable {
        public struct Choice: Equatable, Sendable {
            public let label: String
            public let answer: String
        }

        public let card: String
        public let version: Int
        public let choices: [Choice]

        init?(card: JSONValue, status: PackOwnerQuestion?) {
            guard status == .pending, let id = card["id"]?.string,
                  let version = card["version"]?.number.flatMap({ Int(exactly: $0) }),
                  let scope = card["scope"],
                  !Self.flag(scope["behaviorDecision"]), !Self.flag(scope["packMessageBody"]),
                  let answers = scope["answers"]?.array, (1...3).contains(answers.count) else { return nil }
            let values = answers.compactMap(\.string)
            guard values.count == answers.count, Set(values).count == values.count,
                  values.allSatisfy({ Self.hasText($0) && $0.utf16.count <= 2000 }) else { return nil }
            let labels = scope["answerLabels"]?.array?.compactMap(\.string) ?? []
            let useLabels = labels.count == values.count && Set(labels).count == labels.count && labels.allSatisfy(Self.hasText)
            self.card = id
            self.version = version
            self.choices = values.enumerated().map { index, answer in
                Choice(label: useLabels ? labels[index] : answer, answer: answer)
            }
        }

        private static func hasText(_ text: String) -> Bool {
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }

        private static func flag(_ value: JSONValue?) -> Bool { value?.bool == true || value?.number == 1 }
    }

    public static func cancelledRoots(in snapshot: PackSnapshot) -> Set<String> {
        Set((snapshot.raw[.roots]?.array ?? []).compactMap { row -> String? in
            row["cancelled"]?.bool == true || row["cancelled"]?.number == 1 ? row["id"]?.string : nil
        })
    }
}
