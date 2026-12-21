import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackTeamView: View {
    let pack: String
    let client: WolfpackClient
    let agents: [WolfpackKit.Agent]
    let archived: [ArchivedAgent]
    let members: [WolfpackMember]
    let chats: [String: ChatThread]
    let openWork: [PackWorkItem]
    let visibleThreads: Set<String>
    let palette: WolfpackPalette
    let live: Bool
    let openChat: (String, String?) -> Void
    let editProfile: ((Agent) -> Void)?
    let openNotes: (WolfpackMember, AgentNoteKind) -> Void
    let addAgent: (() -> Void)?
    let changeRoster: ((String, AgentRosterChange) async throws -> AgentRosterReceipt)?
    let canClearDeck: Bool
    let signedOut: () async -> Void

    @State private var query = ""
    @State private var deck: PackDeck?
    @State private var showingDeck = false
    @State private var deckChat: String?
    @State private var archiveTarget: WolfpackMember?
    @Binding var selection: String?
    @Binding var showingArchived: Bool
    @Binding var archiveFeedback: String?
    @FocusState private var searching: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let profiles = Dictionary(uniqueKeysWithValues: agents.map { ($0.id, $0) })
        let work = Dictionary(grouping: openWork, by: \.member.id)
        Group {
            if let archiveTarget, let changeRoster {
                AgentArchiveView(member: archiveTarget, palette: palette, load: {
                    do {
                        return try await client.agentArchiveImpact(pack: pack, member: archiveTarget.id)
                    } catch WolfpackError.signedOut {
                        await signedOut()
                        throw WolfpackError.signedOut
                    }
                }, archive: { try await changeRoster(archiveTarget.id, .archive(expected: $0)) },
                cancel: { self.archiveTarget = nil }, done: {
                    self.archiveTarget = nil
                    navigate(nil)
                    showingArchived = true
                })
                .id(archiveTarget.id)
            } else if showingArchived {
                ArchivedAgentsView(agents: archived, palette: palette, back: { showingArchived = false },
                                   restore: changeRoster.map { change in
                    { try await change($0.id, .restore(removedAt: $0.removedAt)) }
                }, feedback: $archiveFeedback)
            } else if let selection, let profile = profiles[selection], let member = members.first(where: { $0.id == selection }) {
                TeamProfileView(pack: pack, client: client, profile: profile, member: member,
                                chat: chats[selection], work: work[selection] ?? [], visibleThreads: visibleThreads,
                                palette: palette, live: live, openChat: openChat, editProfile: editProfile, openNotes: openNotes,
                                reviewArchive: changeRoster != nil ? { archiveTarget = member } : nil, signedOut: signedOut,
                                back: { navigate(nil) })
                    .id(selection)
                    .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            } else {
                directory(profiles, work: work)
            }
        }
        .frame(maxWidth: 520, maxHeight: .infinity, alignment: .top)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .clipped()
        .onChange(of: agents.map(\.id)) { _, active in
            if let selection, !active.contains(selection) { navigate(nil) }
        }
        .onChange(of: showingArchived) { _, open in
            if open {
                archiveTarget = nil
                selection = nil
            }
        }
        .task(id: deckKey) { await loadDeck() }
        .sheet(isPresented: $showingDeck, onDismiss: {
            Task { await loadDeck() }
            if let thread = deckChat {
                deckChat = nil
                openChat(thread, nil)
            }
        }) {
            if let deck {
                ClearTheDeckView(pack: pack, client: client, deck: deck, members: members, palette: palette,
                                 openChat: { _, thread in
                    deckChat = thread
                    showingDeck = false
                }, signedOut: signedOut, close: { showingDeck = false })
                .presentationBackground(palette.canvas)
                .presentationDragIndicator(.visible)
            }
        }
    }

    private var deckKey: String {
        guard canClearDeck else { return "" }
        return pack + "|" + openWork.map { "\($0.id):\($0.status)" }.joined(separator: ",")
    }

    private func loadDeck() async {
        guard canClearDeck, !showingDeck else { return }
        do {
            let next = try await client.deck(pack: pack)
            guard !Task.isCancelled else { return }
            deck = next
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {}
    }

    private func navigate(_ member: String?) {
        searching = false
        withAnimation(reduceMotion ? nil : .spring(response: 0.30, dampingFraction: 0.9)) { selection = member }
    }

    private func directory(_ profiles: [String: WolfpackKit.Agent], work: [String: [PackWorkItem]]) -> some View {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matching = members.filter { member in
            guard !term.isEmpty else { return true }
            guard let profile = profiles[member.id] else { return false }
            return [profile.name, profile.description, profile.ownership, profile.specialties, profile.role, profile.denName, profile.denMission]
                .compactMap { $0 }.contains { $0.localizedStandardContains(term) }
        }
        return VStack(spacing: 0) {
            if !members.isEmpty || addAgent != nil {
                HStack(spacing: 10) {
                    if !members.isEmpty { searchField }
                    if let addAgent {
                        Button {
                            searching = false
                            addAgent()
                        } label: {
                            HStack(spacing: 7) {
                                Image(systemName: "plus").accessibilityHidden(true)
                                if members.isEmpty { Text("Add an agent") }
                            }
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .foregroundStyle(palette.accent)
                                .padding(.horizontal, 12).frame(minWidth: 44, minHeight: 46)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add an agent")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let deck, term.isEmpty, !deck.items.isEmpty {
                        ClearTheDeckBanner(deck: deck, palette: palette) {
                            searching = false
                            showingDeck = true
                        }
                        .padding(.bottom, 4)
                    }
                    if matching.isEmpty {
                        Text(members.isEmpty ? "This Pack has no agents yet." : "No matching agents.")
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .foregroundStyle(palette.quiet)
                            .padding(.vertical, 16)
                    } else {
                        Text(matching.count == 1 ? "1 agent" : "\(matching.count) agents")
                            .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                            .foregroundStyle(palette.quiet)
                        let sections = Dictionary(grouping: matching) { profiles[$0.id]?.denId ?? "" }
                        ForEach(sections.keys.sorted(), id: \.self) { key in
                            let wolves = sections[key] ?? []
                            if let first = wolves.first, let profile = profiles[first.id], let name = profile.denName {
                                Text(name)
                                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                                    .padding(.top, 6)
                                if let mission = profile.denMission {
                                    Text(mission).font(.subheadline).foregroundStyle(palette.quiet)
                                }
                            }
                            LazyVStack(spacing: 0) {
                                ForEach(wolves) { member in
                                    if member.id != wolves.first?.id {
                                        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 64)
                                    }
                                    memberRow(member, profile: profiles[member.id], work: work[member.id] ?? [])
                                }
                            }
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
                        }
                    }
                    if !archived.isEmpty {
                        Button {
                            searching = false
                            archiveFeedback = nil
                            showingArchived = true
                        } label: {
                            HStack(spacing: 9) {
                                Label("Archived agents", systemImage: "archivebox")
                                Spacer(minLength: 6)
                                Text(String(archived.count)).monospacedDigit()
                                Image(systemName: "chevron.right").accessibilityHidden(true)
                            }
                            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            .foregroundStyle(palette.quiet)
                            .padding(.horizontal, 12).frame(minHeight: 48)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                            .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Archived agents")
                        .accessibilityValue(String(archived.count))
                        .buttonStyle(.plain)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private var searchField: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
            TextField("Find an agent", text: $query, prompt: Text("Find an agent").foregroundStyle(palette.quiet))
                .font(WolfpackType.font(15, relativeTo: .body))
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                .focused($searching)
                .onSubmit { searching = false }
            if !query.isEmpty {
                Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(palette.quiet)
                    .frame(width: 44, height: 44)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .frame(minHeight: 46)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
        .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(searching ? palette.accent : palette.line) }
    }

    private func memberRow(_ member: WolfpackMember, profile: WolfpackKit.Agent?, work: [PackWorkItem]) -> some View {
        let summary = profile.flatMap { agent in
            [agent.description, agent.ownership, agent.specialties, agent.role].compactMap { $0?.teamText }.first
        }
        return Button {
            navigate(member.id)
        } label: {
            HStack(alignment: .center, spacing: 12) {
                WolfpackFace(color: member.color, glasses: member.glasses)
                    .frame(width: 40, height: 40).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(member.name).font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                    if let summary {
                        Text(summary).font(WolfpackType.font(13, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet).lineLimit(2)
                    }
                    if let state = work.first {
                        TeamWorkStatus(text: work.count == 1 ? state.status : "\(state.status) · \(work.count) tasks",
                                       attention: state.section == .attention, live: live, palette: palette)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
            .padding(12)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open \(member.name)’s profile")
        .accessibilityValue([summary, work.first?.status].compactMap { $0 }.joined(separator: ", "))
    }
}

private struct TeamProfileView: View {
    let pack: String
    let client: WolfpackClient
    let profile: WolfpackKit.Agent
    let member: WolfpackMember
    let chat: ChatThread?
    let work: [PackWorkItem]
    let visibleThreads: Set<String>
    let palette: WolfpackPalette
    let live: Bool
    let openChat: (String, String?) -> Void
    let editProfile: ((Agent) -> Void)?
    let openNotes: (WolfpackMember, AgentNoteKind) -> Void
    let reviewArchive: (() -> Void)?
    let signedOut: () async -> Void
    let back: () -> Void

    @State private var examples: [AgentWorkExample] = []
    @State private var exampleAttempt = 0
    @State private var examplesUnavailable = false
    @State private var showInstructions = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                backButton
                profileHeader
                section("Notes") {
                    link(title: "Private notebook", subtitle: "Context for one-on-one chats", icon: "book.closed") {
                        openNotes(member, .private)
                    }
                    link(title: "Working note", subtitle: "Next steps and findings", icon: "note.text") {
                        openNotes(member, .working)
                    }
                }
                if !work.isEmpty {
                    section("Open work") {
                        ForEach(work) { item in
                            link(title: item.title, subtitle: item.status, icon: "circle.dotted") {
                                openChat(item.thread, item.entry)
                            }
                        }
                    }
                }
                profileSection("Owns", text: profile.ownership)
                profileSection("Ask about", text: profile.specialties)
                profileSection("Day to day", text: profile.dayToDay)
                sharedWork
                if let role = profile.role?.teamText, role != profile.description?.teamText {
                    instructions(role)
                }
                if let reviewArchive {
                    Button("Review archive", systemImage: "archivebox", action: reviewArchive)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(palette.quiet)
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 22)
        }
        .task(id: exampleAttempt) {
            examplesUnavailable = false
            do {
                let rows = try await client.agentWorkExamples(pack: pack, member: member.id)
                guard !Task.isCancelled else { return }
                examples = rows
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
            } catch {
                if !Task.isCancelled { examplesUnavailable = true }
            }
        }
        .accessibilityAction(.escape, back)
    }

    private var backButton: some View {
        Button("Back to team", systemImage: "chevron.left", action: back)
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .frame(minHeight: 44)
            .buttonStyle(.plain)
    }

    private var profileHeader: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 13) {
                WolfpackFace(color: member.color, glasses: member.glasses)
                    .frame(width: 55, height: 55).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(member.name)
                        .font(WolfpackType.font(27, relativeTo: .title, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    if let state = work.first {
                        TeamWorkStatus(text: state.status, attention: state.section == .attention, live: live, palette: palette)
                    }
                }
                Spacer(minLength: 0)
                if let editProfile {
                    Button("Edit profile", systemImage: "pencil") { editProfile(profile) }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(palette.accent)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
            }
            if let intro = profile.description?.teamText {
                Text(intro).font(WolfpackType.font(15, relativeTo: .body)).foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let chat {
                Button { openChat(chat.id, nil) } label: {
                    Label("Open chat", systemImage: "bubble.left")
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .foregroundStyle(palette.canvas)
                        .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(member.name)’s chat")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 17))
        .overlay { RoundedRectangle(cornerRadius: 17).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    @ViewBuilder private var sharedWork: some View {
        let reachable = examples.filter { visibleThreads.contains($0.thread) }
        if !reachable.isEmpty {
            section("Completed shared work") {
                ForEach(reachable) { example in
                    link(title: example.title, subtitle: example.kind == "note" ? "Shared note" : "Shared memory", icon: "doc.text") {
                        openChat(example.thread, example.event)
                    }
                }
            }
        } else if examplesUnavailable {
            Button("Retry loading shared work", systemImage: "arrow.clockwise") { exampleAttempt += 1 }
                .foregroundStyle(palette.quiet).buttonStyle(.plain).frame(minHeight: 44)
        }
    }

    @ViewBuilder private func profileSection(_ title: String, text: String?) -> some View {
        if let text = text?.teamText {
            section(title) {
                Text(text)
                    .font(WolfpackType.font(15, relativeTo: .body)).foregroundStyle(palette.quiet)
                    .lineSpacing(4).textSelection(.enabled)
            }
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold)).accessibilityAddTraits(.isHeader)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func instructions(_ role: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { showInstructions.toggle() }
            } label: {
                HStack {
                    Text("Agent instructions")
                    Spacer()
                    Image(systemName: showInstructions ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                }
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(palette.quiet)
            .accessibilityValue(showInstructions ? "Expanded" : "Collapsed")
            if showInstructions {
                Text(verbatim: role).font(WolfpackType.font(14, relativeTo: .body))
                    .lineSpacing(4).textSelection(.enabled)
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, showInstructions ? 12 : 0)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private func link(title: String, subtitle: String, icon: String, open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(spacing: 10) {
                Image(systemName: icon).foregroundStyle(palette.accent).frame(width: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(WolfpackType.font(14, relativeTo: .body, weight: .semibold)).multilineTextAlignment(.leading)
                    Text(subtitle).font(WolfpackType.font(12, relativeTo: .caption)).foregroundStyle(palette.quiet)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
            .padding(10)
            .frame(minHeight: 48)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

private struct TeamWorkStatus: View {
    let text: String
    let attention: Bool
    let live: Bool
    let palette: WolfpackPalette

    var body: some View {
        let color = live ? palette.accent : palette.quiet
        HStack(spacing: 5) {
            if attention {
                Image(systemName: "exclamationmark.circle.fill").font(.system(size: 10)).accessibilityHidden(true)
            } else {
                Circle().fill(color).frame(width: 6, height: 6).accessibilityHidden(true)
            }
            Text(text).font(WolfpackType.font(11, relativeTo: .caption, weight: .semibold))
        }
        .foregroundStyle(color)
    }
}

private extension String {
    var teamText: String? {
        let value = trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }
}
