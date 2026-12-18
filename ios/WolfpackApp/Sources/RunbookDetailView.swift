import SwiftUI
import WolfpackKit
import WolfpackUI

struct RunbookDetailView: View {
    let pack: String
    let path: String
    let client: WolfpackClient
    let palette: WolfpackPalette
    let canRun: Bool
    let signedOut: () async -> Void
    let back: () -> Void
    let openSource: () -> Void
    let openChat: (String) -> Void
    let reloadShelf: () async -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var plan: PackRunbooks.Plan?
    @State private var runs: [PackRunbooks.Run] = []
    @State private var member: String?
    @State private var values: [String: String] = [:]
    @State private var pendingRequest: Request?
    @State private var receipt: String?
    @State private var working = false
    @State private var showSchema = false
    @State private var showRetire = false
    @State private var error: String?
    @State private var runError: String?
    @State private var upkeepError: String?
    @State private var progressError: String?
    @FocusState private var focusedInput: String?

    private struct Request {
        let revision: String
        let member: String
        let inputs: [String: String]
        let id = UUID().uuidString
    }

    private var activeRun: PackRunbooks.Run? { runs.first(where: \.ongoing) }
    private var tracking: Bool { receipt != nil || activeRun != nil }
    private var recent: PackRunbooks.Run? { runs.first }
    private var agent: PackRunbooks.Agent? { plan?.agents.first { $0.id == member } }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button("Back to Runbooks", systemImage: "chevron.left", action: back)
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                Text(plan?.title ?? "Runbook")
                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if plan != nil {
                    Button("Open runbook source", systemImage: "doc.text", action: openSource)
                        .labelStyle(.iconOnly)
                        .foregroundStyle(palette.accent)
                        .frame(width: 44, height: 44)
                }
            }
            .padding(.horizontal, 8)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let plan {
                        overview(plan)
                        if let recent { progress(recent) }
                        if let progressError {
                            Text(progressError).font(.footnote).foregroundStyle(palette.quiet)
                        }
                        steps(plan)
                        if canRun && plan.health.state != .retired { runForm(plan) }
                        inputSchema(plan)
                        if !runs.isEmpty { history }
                    } else if error == nil {
                        WolfpackLoadingLine("Opening checklist", palette: palette)
                    }
                    if let error {
                        Text(error).foregroundStyle(palette.quiet)
                        Button("Reload checklist") { Task { await load() } }
                            .foregroundStyle(palette.accent).frame(minHeight: 44)
                    }
                }
                .padding(16)
                .frame(maxWidth: 560, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier("runbook-detail-scroll")
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .toolbar(.hidden, for: .navigationBar)
        .buttonStyle(.plain)
        .accessibilityAction(.escape, back)
        .task(id: path) { await load() }
        .task(id: tracking && scenePhase == .active) {
            guard tracking, scenePhase == .active else { return }
            await followRun()
        }
        .modifier(WolfpackPanel(isPresented: $showSchema, palette: palette, edge: .trailing, maxWidth: 490, inset: 12) {
            if let plan {
                RunbookSchemaView(inputs: plan.inputs, title: plan.title, palette: palette,
                                  close: { showSchema = false }) { inputs in
                    try await save(plan, inputs: inputs)
                    showSchema = false
                }
            }
        })
        .confirmationDialog("Retire this runbook?", isPresented: $showRetire, titleVisibility: .visible) {
            Button("Retire", role: .destructive) { changeStatus("retired") }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This updates the Markdown file. You can restore it from Retired and broken.")
        }
    }

    private func overview(_ plan: PackRunbooks.Plan) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            RunbookHealthLabel(state: plan.health.state, palette: palette)
            Text(plan.path)
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
            if !plan.summary.isEmpty { Text(plan.summary) }
            ForEach(Array(plan.health.proofs.enumerated()), id: \.offset) { _, proof in
                LibraryText(source: proof, palette: palette).foregroundStyle(palette.quiet)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func progress(_ run: PackRunbooks.Run) -> some View {
        Button {
            openChat(run.thread)
        } label: {
            VStack(alignment: .leading, spacing: 9) {
                HStack {
                    if run.ongoing { WolfpackLoadingDots(palette: palette) }
                    Text(RunbookStatus.title(run.state)).fontWeight(.semibold)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.up.right").accessibilityHidden(true)
                }
                Text("\(run.agent) · \(run.finishedSteps) of \(run.steps.count) steps done")
                    .foregroundStyle(palette.quiet)
                ProgressView(value: Double(run.finishedSteps), total: Double(max(1, run.steps.count)))
                    .tint(palette.accent)
                    .accessibilityHidden(true)
            }
            .padding(12)
            .contentShape(Rectangle())
        }
        .modifier(RunbookSurface(palette: palette))
        .accessibilityLabel(run.agent + " · " + RunbookStatus.title(run.state))
        .accessibilityValue("\(run.finishedSteps) of \(run.steps.count) steps done")
        .accessibilityHint("Opens the agent’s chat")
        .accessibilityIdentifier("runbook-latest")
    }

    private func steps(_ plan: PackRunbooks.Plan) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            heading("Checklist")
            if plan.steps.isEmpty { Text("This document has no runnable steps.").foregroundStyle(palette.quiet) }
            ForEach(Array(plan.steps.enumerated()), id: \.offset) { index, step in
                let result = recent.flatMap {
                    $0.revision == plan.revision && $0.steps.indices.contains(index) ? $0.steps[index] : nil
                }
                HStack(alignment: .top, spacing: 9) {
                    Text((index + 1).formatted()).font(.caption.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(palette.accent)
                        .frame(minWidth: 22)
                        .padding(.vertical, 4)
                        .background(palette.accent.opacity(0.12), in: Capsule())
                    VStack(alignment: .leading, spacing: 4) {
                        LibraryText(source: step, palette: palette)
                        if let result, result.status != "pending" {
                            Label(RunbookStatus.title(result.status), systemImage: result.status == "done" ? "checkmark" : "arrow.turn.down.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(palette.accent)
                            if !result.detail.isEmpty {
                                LibraryText(source: result.detail, palette: palette).foregroundStyle(palette.quiet)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(10)
                .modifier(RunbookSurface(palette: palette))
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(index + 1). " + step)
                .accessibilityValue(stepEvidence(result))
                .accessibilityIdentifier("runbook-step-\(index + 1)")
            }
        }
    }

    private func stepEvidence(_ result: PackRunbooks.Run.Step?) -> String {
        guard let result, result.status != "pending" else { return "" }
        return [RunbookStatus.title(result.status), result.detail].filter { !$0.isEmpty }.joined(separator: ". ")
    }

    private func runForm(_ plan: PackRunbooks.Plan) -> some View {
        let missing = plan.inputs.contains { input in
            input.required && value(for: input).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return VStack(alignment: .leading, spacing: 10) {
            heading("Run checklist")
            ForEach(plan.inputs) { input in
                inputField(input)
            }
            if plan.agents.isEmpty {
                Text("Add an agent to run this checklist.").foregroundStyle(palette.quiet)
            } else {
                Menu {
                    ForEach(plan.agents) { candidate in
                        Button(candidate.name) { member = candidate.id }
                    }
                } label: {
                    Label(agent?.name ?? "Choose an agent", systemImage: "chevron.down")
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("runbook-assignee")
            }
            if let runError {
                Text(runError).foregroundStyle(palette.quiet)
                    .accessibilityIdentifier("runbook-run-error")
            }
            Button {
                focusedInput = nil
                Task { await start(plan) }
            } label: {
                Label(receipt != nil ? "Run accepted" : activeRun != nil ? "Run in progress" :
                        working ? "Starting…" : agent.map { "Run with " + $0.name } ?? "Run checklist",
                      systemImage: tracking ? "clock" : "play.fill")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(palette.ink, in: Capsule())
                    .foregroundStyle(palette.canvas)
            }
            .disabled(working || tracking || plan.steps.isEmpty || missing || agent == nil)
            .opacity(working || tracking || plan.steps.isEmpty || missing || agent == nil ? 0.62 : 1)
            .accessibilityIdentifier("runbook-start")
        }
        .padding(12)
        .modifier(RunbookSurface(palette: palette))
    }

    private func value(for input: PackRunbooks.Input) -> String {
        values[input.name] ?? input.defaultText ?? ""
    }

    private func inputField(_ input: PackRunbooks.Input) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            let name = input.name.replacingOccurrences(of: "_", with: " ").capitalized
            Text(name + (input.required ? "" : " · Optional")).fontWeight(.semibold)
            if !input.description.isEmpty {
                Text(input.description).font(.footnote).foregroundStyle(palette.quiet)
            }
            switch input.type {
            case .boolean:
                choices(["true", "false"], for: input)
            case .choice:
                choices(input.options ?? [], for: input)
            default:
                TextField(input.example ?? (input.required ? "Required" : "Optional"), text: Binding(
                    get: { value(for: input) }, set: { values[input.name] = $0 }
                ))
                .focused($focusedInput, equals: input.name)
                .textInputAutocapitalization(input.type == .text ? .sentences : .never)
                .autocorrectionDisabled(input.type != .text)
                .keyboardType(input.type == .url ? .URL : .default)
                .submitLabel(.done)
                .onSubmit { focusedInput = nil }
                .accessibilityLabel(name)
                .accessibilityIdentifier("runbook-input-" + input.name)
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
            }
        }
        .disabled(working || tracking)
    }

    private func choices(_ choices: [String], for input: PackRunbooks.Input) -> some View {
        Menu {
            if !input.required && input.defaultText == nil && !value(for: input).isEmpty {
                Button("Clear selection") { values[input.name] = "" }
            }
            ForEach(choices, id: \.self) { value in Button(value) { values[input.name] = value } }
        } label: {
            Label(value(for: input).isEmpty ? "Choose" : value(for: input), systemImage: "chevron.down")
                .foregroundStyle(palette.accent)
                .frame(minHeight: 44)
        }
        .accessibilityLabel(input.name.replacingOccurrences(of: "_", with: " ").capitalized)
        .accessibilityValue(value(for: input))
        .accessibilityIdentifier("runbook-input-" + input.name)
    }

    private func inputSchema(_ plan: PackRunbooks.Plan) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            heading("Input schema")
            if plan.inputs.isEmpty {
                Text("No inputs").foregroundStyle(palette.quiet)
            }
            ForEach(plan.inputs) { input in
                Text("\(input.name) · \(input.type.rawValue)" + (input.required ? " · Required" : ""))
                    .font(.footnote)
                    .foregroundStyle(palette.quiet)
            }
            if canRun {
                Button(plan.declared ? "Edit schema" : "Review and save schema") { showSchema = true }
                    .frame(minHeight: 44)
                    .foregroundStyle(palette.accent)
                    .disabled(working || tracking)
                    .accessibilityIdentifier("runbook-edit-schema")
                if plan.declared {
                    Button(plan.health.state == .retired ? "Restore runbook" : "Retire runbook") {
                        if plan.health.state == .retired { changeStatus("active") }
                        else { showRetire = true }
                    }
                    .frame(minHeight: 44)
                    .foregroundStyle(palette.accent)
                    .disabled(working || tracking)
                }
            }
            if let upkeepError { Text(upkeepError).foregroundStyle(palette.quiet) }
        }
    }

    private var history: some View {
        VStack(alignment: .leading, spacing: 7) {
            heading("Recent runs")
            ForEach(runs.prefix(4)) { run in
                Button {
                    openChat(run.thread)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Label(run.agent + " · " + RunbookStatus.title(run.state), systemImage: "arrow.up.right")
                            .foregroundStyle(palette.accent)
                        Text(run.date.formatted(date: .abbreviated, time: .shortened) +
                             " · \(run.finishedSteps)/\(run.steps.count) steps done")
                            .font(.footnote).foregroundStyle(palette.quiet)
                    }
                    .frame(minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("runbook-open-run-" + run.task)
            }
        }
    }

    private func heading(_ title: String) -> some View {
        Text(title).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    private func load() async {
        do {
            let latest = try await client.runbookPlan(pack: pack, path: path)
            try Task.checkCancellation()
            apply(latest)
            error = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func apply(_ latest: PackRunbooks.Plan) {
        if let plan, plan.revision != latest.revision {
            values = [:]
            pendingRequest = nil
        }
        if !latest.agents.contains(where: { $0.id == member }) { member = latest.agents.first?.id }
        plan = latest
        updateRuns(latest.runs)
    }

    private func updateRuns(_ history: [PackRunbooks.Run]) {
        runs = history
        if let receipt, history.contains(where: { $0.task == receipt }) { self.receipt = nil }
    }

    private func followRun() async {
        while tracking && !Task.isCancelled {
            do {
                try await Task.sleep(for: .seconds(3))
                let history = try await client.runbookHistory(pack: pack, path: path)
                try Task.checkCancellation()
                updateRuns(history)
                progressError = nil
            } catch is CancellationError {
                return
            } catch WolfpackError.signedOut {
                await signedOut()
                return
            } catch {
                if !Task.isCancelled { progressError = error.localizedDescription }
            }
        }
        if !Task.isCancelled { await reloadShelf() }
    }

    private func start(_ plan: PackRunbooks.Plan) async {
        guard !working, !tracking, let member else { return }
        let inputs = plan.inputs.reduce(into: [String: String]()) { inputs, field in
            let value = value(for: field)
            if !value.isEmpty { inputs[field.name] = value }
        }
        let request = pendingRequest.flatMap {
            $0.member == member && $0.revision == plan.revision && $0.inputs == inputs ? $0 : nil
        } ?? Request(revision: plan.revision, member: member, inputs: inputs)
        pendingRequest = request
        working = true
        runError = nil
        defer { working = false }
        do {
            receipt = try await client.startRunbook(pack: pack, path: path, revision: request.revision,
                                                    member: request.member, request: request.id, inputs: request.inputs)
            pendingRequest = nil
            let history = try await client.runbookHistory(pack: pack, path: path)
            try Task.checkCancellation()
            updateRuns(history)
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            if !Task.isCancelled { runError = error.localizedDescription }
        }
    }

    private func save(_ plan: PackRunbooks.Plan, inputs: [PackRunbooks.Input], status: String? = nil) async throws {
        do {
            let latest = try await client.saveRunbookSchema(pack: pack, path: path, revision: plan.revision,
                                                           inputs: inputs, status: status)
            try Task.checkCancellation()
            apply(latest)
            await reloadShelf()
        } catch WolfpackError.signedOut {
            await signedOut()
            throw WolfpackError.signedOut
        }
    }

    private func changeStatus(_ status: String) {
        guard let plan, !tracking, !working else { return }
        working = true
        upkeepError = nil
        Task {
            defer { working = false }
            do { try await save(plan, inputs: plan.inputs, status: status) }
            catch { if !Task.isCancelled { upkeepError = error.localizedDescription } }
        }
    }
}
