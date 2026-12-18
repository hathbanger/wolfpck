import SwiftUI
import WolfpackKit
import WolfpackUI

struct LibrarianRecommendationsView: View {
    let pack: String
    let reviewID: String
    let client: WolfpackClient
    let agents: [WolfpackMember]
    let palette: WolfpackPalette
    let canManage: Bool
    let openChat: (String) -> Void
    let openDocument: (String) -> Void
    let close: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var data: LibraryRecommendations?
    @State private var status: LibraryRecommendations.Status?
    @State private var selected = Set<Int>()
    @State private var agentID: String?
    @State private var instruction = ""
    @State private var showsAssignment = false
    @State private var assignment: Assignment?
    @State private var sending = false
    @State private var receipt: String?
    @State private var error: String?

    private struct Assignment {
        let items: [Int]
        let agent: String
        let instruction: String
        let request = UUID().uuidString
    }

    private var running: Bool {
        receipt != nil || status?.runs.contains { run in
            ["queued", "running", "waiting_for_input", "waiting_for_teammate", "waiting_for_approval", "review_pending"].contains(run.state) ||
                ["queued", "indexing"].contains(run.indexState) ||
                (run.state == "completed" && run.indexState.isEmpty)
        } == true
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button("Back", systemImage: "chevron.left", action: close)
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                Text("Review findings")
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .padding(.horizontal, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let review = data?.review {
                        if let question = review.question {
                            Text(question)
                                .font(WolfpackType.font(18, relativeTo: .title3, weight: .semibold))
                                .accessibilityAddTraits(.isHeader)
                        }
                        if review.findings.isEmpty {
                            Text("No findings in this review.").foregroundStyle(palette.quiet)
                        }
                        ForEach(review.findings) { finding in
                            findingRow(finding)
                        }
                        sources(review.sources ?? [])
                        assignments
                    } else if error == nil {
                        WolfpackLoadingLine("Opening recommendations", palette: palette)
                    }
                    if let error {
                        Text(error).foregroundStyle(palette.quiet)
                        Button("Refresh recommendations") { Task { await load() } }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            .accessibilityIdentifier("library-garden-findings")
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if canManage && !selected.isEmpty { assignControls }
            }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .font(WolfpackType.font(15, relativeTo: .body))
        .buttonStyle(.plain)
        .toolbar(.hidden, for: .navigationBar)
        .task(id: reviewID) { await load() }
        .task(id: running && scenePhase == .active) {
            guard running, scenePhase == .active else { return }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(4))
                    if !sending { try await updateStatus() }
                } catch is CancellationError {
                    return
                } catch {
                    self.error = error.localizedDescription
                    return
                }
            }
        }
    }

    private func findingRow(_ finding: LibraryRecommendations.Review.Finding) -> some View {
        let decision = status?.items.first { $0.id == finding.id }
        let checked = selected.contains(finding.id)
        let title = Text((try? AttributedString(markdown: finding.title, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                         ?? AttributedString(finding.title))
        let lead = "**" + finding.title + "**"
        let detail = finding.body.hasPrefix(lead) ? String(finding.body.dropFirst(lead.count)).trimmingCharacters(in: .whitespacesAndNewlines) : finding.body
        return VStack(alignment: .leading, spacing: 5) {
            if canManage && decision == nil {
                Button {
                    if checked { selected.remove(finding.id) }
                    else { selected.insert(finding.id) }
                } label: {
                    Label {
                        title.fontWeight(.semibold).multilineTextAlignment(.leading)
                    } icon: {
                        Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .disabled(sending || receipt != nil)
                .accessibilityAddTraits(checked ? .isSelected : [])
                .accessibilityIdentifier("garden-finding-\(finding.id)")
            } else {
                title.fontWeight(.semibold)
            }
            if let decision {
                Text(decision.task == nil ? "Kept as is" : "Assigned").foregroundStyle(palette.quiet)
            }
            if !detail.isEmpty && detail != finding.title {
                LibraryText(source: detail, palette: palette)
                    .foregroundStyle(palette.quiet)
            }
            if canManage, let decision, decision.task == nil {
                Button("Reopen finding", systemImage: "arrow.uturn.backward") {
                    Task { await keep([finding.id], restore: true) }
                }
                .foregroundStyle(palette.accent)
                .frame(minHeight: 44, alignment: .leading)
                .disabled(sending || receipt != nil)
                .accessibilityIdentifier("garden-restore-\(finding.id)")
            }
        }
        .padding(10)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private var assignControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Text("\(selected.count) selected").fontWeight(.semibold)
                Spacer(minLength: 0)
                Button("Keep as is") { Task { await keep(selected.sorted()) } }
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .disabled(sending || receipt != nil)
                    .accessibilityIdentifier("garden-keep")
                if !agents.isEmpty {
                    Button(showsAssignment ? "Close" : "Assign") { showsAssignment.toggle() }
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                        .disabled(sending || receipt != nil)
                        .accessibilityIdentifier("garden-open-assignment")
                }
            }
            if showsAssignment && !agents.isEmpty {
                Menu {
                    ForEach(agents) { agent in Button(agent.name) { agentID = agent.id } }
                } label: {
                    Label(agents.first(where: { $0.id == agentID })?.name ?? "Choose an agent", systemImage: "chevron.down")
                        .frame(minHeight: 44)
                }
                .foregroundStyle(palette.accent)
                .disabled(sending)
                .accessibilityIdentifier("garden-assignee")
                TextField("Instructions for the agent (optional)", text: $instruction, axis: .vertical)
                    .lineLimit(2...5)
                    .padding(9)
                    .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                    .disabled(sending)
                if instruction.utf16.count > 2000 {
                    Text("Keep instructions to 2,000 characters.").foregroundStyle(palette.quiet)
                }
                Button {
                    Task { await assign() }
                } label: {
                    Label("Assign updates", systemImage: "arrow.up.right")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.ink, in: Capsule())
                        .foregroundStyle(palette.canvas)
                }
                .disabled(agentID == nil || sending || receipt != nil || instruction.utf16.count > 2000)
                .accessibilityIdentifier("garden-assign")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface)
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    @ViewBuilder
    private func sources(_ sources: [LibrarianExchange.Source]) -> some View {
        let paths = Array(Set(sources.flatMap(\.paths))).sorted()
        if !paths.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("Sources").fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                ForEach(paths, id: \.self) { path in
                    Button { openDocument(path) } label: {
                        Label(path, systemImage: "doc.text")
                            .frame(minHeight: 44, alignment: .leading)
                            .multilineTextAlignment(.leading)
                    }
                    .foregroundStyle(palette.accent)
                }
            }
        }
    }

    private var assignments: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let runs = status?.runs, !runs.isEmpty {
                Text("Assignments").fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                ForEach(runs) { run in
                    Button {
                        openChat(run.thread)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Label("Open \(run.agent) chat", systemImage: "arrow.up.right")
                                .foregroundStyle(palette.accent)
                            Text(run.state.replacingOccurrences(of: "_", with: " ").capitalized)
                            if !run.indexState.isEmpty {
                                Text("Library index: \(run.indexState)")
                            }
                        }
                        .frame(minHeight: 44, alignment: .leading)
                    }
                    .disabled(!run.accessible)
                }
            }
            if receipt != nil { WolfpackLoadingLine("Update assigned. Loading status…", palette: palette) }
        }
    }

    private func load() async {
        do {
            let result = try await client.libraryRecommendations(pack: pack, review: reviewID)
            guard !Task.isCancelled, !sending else { return }
            data = result
            apply(result.status)
            error = result.review == nil ? "This answer is unavailable in the current homebase." : nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func updateStatus() async throws {
        let result = try await client.libraryRecommendationStatus(pack: pack, review: reviewID)
        guard !Task.isCancelled else { return }
        apply(result)
    }

    private func apply(_ result: LibraryRecommendations.Status) {
        status = result
        selected.subtract(result.items.map(\.id))
        if selected.isEmpty { showsAssignment = false }
        if result.runs.contains(where: { $0.task == receipt }) { receipt = nil }
    }

    private func assign() async {
        guard canManage, !sending, receipt == nil, let home = data?.home, let agentID,
              agents.contains(where: { $0.id == agentID }), !selected.isEmpty, instruction.utf16.count <= 2000 else { return }
        let items = selected.sorted()
        let note = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        if assignment?.items != items || assignment?.agent != agentID || assignment?.instruction != note {
            assignment = .init(items: items, agent: agentID, instruction: note)
        }
        guard let assignment else { return }
        sending = true
        error = nil
        defer { sending = false }
        do {
            receipt = try await client.assignLibraryRecommendations(pack: pack, home: home, review: reviewID,
                                                                    items: items, member: agentID, request: assignment.request,
                                                                    instruction: assignment.instruction)
            selected.removeAll()
            instruction = ""
            try await updateStatus()
        } catch {
            self.error = error.localizedDescription
            try? await updateStatus()
        }
    }

    private func keep(_ items: [Int], restore: Bool = false) async {
        guard canManage, !sending, receipt == nil, let home = data?.home, !items.isEmpty else { return }
        sending = true
        error = nil
        defer { sending = false }
        do {
            try await client.keepLibraryRecommendations(pack: pack, home: home, review: reviewID, items: items, restore: restore)
            try await updateStatus()
        } catch {
            self.error = error.localizedDescription
            try? await updateStatus()
        }
    }
}
