import SwiftUI
import WolfpackKit

public struct WolfpackChatGroup: Identifiable, Equatable, Sendable {
    public let id: String
    public let members: [WolfpackMember]
    public let title: String
    public let format: GroupFormat
    public let guests: [GroupGuest]

    public init(id: String, members: [WolfpackMember], title: String = "", format: GroupFormat = .open, guests: [GroupGuest] = []) {
        self.id = id
        self.members = members
        self.title = title
        self.format = format
        self.guests = guests
    }

    var rosterName: String { members.map(\.name).joined(separator: ", ") }
    var name: String { title.isEmpty ? rosterName : title }

    var compactName: String {
        if !title.isEmpty { return title }
        guard let leader = members.first else { return "Group" }
        return leader.name + " +" + String(members.count - 1)
    }

    var shortName: String {
        title.isEmpty && members.count == 2 ? members.map(\.name).joined(separator: " + ") : compactName
    }
}

struct GroupChatFaces: View {
    let group: WolfpackChatGroup
    let size: CGFloat
    let palette: WolfpackPalette

    var body: some View {
        HStack(spacing: -size * 0.27) {
            ForEach(group.members.prefix(3)) { member in
                WolfpackFace(color: member.color, glasses: member.glasses)
                    .padding(2)
                    .frame(width: size, height: size)
                    .background(palette.surface, in: Circle())
            }
        }
        .accessibilityHidden(true)
    }
}

struct GroupChatSetup: View {
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let canName: Bool
    var editing: WolfpackChatGroup? = nil
    let submit: ([String], String, String) async throws -> Void
    let close: () -> Void

    @State private var selected: [String] = []
    @State private var title = ""
    @State private var request = UUID().uuidString
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button(action: close) {
                    Image(systemName: "chevron.left").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Back to chats")
                .disabled(saving)
                Text(editing == nil ? "New group" : "Rename group").font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if canName {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Group name").fontWeight(.semibold)
                                .accessibilityHidden(true)
                            TextField("Group name", text: $title,
                                      prompt: Text(editing?.rosterName ?? "Optional").foregroundStyle(palette.quiet))
                                .textFieldStyle(.plain)
                                .textInputAutocapitalization(.words)
                                .submitLabel(.done)
                                .padding(.horizontal, 12)
                                .frame(minHeight: 46)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line) }
                                .disabled(saving)
                                .accessibilityIdentifier("group-name")
                        }
                        .padding(.bottom, 4)
                    }
                    if editing == nil {
                        Text("Choose two to eight wolves. The first one leads the chat.")
                            .foregroundStyle(palette.quiet)
                            .padding(.bottom, 4)
                        ForEach(members) { member in
                            memberRow(member)
                        }
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)

            VStack(alignment: .leading, spacing: 10) {
                if let error = normalizedTitle.utf16.count > 80 ? "Use 80 characters or fewer." : error {
                    Text(error).font(WolfpackType.font(14, relativeTo: .subheadline))
                        .accessibilityIdentifier("group-create-error")
                }
                Button {
                    saving = true
                    error = nil
                    let roster = selected
                    let key = request
                    let name = normalizedTitle
                    Task {
                        defer { saving = false }
                        do { try await submit(roster, name, key) }
                        catch { self.error = error.localizedDescription }
                    }
                } label: {
                    Text(editing == nil ? (saving ? "Creating…" : "Create group") : (saving ? "Saving…" : "Save name"))
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(palette.surface)
                        .background(palette.ink.opacity(canCreate ? 1 : 0.35), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!canCreate)
                .accessibilityIdentifier(editing == nil ? "create-group" : "save-group-name")
            }
            .padding(16)
            .background(palette.rail)
        }
        .font(WolfpackType.font(16, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .background(palette.rail.ignoresSafeArea())
        .onAppear { title = editing?.title ?? "" }
        .onChange(of: normalizedTitle) { _, _ in
            guard !saving else { return }
            request = UUID().uuidString
            error = nil
        }
        .onChange(of: members.map(\.id)) { _, active in
            guard !saving else { return }
            let remaining = selected.filter { active.contains($0) }
            if remaining != selected {
                selected = remaining
                request = UUID().uuidString
            }
        }
    }

    private var canCreate: Bool {
        guard !saving && normalizedTitle.utf16.count <= 80 else { return false }
        if let editing { return normalizedTitle != editing.title }
        return selected.count >= 2 && Set(selected).isSubset(of: members.map(\.id))
    }

    private var normalizedTitle: String {
        title.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func memberRow(_ member: WolfpackMember) -> some View {
        let added = selected.contains(member.id)
        return Button {
            if added { selected.removeAll { $0 == member.id } }
            else { selected.append(member.id) }
            error = nil
            request = UUID().uuidString
        } label: {
            HStack(spacing: 10) {
                WolfpackFace(color: member.color, glasses: member.glasses).frame(width: 29, height: 29)
                VStack(alignment: .leading, spacing: 2) {
                    Text(member.name).fontWeight(.semibold)
                    if selected.first == member.id {
                        Text("Leads the chat").font(WolfpackType.font(13, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                    }
                }
                Spacer()
                Image(systemName: added ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(added ? palette.accent : palette.quiet)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .background(added ? palette.hover : palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(saving || (!added && selected.count >= 8))
        .accessibilityAddTraits(added ? .isSelected : [])
        .accessibilityIdentifier("group-member-" + member.id)
    }
}
