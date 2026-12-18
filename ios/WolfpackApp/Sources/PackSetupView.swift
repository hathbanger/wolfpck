import SwiftUI
import WolfpackKit
import WolfpackUI

enum PackSetupRoute: Equatable, Hashable {
    case pack
    case agent(String)

    var addsAgent: Bool {
        if case .agent = self { return true }
        return false
    }

    var title: String { addsAgent ? "Add an agent" : "Create a Pack" }
}

enum PackSetupInput: Equatable {
    case pack(name: String, repository: String, instructions: String)
    case agent(name: String, instructions: String, binding: AgentModelBinding)
}

struct PackSetupView: View {
    private enum Field: Hashable { case name, repository, instructions, search }

    let route: PackSetupRoute
    let palette: WolfpackPalette
    let load: (ModelProvider) async throws -> AgentModelCatalog
    let submit: (PackSetupInput, String) async throws -> Void
    let close: () -> Void

    @State private var name = ""
    @State private var repository = ""
    @State private var instructions = ""
    @State private var provider = ModelProvider.codexAccount
    @State private var catalog: AgentModelCatalog?
    @State private var catalogError: String?
    @State private var catalogRevision = 0
    @State private var model: String?
    @State private var query = ""
    @State private var showsProject = false
    @State private var saving = false
    @State private var problem: String?
    @State private var uncertain: Submission?
    @FocusState private var focus: Field?

    private struct Submission {
        let input: PackSetupInput
        let request = UUID().uuidString.lowercased()
    }

    private var nameValue: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var instructionValue: String { instructions.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var repositoryValue: String { repository.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var repositoryValid: Bool {
        guard !repositoryValue.isEmpty else { return true }
        guard let url = URLComponents(string: repositoryValue), url.scheme?.lowercased() == "https",
              url.host?.lowercased() == "github.com", url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil else { return false }
        let segments = url.path.split(separator: "/")
        return segments.count == 2 && segments.allSatisfy {
            $0.range(of: #"^[a-zA-Z0-9._-]+$"#, options: .regularExpression) != nil
        }
    }

    private var input: PackSetupInput? {
        guard !nameValue.isEmpty, nameValue.utf16.count <= (route.addsAgent ? 60 : 80) else { return nil }
        if route.addsAgent {
            guard let model, !instructionValue.isEmpty, instructionValue.utf16.count <= 4000 else { return nil }
            return .agent(name: nameValue, instructions: instructionValue, binding: .init(provider: provider, model: model))
        }
        guard repositoryValid, instructionValue.utf8.count <= 16384 else { return nil }
        return .pack(name: nameValue, repository: repositoryValue, instructions: instructionValue)
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if route.addsAgent {
                        field("Agent name", prompt: "Scout", text: $name, key: .name)
                        brief("What should this agent do?", prompt: "Research questions and bring back concise answers with sources.")
                        models
                    } else {
                        field("Pack name", prompt: "Studio", text: $name, key: .name)
                        projectOptions
                    }
                }
                .disabled(saving || uncertain != nil)
                .padding(18)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            footer
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .accessibilityAction(.escape) { if !saving { close() } }
        .task(id: CatalogKey(provider: provider, revision: catalogRevision)) {
            if route.addsAgent { await loadCatalog(provider) }
        }
    }

    private struct CatalogKey: Equatable {
        let provider: ModelProvider
        let revision: Int
    }

    private var header: some View {
        HStack(spacing: 12) {
            Group {
                if route.addsAgent { WolfpackFace(color: "coral") }
                else { Image(systemName: "folder").font(.system(size: 24, weight: .medium)) }
            }
            .foregroundStyle(palette.accent)
            .frame(width: 40, height: 40)
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityHidden(true)
            Text(route.title)
                .font(WolfpackType.font(22, relativeTo: .title2, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            Button("Close setup", systemImage: "xmark", action: close)
                .labelStyle(.iconOnly).buttonStyle(.plain)
                .frame(width: 44, height: 44).contentShape(Rectangle())
                .foregroundStyle(palette.quiet).disabled(saving)
        }
        .padding(.leading, 17)
        .padding(.trailing, 6)
        .padding(.vertical, 9)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func field(_ title: String, prompt: String, text: Binding<String>, key: Field) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            label(title)
            TextField(title, text: text, prompt: Text(prompt).foregroundStyle(palette.quiet))
                .font(WolfpackType.font(16, relativeTo: .body))
                .focused($focus, equals: key)
                .textInputAutocapitalization(key == .repository || key == .search ? .never : .words)
                .autocorrectionDisabled(key == .repository || key == .search)
                .keyboardType(key == .repository ? .URL : .default)
                .submitLabel(.done).onSubmit { focus = nil }
                .padding(.horizontal, 12).frame(minHeight: 46)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(focus == key ? palette.accent : palette.line) }
                .accessibilityLabel(title)
        }
    }

    private func brief(_ title: String, prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            label(title)
            TextField(title, text: $instructions, prompt: Text(prompt).foregroundStyle(palette.quiet), axis: .vertical)
                .font(WolfpackType.font(15, relativeTo: .body)).lineLimit(3...7)
                .focused($focus, equals: .instructions)
                .padding(12)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(focus == .instructions ? palette.accent : palette.line) }
                .accessibilityLabel(title)
        }
    }

    private var projectOptions: some View {
        VStack(alignment: .leading, spacing: 14) {
            Button {
                focus = nil
                showsProject.toggle()
            } label: {
                HStack {
                    Label("Repository and instructions", systemImage: "link")
                    Spacer()
                    Image(systemName: showsProject ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                }
                .font(WolfpackType.font(15, relativeTo: .subheadline, weight: .semibold))
                .padding(.horizontal, 12).frame(minHeight: 46).contentShape(Rectangle())
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
            }
            .buttonStyle(.plain)
            .accessibilityValue(showsProject ? "Expanded" : "Collapsed")
            if showsProject {
                field("GitHub repository", prompt: "https://github.com/owner/project", text: $repository, key: .repository)
                if !repositoryValid { caption("Enter a GitHub repository URL with its owner and project.") }
                else { caption("Optional. Wolfpack clones it on the server using its GitHub access.") }
                brief("Pack instructions", prompt: "What should everyone on this Pack know?")
            }
        }
    }

    private var models: some View {
        VStack(alignment: .leading, spacing: 9) {
            label("Model")
            HStack(spacing: 6) {
                ForEach([ModelProvider.codexAccount, .ollama, .codexLocal, .claudeCode, .antigravity]) { option in
                    Button {
                        guard option != provider else { return }
                        focus = nil
                        model = nil
                        query = ""
                        catalog = nil
                        catalogError = nil
                        provider = option
                    } label: {
                        Text(option == .antigravity ? "Gemini" : option.label)
                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(provider == option ? palette.accent.opacity(0.18) : palette.surface,
                                        in: RoundedRectangle(cornerRadius: 10))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(provider == option ? .isSelected : [])
                }
            }
            if let catalogError {
                caption(catalogError)
                Button("Reload models") { catalogRevision += 1 }
                    .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
            } else if let catalog {
                if catalog.models.count > 6 { field("Find a model", prompt: "Search", text: $query, key: .search) }
                let results = catalog.models.filter {
                    query.isEmpty || $0.name.localizedStandardContains(query) || $0.id.localizedStandardContains(query)
                }
                if results.isEmpty { caption("No matching models.") }
                LazyVStack(spacing: 5) {
                    ForEach(results) { option in
                        Button {
                            focus = nil
                            model = option.id
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(option.name).multilineTextAlignment(.leading)
                                    if provider == .antigravity, let detail = option.detail {
                                        Text(detail).font(WolfpackType.font(12, relativeTo: .caption))
                                            .foregroundStyle(palette.quiet)
                                    }
                                }
                                Spacer()
                                if model == option.id { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
                            }
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .medium))
                            .padding(.horizontal, 12).frame(minHeight: 44)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(model == option.id ? .isSelected : [])
                        .accessibilityIdentifier("setup-model-" + option.id)
                    }
                }
            } else {
                WolfpackLoadingLine("Loading models…", palette: palette).padding(.vertical, 7)
            }
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem { caption(problem).accessibilityAddTraits(.updatesFrequently) }
            if saving {
                WolfpackLoadingLine(route.addsAgent ? "Adding agent…" : "Setting up your Pack…", palette: palette)
                    .frame(maxWidth: .infinity, minHeight: 48)
            } else {
                let ready = uncertain != nil || input != nil
                Button(uncertain == nil ? (route.addsAgent ? "Add agent" : "Create Pack") : "Check and retry", action: save)
                    .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                    .buttonStyle(.plain)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .foregroundStyle(ready ? palette.canvas : palette.quiet)
                    .background(ready ? palette.accent : palette.surface, in: Capsule())
                    .disabled(!ready)
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
        .background(palette.canvas)
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func label(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
    }

    private func caption(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func loadCatalog(_ provider: ModelProvider) async {
        catalogError = nil
        do {
            let result = try await load(provider)
            guard !Task.isCancelled else { return }
            catalog = result
            catalogError = result.issue ?? (result.models.isEmpty ? "This provider has no models available." : nil)
            if let model, !result.models.contains(where: { $0.id == model }) { self.model = nil }
            if model == nil, result.models.count == 1 { model = result.models.first?.id }
        } catch {
            guard !Task.isCancelled else { return }
            catalog = nil
            catalogError = error.localizedDescription
        }
    }

    private func save() {
        guard !saving, let submission = uncertain ?? input.map({ Submission(input: $0) }) else { return }
        focus = nil
        saving = true
        problem = nil
        Task {
            defer { saving = false }
            do {
                try await submit(submission.input, submission.request)
            } catch {
                if let failure = error as? WolfpackError,
                   !failure.isTransientConnectionFailure, failure != .invalidResponse {
                    uncertain = nil
                    problem = failure.localizedDescription
                } else {
                    uncertain = submission
                    problem = "Couldn't confirm setup. Check and retry to recover the same request."
                }
            }
        }
    }
}

struct PackSetupWelcome: View {
    let palette: WolfpackPalette
    let actionTitle: String?
    let title: String
    let detail: String
    let action: () -> Void
    let secondaryTitle: String?
    let secondary: () -> Void

    var body: some View {
        GeometryReader { geometry in
          ScrollView {
            VStack(spacing: 14) {
                WolfpackFace(color: "coral")
                    .frame(width: 63, height: 63)
                    .padding(20)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 30))
                    .accessibilityHidden(true)
                Text(title)
                    .font(WolfpackType.font(32, relativeTo: .largeTitle, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(detail)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .foregroundStyle(palette.quiet)
                if let actionTitle {
                    Button(actionTitle, action: action)
                        .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                        .buttonStyle(.plain)
                        .padding(.horizontal, 24).frame(minHeight: 48)
                        .foregroundStyle(palette.canvas)
                        .background(palette.accent, in: Capsule())
                        .padding(.top, 8)
                }
                if let secondaryTitle {
                    Button(secondaryTitle, action: secondary)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
                }
            }
            .multilineTextAlignment(.center)
            .padding(24)
            .frame(maxWidth: 460)
            .frame(minHeight: geometry.size.height)
            .frame(maxWidth: .infinity)
          }
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas.ignoresSafeArea())
    }
}
