import WolfpackKit
import WolfpackUI

struct PackAssignmentApprovals {
    private let operations: [String: JSONValue]

    init(snapshot: PackSnapshot) {
        operations = Dictionary((snapshot.raw["operations"]?.array ?? []).compactMap { row -> (String, JSONValue)? in
            guard row["kind"]?.string == "team.assignment", let id = row["id"]?.string else { return nil }
            return (id, row)
        }, uniquingKeysWith: { first, _ in first })
    }

    func approval(for event: ChatEvent, members: [String: WolfpackMember], pending: Bool) -> WolfpackAssignmentApproval? {
        guard event.kind == "approval", let id = event.body["id"]?.string, let operation = operations[id],
              let args = operation["args"], let question = args["question"]?.string, !question.isEmpty else { return nil }
        let state: WolfpackAssignmentApproval.State
        switch operation["state"]?.string {
        case "pending" where pending: state = .pending
        case "completed": state = .approved
        case "denied": state = .denied
        default: state = .closed
        }
        let teammate = args["member"]?.string.flatMap { members[$0]?.name } ?? "a teammate"
        return .init(id: id, teammate: teammate, question: question, criteria: args["criteria"]?.string,
                     workspace: args["homebase"]?.string, state: state, savedRule: args["rule"]?.bool == true,
                     usedRule: args["decision"]?.string == "rule", assignment: args["child"]?.string)
    }

    func covers(_ event: ChatEvent) -> Bool {
        guard event.kind == "approval", let id = event.body["id"]?.string else { return false }
        return operations[id]?["args"]?["question"]?.string?.isEmpty == false
    }

    func recorded(_ decision: WolfpackAssignmentApproval.Decision, id: String) -> Bool {
        guard let operation = operations[id] else { return false }
        if decision == .forget { return operation["args"]?["rule"]?.bool == false }
        let state = operation["state"]?.string
        if state == "stale" { return true }
        return state == (decision == .deny ? "denied" : "completed")
    }
}
