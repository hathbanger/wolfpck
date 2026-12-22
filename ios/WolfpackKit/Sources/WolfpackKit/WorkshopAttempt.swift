import Foundation

/// The assignment and pending question displayed when the owner swiped.
public struct WorkshopAttempt: Hashable, Sendable {
    public let task: String
    let epoch: Int
    let state: String
    let question: JSONValue

    public init?(task: WorkTask, question: JSONValue?) {
        guard task.parent == nil, let epoch = task.epoch, epoch >= 0 else { return nil }
        switch task.state {
        case "waiting_for_input":
            guard let question, question["task"]?.string == task.id,
                  question["kind"]?.string == "input", question["state"]?.string == "pending",
                  let id = question["id"]?.string, let version = question["version"]?.number,
                  Int(exactly: version) != nil, version >= 0 else { return nil }
            self.question = .object(["id": .string(id), "version": .number(version)])
        case "blocked", "interrupted":
            self.question = .null
        default:
            return nil
        }
        self.task = task.id
        self.epoch = epoch
        self.state = task.state
    }

    func payload(request: UUID) -> JSONValue {
        .object(["request": .string(request.uuidString.lowercased()), "epoch": .number(Double(epoch)),
                 "state": .string(state), "question": question])
    }
}
