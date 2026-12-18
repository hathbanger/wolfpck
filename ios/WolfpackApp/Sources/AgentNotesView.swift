import SwiftUI
import UniformTypeIdentifiers
import WolfpackKit
import WolfpackUI

struct AgentNotesView: View {
    let pack: WolfpackKit.Pack
    let member: WolfpackMember
    let kind: AgentNoteKind
    let client: WolfpackClient
    let palette: WolfpackPalette
    let canWrite: Bool
    let signedOut: () async -> Void
    let close: () -> Void

    private enum Page: Hashable { case note, edit, history, share }
    private enum Confirmation { case discard, clear }
    private enum Field { case text, title }

    @State private var note: AgentNote?
    @State private var current: AgentNote?
    @State private var page: Page = .note
    @State private var confirmation: Confirmation?
    @State private var draft = ""
    @State private var shareTitle = ""
    @State private var shareRequest = UUID().uuidString
    @State private var busy = true
    @State private var failure: String?
    @State private var feedback: String?
    @State private var export: NoteExport?
    @State private var exporting = false
    @FocusState private var focus: Field?

    private var title: String { kind == .working ? "Working note" : "Private notebook" }
    private var pageTitle: String {
        switch page {
        case .note: title
        case .edit: "Edit " + title.lowercased()
        case .history: "Version history"
        case .share: "Share a copy"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let confirmation { confirm(confirmation) }
                    if let failure { caption(failure).accessibilityIdentifier("agent-note-error") }
                    if let feedback { caption(feedback).foregroundStyle(palette.accent) }
                    if let note {
                        switch page {
                        case .note: reader(note)
                        case .edit: editor(note)
                        case .history: history(note)
                        case .share: shareForm(note)
                        }
                    } else if busy {
                        WolfpackLoadingLine("Opening note", palette: palette)
                    } else {
                        action("Retry", icon: "arrow.clockwise") { load() }
                    }
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .id(page)
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .accessibilityAction(.escape, back)
        .task {
            await finish { note = try await client.agentNote(pack: pack.id, member: member.id, kind: kind) }
        }
        .fileExporter(isPresented: $exporting, document: export, contentType: NoteExport.markdown,
                      defaultFilename: kind.exportFilename) { result in
            export = nil
            if case .failure(let problem) = result { failure = problem.localizedDescription }
        }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Button(page == .note ? "Back to profile" : "Back to note",
                   systemImage: "chevron.left", action: back)
                .labelStyle(.iconOnly).buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44).contentShape(Rectangle())
                .disabled(busy && note != nil)
            WolfpackFace(color: member.color, glasses: member.glasses)
                .frame(width: 30, height: 30).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(pageTitle).font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                caption(member.name)
            }
            Spacer(minLength: 4)
            if busy && note != nil {
                WolfpackLoadingLine(page == .edit ? "Saving note" : page == .share ? "Sharing note" : "Loading note", palette: palette)
            } else if page == .note, let note {
                headerButton("History", icon: "clock.arrow.circlepath") { navigate(.history) }
                if note.isCurrent { headerButton("Refresh", icon: "arrow.clockwise") { load() } }
            }
        }
        .padding(.trailing, 12).padding(.vertical, 7)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func headerButton(_ title: String, icon: String, run: @escaping () -> Void) -> some View {
        Button(title, systemImage: icon, action: run)
            .labelStyle(.iconOnly).buttonStyle(.plain)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }

    private func reader(_ note: AgentNote) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if !note.isCurrent {
                caption("Earlier version")
                action("Return to current", icon: "arrow.turn.up.left") { load() }
            }
            if note.needsReview {
                Label("A source changed. Review this working note before reusing it.", systemImage: "exclamationmark.circle")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
            }
            if note.text.isEmpty {
                caption(note.isCurrent
                    ? (kind == .working ? "\(member.name) keeps task notes here." : "Use this for context in your one-on-one chats with \(member.name).")
                    : "This version is empty.")
            } else {
                markup(note.text)
            }
            caption(note.author + " · " + date(note.at))
            if canWrite && note.isCurrent {
                action(note.needsReview ? "Review note" : note.text.isEmpty ? "Add note" : "Edit note", icon: "pencil", primary: true) {
                    draft = note.text
                    current = nil
                    navigate(.edit)
                }
            }
            if canWrite, !note.text.isEmpty, !note.needsReview {
                exportActions(note)
            }
        }
    }

    private func exportActions(_ note: AgentNote) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { copyActions(note) }
            VStack(alignment: .leading, spacing: 6) { copyActions(note) }
        }
    }

    @ViewBuilder private func copyActions(_ note: AgentNote) -> some View {
        if note.isCurrent && !note.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            action("Share a copy", icon: "arrow.up.right") {
                let name = String(member.name.filter { $0.isASCII && ($0.isLetter || $0.isNumber || " _-".contains($0)) }
                    .prefix(60)).trimmingCharacters(in: .whitespaces)
                shareTitle = (name.isEmpty ? "Agent" : name) + (kind == .working ? " working note" : " notes")
                shareRequest = UUID().uuidString
                navigate(.share)
            }
        }
        action("Export Markdown", icon: "square.and.arrow.down") {
            perform {
                let bytes = try await client.exportAgentNote(pack: pack.id, member: member.id, kind: kind, version: note.version)
                export = NoteExport(data: bytes)
                exporting = true
            }
        }
    }

    private func history(_ note: AgentNote) -> some View {
        VStack(spacing: 0) {
            ForEach(note.history) { version in
                if version.id != note.history.first?.id {
                    Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, 12)
                }
                Button {
                    load(version.id == note.head ? nil : version.id)
                } label: {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(version.id == note.head ? "Current version" : date(version.at))
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            caption(version.empty == 1 ? "Empty · " + version.author : version.author)
                        }
                        Spacer()
                        Image(systemName: version.id == note.version ? "checkmark" : "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(palette.accent).accessibilityHidden(true)
                    }
                    .padding(12)
                    .frame(minHeight: 50)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityIdentifier("agent-note-revision-" + version.id)
                .accessibilityAddTraits(version.id == note.version ? .isSelected : [])
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
    }

    private func editor(_ note: AgentNote) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Note text", text: $draft, axis: .vertical)
                .focused($focus, equals: .text)
                .lineLimit(8...18)
                .accessibilityIdentifier("agent-note-draft")
                .modifier(NoteField(palette: palette, focused: focus == .text))
                .disabled(busy)
            caption("Changes apply to future one-on-one chats. Earlier versions stay in history.")
            if draft.utf16.count > kind.textLimit {
                caption("Use \(kind.textLimit.formatted()) characters or fewer.")
            }
            if let current { comparison(current) }
            action("Save note", icon: "checkmark", primary: true,
                   disabled: current != nil || confirmation != nil || draft.utf16.count > kind.textLimit ||
                             (draft == note.text && !note.needsReview) || draft.utf16.contains(0)) {
                focus = nil
                if draft.isEmpty && !note.text.isEmpty { confirmation = .clear }
                else { save(draft, base: note.head) }
            }
            if !note.text.isEmpty && current == nil {
                action("Clear note", icon: "trash", disabled: confirmation != nil) {
                    focus = nil
                    confirmation = .clear
                }
            }
        }
    }

    private func comparison(_ current: AgentNote) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Current saved note")
                .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
            caption("The note changed while you were editing.")
            if current.text.isEmpty { caption("Empty") } else { markup(current.text) }
            action("Use current", icon: "arrow.uturn.backward") {
                note = current
                navigate(.note)
            }
            action("Keep my edit", icon: "pencil") { acceptBase(current) }
        }
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
    }

    private func shareForm(_ note: AgentNote) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            caption("Agents in \(pack.name) can search this copy in Knowledge.")
            markup(note.text)
            TextField("Shared note title", text: $shareTitle)
                .focused($focus, equals: .title)
                .accessibilityIdentifier("agent-note-share-title")
                .modifier(NoteField(palette: palette, focused: focus == .title))
                .onChange(of: shareTitle) { _, _ in shareRequest = UUID().uuidString }
                .disabled(busy)
            let name = shareTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            let valid = name.range(of: #"\A[A-Za-z0-9_ -]{1,80}\z"#, options: .regularExpression) != nil
            if !valid { caption("Use up to 80 letters, numbers, spaces, hyphens or underscores.") }
            action("Create shared copy", icon: "arrow.up.right", primary: true, disabled: !valid) {
                focus = nil
                perform {
                    try await client.shareAgentNote(pack: pack.id, member: member.id, kind: kind,
                                                    version: note.version, filename: name + ".md", request: shareRequest)
                    navigate(.note)
                    feedback = "Shared to Knowledge"
                }
            }
        }
    }

    private func confirm(_ choice: Confirmation) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(choice == .clear ? "Clear this note?" : "Discard your edit?")
                .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
            if choice == .clear { caption("Earlier versions stay in history.") }
            action(choice == .clear ? "Confirm clear" : "Discard edit", icon: "checkmark", primary: true) {
                if choice == .clear, let note {
                    confirmation = nil
                    save("", base: note.head)
                } else {
                    if let current { self.note = current }
                    navigate(.note)
                }
            }
            action("Keep editing", icon: "pencil") { confirmation = nil }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
    }

    private func caption(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func markup(_ text: String) -> some View {
        WolfpackMarkdown(blocks: LibraryMarkdown.blocks(in: text, webLinksOnly: true), palette: palette)
            .padding(14).background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
    }

    private func action(_ label: String, icon: String, primary: Bool = false, disabled: Bool = false,
                        run: @escaping () -> Void) -> some View {
        let isDisabled = disabled || busy
        return Button(action: run) {
            Label(label, systemImage: icon)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .padding(.horizontal, 12).frame(minHeight: 44)
                .foregroundStyle(primary ? palette.canvas : palette.accent)
                .background(primary ? palette.accent : .clear, in: Capsule())
                .opacity(isDisabled ? 0.45 : 1)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
    }

    private func date(_ milliseconds: Double) -> String {
        Date(timeIntervalSince1970: milliseconds / 1000).formatted(date: .abbreviated, time: .shortened)
    }

    private func back() {
        guard !busy || note == nil else { return }
        focus = nil
        if page == .note { close() }
        else if page == .edit && draft != note?.text { confirmation = .discard }
        else {
            if let current { note = current }
            navigate(.note)
        }
    }

    private func navigate(_ page: Page) {
        focus = nil
        confirmation = nil
        failure = nil
        feedback = nil
        if page != .edit { current = nil }
        self.page = page
    }

    private func acceptBase(_ current: AgentNote) {
        note = current
        self.current = nil
        failure = nil
    }

    private func load(_ version: String? = nil) {
        perform {
            note = try await client.agentNote(pack: pack.id, member: member.id, kind: kind, version: version)
            navigate(.note)
        }
    }

    private func save(_ text: String, base: String) {
        perform {
            do {
                note = try await client.saveAgentNote(pack: pack.id, member: member.id, kind: kind, base: base, text: text)
                navigate(.note)
                feedback = text.isEmpty ? "Note cleared" : "Note saved"
            } catch let WolfpackError.server(status, code) where status == 400 {
                let latest = try await client.agentNote(pack: pack.id, member: member.id, kind: kind)
                guard latest.head != base else {
                    throw WolfpackError.server(status: status, code: code)
                }
                current = latest
            }
        }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        failure = nil
        feedback = nil
        Task { await finish(action) }
    }

    private func finish(_ action: () async throws -> Void) async {
        defer { busy = false }
        do {
            try await action()
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}

private struct NoteField: ViewModifier {
    let palette: WolfpackPalette
    let focused: Bool

    func body(content: Content) -> some View {
        content
            .font(WolfpackType.font(16, relativeTo: .body))
            .padding(12).frame(minHeight: 46, alignment: .topLeading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(focused ? palette.accent : palette.line) }
    }
}

private struct NoteExport: FileDocument {
    static let markdown = UTType(filenameExtension: "md") ?? .plainText
    static let readableContentTypes = [markdown]
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
