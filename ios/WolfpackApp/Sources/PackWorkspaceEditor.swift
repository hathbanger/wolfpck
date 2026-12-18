import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackWorkspaceEditor: View {
    private enum Browse: String, Identifiable {
        case folder, markdown
        var id: String { rawValue }
        var title: String { self == .folder ? "Choose homebase" : "Choose Markdown file" }
    }
    private struct PreviewRequest: Equatable {
        let homebase: String
        let file: String
        let attempt: Int
    }

    let palette: WolfpackPalette
    let close: () -> Void
    let folders: (String?, Bool) async throws -> PackWorkspaceFolder
    let needsApproval: (String) async throws -> Bool
    let reapprove: (String) async throws -> Void
    let preview: (PackWorkspace) async throws -> PackWorkspacePreview
    let save: (PackWorkspaceSettings, PackWorkspaceSettings) async throws -> PackWorkspaceReceipt

    @State private var baseline: PackWorkspaceSettings
    @State private var draft: PackWorkspaceSettings
    @State private var browse: Browse?
    @State private var previewResult: PackWorkspacePreview?
    @State private var previewError: String?
    @State private var previewAttempt = 0
    @State private var problem: String?
    @State private var conflicts: [PackWorkspaceSettings.Field] = []
    @State private var saving = false
    @State private var saved = false
    @State private var confirmsDiscard = false

    init(settings: PackWorkspaceSettings, palette: WolfpackPalette, close: @escaping () -> Void,
         folders: @escaping (String?, Bool) async throws -> PackWorkspaceFolder,
         needsApproval: @escaping (String) async throws -> Bool,
         reapprove: @escaping (String) async throws -> Void,
         preview: @escaping (PackWorkspace) async throws -> PackWorkspacePreview,
         save: @escaping (PackWorkspaceSettings, PackWorkspaceSettings) async throws -> PackWorkspaceReceipt) {
        _baseline = State(initialValue: settings)
        _draft = State(initialValue: settings)
        self.palette = palette
        self.close = close
        self.folders = folders
        self.needsApproval = needsApproval
        self.reapprove = reapprove
        self.preview = preview
        self.save = save
    }

    private var prepared: PackWorkspaceSettings {
        var value = draft
        value.name = value.name.trimmingCharacters(in: .whitespacesAndNewlines)
        value.workspace.instructions = value.workspace.instructions.prepared
        return value
    }

    private var dirty: Bool { prepared != baseline }
    private var canSave: Bool {
        guard dirty, !saving, conflicts.isEmpty, !prepared.name.isEmpty, prepared.name.utf16.count <= 80 else { return false }
        let workspace = prepared.workspace
        switch workspace.instructionMode {
        case .none: return true
        case .inline:
            return !workspace.instructionText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                workspace.instructionText.utf8.count <= 16384
        case .file: return !workspace.instructionFile.isEmpty && workspace.instructionFile.utf16.count <= 4096
        }
    }

    private var previewRequest: PreviewRequest? {
        let workspace = prepared.workspace
        guard workspace.instructionMode == .file, !workspace.instructionFile.isEmpty else { return nil }
        return .init(homebase: workspace.homebase, file: workspace.instructionFile, attempt: previewAttempt)
    }

    var body: some View {
        Group {
            if let browse {
                PackWorkspaceBrowser(title: browse.title, markdown: browse == .markdown, palette: palette,
                                     load: folders, choose: { value in
                    switch browse {
                    case .folder: draft.workspace.homebase = value
                    case .markdown: draft.workspace.instructionFile = value
                    }
                    self.browse = nil
                }, back: { self.browse = nil })
                .id(browse)
            } else {
                VStack(spacing: 0) {
                    header
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            if confirmsDiscard { discardPrompt }
                            if let problem { caption(problem).foregroundStyle(palette.accent) }
                            ForEach(conflicts, id: \.self) { conflict in conflictCard(conflict) }
                            group("Pack name") {
                                field("Pack name", text: $draft.name, placeholder: "Your Pack")
                            }
                            group("Homebase") { homebase }
                            group("Shared instructions") { instructions }
                        }
                        .frame(maxWidth: 520, alignment: .leading)
                        .padding(18)
                        .frame(maxWidth: .infinity)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .disabled(saving)
                }
                .task(id: previewRequest) { await loadPreview() }
            }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .accessibilityAction(.escape) { if browse != nil { browse = nil } else { requestClose() } }
        .onChange(of: prepared) { _, _ in
            confirmsDiscard = false
            if dirty { saved = false }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Button("Close workspace", systemImage: "xmark", action: requestClose)
                .labelStyle(.iconOnly).buttonStyle(.plain)
                .frame(width: 44, height: 44).contentShape(Rectangle()).disabled(saving)
                .foregroundStyle(palette.quiet)
            VStack(alignment: .leading, spacing: 2) {
                Text("Pack workspace")
                    .font(WolfpackType.font(19, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                caption(baseline.name).lineLimit(1)
            }
            Spacer(minLength: 4)
            if saving {
                WolfpackLoadingLine("Saving…", palette: palette)
            } else if saved && !dirty {
                Label("Saved", systemImage: "checkmark")
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .accessibilityIdentifier("pack-workspace-saved")
            } else {
                Button("Save changes", action: submit)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .foregroundStyle(canSave ? palette.canvas : palette.quiet)
                    .background(canSave ? palette.accent : palette.canvas, in: Capsule())
                    .buttonStyle(.plain).disabled(!canSave)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private var homebase: some View {
        VStack(alignment: .leading, spacing: 8) {
            let folder = draft.workspace.homebase
            if !folder.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    if draft.workspace.location == "server", folder == baseline.workspace.homebase,
                       let repository = draft.workspace.repository, !repository.isEmpty {
                        Text(repository.replacingOccurrences(of: "https://github.com/", with: ""))
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    }
                    Text(folder)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                        .accessibilityIdentifier("pack-workspace-homebase")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                if folder == baseline.workspace.homebase {
                    PackHomebaseApproval(palette: palette, check: { try await needsApproval(folder) },
                                         approve: { try await reapprove(folder) })
                        .id(folder)
                }
            } else {
                caption("Choose a project folder for agents and the Library.")
            }
            HStack(spacing: 14) {
                link(folder.isEmpty ? "Choose homebase" : "Change folder", symbol: "folder") { browse = .folder }
                if !folder.isEmpty {
                    link("Clear", symbol: "xmark") { draft.workspace.homebase = "" }
                }
            }
        }
    }

    private var instructions: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 5) {
                ForEach(PackWorkspace.InstructionMode.allCases) { mode in
                    Button(mode.title) { draft.workspace.instructionMode = mode }
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(draft.workspace.instructionMode == mode ? palette.accent.opacity(0.18) : palette.surface,
                                    in: RoundedRectangle(cornerRadius: 10))
                        .contentShape(Rectangle())
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(draft.workspace.instructionMode == mode ? .isSelected : [])
                }
            }
            switch draft.workspace.instructionMode {
            case .none:
                caption("Shared instructions guide every agent in this Pack.")
            case .inline:
                TextField("Pack instructions", text: $draft.workspace.instructionText,
                          prompt: Text("What should every agent know?").foregroundStyle(palette.quiet), axis: .vertical)
                    .font(WolfpackType.font(15, relativeTo: .body)).lineLimit(4...10)
                    .padding(12)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                    .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
                    .accessibilityLabel("Pack instructions")
            case .file:
                field("Markdown path", text: $draft.workspace.instructionFile, placeholder: "AGENTS.md", code: true)
                link("Browse Markdown files", symbol: "doc") { browse = .markdown }
                if let previewError {
                    caption(previewError).foregroundStyle(palette.accent)
                    link("Check again", symbol: "arrow.clockwise") { previewAttempt += 1 }
                } else if let previewResult, !previewResult.preview.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        caption("File preview")
                        Text(previewResult.preview)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .textSelection(.enabled)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                } else if previewRequest != nil && previewResult == nil {
                    WolfpackLoadingLine("Checking file…", palette: palette)
                }
            }
        }
    }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(WolfpackType.font(15, relativeTo: .subheadline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func field(_ title: String, text: Binding<String>, placeholder: String, code: Bool = false) -> some View {
        TextField(title, text: text, prompt: Text(placeholder).foregroundStyle(palette.quiet))
            .font(code ? .system(.footnote, design: .monospaced) : WolfpackType.font(16, relativeTo: .body))
            .autocorrectionDisabled(code)
            .textInputAutocapitalization(code ? .never : .words)
            .padding(.horizontal, 12).frame(minHeight: 46)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
            .accessibilityLabel(title)
    }

    private func caption(_ title: String) -> some View {
        Text(title).font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func link(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(minHeight: 44)
        }
        .buttonStyle(.plain).foregroundStyle(palette.accent)
    }

    private var discardPrompt: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("Discard your changes?").fontWeight(.semibold)
            HStack(spacing: 16) {
                link("Keep editing", symbol: "pencil") { confirmsDiscard = false }
                link("Discard", symbol: "xmark", action: close)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
    }

    private func conflictCard(_ field: PackWorkspaceSettings.Field) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(field.title + " changed on another device.")
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            caption("Saved value")
            Text(field.value(in: baseline))
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .lineLimit(7)
                .textSelection(.enabled)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { conflictActions(field) }
                VStack(alignment: .leading, spacing: 4) { conflictActions(field) }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
        .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
    }

    @ViewBuilder private func conflictActions(_ field: PackWorkspaceSettings.Field) -> some View {
        link("Use saved value", symbol: "arrow.down") {
            draft = draft.replacing(field, with: baseline)
            conflicts.removeAll { $0 == field }
        }
        link("Keep my edit", symbol: "pencil") {
            conflicts.removeAll { $0 == field }
        }
    }

    private func loadPreview() async {
        previewResult = nil
        previewError = nil
        guard previewRequest != nil else { return }
        let workspace = prepared.workspace
        do {
            try await Task.sleep(for: .milliseconds(220))
            let result = try await preview(workspace)
            guard !Task.isCancelled else { return }
            previewResult = result
        } catch {
            guard !Task.isCancelled else { return }
            previewError = error.localizedDescription
        }
    }

    private func requestClose() {
        guard !saving else { return }
        if dirty { confirmsDiscard = true }
        else { close() }
    }

    private func submit() {
        guard canSave else { return }
        let intended = prepared
        let old = baseline
        saving = true
        problem = nil
        Task {
            defer { saving = false }
            do {
                let receipt = try await save(old, intended)
                if receipt.conflicts.isEmpty {
                    baseline = receipt.settings
                    draft = receipt.settings
                    saved = true
                } else {
                    var merged = receipt.settings
                    for field in [PackWorkspaceSettings.Field.name, .homebase, .instructions]
                    where receipt.conflicts.contains(field) || old.replacing(field, with: intended) != old {
                        merged = merged.replacing(field, with: intended)
                    }
                    baseline = receipt.settings
                    draft = merged
                    conflicts = receipt.conflicts
                }
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

private extension PackWorkspace.InstructionMode {
    var title: String {
        switch self {
        case .none: "None"
        case .inline: "Write"
        case .file: "Link file"
        }
    }
}

private extension PackWorkspaceSettings.Field {
    var title: String {
        switch self {
        case .name: "Pack name"
        case .homebase: "Homebase"
        case .instructions: "Shared instructions"
        }
    }

    func value(in settings: PackWorkspaceSettings) -> String {
        switch self {
        case .name: settings.name
        case .homebase: settings.workspace.homebase.isEmpty ? "No folder" : settings.workspace.homebase
        case .instructions:
            switch settings.workspace.instructionMode {
            case .none: "No instructions"
            case .inline: settings.workspace.instructionText
            case .file: settings.workspace.instructionFile
            }
        }
    }
}
