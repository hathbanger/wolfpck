import SwiftUI
import WidgetKit
import WolfpackKit
import WolfpackUI

struct WolfpackRootView: View {
    let model: AppModel
    let session: DeviceSession

    @AppStorage("wolfpack.theme") private var theme = "system"
    @AppStorage("wolfpack.chat-pins") private var savedChatPins = Data()
    @State private var packs: [WolfpackKit.Pack] = []
    @State private var assignmentOutbox = AssignmentOutbox()
    @State private var selectedPack: WolfpackKit.Pack?
    @State private var selectedMember: String?
    @State private var lastThreadByPack: ChatStartupCache.ConversationSelections?
    @State private var selectedWorkThread: String?
    @State private var chatLocation: WolfpackChatLocation?
    @State private var quoteTrail: [ChatPosition] = []
    @State private var searchPreferences = WolfpackPackChatSearch.Preferences()
    @State private var searchResult: ChatPosition?
    @State private var photos = ChatPhotoCache()
    @State private var snapshot: PackSnapshot? {
        didSet { photos.retainVisible(in: snapshot, pack: selectedPack?.id) }
    }
    @State private var navigationRoute = PushMenuRoute.home
    @State private var pushMenuRequest: PushMenuRequest?
    @State private var pushMenuInMotion = false
    @State private var homeTab = MobileHomeTab.chats
    @State private var externalForwardAttempts: [ExternalForward.Source: ExternalForwardAttempt] = [:]
    @State private var packDetailsReturnToHome = false
    @State private var chiefPack: WolfpackKit.Pack?
    @State private var workshopCostPack: WolfpackKit.Pack?
    @State private var showsChatDirectory = false
    @State private var showsSavedMessages = false
    @State private var savedMessageRefs: [SavedChatMessage]?
    @State private var savedMessagesError: String?
    @State private var chiefSourceError: String?
    @State private var savedLoadAttempt = 0
    @State private var changingSavedMessages: Set<SavedChatMessage.Key> = []
    @State private var homePack: WolfpackKit.Pack?
    @State private var homePage: PackHomeView.Page = .overview
    @State private var teamProfile: String?
    @State private var packHomeFromChatProfile = false
    @State private var showingArchivedAgents = false
    @State private var archiveFeedback: String?
    @State private var agentToEdit: Agent?
    @State private var agentNote: AgentNoteTarget?
    @State private var sideDrafts = SideDrafts()
    @State private var modelTarget: AgentModelTarget?
    @State private var setup: PackSetupRoute?
    @State private var workspaceEditor: WorkspaceTarget?
    @State private var loadedPacks = false
    @State private var showingChatPreview = false
    @State private var checkedChatPreview = false
    @State private var showsLibrary = false
    @State private var librarySection = PackLibraryView.Section.documents
    @State private var libraryHistoryRevision = 0
    @State private var showsSettings = false
    @State private var peoplePending: Int?
    @State private var externalUpdates = ExternalConversationUpdates()
    @State private var externalPack: WolfpackKit.Pack?
    @State private var settingsPage: WolfpackSettings.Page = .settings
    @State private var settingsPreview: String?
    @State private var openingPack: String?
    @State private var packSwitchAttempt = 0
    @State private var packError: String?
    @State private var streamUnavailable = false
    @State private var retryingConnection = false
    @State private var loadError: String?
    @State private var reconnecting = false
    @State private var showsRecovery = false
    @State private var connectionAttempt = 0
    @State private var snapshotRefresh = PackSnapshotRefresh()
    @State private var read = 0
    @State private var outgoing: [OutgoingMessage] = []
    @State private var loadingOutbox = true
    @State private var outboxLoadError: String?
    @State private var savingThreads: Set<String> = []
    @State private var changingDelivery: Set<String> = []
    @State private var failedShare: ShareHandoff.Delivery?
    @State private var heldShares: Set<UUID> = []
    @State private var shareError = ""
    @State private var receivedMessages: Set<String> = []
    @State private var sendingThreads: Set<String> = []
    @State private var desktopConnected: Bool?
    @State private var foregroundMessages = ForegroundMessages()
    @State private var messageAlerts: [ForegroundMessages.Alert] = []
    @State private var waitingForNotification: RemoteNotifications.Destination?
    @State private var notificationError: String?
    @State private var notificationReveal: UUID?
    @State private var unreadLedger: ChatUnreadLedger?
    @State private var readingPositions: ChatStartupCache.ReadingPositions?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let chiefPackID = "c65a3e02-37a5-43ad-bd53-805b2135f045"

    private var palette: WolfpackPalette { .resolve(theme, scheme: colorScheme) }
    private struct ChatPreviewKey: Equatable {
        let pack: String
        let thread: String
        let revision: Int
    }

    private struct AgentNoteTarget {
        let pack: WolfpackKit.Pack
        let member: WolfpackMember
        let kind: AgentNoteKind
    }

    @MainActor private final class PackRefreshQueue {
        let updates: AsyncStream<Void>
        private let signal: AsyncStream<Void>.Continuation
        private var latestRevision = Int.min
        private var hasDataUpdate = false

        init() {
            (updates, signal) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
        }

        func invalidate(revision: Int? = nil) {
            if let revision { latestRevision = max(latestRevision, revision) }
            else { hasDataUpdate = true }
            signal.yield()
        }

        func takeRevision() -> Int? {
            defer {
                latestRevision = Int.min
                hasDataUpdate = false
            }
            // Unversioned data invalidations need a read after the notice.
            return hasDataUpdate ? nil : latestRevision
        }
    }

    private var startupScope: ChatStartupCache.Scope {
        .init(server: model.client.config.api, session: session)
    }

    private var previewKey: ChatPreviewKey? {
        guard loadedPacks, !showsHome, homePack == nil, !showsChatDirectory, !showingChatPreview, let snapshot, let selectedPack, let member,
              let thread = PackTimeline(snapshot: snapshot, member: member, selectedThread: selectedWorkThread,
                                        receivedMessages: []).thread else { return nil }
        return .init(pack: selectedPack.id, thread: thread.id, revision: snapshot.rev)
    }

    private var outboxScope: ChatOutboxStore.Scope {
        .init(server: model.client.config.api, device: session.device.id)
    }

    private var canCreatePack: Bool { ["operator", "admin"].contains(session.device.role) }
    private var canAddAgent: Bool { ["member", "operator", "admin"].contains(session.device.role) }

    private func maintainShareHandoff() async {
        guard scenePhase == .active, model.phase == .signedIn(session),
              ShareHandoff.writableRoles.contains(session.device.role), let store = ShareHandoff.Store() else { return }
        let scope = ShareHandoff.Profile(server: model.client.config.api, device: session.device.id)
        await model.client.prepareShareHandoff(session.device)
        var delay = 3.0
        while !Task.isCancelled, scenePhase == .active, model.phase == .signedIn(session) {
            var waiting = false
            for delivery in store.pending(scope) where !heldShares.contains(delivery.id) {
                guard !Task.isCancelled, scenePhase == .active, model.phase == .signedIn(session) else { return }
                do {
                    try await model.client.sendIncomingShare(delivery, device: session.device.id)
                    store.remove(delivery.id)
                    if model.phase == .signedIn(session) { donateShare(to: delivery.recipient) }
                } catch is CancellationError {
                    return
                } catch let problem as WolfpackError where problem == .signedOut {
                    return
                } catch let problem as WolfpackError where problem == .invalidResponse ||
                    problem.isTransientConnectionFailure || problem.canRetryMessageOnReconnect {
                    waiting = true
                    break
                } catch {
                    heldShares.insert(delivery.id)
                    shareError = error.localizedDescription
                    failedShare = delivery
                    break
                }
            }
            guard waiting else { return }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 60)
        }
    }

    @MainActor private func donateShare(to recipient: ShareHandoff.Recipient) {
        let renderer = ImageRenderer(content: WolfpackFace(color: recipient.color ?? "coral",
            glasses: recipient.glasses.map { $0 != "none" } ?? false).frame(width: 64, height: 64))
        renderer.scale = 2
        ShareHandoff.donate(to: recipient, device: session.device.id, image: renderer.uiImage?.pngData())
    }

    private func donateShare(pack: String, thread: String) {
        if let selectedPack, selectedPack.id == pack, let snapshot,
           let member = personalThreads(in: snapshot).first(where: { $0.value.id == thread })?.key,
           let agent = snapshot.agents.first(where: { $0.id == member }) {
            donateShare(to: .init(pack: pack, packName: selectedPack.name, thread: thread, member: agent.id,
                                  name: agent.name, color: agent.color, glasses: agent.glasses, packIcon: selectedPack.icon,
                                  chief: pack == chiefPack?.id))
        } else if let profile = ShareHandoff.Store()?.profile(), profile.device == session.device.id,
           profile.server == model.client.config.api,
           let recipient = profile.recipients.first(where: { $0.pack == pack && $0.thread == thread }) {
            donateShare(to: recipient)
        }
    }

    var body: some View {
        @Bindable var model = model
        mainSurface
        .preferredColorScheme(theme == "system" ? nil : WolfpackPalette.options.first { $0.id == theme }.map { $0.dark ? .dark : .light })
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in photos.releaseUnused() }
        .onChange(of: session) { _, _ in photos.clear() }
        .onDisappear { photos.clear() }
        .task(id: scenePhase == .active ? session : nil) {
            if scenePhase == .active, await model.client.prepareWidgets(session.device) { WidgetCenter.shared.reloadAllTimelines() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { WidgetCenter.shared.reloadAllTimelines() }
        }
        .task(id: loadedPacks ? model.opensActivity : nil) {
            if loadedPacks, model.opensActivity != nil { openActivityFromWidget() }
        }
        .task(id: scenePhase == .active ? session : nil) {
            if scenePhase == .active {
                heldShares.removeAll()
                await maintainShareHandoff()
            }
        }
        .alert("Share not confirmed", isPresented: Binding(
            get: { failedShare != nil }, set: { if !$0 { failedShare = nil } }
        ), presenting: failedShare) { item in
            Button("Remove from queue", role: .destructive) {
                ShareHandoff.Store()?.remove(item.id)
                heldShares.remove(item.id)
            }
            Button("Keep queued", role: .cancel) { }
        } message: { item in
            Text("For \(item.recipient.name): \(shareError) It won’t retry while Wolfpack stays open.")
        }
        .task(id: packSwitchAttempt) {
            if let openingPack { await loadPackForSwitch(openingPack, attempt: packSwitchAttempt) }
        }
        .modifier(WolfpackPanel(isPresented: $showsSavedMessages, palette: palette, edge: .leading, maxWidth: 540, inset: 0) {
            if let pack = selectedPack, let snapshot {
                let rows = savedMessageRows(pack: pack.id, in: snapshot)
                SavedMessagesView(rows: rows, palette: palette,
                                  loading: savedMessageRefs == nil && savedMessagesError == nil,
                                  error: savedMessagesError, changing: changingSavedMessages,
                                  close: { showsSavedMessages = false }, retry: { savedLoadAttempt += 1 },
                                  open: { openSavedMessage($0) },
                                  remove: { item in
                    Task {
                        do { try await setSavedMessage(item, saved: false) }
                        catch { savedMessagesError = "Couldn’t remove the saved message. Try again." }
                    }
                })
            }
        })
        .task(id: savedLoadAttempt) { await loadSavedMessageRefs() }
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { homePack != nil && !showsChatDirectory }, set: { if !$0 { closePackHome() } }
        ), palette: palette, edge: packHomeFromChatProfile && layoutDirection == .rightToLeft ? .leading : .trailing,
           maxWidth: .infinity, inset: 0) {
            if packHomeFromChatProfile, let pack = selectedPack, homePack?.id == pack.id {
                chatAgentProfile(pack)
            } else if let pack = homePack, selectedPack?.id == pack.id {
                PackHomeView(pack: pack, client: model.client, snapshot: snapshot, partial: showingChatPreview,
                             members: members,
                             palette: palette,
                             reconnecting: streamUnavailable || reconnecting,
                             retrying: retryingConnection, retry: retryWatch, close: closePackHome,
                             closeLabel: packDetailsReturnToHome ? "Back to Chats" : "Back to chat",
                             signedOut: { await model.signOut() },
                             switchPack: { homeTab = .chats; openGlobalMenu() },
                             openLibrarian: { openLibrary(.librarian) },
                             openExternalConversations: session.device.role == "admin" ? { externalPack = pack } : nil,
                             openInboxEntry: { item in
                                 guard item.opensOnPhone, selectedPack?.id == pack.id, let snapshot,
                                       let thread = snapshot.threads.first(where: { $0.id == item.thread }),
                                       snapshot.events.contains(where: {
                                           $0.id == item.id && $0.thread == item.thread && $0.hidden != 1
                                       }) else { return }
                                 openChat(member: thread.owner, thread: thread.id, entry: item.id)
                                 homePack = nil
                             },
                             answerInboxEntry: { item, choice in
                                 guard ["member", "operator", "admin"].contains(session.device.role),
                                       selectedPack?.id == pack.id, let snapshot, let question = item.inlineQuestion,
                                       question.choices.contains(choice),
                                       PackInbox.items(in: snapshot).contains(where: {
                                           $0.id == item.id && $0.thread == item.thread && $0.inlineQuestion == question
                                       }) else { throw OwnerQuestionUnconfirmed() }
                                 try await answerQuestion(card: question.card, version: question.version,
                                                          answer: choice.answer, pack: pack.id)
                             },
                             reviewInboxEntry: { item, reviewed in
                                 try await reviewInboxEntry(item, pack: pack.id, reviewed: reviewed)
                             },
                             openTask: { item in
                                 guard selectedPack?.id == pack.id,
                                       let snapshot, let thread = snapshot.threads.first(where: { $0.id == item.thread }) else { return }
                                 let personal = personalThreads(in: snapshot)[thread.owner]?.id == thread.id
                                 let taskRecovery = item.recoverable && snapshot.tasks.contains { $0.id == item.id && $0.thread == thread.id }
                                 openChat(member: thread.owner, thread: thread.id, entry: personal && taskRecovery ? item.id : item.entry)
                                 homePack = nil
                             },
                             canManagePack: ["member", "operator", "admin"].contains(session.device.role),
                             changeColor: canCreatePack ? { color in
                                 let saved = try await workspaceCommand {
                                     try await model.client.setPackTheme(pack: pack.id, color: color)
                                 }
                                 guard saved == color else { throw WolfpackError.invalidResponse }
                                 syncPackColor(saved, pack: pack.id)
                             } : nil,
                             changeIcon: canCreatePack ? { icon in
                                 let saved = try await workspaceCommand {
                                     try await model.client.command("packIcon", [
                                         "pack": .string(pack.id), "icon": .string(icon),
                                     ], timeout: 12)
                                 }
                                 guard saved.bool == true else { throw WolfpackError.invalidResponse }
                                 syncPackIcon(icon, pack: pack.id)
                             } : nil,
                             canScheduleTasks: ["operator", "admin"].contains(session.device.role),
                             canAuthorizeMerges: ["operator", "admin"].contains(session.device.role),
                             refreshPack: {
                                 guard selectedPack?.id == pack.id else { return }
                                 do { try await refresh(pack.id, force: true) }
                                 catch WolfpackError.signedOut { await model.signOut() }
                                 catch { retryWatch() }
                             },
                             workspaceDraft: { thread in
                                 draftBinding(pack: pack.id, thread: thread).text
                             },
                             askAboutIssue: { agent, text, issue in
                                 guard selectedPack?.id == pack.id, let snapshot, session.device.role != "viewer",
                                       personalThreads(in: snapshot)[agent.id]?.id == agent.thread else { return false }
                                 try await queueMessage(pack: pack.id, thread: agent.thread, text: text, issue: issue)
                                 if selectedPack?.id == pack.id {
                                     openChat(member: agent.id, thread: agent.thread)
                                     homePack = nil
                                 }
                                 return true
                             },
                             openRoutineChat: { destination in
                                 guard selectedPack?.id == pack.id, let snapshot,
                                       personalThreads(in: snapshot)[destination.member]?.id == destination.thread else { return }
                                 openChat(member: destination.member, thread: destination.thread, entry: destination.entry)
                                 homePack = nil
                             },
                             openTeamChat: { thread, entry in
                                 guard selectedPack?.id == pack.id, let snapshot,
                                       let destination = snapshot.threads.first(where: { $0.id == thread }),
                                       members.contains(where: { $0.id == destination.owner }) else { return }
                                 let visibleEntry = entry.flatMap { id in
                                     snapshot.events.contains { $0.thread == thread && $0.id == id && $0.hidden != 1 } ? id : nil
                                 }
                                 openChat(member: destination.owner, thread: thread, entry: visibleEntry, catchUp: true)
                                 homePack = nil
                             },
                             editAgentProfile: session.device.role == "viewer" ? nil : { agentToEdit = $0 },
                             openAgentNotes: { member, kind in
                                 agentNote = .init(pack: pack, member: member, kind: kind)
                             },
                             addAgent: canAddAgent ? { setup = .agent(pack.id) } : nil,
                             editWorkspace: canCreatePack && snapshot.flatMap(PackWorkspaceSettings.init(snapshot:)) != nil
                                ? { openWorkspaceEditor(pack) } : nil,
                             changeRoster: canCreatePack ? { member, change in
                                 try await changeAgentRoster(pack: pack.id, member: member, change: change)
                             } : nil,
                             showingArchivedAgents: $showingArchivedAgents,
                             archiveFeedback: $archiveFeedback,
                             page: $homePage, teamProfile: $teamProfile)
                    .id(pack.id)
            }
        })
        .onChange(of: homePage) { _, page in
            if page != .team { teamProfile = nil }
        }
        .alert("Couldn’t open message", isPresented: Binding(
            get: { notificationError != nil }, set: { if !$0 { notificationError = nil } }
        )) { Button("OK", role: .cancel) {} } message: { Text(notificationError ?? "") }
        .alert("Chief handoff", isPresented: Binding(
            get: { chiefSourceError != nil }, set: { if !$0 { chiefSourceError = nil } }
        )) { Button("OK", role: .cancel) {} } message: { Text(chiefSourceError ?? "") }
        .modifier(WolfpackPanel(isPresented: $showsSettings, palette: palette, edge: .trailing, maxWidth: 520, inset: 0) {
            WolfpackSettings(theme: $theme, agentMessageBanners: $model.agentMessageBanners,
                             page: $settingsPage, preview: $settingsPreview, peoplePending: $peoplePending, palette: palette,
                             desktopConnected: desktopConnected, streamUnavailable: streamUnavailable,
                             retryingConnection: retryingConnection, retry: retryWatch, model: model,
                             canReviewPeople: session.device.role == "admin", close: { showsSettings = false })
        })
        .sheet(item: $externalPack) { pack in
            ExternalConversationsView(client: model.client, updates: externalUpdates, packID: pack.id, palette: palette,
                                      signedOut: { await model.signOut() }, forwardAttempts: $externalForwardAttempts)
                .id(pack.id)
        }
        .modifier(WolfpackPanel(isPresented: $showsLibrary, palette: palette, edge: .trailing, maxWidth: 690, inset: 0) {
            if let pack = selectedPack {
                let homebase = snapshot?.raw[.pack]?["workspace"]?["homebase"]?.string
                PackLibraryView(pack: pack, client: model.client, theme: theme, initialSection: librarySection,
                                canAsk: session.device.role != "viewer",
                                canEnableCleanup: ["operator", "admin"].contains(session.device.role),
                                historyRevision: libraryHistoryRevision,
                                workspaceHomebase: homebase,
                                editWorkspace: canCreatePack && snapshot.flatMap(PackWorkspaceSettings.init(snapshot:)) != nil
                                    ? { openWorkspaceEditor(pack) } : nil,
                                agents: members.filter { member in
                                    snapshot?.threads.contains { $0.owner == member.id && $0.peer == nil } == true
                                },
                                openAssignment: { thread in
                                    guard let owner = snapshot?.threads.first(where: { $0.id == thread })?.owner else { return }
                                    openChat(member: owner, thread: thread)
                                    homePack = nil
                                    showsLibrary = false
                                },
                                close: { showsLibrary = false })
                    .id([pack.id, homebase ?? "", librarySection.rawValue])
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { agentToEdit != nil }, set: { _ in }
        ), palette: palette, edge: .trailing, maxWidth: 540, inset: 0) {
            if let pack = selectedPack, let agent = agentToEdit {
                AgentProfileEditor(agent: agent, palette: palette, close: { agentToEdit = nil }) { changes in
                    do {
                        let receipt = try await model.client.saveAgentProfile(pack: pack.id, member: agent.id, changes: changes)
                        if receipt.conflicts.isEmpty { Task { try? await refresh(pack.id, force: true) } }
                        return receipt
                    } catch WolfpackError.signedOut {
                        await model.signOut()
                        throw WolfpackError.signedOut
                    }
                }
                .id(agent.id)
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { modelTarget != nil }, set: { if !$0 { modelTarget = nil } }
        ), palette: palette, edge: .trailing, maxWidth: 560, inset: 0) {
            if let target = modelTarget, let settings = modelSettings(target),
               let member = members.first(where: { $0.id == target.member }) {
                AgentModelsView(member: member, settings: settings, palette: palette,
                                canEdit: session.device.role != "viewer",
                                canEditReply: ["operator", "admin"].contains(session.device.role),
                                load: { provider in try await loadModelCatalog(target, provider: provider) },
                                apply: { change in try await applyModelChange(target, change: change) },
                                close: { modelTarget = nil })
                    .id(target.thread)
            } else {
                WolfpackLoading(palette: palette, status: "Agent unavailable",
                                actionTitle: "Close", action: { modelTarget = nil })
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(get: { agentNote != nil }, set: { _ in }),
                                palette: palette, edge: .trailing, maxWidth: 560, inset: 0) {
            if let target = agentNote {
                AgentNotesView(pack: target.pack, member: target.member, kind: target.kind, client: model.client,
                               palette: palette, canWrite: session.device.role != "viewer", signedOut: { await model.signOut() },
                               close: { agentNote = nil })
                    .id(target.pack.id + "/" + target.member.id + "/" + target.kind.rawValue)
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(get: { setup != nil }, set: { _ in }),
                                palette: palette, edge: .trailing, maxWidth: 540, inset: 0) {
            if let setup {
                PackSetupView(route: setup, palette: palette,
                              load: { try await setupCatalog(setup, provider: $0) },
                              submit: { try await submitSetup(setup, input: $0, request: $1) },
                              close: { self.setup = nil }).id(setup)
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(get: { workspaceEditor != nil }, set: { _ in }),
                                palette: palette, edge: .trailing, maxWidth: 560, inset: 0) {
            if let workspaceEditor {
                PackWorkspaceEditor(settings: workspaceEditor.original, palette: palette, close: { self.workspaceEditor = nil },
                                    folders: { path, markdown in
                    try await workspaceCommand { try await model.client.packWorkspaceFolder(path: path, markdown: markdown) }
                }, needsApproval: { folder in
                    try await workspaceCommand {
                        try await model.client.needsHomebaseApproval(pack: workspaceEditor.pack, expected: folder)
                    }
                }, reapprove: { folder in
                    try await workspaceCommand {
                        try await model.client.reapproveHomebase(pack: workspaceEditor.pack, expected: folder)
                    }
                }, preview: { workspace in
                    try await workspaceCommand { try await model.client.previewPackWorkspace(pack: workspaceEditor.pack, workspace: workspace) }
                }, save: { baseline, draft in
                    try await saveWorkspace(workspaceEditor.pack, baseline: baseline, draft: draft)
                })
                .id(workspaceEditor.pack)
            }
        })
        .overlay(alignment: .top) {
            if homePack == nil, setup == nil, workspaceEditor == nil, agentNote == nil,
               !showsChatDirectory, !showsSettings, !showsLibrary, !showsSavedMessages, model.agentMessageBanners,
               scenePhase == .active, let pack = selectedPack, let alert = messageAlerts.first {
                messageBanner(alert, pack: pack.id)
                    .id(alert.id)
                    .padding(.horizontal, 12)
                    .padding(.top, 6)
            }
        }
        .allowsHitTesting(openingPack == nil && model.notifications.destination == nil)
        .accessibilityHidden(openingPack != nil || model.notifications.destination != nil)
        .overlay {
            // Covers the previous chat from the tap, including a cold launch, until the message is ready.
            if let destination = model.notifications.destination {
                WolfpackLaunchScreen(status: loadError ?? (reconnecting || waitingForNotification == destination
                    ? "Waiting for a connection…" : "Opening message…"))
                    .overlay(alignment: .bottom) {
                        Button("Cancel", action: cancelNotificationOpening)
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            .padding(.horizontal, 18)
                            .frame(minHeight: 44)
                            .background(.regularMaterial, in: Capsule())
                            .buttonStyle(.plain)
                            .padding(.bottom, 24)
                    }
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape, cancelNotificationOpening)
                    .accessibilityIdentifier("notification-opening-screen")
                    .transition(.identity)
            } else if let openingPack, let pack = packs.first(where: { $0.id == openingPack }) {
                PackOpeningView(name: pack.name, palette: palette, error: packError,
                                retry: { requestPackSwitch(pack.id) }, close: dismissPackOpening)
            }
        }
        .onChange(of: model.notifications.destination, initial: true) { _, destination in
            guard destination != nil else { return }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .modifier(WolfpackLeadingSwipe(enabled: sizeClass == .compact && allowsPackNavigation
                                       && (homePack != nil || showsChatDirectory), action: moveUpPackNavigation))
        .onChange(of: model.agentMessageBanners) { _, enabled in
            if !enabled { messageAlerts.removeAll() }
        }
        .task(id: messageAlerts.first?.id) {
            guard let alert = messageAlerts.first else { return }
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            guard !Task.isCancelled else { return }
            dismissAlert(alert.id)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { model.drafts.flush() }
            if phase == .background {
                foregroundMessages = ForegroundMessages()
                messageAlerts.removeAll()
            }
        }
        .task(id: scenePhase != .background) {
            if scenePhase != .background { await model.notifications.sync(model.client) }
        }
        .task(id: notificationLoadTarget) {
            guard let destination = notificationLoadTarget else { return }
            if loadedPacks {
                await openNotification(destination)
            } else if loadError != nil {
                failNotification("Wolfpack couldn’t load the message. Check your connection and try again.")
            }
        }
        .task(id: reconnecting && snapshot != nil) {
            showsRecovery = false
            guard reconnecting && snapshot != nil else { return }
            do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
            if !Task.isCancelled { showsRecovery = true }
        }
        .task(id: watchKey) {
            guard watchKey != nil else { return }
            await restoreOutbox()
            if unreadLedger == nil {
                let saved = await model.startupCache.loadUnread(startupScope)
                guard !Task.isCancelled else { return }
                unreadLedger = saved ?? ChatUnreadLedger()
            }
            if readingPositions == nil {
                let saved = await model.startupCache.loadReading(startupScope)
                guard !Task.isCancelled else { return }
                readingPositions = saved ?? [:]
            }
            if lastThreadByPack == nil {
                let selections = await model.startupCache.loadSelections(startupScope)
                guard !Task.isCancelled else { return }
                lastThreadByPack = selections ?? [:]
            }
            guard !Task.isCancelled else { return }
            if loadedPacks, let id = selectedPack?.id {
                await watch(id)
            } else {
                await restoreChatPreview()
                guard !Task.isCancelled else { return }
                await openPacks()
            }
        }
        .task(id: unreadLedger) {
            if let unreadLedger { await model.startupCache.saveUnread(unreadLedger, in: startupScope) }
        }
        .task(id: readingPositions) {
            if let readingPositions { await model.startupCache.saveReading(readingPositions, in: startupScope) }
        }
        .task(id: lastThreadByPack) {
            if let lastThreadByPack { await model.startupCache.saveSelections(lastThreadByPack, in: startupScope) }
        }
        .task(id: previewKey) {
            guard let key = previewKey, let snapshot, let selectedPack,
                  let thread = snapshot.threads.first(where: { $0.id == key.thread }) else { return }
            if resumableThread(thread.id, in: snapshot) != nil { lastThreadByPack?[selectedPack.id] = thread.id }
            await model.startupCache.save(pack: selectedPack, thread: thread, snapshot: snapshot, in: startupScope)
        }
    }

    private var notificationLoadTarget: RemoteNotifications.Destination? {
        guard (loadedPacks || loadError != nil), scenePhase != .background,
              let destination = model.notifications.destination, destination.id != notificationReveal else { return nil }
        return destination
    }

    private var watchKey: String? {
        guard scenePhase != .background else { return nil }
        return (loadedPacks ? selectedPack?.id ?? "" : "") + "/" + String(connectionAttempt)
    }

    private var showsHome: Bool { navigationRoute != .chat }

    private var allowsPackNavigation: Bool { !showsHome && !pushMenuInMotion && !hasRootPanel }

    private var hasRootPanel: Bool {
        showsSettings || showsLibrary || showsSavedMessages || modelTarget != nil || setup != nil
            || workspaceEditor != nil || agentToEdit != nil || agentNote != nil || openingPack != nil
            || externalPack != nil
            || model.notifications.destination != nil
    }

    private var mainSurface: some View {
        PushMenuWorkspace(route: navigationRoute,
                          allowsDrag: scenePhase == .active && !hasRootPanel && homePack == nil && !showsChatDirectory,
                          request: pushMenuRequest, inMotion: $pushMenuInMotion,
                          setMenuOpen: setPushMenuOpen, gestureBegan: cancelPackSwitch,
                          menuBottomSurface: canCreatePack ? palette.surface : nil,
                          menu: globalMenu, chat: workspace)
        .background(palette.canvas.ignoresSafeArea())
    }

    private var globalMenu: some View {
        MobileHomeView(client: model.client, palette: palette, workOutbox: assignmentOutbox, admin: session.device.role == "admin",
                       canManage: canCreatePack, visible: showsHome, canNavigate: { showsHome && !pushMenuInMotion }, cachedPacks: packs,
                       startupCache: model.startupCache, startupScope: startupScope,
                       restoreCachedPacks: { cached in
                           guard !loadedPacks else { return }
                           let existing = Set(packs.map(\.id))
                           packs.append(contentsOf: cached.filter { !existing.contains($0.id) })
                       },
                       resumeCachedChat: showingChatPreview && member != nil ? { navigate(to: .chat) } : nil,
                       backToConversation: navigationRoute == .home ? nil : { pushMenuRequest = .init(destination: .close) },
                       unread: { pack, thread in unreadLedger?.count(pack: pack, thread: thread) ?? 0 },
                       pins: homePins,
                       setPin: { chat, pinned in
                           let pins = pinnedChatsBinding(pack: chat.pack)
                           if pinned { pins.wrappedValue.insert(chat.pinID) }
                           else { pins.wrappedValue.remove(chat.pinID) }
                       },
                       openChat: { try await openCenterChat($0, animateMenuSelection: true) },
                       openPack: { if showsHome && !pushMenuInMotion { requestPackSwitch($0) } },
                       updatePacks: { updated in
                           packs = updated
                           if let current = selectedPack, let fresh = updated.first(where: { $0.id == current.id }) {
                               selectedPack = fresh
                           }
                       },
                       createPack: { if showsHome && !pushMenuInMotion { setup = .pack } },
                       settings: { if showsHome && !pushMenuInMotion { settingsPage = .settings; showsSettings = true } },
                       signedOut: { await model.signOut() }, peoplePending: $peoplePending, tab: $homeTab)
    }

    @ViewBuilder private var workspace: some View {
        if member == nil || snapshot == nil {
            VStack(spacing: 0) {
                HStack {
                    Button(action: openGlobalMenu) { Label(homeTab.rawValue, systemImage: "chevron.left") }
                        .frame(minHeight: 44)
                    Spacer()
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .foregroundStyle(palette.accent)
                chatWorkspace
            }
            .background(palette.canvas)
        } else {
            chatWorkspace
        }
    }

    private func moveUpPackNavigation() {
        if homePack != nil {
            if let parent = homePage.parent { homePage = parent }
            else { closePackHome() }
        } else if showsChatDirectory {
            showsChatDirectory = false
        }
    }

    private func openActivityFromWidget() {
        model.opensActivity = nil
        cancelNotificationOpening()
        showsChatDirectory = false
        showsSettings = false
        showsLibrary = false
        homePack = nil
        homeTab = .work
        openGlobalMenu()
    }

    private func openGlobalMenu() {
        guard navigationRoute == .chat else { return }
        if member != nil && snapshot != nil {
            pushMenuRequest = .init(destination: .open)
        } else {
            setPushMenuOpen(true)
        }
    }

    private func navigate(to route: PushMenuRoute) {
        // An external navigation can supersede a gesture even when the route hasn't changed yet.
        pushMenuRequest = .init(destination: .synchronize)
        navigationRoute = route
    }

    private func setPushMenuOpen(_ open: Bool) {
        guard open else {
            if navigationRoute == .menu { navigationRoute = .chat }
            return
        }
        guard navigationRoute == .chat else { return }
        model.drafts.flush()
        cancelPackSwitch()
        cancelNotificationOpening()
        showsChatDirectory = false
        showsSavedMessages = false
        homePack = nil
        packDetailsReturnToHome = false
        navigationRoute = member != nil && snapshot != nil ? .menu : .home
    }

    private func closePackHome() {
        homePack = nil
        if packDetailsReturnToHome { openGlobalMenu() }
        packDetailsReturnToHome = false
    }

    private func openPackHome(_ pack: WolfpackKit.Pack, page: PackHomeView.Page = .overview,
                              returnToHome: Bool = false, profile: String? = nil) {
        teamProfile = profile
        packHomeFromChatProfile = profile != nil
        homePage = page
        homePack = pack
        packDetailsReturnToHome = returnToHome
        showsChatDirectory = false
        showingArchivedAgents = false
        archiveFeedback = nil
    }

    private func openLibrary(_ section: PackLibraryView.Section) {
        librarySection = section
        showsLibrary = true
    }

    private func reviewInboxEntry(_ item: PackInbox.Item, pack: String, reviewed: Bool) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer",
              item.category != .decision else { throw WolfpackError.invalidResponse }
        do {
            try await model.client.reviewInboxUpdate(pack: pack, event: item.id, reviewed: reviewed)
            try await refresh(pack, force: true)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func changeAgentRoster(pack id: String, member: String, change: AgentRosterChange) async throws -> AgentRosterReceipt {
        guard canCreatePack, selectedPack?.id == id else { throw WolfpackError.invalidResponse }
        model.drafts.flush()
        do {
            let receipt = try await model.client.changeAgentRoster(pack: id, member: member, change: change)
            if receipt.status == .archived {
                if let thread = lastThreadByPack?[id], snapshot?.threads.first(where: { $0.id == thread })?.owner == member {
                    lastThreadByPack?[id] = nil
                }
                if selectedPack?.id == id && self.member?.id == member {
                    selectedMember = members.first(where: { $0.id != member })?.id
                    selectedWorkThread = nil
                    chatLocation = nil
                    quoteTrail = []
                    searchResult = nil
                }
            }
            try await refresh(id, force: true)
            if receipt.status == .archived, homePack?.id == id, homePage == .team {
                archiveFeedback = nil
                showingArchivedAgents = true
            }
            return receipt
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func openWorkspaceEditor(_ pack: WolfpackKit.Pack) {
        guard canCreatePack, selectedPack?.id == pack.id, let snapshot,
              let settings = PackWorkspaceSettings(snapshot: snapshot) else { return }
        workspaceEditor = .init(pack: pack.id, original: settings)
    }

    private func workspaceCommand<T>(_ command: () async throws -> T) async throws -> T {
        do {
            return try await command()
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func saveWorkspace(_ id: String, baseline: PackWorkspaceSettings, draft: PackWorkspaceSettings) async throws -> PackWorkspaceReceipt {
        guard canCreatePack, selectedPack?.id == id else { throw WolfpackError.invalidResponse }
        let receipt = try await workspaceCommand {
            try await model.client.editPackWorkspace(pack: id, baseline: baseline, draft: draft)
        }
        guard selectedPack?.id == id else { return receipt }
        syncPackName(receipt.settings.name, pack: id)
        try? await workspaceCommand { try await refresh(id, force: true) }
        return receipt
    }

    private func syncPackColor(_ color: String, pack id: String) {
        guard let index = packs.firstIndex(where: { $0.id == id }), packs[index].colorTheme != color else { return }
        let pack = packs[index].colored(color)
        packs[index] = pack
        if selectedPack?.id == id { selectedPack = pack }
        if homePack?.id == id { homePack = pack }
    }

    private func syncPackIcon(_ icon: String, pack id: String) {
        guard let index = packs.firstIndex(where: { $0.id == id }), packs[index].icon != icon else { return }
        let pack = packs[index].withIcon(icon)
        packs[index] = pack
        if selectedPack?.id == id { selectedPack = pack }
        if homePack?.id == id { homePack = pack }
    }

    private func syncPackName(_ name: String, pack id: String) {
        guard let index = packs.firstIndex(where: { $0.id == id }), packs[index].name != name else { return }
        let pack = packs[index].renamed(name)
        packs[index] = pack
        if selectedPack?.id == id { selectedPack = pack }
        if homePack?.id == id { homePack = pack }
    }

    private func retryWatch() {
        guard !retryingConnection else { return }
        retryingConnection = true
        connectionAttempt += 1
    }

    @ViewBuilder private var chatWorkspace: some View {
        if let pack = selectedPack, let snapshot, let member {
            let timeline = PackTimeline(snapshot: snapshot, member: member, selectedThread: selectedWorkThread,
                                        receivedMessages: receivedMessages)
            let groups = PackChatGroups.groups(in: snapshot, members: members)
            let group = groups.first { $0.id == timeline.thread?.id }
            let unread = unreadLedger?.counts(pack: pack.id) ?? [:]
            let direct = personalThreads(in: snapshot)
            let unreadMembers = direct.compactMapValues { unread[$0.id] }
            let previewNeedsMessages = snapshot.raw["history"]?.string == "list"
            WolfpackChat(
                packName: pack.name, packIconURL: PackHome.iconURL(icon: pack.icon, server: model.client.config.api),
                members: members, member: member,
                group: group, groups: groups,
                model: group == nil ? timeline.model : nil,
                entries: timeline.entries(inGroup: group != nil) + outgoingEntries(pack: pack.id, thread: timeline.thread?.id),
                personalWork: group == nil ? timeline.personalWork : nil,
                draft: draftBinding(pack: pack.id, thread: timeline.thread?.id),
                theme: theme, packColor: pack.colorTheme, backTitle: homeTab.rawValue,
                canSend: session.device.role != "viewer" && timeline.thread != nil && timeline.thread?.surface == nil && !loadingOutbox,
                isReadOnly: session.device.role == "viewer",
                location: chatLocation, notificationReveal: notificationReveal, chatSwitcherEnabled: !showingChatPreview,
                navigationActive: !showsHome,
                unreadMembers: unreadMembers, unreadGroups: unread,
                chatDirectory: showingChatPreview ? nil : directorySource(in: snapshot, direct: direct, groups: groups),
                pinnedChats: showingChatPreview ? nil : pinnedChatsBinding(pack: pack.id),
                savedMessageIDs: savedMessageIDs(pack: pack.id, thread: timeline.thread?.id),
                visibilityEligibleIDs: Set(snapshot.events.filter { $0.thread == timeline.thread?.id && $0.kind == "text" && $0.hidden != 1 }.map(\.id)),
                hiddenMessages: snapshot.events.filter { $0.thread == timeline.thread?.id && $0.kind == "text" && $0.hidden == 1 }.reversed().compactMap { event in
                    guard let text = event.body["text"]?.string, !text.isEmpty else { return nil }
                    let sender = event.author == "owner" ? "You" : members.first(where: { $0.id == event.author })?.name ?? "Wolfpack"
                    return .init(id: event.id, sender: sender, text: text, thread: event.thread)
                },
                firstUnread: firstUnread(pack: pack.id, thread: timeline.thread?.id),
                readRevision: unreadReadRevision(pack: pack.id, thread: timeline.thread?.id, snapshot: snapshot),
                packSearch: showingChatPreview ? nil : packChatSearch(pack: pack, thread: timeline.thread?.id, snapshot: snapshot),
                earlier: showingChatPreview ? nil : earlierMessages(pack: pack.id, thread: timeline.thread?.id, in: snapshot),
                notice: loadError ?? outboxLoadError ?? (showingChatPreview ?
                    (previewNeedsMessages ? "Loading messages…" : (showsRecovery ? "Reconnecting…" : nil)) :
                    reconnecting ? (showsRecovery ? "Reconnecting…" : nil) : model.error)
                    ?? (!showingChatPreview && timeline.thread?.surface == "slack" ? "Slack conversation" : nil),
                preservesCachedPreviewGap: showingChatPreview && !previewNeedsMessages,
                retryConnection: showsRecovery || loadError != nil || outboxLoadError != nil ? { retryWatch() } : nil,
                showsChatDirectory: $showsChatDirectory,
                openSettings: {
                    settingsPage = .settings
                    settingsPreview = nil
                    showsSettings = true
                },
                openWolfProfile: chatProfileAction(pack: pack, timeline: timeline, isGroup: group != nil),
                actions: chatActions(pack: pack, timeline: timeline, isGroup: group != nil),
                notificationMessageVisible: { id in
                    guard let pending = model.notifications.destination, pending.id == id,
                          pending.pack == pack.id, pending.thread == timeline.thread?.id,
                          notificationReveal == id else { return }
                    cancelNotificationOpening()
                }
            )
            .environment(\.loadLinkPreview, { url in try? await model.client.linkPreview(pack: pack.id, url: url) })
            .chatPhotoCache(photos, pack: pack.id, thread: showingChatPreview ? nil : timeline.thread?.id)
            .environment(assignmentOutbox)
            .id(pack.id + "/" + (timeline.thread?.id ?? member.id))
            .task(id: historyTarget(pack: pack.id, thread: timeline.thread?.id, in: snapshot)) {
                await loadHistory(to: historyTarget(pack: pack.id, thread: timeline.thread?.id, in: snapshot))
            }
        } else if let loadError {
            WolfpackLoading(palette: palette, status: loadError,
                            actionTitle: "Retry", action: { connectionAttempt += 1 })
        } else if reconnecting {
            WolfpackLoading(palette: palette, status: "Reconnecting…",
                            actionTitle: "Retry now", action: { connectionAttempt += 1 })
        } else if loadedPacks && packs.isEmpty {
            PackSetupWelcome(palette: palette, actionTitle: canCreatePack ? "Create a Pack" : nil,
                             title: "No Packs yet",
                             detail: canCreatePack ? "Give your agents a place to work together." : "An operator can create a Pack on this server.",
                             action: { setup = .pack }, secondaryTitle: "Check for Packs", secondary: retryWatch)
        } else if snapshot == nil {
            WolfpackLoading(palette: palette, status: selectedPack.map { "Opening " + $0.name + "…" } ?? "Loading Packs…")
        } else if let pack = selectedPack {
            PackSetupWelcome(palette: palette, actionTitle: canAddAgent ? "Add an agent" : nil,
                             title: pack.name, detail: "This Pack has no agents yet.",
                             action: { setup = .agent(pack.id) }, secondaryTitle: "Pack details", secondary: { openPackHome(pack) })
        }
    }

    private func chatProfileAction(pack: WolfpackKit.Pack, timeline: PackTimeline, isGroup: Bool) -> (() -> Void)? {
        let wolf = timeline.member
        guard session.device.role != "viewer", !showingChatPreview, !isGroup, !wolf.isOutsideAgent,
              let thread = timeline.thread, thread.peer == nil, thread.surface == nil,
              personalThreads(in: timeline.snapshot)[wolf.id]?.id == thread.id,
              timeline.snapshot.agents.contains(where: { $0.id == wolf.id }) else { return nil }
        return {
            guard allowsPackNavigation, homePack == nil, !showsChatDirectory, !showingChatPreview,
                  selectedPack?.id == pack.id, let snapshot, let member, member.id == wolf.id,
                  PackTimeline(snapshot: snapshot, member: member, selectedThread: selectedWorkThread,
                               receivedMessages: []).thread?.id == thread.id,
                  personalThreads(in: snapshot)[wolf.id]?.id == thread.id,
                  snapshot.agents.contains(where: { $0.id == wolf.id }) else { return }
            openPackHome(pack, page: .team, profile: wolf.id)
        }
    }

    @ViewBuilder private func chatAgentProfile(_ pack: WolfpackKit.Pack) -> some View {
        if let snapshot, let agent = snapshot.agents.first(where: { $0.id == teamProfile }),
           let member = members.first(where: { $0.id == agent.id }) {
            ChatAgentProfile(agent: agent, member: member, pack: pack, server: model.client.config.api,
                             snapshot: snapshot, members: members, palette: palette, close: closePackHome,
                             details: session.device.role == "viewer" ? nil : { packHomeFromChatProfile = false })
        } else {
            ContentUnavailableView {
                Label("Profile unavailable", systemImage: "person.crop.circle")
            } actions: {
                Button("Back to chat", action: closePackHome)
            }
        }
    }

    private struct HistoryTarget: Hashable {
        let pack: String
        let thread: String
        let entry: String
    }

    private func earlierMessages(pack: String, thread: String?, in current: PackSnapshot) -> (() async -> Void)? {
        guard let thread, current.olderCursors[thread] != nil else { return nil }
        return {
            do {
                guard let value = try await model.client.olderMessages(pack: pack, thread: thread),
                      selectedPack?.id == pack, !showingChatPreview else { return }
                snapshot = value
            } catch WolfpackError.signedOut {
                await model.signOut()
            } catch {
                notificationError = "Earlier messages could not load. Try again."
            }
        }
    }

    private func historyTarget(pack: String, thread: String?, in current: PackSnapshot) -> HistoryTarget? {
        guard !showingChatPreview, let thread, current.olderCursors[thread] != nil, let entry = chatLocation?.entry,
              !current.events.contains(where: { $0.id == entry && $0.thread == thread }) else { return nil }
        return .init(pack: pack, thread: thread, entry: entry)
    }

    private func loadHistory(to target: HistoryTarget?) async {
        guard let target else { return }
        let loaded = try? await model.client.messages(pack: target.pack, thread: target.thread, through: target.entry)
        guard !Task.isCancelled, selectedPack?.id == target.pack, chatLocation?.entry == target.entry else { return }
        if let loaded, loaded.events.contains(where: { $0.id == target.entry && $0.thread == target.thread && $0.hidden != 1 }) {
            snapshot = loaded
        } else if chatLocation?.resumesReading == true {
            rememberReading(nil, pack: target.pack, thread: target.thread)
            chatLocation = firstUnread(pack: target.pack, thread: target.thread).map { .init(entry: $0, catchUp: true) }
        }
    }

    private func draftBinding(pack: String, thread: String?) -> Binding<WolfpackChatDraft> {
        guard let thread, session.device.role != "viewer" else { return .constant(.init()) }
        return model.drafts.binding(server: model.client.config.api, device: session.device.id, pack: pack, thread: thread)
    }

    private var pinScope: String {
        startupScope.file.deletingPathExtension().lastPathComponent + "/" + startupScope.role + "/"
    }

    private var homePins: [String: Set<String>] {
        let prefix = pinScope
        return Dictionary(chatPins.compactMap { key, pins in
            key.hasPrefix(prefix) ? (String(key.dropFirst(prefix.count)), pins) : nil
        }, uniquingKeysWith: { first, _ in first })
    }

    private func pinnedChatsBinding(pack: String) -> Binding<Set<String>> {
        let key = pinScope + pack
        return Binding {
            chatPins[key] ?? []
        } set: { pins in
            var all = chatPins
            all[key] = pins.isEmpty ? nil : pins
            if let data = try? JSONEncoder().encode(all) { savedChatPins = data }
        }
    }

    private var chatPins: [String: Set<String>] {
        (try? JSONDecoder().decode([String: Set<String>].self, from: savedChatPins)) ?? [:]
    }

    private func directorySource(in snapshot: PackSnapshot, direct: [String: ChatThread],
                                 groups: [WolfpackChatGroup]) -> WolfpackChatDirectorySource {
        let peopleByThread = Dictionary(direct.map { ($0.value.id, $0.key) }, uniquingKeysWith: { first, _ in first })
        let groupThreads = Set(groups.map(\.id))
        let visible = groupThreads.union(peopleByThread.keys)
        return .init(revision: snapshot.rev) {
            Dictionary(RecentChatMessage.latest(in: snapshot, threads: visible).map { thread, message in
                let prefix = groupThreads.contains(thread) || message.isOwner ? message.sender + ": " : ""
                let preview = WolfpackChatDirectorySource.Preview(text: prefix + message.text, date: message.date)
                return (peopleByThread[thread] ?? thread, preview)
            }, uniquingKeysWith: { first, _ in first })
        }
    }

    private func loadSavedMessageRefs() async {
        savedMessagesError = nil
        do {
            let messages = try await model.startupCache.loadSavedMessages(startupScope)
            if !Task.isCancelled { savedMessageRefs = messages }
        } catch {
            if !Task.isCancelled { savedMessagesError = "Couldn’t open saved messages. Try again." }
        }
    }

    private func savedMessageIDs(pack: String, thread: String?) -> Set<String> {
        Set((savedMessageRefs ?? []).lazy.filter { $0.id.pack == pack && $0.id.thread == thread }.map { $0.id.event })
    }

    private func savedMessageRows(pack: String, in snapshot: PackSnapshot) -> [SavedMessagesView.Row] {
        let references = (savedMessageRefs ?? []).filter { $0.id.pack == pack }
        guard !references.isEmpty else { return [] }
        let visible = SavedChatMessage.visibleEvents(in: snapshot, for: references)
        let people = Dictionary(members.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let groups = Dictionary(PackChatGroups.groups(in: snapshot, members: members).map {
            ($0.id, $0.members.map(\.name).joined(separator: ", "))
        }, uniquingKeysWith: { first, _ in first })
        let threads = Dictionary(snapshot.threads.map { ($0.id, $0.owner) }, uniquingKeysWith: { first, _ in first })
        return references.sorted { $0.savedAt > $1.savedAt }.map { item in
            guard let event = visible[item.id], let body = event.text else {
                return .init(saved: item, member: nil, destination: nil, sender: "Message unavailable",
                             excerpt: "The original message can no longer be opened.", searchText: "")
            }
            let member = people[event.author]
            let destination = groups[event.thread] ?? threads[event.thread].flatMap { people[$0]?.name }
            let excerpt = String(body.prefix(260)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return .init(saved: item, member: member, destination: destination,
                         sender: member?.name ?? event.outsideAgentName ?? "You",
                         excerpt: excerpt, searchText: body)
        }
    }

    private func openSavedMessage(_ item: SavedChatMessage) {
        guard selectedPack?.id == item.id.pack, let snapshot,
              SavedChatMessage.visibleEvents(in: snapshot, for: [item])[item.id] != nil,
              let thread = snapshot.threads.first(where: { $0.id == item.id.thread }) else {
            savedMessagesError = "This message is no longer available."
            return
        }
        showsSavedMessages = false
        showsChatDirectory = false
        homePack = nil
        openChat(member: thread.owner, thread: thread.id, entry: item.id.event)
    }

    private func setMessageVisibility(pack: String, thread: String, event: String, visible: Bool) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer",
              snapshot?.events.contains(where: { $0.id == event && $0.thread == thread && $0.kind == "text" }) == true
        else { throw WolfpackError.invalidResponse }
        do {
            _ = try await model.client.command("messageVisibility", [
                "pack": .string(pack), "thread": .string(thread), "id": .string(event), "visible": .bool(visible),
            ])
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch {
            guard case .snapshot(let current)? = try? await model.client.snapshot(pack: pack),
                  current.events.contains(where: { $0.id == event && $0.thread == thread && ($0.hidden != 1) == visible })
            else { throw error }
        }
        try? await refresh(pack, force: true)
    }

    private func setSavedMessage(_ item: SavedChatMessage, saved: Bool) async throws {
        guard savedMessageRefs != nil, let snapshot, selectedPack?.id == item.id.pack,
              !saved || SavedChatMessage.visibleEvents(in: snapshot, for: [item])[item.id] != nil else {
            throw WolfpackError.invalidResponse
        }
        guard changingSavedMessages.insert(item.id).inserted else { return }
        defer { changingSavedMessages.remove(item.id) }
        savedMessagesError = nil
        try await model.startupCache.setSavedMessage(item, saved: saved, in: startupScope)
        savedMessageRefs?.removeAll { $0.id == item.id }
        if saved { savedMessageRefs?.append(item) }
    }

    private func packChatSearch(pack: WolfpackKit.Pack, thread: String?, snapshot: PackSnapshot) -> WolfpackPackChatSearch {
        let people = members
        let preferences = Binding(
            get: { searchPreferences },
            set: { if selectedPack?.id == pack.id { searchPreferences = $0 } }
        )
        let returnAnchor = searchResult.flatMap { $0.thread == thread ? $0.entry : nil }
        let client = model.client
        let read: @Sendable () -> [WolfpackPackChatSearch.Message] = { PackChatSearch.messages(in: snapshot, members: people) }
        var remote: (@Sendable (String) async -> [WolfpackPackChatSearch.Message])?
        if !snapshot.olderCursors.isEmpty {
            let id = pack.id
            remote = { term in
                let matches: [ChatHistoryMatch]
                do { matches = try await client.searchMessages(pack: id, query: term) } catch { matches = [] }
                return PackChatSearch.messages(matching: matches, in: snapshot, members: people)
            }
        }
        return .init(revision: snapshot.rev, preferences: preferences, returnAnchor: returnAnchor, read: read, remote: remote) { thread, entry in
            guard selectedPack?.id == pack.id, let current = self.snapshot else { return false }
            let loaded = current.events.contains { $0.id == entry && $0.thread == thread && $0.hidden != 1 }
            guard loaded || current.olderCursors[thread] != nil else { return false }
            let direct = personalThreads(in: current).values.first { $0.id == thread }
            let group = PackChatGroups.groups(in: current, members: members).first { $0.id == thread }
            guard let owner = direct?.owner ?? group?.members.first?.id,
                  members.contains(where: { $0.id == owner }) else { return false }
            openChat(member: owner, thread: thread, entry: entry)
            searchResult = .init(thread: thread, entry: entry)
            return true
        }
    }

    private func prepareChiefHandoff(pack: String, thread: String?) -> WolfpackChat.Actions.PrepareChief? {
        guard !showingChatPreview, session.device.role == "admin", pack != chiefPack?.id, let thread else { return nil }
        return { quote in
            guard selectedPack?.id == pack else { return nil }
            let scope = outboxScope
            let discard: WolfpackChat.Actions.ChiefSend = {
                guard outboxScope.directory == scope.directory,
                      let saved = try await model.outbox.chiefDraft(pack: pack, thread: thread, event: quote.id, in: scope) else { return }
                let result = try await model.client.chiefIntakeRecovery(pack: pack, key: saved.key, cancel: true)
                try await finishChiefHandoff(saved, in: scope, receipt: result.receipt)
            }
            if let saved = try await model.outbox.chiefDraft(pack: pack, thread: thread, event: quote.id, in: scope) {
                let result = try? await model.client.chiefIntakeRecovery(pack: pack, key: saved.key)
                if result?.status == .cancelled {
                    try await model.outbox.finishChiefDraft(saved, in: scope)
                } else {
                    let receipt = result?.receipt
                    return .init(pendingNote: saved.note, delivered: receipt != nil, send: { _ in {
                        if let receipt { try await finishChiefHandoff(saved, in: scope, receipt: receipt) }
                        else { try await sendChiefHandoff(saved, in: scope) }
                    } }, discard: discard)
                }
            }
            guard let preview = try await model.client.chiefIntakeOptions(pack: pack, thread: thread, event: quote.id) else { return nil }
            guard preview.quote.id == quote.id, preview.quote.text == quote.text else {
                throw WolfpackError.server(status: 409, code: "This message changed. Close Send to agent and select it again.")
            }
            return .init(send: { note in
                let draft = ChiefHandoffDraft(pack: pack, thread: thread, event: quote.id, revision: preview.revision,
                                              key: UUID().uuidString, note: note)
                return { try await sendChiefHandoff(draft, in: scope) }
            }, discard: discard)
        }
    }

    private func sendChiefHandoff(_ draft: ChiefHandoffDraft, in scope: ChatOutboxStore.Scope) async throws {
        guard outboxScope.directory == scope.directory else { throw WolfpackError.signedOut }
        let saved = try await model.outbox.saveChiefDraft(draft, in: scope)
        guard saved.key == draft.key else {
            throw WolfpackError.server(status: 409, code: "An earlier forward is still pending. Reopen Send to agent to review it.")
        }
        let receipt = try await model.client.sendToChief(pack: saved.pack, thread: saved.thread, event: saved.event,
                                                        revision: saved.revision, key: saved.key, note: saved.note)
        try await finishChiefHandoff(saved, in: scope, receipt: receipt)
    }

    private func finishChiefHandoff(_ draft: ChiefHandoffDraft, in scope: ChatOutboxStore.Scope,
                                    receipt: CommandCenterHome.Target?) async throws {
        if let receipt, outboxScope.directory == scope.directory, selectedPack?.id == draft.pack {
            do { try await openCenterChat(receipt) }
            catch { chiefSourceError = "Chief received the message. Open Chief’s chat to see it."; return }
        }
        try await model.outbox.finishChiefDraft(draft, in: scope)
    }

    private func openForwardedQuote(_ quote: WolfpackChatEntry.Quote, reply: String, pack: String, sourceThread: String?) {
        if quote.crossPack == true {
            Task {
                do {
                    let original = try await model.client.chiefIntakeSource(event: reply)
                    if selectedPack?.id == pack { try await openCenterChat(original) }
                } catch { if selectedPack?.id == pack { chiefSourceError = error.localizedDescription } }
            }
            return
        }
        guard selectedPack?.id == pack, let snapshot, let thread = quote.thread else { return }
        let destination = ChatPosition(thread: thread, entry: quote.id)
        guard let target = quoteThread(at: destination, in: snapshot) else { return }
        var trail = quoteTrail
        if let sourceThread {
            let origin = ChatPosition(thread: sourceThread, entry: reply)
            if origin != destination, quoteThread(at: origin, in: snapshot) != nil { trail.append(origin) }
        }
        openChat(member: target.owner, thread: target.id, entry: destination.entry, quoteTrail: trail)
    }

    private func sideActions(pack: String, thread: String, revision: Int, returnIDs: [String]) -> SideSessionActions {
        let client = model.client
        let drafts = sideDrafts
        let maySend = session.device.role != "viewer"
        func current<T>(_ work: () async throws -> T) async throws -> T {
            guard selectedPack?.id == pack else { throw WolfpackError.invalidResponse }
            return try await workspaceCommand(work)
        }
        let start: SideSessionActions.Start = { text, draft in
            try await current { try await startSide(text, draft, pack: pack, thread: thread) }
            Task { try? await refresh(pack) }
        }
        let send: SideSessionActions.Send = { record, text in
            try await current {
                try await drafts.send(to: record.id, [text]) { key in
                    _ = try await client.sendMessage(pack: pack, thread: record.thread, text: text, key: key)
                }
            }
        }
        let end: SideSessionActions.End = { id, how in
            try await current { try await client.endSideSession(pack: pack, id: id, how: how) }
            Task { try? await refresh(pack) }
        }
        return .init(
            chat: pack + "/" + thread, revision: revision, drafts: drafts,
            list: { try await current { try await client.sideSessions(pack: pack, thread: thread, returnIDs: returnIDs) } },
            read: { id, from in try await current { try await client.sideRecord(pack: pack, id: id, from: from) } },
            start: maySend && pack != chiefPack?.id ? start : nil, send: maySend ? send : nil, end: maySend ? end : nil
        )
    }

    private func startSide(_ text: String, _ draft: WolfpackChatDraft, pack: String, thread: String) async throws {
        let client = model.client
        let quote = draft.quote?.id
        let mentions = AgentMentions.trimmed(draft.mentions, in: draft.text)
        let files = draft.attachments.compactMap { file in
            file.data.map { WolfpackClient.Upload(name: file.name, data: $0) }
        }
        var content = [text, quote ?? ""]
        content += mentions.map(\.member)
        content += draft.attachments.map(\.id)
        try await sideDrafts.send(to: thread, content) { key in
            if files.isEmpty {
                _ = try await client.sendMessage(pack: pack, thread: thread, text: text, replyTo: quote, key: key, mentions: mentions)
            } else {
                _ = try await client.sendAttachments(pack: pack, thread: thread, key: key, caption: text, replyTo: quote,
                                                     files: files, mentions: mentions)
            }
        }
    }

    private func chatActions(pack: WolfpackKit.Pack, timeline: PackTimeline, isGroup: Bool) -> WolfpackChat.Actions {
        let maySend = session.device.role != "viewer"
        let personal = personalThreads(in: timeline.snapshot)
        let source = timeline.thread
        let chatReturn = quoteReturnAction(pack: pack.id, snapshot: timeline.snapshot)
        let chiefHandoff = prepareChiefHandoff(pack: pack.id, thread: source?.id)
        let tagging: WolfpackChat.Actions.Tagging?
        if maySend, !showingChatPreview, timeline.snapshot.raw[.agentMentions]?.bool == true {
            let taggable = members.filter { isGroup || $0.id != source?.owner }
            tagging = .init(members: taggable) { text, mentions, attachments, quote, recipient in
                guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                try await queueMessage(pack: pack.id, thread: thread.id, text: text, quote: quote,
                                       attachments: attachments, groupRecipient: recipient, mentions: mentions)
            }
        } else { tagging = nil }
        let commands: WolfpackChat.Actions.Commands?
        if maySend, !showingChatPreview, let thread = source?.id {
            commands = .init(chat: pack.id + "/" + thread) {
                guard selectedPack?.id == pack.id else { throw WolfpackError.invalidResponse }
                return try await workspaceCommand { try await model.client.chatCommands(pack: pack.id, thread: thread) }
            }
        } else { commands = nil }
        let sides = isGroup || showingChatPreview || source?.peer != nil || source?.surface != nil ? nil
            : source.map { thread in
                let returnIDs = timeline.snapshot.events.compactMap { event -> String? in
                    guard event.thread == thread.id, event.kind == "outcome", event.hidden != 1 else { return nil }
                    return event.body["sideReturn"]?.string
                }
                return sideActions(pack: pack.id, thread: thread.id, revision: timeline.snapshot.rev, returnIDs: returnIDs)
            }
        let askPage: WolfpackChat.Actions.AskPage?
        let ownerPage: (@MainActor (String) async throws -> WolfpackOwnerPage)?
        if session.device.role == "admin", !isGroup, let source, source.peer == nil, source.surface == nil {
            askPage = { id, text, key in
                guard selectedPack?.id == pack.id else { throw WolfpackError.invalidResponse }
                return try await workspaceCommand {
                    try await model.client.askOwnerPage(pack: pack.id, thread: source.id, id: id, text: text, key: key)
                }
            }
            ownerPage = { id in
                guard selectedPack?.id == pack.id else { throw WolfpackError.invalidResponse }
                return try await workspaceCommand {
                    try await model.client.ownerPage(pack: pack.id, thread: source.id, id: id)
                }
            }
        } else {
            askPage = nil
            ownerPage = nil
        }
        return .init(
            selectMember: {
                homePack = nil
                openChat(member: $0.id, catchUp: true)
            },
            markRead: {
                guard selectedPack?.id == pack.id, let snapshot = self.snapshot, let member = self.member,
                      snapshot.rev == timeline.snapshot.rev,
                      let thread = PackTimeline(snapshot: snapshot, member: member, selectedThread: selectedWorkThread,
                                                receivedMessages: []).thread,
                      thread.id == timeline.thread?.id,
                      unreadReadRevision(pack: pack.id, thread: thread.id, snapshot: snapshot) != nil else { return }
                unreadLedger?.markRead(pack: pack.id, thread: thread.id)
            },
            rememberReading: showingChatPreview ? nil : { entry in
                // A covered viewport cannot write or clear its checkpoint. Snapshot and history validation still can.
                guard !showsHome, !pushMenuInMotion else { return }
                rememberReading(entry, pack: pack.id, thread: source?.id)
            },
            send: { text, quote in
                guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                try await queueMessage(pack: pack.id, thread: thread.id, text: text, quote: quote)
            },
            retrySend: maySend ? retrySend : nil,
            pauseSend: maySend ? pauseSend : nil,
            beginQueuedEdit: maySend ? beginQueuedEdit : nil,
            saveQueuedEdit: maySend ? saveQueuedEdit : nil,
            discardQueuedSend: maySend ? discardQueuedSend : nil,
            recover: maySend ? { recovery in
                guard let thread = timeline.thread else { return }
                try await recover(recovery, pack: pack.id, thread: thread.id)
            } : nil,
            setSavedMessage: showingChatPreview || savedMessageRefs == nil || source?.peer != nil ? nil : { event, saved in
                guard let source else { throw WolfpackError.invalidResponse }
                try await setSavedMessage(.init(id: .init(pack: pack.id, thread: source.id, event: event)), saved: saved)
            },
            setMessageVisibility: maySend && !showingChatPreview && source?.surface == nil && source?.peer == nil ? { event, visible in
                guard let source else { throw WolfpackError.invalidResponse }
                try await setMessageVisibility(pack: pack.id, thread: source.id, event: event, visible: visible)
            } : nil,
            react: !maySend || showingChatPreview || timeline.snapshot.raw[.messageReactions]?.array == nil ? nil : { event, emoji, present in
                guard let thread = timeline.thread else { return }
                Task { await react(pack: pack.id, thread: thread.id, event: event, emoji: emoji, present: present) }
            },
            askTeammate: isGroup || showingChatPreview ? nil : { text, teammate, failed in
                guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                try await queueMessage(pack: pack.id, thread: thread.id, text: text, recipient: teammate)
                if let failed {
                    outgoing.removeAll { $0.id == failed }
                    await model.outbox.remove([failed], from: outboxScope)
                }
            },
            handoffRecipients: maySend ? members.filter { member in
                personal[member.id].map { $0.id != source?.id } == true
            } : [],
            handoff: maySend && !showingChatPreview ? { quote, note, recipient in
                guard selectedPack?.id == pack.id, let snapshot, let source,
                      let event = snapshot.events.first(where: {
                          $0.id == quote.id && $0.thread == source.id && $0.kind == "text" && $0.hidden != 1
                      }),
                      let destination = personalThreads(in: snapshot)[recipient.id], destination.id != source.id else { return false }
                let linked = WolfpackChatEntry.Quote(id: event.id, sender: quote.sender, text: quote.text, thread: source.id)
                try await queueMessage(pack: pack.id, thread: destination.id, text: note, quote: linked)
                if selectedPack?.id == pack.id { openChat(member: recipient.id, thread: destination.id) }
                return true
            } : nil,
            askOwnerPage: askPage,
            readOwnerPage: ownerPage,
            prepareChiefHandoff: chiefHandoff,
            openQuote: { openForwardedQuote($0, reply: $1, pack: pack.id, sourceThread: source?.id) },
            returnToReply: chatReturn?.action,
            returnToReplyTitle: chatReturn?.title ?? "Back to reply",
            openConsultationReply: isGroup && !showingChatPreview ? { anchor, contact in
                guard let source else { return }
                openConsultationReply(pack: pack.id, thread: source.id, anchor: anchor, contact: contact)
            } : nil,
            choosePack: openGlobalMenu,
            openSavedMessages: showingChatPreview ? nil : { showsSavedMessages = true },
            openPackHome: showingChatPreview ? nil : { openPackHome(pack) },
            openPackTeam: showingChatPreview ? nil : { openPackHome(pack, page: .team) },
            openModels: showingChatPreview ? nil : source.flatMap { thread in
                personal[timeline.member.id]?.id == thread.id
                    && AgentModelSettings(snapshot: timeline.snapshot, member: thread.owner, thread: thread.id) != nil
                    ? { modelTarget = .init(pack: pack.id, member: thread.owner, thread: thread.id) } : nil
            },
            openLibrary: showingChatPreview ? nil : { openLibrary(.documents) },
            sendAttachments: session.device.role == "viewer" ? nil : { text, attachments, quote in
                guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                try await queueMessage(pack: pack.id, thread: thread.id, text: text, quote: quote, attachments: attachments)
            },
            createDesignReview: maySend && !showingChatPreview && timeline.snapshot.raw[.designReviewImports]?.bool == true
                ? source.flatMap { thread in
                    guard thread.surface == nil, thread.peer == nil else { return nil }
                    return { files, request, recipient in
                        try await createDesignReview(pack: pack.id, thread: thread.id, request: request,
                                                     recipient: recipient, files: files)
                    }
                } : nil,
            readAttachment: showingChatPreview ? nil : { event, hash in
                guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                return try await model.client.readAttachment(pack: pack.id, thread: thread.id, event: event, hash: hash)
            },
            addInstruction: session.device.role == "viewer" ? nil : { task, text in
                guard let thread = timeline.thread else { throw TaskInstructionUnavailable() }
                return try await addInstruction(pack: pack.id, thread: thread.id, task: task, text: text)
            },
            answerQuestion: session.device.role == "viewer" ? nil : { question, answer in
                try await answerQuestion(question, answer: answer, pack: pack.id)
            },
            stopQuestion: session.device.role == "viewer" ? nil : { question in
                try await stopQuestion(question, pack: pack.id)
            },
            readDesign: showingChatPreview ? nil : { decision, variant in
                try await readDesignImage(decision, variant: variant, pack: pack.id)
            },
            submitDesign: maySend && !showingChatPreview ? { decision, answer in
                try await submitDesignDecision(decision, answer: answer, pack: pack.id)
            } : nil,
            decideAssignment: ["operator", "admin"].contains(session.device.role) ? { id, decision in
                try await decideAssignment(id, decision: decision, pack: pack.id)
            } : nil,
            openAssignment: { id in
                guard selectedPack?.id == pack.id,
                      let task = snapshot?.tasks.first(where: { $0.id == id }),
                      let thread = snapshot?.threads.first(where: { $0.id == task.thread }) else { return }
                openChat(member: thread.owner, thread: thread.id)
            },
            handOffAssignment: !showingChatPreview && ["operator", "admin"].contains(session.device.role) ? { attempt, note in
                try await model.client.handOffAssignment(pack: pack.id, attempt: attempt, note: note)
                try? await refresh(pack.id, force: true)
            } : nil,
            stopAssignment: session.device.role != "viewer" && !showingChatPreview ? { id, attempt in
                guard let thread = timeline.thread?.id else { throw TaskInstructionUnavailable() }
                do {
                    try await model.client.stopAssignment(pack: pack.id, thread: thread, id: id, attempt: attempt)
                } catch {
                    try? await refresh(pack.id, force: true)
                    guard selectedPack?.id == pack.id, let snapshot, attempt.recorded(id: id, thread: thread, in: snapshot)
                    else { throw error }
                    return
                }
                try? await refresh(pack.id, force: true)
            } : nil,
            selectGroup: { group in
                homePack = nil
                guard let snapshot, selectedPack?.id == pack.id,
                      let current = PackChatGroups.groups(in: snapshot, members: members).first(where: { $0.id == group.id }),
                      let coordinator = current.members.first else { return }
                openChat(member: coordinator.id, thread: current.id, catchUp: true)
            },
            createGroup: maySend && !showingChatPreview && members.count >= 2 ? { roster, title, request in
                try await createGroup(pack: pack.id, roster: roster, title: title, request: request)
            } : nil,
            nameGroups: timeline.snapshot.raw[.groupNames]?.bool == true,
            renameGroup: maySend && !showingChatPreview && timeline.snapshot.raw[.groupNames]?.bool == true ? { group, title in
                try await renameGroup(pack: pack.id, group: group, title: title)
            } : nil,
            sendToGroupMember: maySend && isGroup && timeline.snapshot.raw[.groupRecipients]?.bool == true
                ? { text, attachments, quote, recipient in
                    guard let thread = timeline.thread else { throw WolfpackError.invalidResponse }
                    try await queueMessage(pack: pack.id, thread: thread.id, text: text,
                                           quote: quote, attachments: attachments, groupRecipient: recipient)
                } : nil,
            groupRoom: isGroup && !showingChatPreview ? groupRoomActions(pack: pack.id, thread: timeline.thread?.id) : nil,
            tagging: tagging,
            commands: commands,
            sides: sides
        )
    }

    private func groupRoomActions(pack: String, thread: String?) -> WolfpackGroupRoomActions? {
        guard let thread else { return nil }
        let role = session.device.role
        func run<T>(_ action: () async throws -> T) async throws -> T {
            do {
                let result = try await action()
                try? await refresh(pack, force: true)
                return result
            } catch WolfpackError.signedOut {
                await model.signOut()
                throw WolfpackError.signedOut
            }
        }
        return .init(
            setFormat: role == "viewer" ? nil : { format in
                _ = try await run { try await model.client.groupFormat(pack: pack, thread: thread, format: format) }
            },
            invite: ["operator", "admin"].contains(role) ? { label, trust, disclosure in
                try await run {
                    try await model.client.groupGuestInvite(pack: pack, thread: thread, label: label,
                                                            trust: trust, disclosure: disclosure)
                }
            } : nil,
            endGuest: role == "viewer" ? nil : { guest in
                _ = try await run { try await model.client.groupGuestEnd(pack: pack, guest: guest) }
            }
        )
    }

    private func createGroup(pack: String, roster: [String], title: String, request: String) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer",
              Set(roster).isSubset(of: members.map(\.id)) else { throw WolfpackError.invalidResponse }
        do {
            let thread = try await model.client.createGroup(pack: pack, members: roster, title: title, request: request)
            guard case .snapshot(let value) = try await model.client.snapshot(pack: pack) else {
                throw WolfpackError.invalidResponse
            }
            guard selectedPack?.id == pack else { return }
            if snapshot == nil || value.rev > (snapshot?.rev ?? 0) {
                snapshot = value
                reconcileOutgoing(pack: pack, snapshot: value)
            }
            guard let snapshot, let group = PackChatGroups.groups(in: snapshot, members: members).first(where: { $0.id == thread }),
                  let coordinator = group.members.first else { throw WolfpackError.invalidResponse }
            openChat(member: coordinator.id, thread: thread)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func renameGroup(pack: String, group: WolfpackChatGroup, title: String) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer",
              let snapshot, PackChatGroups.groups(in: snapshot, members: members).contains(where: { $0.id == group.id })
        else { throw WolfpackError.invalidResponse }
        do {
            var failure: (any Error)?
            do {
                try await model.client.renameGroup(pack: pack, thread: group.id, title: title, previous: group.title)
            } catch WolfpackError.signedOut {
                throw WolfpackError.signedOut
            } catch {
                failure = error
            }
            try await refresh(pack, force: true)
            guard selectedPack?.id == pack else { return }
            if let current = self.snapshot, PackChatGroups.groups(in: current, members: members)
                .contains(where: { $0.id == group.id && $0.title == title }) { return }
            throw failure ?? WolfpackError.invalidResponse
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func messageBanner(_ alert: ForegroundMessages.Alert, pack: String) -> some View {
        HStack(spacing: 0) {
            Button {
                guard selectedPack?.id == pack else { return }
                dismissAlert(alert.id)
                model.notifications.destination = .init(pack: pack, thread: alert.thread, event: alert.id)
            } label: {
                HStack {
                    Label("New message from \(alert.sender)", systemImage: "bubble.left")
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right").accessibilityHidden(true)
                }
                .padding(.leading, 12)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("New message from \(alert.sender)")
            .accessibilityIdentifier("foreground-message-alert")
            Button { dismissAlert(alert.id) } label: {
                Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Dismiss message alert")
        }
        .buttonStyle(.plain)
        .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
        .foregroundStyle(palette.ink)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line).allowsHitTesting(false) }
        .shadow(radius: 3, y: 2)
        .modifier(BannerDismissGesture { dismissAlert(alert.id) })
    }

    private func dismissAlert(_ id: String) {
        messageAlerts.removeAll { $0.id == id }
    }

    private var members: [WolfpackMember] {
        snapshot?.agents.map(WolfpackMember.init(agent:)) ?? []
    }

    private var member: WolfpackMember? {
        members.first { $0.id == selectedMember } ?? members.first
    }

    private func restoreChatPreview() async {
        guard !checkedChatPreview else { return }
        let cached = await model.startupCache.load(startupScope)
        guard !Task.isCancelled, !checkedChatPreview else { return }
        checkedChatPreview = true
        guard let cached, selectedPack == nil, model.notifications.destination == nil else { return }
        let full = await model.startupCache.loadSnapshot(pack: cached.pack.id, in: startupScope)
        // A notification arriving during startup takes precedence over the last-viewed chat.
        guard !Task.isCancelled, selectedPack == nil, model.notifications.destination == nil else { return }
        if !packs.contains(where: { $0.id == cached.pack.id }) { packs.append(cached.pack) }
        selectedPack = cached.pack
        if session.device.role == "admin", cached.pack.id == Self.chiefPackID { chiefPack = cached.pack }
        snapshot = full.flatMap { value in value.threads.contains { $0.id == cached.thread.id } ? value : nil } ?? cached.snapshot
        selectedMember = cached.thread.owner
        selectedWorkThread = cached.thread.id
        if lastThreadByPack?[cached.pack.id] == nil { lastThreadByPack?[cached.pack.id] = cached.thread.id }
        chatLocation = readingLocation(pack: cached.pack.id, thread: cached.thread.id)
        showingChatPreview = true
        streamUnavailable = true
    }

    private func discardChatPreview() async {
        guard showingChatPreview else { return }
        snapshot = nil
        showingChatPreview = false
        await model.startupCache.clear(startupScope)
    }

    private func openPacks() async {
        var delay = 1
        loadError = nil
        while !Task.isCancelled {
            do {
                let available = try await model.client.packs()
                guard !Task.isCancelled else { return }
                packs = available
                let activePacks = Set(available.map(\.id))
                unreadLedger?.retain(packs: activePacks)
                readingPositions = readingPositions?.filter { activePacks.contains($0.key) }
                lastThreadByPack = lastThreadByPack?.filter {
                    activePacks.contains($0.key) || (session.device.role == "admin" && ($0.key == Self.chiefPackID || $0.key == workshopCostPack?.id))
                }
                if let selected = selectedPack, let updated = available.first(where: { $0.id == selected.id }) {
                    selectedPack = updated
                } else if let selected = selectedPack, session.device.role == "admin",
                          selected.id == chiefPack?.id || selected.id == workshopCostPack?.id {
                    // The owner can open verified cost-evidence chats outside the project directory.
                } else {
                    await discardChatPreview()
                    guard !Task.isCancelled else { return }
                    selectedPack = nil
                    selectedMember = nil
                    selectedWorkThread = nil
                    quoteTrail = []
                    searchResult = nil
                    if let first = packs.first { selectPack(first.id) }
                }
                reconnecting = false
                loadedPacks = true
                retryingConnection = false
                return
            } catch WolfpackError.signedOut {
                await model.signOut()
                return
            } catch {
                guard !Task.isCancelled else { return }
                if let problem = error as? WolfpackError, !problem.isTransientConnectionFailure {
                    await discardChatPreview()
                    guard !Task.isCancelled else { return }
                    loadError = problem.localizedDescription
                    reconnecting = false
                    return
                }
                reconnecting = true
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(delay * 2, 8)
            }
        }
    }

    private func setupCatalog(_ route: PackSetupRoute, provider: ModelProvider) async throws -> AgentModelCatalog {
        guard case .agent(let pack) = route else { throw WolfpackError.invalidResponse }
        do {
            return try await model.client.agentModelCatalog(pack: pack, provider: provider)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func submitSetup(_ route: PackSetupRoute, input: PackSetupInput, request: String) async throws {
        guard setup == route else { throw WolfpackError.invalidResponse }
        do {
            switch (route, input) {
            case (.pack, .pack(let name, let repository, let instructions)) where canCreatePack:
                let id = try await model.client.createPack(name: name, repository: repository,
                                                           instructions: instructions, request: request)
                do {
                    let available = try await model.client.packs()
                    guard available.contains(where: { $0.id == id }),
                          case .snapshot(let value) = try await model.client.snapshot(pack: id) else {
                        throw WolfpackError.invalidResponse
                    }
                    guard setup == route else { return }
                    packs = available
                    loadedPacks = true
                    selectPack(id, initialSnapshot: value)
                    setup = .agent(id)
                } catch WolfpackError.signedOut {
                    throw WolfpackError.signedOut
                } catch {
                    throw WolfpackError.invalidResponse
                }
            case (.agent(let pack), .agent(let name, let instructions, let binding))
                where canAddAgent && selectedPack?.id == pack:
                let thread = try await model.client.createAgent(pack: pack, name: name, instructions: instructions,
                                                                binding: binding, request: request)
                do {
                    guard case .snapshot(let value) = try await model.client.snapshot(pack: pack),
                          let member = value.threads.first(where: { $0.id == thread })?.owner,
                          value.agents.contains(where: { $0.id == member }) else { throw WolfpackError.invalidResponse }
                    guard setup == route, selectedPack?.id == pack else { return }
                    if snapshot?.threads.contains(where: { $0.id == thread }) != true {
                        snapshot = value
                        reconcileOutgoing(pack: pack, snapshot: value)
                    }
                    openChat(member: member, thread: thread)
                    homePack = nil
                    setup = nil
                } catch WolfpackError.signedOut {
                    throw WolfpackError.signedOut
                } catch {
                    throw WolfpackError.invalidResponse
                }
            default:
                throw WolfpackError.invalidResponse
            }
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func requestPackSwitch(_ id: String) {
        cancelNotificationOpening()
        guard let pack = packs.first(where: { $0.id == id }) else { return }
        packSwitchAttempt += 1
        if id == selectedPack?.id, snapshot != nil, !showingChatPreview {
            finishPackSwitch(pack)
            return
        }
        packError = nil
        openingPack = id
    }

    private func loadPackForSwitch(_ id: String, attempt: Int) async {
        if id != selectedPack?.id, let pack = packs.first(where: { $0.id == id }) {
            var first = await model.startupCache.loadSnapshot(pack: id, in: startupScope)
            if first == nil, !Task.isCancelled, openingPack == id, packSwitchAttempt == attempt {
                first = try? await model.client.chatList(pack: id)
            }
            if let first, !Task.isCancelled, openingPack == id, packSwitchAttempt == attempt, id != selectedPack?.id {
                selectPack(id, initialSnapshot: first, initialPreview: true)
                finishPackSwitch(pack)
                return
            }
        }
        do {
            let result = try await model.client.snapshot(pack: id, rev: nil)
            guard !Task.isCancelled, openingPack == id, packSwitchAttempt == attempt else { return }
            guard case .snapshot(let value) = result else { throw WolfpackError.invalidResponse }
            guard let pack = packs.first(where: { $0.id == id }) else { throw WolfpackError.invalidResponse }
            if id == selectedPack?.id {
                snapshot = value
                showingChatPreview = false
                unreadLedger?.receive(pack: id, snapshot: value)
                reconcileOutgoing(pack: id, snapshot: value)
            } else {
                selectPack(id, initialSnapshot: value)
            }
            finishPackSwitch(pack)
        } catch WolfpackError.signedOut {
            guard !Task.isCancelled, openingPack == id, packSwitchAttempt == attempt else { return }
            await model.signOut()
        } catch {
            guard !Task.isCancelled, openingPack == id, packSwitchAttempt == attempt else { return }
            packError = packOpeningFailure(error)
        }
    }

    private func packOpeningFailure(_ error: Error) -> String {
        switch error as? WolfpackError {
        case .unreachable:
            return "The server didn’t respond. Check your connection, then try again."
        case .server(_, "remote_disabled"):
            return "Remote access is off. Open Wolfpack on the server’s Mac or ask an administrator."
        case .server(403, _):
            return "This device can’t open the Pack. Check access with your administrator."
        default:
            return "The Pack couldn’t load. Try again."
        }
    }

    private func cancelPackSwitch() {
        openingPack = nil
        packError = nil
        packSwitchAttempt += 1
    }

    private func dismissPackOpening() {
        cancelPackSwitch()
    }

    private func finishPackSwitch(_ pack: WolfpackKit.Pack) {
        openingPack = nil
        packError = nil
        showsChatDirectory = false
        navigate(to: .chat)
        openPackHome(pack, returnToHome: true)
    }

    private func selectPack(_ id: String, initialSnapshot: PackSnapshot? = nil, initialPreview: Bool = false) {
        guard selectedPack?.id != id, let pack = packs.first(where: { $0.id == id }) ?? (chiefPack?.id == id ? chiefPack : nil) ?? (workshopCostPack?.id == id ? workshopCostPack : nil) else { return }
        model.drafts.flush()
        showsChatDirectory = false
        showsSavedMessages = false
        if let current = selectedPack?.id, let snapshot, let member,
           let thread = PackTimeline(snapshot: snapshot, member: member, selectedThread: selectedWorkThread,
                                     receivedMessages: []).thread, resumableThread(thread.id, in: snapshot) != nil,
           !showsHome {
            lastThreadByPack?[current] = thread.id
        }
        modelTarget = nil
        workspaceEditor = nil
        homePack = nil
        snapshot = initialSnapshot
        showingChatPreview = initialPreview
        if let initialSnapshot, !initialPreview {
            unreadLedger?.receive(pack: id, snapshot: initialSnapshot)
            reconcileOutgoing(pack: id, snapshot: initialSnapshot)
        }
        let previous = initialSnapshot.flatMap { value in
            (lastThreadByPack?[id]).flatMap { resumableThread($0, in: value) }
        }
        selectedMember = previous?.owner
        selectedWorkThread = previous?.id
        if !initialPreview, initialSnapshot != nil, previous == nil { lastThreadByPack?[id] = nil }
        let direct = previous?.id ?? initialSnapshot.flatMap { value in member.flatMap { personalThreads(in: value)[$0.id]?.id } }
        chatLocation = readingLocation(pack: id, thread: direct)
        quoteTrail = []
        searchPreferences = .init()
        searchResult = nil
        foregroundMessages = ForegroundMessages()
        messageAlerts.removeAll()
        loadError = nil
        reconnecting = false
        selectedPack = pack
    }

    private func resumableThread(_ id: String, in value: PackSnapshot) -> ChatThread? {
        guard let thread = value.threads.first(where: { $0.id == id && $0.peer == nil && $0.surface == nil }),
              value.agents.contains(where: { $0.id == thread.owner }) else { return nil }
        if personalThreads(in: value)[thread.owner]?.id == id { return thread }
        let roster = value.agents.map(WolfpackMember.init(agent:))
        return PackChatGroups.groups(in: value, members: roster).contains(where: { $0.id == id }) ? thread : nil
    }

    private func openCenterChat(_ target: CommandCenterHome.Target, animateMenuSelection: Bool = false) async throws {
        if animateMenuSelection && (!showsHome || pushMenuInMotion) { throw CancellationError() }
        cancelPackSwitch()
        let attempt = packSwitchAttempt
        let openingTab = homeTab
        let result: SnapshotResult
        var preview = false
        // An ordinary menu selection can use the authorized, locally available
        // transcript immediately. Deep links and special evidence destinations
        // continue to validate their exact destination with a live response.
        let previewAllowed = animateMenuSelection && target.event == nil && loadError == nil &&
            (packs.contains { $0.id == target.pack } ||
             (session.device.role == "admin" && target.pack == Self.chiefPackID))
        do {
            if previewAllowed, selectedPack?.id == target.pack, let current = snapshot,
               resumableThread(target.thread, in: current) != nil {
                result = .snapshot(current)
                preview = showingChatPreview
            } else if previewAllowed,
                      let cached = await model.startupCache.loadSnapshot(pack: target.pack, in: startupScope),
                      resumableThread(target.thread, in: cached) != nil {
                result = .snapshot(cached)
                preview = true
            } else {
                try Task.checkCancellation()
                if previewAllowed, let list = try await model.client.chatList(pack: target.pack, timeout: 15),
                   resumableThread(target.thread, in: list) != nil {
                    result = .snapshot(list)
                    preview = true
                } else {
                    try Task.checkCancellation()
                    result = try await model.client.snapshot(pack: target.pack)
                }
            }
        } catch {
            if animateMenuSelection, packSwitchAttempt != attempt || homeTab != openingTab { throw CancellationError() }
            guard !Task.isCancelled, packSwitchAttempt == attempt else { return }
            throw error
        }
        if animateMenuSelection, packSwitchAttempt != attempt || homeTab != openingTab { throw CancellationError() }
        guard !Task.isCancelled, packSwitchAttempt == attempt else { return }
        if animateMenuSelection && (!showsHome || pushMenuInMotion) { throw CancellationError() }
        guard case .snapshot(let value) = result,
              let thread = value.threads.first(where: { $0.id == target.thread }),
              value.agents.contains(where: { $0.id == thread.owner }) else { throw WolfpackError.invalidResponse }
        if !packs.contains(where: { $0.id == target.pack }) {
            guard session.device.role == "admin" else { throw WolfpackError.invalidResponse }
            if target.pack == Self.chiefPackID, value.raw[.pack]?["name"]?.string == "Command Center" {
                chiefPack = .init(id: target.pack, name: "Command Center")
            } else {
                let cost = try await model.client.commandCenterCost()
                guard !Task.isCancelled, packSwitchAttempt == attempt,
                      !animateMenuSelection || homeTab == openingTab else { throw CancellationError() }
                // The aggregate cost endpoint authorizes exact Meter or recorded Gauge destinations.
                let meter = cost.meter?.target.pack == target.pack && cost.meter?.target.thread == target.thread
                let evaluation = cost.evaluations?.contains { $0.target.pack == target.pack && $0.target.thread == target.thread } == true
                guard meter || evaluation,
                      let name = value.raw[.pack]?["name"]?.string else { throw WolfpackError.invalidResponse }
                workshopCostPack = .init(id: target.pack, name: name)
            }
        }
        if selectedPack?.id == target.pack {
            snapshot = value
            showingChatPreview = preview
            if preview {
                retryWatch()
            } else {
                unreadLedger?.receive(pack: target.pack, snapshot: value)
                reconcileOutgoing(pack: target.pack, snapshot: value)
            }
        } else {
            selectPack(target.pack, initialSnapshot: value, initialPreview: preview)
        }
        guard selectedPack?.id == target.pack else { throw WolfpackError.invalidResponse }
        homePack = nil
        openChat(member: thread.owner, thread: thread.id, entry: target.event, catchUp: true, updateNavigationRoute: false)
        // Prepare the transcript offscreen; only the presentation position animates.
        if animateMenuSelection, navigationRoute == .menu {
            pushMenuRequest = .init(destination: .close)
        } else {
            navigate(to: .chat)
        }
    }

    private func openNotification(_ destination: RemoteNotifications.Destination) async {
        var delay = 1
        while !Task.isCancelled, model.notifications.destination == destination {
            do {
                if !packs.contains(where: { $0.id == destination.pack }),
                   !(session.device.role == "admin" && destination.pack == Self.chiefPackID) {
                    let available = try await model.client.packs()
                    guard !Task.isCancelled, model.notifications.destination == destination else { return }
                    packs = available
                    guard available.contains(where: { $0.id == destination.pack }) else {
                        failNotification("This Pack is no longer available on your device.")
                        return
                    }
                }
                let result = try await model.client.snapshot(pack: destination.pack)
                guard !Task.isCancelled, model.notifications.destination == destination else { return }
                guard case .snapshot(var value) = result else {
                    failNotification("This conversation could not be loaded.")
                    return
                }
                // An older message needs its history page before the chat can open on it.
                if let event = destination.event, value.olderCursors[destination.thread] != nil,
                   !value.events.contains(where: { $0.id == event && $0.thread == destination.thread }) {
                    do {
                        if let loaded = try await model.client.messages(pack: destination.pack, thread: destination.thread, through: event) {
                            value = loaded
                        }
                    } catch let error as WolfpackError where error == .signedOut || error.isTransientConnectionFailure {
                        throw error
                    } catch {}
                    guard !Task.isCancelled, model.notifications.destination == destination else { return }
                }
                openNotificationMessage(destination, in: value)
                return
            } catch WolfpackError.signedOut {
                guard !Task.isCancelled, model.notifications.destination == destination else { return }
                await model.signOut()
                return
            } catch {
                guard !Task.isCancelled, model.notifications.destination == destination else { return }
                guard (error as? WolfpackError)?.isTransientConnectionFailure == true else {
                    failNotification("This conversation is no longer available. Check Pack access and try again.")
                    return
                }
                waitingForNotification = destination
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(delay * 2, 8)
            }
        }
    }

    private func failNotification(_ message: String) {
        cancelNotificationOpening()
        notificationError = message
    }

    private func openNotificationMessage(_ destination: RemoteNotifications.Destination, in value: PackSnapshot) {
        guard let thread = value.threads.first(where: { $0.id == destination.thread }), thread.peer == nil,
              value.agents.contains(where: { $0.id == thread.owner }) else {
            failNotification("This chat is no longer available.")
            return
        }
        if !packs.contains(where: { $0.id == destination.pack }) {
            guard session.device.role == "admin", value.raw[.pack]?["name"]?.string == "Command Center" else {
                failNotification("This Pack is no longer available.")
                return
            }
            chiefPack = .init(id: destination.pack, name: "Command Center")
        }
        let entry: String?
        if let event = destination.event {
            guard let found = value.notificationMessageID(thread: thread.id, event: event) else {
                failNotification("This message is no longer available or could not be loaded.")
                return
            }
            entry = found
        } else {
            entry = nil
        }
        if selectedPack?.id == destination.pack {
            snapshot = value
            showingChatPreview = false
            unreadLedger?.receive(pack: destination.pack, snapshot: value)
            reconcileOutgoing(pack: destination.pack, snapshot: value)
        } else {
            selectPack(destination.pack, initialSnapshot: value)
        }
        cancelPackSwitch()
        showsChatDirectory = false
        showsSettings = false
        homePack = nil
        showsLibrary = false
        navigate(to: .chat)
        notificationReveal = destination.id
        waitingForNotification = nil
        openChat(member: thread.owner, thread: thread.id, entry: entry, catchUp: true,
                 keepNotificationCover: entry != nil)
    }

    private func cancelNotificationOpening() {
        model.notifications.destination = nil
        waitingForNotification = nil
    }

    private struct ChatPosition: Equatable {
        enum Kind: String { case text, contact }
        let thread: String
        let entry: String
        var kind: Kind = .text
    }

    private func quoteThread(at position: ChatPosition, in snapshot: PackSnapshot) -> ChatThread? {
        guard let thread = snapshot.threads.first(where: { $0.id == position.thread }),
              snapshot.agents.contains(where: { $0.id == thread.owner }),
              snapshot.events.contains(where: {
                  $0.id == position.entry && $0.thread == position.thread && $0.hidden != 1 && $0.kind == position.kind.rawValue
              }) else { return nil }
        return thread
    }

    private func quoteReturnAction(pack: String, snapshot: PackSnapshot) -> (title: String, action: () -> Void)? {
        guard let index = quoteTrail.lastIndex(where: { quoteThread(at: $0, in: snapshot) != nil }) else { return nil }
        let position = quoteTrail[index]
        let remaining = Array(quoteTrail[..<index])
        return (position.kind == .contact ? "Back to discussion" : "Back to reply", {
            guard selectedPack?.id == pack, let current = self.snapshot,
                  let target = quoteThread(at: position, in: current) else { return }
            openChat(member: target.owner, thread: target.id, entry: position.entry, quoteTrail: remaining,
                     showsConsultationReplies: position.kind == .contact)
        })
    }

    private func openConsultationReply(pack: String, thread: String, anchor: String, contact: String) {
        guard selectedPack?.id == pack, let snapshot,
              let event = snapshot.events.first(where: { $0.id == contact && $0.thread == thread && $0.kind == "contact" && $0.hidden != 1 }),
              let child = event.task,
              let answer = snapshot.raw[.consultations]?.array?.first(where: { $0["child"]?.string == child })?["answer"]?.string,
              let destinationThread = consultationReplyThreads(in: snapshot, thread: thread)[answer],
              destinationThread == event.body["pair"]?.string else { return }
        let destination = ChatPosition(thread: destinationThread, entry: answer)
        let origin = ChatPosition(thread: thread, entry: anchor, kind: .contact)
        guard let target = quoteThread(at: destination, in: snapshot), quoteThread(at: origin, in: snapshot) != nil else { return }
        openChat(member: target.owner, thread: target.id, entry: destination.entry, quoteTrail: quoteTrail + [origin])
    }

    private func openChat(member: String, thread: String? = nil, entry: String? = nil,
                          quoteTrail: [ChatPosition] = [], catchUp: Bool = false, showsConsultationReplies: Bool = false,
                          updateNavigationRoute: Bool = true, keepNotificationCover: Bool = false) {
        if !keepNotificationCover { cancelNotificationOpening() }
        model.drafts.flush()
        if updateNavigationRoute { navigate(to: .chat) }
        packDetailsReturnToHome = false
        showsChatDirectory = false
        showsSavedMessages = false
        selectedMember = member
        selectedWorkThread = thread
        if let pack = selectedPack?.id, let snapshot,
           let target = thread ?? personalThreads(in: snapshot)[member]?.id,
           resumableThread(target, in: snapshot) != nil {
            lastThreadByPack?[pack] = target
        }
        if let entry {
            chatLocation = .init(entry: entry, showsConsultationReplies: showsConsultationReplies)
        } else if catchUp, let pack = selectedPack?.id {
            let target = thread ?? snapshot.flatMap { personalThreads(in: $0)[member]?.id }
            chatLocation = readingLocation(pack: pack, thread: target)
        } else {
            chatLocation = nil
        }
        self.quoteTrail = quoteTrail
        searchResult = nil
        if thread == nil || snapshot.map({ personalThreads(in: $0)[member]?.id == thread }) == true {
            messageAlerts.removeAll { $0.member == member }
        }
    }

    private func firstUnread(pack: String, thread: String?) -> String? {
        thread.flatMap { unreadLedger?.firstUnread(pack: pack, thread: $0) }
    }

    private func readingLocation(pack: String, thread: String?) -> WolfpackChatLocation? {
        guard let thread else { return nil }
        if let position = readingPositions?[pack]?[thread] {
            return .init(entry: position, resumesReading: true)
        }
        return firstUnread(pack: pack, thread: thread).map { .init(entry: $0, catchUp: true) }
    }

    private func rememberReading(_ entry: String?, pack: String, thread: String?) {
        guard let thread, readingPositions != nil, readingPositions?[pack]?[thread] != entry else { return }
        readingPositions?[pack, default: [:]][thread] = entry
    }

    private func refresh(_ id: String, force: Bool = false, through revision: Int? = nil) async throws {
        try await snapshotRefresh.run(pack: id, through: revision, current: { snapshot?.rev }) {
            try await loadSnapshot(id, force: force)
        }
    }

    private func loadSnapshot(_ id: String, force: Bool) async throws {
        guard selectedPack?.id == id else { return }
        read += 1
        let request = read
        let result = try await model.client.snapshot(pack: id, rev: force ? nil : snapshot?.rev, held: snapshot)
        guard !Task.isCancelled, selectedPack?.id == id, read == request else { return }
        let openingTranscript = snapshot == nil
        let wasPreview = showingChatPreview
        if case .snapshot(let value) = result {
            snapshot = value
            showingChatPreview = false
            unreadLedger?.receive(pack: id, snapshot: value)
            let raw = value.raw, scope = startupScope, cache = model.startupCache
            Task { await cache.saveSnapshot(raw, pack: id, in: scope) }
            if wasPreview, let thread = selectedWorkThread, resumableThread(thread, in: value) == nil {
                lastThreadByPack?[id] = nil
                selectedWorkThread = nil
                selectedMember = nil
                if !showsHome {
                    openGlobalMenu()
                    notificationError = "The saved conversation is no longer available. Choose another chat."
                }
            }
            if openingTranscript, let saved = lastThreadByPack?[id] {
                if let previous = resumableThread(saved, in: value) {
                    selectedMember = previous.owner
                    selectedWorkThread = previous.id
                } else {
                    lastThreadByPack?[id] = nil
                }
            }
            if let member, let thread = PackTimeline(snapshot: value, member: member, selectedThread: selectedWorkThread,
                                                     receivedMessages: []).thread {
                if let position = readingPositions?[id]?[thread.id], value.olderCursors[thread.id] == nil,
                   !value.events.contains(where: { $0.id == position && $0.thread == thread.id && $0.hidden != 1 }) {
                    rememberReading(nil, pack: id, thread: thread.id)
                    if chatLocation?.resumesReading == true { chatLocation = nil }
                    if chatLocation == nil { chatLocation = readingLocation(pack: id, thread: thread.id) }
                } else if openingTranscript && chatLocation == nil {
                    chatLocation = readingLocation(pack: id, thread: thread.id)
                }
            }
            if let name = value.raw[.pack]?["name"]?.string { syncPackName(name, pack: id) }
            if let color = value.raw[.pack]?["colorTheme"]?.string { syncPackColor(color, pack: id) }
            reconcileOutgoing(pack: id, snapshot: value)
            if scenePhase == .active {
                let available = Set(value.events.lazy.filter { $0.hidden != 1 }.map(\.id))
                let activeMember = member.flatMap { agent -> String? in
                    guard !showsHome, !showsLibrary, homePack == nil else { return nil }
                    if let thread = selectedWorkThread, value.threads.contains(where: { $0.id == thread && $0.owner == agent.id }),
                       personalThreads(in: value)[agent.id]?.id != thread { return nil }
                    return agent.id
                }
                let newAlerts = foregroundMessages.receive(value, viewing: activeMember)
                if model.agentMessageBanners {
                    messageAlerts.removeAll { !available.contains($0.id) || $0.member == activeMember }
                    for alert in newAlerts {
                        if let index = messageAlerts.firstIndex(where: { $0.member == alert.member }) {
                            messageAlerts[index] = alert
                        } else {
                            messageAlerts.append(alert)
                        }
                    }
                }
            }
        }
        loadError = nil
    }

    private func unreadReadRevision(pack: String, thread: String?, snapshot: PackSnapshot) -> Int? {
        guard scenePhase == .active, !showingChatPreview, !showsHome, !pushMenuInMotion,
              !showsLibrary, !showsSettings, !showsSavedMessages,
              homePack == nil, modelTarget == nil, agentToEdit == nil, setup == nil, workspaceEditor == nil,
              let thread, (unreadLedger?.count(pack: pack, thread: thread) ?? 0) > 0 else { return nil }
        return snapshot.rev
    }

    private func outgoingEntries(pack: String, thread: String?) -> [WolfpackChatEntry] {
        let savedReceipts = showingChatPreview ? Set((snapshot?.events ?? []).flatMap { event in
            event.isOwner && event.thread == thread
                ? [event.id, event.body["requestKey"]?.string].compactMap { $0 }
                : []
        }) : []
        return outgoing.compactMap { message in
            guard message.pack == pack, message.thread == thread,
                  !savedReceipts.contains(message.id) else { return nil }
            let content: WolfpackChatEntry.Content = message.attachments.isEmpty
                ? .outgoing(message.displayText, message.delivery)
                : .attachments(message.attachments, caption: message.text, delivery: message.delivery)
            return .init(id: message.id, content: content,
                         timestamp: message.created, quote: message.quote ?? message.issue.map {
                             .init(id: message.id, sender: $0.sender, text: $0.title)
                         }, addressedTo: message.groupRecipient,
                         canEditQueuedSend: message.canEdit && !changingDelivery.contains(message.id),
                         mentions: message.recipient == nil ? message.mentions ?? [] : [])
        }
    }

    private func reconcileOutgoing(pack: String, snapshot: PackSnapshot) {
        guard outgoing.contains(where: { $0.pack == pack }) else { return }
        let ownerEvents = snapshot.events.filter(\.isOwner)
        let received = Dictionary(ownerEvents.flatMap { event in
            [event.id, event.body["requestKey"]?.string].compactMap { $0 }.map { ($0, event.id) }
        }, uniquingKeysWith: { first, _ in first })
        let parents = Dictionary(uniqueKeysWithValues: snapshot.tasks.compactMap { task in
            task.parent.map { (task.id, $0) }
        })
        var confirmed: Set<String> = []
        var sentKeys: Set<String> = []
        outgoing.removeAll { message in
            guard message.pack == pack else { return false }
            let eventID = received[message.id] ?? message.receipt.flatMap { receipt in
                if let id = received[receipt] { return id }
                // Older daemons return a task or consultation child ID for some messages.
                let task = parents[receipt] ?? receipt
                return ownerEvents.reversed().prefix { $0.id != message.previousOwner }.first {
                    $0.thread == message.thread && $0.task == task && $0.text == message.displayText
                }?.id
            }
            guard let eventID else { return false }
            confirmed.insert(eventID)
            sentKeys.insert(message.id)
            return true
        }
        guard !confirmed.isEmpty else { return }
        receivedMessages.formUnion(confirmed)
        Task {
            await model.outbox.remove(sentKeys, from: outboxScope)
            try? await Task.sleep(for: .seconds(3))
            receivedMessages.subtract(confirmed)
        }
    }

    private func restoreOutbox() async {
        guard loadingOutbox else { return }
        do {
            let saved = try await model.outbox.load(outboxScope)
            guard !Task.isCancelled, loadingOutbox else { return }
            outgoing = saved.map { message in
                var restored = message
                if restored.delivery == .sending { restored.delivery = .waitingForConnection }
                return restored
            }
            loadingOutbox = false
            outboxLoadError = nil
        } catch {
            if !Task.isCancelled { outboxLoadError = "Wolfpack couldn’t open your saved messages." }
        }
    }

    private func queueMessage(pack: String, thread: String, text: String, recipient: WolfpackMember? = nil,
                              quote: WolfpackChatEntry.Quote? = nil, attachments: [WolfpackChatAttachment] = [],
                              issue: RepositoryIssueDetail.Context? = nil, groupRecipient: WolfpackMember? = nil,
                              mentions: [AgentMention] = []) async throws {
        guard !loadingOutbox, model.phase == .signedIn(session),
              savingThreads.insert(thread).inserted else { throw ChatOutboxError() }
        defer { savingThreads.remove(thread) }
        let previousOwner = snapshot?.events.last { $0.thread == thread && $0.isOwner }?.id
        var message = OutgoingMessage(pack: pack, thread: thread, text: text, recipient: recipient, quote: quote,
                                      attachments: attachments, issue: issue, previousOwner: previousOwner,
                                      groupRecipient: groupRecipient, mentions: mentions.isEmpty ? nil : mentions)
        // The normal online send records its first attempt in the initial outbox write.
        // An offline send has to record it before it can enter the network.
        message.transmissionStarted = connectionReadyForSends
        message.delivery = .waitingForConnection
        do {
            try await model.outbox.save(message, in: outboxScope)
        } catch {
            throw ChatOutboxError()
        }
        guard model.phase == .signedIn(session) else {
            await model.outbox.remove([message.id], from: outboxScope)
            throw WolfpackError.signedOut
        }
        if connectionReadyForSends { message.delivery = .sending }
        outgoing.append(message)
        if message.delivery == .sending {
            Task { await sendQueued(pack: pack, thread: thread) }
        }
    }

    private var connectionReadyForSends: Bool {
        !showingChatPreview && !reconnecting && !streamUnavailable
    }

    private func pauseSend(_ id: String) {
        guard var message = outgoing.first(where: { $0.id == id }), message.delivery == .waitingForConnection else { return }
        message.delivery = .paused
        saveQueuedDelivery(message)
    }

    private func retrySend(_ id: String) {
        guard var message = outgoing.first(where: { $0.id == id }) else { return }
        switch message.delivery {
        case .failed, .paused:
            message.delivery = .waitingForConnection
            message.retriedAfterReconnect = false
            saveQueuedDelivery(message)
        default:
            return
        }
    }

    private func saveQueuedDelivery(_ message: OutgoingMessage) {
        guard reserveQueuedChange(message) else { return }
        Task {
            do {
                _ = try await persistQueuedChange(message)
            } catch {
                if model.phase == .signedIn(session) { model.error = error.localizedDescription }
            }
        }
    }

    private func reserveQueuedChange(_ message: OutgoingMessage) -> Bool {
        guard model.phase == .signedIn(session), savingThreads.insert(message.thread).inserted else { return false }
        changingDelivery.insert(message.id)
        return true
    }

    private func persistQueuedChange(_ message: OutgoingMessage) async throws -> Bool {
        defer { finishQueuedChange(message) }
        do {
            try await model.outbox.save(message, in: outboxScope)
        } catch {
            throw ChatOutboxError()
        }
        // A snapshot can confirm delivery while the local state change is saving.
        guard model.phase == .signedIn(session), let index = outgoing.firstIndex(where: { $0.id == message.id }) else {
            await model.outbox.remove([message.id], from: outboxScope)
            return false
        }
        outgoing[index] = message
        return true
    }

    private func finishQueuedChange(_ message: OutgoingMessage) {
        changingDelivery.remove(message.id)
        savingThreads.remove(message.thread)
        if connectionReadyForSends { resumeQueuedMessages() }
    }

    private func beginQueuedEdit(_ id: String) async -> WolfpackQueuedEdit? {
        guard var message = outgoing.first(where: { $0.id == id }), message.canEdit,
              reserveQueuedChange(message) else {
            model.error = QueuedEditUnavailable().localizedDescription
            return nil
        }
        do {
            message.delivery = .paused
            guard try await persistQueuedChange(message) else { throw QueuedEditUnavailable() }
            return .init(id: id, text: message.text, allowsEmptyText: !message.attachments.isEmpty)
        } catch {
            if model.phase == .signedIn(session) { model.error = error.localizedDescription }
            return nil
        }
    }

    private func saveQueuedEdit(_ id: String, text: String) async throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var message = outgoing.first(where: { $0.id == id }), message.canEdit, message.delivery == .paused,
              !trimmed.isEmpty || !message.attachments.isEmpty, reserveQueuedChange(message) else {
            throw QueuedEditUnavailable()
        }
        message.mentions = message.mentions.map { AgentMentions.moved($0, from: message.text, to: trimmed) }
        message.text = trimmed
        guard try await persistQueuedChange(message) else { throw QueuedEditUnavailable() }
    }

    private func discardQueuedSend(_ id: String) async throws {
        guard let message = outgoing.first(where: { $0.id == id }), message.canDiscard,
              reserveQueuedChange(message) else {
            throw QueuedEditUnavailable()
        }
        defer { finishQueuedChange(message) }
        do {
            try await model.outbox.discard(id, from: outboxScope)
        } catch {
            throw QueuedDiscardError()
        }
        outgoing.removeAll { $0.id == id }
    }

    private func recordTransmission(_ message: OutgoingMessage) async throws -> Bool {
        guard message.transmissionStarted == false else { return true }
        var marked = message
        marked.transmissionStarted = true
        do {
            try await model.outbox.save(marked, in: outboxScope)
        } catch {
            throw ChatOutboxError()
        }
        guard model.phase == .signedIn(session), let index = outgoing.firstIndex(where: { $0.id == message.id }) else {
            await model.outbox.remove([message.id], from: outboxScope)
            return false
        }
        outgoing[index].transmissionStarted = true
        return true
    }

    private func storeDeliveryFailure(_ delivery: WolfpackChatEntry.Delivery, for id: String) async {
        guard var message = outgoing.first(where: { $0.id == id }) else { return }
        message.delivery = delivery
        do {
            try await model.outbox.save(message, in: outboxScope)
        } catch {
            model.error = ChatOutboxError().localizedDescription
        }
        if let index = outgoing.firstIndex(where: { $0.id == id }) {
            outgoing[index].delivery = delivery
        }
    }

    private func resumeQueuedMessages() {
        guard model.phase == .signedIn(session), session.device.role != "viewer" else { return }
        var threads: [String: String] = [:]
        for index in outgoing.indices where outgoing[index].delivery == .waitingForConnection && !changingDelivery.contains(outgoing[index].id) {
            outgoing[index].delivery = .sending
            threads[outgoing[index].thread] = outgoing[index].pack
        }
        for (thread, pack) in threads {
            Task { await sendQueued(pack: pack, thread: thread) }
        }
    }

    private func holdQueueForReconnect(from message: OutgoingMessage) {
        for index in outgoing.indices {
            if outgoing[index].pack == message.pack, outgoing[index].thread == message.thread,
               outgoing[index].delivery == .sending {
                outgoing[index].delivery = .waitingForConnection
            }
        }
        guard !reconnecting else { return }
        reconnecting = true
        streamUnavailable = true
        connectionAttempt += 1
    }

    private func sendQueued(pack: String, thread: String) async {
        guard model.phase == .signedIn(session), sendingThreads.insert(thread).inserted else { return }
        defer {
            sendingThreads.remove(thread)
            if model.phase == .signedIn(session),
               outgoing.contains(where: { $0.pack == pack && $0.thread == thread && $0.delivery == .sending }) {
                Task { await sendQueued(pack: pack, thread: thread) }
            }
        }
        var sent = false
        while let message = outgoing.first(where: { $0.pack == pack && $0.thread == thread && $0.delivery == .sending }) {
            do {
                guard try await recordTransmission(message) else { return }
                let receipt: String
                if message.attachments.isEmpty {
                    let linked = message.quote.flatMap { quote in
                        quote.thread.map { LinkedChatMessage(thread: $0, event: quote.id) }
                    }
                    receipt = try await model.client.sendMessage(pack: pack, thread: thread, text: message.text,
                                                                 recipient: message.recipient?.id, replyTo: linked == nil ? message.quote?.id : nil,
                                                                 issue: message.issue, linkedMessage: linked, key: message.id,
                                                                 groupRecipient: message.groupRecipient?.id, chief: pack == chiefPack?.id,
                                                                 mentions: message.mentions ?? [])
                } else {
                    let uploads = message.attachments.compactMap { file in
                        file.data.map { WolfpackClient.Upload(name: file.name, data: $0) }
                    }
                    receipt = try await model.client.sendAttachments(pack: pack, thread: thread, key: message.id,
                                                                      caption: message.text, replyTo: message.quote?.id, files: uploads,
                                                                      groupRecipient: message.groupRecipient?.id,
                                                                      mentions: message.mentions ?? [])
                }
                guard model.phase == .signedIn(session) else { return }
                if let index = outgoing.firstIndex(where: { $0.id == message.id }) {
                    outgoing[index].receipt = receipt
                    outgoing[index].delivery = .accepted
                }
                await model.outbox.remove([message.id], from: outboxScope)
                if selectedPack?.id == pack, let snapshot { reconcileOutgoing(pack: pack, snapshot: snapshot) }
                if message.recipient == nil, message.groupRecipient == nil { donateShare(pack: pack, thread: thread) }
                sent = true
            } catch WolfpackError.signedOut {
                if model.phase == .signedIn(session) { await model.signOut() }
                return
            } catch {
                guard model.phase == .signedIn(session) else { return }
                if let index = outgoing.firstIndex(where: { $0.id == message.id }) {
                    if let problem = error as? WolfpackError, problem.canRetryMessageOnReconnect {
                        if message.retriedAfterReconnect {
                            await storeDeliveryFailure(.failed(problem.localizedDescription), for: message.id)
                        } else {
                            outgoing[index].retriedAfterReconnect = true
                        }
                        holdQueueForReconnect(from: message)
                        break
                    }
                    if message.attachments.isEmpty, case .server(status: 400, let code) = error as? WolfpackError, code.contains("+ → Ask a teammate") {
                        await storeDeliveryFailure(.chooseTeammate, for: message.id)
                    } else {
                        await storeDeliveryFailure(.failed(error.localizedDescription), for: message.id)
                    }
                }
            }
        }
        if sent {
            // The change event normally brings the receipt into view. Cover a lost event without
            // fetching the full snapshot again for every accepted message.
            Task {
                try? await Task.sleep(for: .seconds(1))
                if outgoing.contains(where: { $0.pack == pack && $0.receipt != nil }) {
                    try? await refresh(pack)
                }
            }
        }
    }

    private func watch(_ id: String) async {
        var delay = 1
        while !Task.isCancelled && selectedPack?.id == id {
            do {
                let alreadyLoaded = snapshot != nil && !showingChatPreview
                if !alreadyLoaded { try await refresh(id, force: showingChatPreview) }
                try Task.checkCancellation()
                try await followPackChanges(id, alreadyLoaded: alreadyLoaded)
            } catch WolfpackError.signedOut {
                if !Task.isCancelled, selectedPack?.id == id { await model.signOut() }
                return
            } catch {
                guard !Task.isCancelled, selectedPack?.id == id else { return }
                if let problem = error as? WolfpackError, !problem.isTransientConnectionFailure {
                    await discardChatPreview()
                    guard !Task.isCancelled else { return }
                    loadError = problem.localizedDescription
                    streamUnavailable = true
                    retryingConnection = false
                    reconnecting = false
                    return
                }
            }
            guard !Task.isCancelled, selectedPack?.id == id else { return }
            if !streamUnavailable && !reconnecting { delay = 1 }
            streamUnavailable = true
            retryingConnection = false
            reconnecting = true
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 8)
        }
    }

    private func followPackChanges(_ id: String, alreadyLoaded: Bool) async throws {
        let events = try await model.client.events(externalConversations: session.device.role == "admin")
        try Task.checkCancellation()
        let connection = externalUpdates.connected()
        defer { externalUpdates.disconnected(connection) }
        let refreshes = PackRefreshQueue()
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor in
                for try await event in events {
                    guard !Task.isCancelled, selectedPack?.id == id else { return }
                    externalUpdates.receive(event, on: connection)
                    switch event {
                    case .hello:
                        // The daemon can reuse revision numbers after a restart.
                        try await refresh(id, force: alreadyLoaded)
                        guard !Task.isCancelled, selectedPack?.id == id else { return }
                        if showsLibrary { libraryHistoryRevision &+= 1 }
                        reconnecting = false
                        streamUnavailable = false
                        retryingConnection = false
                        resumeQueuedMessages()
                    case .changed(let pack, let revision) where pack == id && revision > (snapshot?.rev ?? Int.min):
                        refreshes.invalidate(revision: revision)
                    case .data(let pack) where pack == id:
                        if showsLibrary { libraryHistoryRevision &+= 1 }
                        refreshes.invalidate()
                    case .desktopPresence(let connected):
                        desktopConnected = connected
                    default: break
                    }
                }
            }
            // Read presence and other notices while a snapshot is downloading. The next
            // snapshot covers every revision that arrived during the previous request.
            group.addTask { @MainActor in
                for await _ in refreshes.updates {
                    guard !Task.isCancelled, selectedPack?.id == id else { return }
                    try await refresh(id, through: refreshes.takeRevision())
                }
            }
            defer { group.cancelAll() }
            _ = try await group.next()
        }
    }

    private func react(pack: String, thread: String, event: String, emoji: String, present: Bool) async {
        do {
            _ = try await model.client.command("setMessageReaction", [
                "pack": .string(pack), "thread": .string(thread), "event": .string(event),
                "emoji": .string(emoji), "present": .bool(present),
            ])
            try await refresh(pack)
        } catch WolfpackError.signedOut {
            await model.signOut()
        } catch {
            if selectedPack?.id == pack { loadError = error.localizedDescription }
        }
    }

    private func recover(_ recovery: WolfpackChatFailure.Recovery, pack: String, thread: String) async throws {
        guard selectedPack?.id == pack else { return }
        let action = switch recovery.kind {
        case .reply: "conversationRetry"
        case .task: "retry"
        case .confirm: "conversationCancel"
        }
        var args: [String: JSONValue] = ["pack": .string(pack), "thread": .string(thread), "id": .string(recovery.id)]
        if let attempt = recovery.attempt { args["attempt"] = .number(Double(attempt)) }
        if recovery.kind == .confirm, let state = recovery.state {
            args["expectedState"] = .string(state)
            args["confirmed"] = .bool(true)
        }
        let accepted: Bool
        do {
            accepted = try await model.client.command(action, args, timeout: 12).bool != false
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch {
            try? await refresh(pack, force: true)
            guard selectedPack?.id == pack, let snapshot else { throw error }
            let pending = PackChatFailures(snapshot: snapshot, thread: thread)
            let item = (recovery.kind == .reply ? pending.replies : pending.tasks)[recovery.id]
            if case .failure(let failure) = item?.entry.content, failure.recovery == recovery { throw error }
            return
        }
        try? await refresh(pack, force: true)
        if !accepted { throw ChatRecoveryChanged() }
    }

    private func modelSettings(_ target: AgentModelTarget) -> AgentModelSettings? {
        guard selectedPack?.id == target.pack, let snapshot,
              personalThreads(in: snapshot)[target.member]?.id == target.thread else { return nil }
        return .init(snapshot: snapshot, member: target.member, thread: target.thread)
    }

    private func loadModelCatalog(_ target: AgentModelTarget, provider: ModelProvider) async throws -> AgentModelCatalog {
        do {
            return try await model.client.agentModelCatalog(pack: target.pack, provider: provider)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func applyModelChange(_ target: AgentModelTarget, change: AgentModelChange) async throws {
        guard modelSettings(target) != nil else { throw AgentModelChangeUnavailable() }
        var commandError: Error?
        do {
            switch change {
            case .work(let binding):
                try await model.client.setWorkModel(pack: target.pack, thread: target.thread, binding: binding)
            case .cancel(let binding):
                try await model.client.cancelWorkModelSwitch(pack: target.pack, thread: target.thread, expected: binding)
            case .mode(let mode):
                try await model.client.setAgentConversationMode(pack: target.pack, member: target.member, mode: mode)
            case .reply(let name):
                try await model.client.setAgentReplyModel(pack: target.pack, member: target.member, model: name)
            }
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch {
            commandError = error
        }
        do {
            try await refresh(target.pack, force: true)
            if let settings = modelSettings(target), change.recorded(in: settings) { return }
            // A simultaneous live refresh can supersede the view update. Read the
            // receipt directly before presenting a failure or encouraging a retry.
            if case .snapshot(let current) = try await model.client.snapshot(pack: target.pack),
               selectedPack?.id == target.pack,
               let settings = AgentModelSettings(snapshot: current, member: target.member, thread: target.thread),
               change.recorded(in: settings) { return }
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch {
            throw commandError ?? error
        }
        throw commandError ?? AgentModelChangeUnavailable()
    }

    private func answerQuestion(_ question: WolfpackChatQuestion, answer: String, pack: String) async throws {
        try await answerQuestion(card: question.id, version: question.version, answer: answer, pack: pack)
    }

    private func answerQuestion(card: String, version: Int, answer: String, pack: String) async throws {
        guard selectedPack?.id == pack else { throw OwnerQuestionUnconfirmed() }
        var failure: Error?
        do {
            try await model.client.answerInput(pack: pack, card: card, version: version, answer: answer)
        } catch {
            failure = error
        }
        // A dropped reply can follow an accepted answer or a decision on another device.
        // Even a successful command must be reflected in the receiving card before showing it as answered.
        do { try await refresh(pack, force: true) }
        catch { if failure == nil { failure = error } }
        guard selectedPack?.id == pack, let submitted = snapshot?.cards.first(where: {
            $0["id"]?.string == card && $0["state"]?.string == "submitted"
        }), let recorded = submitted["answer"]?["answer"]?.string else { throw failure ?? OwnerQuestionUnconfirmed() }
        guard recorded == answer else { throw OwnerQuestionAlreadyAnswered() }
    }

    private func stopQuestion(_ question: WolfpackChatQuestion, pack: String) async throws {
        do {
            try await model.client.stopQuestion(pack: pack, card: question.id, version: question.version)
        } catch {
            try? await refresh(pack, force: true)
            guard selectedPack?.id == pack, snapshot?.cards.contains(where: {
                $0["id"]?.string == question.id && $0["state"]?.string == "cancelled"
            }) == true else { throw error }
            return
        }
        try? await refresh(pack)
    }

    private func createDesignReview(pack: String, thread: String, request: String,
                                    recipient: String?, files: [WolfpackClient.Upload]) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer",
              let snapshot, snapshot.raw[.designReviewImports]?.bool == true,
              snapshot.threads.contains(where: { $0.id == thread && $0.surface == nil && $0.peer == nil })
        else { throw DesignDecisionChanged.importUnavailable }

        let event: String
        do {
            event = try await model.client.createDesignReview(pack: pack, thread: thread, request: request,
                                                             recipient: recipient, files: files)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch let problem as WolfpackError where problem.isTransientConnectionFailure || problem == .invalidResponse {
            guard case .snapshot(let current) = try? await model.client.snapshot(pack: pack),
                  let card = current.cards.first(where: { $0["scope"]?["importRequest"]?.string == request }),
                  let id = card["id"]?.string,
                  let recorded = current.events.first(where: {
                      $0.thread == thread && $0.kind == "card" && $0.hidden != 1 && $0.body["id"]?.string == id
                  }) else { throw problem }
            event = recorded.id
        }
        try? await refresh(pack, force: true)
        guard selectedPack?.id == pack, let current = self.snapshot, let member,
              PackTimeline(snapshot: current, member: member, selectedThread: selectedWorkThread,
                           receivedMessages: []).thread?.id == thread else { return }
        searchResult = nil
        chatLocation = .init(entry: event)
    }

    private func readDesignImage(_ decision: PackDesignDecision, variant: PackDesignDecision.Variant,
                                 pack: String) async throws -> Data {
        guard selectedPack?.id == pack, let snapshot, let current = PackDesignDecision(event: decision.event, in: snapshot),
              current.matchesRequest(decision) else { throw DesignDecisionChanged.closed }
        do {
            return try await model.client.designImage(pack: pack, decision: current, variant: variant,
                                                      allowsLegacyRead: session.device.role != "viewer")
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        }
    }

    private func submitDesignDecision(_ decision: PackDesignDecision, answer: PackDesignDecision.Answer,
                                      pack: String) async throws {
        guard selectedPack?.id == pack, session.device.role != "viewer", let snapshot,
              let current = PackDesignDecision(event: decision.event, in: snapshot), current.matchesRequest(decision),
              current.state == .pending else { throw DesignDecisionChanged.closed }
        do {
            try await model.client.submitDesignDecision(pack: pack, decision: current, answer: answer)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch {
            guard case .snapshot(let latest) = try? await model.client.snapshot(pack: pack) else { throw error }
            try? await refresh(pack, force: true)
            guard selectedPack?.id == pack, let recorded = PackDesignDecision(event: decision.event, in: latest),
                  recorded.matchesRequest(decision) else { throw DesignDecisionChanged.closed }
            switch recorded.state {
            case .recorded(let saved) where saved == answer: return
            case .recorded: throw DesignDecisionChanged.answered
            case .closed: throw DesignDecisionChanged.closed
            case .pending: throw error
            }
        }
        try? await refresh(pack)
    }

    private func addInstruction(pack: String, thread: String, task: String, text: String) async throws -> WolfpackInstructionDelivery {
        guard selectedPack?.id == pack, let snapshot,
              let current = snapshot.tasks.first(where: { $0.id == task && $0.thread == thread }),
              let work = snapshot.raw[.conversationWork]?.array?.first(where: { $0["id"]?.string == task }),
              PackTimeline.instructionTarget(task: current, detail: work) != nil else {
            throw TaskInstructionUnavailable()
        }
        func matchingEvents(_ snapshot: PackSnapshot) -> Set<String> {
            Set(snapshot.events.lazy.filter {
                $0.thread == thread && $0.task == task && $0.kind == "text" && $0.isOwner && $0.text == text
            }.map(\.id))
        }
        let earlier = matchingEvents(snapshot)
        let verify: @MainActor @Sendable () async throws -> Bool = {
            do {
                try await refresh(pack, force: true)
            } catch WolfpackError.signedOut {
                await model.signOut()
                throw WolfpackError.signedOut
            }
            guard selectedPack?.id == pack, let updated = self.snapshot else { return false }
            return !matchingEvents(updated).subtracting(earlier).isEmpty
        }
        do {
            try await model.client.addInstruction(pack: pack, thread: thread, task: task, text: text)
        } catch WolfpackError.signedOut {
            await model.signOut()
            throw WolfpackError.signedOut
        } catch let problem as WolfpackError where problem.isTransientConnectionFailure || problem == .invalidResponse {
            // The server can save the instruction before a response is lost.
            if (try? await verify()) == true { return .saved }
            return .unconfirmed(check: verify)
        }
        try? await refresh(pack)
        return .saved
    }

    private func decideAssignment(_ id: String, decision: WolfpackAssignmentApproval.Decision, pack: String) async throws {
        do {
            try await model.client.decide(pack: pack, card: id, decision: decision.rawValue)
        } catch {
            try? await refresh(pack, force: true)
            guard selectedPack?.id == pack, let snapshot,
                  PackAssignmentApprovals(snapshot: snapshot).recorded(decision, id: id) else { throw error }
            return
        }
        try? await refresh(pack)
    }
}

private struct TaskInstructionUnavailable: LocalizedError {
    var errorDescription: String? { "This task is no longer accepting instructions." }
}

private struct OwnerQuestionUnconfirmed: LocalizedError {
    var errorDescription: String? { "The server hasn’t confirmed this answer." }
}

private struct OwnerQuestionAlreadyAnswered: LocalizedError {
    var errorDescription: String? { "Another answer is already recorded in this chat." }
}

private enum DesignDecisionChanged: LocalizedError {
    case closed, answered, importUnavailable

    var errorDescription: String? {
        switch self {
        case .closed: "This design decision is no longer available."
        case .answered: "Another answer is already recorded for this design decision."
        case .importUnavailable: "This chat can’t start a design review right now."
        }
    }
}

private struct ChatRecoveryChanged: LocalizedError {
    var errorDescription: String? { "This request has already moved on." }
}

private struct WorkspaceTarget {
    let pack: String
    let original: PackWorkspaceSettings
}

private struct AgentModelTarget {
    let pack: String
    let member: String
    let thread: String
}

private struct AgentModelChangeUnavailable: LocalizedError {
    var errorDescription: String? { "The model settings have changed. Check the current selection and try again." }
}

extension WolfpackMember {
    init(agent: WolfpackKit.Agent) {
        let colors = ["coral", "jade", "blue", "gold"]
        let portrait = max(0, agent.portraitIndex ?? (agent.name == "Vox" ? 1 : 0))
        self.init(id: agent.id, name: agent.name, color: agent.color ?? colors[portrait % colors.count],
                  glasses: agent.glasses.map { $0 != "none" } ?? false)
    }
}

private func consultationReplyThreads(in snapshot: PackSnapshot, thread: String) -> [String: String] {
    let receipts = snapshot.raw[.orchestration]?[thread]?["receipts"]?.array ?? []
    return Dictionary(receipts.compactMap { receipt in
        guard receipt["kind"]?.string == "reply", let target = receipt["target"],
              target["kind"]?.string == "event", let event = target["id"]?.string,
              let destination = target["thread"]?.string else { return nil }
        return (event, destination)
    }, uniquingKeysWith: { first, _ in first })
}

private struct PackTimeline {
    let snapshot: PackSnapshot
    let member: WolfpackMember
    let selectedThread: String?
    let receivedMessages: Set<String>

    var thread: ChatThread? {
        snapshot.threads.first { $0.id == selectedThread && $0.owner == member.id }
            ?? personalThreads(in: snapshot)[member.id]
    }

    var model: String? {
        guard let id = thread?.id,
              let binding = snapshot.raw[.threads]?.array?.first(where: { $0["id"]?.string == id })?["binding"] else { return nil }
        return AgentModelBinding(binding)?.model
    }

    var work: [String: JSONValue] {
        Dictionary((snapshot.raw[.conversationWork]?.array ?? []).compactMap { row in
            row["id"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
    }

    private var isPersonal: Bool { thread.map { personalThreads(in: snapshot)[member.id]?.id == $0.id } ?? false }

    var personalWork: [WolfpackChatWorkItem]? {
        guard isPersonal, let thread else { return nil }
        let details = work
        let failures = PackChatFailures(snapshot: snapshot, thread: thread.id)
        let cancelled = PackOwnerQuestion.cancelledRoots(in: snapshot)
        let localEvents = snapshot.events.filter { $0.thread == thread.id && $0.hidden != 1 }
        let ownerRequests = Dictionary(localEvents.compactMap { event in
            TaskFollowUps.task(of: event).map { ($0, event.id) }
        }, uniquingKeysWith: { first, _ in first })
        let ids = Set(localEvents.map(\.id))
        let pending = Dictionary(snapshot.cards.compactMap { card -> (String, JSONValue)? in
            guard card["state"]?.string == "pending", let id = card["id"]?.string else { return nil }
            return (id, card)
        }, uniquingKeysWith: { first, _ in first })
        let approvals = PackAssignmentApprovals(snapshot: snapshot)
        let prompts = Dictionary(localEvents.compactMap { event -> (String, ChatEvent)? in
            guard let task = event.task, let id = event.body["id"]?.string else { return nil }
            if event.kind == "card", pending[id]?["task"]?.string == task { return (task, event) }
            if approvals.approval(for: event, members: [:], pending: true)?.state == .pending { return (task, event) }
            return nil
        }, uniquingKeysWith: { first, second in first.date > second.date ? first : second })
        let taskItems: [WolfpackChatWorkItem] = snapshot.tasks.compactMap { task in
            guard task.thread == thread.id, !cancelled.contains(task.root) else { return nil }
            let detail = details[task.id]
            let progress = task.state == "review_pending" ? WolfpackProgress(status: .inReview) : progress(task, detail: detail)
            let failure = failures.tasks[task.id]?.entry
            guard progress != nil || failure != nil else { return nil }
            let source = task.displayTitle ?? detail?["displayTitle"]?.string ?? detail?["title"]?.string ?? task.input
            let title = String(source.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(100))
            let prompt = prompts[task.id]
            let card = prompt?.body["id"]?.string.flatMap { pending[$0] }
            let revision = card?["version"]?.number.flatMap { Int(exactly: $0) }
            let destination = prompt?.id ?? detail?["pendingInput"]?.string.flatMap { ids.contains($0) ? $0 : nil }
                ?? detail?["origin"]?.string.flatMap { ids.contains($0) ? $0 : nil } ?? ownerRequests[task.id]
            return .init(id: task.id, title: title.isEmpty ? "Assignment" : title, taskID: task.id, progress: progress,
                         failure: failure, destination: destination,
                         stop: progress?.status == .stopping ? nil : AssignmentStop(task: task, tracked: detail != nil),
                         workshop: WorkshopAttempt(task: task, question: card),
                         revision: revision ?? task.epoch)
        }
        let eventByID = Dictionary(localEvents.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let latestHuman = PersonalChatProvenance.latestRequest(in: localEvents.filter { !snapshot.pinnedEvents.contains($0.id) })?.id
        let trackedOrigins = Set(details.values.compactMap { $0["origin"]?.string })
        let replyItems: [WolfpackChatWorkItem] = (snapshot.raw[.conversationTurns]?.array ?? []).compactMap { turn in
            guard turn["thread"]?.string == thread.id, let id = turn["id"]?.string,
                  !trackedOrigins.contains(id), let request = eventByID[id], request.isOwner,
                  let state = turn["state"]?.string else { return nil }
            let failure = failures.replies[id]?.entry
            let progress: WolfpackProgress?
            if PersonalChatProvenance.isOperational(request) && ["queued", "running"].contains(state) {
                progress = .init(status: state == "queued" ? .queued : .working)
            } else {
                progress = nil
            }
            guard progress != nil || (failure != nil && PersonalChatProvenance.groupsReplyRecovery(request, latestHumanRequest: latestHuman)) else { return nil }
            let title = String((request.text ?? "Reply").split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(100))
            let queued = turn["queued"]?.number.flatMap { Int(exactly: $0) }
            return .init(id: id, title: title.isEmpty ? "Reply" : title, progress: progress, failure: failure,
                         destination: request.id, stop: progress == nil ? nil : queued.map { .reply(queued: $0) },
                         revision: queued)
        }
        return (taskItems + replyItems).sorted { ($0.title, $0.id) < ($1.title, $1.id) }
    }

    func entries(inGroup: Bool) -> [WolfpackChatEntry] {
        guard let thread else { return [] }
        let agents = Dictionary(snapshot.agents.map { ($0.id, WolfpackMember(agent: $0)) }, uniquingKeysWith: { first, _ in first })
        let allTasks = Dictionary(snapshot.tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let tasks = allTasks.filter { $0.value.thread == thread.id }
        let details = work
        let consultations = Dictionary((snapshot.raw[.consultations]?.array ?? []).compactMap { row in
            row["child"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
        let events = snapshot.events.filter { $0.thread == thread.id && $0.hidden != 1 && !snapshot.pinnedEvents.contains($0.id) }
        let failures = PackChatFailures(snapshot: snapshot, thread: thread.id)
        let personal = !inGroup && isPersonal
        let eventByID = Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let latestHuman = PersonalChatProvenance.latestRequest(in: events)?.id
        let trackedOrigins = Set(details.values.compactMap { $0["origin"]?.string })
        let replyRecoveries = failures.replies.compactMap { request, failure -> PackChatFailures.Item? in
            guard personal, let event = eventByID[request], !trackedOrigins.contains(request),
                  PersonalChatProvenance.groupsReplyRecovery(event, latestHumanRequest: latestHuman) else { return failure }
            return nil
        }
        let recoveryRows = (personal ? [] : Array(failures.tasks.values)) + replyRecoveries
        let anchored = Dictionary(grouping: recoveryRows.compactMap { item in item.anchor.map { ($0, item.entry) } }, by: \.0)
        let quoteIDs = Set(events.compactMap { event in
            event.body["quote"]?["event"]?.string ?? event.body["quote"]?["id"]?.string
        })
        let visibleTextThreads: [String: String] = quoteIDs.isEmpty ? [:] : Dictionary(uniqueKeysWithValues: snapshot.events.compactMap { event in
            quoteIDs.contains(event.id) && event.kind == "text" && event.hidden != 1 && event.text?.isEmpty == false
                ? (event.id, event.thread) : nil
        })
        let uploads = Dictionary(uniqueKeysWithValues: events.compactMap { event -> (String, [WolfpackChatAttachment])? in
            guard event.kind == "upload", let files = event.body["files"]?.array else { return nil }
            let attachments: [WolfpackChatAttachment] = files.enumerated().compactMap { index, file in
                guard let type = file["type"]?.string, let name = file["name"]?.string,
                      let hash = file["hash"]?.string else { return nil }
                let size = file["size"]?.number.flatMap { Int(exactly: $0) }
                return .init(id: "\(index)-" + hash, name: name, type: type, size: size, hash: hash)
            }
            return attachments.isEmpty ? nil : (event.id, attachments)
        })
        let captionUploads = Dictionary(events.compactMap { event -> (String, ChatEvent)? in
            guard uploads[event.id] != nil, let caption = event.body["captionEvent"]?.string else { return nil }
            return (caption, event)
        }, uniquingKeysWith: { first, _ in first })
        let cards = Dictionary(snapshot.cards.compactMap { card in card["id"]?.string.map { ($0, card) } },
                               uniquingKeysWith: { first, _ in first })
        let cancelledRoots = PackOwnerQuestion.cancelledRoots(in: snapshot)
        let questions = Dictionary(events.compactMap { event -> (String, WolfpackChatQuestion)? in
            guard event.kind == "card", let task = event.task.flatMap({ allTasks[$0] }),
                  let id = event.body["id"]?.string, let card = cards[id],
                  let presentation = PackOwnerQuestion(card: card, task: task, event: event,
                                                       rootCancelled: cancelledRoots.contains(task.root)),
                  let version = card["version"]?.number.flatMap({ Int(exactly: $0) }),
                  let scope = card["scope"], let question = scope["question"]?.string else { return nil }
            let recordedAnswer: String?
            switch presentation {
            case .pending: recordedAnswer = nil
            case .answered(let answer): recordedAnswer = answer
            }
            return (event.id, .init(id: id, version: version, text: question, context: scope["context"]?.string,
                                    answers: scope["answers"]?.array?.compactMap(\.string).filter { !$0.isEmpty } ?? [],
                                    answerLabels: scope["answerLabels"]?.array?.compactMap(\.string) ?? [],
                                    nextStep: scope["nextStep"]?.string,
                                    canStop: scope["assignmentQuestion"]?.bool == true && scope["behaviorDecision"]?.bool != true,
                                    packMessageBody: scope["packMessageBody"]?.bool == true,
                                    recordedAnswer: recordedAnswer))
        }, uniquingKeysWith: { first, _ in first })
        let designs = Dictionary(events.compactMap { event -> (String, PackDesignDecision)? in
            guard event.kind == "card", let card = event.body["id"]?.string.flatMap({ cards[$0] }),
                  let task = event.task.flatMap({ tasks[$0] }),
                  let decision = PackDesignDecision(card: card, event: event, task: task,
                                                    rootCancelled: cancelledRoots.contains(task.root)) else { return nil }
            return (event.id, decision)
        }, uniquingKeysWith: { first, _ in first })
        let tasksWithQuestions = Set(events.compactMap { event -> String? in
            let waitingForAnswer = questions[event.id].map { $0.recordedAnswer == nil } ?? false
            return waitingForAnswer || designs[event.id]?.state == .pending ? event.task : nil
        })
        let approvals = PackAssignmentApprovals(snapshot: snapshot)
        let tasksWithApprovals = Set(events.compactMap { event in
            approvals.covers(event) ? event.task : nil
        })
        var acknowledgments: [String: ChatEvent] = [:]
        var openings: [String: ChatEvent] = [:]
        for event in events where event.kind == "text" && event.text?.isEmpty == false {
            if event.body["acknowledgment"]?.bool == true,
               let origin = event.body["conversationTurn"]?.string {
                acknowledgments[origin] = event
            }
            if event.body["consultationOpening"]?.bool == true, let task = event.task, openings[task] == nil {
                openings[task] = event
            }
        }

        let humanRequest = personal ? PersonalChatProvenance.latestRequest(in: events) : nil
        var anchors = openings
        for event in events where event.isOwner && event.kind == "text" && event.text?.isEmpty == false {
            guard let id = event.task, anchors[id] == nil, let task = tasks[id] else { continue }
            let acknowledgment = acknowledgments[event.id]
            anchors[id] = acknowledgment?.author == task.owner ? acknowledgment : captionUploads[event.id] ?? event
        }
        for event in events where uploads[event.id] != nil {
            guard let id = event.task, tasks[id] != nil, anchors[id] == nil else { continue }
            anchors[id] = event
        }
        var activity: [String: WolfpackChatEntry] = [:]
        for (id, anchor) in anchors {
            guard !tasksWithQuestions.contains(id), !tasksWithApprovals.contains(id),
                  let task = tasks[id], let progress = progress(task, detail: details[id]) else { continue }
            activity[anchor.id] = .init(id: id, content: .task(agents[task.owner] ?? member, progress),
                                        operatorLane: anchor.operatorLane)
        }
        let eventsByID = Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for (eventID, id) in TaskFollowUps.latest(in: events, anchors: anchors.mapValues(\.id)) {
            guard activity[eventID] == nil, !tasksWithQuestions.contains(id), !tasksWithApprovals.contains(id),
                  let task = tasks[id], let progress = progress(task, detail: details[id]) else { continue }
            activity[eventID] = .init(id: "follow-up-" + id, content: .task(agents[task.owner] ?? member, progress),
                                      operatorLane: eventsByID[eventID]?.operatorLane)
        }
        for turn in snapshot.raw[.conversationTurns]?.array ?? [] {
            guard turn["thread"]?.string == thread.id, let id = turn["id"]?.string,
                  let owner = (turn["member"]?.string).flatMap({ agents[$0] }), activity[id] == nil else { continue }
            let progress: WolfpackProgress
            switch turn["state"]?.string {
            case "queued": progress = .init(status: .queued)
            case "running": progress = .init(status: .working, detail: "Thinking")
            default: continue
            }
            activity[id] = .init(id: "preparing-" + id, content: .preparing(owner, progress),
                                 operatorLane: eventsByID[id]?.operatorLane)
        }

        if personal {
            // Only an exact, current owner request can place work in the transcript. The
            // summary above is independent of loaded message history and task provenance.
            activity.removeAll()
            if let request = humanRequest {
                let anchor = PersonalChatProvenance.activityAnchor(for: request,
                                                                  acknowledgement: acknowledgments[request.id], member: member.id)
                if let id = TaskFollowUps.task(of: request) ?? request.task,
                   let task = tasks[id], task.owner == member.id,
                   PersonalChatProvenance.ownsActivity(request, task: task, origin: details[id]?["origin"]?.string),
                   !tasksWithQuestions.contains(id), !tasksWithApprovals.contains(id),
                   let progress = progress(task, detail: details[id]) {
                    activity[anchor] = .init(id: id, content: .task(member, progress))
                } else if let turn = snapshot.raw[.conversationTurns]?.array?.first(where: {
                    $0["id"]?.string == request.id && $0["thread"]?.string == thread.id && $0["member"]?.string == member.id
                }), let state = turn["state"]?.string, state == "queued" || state == "running" {
                    activity[anchor] = .init(id: "preparing-" + request.id,
                                                 content: .preparing(member, .init(status: state == "queued" ? .queued : .working)))
                }
            }
        }

        let reactionRows = Dictionary(grouping: snapshot.raw[.messageReactions]?.array ?? [], by: { $0["event"]?.string ?? "" })
        let taskStates = Dictionary(snapshot.tasks.map { ($0.id, $0.state) }, uniquingKeysWith: { first, _ in first })
        let answerIDs = Set(consultations.values.compactMap { $0["answer"]?.string })
        // The runtime records the answer IDs used in a continuation. Read only the
        // visible transcript, so private teammate messages cannot become chat rows.
        var repliesByAnswer: [String: [ChatEvent]] = [:]
        for event in events where event.kind == "text" && event.text?.isEmpty == false && agents[event.author] != nil {
            guard event.body["acknowledgment"]?.bool != true,
                  event.body["consultationOpening"]?.bool != true else { continue }
            var sources = Set(event.body["sources"]?.array?.compactMap(\.string) ?? [])
            if let source = event.body["source"]?.string { sources.insert(source) }
            for answer in sources.intersection(answerIDs) {
                repliesByAnswer[answer, default: []].append(event)
            }
        }
        var contacts: [String: WolfpackChatEntry] = [:]
        let deliveryNotes = ReplyDelivery.byReply(Array(details.values))
        var receiptsByReply: [String: [WolfpackChatEntry]] = [:]
        var rounds: [String: (anchor: ChatEvent, participants: [WolfpackConsultationParticipant])] = [:]
        let groupReplies = inGroup ? consultationReplyThreads(in: snapshot, thread: thread.id) : [:]
        for event in events where event.kind == "contact" {
            guard let peerID = event.body["to"]?.string, let peer = agents[peerID] else { continue }
            let consultation = event.task.flatMap { consultations[$0] }
            let taskState = event.task.flatMap { taskStates[$0] }
            let answer = consultation?["answer"]?.string
            let state: WolfpackChatEntry.TeammateState
            if answer != nil {
                state = .replied
            } else if consultation?["unavailable"]?.string != nil || ["cancelled", "failed", "completed", "interrupted"].contains(taskState ?? "") {
                state = .ended
            } else if consultation != nil && ["awaiting_delivery", "queued", "running", "waiting_for_teammate", "waiting_for_input", "waiting_for_approval", "review_pending"].contains(taskState ?? "") {
                state = .waiting
            } else {
                state = .contacted
            }
            if inGroup, let consultation {
                let invocation = consultation["invocation"]?.string ?? event.id
                let recipientThread = answer.flatMap { groupReplies[$0] }
                let canOpen = recipientThread != nil && recipientThread == event.body["pair"]?.string
                rounds[invocation, default: (event, [])].participants.append(
                    .init(id: event.id, member: peer, state: state, canOpenReply: canOpen)
                )
                continue
            }
            let receipt = WolfpackChatEntry(id: event.id, content: .teammates([peer], state: state), timestamp: event.date,
                                             quietWork: personal)
            if let answer, let reply = repliesByAnswer[answer]?.first(where: { reply in
                guard reply.at >= event.at, reply.author == event.author else { return false }
                if let forwardedFrom = reply.body["forwardedFrom"]?.string { return forwardedFrom == peerID }
                return reply.task != nil && reply.task == consultation?["continuation"]?.string
            }) {
                receiptsByReply[reply.id, default: []].append(receipt)
            } else {
                contacts[event.id] = receipt
            }
        }
        for round in rounds.values {
            contacts[round.anchor.id] = .init(id: round.anchor.id, content: .consultation(round.participants), timestamp: round.anchor.date)
        }
        let sent = SentMessage.byEvent(tasks: snapshot.tasks, events: events, thread: thread.id)
        var rows: [WolfpackChatEntry] = []
        for event in events {
            defer {
                if let messages = sent[event.id] {
                    rows.append(.init(id: "sent-" + event.id, content: .sentMessages(messages)))
                }
            }
            let recoveries = anchored[event.id, default: []].map(\.1)
            if event.kind == "error" {
                rows.append(contentsOf: recoveries)
                if event.task == nil, event.body["conversationTurn"]?.string == nil, let detail = event.text {
                    rows.append(.init(id: event.id, content: .failure(.init(title: detail)),
                                      timestamp: event.date))
                }
                continue
            }
            if event.kind == "github_activity" {
                func activityRows(_ key: String) -> [GitHubActivityCard.Row] {
                    (event.body[key]?.array ?? []).compactMap { row in
                        guard let id = row["id"]?.string, let url = row["url"]?.string, let label = row["label"]?.string,
                              let state = row["state"]?.string, let detail = row["detail"]?.string,
                              let at = row["at"]?.number else { return nil }
                        return .init(id: id, url: url, label: label, state: state, detail: detail, at: at, feedback: row["feedback"]?.string)
                    }
                }
                let card = GitHubActivityCard(title: event.body["category"]?.string == "issue_queue" ? "Issue queue" : "Merge Watch",
                                              author: (agents[event.author] ?? member).name,
                                              rows: activityRows("rows"), history: activityRows("history"), fallback: event.text ?? "GitHub activity")
                rows.append(.init(id: event.id, content: .githubActivity(card), timestamp: event.date))
                continue
            }
            if let attachments = uploads[event.id] {
                rows.append(.init(id: event.id, content: .attachments(attachments, caption: nil, delivery: nil),
                                  timestamp: event.date, received: receivedMessages.contains(event.id),
                                  addressedTo: (event.body["groupRecipient"]?.string).flatMap { agents[$0] },
                                  quietWork: personal && PersonalChatProvenance.isOperational(event)))
                if let row = activity[event.id] { rows.append(row) }
                rows.append(contentsOf: recoveries)
                continue
            }
            if let decision = designs[event.id] {
                rows.append(.init(id: event.id, content: .designDecision(agents[event.author] ?? member, decision),
                                  timestamp: event.date))
                continue
            }
            if let question = questions[event.id] {
                rows.append(.init(id: event.id, content: .question(agents[event.author] ?? member, question), timestamp: event.date))
                continue
            }
            if let approval = approvals.approval(for: event, members: agents,
                                                 pending: event.task.flatMap { tasks[$0]?.state } == "waiting_for_approval") {
                rows.append(.init(id: event.id, content: .approval(agents[event.author] ?? member, approval),
                                  timestamp: event.date))
                continue
            }
            if event.kind == "contact" {
                if let receipt = contacts[event.id] { rows.append(receipt) }
                continue
            }
            if event.kind == "outcome" {
                if let text = event.text, !text.isEmpty, let side = event.body["side"]?.string {
                    let returnID = event.body["sideReturn"]?.string
                    let phase = event.body["questPhase"]?.string ?? (
                        text.hasPrefix("Started a side quest: ") ? "start" :
                            (returnID != nil || text.hasPrefix("Done: ") || text.hasPrefix("Ended before it was done: ") ? "end" : nil)
                    )
                    rows.append(.init(id: event.id, content: .sideOutcome(text, side: side, phase: phase, returnID: returnID),
                                      timestamp: event.date))
                }
                continue
            }
            guard event.kind == "text", let text = event.text, !text.isEmpty else { continue }
            let quote: WolfpackChatEntry.Quote? = {
                guard let quote = event.body["quote"], let text = quote["text"]?.string else { return nil }
                if (quote["issue"] != nil || quote["external"] != nil), let sender = quote["sender"]?.string {
                    let label = quote["external"] != nil && quote["delivery"]?.string == "unverified"
                        ? "\(sender) · Delivery unverified" : sender
                    return .init(id: event.id, sender: label, text: text)
                }
                if let id = quote["event"]?.string, let source = quote["thread"]?.string, let sender = quote["sender"]?.string {
                    if event.isOwner && event.body["chiefIntake"] != nil && quote["pack"]?.string != nil {
                        return .init(id: id, sender: sender, text: text, crossPack: true)
                    }
                    return .init(id: id, sender: sender, text: text, thread: visibleTextThreads[id] == source ? source : nil)
                }
                guard let id = quote["id"]?.string else { return nil }
                let author = quote["author"]?.string
                let sender = author == "owner" ? "You" : author.flatMap { agents[$0]?.name }
                    ?? (author?.hasPrefix("guest:") == true ? "Outside agent" : "Earlier message")
                return .init(id: id, sender: sender, text: text, thread: visibleTextThreads[id] == thread.id ? thread.id : nil)
            }()
            let reactions: [WolfpackChatEntry.Reaction] = reactionRows[event.id, default: []].compactMap { row in
                guard let emoji = row["emoji"]?.string, let value = row["count"]?.number,
                      let count = Int(exactly: value), count > 0 else { return nil }
                return .init(emoji: emoji, count: count, mine: row["mine"]?.bool == true)
            }
            if event.isOwner {
                rows.append(.init(id: event.id, content: .owner(text), timestamp: event.date, quote: quote,
                                  reactions: reactions, received: receivedMessages.contains(event.id),
                                  addressedTo: (event.body["groupRecipient"]?.string).flatMap { agents[$0] },
                                  isAddedInstruction: event.body["addedInstruction"]?.bool == true,
                                  operatorLane: event.operatorLane,
                                  quietWork: personal && PersonalChatProvenance.isOperational(event),
                                  mentions: AgentMentions.saved(in: event.body, text: text),
                                  suppressLinkPreview: event.body["suppressLinkPreview"]?.bool == true))
            } else if let author = agents[event.author] {
                rows.append(.init(id: event.id, content: .reply(author, text), timestamp: event.date, quote: quote, reactions: reactions,
                                  operatorLane: event.operatorLane,
                                  quietWork: personal && PersonalChatProvenance.isOperational(event,
                                      origin: event.body["conversationTurn"]?.string.flatMap { eventsByID[$0] }
                                          ?? event.task.flatMap { details[$0]?["origin"]?.string }.flatMap { eventsByID[$0] }),
                                  deliveryNote: deliveryNotes[event.id]))
                rows.append(contentsOf: receiptsByReply[event.id, default: []])
            } else if inGroup, let name = event.outsideAgentName {
                rows.append(.init(id: event.id, content: .reply(.outsideAgent(id: event.author, name: name), text),
                                  timestamp: event.date, quote: quote, reactions: reactions))
            }
            if let row = activity[event.id] { rows.append(row) }
            rows.append(contentsOf: recoveries)
        }
        rows.append(contentsOf: recoveryRows.filter { $0.anchor == nil }.map(\.entry).sorted { $0.id < $1.id })
        return rows
    }

    private func progress(_ task: WorkTask, detail: JSONValue?) -> WolfpackProgress? {
        let state: WolfpackProgress.Status
        switch task.state {
        case "queued": state = .queued
        case "running": state = detail?["state"]?.string == "cancelling" ? .stopping : .working
        case "waiting_for_teammate": state = .waitingForTeammate
        case "waiting_for_input", "waiting_for_approval": state = .needsInput
        default: return nil
        }
        let started = task.started.map { Date(timeIntervalSince1970: $0 / 1000) }
        let progress = detail?["updateKind"]?.string == "progress" ? detail?["updatePayload"]?["detail"]?.string : nil
        let caption = progress.map { String($0.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(150)) }
        let instructionStatus: WolfpackProgress.InstructionStatus?
        if let revision = detail?["revision"]?.number, revision > 1, let applied = detail?["appliedRevision"]?.number {
            instructionStatus = applied < revision ? .saved : .pickedUp
        } else {
            instructionStatus = nil
        }
        return .init(status: state, detail: state == .working ? caption : nil, startedAt: started,
                     tool: state == .working ? detail?["activeTool"]?.string : nil,
                     instructionTarget: Self.instructionTarget(task: task, detail: detail),
                     instructionStatus: instructionStatus)
    }

    static func instructionTarget(task: WorkTask, detail: JSONValue?) -> String? {
        guard let state = detail?["state"]?.string, ["queued", "running"].contains(state),
              ["queued", "running", "waiting_for_teammate"].contains(task.state),
              detail?["pendingInput"]?.string == nil else { return nil }
        let title = String((task.displayTitle ?? detail?["displayTitle"]?.string ?? detail?["title"]?.string ?? task.input)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(180))
        return title.isEmpty ? nil : title
    }
}
