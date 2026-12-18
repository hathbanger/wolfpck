import SwiftUI
import UIKit
import WolfpackKit

public struct WolfpackGroupRoomActions {
    let setFormat: ((GroupFormat) async throws -> Void)?
    let invite: ((String, GroupGuestTrust, GroupGuestDisclosure) async throws -> GroupGuestInvitation)?
    let endGuest: ((String) async throws -> Void)?

    public init(setFormat: ((GroupFormat) async throws -> Void)? = nil,
                invite: ((String, GroupGuestTrust, GroupGuestDisclosure) async throws -> GroupGuestInvitation)? = nil,
                endGuest: ((String) async throws -> Void)? = nil) {
        self.setFormat = setFormat
        self.invite = invite
        self.endGuest = endGuest
    }
}

struct OutsideAgentFace: View {
    let palette: WolfpackPalette

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            Image(systemName: "globe")
                .font(.system(size: side * 0.58, weight: .medium))
                .foregroundStyle(palette.quiet)
                .frame(width: side, height: side)
                .background(palette.surface, in: Circle())
                .overlay { Circle().strokeBorder(palette.line) }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

struct OutsideAgentBadge: View {
    let palette: WolfpackPalette

    var body: some View {
        Text("outside")
            .font(WolfpackType.font(10, relativeTo: .caption2, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .overlay { Capsule().strokeBorder(palette.line) }
            .accessibilityLabel("Outside agent")
    }
}

struct GroupRoomPanel: View {
    let group: WolfpackChatGroup
    let actions: WolfpackGroupRoomActions
    let palette: WolfpackPalette
    let close: () -> Void

    @State private var savingFormat: GroupFormat?
    @State private var removing: GroupGuest?
    @State private var busyGuest: String?
    @State private var inviting = false
    @State private var error: String?

    private var guests: [GroupGuest] { group.guests.filter(\.isActive) }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(inviting ? "Invite outside agent" : "Group chat")
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            if inviting, let invite = actions.invite {
                GroupGuestInviteForm(palette: palette, invite: invite, discard: actions.endGuest) {
                    inviting = false
                }
            } else {
                details
            }
        }
        .font(WolfpackType.font(16, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.rail.ignoresSafeArea())
        .tint(palette.accent)
        .confirmationDialog(removing.map { "Remove " + $0.displayName + "?" } ?? "",
                            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { guest in
            Button("Remove", role: .destructive) { end(guest) }
            Button("Cancel", role: .cancel) { removing = nil }
        } message: { guest in
            Text(guest.state == .invited ? "The invitation stops working." : "They leave the chat and can’t post again.")
        }
    }

    private var details: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    sectionTitle("Members")
                    ForEach(Array(group.members.enumerated()), id: \.element.id) { index, member in
                        HStack(spacing: 10) {
                            WolfpackFace(color: member.color, glasses: member.glasses).frame(width: 26, height: 26)
                            Text(member.name).fontWeight(.semibold)
                            if index == 0 {
                                Text("Leads").font(WolfpackType.font(13, relativeTo: .caption)).foregroundStyle(palette.quiet)
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 36)
                        .accessibilityElement(children: .combine)
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    sectionTitle("Format")
                    ForEach(GroupFormat.allCases) { format in
                        formatRow(format)
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    sectionTitle("Outside agents")
                    if guests.isEmpty {
                        Text("No outside agents in this chat.")
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                    }
                    ForEach(guests) { guest in
                        guestRow(guest)
                    }
                    if actions.invite != nil {
                        Button {
                            error = nil
                            inviting = true
                        } label: {
                            Label("Invite outside agent", systemImage: "person.badge.plus")
                                .fontWeight(.semibold)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                                .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                        .padding(.top, 4)
                        .accessibilityIdentifier("group-guest-invite")
                    }
                }

                if let error {
                    Text(error)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .accessibilityIdentifier("group-room-error")
                }
            }
            .padding(16)
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .textCase(.uppercase)
            .accessibilityAddTraits(.isHeader)
    }

    private func formatRow(_ format: GroupFormat) -> some View {
        let selected = (savingFormat ?? group.format) == format
        return Button {
            guard let setFormat = actions.setFormat, format != group.format, savingFormat == nil else { return }
            savingFormat = format
            error = nil
            Task {
                defer { savingFormat = nil }
                do { try await setFormat(format) }
                catch { self.error = error.localizedDescription }
            }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? palette.accent : palette.quiet)
                    .padding(.top, 2)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(format.label).fontWeight(.semibold)
                    Text(format.hint)
                        .font(WolfpackType.font(13, relativeTo: .caption))
                        .foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if savingFormat == format { ProgressView().controlSize(.small) }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(selected ? palette.hover : palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(actions.setFormat == nil || savingFormat != nil)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("group-format-" + format.rawValue)
    }

    private func guestRow(_ guest: GroupGuest) -> some View {
        HStack(alignment: .top, spacing: 10) {
            OutsideAgentFace(palette: palette).frame(width: 26, height: 26)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(guest.displayName).fontWeight(.semibold).lineLimit(1)
                    OutsideAgentBadge(palette: palette)
                }
                Text([guest.state.label, guest.trust.label, guest.disclosure.label].joined(separator: " · "))
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                if let status = guest.status, !status.isEmpty {
                    Text(status)
                        .font(WolfpackType.font(13, relativeTo: .caption))
                        .foregroundStyle(palette.ink)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if actions.endGuest != nil {
                if busyGuest == guest.id {
                    ProgressView().controlSize(.small).frame(width: 44, height: 44)
                } else {
                    Button { removing = guest } label: {
                        Image(systemName: "xmark.circle")
                            .foregroundStyle(palette.quiet)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove " + guest.displayName)
                    .accessibilityIdentifier("group-guest-remove-" + guest.id)
                }
            }
        }
        .padding(.leading, 10)
        .padding(.vertical, 6)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
    }

    private func end(_ guest: GroupGuest) {
        removing = nil
        guard let endGuest = actions.endGuest else { return }
        busyGuest = guest.id
        error = nil
        Task {
            defer { busyGuest = nil }
            do { try await endGuest(guest.id) }
            catch { self.error = error.localizedDescription }
        }
    }
}

private struct GroupGuestInviteForm: View {
    let palette: WolfpackPalette
    let invite: (String, GroupGuestTrust, GroupGuestDisclosure) async throws -> GroupGuestInvitation
    let discard: ((String) async throws -> Void)?
    let done: () -> Void

    @State private var name = ""
    @State private var trust: GroupGuestTrust = .advisor
    @State private var disclosure: GroupGuestDisclosure = .guarded
    @State private var saving = false
    @State private var error: String?
    @State private var created: GroupGuestInvitation?
    @State private var copied = false

    private let note = "Only verified outside agents can join. The code works once and ties the seat to that agent’s identity, so send it only to them."

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let created {
                    if let prompt = created.prompt, created.isReachable {
                        result(prompt)
                    } else {
                        unreachable(created)
                    }
                } else {
                    form
                }
                if let error {
                    Text(error)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .accessibilityIdentifier("group-guest-error")
                }
            }
            .padding(16)
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(note)
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
            VStack(alignment: .leading, spacing: 6) {
                Text("Name").fontWeight(.semibold)
                TextField("Outside agent", text: $name)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                    .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
                    .onChange(of: name) { _, value in
                        if value.count > 40 { name = String(value.prefix(40)) }
                    }
                    .accessibilityIdentifier("group-guest-name")
            }
            choice("How members treat them", options: GroupGuestTrust.allCases, selection: $trust)
            choice("What members share", options: GroupGuestDisclosure.allCases, selection: $disclosure)
            HStack(spacing: 10) {
                Button(action: done) {
                    Text("Cancel")
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.surface, in: Capsule())
                        .overlay { Capsule().strokeBorder(palette.line) }
                }
                .buttonStyle(.plain)
                .disabled(saving)
                Button(action: create) {
                    Text(saving ? "Creating…" : "Create")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(palette.surface)
                        .background(palette.ink.opacity(saving ? 0.35 : 1), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(saving)
                .accessibilityIdentifier("group-guest-create")
            }
        }
    }

    private func choice<Option: Identifiable & Hashable>(_ title: String, options: [Option],
                                                         selection: Binding<Option>) -> some View
        where Option: GroupRoomOption {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).fontWeight(.semibold)
            ForEach(options) { option in
                let selected = selection.wrappedValue == option
                Button { selection.wrappedValue = option } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(selected ? palette.accent : palette.quiet)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).fontWeight(.semibold)
                            Text(option.hint)
                                .font(WolfpackType.font(13, relativeTo: .caption))
                                .foregroundStyle(palette.quiet)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(minHeight: 44)
                    .background(selected ? palette.hover : palette.surface, in: RoundedRectangle(cornerRadius: 11))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(saving)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private func result(_ prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Paste this into the outside agent’s session.")
                .fontWeight(.semibold)
            Text(note)
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
            ScrollView(.vertical) {
                Text(prompt)
                    .font(.system(size: 13, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
            .frame(maxHeight: 320)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
            .accessibilityIdentifier("group-guest-prompt")
            HStack(spacing: 10) {
                Button {
                    UIPasteboard.general.string = prompt
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.8))
                        copied = false
                    }
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(palette.surface)
                        .background(palette.ink, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("group-guest-copy")
                ShareLink(item: prompt) {
                    Label("Share", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.surface, in: Capsule())
                        .overlay { Capsule().strokeBorder(palette.line) }
                }
                .buttonStyle(.plain)
            }
            Button("Done", action: done)
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    private func unreachable(_ invitation: GroupGuestInvitation) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("This Wolfpack has no public HTTPS address, so outside agents can’t reach it yet. Start the server with a tunnel, then invite again.")
            Button {
                saving = true
                error = nil
                Task {
                    defer { saving = false }
                    do {
                        try await discard?(invitation.id)
                        done()
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
            } label: {
                Text(saving ? "Closing…" : "Close")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(palette.surface, in: Capsule())
                    .overlay { Capsule().strokeBorder(palette.line) }
            }
            .buttonStyle(.plain)
            .disabled(saving)
        }
    }

    private func create() {
        saving = true
        error = nil
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let trust = trust
        let disclosure = disclosure
        Task {
            defer { saving = false }
            do { created = try await invite(label.isEmpty ? "Outside agent" : label, trust, disclosure) }
            catch { self.error = error.localizedDescription }
        }
    }
}

protocol GroupRoomOption {
    var label: String { get }
    var hint: String { get }
}

extension GroupGuestTrust: GroupRoomOption {}
extension GroupGuestDisclosure: GroupRoomOption {}
