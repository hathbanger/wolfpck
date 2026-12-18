import SwiftUI
import WolfpackKit
import WolfpackUI

struct AgentArchiveView: View {
    private struct ImpactRow: Identifiable {
        let title: String
        let value: String
        let symbol: String
        var id: String { title }
    }

    let member: WolfpackMember
    let palette: WolfpackPalette
    let load: () async throws -> AgentArchiveImpact
    let archive: (String) async throws -> AgentRosterReceipt
    let cancel: () -> Void
    let done: () -> Void

    @State private var impact: AgentArchiveImpact?
    @State private var error: String?
    @State private var changed = false
    @State private var saving = false
    @State private var attempt = 0

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 15) {
                    WolfpackFace(color: member.color, glasses: member.glasses)
                        .frame(width: 50, height: 50)
                        .padding(9)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                        .accessibilityHidden(true)
                    Text("Archive \(member.name)?")
                        .font(WolfpackType.font(27, relativeTo: .title, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text("Wolfpack hides this agent and their chats. Restoring the agent brings back their profile and history.")
                        .font(WolfpackType.font(15, relativeTo: .body)).foregroundStyle(palette.quiet)
                    if let impact { effects(impact) }
                    else if error == nil { WolfpackLoadingLine("Checking open work…", palette: palette) }
                    if changed {
                        Text("Work changed while you were reviewing. Check the updated list before confirming.")
                            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            .foregroundStyle(palette.accent)
                    }
                    if let error {
                        Text(error).font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.accent)
                        if impact == nil {
                            Button("Check again") { attempt += 1 }
                                .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
                        }
                    }
                }
                .padding(18)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            HStack(spacing: 10) {
                Button("Cancel", action: cancel)
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(palette.surface, in: Capsule())
                    .buttonStyle(.plain)
                    .disabled(saving)
                if saving {
                    WolfpackLoadingLine("Archiving…", palette: palette).frame(maxWidth: .infinity, minHeight: 48)
                } else {
                    Button("Archive agent", action: submit)
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(impact == nil ? palette.quiet : palette.canvas)
                        .background(impact == nil ? palette.surface : palette.accent, in: Capsule())
                        .buttonStyle(.plain).disabled(impact == nil)
                }
            }
            .padding(16)
            .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .accessibilityAction(.escape) { if !saving { cancel() } }
        .task(id: attempt) {
            error = nil
            do {
                let current = try await load()
                guard !Task.isCancelled else { return }
                impact = current
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }

    private func effects(_ impact: AgentArchiveImpact) -> some View {
        var rows: [ImpactRow] = []
        if impact.tasks > 0 { rows.append(.init(title: "Tasks to stop", value: String(impact.tasks), symbol: "checklist")) }
        if impact.replies > 0 { rows.append(.init(title: "Replies to stop", value: String(impact.replies), symbol: "bubble.left")) }
        if impact.chatRoutines > 0 { rows.append(.init(title: "Chat routines to stop", value: String(impact.chatRoutines), symbol: "clock")) }
        if impact.watches > 0 { rows.append(.init(title: "PR watches to pause", value: String(impact.watches), symbol: "arrow.triangle.branch")) }
        if impact.packSchedules > 0 { rows.append(.init(title: "Pack schedules on hold", value: String(impact.packSchedules), symbol: "calendar")) }
        if impact.monitoring { rows.append(.init(title: "Pack monitoring", value: "On hold", symbol: "waveform.path")) }

        return VStack(alignment: .leading, spacing: 9) {
            if rows.isEmpty {
                Text("No open work or active schedules.")
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
            } else {
                ForEach(rows) { row in
                    HStack(spacing: 9) {
                        Label(row.title, systemImage: row.symbol)
                        Spacer(minLength: 4)
                        Text(row.value).monospacedDigit().foregroundStyle(palette.accent)
                    }
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .accessibilityElement(children: .combine)
                }
                if impact.tasks + impact.replies + impact.chatRoutines > 0 {
                    Text("Stopped work stays stopped after you restore the agent.")
                        .font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                }
            }
        }
        .padding(13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
    }

    private func submit() {
        guard let impact, !saving else { return }
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                let receipt = try await archive(impact.token)
                switch receipt.status {
                case .archived: done()
                case .changed:
                    self.impact = receipt.impact
                    changed = true
                case .restored: throw WolfpackError.invalidResponse
                }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct ArchivedAgentsView: View {
    let agents: [ArchivedAgent]
    let palette: WolfpackPalette
    let back: () -> Void
    let restore: ((ArchivedAgent) async throws -> AgentRosterReceipt)?

    @State private var query = ""
    @State private var restoring: String?
    @Binding var feedback: String?

    private var results: [ArchivedAgent] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return agents.filter {
            text.isEmpty || $0.profile.name.localizedStandardContains(text) ||
                $0.profile.role?.localizedStandardContains(text) == true
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Button("Back to team", systemImage: "chevron.left", action: back)
                    .labelStyle(.iconOnly).buttonStyle(.plain)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
                    .disabled(restoring != nil)
                Text("Archived agents")
                    .font(WolfpackType.font(20, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 9) {
                    if agents.count > 4 {
                        TextField("Find an archived agent", text: $query)
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .padding(.horizontal, 12).frame(minHeight: 44)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                    }
                    if let feedback {
                        Text(feedback).font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.accent)
                            .accessibilityAddTraits(.updatesFrequently)
                    }
                    if results.isEmpty {
                        Text(agents.isEmpty ? "No archived agents." : "No matching agents.")
                            .font(WolfpackType.font(15, relativeTo: .body)).foregroundStyle(palette.quiet)
                    }
                    ForEach(results) { agent in row(agent) }
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .accessibilityAction(.escape) { if restoring == nil { back() } }
    }

    private func row(_ agent: ArchivedAgent) -> some View {
        let presentation = WolfpackMember(agent: agent.profile)
        return HStack(spacing: 10) {
            WolfpackFace(color: presentation.color, glasses: presentation.glasses)
                .frame(width: 38, height: 38).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(agent.profile.name)
                    .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                Text(Date(timeIntervalSince1970: agent.removedAt / 1000).formatted(date: .abbreviated, time: .omitted))
                    .font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                if let role = agent.profile.role, !role.isEmpty {
                    Text(role).lineLimit(2)
                        .font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                }
            }
            Spacer(minLength: 4)
            if let restore {
                if restoring == agent.id {
                    WolfpackLoadingLine("Restoring…", palette: palette)
                } else {
                    Button("Restore") { submit(agent, restore: restore) }
                        .buttonStyle(.plain)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                        .accessibilityLabel("Restore " + agent.profile.name)
                        .disabled(restoring != nil)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
    }

    private func submit(_ agent: ArchivedAgent, restore: @escaping (ArchivedAgent) async throws -> AgentRosterReceipt) {
        guard restoring == nil else { return }
        restoring = agent.id
        feedback = nil
        Task {
            defer { restoring = nil }
            do {
                let receipt = try await restore(agent)
                if receipt.status == .restored { feedback = agent.profile.name + " returned to the Pack." }
                else { feedback = "This archive changed. Review it before restoring." }
            } catch {
                feedback = error.localizedDescription
            }
        }
    }
}
