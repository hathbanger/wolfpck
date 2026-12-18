import SwiftUI
import WolfpackKit
import WolfpackUI

struct AgentProfileEditor: View {
    private enum Page: String, CaseIterable {
        case profile = "Profile"
        case instructions = "Instructions"

        var fields: [AgentProfileField] {
            self == .profile ? [.name, .description, .ownership, .specialties, .dayToDay] : [.role]
        }
    }

    let palette: WolfpackPalette
    let close: () -> Void
    let save: ([AgentProfileField: AgentProfileFields.Change]) async throws -> AgentProfileReceipt

    @State private var original: AgentProfileFields
    @State private var draft: AgentProfileFields
    @State private var page: Page = .profile
    @State private var conflicts: Set<AgentProfileField> = []
    @State private var latest: AgentProfileFields?
    @State private var saving = false
    @State private var saved = false
    @State private var error: String?
    @State private var confirmsDiscard = false
    @FocusState private var focused: AgentProfileField?

    init(agent: Agent, palette: WolfpackPalette, close: @escaping () -> Void,
         save: @escaping ([AgentProfileField: AgentProfileFields.Change]) async throws -> AgentProfileReceipt) {
        let fields = AgentProfileFields(agent: agent)
        _original = State(initialValue: fields)
        _draft = State(initialValue: fields)
        self.palette = palette
        self.close = close
        self.save = save
    }

    private var changes: [AgentProfileField: AgentProfileFields.Change] { draft.changes(from: original) }

    private var isValid: Bool {
        changes.allSatisfy { field, edit in
            edit.value.utf16.count <= field.characterLimit && (!field.isRequired || !edit.value.isEmpty)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            tabs
            if confirmsDiscard { discardCard.padding(.horizontal, 16).padding(.top, 8) }
            if let error {
                Text(error).font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.top, 8)
            } else if !conflicts.isEmpty {
                Text("This profile changed while you were editing. Review the current values before saving.")
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.accent).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.top, 8)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if page == .instructions {
                        Text("These instructions guide \(original.name)’s future conversations and tasks.")
                            .font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
                    }
                    ForEach(page.fields) { field in editor(field) }
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .disabled(saving)
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .accessibilityAction(.escape, requestClose)
    }

    private var header: some View {
        HStack(spacing: 9) {
            Button("Close profile editor", systemImage: "xmark", action: requestClose)
                .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle()).disabled(saving)
            VStack(alignment: .leading, spacing: 2) {
                Text("Edit profile").font(WolfpackType.font(19, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(original.name).font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet).lineLimit(1)
            }
            Spacer(minLength: 0)
            if saving {
                WolfpackLoadingLine("Saving…", palette: palette)
            } else if saved && changes.isEmpty {
                Label("Saved", systemImage: "checkmark")
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .accessibilityIdentifier("agent-profile-saved")
            } else {
                Button("Save changes", action: submit)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .buttonStyle(.plain)
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .foregroundStyle(palette.canvas)
                    .background(palette.accent.opacity(canSave ? 1 : 0.4), in: Capsule())
                    .disabled(!canSave)
            }
        }
        .padding(.horizontal, 8).padding(.trailing, 8).padding(.vertical, 7)
        .background(palette.surface)
    }

    private var tabs: some View {
        HStack(spacing: 5) {
            ForEach(Page.allCases, id: \.self) { item in
                Button {
                    focused = nil
                    page = item
                } label: {
                    HStack(spacing: 5) {
                        Text(item.rawValue)
                        if item.fields.contains(where: conflicts.contains) {
                            Image(systemName: "exclamationmark.circle.fill").accessibilityHidden(true)
                        }
                    }
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(page == item ? palette.ink : palette.quiet)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(page == item ? palette.surface : .clear, in: RoundedRectangle(cornerRadius: 10))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(page == item ? .isSelected : [])
                .accessibilityHint(item.fields.contains(where: conflicts.contains) ? "Changes need review" : "")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func editor(_ field: AgentProfileField) -> some View {
        let text = Binding(get: { draft[field] }, set: { value in
            draft[field] = value
            saved = false
            error = nil
        })
        let tooLong = draft[field].utf16.count > field.characterLimit
        let empty = field.isRequired && changes[field]?.value.isEmpty == true
        return VStack(alignment: .leading, spacing: 7) {
            Text(field.label).font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            Group {
                if field == .name {
                    TextField(field.label, text: text).textInputAutocapitalization(.words).autocorrectionDisabled()
                } else {
                    TextField(field.label, text: text, axis: .vertical)
                        .lineLimit(field == .role ? 7...14 : 2...6)
                }
            }
            .font(WolfpackType.font(16, relativeTo: .body))
            .accessibilityLabel(field.label)
            .accessibilityIdentifier("agent-profile-field-" + field.rawValue)
            .focused($focused, equals: field)
            .padding(12)
            .frame(minHeight: 46)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(focused == field ? palette.accent : palette.line) }
            if tooLong && changes[field] != nil {
                Text("Use \(field.characterLimit) characters or fewer.")
                    .font(WolfpackType.font(12, relativeTo: .caption)).foregroundStyle(palette.accent)
            } else if empty {
                Text("Enter \(field == .name ? "a name" : "instructions").")
                    .font(WolfpackType.font(12, relativeTo: .caption)).foregroundStyle(palette.accent)
            }
            if conflicts.contains(field), let latest { comparison(field, current: latest[field]) }
        }
    }

    private func comparison(_ field: AgentProfileField, current: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text("Current \(field.label.lowercased())")
                .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold)).foregroundStyle(palette.accent)
            Text(current.isEmpty ? "Empty" : current)
                .font(WolfpackType.font(14, relativeTo: .body)).textSelection(.enabled)
            HStack(spacing: 10) {
                choice("Use current", in: field) { draft[field] = current }
                choice("Keep my edit", in: field) {}
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private func choice(_ label: String, in field: AgentProfileField, action: @escaping () -> Void) -> some View {
        Button(label) {
            guard let latest else { return }
            action()
            original[field] = latest[field]
            conflicts.remove(field)
        }
        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
        .foregroundStyle(palette.accent).buttonStyle(.plain).frame(minHeight: 44)
        .accessibilityLabel("\(label) for \(field.label.lowercased())")
    }

    private var discardCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Discard unsaved changes?").font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
            HStack(spacing: 12) {
                Button("Keep editing") { confirmsDiscard = false }
                Button("Discard changes", action: close)
            }
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .foregroundStyle(palette.accent).buttonStyle(.plain).frame(minHeight: 44)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12).background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private var canSave: Bool { !changes.isEmpty && isValid && !saving && conflicts.isEmpty && !confirmsDiscard }

    private func requestClose() {
        guard !saving else { return }
        if changes.isEmpty {
            close()
        } else {
            focused = nil
            confirmsDiscard = true
        }
    }

    private func submit() {
        guard canSave else { return }
        let sent = changes
        focused = nil
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                let receipt = try await save(sent)
                if receipt.conflicts.isEmpty {
                    original = receipt.profile
                    draft = receipt.profile
                    saved = true
                } else {
                    latest = receipt.profile
                    conflicts = Set(receipt.conflicts)
                    for field in AgentProfileField.allCases where sent[field] == nil {
                        original[field] = receipt.profile[field]
                        draft[field] = receipt.profile[field]
                    }
                    if !page.fields.contains(where: conflicts.contains) {
                        page = conflicts.contains(.role) ? .instructions : .profile
                    }
                }
            } catch WolfpackError.server(status: 403, code: "Unavailable operation") {
                error = "Update the Wolfpack server to save profile changes from iPhone."
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private extension AgentProfileField {
    var label: String {
        switch self {
        case .name: "Name"
        case .description: "Introduction"
        case .ownership: "Responsibilities"
        case .specialties: "Specialties"
        case .dayToDay: "Day to day"
        case .role: "Agent instructions"
        }
    }
}
