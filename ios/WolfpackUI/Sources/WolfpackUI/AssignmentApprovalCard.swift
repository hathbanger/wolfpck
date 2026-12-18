import SwiftUI

public struct WolfpackAssignmentApproval: Sendable, Equatable {
    public enum State: String, Sendable {
        case pending, approved, denied, closed
    }

    public enum Decision: String, Sendable {
        case once, always, deny, forget
    }

    public let id: String
    public let teammate: String
    public let question: String
    public let criteria: String?
    public let workspace: String?
    public let state: State
    public let savedRule: Bool
    public let usedRule: Bool
    public let assignment: String?

    public init(id: String, teammate: String, question: String, criteria: String?, workspace: String?, state: State,
                savedRule: Bool, usedRule: Bool, assignment: String?) {
        self.id = id
        self.teammate = teammate
        self.question = question
        self.criteria = criteria
        self.workspace = workspace
        self.state = state
        self.savedRule = savedRule
        self.usedRule = usedRule
        self.assignment = assignment
    }
}

struct AssignmentApprovalCard: View {
    let approval: WolfpackAssignmentApproval
    let palette: WolfpackPalette
    let decide: ((String, WolfpackAssignmentApproval.Decision) async throws -> Void)?
    let open: ((String) -> Void)?

    @State private var showsRule = false
    @State private var sending = false
    @State private var sent: WolfpackAssignmentApproval.Decision?
    @State private var error: String?

    private var status: (title: String, icon: String) {
        switch approval.state {
        case .pending: ("Approval requested", "hand.raised")
        case .approved: (approval.usedRule ? "Allowed by your rule" : "Assignment approved", "checkmark.circle")
        case .denied: ("Assignment denied", "xmark.circle")
        case .closed: ("Approval closed", "minus.circle")
        }
    }

    private var awaitingUpdate: Bool {
        guard let sent else { return false }
        return sent == .forget ? approval.savedRule : approval.state == .pending
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(status.title, systemImage: status.icon)
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(approval.state == .pending ? palette.accent : palette.quiet)
            Text(approval.state == .pending ? "Start background work with " + approval.teammate + "?" : "Background work with " + approval.teammate)
                .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Text(approval.question).textSelection(.enabled)
            if let criteria = approval.criteria, !criteria.isEmpty {
                Text(criteria).foregroundStyle(palette.quiet)
            }
            if let workspace = approval.workspace, !workspace.isEmpty {
                Label(workspace, systemImage: "folder")
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .accessibilityLabel("Workspace " + workspace)
            }
            if approval.state == .pending {
                if decide != nil {
                    decisionButtons
                } else {
                    Text("An operator can decide this request.").foregroundStyle(palette.quiet)
                }
            }
            if let assignment = approval.assignment, let open {
                action("Open assignment", icon: "arrow.up.right") { open(assignment) }
            }
            if approval.savedRule && decide != nil {
                action("Remove saved rule", icon: "trash") { send(.forget) }.disabled(sending || awaitingUpdate)
            }
            if sending || awaitingUpdate {
                WolfpackLoadingLine(sending ? "Saving decision…" : "Waiting for the assignment update…", palette: palette)
            }
            if let error { Text(error).foregroundStyle(palette.quiet) }
        }
        .font(WolfpackType.font(14, relativeTo: .body))
        .padding(13)
        .frame(maxWidth: 560, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
        .onChange(of: approval) { _, _ in
            sent = nil
            showsRule = false
            error = nil
        }
    }

    private var decisionButtons: some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { primaryActions }
                VStack(alignment: .leading, spacing: 4) { primaryActions }
            }
            if showsRule {
                Text("This rule applies to the same teammate, workspace, and exact assignment.")
                    .foregroundStyle(palette.quiet)
                action("Save rule and allow", icon: "checkmark") { send(.always) }
                action("Cancel rule", icon: "xmark") { showsRule = false }
            } else {
                action("Always allow this assignment", icon: "checkmark.shield") { showsRule = true }
            }
        }
        .disabled(sending || awaitingUpdate)
    }

    @ViewBuilder private var primaryActions: some View {
        action("Allow once", icon: "checkmark", primary: true) { send(.once) }
        action("Deny", icon: "xmark") { send(.deny) }
    }

    private func action(_ title: String, icon: String, primary: Bool = false, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .foregroundStyle(primary ? palette.canvas : palette.ink)
                .background(primary ? palette.accent : palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(palette.line) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func send(_ decision: WolfpackAssignmentApproval.Decision) {
        guard let decide, !sending, !awaitingUpdate else { return }
        sending = true
        error = nil
        Task {
            defer { sending = false }
            do {
                try await decide(approval.id, decision)
                sent = decision
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
