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
        case "pending" where task.state == "waiting_for_input" && !rootCancelled:
            self = .pending
        case "submitted" where origin != nil && event.thread != task.thread:
            // The answer event lives in the worker's thread; show its receipt on the mirrored card.
            guard let answer = card["answer"]?["answer"]?.string, !answer.isEmpty else { return nil }
            self = .answered(answer)
        default:
            return nil
        }
    }

    public static func cancelledRoots(in snapshot: PackSnapshot) -> Set<String> {
        Set((snapshot.raw["roots"]?.array ?? []).compactMap { row -> String? in
            row["cancelled"]?.bool == true || row["cancelled"]?.number == 1 ? row["id"]?.string : nil
        })
    }
}
