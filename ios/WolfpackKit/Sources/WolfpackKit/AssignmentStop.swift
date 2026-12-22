import Foundation

/// A task epoch and a reply's queue time are different kinds of attempt.
public enum AssignmentStop: Hashable, Sendable {
    case task(epoch: Int, state: String)
    case reply(queued: Int)

    public init?(task: WorkTask, tracked: Bool) {
        guard task.parent == nil, let epoch = task.epoch else { return nil }
        switch task.state {
        case "blocked", "interrupted": break
        case "running", "queued", "waiting_for_teammate", "review_pending":
            guard tracked else { return nil }
        default: return nil
        }
        self = .task(epoch: epoch, state: task.state)
    }

    public func recorded(id: String, thread: String, in snapshot: PackSnapshot) -> Bool {
        switch self {
        case let .task(epoch, _):
            guard let task = snapshot.tasks.first(where: { $0.id == id && $0.thread == thread && $0.epoch == epoch })
            else { return false }
            return task.state == "cancelled" || PackOwnerQuestion.cancelledRoots(in: snapshot).contains(task.root)
        case let .reply(queued):
            return (snapshot.raw[.conversationTurns]?.array ?? []).contains {
                $0["id"]?.string == id && $0["thread"]?.string == thread &&
                    $0["queued"]?.number == Double(queued) && $0["state"]?.string == "stopped"
            }
        }
    }
}

extension WolfpackClient {
    public func stopAssignment(pack: String, thread: String, id: String, attempt: AssignmentStop) async throws {
        var args: [String: JSONValue] = ["pack": .string(pack), "thread": .string(thread), "id": .string(id)]
        let action: WolfpackCommand
        switch attempt {
        case let .task(epoch, state):
            action = .conversationCancel
            args["attempt"] = .number(Double(epoch))
            args["expectedState"] = .string(state)
        case let .reply(queued):
            action = .conversationStop
            args["attempt"] = .number(Double(queued))
        }
        guard try await command(action, args, timeout: 12).bool == true else { throw AssignmentChanged() }
    }

    private struct AssignmentChanged: LocalizedError {
        var errorDescription: String? { "This assignment changed. Check its current status." }
    }
}
