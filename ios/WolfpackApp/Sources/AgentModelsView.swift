import SwiftUI
import WolfpackKit
import WolfpackUI

enum AgentModelChange {
    case work(AgentModelBinding)
    case cancel(AgentModelBinding)
    case mode(AgentConversationMode)
    case reply(String?)

    func recorded(in settings: AgentModelSettings) -> Bool {
        switch self {
        case .work(let binding): settings.work == binding || settings.pending == binding
        case .cancel: settings.pending == nil
        case .mode(let mode): settings.mode == mode
        case .reply(let model): settings.replyOverride == model
        }
    }
}

struct AgentModelsView: View {
    private enum Page: String, CaseIterable {
        case work = "Work model"
        case conversation = "Conversation"
    }

    private enum Choice: Equatable {
        case automatic, model(String)
    }

    private struct CatalogRequest: Equatable {
        let provider: ModelProvider
        let reload: Int
    }

    let member: WolfpackMember
    let settings: AgentModelSettings
    let palette: WolfpackPalette
    let canEdit: Bool
    let canEditReply: Bool
    let load: (ModelProvider) async throws -> AgentModelCatalog
    let apply: (AgentModelChange) async throws -> Void
    let close: () -> Void

    @State private var page: Page = .work
    @State private var provider: ModelProvider
    @State private var choosingProvider = false
    @State private var catalog: AgentModelCatalog?
    @State private var catalogIssue: String?
    @State private var loaded: CatalogRequest?
    @State private var reload = 0
    @State private var query = ""
    @State private var choice: Choice?
    @State private var effort = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var searching: Bool

    init(member: WolfpackMember, settings: AgentModelSettings, palette: WolfpackPalette,
         canEdit: Bool, canEditReply: Bool, load: @escaping (ModelProvider) async throws -> AgentModelCatalog,
         apply: @escaping (AgentModelChange) async throws -> Void, close: @escaping () -> Void) {
        self.member = member
        self.settings = settings
        self.palette = palette
        self.canEdit = canEdit
        self.canEditReply = canEditReply
        self.load = load
        self.apply = apply
        self.close = close
        _provider = State(initialValue: settings.work.provider)
        _effort = State(initialValue: settings.work.effort ?? "")
    }

    private var request: CatalogRequest { .init(provider: page == .work ? provider : settings.work.provider, reload: reload) }
    private var needsCredential: Bool { request.provider.usesProviderKey && !settings.authorized.contains(request.provider) }
    private var editingCatalog: Bool { page == .work ? canEdit : canEditReply && settings.mode != .execute }
    private var loadingRequest: CatalogRequest? { editingCatalog && !(page == .work && needsCredential) ? request : nil }
    private var proposedChange: AgentModelChange? {
        guard editingCatalog, let choice, !saving else { return nil }
        switch choice {
        case .automatic:
            return page == .conversation && settings.replyOverride != nil ? .reply(nil) : nil
        case .model(let id):
            guard loaded == request, let option = catalog?.models.first(where: { $0.id == id }) else { return nil }
            if page == .conversation { return settings.replyOverride == id ? nil : .reply(id) }
            let binding = AgentModelBinding(provider: provider, model: id, effort: option.efforts?.contains(effort) == true ? effort : nil)
            return needsCredential || settings.work == binding || settings.pending == binding ? nil : .work(binding)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            tabs
            if let error {
                Text(error)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.accent)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.top, 8)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if page == .work {
                        modelSummary("Current", settings.work.model, detail: settings.work.provider.label)
                        if let pending = settings.pending { queued(pending) }
                        if canEdit { providerChoices }
                    } else {
                        conversationMode
                        if settings.mode != .execute {
                            modelSummary("Reply model", settings.replyOverride ?? settings.packDefault ?? "Automatic",
                                         detail: settings.replyOverride == nil && settings.packDefault != nil
                                            ? "Pack default" : settings.work.provider.label)
                        }
                        if let last = settings.lastReply {
                            modelSummary("Last reply", last.model, detail: last.provider.label)
                        }
                    }
                    if editingCatalog && !choosingProvider { modelCatalog }
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .scrollDismissesKeyboard(.interactively)
            if editingCatalog && !choosingProvider && !(page == .work && needsCredential) {
                footer
            }
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .accessibilityAction(.escape) { if !saving { close() } }
        .task(id: loadingRequest) {
            guard let target = loadingRequest, loaded != target else { return }
            catalogIssue = nil
            do {
                let result = try await load(target.provider)
                guard !Task.isCancelled else { return }
                catalog = result
                catalogIssue = result.issue
            } catch {
                guard !Task.isCancelled else { return }
                catalog = nil
                catalogIssue = error.localizedDescription
            }
            loaded = target
        }
        .onChange(of: settings.work.provider) { _, _ in
            if page == .conversation { choice = nil; query = "" }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Button("Close models", systemImage: "xmark", action: close)
                .labelStyle(.iconOnly).buttonStyle(.plain)
                .frame(width: 44, height: 44).contentShape(Rectangle())
                .foregroundStyle(palette.quiet).disabled(saving)
            WolfpackFace(color: member.color, glasses: member.glasses)
                .frame(width: 32, height: 32).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Models").font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(member.name).font(WolfpackType.font(13, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
            }
            Spacer(minLength: 0)
            if saving { WolfpackLoadingLine("Saving…", palette: palette) }
        }
        .padding(.horizontal, 8).padding(.vertical, 7)
        .background(palette.surface)
    }

    private var tabs: some View {
        HStack(spacing: 6) {
            ForEach(Page.allCases, id: \.self) { item in
                Button {
                    searching = false
                    page = item
                    choosingProvider = false
                    choice = nil
                    query = ""
                    error = nil
                } label: {
                    Text(item.rawValue)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(page == item ? palette.surface : .clear, in: RoundedRectangle(cornerRadius: 10))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(saving)
                .accessibilityAddTraits(page == item ? .isSelected : [])
            }
        }
        .padding(8)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func modelSummary(_ title: String, _ model: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                .foregroundStyle(palette.quiet)
            Text(model).font(WolfpackType.font(17, relativeTo: .body, weight: .semibold))
            Text(detail).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
    }

    private func queued(_ pending: AgentModelBinding) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            modelSummary("Queued switch", pending.model, detail: "Applies after the current run")
            if canEdit {
                Button("Cancel switch") { save(.cancel(pending)) }
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .buttonStyle(.plain).foregroundStyle(palette.accent)
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .disabled(saving)
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
        .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private var providerChoices: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                searching = false
                choosingProvider.toggle()
            } label: {
                HStack {
                    Label(provider.label, systemImage: provider.icon)
                    Spacer(minLength: 4)
                    Image(systemName: choosingProvider ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                }
                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                .padding(.horizontal, 11)
                .frame(minHeight: 44)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(saving)
            .accessibilityLabel("Choose model provider")
            .accessibilityValue(provider.label)
            if choosingProvider {
                ForEach(ModelProvider.allCases) { option in
                    row(option.label, detail: option.iconDetail, selected: provider == option) {
                        provider = option
                        choosingProvider = false
                        choice = nil
                        query = ""
                        error = nil
                    }
                }
            }
        }
    }

    private var conversationMode: some View {
        VStack(alignment: .leading, spacing: 5) {
            if canEdit {
                ForEach(AgentConversationMode.allCases) { mode in
                    row(mode.label, detail: mode.detail, selected: mode == settings.mode) {
                        if mode != settings.mode { save(.mode(mode)) }
                    }
                }
            } else {
                modelSummary("Conversation tools", settings.mode.label, detail: settings.mode.detail)
            }
        }
    }

    @ViewBuilder private var modelCatalog: some View {
        if page == .work && needsCredential {
            Text("Connect \(provider.label) from Wolfpack on your Mac to use it here.")
                .font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
        } else {
            if page == .conversation {
                row("Automatic", detail: settings.packDefault.map { "Use Pack default: " + $0 },
                    selected: choice == .automatic || (choice == nil && settings.replyOverride == nil)) {
                    choice = .automatic
                }
            }
            if loaded != request {
                WolfpackLoadingLine("Loading models…", palette: palette)
            } else if let catalogIssue {
                Text(catalogIssue).font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
                Button("Reload models", systemImage: "arrow.clockwise") { reload += 1 }
                    .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
            } else if let models = catalog?.models {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
                    TextField("Find a model", text: $query)
                        .autocorrectionDisabled().textInputAutocapitalization(.never).focused($searching)
                    Button("Reload models", systemImage: "arrow.clockwise") { reload += 1 }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(palette.quiet)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .font(WolfpackType.font(14, relativeTo: .body))
                .padding(.leading, 10).frame(minHeight: 44)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
                let visible = models.filter {
                    term.isEmpty || $0.name.localizedCaseInsensitiveContains(term) || $0.id.localizedCaseInsensitiveContains(term)
                }
                if visible.isEmpty {
                    Text(term.isEmpty ? "No models are available." : "No matching models.")
                        .font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
                }
                let active = page == .work
                    ? (provider == settings.work.provider ? settings.work.model : nil)
                    : settings.replyOverride
                ForEach(visible) { option in
                    let detail = provider == .claudeCode || provider == .antigravity || option.name == option.id ? option.detail : option.id
                    row(option.name, detail: detail,
                        selected: choice == .model(option.id) || (choice == nil && active == option.id)) {
                        searching = false
                        choice = .model(option.id)
                        effort = provider == settings.work.provider && option.id == settings.work.model ? settings.work.effort ?? "" : ""
                        error = nil
                    }
                    .accessibilityIdentifier("model-option-" + option.id)
                }
                if page == .work, case .model(let id) = choice,
                   let levels = models.first(where: { $0.id == id })?.efforts, !levels.isEmpty {
                    Picker("Reasoning effort", selection: $effort) {
                        Text("Provider default").tag("")
                        ForEach(levels, id: \.self) { level in
                            Text(level == "xhigh" ? "Extra high" : level.capitalized).tag(level)
                        }
                    }
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("model-reasoning-effort")
                }
            }
        }
    }

    private func row(_ title: String, detail: String?, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    if let detail, !detail.isEmpty {
                        Text(detail).font(WolfpackType.font(12, relativeTo: .caption)).foregroundStyle(palette.quiet)
                    }
                }
                Spacer(minLength: 0)
                if selected { Image(systemName: "checkmark").foregroundStyle(palette.accent).accessibilityHidden(true) }
            }
            .padding(.horizontal, 11).padding(.vertical, 7).frame(minHeight: 44)
            .background(selected ? palette.accent.opacity(0.13) : palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(saving)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var footer: some View {
        Button(page == .work ? "Use for work" : "Save reply model") {
            if let proposedChange { save(proposedChange) }
        }
        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
        .buttonStyle(.plain)
        .foregroundStyle(palette.canvas)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(palette.accent.opacity(proposedChange == nil ? 0.35 : 1), in: Capsule())
        .disabled(proposedChange == nil)
        .padding(12)
        .background(palette.canvas)
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func save(_ change: AgentModelChange) {
        guard !saving else { return }
        saving = true
        searching = false
        error = nil
        Task {
            defer { saving = false }
            do {
                try await apply(change)
                choice = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

extension ModelProvider {
    var label: String {
        switch self {
        case .codexAccount: "Codex account"
        case .ollama: "Ollama"
        case .codexLocal: "Codex"
        case .claudeCode: "Claude Code"
        case .antigravity: "Gemini (Antigravity)"
        case .openAI: "OpenAI"
        case .anthropic: "Anthropic"
        case .openRouter: "OpenRouter"
        case .vercelTokenPass: "Vercel Token Pass"
        }
    }

    var icon: String {
        switch self {
        case .codexAccount, .codexLocal, .claudeCode, .antigravity: "terminal"
        case .ollama: "internaldrive"
        case .openAI, .anthropic, .openRouter, .vercelTokenPass: "cloud"
        }
    }

    var iconDetail: String {
        switch self {
        case .codexAccount: "Signed-in account"
        case .claudeCode: "Host Claude sign-in"
        case .antigravity: "Host Antigravity sign-in · text tasks"
        case .ollama, .codexLocal: "On the Wolfpack host"
        case .openAI, .anthropic, .openRouter, .vercelTokenPass: "Provider credential"
        }
    }
}

private extension AgentConversationMode {
    var label: String {
        switch self {
        case .fast: "Fast chat"
        case .inspect: "Fast chat with inspection"
        case .execute: "Execution first"
        }
    }

    var detail: String {
        switch self {
        case .fast: "Answer in chat and hand off longer work."
        case .inspect: "Check local commands and the indexed homebase when allowed."
        case .execute: "Send messages directly to the tool-enabled worker."
        }
    }
}
