import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackHomeView: View {
    enum Page: String, CaseIterable {
        case overview = "Pack details"
        case settings = "Pack Settings"
        case work = "Work"
        case inbox = "Inbox"
        case babysitting = "Babysitting"
        case team = "Team"
        case issues = "Issues"
        case network = "Network"
        case routines = "Routines"
        case runbooks = "Runbooks"
        case councils = "Councils"

        var symbol: String {
            switch self {
            case .overview: "bubble.left.and.bubble.right"
            case .settings: "gearshape"
            case .work: "tray"
            case .inbox: "tray"
            case .babysitting: "scope"
            case .team: "person.2"
            case .issues: "tray"
            case .network: "point.topleft.down.to.point.bottomright.curvepath"
            case .routines: "clock.arrow.circlepath"
            case .runbooks: "book.closed"
            case .councils: "building.columns"
            }
        }
        var parent: Self? {
            switch self {
            case .overview: nil
            default: .overview
            }
        }

        static let moreTools: [Self] = [.inbox, .babysitting, .issues, .network, .routines, .runbooks, .councils]
    }

    let pack: WolfpackKit.Pack
    let client: WolfpackClient
    let snapshot: PackSnapshot?
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let reconnecting: Bool
    let retrying: Bool
    let retry: () -> Void
    let close: () -> Void
    let closeLabel: String
    let signedOut: () async -> Void
    let switchPack: () -> Void
    let openLibrarian: () -> Void
    let openExternalConversations: (() -> Void)?
    let openInboxEntry: (PackInbox.Item) -> Void
    let answerInboxEntry: (PackInbox.Item, PackOwnerQuestion.Inline.Choice) async throws -> Void
    let reviewInboxEntry: (PackInbox.Item, Bool) async throws -> Void
    let openTask: (PackWorkItem) -> Void
    let canManagePack: Bool
    let changeColor: ((String) async throws -> Void)?
    let changeIcon: ((String) async throws -> Void)?
    @State private var choosingIcon = false
    @State private var changingColor = false
    @State private var colorError: String?
    let canScheduleTasks: Bool
    let canAuthorizeMerges: Bool
    let refreshPack: () async -> Void
    let workspaceDraft: (String) -> Binding<String>
    let askAboutIssue: (IssueRecipient, String, RepositoryIssueDetail.Context) async throws -> Bool
    let openRoutineChat: (PackRoutines.ChatDestination) -> Void
    let openTeamChat: (String, String?) -> Void
    let editAgentProfile: ((Agent) -> Void)?
    let openAgentNotes: (WolfpackMember, AgentNoteKind) -> Void
    let addAgent: (() -> Void)?
    let editWorkspace: (() -> Void)?
    let changeRoster: ((String, AgentRosterChange) async throws -> AgentRosterReceipt)?

    @Binding var showingArchivedAgents: Bool
    @Binding var archiveFeedback: String?
    @Binding var page: Page
    @Binding var teamProfile: String?

    private var paused: Bool {
        let value = snapshot?.raw[.pack]?["paused"]
        return value?.bool == true || value?.number == 1
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            switch page {
            case .overview: overview
            case .settings: settings
            case .work:
                if let snapshot {
                    PackWorkView(items: PackWorkItem.grouped(snapshot: snapshot, members: members),
                                 palette: palette, open: openTask,
                                 stop: canManagePack ? stopWork : nil, connected: !reconnecting, paused: paused)
                        .id(pack.id)
                } else if reconnecting {
                    Button(retrying ? "Retrying…" : "Retry loading Work", action: retry)
                        .buttonStyle(.plain).foregroundStyle(palette.accent).disabled(retrying).padding(20)
                } else {
                    WolfpackLoadingLine("Opening Work", palette: palette).padding(20)
                }
            case .inbox:
                if let snapshot {
                    PackInboxView(items: PackInbox.items(in: snapshot), members: members, palette: palette,
                                  connected: !reconnecting, canReview: canManagePack, open: openInboxEntry,
                                  answer: answerInboxEntry, review: reviewInboxEntry)
                } else if reconnecting {
                    Button(retrying ? "Retrying…" : "Retry loading Inbox", action: retry)
                        .buttonStyle(.plain).foregroundStyle(palette.accent).disabled(retrying).padding(20)
                } else {
                    WolfpackLoadingLine("Opening Inbox", palette: palette).padding(20)
                }
            case .team:
                if let snapshot {
                    let work = PackWorkItem.grouped(snapshot: snapshot, members: members, fromPersonalChats: true)
                    let active = Set(members.map(\.id))
                    let visibleThreads = Set(snapshot.threads.filter { active.contains($0.owner) }.map(\.id))
                    PackTeamView(pack: pack.id, client: client, agents: snapshot.agents, archived: snapshot.archivedAgents, members: members,
                                 chats: personalThreads(in: snapshot),
                                 openWork: PackWorkItem.Section.allCases.flatMap { work[$0] ?? [] },
                                 visibleThreads: visibleThreads, palette: palette,
                                 live: !paused && !reconnecting, openChat: openTeamChat, editProfile: editAgentProfile,
                                 openNotes: openAgentNotes,
                                 addAgent: addAgent, changeRoster: changeRoster, canClearDeck: canManagePack, signedOut: signedOut,
                                 selection: $teamProfile,
                                 showingArchived: $showingArchivedAgents, archiveFeedback: $archiveFeedback)
                } else if reconnecting {
                    Button(retrying ? "Retrying…" : "Retry loading Team", action: retry)
                        .buttonStyle(.plain).foregroundStyle(palette.accent).disabled(retrying).padding(20)
                } else {
                    WolfpackLoadingLine("Opening Team", palette: palette).padding(20)
                }
            case .babysitting:
                let chats = snapshot.map { personalThreads(in: $0) } ?? [:]
                PackBabysittingView(pack: pack.id, client: client, palette: palette, canCheck: canManagePack,
                                     canAuthorizeMerges: canAuthorizeMerges,
                                    watchers: members.filter { chats[$0.id] != nil },
                                    signedOut: signedOut, openChat: { openTeamChat($0, nil) })
                    .id(pack.id)
            case .issues:
                let chats = snapshot.map { personalThreads(in: $0) } ?? [:]
                let agents: [IssueRecipient] = canManagePack ? members.compactMap { member in
                    chats[member.id].map { IssueRecipient(member: member, thread: $0.id) }
                } : []
                PackIssuesView(pack: pack.id, agents: agents, client: client, style: IssueStyle(palette: palette),
                               signedOut: signedOut, draft: workspaceDraft, ask: askAboutIssue)
            case .network:
                PackNetworkView(pack: pack.id, client: client, members: members, palette: palette, signedOut: signedOut)
            case .routines:
                PackRoutinesView(pack: pack.id, client: client, snapshot: snapshot, members: members, palette: palette,
                                 paused: paused, canManage: canManagePack, canScheduleTasks: canScheduleTasks,
                                 connected: !reconnecting, signedOut: signedOut, openChat: openRoutineChat)
            case .runbooks:
                PackRunbooksView(pack: pack.id, client: client, palette: palette,
                                 canRun: canManagePack && !reconnecting, signedOut: signedOut,
                                 openChat: { thread in
                                     if let owner = snapshot?.threads.first(where: { $0.id == thread })?.owner {
                                         openTeamChat(owner, thread)
                                     }
                                 }, editWorkspace: editWorkspace)
                    .id(pack.id)
            case .councils:
                PackCouncilsView(pack: pack.id, snapshot: snapshot, members: members, client: client,
                                 style: CouncilStyle(palette: palette), canWrite: canManagePack,
                                 canCreateWatchLink: canScheduleTasks, paused: paused,
                                 reconnecting: reconnecting, retry: retry, refresh: refreshPack,
                                 signedOut: signedOut, draft: workspaceDraft)
            }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .sheet(isPresented: $choosingIcon) {
            if let changeIcon {
                PackIconPicker(current: pack.icon, palette: palette,
                               iconURL: { PackHome.iconURL(icon: $0, server: client.config.api) },
                               save: changeIcon, close: { choosingIcon = false })
            }
        }
    }

    private var packIcon: some View {
        PackHeaderIcon(url: PackHome.iconURL(icon: pack.icon, server: client.config.api))
            .frame(width: 44, height: 44)
            .background(palette.packAvatar(pack.colorTheme), in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line) }
            .contentShape(Rectangle())
    }

    private var header: some View {
        HStack(spacing: 10) {
            if let parent = page.parent {
                iconButton("Back to " + parent.rawValue, symbol: "chevron.left") { page = parent }
                    .accessibilityIdentifier("pack-home-back")
            } else if changeIcon != nil {
                Button { choosingIcon = true } label: { packIcon }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Change Pack icon")
                    .accessibilityIdentifier("pack-home-icon")
            } else {
                packIcon
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(page.rawValue)
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(paused ? pack.name + " · Paused" : pack.name)
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if page == .overview {
                iconButton("Pack Settings", symbol: "gearshape") { page = .settings }
                    .accessibilityIdentifier("pack-home-settings")
            }
            iconButton(closeLabel, symbol: "xmark", action: close)
                .accessibilityIdentifier("pack-home-close")
        }
        .padding(.leading, page == .overview ? 16 : 4)
        .padding(.trailing, 8)
        .padding(.vertical, 9)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func stopWork(_ item: PackWorkItem, _ action: PackWorkItem.StopAction) async throws {
        let command: String, thread: String, attempt: Int
        switch action {
        case .reply(let queued): (command, thread, attempt) = ("conversationStop", item.thread, queued)
        case .task(_, let taskThread, let epoch): (command, thread, attempt) = ("conversationCancel", taskThread, epoch)
        }
        do {
            let accepted = try await client.command(command, [
                "pack": .string(pack.id), "thread": .string(thread), "id": .string(item.id),
                "attempt": .number(Double(attempt)),
            ], timeout: 12).bool == true
            await refreshPack()
            if !accepted { throw WorkStopError.changed }
        } catch WolfpackError.signedOut {
            await signedOut()
            throw WolfpackError.signedOut
        } catch let problem as WolfpackError where problem.isTransientConnectionFailure || problem == .invalidResponse {
            let observed = try? await client.snapshot(pack: pack.id)
            await refreshPack()
            guard case .snapshot(let current)? = observed, stopWasRecorded(item, action, in: current) else {
                throw WorkStopError.unconfirmed
            }
        }
    }

    private func stopWasRecorded(_ item: PackWorkItem, _ action: PackWorkItem.StopAction, in snapshot: PackSnapshot) -> Bool {
        switch action {
        case .reply(let queued):
            return (snapshot.raw[.conversationTurns]?.array ?? []).contains {
                $0["id"]?.string == item.id && $0["thread"]?.string == item.thread &&
                    $0["queued"]?.number == Double(queued) && $0["state"]?.string == "stopped"
            }
        case .task(let root, _, _):
            return PackOwnerQuestion.cancelledRoots(in: snapshot).contains(root)
        }
    }

    private enum WorkStopError: LocalizedError {
        case changed, unconfirmed
        var errorDescription: String? {
            switch self {
            case .changed: "This work changed before it could be stopped. Check its current status."
            case .unconfirmed: "Wolfpack couldn’t confirm the stop. Check Work again once the connection is back."
            }
        }
    }

    private func iconButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    private var settings: some View {
        ScrollView {
            VStack(spacing: 12) {
                VStack(spacing: 0) {
                    settingRow("Switch Pack", icon: "square.stack", action: switchPack)
                    if let changeColor {
                        divider
                        colorPicker(changeColor)
                    }
                    if let editWorkspace {
                        divider
                        settingRow("Edit Pack workspace", icon: "slider.horizontal.3", action: editWorkspace)
                    }
                }
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            }
            .padding(16)
            .frame(maxWidth: 552)
            .frame(maxWidth: .infinity)
        }
    }

    private func colorPicker(_ save: @escaping (String) async throws -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Menu {
                ForEach(WolfpackPackColor.options) { color in
                    Button {
                        changingColor = true
                        colorError = nil
                        Task {
                            defer { changingColor = false }
                            do { try await save(color.id) }
                            catch { colorError = "Couldn’t save the Pack color. Try again." }
                        }
                    } label: {
                        if color.id == (pack.colorTheme ?? "neutral") {
                            Label(color.name, systemImage: "checkmark")
                        } else { Text(color.name) }
                    }
                }
            } label: {
                HStack(spacing: 12) {
                    Circle().fill(palette.packAvatar(pack.colorTheme))
                        .overlay { Circle().strokeBorder(palette.packAccent(pack.colorTheme), lineWidth: 1) }
                        .frame(width: 24, height: 24)
                        .accessibilityHidden(true)
                    Text("Pack color")
                    Spacer(minLength: 4)
                    Text(WolfpackPackColor.options.first { $0.id == pack.colorTheme }?.name ?? "Neutral")
                        .foregroundStyle(palette.quiet)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption).foregroundStyle(palette.quiet)
                        .accessibilityHidden(true)
                }
                .font(WolfpackType.font(16, relativeTo: .body, weight: .medium))
                .padding(.horizontal, 14)
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pack-color-picker")
            .disabled(changingColor)
            if let colorError {
                Text(colorError).foregroundStyle(palette.quiet).padding(.horizontal, 14)
            }
        }
    }

    private func settingRow(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .frame(width: 24)
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
                Text(title)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(palette.quiet)
                    .accessibilityHidden(true)
            }
            .font(WolfpackType.font(16, relativeTo: .body, weight: .medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var overview: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(spacing: 0) {
                    settingRow("Team", icon: Page.team.symbol) { page = .team }
                    divider
                    settingRow("Pack work", icon: Page.work.symbol) { page = .work }
                    divider
                    settingRow("Ask Librarian", icon: "books.vertical", action: openLibrarian)
                        .accessibilityIdentifier("pack-home-librarian")
                }
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                DisclosureGroup {
                    VStack(spacing: 0) {
                        ForEach(Page.moreTools, id: \.self) { item in
                            divider
                            settingRow(item.rawValue, icon: item.symbol) { page = item }
                        }
                        if let openExternalConversations {
                            divider
                            settingRow("External conversations", icon: "bubble.left.and.bubble.right",
                                       action: openExternalConversations)
                        }
                    }
                } label: {
                    Text("More pack tools")
                        .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                        .frame(minHeight: 44)
                }
                .padding(.horizontal, 14)
                .tint(palette.quiet)
            }
            .padding(16)
            .frame(maxWidth: 552)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await refreshPack() }
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 50)
            .accessibilityHidden(true)
    }
}
