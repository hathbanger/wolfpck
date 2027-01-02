import UniformTypeIdentifiers
import SwiftUI
import WolfpackKit

public struct WolfpackMember: Identifiable, Sendable, Equatable, Codable {
    public let id: String
    public let name: String
    public let color: String
    public let glasses: Bool

    public init(id: String, name: String, color: String, glasses: Bool = false) {
        self.id = id
        self.name = name
        self.color = color
        self.glasses = glasses
    }

    public static func outsideAgent(id: String, name: String) -> Self {
        .init(id: id, name: name, color: "outside")
    }

    public var isOutsideAgent: Bool { id.hasPrefix("guest:") }
}

public struct WolfpackProgress: Sendable, Equatable {
    public enum Status: Sendable, Equatable {
        case queued, working, waitingForTeammate, needsInput, paused, stopping, inReview

        var label: String {
            switch self {
            case .queued: "Queued"
            case .working: "Working"
            case .waitingForTeammate: "Waiting for a teammate"
            case .needsInput: "Needs your input"
            case .paused: "Pack paused"
            case .stopping: "Stopping"
            case .inReview: "In review"
            }
        }
    }

    public let status: Status
    public let detail: String?
    public let startedAt: Date?
    public let instructionTarget: String?
    public let instructionStatus: InstructionStatus?

    public enum InstructionStatus: Sendable, Equatable {
        case saved, pickedUp

        var label: String { self == .saved ? "Instruction saved" : "Instruction picked up" }
    }

    public init(status: Status, detail: String? = nil, startedAt: Date? = nil, tool: String? = nil,
                instructionTarget: String? = nil, instructionStatus: InstructionStatus? = nil) {
        self.status = status
        self.detail = tool.flatMap { DesktopAppearance.toolPhrases[$0] } ?? detail
        self.startedAt = startedAt
        self.instructionTarget = instructionTarget
        self.instructionStatus = instructionStatus
    }
}

public struct WolfpackChatWorkItem: Identifiable, Sendable {
    public let id: String
    public let title: String
    let taskID: String?
    let progress: WolfpackProgress?
    let failure: WolfpackChatEntry?
    let destination: String?
    let stop: AssignmentStop?
    let workshop: WorkshopAttempt?
    let revision: Int?

    public init(id: String, title: String, taskID: String? = nil, progress: WolfpackProgress?, failure: WolfpackChatEntry?,
                destination: String?, stop: AssignmentStop? = nil, workshop: WorkshopAttempt? = nil, revision: Int? = nil) {
        self.stop = stop
        self.workshop = workshop
        self.revision = revision
        self.id = id
        self.title = title
        self.taskID = taskID
        self.progress = progress
        self.failure = failure
        self.destination = destination
    }
}

public struct WolfpackChatEntry: Identifiable, Sendable, Equatable {
    public struct Quote: Sendable, Equatable, Codable {
        public let id: String
        public let sender: String
        public let text: String
        public let thread: String?
        public let crossPack: Bool?

        public init(id: String, sender: String, text: String, thread: String? = nil, crossPack: Bool? = nil) {
            self.id = id
            self.sender = sender
            self.text = text
            self.thread = thread
            self.crossPack = crossPack
        }
    }

    public enum Delivery: Sendable, Equatable, Codable {
        case sending, waitingForConnection, paused, accepted, chooseTeammate, failed(String)
    }

    public enum TeammateState: String, Sendable {
        case waiting = "Waiting for reply"
        case replied = "Reply received"
        case ended = "No reply"
        case contacted = "Contacted"
    }

    public enum Content: Sendable, Equatable {
        case owner(String)
        case outgoing(String, Delivery)
        case attachments([WolfpackChatAttachment], caption: String?, delivery: Delivery?)
        case reply(WolfpackMember, String)
        case githubActivity(GitHubActivityCard)
        case sentMessages([SentMessage])
        case task(WolfpackMember, WolfpackProgress)
        case preparing(WolfpackMember, WolfpackProgress)
        case failure(WolfpackChatFailure)
        case question(WolfpackMember, WolfpackChatQuestion)
        case designDecision(WolfpackMember, PackDesignDecision)
        case approval(WolfpackMember, WolfpackAssignmentApproval)
        case teammates([WolfpackMember], state: TeammateState)
        case consultation([WolfpackConsultationParticipant])
        case sideOutcome(String, side: String, phase: String?, returnID: String?)
    }

    public struct Reaction: Identifiable, Sendable, Equatable {
        public let emoji: String
        public let count: Int
        public let mine: Bool
        public var id: String { emoji }

        public init(emoji: String, count: Int, mine: Bool) {
            self.emoji = emoji
            self.count = count
            self.mine = mine
        }
    }

    public let id: String
    public let content: Content
    public let timestamp: Date?
    public let quote: Quote?
    public let reactions: [Reaction]
    public let received: Bool
    public let addressedTo: WolfpackMember?
    public let canEditQueuedSend: Bool
    public let isAddedInstruction: Bool
    public let operatorLane: String?
    public let quietWork: Bool
    public let mentions: [AgentMention]
    public let suppressLinkPreview: Bool
    public let deliveryNote: String?

    public init(id: String, content: Content, timestamp: Date? = nil, quote: Quote? = nil,
                reactions: [Reaction] = [], received: Bool = false, addressedTo: WolfpackMember? = nil,
                canEditQueuedSend: Bool = false, isAddedInstruction: Bool = false, operatorLane: String? = nil,
                quietWork: Bool = false, mentions: [AgentMention] = [], suppressLinkPreview: Bool = false, deliveryNote: String? = nil) {
        self.id = id
        self.content = content
        self.timestamp = timestamp
        self.quote = quote
        self.reactions = reactions
        self.received = received
        self.addressedTo = addressedTo
        self.canEditQueuedSend = canEditQueuedSend
        self.isAddedInstruction = isAddedInstruction
        self.operatorLane = operatorLane
        self.quietWork = quietWork
        self.mentions = mentions
        self.suppressLinkPreview = suppressLinkPreview
        self.deliveryNote = deliveryNote
    }
}

public struct WolfpackChatLocation: Equatable, Sendable {
    public let entry: String
    public let resumesReading: Bool
    let catchUp: Bool
    let showsConsultationReplies: Bool
    private let request = UUID()

    public init(entry: String, catchUp: Bool = false, resumesReading: Bool = false, showsConsultationReplies: Bool = false) {
        self.entry = entry
        self.catchUp = catchUp
        self.resumesReading = resumesReading
        self.showsConsultationReplies = showsConsultationReplies
    }
}

public struct WolfpackChatDraft: Sendable, Equatable {
    // Every edit goes through this property, so tags follow the text or fall back to plain text.
    public var text: String {
        didSet { mentions = AgentMentions.moved(mentions, from: oldValue, to: text) }
    }
    public private(set) var mentions: [AgentMention]
    public var quote: WolfpackChatEntry.Quote?
    public var groupRecipient: String?
    public internal(set) var attachments: [WolfpackChatAttachment]
    public internal(set) var nextPhotoNumber: Int

    public init(text: String = "", quote: WolfpackChatEntry.Quote? = nil, groupRecipient: String? = nil,
                attachments: [WolfpackChatAttachment] = [], nextPhotoNumber: Int = 1,
                mentions: [AgentMention] = []) {
        self.text = text
        self.mentions = AgentMentions.valid(mentions, in: text)
        self.quote = quote
        self.groupRecipient = groupRecipient
        self.attachments = attachments
        self.nextPhotoNumber = nextPhotoNumber
    }

    mutating func tag(_ member: WolfpackMember, at query: AgentMentions.Query) {
        let next = AgentMentions.insert(member: member.id, name: member.name, at: query, in: text, mentions: mentions)
        text = next.text
        mentions = next.mentions
    }
}

// Building the whole chat and all its modifiers in one pass exhausted the
// iPhone main stack in unoptimized builds. Store a closure so SwiftUI evaluates
// each layer's body after its parent has returned, keeping the view types intact.
private struct ChatLayer<Content: View>: View {
    let content: () -> Content
    var body: some View { content() }
}

public struct WolfpackChat: View {
    public struct Actions {
        let selectMember: (WolfpackMember) -> Void
        let markRead: (() -> Void)?
        let rememberReading: ((String?) -> Void)?
        let selectGroup: ((WolfpackChatGroup) -> Void)?
        let createGroup: (([String], String, String) async throws -> Void)?
        let nameGroups: Bool
        let renameGroup: ((WolfpackChatGroup, String) async throws -> Void)?
        let sendToGroupMember: ((String, [WolfpackChatAttachment], WolfpackChatEntry.Quote?, WolfpackMember) async throws -> Void)?
        let send: (String, WolfpackChatEntry.Quote?) async throws -> Void
        let retrySend: ((String) -> Void)?
        let pauseSend: ((String) -> Void)?
        let beginQueuedEdit: ((String) async -> WolfpackQueuedEdit?)?
        let saveQueuedEdit: ((String, String) async throws -> Void)?
        let discardQueuedSend: ((String) async throws -> Void)?
        let recover: ((WolfpackChatFailure.Recovery) async throws -> Void)?
        let setSavedMessage: ((String, Bool) async throws -> Void)?
        let setMessageVisibility: ((String, Bool) async throws -> Void)?
        let react: ((String, String, Bool) -> Void)?
        let askTeammate: ((String, WolfpackMember, String?) async throws -> Void)?
        let handoffRecipients: [WolfpackMember]
        let handoff: ((WolfpackChatEntry.Quote, String, WolfpackMember) async throws -> Bool)?
        public typealias ChiefSend = @MainActor () async throws -> Void
        public struct ChiefHandoff {
            let pendingNote: String?
            let delivered: Bool
            let send: (String) -> ChiefSend
            let discard: ChiefSend

            public init(pendingNote: String? = nil, delivered: Bool = false,
                        send: @escaping (String) -> ChiefSend, discard: @escaping ChiefSend) {
                self.pendingNote = pendingNote
                self.delivered = delivered
                self.send = send
                self.discard = discard
            }
        }
        public typealias PrepareChief = @MainActor (WolfpackChatEntry.Quote) async throws -> ChiefHandoff?
        public typealias AskPage = @MainActor (String, String, String) async throws -> WolfpackOwnerPage
        let askOwnerPage: AskPage?
        let readOwnerPage: (@MainActor (String) async throws -> WolfpackOwnerPage)?
        let prepareChiefHandoff: PrepareChief?
        let openQuote: ((WolfpackChatEntry.Quote, String) -> Void)?
        let returnToReply: (() -> Void)?
        let returnToReplyTitle: String
        let openConsultationReply: ((String, String) -> Void)?
        let choosePack: (() -> Void)?
        let openSavedMessages: (() -> Void)?
        let openPackHome: (() -> Void)?
        let openPackTeam: (() -> Void)?
        let openModels: (() -> Void)?
        let openLibrary: (() -> Void)?
        let attach: (() -> Void)?
        let sendAttachments: ((String, [WolfpackChatAttachment], WolfpackChatEntry.Quote?) async throws -> Void)?
        let createDesignReview: (([WolfpackClient.Upload], String, String?) async throws -> Void)?
        let readAttachment: ((String, String) async throws -> Data)?
        let viewTask: ((String) -> Void)?
        let addInstruction: ((String, String) async throws -> WolfpackInstructionDelivery)?
        let answerQuestion: ((WolfpackChatQuestion, String) async throws -> Void)?
        let stopQuestion: ((WolfpackChatQuestion) async throws -> Void)?
        let readDesign: ((PackDesignDecision, PackDesignDecision.Variant) async throws -> Data)?
        let submitDesign: ((PackDesignDecision, PackDesignDecision.Answer) async throws -> Void)?
        let decideAssignment: ((String, WolfpackAssignmentApproval.Decision) async throws -> Void)?
        let openAssignment: ((String) -> Void)?
        let viewTeammates: ((String) -> Void)?
        let stopAssignment: ((String, AssignmentStop) async throws -> Void)?
        let handOffAssignment: ((WorkshopAttempt, String?) async throws -> Void)?
        let groupRoom: WolfpackGroupRoomActions?
        public struct Tagging {
            public typealias Send = (String, [AgentMention], [WolfpackChatAttachment], WolfpackChatEntry.Quote?,
                                     WolfpackMember?) async throws -> Void
            let members: [WolfpackMember]
            let send: Send

            public init(members: [WolfpackMember], send: @escaping Send) {
                self.members = members
                self.send = send
            }
        }
        let tagging: Tagging?
        /// Reads what `/` can invoke in one chat. `chat` changes when the conversation does.
        public struct Commands {
            let chat: String
            let load: @MainActor () async throws -> [SlashCommand]

            public init(chat: String, load: @escaping @MainActor () async throws -> [SlashCommand]) {
                self.chat = chat
                self.load = load
            }
        }
        let commands: Commands?
        let sides: SideSessionActions?

        public init(
            selectMember: @escaping (WolfpackMember) -> Void,
            markRead: (() -> Void)? = nil,
            rememberReading: ((String?) -> Void)? = nil,
            send: @escaping (String, WolfpackChatEntry.Quote?) async throws -> Void,
            retrySend: ((String) -> Void)? = nil,
            pauseSend: ((String) -> Void)? = nil,
            beginQueuedEdit: ((String) async -> WolfpackQueuedEdit?)? = nil,
            saveQueuedEdit: ((String, String) async throws -> Void)? = nil,
            discardQueuedSend: ((String) async throws -> Void)? = nil,
            recover: ((WolfpackChatFailure.Recovery) async throws -> Void)? = nil,
            setSavedMessage: ((String, Bool) async throws -> Void)? = nil,
            setMessageVisibility: ((String, Bool) async throws -> Void)? = nil,
            react: ((String, String, Bool) -> Void)? = nil,
            askTeammate: ((String, WolfpackMember, String?) async throws -> Void)? = nil,
            handoffRecipients: [WolfpackMember] = [],
            handoff: ((WolfpackChatEntry.Quote, String, WolfpackMember) async throws -> Bool)? = nil,
            askOwnerPage: AskPage? = nil,
            readOwnerPage: (@MainActor (String) async throws -> WolfpackOwnerPage)? = nil,
            prepareChiefHandoff: PrepareChief? = nil,
            openQuote: ((WolfpackChatEntry.Quote, String) -> Void)? = nil,
            returnToReply: (() -> Void)? = nil,
            returnToReplyTitle: String = "Back to reply",
            openConsultationReply: ((String, String) -> Void)? = nil,
            choosePack: (() -> Void)? = nil,
            openSavedMessages: (() -> Void)? = nil,
            openPackHome: (() -> Void)? = nil,
            openPackTeam: (() -> Void)? = nil,
            openModels: (() -> Void)? = nil,
            openLibrary: (() -> Void)? = nil,
            attach: (() -> Void)? = nil,
            sendAttachments: ((String, [WolfpackChatAttachment], WolfpackChatEntry.Quote?) async throws -> Void)? = nil,
            createDesignReview: (([WolfpackClient.Upload], String, String?) async throws -> Void)? = nil,
            readAttachment: ((String, String) async throws -> Data)? = nil,
            viewTask: ((String) -> Void)? = nil,
            addInstruction: ((String, String) async throws -> WolfpackInstructionDelivery)? = nil,
            answerQuestion: ((WolfpackChatQuestion, String) async throws -> Void)? = nil,
            stopQuestion: ((WolfpackChatQuestion) async throws -> Void)? = nil,
            readDesign: ((PackDesignDecision, PackDesignDecision.Variant) async throws -> Data)? = nil,
            submitDesign: ((PackDesignDecision, PackDesignDecision.Answer) async throws -> Void)? = nil,
            decideAssignment: ((String, WolfpackAssignmentApproval.Decision) async throws -> Void)? = nil,
            openAssignment: ((String) -> Void)? = nil,
            viewTeammates: ((String) -> Void)? = nil,
            handOffAssignment: ((WorkshopAttempt, String?) async throws -> Void)? = nil,
            stopAssignment: ((String, AssignmentStop) async throws -> Void)? = nil,
            selectGroup: ((WolfpackChatGroup) -> Void)? = nil,
            createGroup: (([String], String, String) async throws -> Void)? = nil,
            nameGroups: Bool = false,
            renameGroup: ((WolfpackChatGroup, String) async throws -> Void)? = nil,
            sendToGroupMember: ((String, [WolfpackChatAttachment], WolfpackChatEntry.Quote?, WolfpackMember) async throws -> Void)? = nil,
            groupRoom: WolfpackGroupRoomActions? = nil,
            tagging: Tagging? = nil,
            commands: Commands? = nil,
            sides: SideSessionActions? = nil
        ) {
            self.groupRoom = groupRoom
            self.tagging = tagging
            self.commands = commands
            self.sides = sides
            self.selectMember = selectMember
            self.markRead = markRead
            self.rememberReading = rememberReading
            self.selectGroup = selectGroup
            self.createGroup = createGroup
            self.nameGroups = nameGroups
            self.renameGroup = renameGroup
            self.sendToGroupMember = sendToGroupMember
            self.send = send
            self.retrySend = retrySend
            self.pauseSend = pauseSend
            self.beginQueuedEdit = beginQueuedEdit
            self.saveQueuedEdit = saveQueuedEdit
            self.discardQueuedSend = discardQueuedSend
            self.recover = recover
            self.setSavedMessage = setSavedMessage
            self.setMessageVisibility = setMessageVisibility
            self.react = react
            self.askTeammate = askTeammate
            self.handoffRecipients = handoffRecipients
            self.handoff = handoff
            self.askOwnerPage = askOwnerPage
            self.readOwnerPage = readOwnerPage
            self.prepareChiefHandoff = prepareChiefHandoff
            self.openQuote = openQuote
            self.returnToReply = returnToReply
            self.returnToReplyTitle = returnToReplyTitle
            self.openConsultationReply = openConsultationReply
            self.choosePack = choosePack
            self.openSavedMessages = openSavedMessages
            self.openPackHome = openPackHome
            self.openPackTeam = openPackTeam
            self.openModels = openModels
            self.openLibrary = openLibrary
            self.attach = attach
            self.sendAttachments = sendAttachments
            self.createDesignReview = createDesignReview
            self.readAttachment = readAttachment
            self.viewTask = viewTask
            self.addInstruction = addInstruction
            self.answerQuestion = answerQuestion
            self.stopQuestion = stopQuestion
            self.readDesign = readDesign
            self.submitDesign = submitDesign
            self.decideAssignment = decideAssignment
            self.openAssignment = openAssignment
            self.viewTeammates = viewTeammates
            self.stopAssignment = stopAssignment
            self.handOffAssignment = handOffAssignment
        }
    }

    private let packName: String
    private let packIconURL: URL?
    private let members: [WolfpackMember]
    private let member: WolfpackMember
    private let groups: [WolfpackChatGroup]
    private let group: WolfpackChatGroup?
    @State private var creatingGroup = false
    @State private var expandedOperatorLanes: Set<String> = []
    @State private var editingGroup: WolfpackChatGroup?
    @State private var choosingGroupRecipient = false
    @State private var showsGroupRoom = false
    @State private var savingDraft = false
    @State private var sendError: String?
    @State private var sideTarget: SideTarget?
    @State private var questReading = SideReading<SideSessionList>()
    @State private var questChat: String?
    private let model: String?
    private let entries: [WolfpackChatEntry]
    private let personalWork: [WolfpackChatWorkItem]?
    @State private var assignmentSummary = AssignmentSummaryCache()
    @State private var expandsWork = false
    @State private var selectedAssignment: String?
    @State private var previousAssignments: [String] = []
    @Environment(AssignmentOutbox.self) private var sharedOutbox: AssignmentOutbox?
    @State private var localOutbox = AssignmentOutbox()
    private var outbox: AssignmentOutbox { sharedOutbox ?? localOutbox }
    @State private var showsWorkUpdates = false
    private let theme: String
    private let packColor: String?
    private let backTitle: String
    private let canSend: Bool
    private let isReadOnly: Bool
    private let location: WolfpackChatLocation?
    private let notificationReveal: UUID?
    private let notificationMessageVisible: ((UUID) -> Void)?
    private let chatSwitcherEnabled: Bool
    private let navigationActive: Bool
    private let unreadMembers: [String: Int]
    private let chatDirectory: WolfpackChatDirectorySource?
    private let pinnedChats: Binding<Set<String>>?
    private let savedMessageIDs: Set<String>
    private let visibilityEligibleIDs: Set<String>
    private let hiddenMessages: [WolfpackChatEntry.Quote]
    @State private var showsHiddenMessages = false
    @State private var changingVisibility: Set<String> = []
    @State private var visibilityError: String?
    @State private var lastHiddenMessage: String?
    @State private var changingSavedMessages: Set<String> = []
    @State private var messageSaveFeedback: MessageSaveFeedback?
    private let unreadGroups: [String: Int]
    private let firstUnread: String?
    private let readRevision: Int?
    private let notice: String?
    private let preservesCachedPreviewGap: Bool
    @ScaledMetric(relativeTo: .footnote) private var cachedPreviewGap: CGFloat = 36
    private let retryConnection: (() -> Void)?
    private let actions: Actions

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Binding private var composerDraft: WolfpackChatDraft
    @State private var chatWidth: CGFloat = 0
    @State private var pendingImport: ChatImport?
    @State private var loadingAttachments = false
    @State private var attachmentError: String?
    @State private var mentionCaret = 0
    @State private var closedMention: Int?
    @State private var openContent: ChatContentPreview?

    private var ownerPageOpener: (@MainActor @Sendable (String) -> Void)? {
        guard actions.readOwnerPage != nil else { return nil }
        return { id in
            composerFocused = false
            openContent = .ownerPage(id)
        }
    }

    @State private var queuedEdit: WolfpackQueuedEdit?
    @State private var showsDraftEditor = false
    @State private var designReview: DesignReviewDraft?
    @State private var openingQueuedEdit = false
    @State private var chatMenu: ChatMenu?
    @State private var afterMessageMenu: (() -> Void)?
    @State private var teammateDraft: TeammateDraft?
    @State private var handoffQuote: WolfpackChatEntry.Quote?
    @State private var handoffRecipient: String?
    @State private var instructionTarget: TaskInstructionTarget?
    @Binding private var showsMembers: Bool
    @Binding private var showsPackPicker: Bool
    private let packPicker: WolfpackPackPicker?
    private let openSettings: (() -> Void)?
    private let openWolfProfile: (() -> Void)?
    @State private var activityID: String?
    @State private var showsSearch = false
    @State private var localSearchPreferences = WolfpackPackChatSearch.Preferences()
    @State private var searchReturnAnchor: String?
    @State private var searchLocation: WolfpackChatLocation?
    @State private var returnsToWork = false
    @State private var jumpApplied: WolfpackChatLocation?
    @State private var viewportAtLatest = false
    @State private var highlightedEntry: String?
    @State private var loadingEarlier = false
    private let packSearch: WolfpackPackChatSearch?
    private let earlier: (() async -> Void)?

    private var activeGitHubCard: GitHubActivityCard? {
        guard let activityID, let entry = entries.first(where: { $0.id == activityID }),
              case .githubActivity(let card) = entry.content else { return nil }
        return card
    }

    private var switcherPresented: Binding<Bool> {
        Binding(get: { showsMembers || showsPackPicker }, set: { open in
            if open {
                showsMembers = true
            } else {
                showsPackPicker = false
                showsMembers = false
            }
        })
    }
    @State private var sendFeedback = 0
    @FocusState private var composerFocused: Bool
    @State private var restoreComposerFocus = false
    @State private var followsLatest = true
    @State private var isScrollingByHand = false
    @State private var needsInitialTranscriptScroll = true
    @State private var followMotion = TranscriptFollowMotion()
    @State private var transcriptTrackingOnly = false
    @State private var legacyTranscriptGeometry: TranscriptGeometry?
    @State private var viewportEntry: String?
    @State private var tracksReading = false

    public init(
        packName: String,
        packIconURL: URL? = nil,
        members: [WolfpackMember],
        member: WolfpackMember,
        group: WolfpackChatGroup? = nil,
        groups: [WolfpackChatGroup] = [],
        model: String? = nil,
        entries: [WolfpackChatEntry],
        personalWork: [WolfpackChatWorkItem]? = nil,
        draft: Binding<WolfpackChatDraft>,
        theme: String = "system",
        packColor: String? = nil,
        backTitle: String = "Chats",
        canSend: Bool = true,
        isReadOnly: Bool = false,
        location: WolfpackChatLocation? = nil,
        notificationReveal: UUID? = nil,
        chatSwitcherEnabled: Bool = true,
        navigationActive: Bool = true,
        unreadMembers: [String: Int] = [:],
        unreadGroups: [String: Int] = [:],
        chatDirectory: WolfpackChatDirectorySource? = nil,
        pinnedChats: Binding<Set<String>>? = nil,
        savedMessageIDs: Set<String> = [],
        visibilityEligibleIDs: Set<String> = [],
        hiddenMessages: [WolfpackChatEntry.Quote] = [],
        firstUnread: String? = nil,
        readRevision: Int? = nil,
        packSearch: WolfpackPackChatSearch? = nil,
        earlier: (() async -> Void)? = nil,
        notice: String? = nil,
        preservesCachedPreviewGap: Bool = false,
        retryConnection: (() -> Void)? = nil,
        showsChatDirectory: Binding<Bool>,
        showsPackPicker: Binding<Bool> = .constant(false),
        packPicker: WolfpackPackPicker? = nil,
        openSettings: (() -> Void)? = nil,
        openWolfProfile: (() -> Void)? = nil,
        actions: Actions,
        notificationMessageVisible: ((UUID) -> Void)? = nil
    ) {
        self.packName = packName
        self.packIconURL = packIconURL
        self.members = members
        self.member = member
        self.group = group
        self.groups = groups
        self.model = model
        self.entries = entries
        self.personalWork = personalWork
        self._composerDraft = draft
        self.theme = theme
        self.packColor = packColor
        self.backTitle = backTitle
        self.canSend = canSend
        self.isReadOnly = isReadOnly
        self.location = location
        self.notificationReveal = notificationReveal
        self.notificationMessageVisible = notificationMessageVisible
        self.chatSwitcherEnabled = chatSwitcherEnabled
        self.navigationActive = navigationActive
        self.unreadMembers = unreadMembers
        self.unreadGroups = unreadGroups
        self.chatDirectory = chatDirectory
        self.pinnedChats = pinnedChats
        self.savedMessageIDs = savedMessageIDs
        self.visibilityEligibleIDs = visibilityEligibleIDs
        self.hiddenMessages = hiddenMessages
        self.firstUnread = firstUnread
        self.readRevision = readRevision
        self.packSearch = packSearch
        self.earlier = earlier
        self.notice = notice
        self.preservesCachedPreviewGap = preservesCachedPreviewGap
        self.retryConnection = retryConnection
        self._showsMembers = showsChatDirectory
        self._showsPackPicker = showsPackPicker
        self.packPicker = packPicker
        self.openSettings = openSettings
        self.openWolfProfile = openWolfProfile
        self.actions = actions
    }

    private func chatLayout(_ palette: WolfpackPalette) -> some View {
        HStack(spacing: 0) {
            if sizeClass != .compact {
                rail(palette)
                Rectangle().fill(palette.line).frame(width: 1)
            }
            VStack(spacing: 0) {
                header(palette)
                    .fixedSize(horizontal: false, vertical: true)
                if let personalWork {
                    workSummary(personalWork, palette: palette)
                }
                transcript(palette)
                    .overlay(alignment: .bottom) {
                        if let feedback = messageSaveFeedback {
                            Label(feedback.title, systemImage: feedback.icon)
                                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                .foregroundStyle(feedback.failed ? palette.ink : palette.accent)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(palette.surface, in: Capsule())
                                .overlay { Capsule().strokeBorder(palette.line) }
                                .padding(.bottom, 8)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                if let notice {
                    connectionNotice(notice, palette: palette)
                } else if preservesCachedPreviewGap {
                    Color.clear.frame(height: max(36, cachedPreviewGap))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                if let lastHiddenMessage, hiddenMessages.contains(where: { $0.id == lastHiddenMessage }) {
                    HStack {
                        Text("Message hidden").foregroundStyle(palette.quiet)
                        Spacer()
                        Button("Undo") { changeMessageVisibility(lastHiddenMessage, visible: true) }
                            .disabled(changingVisibility.contains(lastHiddenMessage))
                            .accessibilityLabel("Undo hide message")
                        Button { self.lastHiddenMessage = nil } label: { Image(systemName: "xmark") }
                            .accessibilityLabel("Dismiss message notice")
                    }
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .foregroundStyle(palette.accent)
                    .background(palette.surface)
                }
                if let target = instructionTarget, let add = actions.addInstruction {
                    TaskInstructionComposer(title: target.title, palette: palette, dismiss: { instructionTarget = nil },
                                            didSave: { followsLatest = true }) { text in
                        try await add(target.id, text)
                    }
                    .id(target.id)
                    .padding(.horizontal, sizeClass == .compact ? 12 : 24)
                    .padding(.bottom, 7)
                    .frame(maxWidth: 846)
                } else if isReadOnly {
                    sideStrip(palette)
                    Text("Read-only access")
                        .font(WolfpackType.font(14, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                } else {
                    sideStrip(palette)
                    attachmentStaging(palette)
                    composerDock(palette)
                }
            }
            // Animate the reveal and the dock's height change together, not preparation or send updates.
            .animation(showsAttachmentStaging && !reduceMotion ? .easeOut(duration: 0.24) : nil,
                       value: showsAttachmentStaging)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .background(palette.canvas.ignoresSafeArea())
        .contentShape(Rectangle())
        .coordinateSpace(name: ChatSwipe.space)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { chatWidth = $0 }
        // The reply gesture already excludes this physical edge. Filter before recognition,
        // even on newer iOS, so a vertical drag that starts here still scrolls.
        .modifier(LegacyChatPan(enabled: sizeClass == .compact && openWolfProfile != nil
                                && !showsHiddenMessages && !showsDraftEditor && designReview == nil,
                                start: .trailing, movesRight: false) { distance, _ in
            guard distance >= ChatSwipe.edgeCommitDistance else { return }
            restoreComposerFocus = false
            composerFocused = false
            openWolfProfile?()
        })
    }

    private func chatPanels(_ palette: WolfpackPalette) -> some View {
        ChatLayer { chatLayout(palette) }
        .modifier(WolfpackPanel(isPresented: switcherPresented, palette: palette,
                                maxWidth: sizeClass == .compact ? .infinity : 360,
                                inset: sizeClass == .compact ? 0 : 40, edgeSwipe: false) {
            if showsPackPicker, let packPicker {
                packPicker
            } else if let editingGroup, let renameGroup = actions.renameGroup {
                GroupChatSetup(members: members, palette: palette, canName: true, editing: editingGroup, submit: { _, name, _ in
                    try await renameGroup(editingGroup, name)
                    self.editingGroup = nil
                    showsMembers = false
                }, close: { self.editingGroup = nil })
            } else if creatingGroup, let createGroup = actions.createGroup {
                GroupChatSetup(members: members, palette: palette, canName: actions.nameGroups, submit: { roster, name, request in
                    try await createGroup(roster, name, request)
                    creatingGroup = false
                    showsMembers = false
                }, close: { creatingGroup = false })
            } else {
                agentDrawer(palette)
            }
        })
        .onChange(of: navigationActive) { _, active in
            if !active {
                restoreComposerFocus = false
                composerFocused = false
            }
        }
        .onChange(of: showsMembers) { _, open in
            if !open {
                creatingGroup = false
                editingGroup = nil
            }
        }
        .modifier(WolfpackPanel(isPresented: $showsSearch, palette: palette, edge: .trailing, maxWidth: 520, inset: 0) {
            ChatSearch(entries: entries, packSearch: packSearch,
                       preferences: packSearch?.preferences ?? $localSearchPreferences, restoring: searchReturnAnchor,
                       palette: palette, close: { showsSearch = false }) { id in
                followsLatest = false
                returnsToWork = false
                searchLocation = .init(entry: id)
            }
        })
        .modifier(WolfpackPanel(isPresented: $choosingGroupRecipient, palette: palette, edge: .trailing) {
            if let group {
                groupRecipientPicker(group, palette: palette)
            }
        })
        .modifier(WolfpackPanel(isPresented: $showsGroupRoom, palette: palette, edge: .trailing, maxWidth: 520, inset: 0) {
            if let group, let room = actions.groupRoom {
                GroupRoomPanel(group: group, actions: room, palette: palette) { showsGroupRoom = false }
            }
        })
        .onChange(of: actions.sides?.chat, initial: true) { _, chat in
            questReading.stop()
            questReading = SideReading<SideSessionList>()
            questChat = chat
            if let sides = actions.sides { questReading.refresh(after: .zero, sides.list) }
        }
        .onChange(of: actions.sides?.revision) { _, _ in
            if let sides = actions.sides { questReading.refresh(after: .milliseconds(400), sides.list) }
        }
        .onDisappear { questReading.stop() }
        .onChange(of: location) { _, _ in
            returnsToWork = false
            searchLocation = nil
        }
        .onChange(of: notificationReveal) { _, _ in
            returnsToWork = false
            searchLocation = nil
            showsSearch = false
            openContent = nil
            sideTarget = nil
            showsDraftEditor = false
            designReview = nil
            activityID = nil
            chatMenu = nil
            if location != nil { followsLatest = false }
            restoreComposerFocus = false
            composerFocused = false
        }
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { teammateDraft != nil },
            set: { if !$0 { teammateDraft = nil } }
        ), palette: palette, edge: .trailing) {
            if let draft = teammateDraft {
                TeammateQuestion(members: teammates, question: draft.text, palette: palette, close: { teammateDraft = nil }) { text, teammate in
                    guard let ask = actions.askTeammate else { return false }
                    let submitted = composerDraft
                    try await ask(text, teammate, draft.failedID)
                    sendFeedback += 1
                    if draft.failedID == nil, composerDraft == submitted { composerDraft = .init() }
                    followsLatest = true
                    teammateDraft = nil
                    return true
                }
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { handoffQuote != nil },
            set: { if !$0 { handoffQuote = nil } }
        ), palette: palette, edge: .trailing) {
            if let quote = handoffQuote, let handoff = actions.handoff {
                TeammateQuestion(members: actions.handoffRecipients, question: "", linkedMessage: quote, palette: palette,
                                 prepareChief: actions.prepareChiefHandoff.map { prepare in { try await prepare(quote) } },
                                 recipient: handoffRecipient,
                                 close: { handoffQuote = nil }) { text, recipient in
                    guard try await handoff(quote, text, recipient) else { return false }
                    sendFeedback += 1
                    handoffQuote = nil
                    return true
                }
            }
        })
    }

    private func chatSheets(_ palette: WolfpackPalette) -> some View {
        ChatLayer { chatPanels(palette) }
        .sensoryFeedback(.impact(weight: .light), trigger: sendFeedback)
        .task(id: messageSaveFeedback) {
            guard messageSaveFeedback != nil else { return }
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            messageSaveFeedback = nil
        }
        .task(id: pendingImport?.id) {
            guard let request = pendingImport else { return }
            loadingAttachments = true
            attachmentError = nil
            defer {
                if pendingImport?.id == request.id {
                    loadingAttachments = false
                    pendingImport = nil
                }
            }
            do {
                let initial = composerDraft
                let result = try await request.prepare(for: initial)
                guard pendingImport?.id == request.id, initial.attachments == composerDraft.attachments else { return }
                // The owner can keep typing while Photos downloads a selection.
                var updated = composerDraft
                updated.attachments = result.attachments
                updated.nextPhotoNumber = result.nextPhotoNumber
                composerDraft = updated
            } catch {
                if !Task.isCancelled { attachmentError = error.localizedDescription }
            }
        }
        .sheet(item: $sideTarget) { target in
            if let sides = actions.sides {
                SideSessionsSheet(actions: sides, agent: member.name, palette: palette,
                                  close: { sideTarget = nil }, side: target.side)
            }
        }
        .sheet(isPresented: $showsHiddenMessages) {
            NavigationStack {
                List {
                    if let visibilityError { Text(visibilityError).foregroundStyle(.secondary) }
                    if hiddenMessages.isEmpty { Text("No hidden messages in this chat.") }
                    ForEach(hiddenMessages, id: \.id) { message in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(message.sender).fontWeight(.semibold)
                            Text(message.text).lineLimit(5)
                            Button("Restore message") { changeMessageVisibility(message.id, visible: true) }
                                .disabled(changingVisibility.contains(message.id))
                                .accessibilityIdentifier("restore-message-" + message.id)
                        }
                    }
                }
                .navigationTitle("Hidden messages")
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { showsHiddenMessages = false } } }
            }
        }
        .sheet(isPresented: $showsDraftEditor) {
            ChatDraftEditor(text: $composerDraft.text, destination: groupRecipient?.name ?? group?.name ?? member.name,
                            quote: composerDraft.quote, attachmentCount: composerDraft.attachments.count,
                            palette: palette, close: { showsDraftEditor = false })
        }
        .sheet(item: $designReview) { draft in
            if let create = actions.createDesignReview {
                DesignReviewComposer(draft: draft, palette: palette, close: { designReview = nil }) { files, request, recipient in
                    try await create(files, request, recipient)
                    let imported = Set(draft.files.map(\.id))
                    composerDraft.attachments.removeAll { imported.contains($0.id) }
                    attachmentError = nil
                    sendFeedback += 1
                    designReview = nil
                }
            }
        }
        .task(id: canRestoreComposerFocus) {
            guard canRestoreComposerFocus else { return }
            await Task.yield()
            guard !Task.isCancelled, canRestoreComposerFocus else { return }
            composerFocused = true
            restoreComposerFocus = false
        }
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { queuedEdit != nil },
            set: { if !$0 { queuedEdit = nil } }
        ), palette: palette, edge: .trailing, maxWidth: 520, inset: 0) {
            if let queuedEdit, let save = actions.saveQueuedEdit {
                ChatQueuedSendEditor(edit: queuedEdit, palette: palette, close: { self.queuedEdit = nil },
                                     save: { try await save(queuedEdit.id, $0) },
                                     discard: actions.discardQueuedSend.map { action in { try await action(queuedEdit.id) } })
                    .id(queuedEdit.id)
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { openContent != nil },
            set: { if !$0 { openContent = nil } }
        ), palette: palette, edge: .trailing, maxWidth: 850, inset: 0) {
            if let preview = openContent {
                switch preview {
                case .document(let file, let event):
                    ChatDocumentReader(file: file, palette: palette, read: attachmentReader(file, event: event),
                                       close: { openContent = nil })
                        .id(file.id)
                case .ownerPage(let id):
                    ChatOwnerPageReader(id: id, palette: palette, read: actions.readOwnerPage, ask: actions.askOwnerPage,
                                        close: { openContent = nil })
                        .id(id)
                case .message(let message):
                    ChatMessageReader(message: message, palette: palette, reply: canSend && message.canReply ? {
                        openContent = nil
                        prepareReply(to: message.quote)
                    } : nil, saved: savedMessageIDs.contains(message.quote.id),
                                      setSaved: actions.setSavedMessage == nil ? nil : { toggleSavedMessage(message.quote.id) },
                                      saving: changingSavedMessages.contains(message.quote.id),
                                      saveError: messageSaveFeedback?.message == message.quote.id && messageSaveFeedback?.failed == true
                                        ? messageSaveFeedback?.title : nil,
                                      openOwnerPage: ownerPageOpener,
                                      close: { openContent = nil })
                        .id(message.quote.id)
                case .photos(let files, let opened, let data, let event):
                    ChatPhotoGallery(files: files, opened: opened, data: data, palette: palette,
                                     read: { attachmentReader($0, event: event) }, close: { openContent = nil })
                        .id(opened.id)
                case .design(let decision, let opened, let data):
                    ChatPhotoGallery(files: decision.variants.map(\.photo), opened: opened.photo, data: data, palette: palette,
                                     read: { file in
                        guard let variant = decision.variants.first(where: { $0.photo.id == file.id }),
                              let read = actions.readDesign else { return nil }
                        return { try await read(decision, variant) }
                    }, close: { openContent = nil })
                    .id(opened.photo.id)
                }
            }
        })
        .modifier(WolfpackPanel(isPresented: Binding(
            get: { activeGitHubCard != nil },
            set: { if !$0 { activityID = nil } }
        ), palette: palette, edge: .trailing, maxWidth: 480, inset: 20) {
            if let card = activeGitHubCard {
                MemberPanel(title: card.title + " changes", palette: palette, close: { activityID = nil }) {
                    GitHubActivityHistory(card: card, palette: palette)
                }
            }
        })
    }

    public var body: some View {
        let palette = WolfpackPalette.resolve(theme, scheme: colorScheme)
        ChatLayer { chatSheets(palette) }
        .modifier(ChatMenuOverlay(active: $chatMenu, palette: palette, dismissed: {
            let action = afterMessageMenu
            afterMessageMenu = nil
            action?()
        }) { menu in
            menuContents(menu, palette: palette)
        })
        .background {
            if chatMenu != nil || showsHiddenMessages || showsDraftEditor || designReview != nil || showsWorkUpdates {
                NavigationPanExclusion().allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .transformEnvironment(\.chatGesturesCovered) {
            $0 = $0 || chatMenu != nil || showsWorkUpdates
        }
        .onChange(of: showsMembers) { _, open in
            if open {
                restoreComposerFocus = false
                composerFocused = false
            }
        }
        .onChange(of: teammateDraft?.id) { _, id in
            if id != nil { composerFocused = false }
        }
        .onChange(of: member.id) { _, _ in
            activityID = nil
            pendingImport = nil
            loadingAttachments = false
            chatMenu = nil
            attachmentError = nil
            followsLatest = true
            restoreComposerFocus = false
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { rememberReading() }
            if phase == .background { restoreComposerFocus = false }
        }
        .onDisappear { rememberReading() }
        .task(id: isScrollingByHand ? nil : readingCheckpoint) {
            guard !isScrollingByHand else { return }
            guard readingCheckpoint != nil else { return }
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
            guard !Task.isCancelled else { return }
            rememberReading()
        }
        .task(id: visibleReadRevision) {
            guard visibleReadRevision != nil else { return }
            await Task.yield()
            guard !Task.isCancelled, visibleReadRevision != nil else { return }
            actions.markRead?()
        }
    }

    private var visibleReadRevision: Int? {
        let target = transcriptDestination
        guard followsLatest, viewportAtLatest, !isScrollingByHand, !followMotion.isAnimating,
              !showsMembers, !showsPackPicker, !showsSearch,
              !choosingGroupRecipient, openContent == nil, teammateDraft == nil, handoffQuote == nil,
              activityID == nil, queuedEdit == nil, chatMenu == nil, !showsDraftEditor, designReview == nil,
              target == nil || jumpApplied == target else { return nil }
        return readRevision
    }

    private func earlierButton(_ load: @escaping () async -> Void, anchor: String?, reader: ScrollViewProxy,
                               palette: WolfpackPalette) -> some View {
        Button {
            guard !loadingEarlier else { return }
            loadingEarlier = true
            followsLatest = false
            followMotion.cancel()
            Task {
                await load()
                loadingEarlier = false
                if let anchor { reader.scrollTo(anchor, anchor: .top) }
            }
        } label: {
            HStack(spacing: 8) {
                if loadingEarlier { ProgressView().controlSize(.small) }
                Text(loadingEarlier ? "Loading earlier messages" : "Earlier messages")
            }
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .foregroundStyle(palette.accent)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(loadingEarlier)
        .padding(.bottom, 8)
        .accessibilityIdentifier("chat-earlier-messages")
    }

    private var transcriptDestination: WolfpackChatLocation? {
        guard let target = searchLocation ?? location, entries.contains(where: { $0.id == target.entry }) else { return nil }
        return target
    }

    private struct ReadingCheckpoint: Equatable {
        let entry: String?
    }

    private var readingCheckpoint: ReadingCheckpoint? {
        guard tracksReading else { return nil }
        if followsLatest { return .init(entry: nil) }
        return viewportEntry.map { .init(entry: $0) }
    }

    private func rememberReading() {
        if let checkpoint = readingCheckpoint {
            actions.rememberReading?(checkpoint.entry)
        }
    }

    private func canRemember(_ entry: WolfpackChatEntry) -> Bool {
        switch entry.content {
        case .owner, .reply, .githubActivity, .question, .designDecision, .approval, .attachments(_, _, nil): true
        default: false
        }
    }

    private var unreadCount: Int {
        unreadMembers.values.reduce(0, +) + groups.reduce(0) { $0 + (unreadGroups[$1.id] ?? 0) }
    }

    private func agentDrawer(_ palette: WolfpackPalette) -> some View {
        WolfpackChatDirectory(
                palette: palette, packName: packName, member: member, members: members,
                packIconURL: packIconURL,
                group: group, groups: groups, model: model, unreadMembers: unreadMembers, unreadGroups: unreadGroups,
                source: chatDirectory, pinnedChats: pinnedChats,
                choosePack: actions.choosePack,
                openDashboard: actions.openPackHome.map { openHome in
                    { showsMembers = false; openHome() }
                },
                openTeam: actions.openPackTeam.map { openTeam in
                    {
                        showsMembers = false
                        openTeam()
                    }
                },
                openModels: actions.openModels.map { openModels in
                    {
                        showsMembers = false
                        openModels()
                    }
                },
                createGroup: actions.createGroup.map { _ in { creatingGroup = true } },
                renameGroup: actions.renameGroup == nil ? nil : { editingGroup = $0 },
                selectMember: { item in
                    showsMembers = false
                    actions.selectMember(item)
                },
                selectGroup: actions.selectGroup.map { selectGroup in
                    { item in
                        showsMembers = false
                        selectGroup(item)
                    }
                },
                openSavedMessages: actions.openSavedMessages,
                close: { showsMembers = false }
        )
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
    }

    private var usesTranscriptSwipes: Bool { sizeClass == .compact && group == nil }

    @ViewBuilder private func face(_ member: WolfpackMember, size: CGFloat) -> some View {
        if member.isOutsideAgent {
            OutsideAgentFace(palette: WolfpackPalette.resolve(theme, scheme: colorScheme)).frame(width: size, height: size)
        } else {
            WolfpackFace(color: member.color, glasses: member.glasses)
                .frame(width: size, height: size)
                .frame(width: size + 8, height: size + 8)
                .background(WolfpackPalette.resolve(theme, scheme: colorScheme).packAvatar(packColor), in: Circle())
        }
    }

    private var teammates: [WolfpackMember] { members.filter { $0.id != member.id } }

    private var canAskTeammate: Bool { canSend && actions.askTeammate != nil && !teammates.isEmpty }

    private var groupRecipient: WolfpackMember? {
        group?.members.first { $0.id == composerDraft.groupRecipient }
    }

    private var groupRecipientBlocked: Bool {
        group != nil && composerDraft.groupRecipient != nil && (groupRecipient == nil || actions.sendToGroupMember == nil)
    }

    private var canRestoreComposerFocus: Bool {
        restoreComposerFocus && canSend && scenePhase == .active
            && !choosingGroupRecipient
            && openContent == nil && chatMenu == nil && instructionTarget == nil && !showsDraftEditor
            && !showsMembers && !showsPackPicker && !showsSearch && !showsGroupRoom
    }

    private func holdComposerFocus() {
        restoreComposerFocus = composerFocused
        composerFocused = false
    }

    private func openDraftEditor() {
        guard canSend, !savingDraft else { return }
        holdComposerFocus()
        showsDraftEditor = true
    }

    private func groupRecipientPicker(_ group: WolfpackChatGroup, palette: WolfpackPalette) -> some View {
        MemberPanel(title: "Who should reply?", palette: palette, close: { choosingGroupRecipient = false }) {
            ScrollView {
                VStack(spacing: 6) {
                    Button {
                        composerDraft.groupRecipient = nil
                        choosingGroupRecipient = false
                    } label: {
                        HStack(spacing: 9) {
                            Image(systemName: "person.2").frame(width: 28).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Group default").fontWeight(.semibold)
                                if let coordinator = group.members.first {
                                    Text(coordinator.name + " leads")
                                        .font(WolfpackType.font(13, relativeTo: .caption))
                                        .foregroundStyle(palette.quiet)
                                }
                            }
                            Spacer(minLength: 0)
                            if groupRecipient == nil { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(minHeight: 44)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(groupRecipient == nil ? .isSelected : [])
                    ForEach(group.members) { wolf in
                        MemberRow(member: wolf, selected: groupRecipient?.id == wolf.id, palette: palette) {
                            composerDraft.groupRecipient = wolf.id
                            choosingGroupRecipient = false
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    private func chooseGroupRecipient() {
        holdComposerFocus()
        choosingGroupRecipient = true
    }

    private func rail(_ palette: WolfpackPalette) -> some View {
        ScrollView {
            LazyVStack(spacing: 6) {
                if actions.createGroup != nil || !groups.isEmpty {
                    iconButton("Group chats", icon: "person.2", palette: palette) { showsMembers = true }
                }
                ForEach(members) { item in
                    Button {
                        actions.selectMember(item)
                    } label: {
                        face(item, size: 36)
                            .frame(width: 44, height: 44)
                            .background(group == nil && item.id == member.id ? palette.hover : .clear, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Chat with " + item.name)
                    .accessibilityAddTraits(group == nil && item.id == member.id ? .isSelected : [])
                }
            }
            .padding(.vertical, 10)
        }
        .scrollIndicators(.hidden)
        .frame(width: sizeClass == .compact ? 54 : 78)
        .background(palette.rail.ignoresSafeArea(edges: .vertical))
        .accessibilityLabel("Pack members")
    }

    private func header(_ palette: WolfpackPalette) -> some View {
        Group {
            if sizeClass == .compact {
                CompactChatHeaderLayout(forceStacked: typeSize.isAccessibilitySize) {
                    // Each slot stays a single subview, even when some actions are absent.
                    HStack(spacing: 0) { packPickerButton() }
                    agentPicker(palette)
                    HStack(spacing: 0) { headerActions(palette) }
                }
            } else {
                HStack(spacing: 9) {
                    packPickerButton()
                    Spacer(minLength: 0)
                    agentPicker(palette)
                    Spacer(minLength: 0)
                    headerActions(palette)
                }
            }
        }
        .font(WolfpackType.font(13, relativeTo: .subheadline))
        .foregroundStyle(palette.quiet)
        .padding(.horizontal, sizeClass == .compact ? 4 : 12)
        // A minimum height alone leaves almost no inset when the picker grows.
        .padding(.vertical, sizeClass == .compact ? 6 : 0)
        .frame(minHeight: sizeClass == .compact ? 50 : 58)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    @ViewBuilder private func packPickerButton() -> some View {
        if let choosePack = actions.choosePack {
            Button {
                composerFocused = false
                choosePack()
            } label: {
                Label(backTitle, systemImage: "chevron.left")
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .foregroundStyle(WolfpackPalette.resolve(theme, scheme: colorScheme).accent)
                    .frame(minHeight: 44)
                    .padding(.horizontal, 6)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back to " + backTitle)
            .accessibilityIdentifier("mobile-back-to-chats")
        }
    }

    @ViewBuilder private func agentPicker(_ palette: WolfpackPalette) -> some View {
        if group == nil, let openWolfProfile {
            Button {
                composerFocused = false
                openWolfProfile()
            } label: {
                memberPill(palette, showModel: false, profile: true)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("View " + member.name + "’s profile")
            .accessibilityValue(ChatUnreadBadge.label(unreadCount))
            .accessibilityIdentifier("chat-agent-profile")
        } else if chatSwitcherEnabled && (sizeClass == .compact || group != nil) {
            Button {
                composerFocused = false
                showsMembers = true
            } label: {
                memberPill(palette, showModel: false, picker: true)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(group.map { "Switch chat, current group " + $0.name }
                                ?? "Switch agent, current agent " + member.name)
            .accessibilityValue(ChatUnreadBadge.label(unreadCount))
        } else if let openModels = actions.openModels {
            Button(action: openModels) {
                ViewThatFits(in: .horizontal) {
                    memberPill(palette, showModel: true)
                    memberPill(palette, showModel: false)
                }
                .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Models for " + member.name)
        } else {
            ViewThatFits(in: .horizontal) {
                memberPill(palette, showModel: true)
                memberPill(palette, showModel: false)
            }
        }
    }

    @ViewBuilder private func headerActions(_ palette: WolfpackPalette) -> some View {
        iconButton(packSearch == nil ? "Search chat" : "Search messages", icon: "magnifyingglass", palette: palette) {
            openSearch()
        }
        Menu {
            if group == nil, openWolfProfile != nil, chatSwitcherEnabled {
                Button("Switch chat", systemImage: "bubble.left.and.bubble.right") {
                    composerFocused = false
                    showsMembers = true
                }
            }
            if group != nil, actions.groupRoom != nil {
                Button("Group chat details", systemImage: "info.circle") {
                    holdComposerFocus()
                    showsGroupRoom = true
                }
            }
            if let openPackHome = actions.openPackHome {
                Button("Pack details", systemImage: "square.stack.3d.up") {
                    composerFocused = false
                    openPackHome()
                }
            }
            if let openLibrary = actions.openLibrary {
                Button("Library", systemImage: "books.vertical") {
                    composerFocused = false
                    openLibrary()
                }
            }
            if let openModels = actions.openModels {
                Button("Models", systemImage: "cpu") {
                    composerFocused = false
                    openModels()
                }
            }
            if let openSavedMessages = actions.openSavedMessages {
                Button("Saved messages", systemImage: "bookmark") {
                    composerFocused = false
                    openSavedMessages()
                }
            }
            if let openSettings {
                Button("Settings", systemImage: "gearshape") {
                    composerFocused = false
                    openSettings()
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Chat options")
        .accessibilityIdentifier("mobile-chat-options")
    }

    private func memberPill(_ palette: WolfpackPalette, showModel: Bool, picker: Bool = false, profile: Bool = false) -> some View {
        let wrapsName = sizeClass == .compact || typeSize.isAccessibilitySize
        let shape = RoundedRectangle(cornerRadius: 16)
        return HStack(spacing: 6) {
            if let group {
                GroupChatFaces(group: group, size: sizeClass == .compact ? 19 : 23, palette: palette)
            } else {
                face(member, size: 32)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(group.map { sizeClass == .compact ? $0.compactName : $0.shortName } ?? member.name)
                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(wrapsName ? nil : 1)
                    .fixedSize(horizontal: false, vertical: wrapsName)
                if sizeClass == .compact {
                    Text(packName)
                        .font(WolfpackType.font(12, relativeTo: .caption))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(wrapsName ? 2 : 1)
                }
            }
            if showModel, let model {
                Text("· " + model).lineLimit(1)
            }
            if picker || profile {
                if unreadCount > 0 {
                    Circle().fill(palette.accent).frame(width: 6, height: 6).accessibilityHidden(true)
                }
                Image(systemName: profile ? "chevron.forward" : "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 3)
        .background(palette.surface, in: shape)
        .overlay { shape.strokeBorder(palette.line) }
        .accessibilityElement(children: .combine)
    }

    private var transcriptEntries: [WolfpackChatEntry] {
        guard personalWork != nil else { return entries }
        // Explicit navigation can still reveal the exact saved, quoted or notified event.
        let target = (searchLocation ?? location)?.entry
        return entries.filter { !$0.quietWork || $0.id == target }
    }

    private func workSummary(_ source: [WolfpackChatWorkItem], palette: WolfpackPalette) -> some View {
        let work = source.filter { outbox.visible($0.version) }
        let failures = work.filter { outbox.failure($0.version) != nil }
        let sending = work.isEmpty && source.contains { outbox.sending($0.version) }
        let updates = entries.filter(\.quietWork)
        let header = assignmentSummary.summary(for: work)
        let target = (searchLocation ?? location)?.entry
        let linkedID = target.flatMap { entry in work.first { $0.id == entry || $0.failure?.id == entry }?.id }
        let ids = header.ids
        return Group {
            if !work.isEmpty || !updates.isEmpty || sending {
                summaryPanel(work: work, failures: failures, updates: updates, sending: sending,
                             header: header, palette: palette)
                    .sheet(isPresented: $showsWorkUpdates) { AnyView(workUpdates(updates, palette: palette)) }
            }
        }
        .onChange(of: ids, initial: true) { previous, current in
            selectedAssignment = AssignmentDeckPosition(current, selected: selectedAssignment, replacing: previous)?.id
            previousAssignments = current
            if current.isEmpty && !sending { expandsWork = false }
        }
        .onChange(of: source.map(\.version)) { previous, current in
            outbox.retire(previous, keeping: current)
        }
        .onChange(of: sending) { _, busy in
            if !busy && work.isEmpty { expandsWork = false }
        }
        .onChange(of: linkedID == nil ? nil : (searchLocation ?? location), initial: true) { _, _ in
            guard let id = linkedID, !returnsToWork else { return }
            selectedAssignment = id
            expandsWork = true
        }
        .onChange(of: composerFocused) { _, focused in
            if focused { expandsWork = false }
        }
        .onChange(of: instructionTarget?.id) { _, id in
            if id != nil { expandsWork = false }
        }
    }

    // Keep the generic view types at the sheet boundary small. On iOS 26.2
    // resolving the whole deck and its sheet as one type overflowed the main stack.
    private func summaryPanel(work: [WolfpackChatWorkItem], failures: [WolfpackChatWorkItem],
                              updates: [WolfpackChatEntry], sending: Bool, header: AssignmentSummaryCache.Summary,
                              palette: WolfpackPalette) -> AnyView {
        let ids = header.ids
        return AnyView(
            VStack(spacing: 0) {
                summaryControls(work: work, failures: failures, updates: updates, sending: sending,
                                header: header, palette: palette)
                if !work.isEmpty {
                    AssignmentPulse(tones: header.tones, working: header.pulsing, palette: palette)
                        .padding(.bottom, 8)
                }
                if expandsWork, let position = AssignmentDeckPosition(ids, selected: selectedAssignment, replacing: previousAssignments) {
                    let item = work[position.index]
                    assignmentCard(item, position: position, palette: palette)
                        .id(item.version)
                        .background {
                            NavigationPanExclusion(openingOnly: true)
                                .padding(.leading, max(0, ChatSwipe.edgeWidth - transcriptHorizontalInset))
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                        .transition(reduceMotion ? .identity : .asymmetric(
                            insertion: .scale(scale: 0.95, anchor: .bottom).combined(with: .opacity),
                            removal: .opacity))
                }
            }
            .padding(.horizontal, transcriptHorizontalInset)
            .background(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
        )
    }

    private func summaryControls(work: [WolfpackChatWorkItem], failures: [WolfpackChatWorkItem],
                                 updates: [WolfpackChatEntry], sending: Bool, header: AssignmentSummaryCache.Summary,
                                 palette: WolfpackPalette) -> AnyView {
        AnyView(
            HStack(spacing: 0) {
                Button {
                    composerFocused = false
                    if work.isEmpty {
                        showsWorkUpdates = true
                    } else {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { expandsWork.toggle() }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "tray")
                            .overlay(alignment: .topTrailing) {
                                if header.hasWorking {
                                    Circle().fill(palette.accent).frame(width: 6, height: 6).offset(x: 3, y: -2)
                                }
                            }
                        Text(sending ? "Sending…" : typeSize.isAccessibilitySize ? header.title : header.label)
                            .lineLimit(typeSize.isAccessibilitySize ? 1 : 2)
                            .minimumScaleFactor(0.8)
                            .accessibilityLabel(sending ? "Sending" : header.label)
                        Spacer(minLength: 4)
                        Image(systemName: work.isEmpty ? "chevron.right" : "chevron.down")
                            .rotationEffect(.degrees(expandsWork && !work.isEmpty ? 180 : 0))
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityIdentifier("personal-work-summary")
                .accessibilityHint(expandsWork && !work.isEmpty ? "Hide work" : "Show work")
                if let first = failures.first {
                    Button {
                        composerFocused = false
                        expandsWork = true
                        selectAssignment(first.id)
                    } label: {
                        Text("\(failures.count) failed")
                            .foregroundStyle(AssignmentTone.attention.color(palette))
                            .fixedSize()
                            .frame(minHeight: 44)
                    }
                    .padding(.leading, 8)
                    .accessibilityLabel("Show failed action")
                }
                if expandsWork && !updates.isEmpty && !work.isEmpty {
                    Button {
                        showsWorkUpdates = true
                    } label: {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: 16, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Work updates")
                }
            }
            .buttonStyle(.plain)
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .foregroundStyle(palette.quiet)
        )
    }

    private func selectAssignment(_ id: String) {
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { selectedAssignment = id }
    }

    private func assignmentCard(_ item: WolfpackChatWorkItem, position: AssignmentDeckPosition,
                                palette: WolfpackPalette) -> some View {
        let entry = item.destination.flatMap { id in entries.first { $0.id == id } }
        let approval: WolfpackAssignmentApproval?
        if case .approval(_, let value) = entry?.content { approval = value } else { approval = nil }
        let destination = entry?.id
        return AssignmentCard(item: item, question: question(for: item), approval: approval, palette: palette,
                              position: position, select: selectAssignment, outbox: outbox,
                              answer: actions.answerQuestion, recover: actions.recover,
                              handOff: actions.handOffAssignment, stop: actions.stopAssignment,
                              stopQuestion: actions.stopQuestion, decide: actions.decideAssignment,
                              open: destination.map { destination in {
                                  expandsWork = false
                                  returnsToWork = true
                                  searchLocation = .init(entry: destination)
                              } } ?? item.taskID.flatMap { id in actions.viewTask.map { view in { view(id) } } },
                              instructionControl: item.progress.map { progress in
                                  AnyView(addInstructionControl(progress: progress, taskID: item.taskID, palette: palette))
                              })
    }

    private func workUpdates(_ updates: [WolfpackChatEntry], palette: WolfpackPalette) -> some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(updates) { entry in
                        row(entry, palette: palette, isLatestReply: false)
                    }
                }
                .padding()
            }
            .background(palette.canvas)
            .navigationTitle("Work updates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showsWorkUpdates = false } } }
        }
    }

    private func question(for item: WolfpackChatWorkItem) -> WolfpackChatQuestion? {
        guard let destination = item.destination,
              case .question(_, let question) = entries.first(where: { $0.id == destination })?.content else { return nil }
        return question
    }

    private func workItemLabel(_ item: WolfpackChatWorkItem, palette: WolfpackPalette, linked: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                if linked { Image(systemName: "arrow.up.right").accessibilityHidden(true) }
                Text(item.title).lineLimit(2)
            }
            .foregroundStyle(linked ? palette.accent : palette.ink)
            if let progress = item.progress {
                ActivityLine(progress: progress, palette: palette)
                if let status = progress.instructionStatus {
                    instructionChip(status, palette: palette)
                }
            }
        }
        .frame(minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var transcriptHorizontalInset: CGFloat { sizeClass == .compact ? 14 : 24 }
    private static let transcriptMaxWidth: CGFloat = 798

    private func transcript(_ palette: WolfpackPalette) -> some View {
        ScrollViewReader { reader in
            let entries = transcriptEntries
            let operatorRuns = personalWork == nil ? OperatorLane.runs(entries, id: \.id, label: \.operatorLane) : [:]
            let continuations = SenderRun.continuations(entries, id: \.id, turn: { senderTurn($0) })
            let latestReply = entries.last { entry in
                if case .reply = entry.content { return true }
                return false
            }?.id
            let destination = transcriptDestination
            let notificationEntry = destination == location ? location?.entry : nil
            let reveal = notificationReveal
            let content = ScrollView {
                LazyVStack(spacing: 0) {
                    if entries.isEmpty {
                        if let group, let coordinator = group.members.first {
                            VStack(spacing: 8) {
                                GroupChatFaces(group: group, size: 48, palette: palette)
                                Text(group.rosterName)
                                    .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                                Text(coordinator.name + " leads this chat.")
                                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                                    .foregroundStyle(palette.quiet)
                            }
                            .multilineTextAlignment(.center)
                            .padding(.vertical, 24)
                        } else {
                            face(member, size: 70)
                                .padding(.vertical, 24)
                        }
                    }
                    if let earlier {
                        earlierButton(earlier, anchor: entries.first?.id, reader: reader, palette: palette)
                    }
                    ForEach(entries.filter { entry in
                        operatorRuns[entry.id].map { $0.head == entry.id || expandedOperatorLanes.contains($0.head) } ?? true
                    }) { entry in
                        VStack(spacing: 0) {
                            if entry.id == firstUnread && (!followsLatest || (destination != nil && jumpApplied != destination)) { unreadDivider(palette) }
                            if let run = operatorRuns[entry.id], run.head == entry.id {
                                operatorLane(run, palette: palette)
                            }
                            if operatorRuns[entry.id].map({ expandedOperatorLanes.contains($0.head) }) ?? true {
                                row(entry, palette: palette, isLatestReply: entry.id == latestReply,
                                    continuesRun: continuations.contains(entry.id))
                                    .onGeometryChange(for: UUID?.self) { proxy in
                                        guard reveal != nil, entry.id == notificationEntry else { return nil }
                                        return NotificationMessageViewport.visibleRequest(reveal, row: CGRect(origin: .zero, size: proxy.size),
                                                                                         viewport: proxy.bounds(of: .scrollView))
                                    } action: { request in
                                        if let request { notificationMessageVisible?(request) }
                                    }
                                    .background {
                                        if highlightedEntry == entry.id {
                                            RoundedRectangle(cornerRadius: 16).fill(palette.accent.opacity(0.12))
                                        }
                                    }
                                    .padding(.top, operatorRuns[entry.id]?.head == entry.id ? 8 : 0)
                            }
                        }
                        .padding(.top, entry.id == entries.first?.id ? 0 : transcriptSpacing(before: entry))
                        .onGeometryChange(for: Bool.self) { proxy in
                            guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                            return viewport.midY >= 0 && viewport.midY < proxy.size.height
                        } action: { atCenter in
                            if atCenter && canRemember(entry) { viewportEntry = entry.id }
                        }
                        .id(entry.id)
                    }
                    Color.clear.frame(height: 1).padding(.top, 17).id("chat-bottom").accessibilityHidden(true)
                }
                .padding(.top, 19)
                .padding(.horizontal, transcriptHorizontalInset)
                .padding(.bottom, 10)
                .frame(maxWidth: Self.transcriptMaxWidth)
                .frame(maxWidth: .infinity)
                .frame(minHeight: legacyTranscriptGeometry?.viewportHeight,
                       alignment: entries.isEmpty ? .center : .bottom)
                .onGeometryChange(for: TranscriptGeometry?.self) { proxy in
                    guard let viewport = proxy.bounds(of: .scrollView) else { return nil }
                    return TranscriptGeometry(contentHeight: proxy.size.height, viewportHeight: viewport.height,
                                              distanceToBottom: proxy.size.height - viewport.maxY)
                } action: { geometry in
                    guard let geometry else { return }
                    if #available(iOS 18, *) {
                        // The lazy stack can resolve its initial anchor before the transcript has laid out.
                        guard needsInitialTranscriptScroll, !entries.isEmpty, geometry.viewportHeight > 0 else { return }
                        needsInitialTranscriptScroll = false
                        if followsLatest && !isScrollingByHand && destination == nil { reader.scrollTo("chat-bottom", anchor: .bottom) }
                        return
                    }
                    let previous = legacyTranscriptGeometry
                    legacyTranscriptGeometry = geometry
                    viewportAtLatest = geometry.distanceToBottom <= 44
                    guard !followMotion.isJumpingToLatest else { return }
                    guard let previous else {
                        if destination == nil { reader.scrollTo("chat-bottom", anchor: .bottom) }
                        return
                    }
                    if geometry.contentHeight != previous.contentHeight || geometry.viewportHeight != previous.viewportHeight {
                        if followsLatest { reader.scrollTo("chat-bottom", anchor: .bottom) }
                    } else {
                        followsLatest = geometry.distanceToBottom <= 44
                        if let location, location.resumesReading, jumpApplied != location { return }
                        if destination == nil || jumpApplied == destination { tracksReading = true }
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .accessibilityLabel("Conversation with " + (group?.name ?? member.name))
            .accessibilityIdentifier("chat-transcript")
            .task(id: destination) {
                highlightedEntry = nil
                guard let destination else { return }
                if let run = operatorRuns[destination.entry], !expandedOperatorLanes.contains(run.head) {
                    expandedOperatorLanes.insert(run.head)
                    await Task.yield()
                }
                let anchor: UnitPoint
                if case .designDecision? = entries.first(where: { $0.id == destination.entry })?.content {
                    anchor = .top
                } else {
                    anchor = .center
                }
                tracksReading = false
                followsLatest = false
                followMotion.cancel()
                await Task.yield()
                guard !Task.isCancelled else { return }
                reader.scrollTo(destination.entry, anchor: anchor)
                // A long jump can first land on an estimated position before the lazy rows lay out.
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                if !isScrollingByHand && !followsLatest { reader.scrollTo(destination.entry, anchor: anchor) }
                if destination.catchUp || destination.resumesReading {
                    // The second scroll can expose the latest replies in a short transcript.
                    do { try await Task.sleep(for: .milliseconds(60)) } catch { return }
                    jumpApplied = destination
                    if viewportAtLatest && !isScrollingByHand { followsLatest = true }
                    return
                }
                jumpApplied = destination
                highlightedEntry = destination.entry
                do { try await Task.sleep(for: .seconds(1.25)) } catch { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { highlightedEntry = nil }
            }
            if #available(iOS 18, *) {
                TranscriptEdgeScroll { position in
                    ZStack(alignment: .bottom) {
                        content
                            .defaultScrollAnchor(destination == nil ? .bottom : nil, for: .initialOffset)
                            .defaultScrollAnchor(entries.isEmpty ? .center : .bottom, for: .alignment)
                            .scrollPosition(position)
                            .onScrollPhaseChange { old, phase, context in
                                let wasMoving = old == .interacting || old == .decelerating
                                let moving = phase == .interacting || phase == .decelerating
                                isScrollingByHand = phase == .tracking || moving
                                transcriptTrackingOnly = phase == .tracking
                                if isScrollingByHand {
                                    needsInitialTranscriptScroll = false
                                    if followMotion.isJumpingToLatest { followsLatest = false }
                                    followMotion.cancel()
                                }
                                if moving || (wasMoving && phase == .idle && !followMotion.isAnimating) {
                                    followsLatest = nearLatest(context.geometry)
                                    tracksReading = true
                                }
                                if phase == .idle && old == .tracking && followsLatest {
                                    followBottom(position, animated: true)
                                }
                            }
                            .onScrollGeometryChange(for: Bool.self, of: nearLatest) { _, near in
                                viewportAtLatest = near
                                if isScrollingByHand && !transcriptTrackingOnly { followsLatest = near }
                            }
                            .onScrollGeometryChange(for: TranscriptLayout.self, of: { geometry in
                                TranscriptLayout(contentHeight: geometry.contentSize.height,
                                                 viewportHeight: geometry.containerSize.height)
                            }) { previous, current in
                                guard followsLatest && !isScrollingByHand else { return }
                                // Don't replace the explicit edge animation with a layout correction.
                                guard !followMotion.isJumpingToLatest else { return }
                                guard followMotion.accepts(contentHeight: current.contentHeight,
                                                           viewportHeight: current.viewportHeight, at: .now) else { return }
                                // UIKit is already animating keyboard/composer changes. Only animate
                                // changes to the transcript itself, and serialize rapid layout updates.
                                let grew = current.contentHeight > previous.contentHeight
                                let resized = current.viewportHeight != previous.viewportHeight
                                if resized || needsInitialTranscriptScroll {
                                    followBottom(position, animated: false)
                                } else if grew || followMotion.isAnimating {
                                    followBottom(position, animated: true)
                                } else if !viewportAtLatest {
                                    followBottom(position, animated: false)
                                }
                            }
                        transcriptControls(palette) {
                            // An edge target doesn't need to resolve the off-screen lazy sentinel.
                            jumpToLatest { position.wrappedValue.scrollTo(edge: .bottom) }
                        }
                    }
                }
            } else {
                ZStack(alignment: .bottom) {
                    content.simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { value in
                        guard followMotion.isJumpingToLatest,
                              abs(value.translation.height) > abs(value.translation.width) else { return }
                        followsLatest = false
                        followMotion.cancel()
                    })
                    transcriptControls(palette) {
                        jumpToLatest { reader.scrollTo("chat-bottom", anchor: .bottom) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func transcriptControls(_ palette: WolfpackPalette, jump: @escaping () -> Void) -> some View {
        if actions.returnToReply != nil || !followsLatest {
            HStack {
                if let returnToReply = actions.returnToReply {
                    transcriptReturnButton(actions.returnToReplyTitle, icon: "arrow.uturn.backward", palette: palette) {
                        composerFocused = false
                        returnToReply()
                    }
                } else if returnsToWork {
                    transcriptReturnButton("Back to assignments", icon: "tray", palette: palette) {
                        returnsToWork = false
                        searchLocation = nil
                        expandsWork = true
                        jump()
                    }
                } else if let result = searchLocation?.entry ?? packSearch?.returnAnchor {
                    transcriptReturnButton("Back to results", icon: "magnifyingglass", palette: palette) {
                        openSearch(restoring: result)
                    }
                }
                Spacer(minLength: 8)
                if !followsLatest {
                    Button(action: jump) {
                        Image(systemName: "arrow.down")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 44, height: 44)
                            .background(palette.surface, in: Circle())
                            .overlay { Circle().strokeBorder(palette.line) }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Jump to latest")
                    .accessibilityIdentifier("chat-jump-to-latest")
                }
            }
            .frame(maxWidth: 798)
            .padding(12)
        }
    }

    @available(iOS 18, *)
    private struct TranscriptEdgeScroll<Content: View>: View {
        @State private var position = ScrollPosition(idType: String.self)
        let content: (Binding<ScrollPosition>) -> Content

        var body: some View { content($position) }
    }

    private func jumpToLatest(_ scroll: () -> Void) {
        followsLatest = true
        tracksReading = false
        needsInitialTranscriptScroll = false
        isScrollingByHand = false
        transcriptTrackingOnly = false
        followMotion.cancel()
        if case .animated(let token) = followMotion.request(animated: !reduceMotion && navigationActive, jumpingToLatest: true) {
            withAnimation(.easeInOut(duration: 0.35), completionCriteria: .removed) {
                scroll()
            } completion: {
                // A gesture or a newer command can invalidate this token. Never scroll from here.
                _ = followMotion.complete(token)
            }
        } else {
            withAnimation(nil) { scroll() }
        }
        actions.rememberReading?(nil)
    }

    private func openSearch(restoring result: String? = nil) {
        composerFocused = false
        searchReturnAnchor = result
        showsSearch = true
    }

    private func transcriptReturnButton(_ title: String, icon: String, palette: WolfpackPalette,
                                        action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(palette.ink)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(palette.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(palette.line) }
        }
        .buttonStyle(.plain)
    }

    private func unreadDivider(_ palette: WolfpackPalette) -> some View {
        HStack(spacing: 10) {
            Rectangle().fill(palette.accent.opacity(0.35)).frame(height: 1)
            Text("Unread")
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .fixedSize(horizontal: true, vertical: false)
                .foregroundStyle(palette.accent)
                .accessibilityAddTraits(.isHeader)
            Rectangle().fill(palette.accent.opacity(0.35)).frame(height: 1)
        }
        .padding(.bottom, 10)
    }

    private struct TranscriptLayout: Equatable, Sendable {
        let contentHeight: CGFloat
        let viewportHeight: CGFloat
    }

    @available(iOS 18, *)
    private func followBottom(_ position: Binding<ScrollPosition>, animated: Bool) {
        guard followsLatest && !isScrollingByHand else { return }
        let move = followMotion.request(animated: animated && !reduceMotion && navigationActive)
        performFollowMove(move, position: position)
    }

    @available(iOS 18, *)
    private func performFollowMove(_ move: TranscriptFollowMotion.Move, position: Binding<ScrollPosition>) {
        switch move {
        case .none:
            break
        case .immediate:
            position.wrappedValue.scrollTo(edge: .bottom)
        case .animated(let token):
            guard !reduceMotion && navigationActive else {
                followMotion.cancel()
                position.wrappedValue.scrollTo(edge: .bottom)
                return
            }
            withAnimation(.easeOut(duration: 0.22)) {
                position.wrappedValue.scrollTo(edge: .bottom)
            } completion: {
                let next = followMotion.complete(token)
                guard followsLatest && !isScrollingByHand else {
                    followMotion.cancel()
                    return
                }
                performFollowMove(next, position: position)
            }
        }
    }

    private struct TranscriptGeometry: Equatable, Sendable {
        let contentHeight: CGFloat
        let viewportHeight: CGFloat
        let distanceToBottom: CGFloat
    }

    private func transcriptSpacing(before entry: WolfpackChatEntry) -> CGFloat {
        switch entry.content {
        case .preparing, .task: 4
        default: 17
        }
    }

    private func senderTurn(_ entry: WolfpackChatEntry) -> SenderRun.Turn {
        // Operator messages carry their own label, so they end the owner's run.
        guard entry.operatorLane == nil else { return .other }
        return switch entry.content {
        case .owner, .outgoing, .attachments: .owner(entry.timestamp)
        case .preparing, .task, .teammates: .status
        default: .other
        }
    }

    @available(iOS 18, *)
    private func nearLatest(_ geometry: ScrollGeometry) -> Bool {
        geometry.visibleRect.maxY >= geometry.contentSize.height - 44
    }

    @ViewBuilder
    private func row(_ entry: WolfpackChatEntry, palette: WolfpackPalette, isLatestReply: Bool,
                     continuesRun: Bool = false) -> some View {
        if let addressedTo = entry.addressedTo {
            VStack(alignment: .trailing, spacing: 4) {
                HStack(spacing: 4) {
                    face(addressedTo, size: 16).accessibilityHidden(true)
                    Text("To " + addressedTo.name)
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                        .foregroundStyle(palette.quiet)
                }
                .padding(.trailing, 4)
                rowContent(entry, palette: palette, isLatestReply: isLatestReply, continuesRun: continuesRun)
            }
        } else if case .owner = entry.content, let label = entry.operatorLane {
            VStack(alignment: .trailing, spacing: 4) {
                Text(label)
                    .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                    .foregroundStyle(palette.quiet)
                    .padding(.trailing, 4)
                rowContent(entry, palette: palette, isLatestReply: isLatestReply)
            }
        } else {
            rowContent(entry, palette: palette, isLatestReply: isLatestReply, continuesRun: continuesRun)
        }
    }

    @ViewBuilder
    private func rowContent(_ entry: WolfpackChatEntry, palette: WolfpackPalette, isLatestReply: Bool,
                            continuesRun: Bool = false) -> some View {
        switch entry.content {
        case .owner(let text):
            replyable(entry, text: text, author: nil, palette: palette, continuesRun: continuesRun)
        case .attachments(let attachments, let caption, let delivery):
            attachmentMessage(entry, attachments: attachments, caption: caption, delivery: delivery, palette: palette,
                              continuesRun: continuesRun)
        case .outgoing(let text, let delivery):
            VStack(alignment: .trailing, spacing: 5) {
                // Text selection has its own menu, so an unsent bubble turns it off to offer Delete.
                bubble(entry, text: text, by: nil, palette: palette,
                       received: delivery == .accepted, selectable: !canDelete(delivery), continuesRun: continuesRun)
                    .modifier(UnsentMessageMenu(enabled: canDelete(delivery), text: text,
                                                copy: { copyMessage(.init(id: entry.id, sender: "You", text: text)) },
                                                delete: { deleteUnsent(entry.id) }))
                switch delivery {
                case .sending:
                    Text("Sending…")
                case .waitingForConnection, .paused:
                    queuedDelivery(entry, paused: delivery == .paused, palette: palette)
                case .accepted:
                    EmptyView()
                case .chooseTeammate:
                    Label("Needs a recipient", systemImage: "exclamationmark.circle")
                    if canAskTeammate {
                        Button {
                            teammateDraft = .init(text: text, failedID: entry.id)
                        } label: {
                            Label("Choose teammate", systemImage: "person.2")
                                .padding(.horizontal, 12)
                                .frame(minHeight: 44)
                                .background(palette.surface, in: Capsule())
                                .overlay { Capsule().strokeBorder(palette.line) }
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.ink)
                    } else {
                        Text("Choose a teammate by name")
                    }
                case .failed(let reason):
                    if let retrySend = actions.retrySend {
                        Button("Tap to retry") { retrySend(entry.id) }
                            .accessibilityLabel("Retry sending message")
                            .accessibilityHint(reason)
                    }
                    Text(reason)
                        .multilineTextAlignment(.trailing)
                }
            }
            .font(WolfpackType.font(12, relativeTo: .caption))
            .foregroundStyle(palette.quiet)
        case .preparing(let member, let progress):
            taskActivity(member, progress: progress, taskID: nil, palette: palette)
        case .failure(let failure):
            ChatFailureRow(failure: failure, palette: palette, retry: actions.recover)
                .id(failure.recovery?.attempt)
        case .reply(let member, let text):
            replyable(entry, text: text, author: member, palette: palette, isLatestReply: isLatestReply)
        case .githubActivity(let card):
            GitHubActivityView(entryID: entry.id, card: card, palette: palette) {
                composerFocused = false
                activityID = entry.id
            }
        case .sentMessages(let messages):
            SentMessagesView(messages: messages, palette: palette)
        case .sideOutcome(let text, let side, let phase, let returnID):
            let listing = questList
            let session = listing?.ended.first(where: { $0.id == side }) ?? listing?.open.first(where: { $0.id == side })
            let open: (() -> Void)? = actions.sides == nil ? nil : { openSide(.init(side: side)) }
            if phase == "start" {
                let goal = session?.goal ?? String(text.dropFirst("Started a side quest: ".count))
                let status = session?.externalBlocker == true ? "Blocked" :
                    session?.ended != true ? "Started" : session?.goalMet == true ? "Done" : "Ended before it was done"
                SideOutcomeRow(text: "Side quest · \(status) — \(goal)", singleLine: true, palette: palette, open: open)
            } else if phase == "end", let answer = session?.chatReturn, answer.id == returnID {
                SideOutcomeRow(text: answer.text, answer: true, palette: palette, open: open)
            } else if phase != "end" || (listing != nil && session == nil) {
                SideOutcomeRow(text: text, palette: palette, open: open)
            }
        case .question(let member, let question):
            VStack(alignment: .leading, spacing: 6) {
                byline(member, timestamp: entry.timestamp, palette: palette)
                QuestionCard(question: question, palette: palette, submit: actions.answerQuestion, stop: actions.stopQuestion)
                    .id(question.version)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .designDecision(let member, let decision):
            VStack(alignment: .leading, spacing: 6) {
                byline(member, timestamp: entry.timestamp, palette: palette)
                DesignDecisionCard(decision: decision, palette: palette,
                                   read: actions.readDesign.map { read in { try await read(decision, $0) } },
                                   preview: { variant, bytes in
                    composerFocused = false
                    openContent = .design(decision, opened: variant, data: bytes)
                }, submit: actions.submitDesign.map { submit in { try await submit(decision, $0) } })
                .id(decision.version)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .approval(let member, let approval):
            VStack(alignment: .leading, spacing: 6) {
                byline(member, timestamp: entry.timestamp, palette: palette)
                AssignmentApprovalCard(approval: approval, palette: palette, decide: actions.decideAssignment,
                                       open: actions.openAssignment)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .task(let member, let progress):
            taskActivity(member, progress: progress, taskID: entry.id, palette: palette, showsReceipt: personalWork == nil)
        case .consultation(let participants):
            ConsultationRound(participants: participants, palette: palette,
                              expanded: location?.entry == entry.id && location?.showsConsultationReplies == true) { contact in
                actions.openConsultationReply?(entry.id, contact)
            }
            .frame(maxWidth: .infinity)
        case .teammates(let members, let state):
            if let view = actions.viewTeammates {
                Button { view(entry.id) } label: {
                    contact(members, state: state, palette: palette, link: true)
                }
                .buttonStyle(.plain)
            } else {
                contact(members, state: state, palette: palette, link: false)
            }
        }
    }

    private func taskActivity(_ member: WolfpackMember, progress: WolfpackProgress, taskID: String?, palette: WolfpackPalette,
                              showsReceipt: Bool = true) -> some View {
        let queued = progress.status == .queued
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                if !queued { face(member, size: 19).accessibilityHidden(true) }
                ActivityLine(progress: progress, palette: palette)
                taskControls(progress: progress, taskID: taskID, palette: palette)
            }
            if showsReceipt && (progress.instructionTarget != nil || progress.instructionStatus != nil) {
                instructionReceipt(progress.instructionStatus, palette: palette)
                    .padding(.leading, queued ? 0 : 25)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func taskControls(progress: WolfpackProgress, taskID: String?, palette: WolfpackPalette) -> some View {
        if let taskID, let view = actions.viewTask {
            iconButton("View task", icon: "arrow.up.right", palette: palette) { view(taskID) }
        }
        addInstructionControl(progress: progress, taskID: taskID, palette: palette)
    }

    @ViewBuilder
    private func addInstructionControl(progress: WolfpackProgress, taskID: String?, palette: WolfpackPalette) -> some View {
        if let taskID, let title = progress.instructionTarget, actions.addInstruction != nil {
            Button {
                composerFocused = false
                instructionTarget = .init(id: taskID, title: title)
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.accent)
            .accessibilityLabel("Add instruction")
            .accessibilityHint(title)
            .accessibilityIdentifier("task-instruction-" + taskID)
            .disabled(instructionTarget != nil)
        }
    }

    private func instructionReceipt(_ status: WolfpackProgress.InstructionStatus?, palette: WolfpackPalette) -> some View {
        // Both labels size the slot at the current width and Dynamic Type size.
        ZStack(alignment: .leading) {
            instructionChip(.saved, palette: palette).hidden().accessibilityHidden(true)
            instructionChip(.pickedUp, palette: palette).hidden().accessibilityHidden(true)
        }
        .overlay(alignment: .leading) {
            if let status { instructionChip(status, palette: palette) }
        }
        .transaction {
            $0.animation = nil
            $0.disablesAnimations = true
        }
    }

    private func instructionChip(_ status: WolfpackProgress.InstructionStatus, palette: WolfpackPalette) -> some View {
        Label {
            Text(status.label).foregroundStyle(palette.ink)
        } icon: {
            Image(systemName: status == .saved ? "checkmark" : "checkmark.circle.fill")
                .foregroundStyle(palette.accent)
                .accessibilityHidden(true)
        }
        .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(palette.hover, in: Capsule())
    }

    private func byline(_ author: WolfpackMember?, timestamp: Date?, palette: WolfpackPalette,
                        received: Bool = false, saved: Bool = false, named: Bool = true) -> some View {
        HStack(spacing: 5) {
            if named {
                if let author { face(author, size: 19) }
                Text(author?.name ?? "You").fontWeight(.semibold)
                if author?.isOutsideAgent == true { OutsideAgentBadge(palette: palette) }
                if let timestamp { Text(WolfpackDate.label(timestamp, .message)) }
            }
            if saved {
                Image(systemName: "bookmark.fill")
                    .foregroundStyle(palette.accent)
                    .accessibilityLabel("Saved message")
            }
            if received {
                SentCheck(palette: palette)
                    .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: received)
        .font(WolfpackType.font(12, relativeTo: .caption))
        .foregroundStyle(palette.quiet)
        .accessibilityElement(children: .combine)
    }

    private func replyable(_ entry: WolfpackChatEntry, text: String, author: WolfpackMember?, palette: WolfpackPalette,
                           isLatestReply: Bool = false, continuesRun: Bool = false) -> some View {
        let message = ChatMessageReader.Message(entry: entry, text: text, author: author, canReply: true)
        let prepare = { prepareReply(to: message.quote) }
        let react: ((String) -> Void)? = actions.react.map { send in
            { emoji in
                let adding = entry.reactions.first { $0.emoji == emoji }?.mine != true
                if adding && emoji == QuickReaction.celebrate.rawValue { ChatCelebration.play(palette: palette) }
                send(entry.id, emoji, adding)
            }
        }
        let showActions = { chatMenu = .message(message, react: react) }
        // Keep the latest reply's menu available even when sending and saving are unavailable.
        let showsReadActions = isLatestReply || actions.setSavedMessage != nil
        return VStack(alignment: author == nil ? .trailing : .leading, spacing: 3) {
            bubble(entry, text: text, by: author, palette: palette,
                   received: entry.received, selectable: !canSend,
                   replyGesture: ReplyGesture(enabled: canSend, showsReadActions: showsReadActions,
                                              swipeRight: sizeClass == .compact && !usesTranscriptSwipes,
                                              start: usesTranscriptSwipes ? .transcriptReply : (sizeClass == .compact ? .interior : .anywhere),
                                              chatWidth: chatWidth, palette: palette, reply: prepare,
                                              showActions: showActions),
                   continuesRun: continuesRun)
            reactionChips(entry.reactions, react: react, palette: palette)
        }
    }

    private func copyMessage(_ quote: WolfpackChatEntry.Quote) {
        UIPasteboard.general.string = quote.text
        messageSaveFeedback = .init(message: quote.id, title: "Message copied", icon: "checkmark", failed: false)
        UIAccessibility.post(notification: .announcement, argument: "Message copied")
    }

    private func prepareReply(to quote: WolfpackChatEntry.Quote) {
        guard canSend else { return }
        composerDraft.quote = quote
        composerFocused = true
    }

    @ViewBuilder
    private func reactionChips(_ reactions: [WolfpackChatEntry.Reaction], react: ((String) -> Void)?, palette: WolfpackPalette) -> some View {
        if !reactions.isEmpty {
            HStack(spacing: 4) {
                ForEach(reactions) { reaction in
                    let name = QuickReaction(rawValue: reaction.emoji)?.label ?? reaction.emoji
                    let label = "\(name), \(reaction.count) reactions" + (reaction.mine ? ", includes yours" : "")
                    let chip = Text("\(reaction.emoji) \(reaction.count)")
                        .font(.caption)
                        .foregroundStyle(palette.ink)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 4)
                        .background(reaction.mine ? palette.accent.opacity(0.18) : palette.surface, in: Capsule())
                        .overlay { Capsule().strokeBorder(reaction.mine ? palette.accent : palette.line) }
                    if let react {
                        Button { react(reaction.emoji) } label: {
                            chip.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(label)
                        .accessibilityHint(reaction.mine ? "Remove your reaction" : "Add your reaction")
                    } else {
                        chip.accessibilityLabel(label)
                    }
                }
            }
        }
    }

    private func quotePreview(_ quote: WolfpackChatEntry.Quote, palette: WolfpackPalette, excerptLines: Int = 2) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(quote.sender).fontWeight(.semibold).foregroundStyle(palette.ink)
            Text(quote.text).lineLimit(excerptLines).foregroundStyle(palette.quiet)
        }
        .padding(.leading, 9)
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 2).fill(palette.accent).frame(width: 3)
        }
        .font(WolfpackType.font(12, relativeTo: .caption))
    }

    private func bubble(_ entry: WolfpackChatEntry, text: String, by author: WolfpackMember?,
                        palette: WolfpackPalette, received: Bool = false, selectable: Bool = true,
                        replyGesture: ReplyGesture? = nil, photos: [WolfpackChatAttachment] = [],
                        continuesRun: Bool = false) -> some View {
        let mine = author == nil
        let instruction = mine && entry.isAddedInstruction
        let latch = mine ? nil : LatchUpdate(text)
        let shell = UnevenRoundedRectangle(
            topLeadingRadius: 16, bottomLeadingRadius: mine ? 16 : 5,
            bottomTrailingRadius: mine ? 5 : 16, topTrailingRadius: 16
        )
        let content = VStack(alignment: mine ? .trailing : .leading, spacing: 5) {
            // A continued run drops the name and time but keeps the sent and saved marks.
            if !continuesRun || received || savedMessageIDs.contains(entry.id) {
                byline(author, timestamp: entry.timestamp, palette: palette,
                       received: received, saved: savedMessageIDs.contains(entry.id), named: !continuesRun)
            }
            VStack(alignment: .leading, spacing: 6) {
                if instruction {
                    Label {
                        Text("Added instruction").foregroundStyle(palette.ink)
                    } icon: {
                        Image(systemName: "text.badge.plus")
                            .foregroundStyle(palette.accent)
                            .accessibilityHidden(true)
                    }
                    .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                }
                if latch != nil { LatchHeader(palette: palette) }
                if let quote = entry.quote {
                    if quote.thread != nil || quote.crossPack == true, let open = actions.openQuote {
                        Button {
                            composerFocused = false
                            open(quote, entry.id)
                        } label: {
                            HStack(alignment: .top, spacing: 7) {
                                quotePreview(quote, palette: palette)
                                Image(systemName: "arrow.up.right")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(palette.accent)
                                    .accessibilityHidden(true)
                            }
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Open original message from " + quote.sender)
                    } else {
                        quotePreview(quote, palette: palette)
                    }
                }
                if !photos.isEmpty {
                    ViewThatFits(in: .horizontal) {
                        attachmentPhotos(photos, event: entry.id, palette: palette, columns: 3)
                            .fixedSize(horizontal: true, vertical: false)
                        attachmentPhotos(photos, event: entry.id, palette: palette, columns: 2)
                            .fixedSize(horizontal: true, vertical: false)
                        attachmentPhotos(photos, event: entry.id, palette: palette, columns: 1)
                    }
                }
                ChatMessageText(text: latch?.text ?? text, mentions: mine ? entry.mentions : [], markdown: !mine, selectable: selectable, palette: palette,
                                openOwnerPage: mine ? nil : ownerPageOpener) {
                    composerFocused = false
                    openContent = .message(.init(entry: entry, text: text, author: author, canReply: replyGesture != nil))
                }
                .equatable()
                if !mine, let note = entry.deliveryNote {
                    Label(note, systemImage: "info.circle")
                        .font(WolfpackType.font(14, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if mine, !entry.suppressLinkPreview, LinkPreviewCard.firstLink(text) != nil { LinkPreviewCard(text: text, palette: palette) }
            }
                .padding(.vertical, 9)
                .padding(.horizontal, 12)
                .background { if latch != nil { shell.fill(palette.accent.opacity(0.10)) } }
                .background(instruction || latch != nil ? palette.surface : (mine ? palette.mine : palette.bubble), in: shell)
                .overlay {
                    if instruction { shell.strokeBorder(palette.accent) }
                    if latch != nil { shell.strokeBorder(palette.accent.opacity(0.55)) }
                }
        }
        return Group {
            if let replyGesture { content.modifier(replyGesture) }
            else { content }
        }
        .containerRelativeFrame(.horizontal, alignment: mine ? .trailing : .leading) { width, _ in
            min(width * 0.91, 620)
        }
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
    }

    private func connectionNotice(_ text: String, palette: WolfpackPalette) -> some View {
        HStack(spacing: 8) {
            if retryConnection != nil {
                Image(systemName: "arrow.clockwise").accessibilityHidden(true)
            }
            Text(text)
                .lineLimit(2)
            if let retryConnection {
                Spacer()
                Button("Retry now", action: retryConnection)
                    .fontWeight(.semibold)
                    .foregroundStyle(palette.accent)
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
            }
        }
        .font(WolfpackType.font(13, relativeTo: .footnote))
        .foregroundStyle(palette.quiet)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 36)
        .background(palette.surface)
    }

    private func contact(_ members: [WolfpackMember], state: WolfpackChatEntry.TeammateState, palette: WolfpackPalette, link: Bool) -> some View {
        HStack(spacing: 7) {
            HStack(spacing: -7) {
                ForEach(members.prefix(3)) { face($0, size: 24) }
            }
            Text(members.formattedNames)
                .fontWeight(.semibold)
                .foregroundStyle(palette.ink)
                .lineLimit(1)
            if state == .waiting {
                WolfpackLoadingDots(palette: palette)
                    .transition(.opacity)
            } else if state == .replied {
                Image(systemName: "checkmark")
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
                    .transition(.opacity)
            }
            Text(state.rawValue)
                .foregroundStyle(state == .waiting ? palette.ink : palette.quiet)
                .contentTransition(.opacity)
            if link { Image(systemName: "chevron.down").font(.caption) }
        }
        .font(WolfpackType.font(12, relativeTo: .caption))
        .foregroundStyle(palette.quiet)
        .padding(.horizontal, 11)
        .frame(minHeight: 44)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: state)
        .accessibilityElement(children: .combine)
    }

    private func operatorLane(_ run: OperatorLane.Run, palette: WolfpackPalette) -> some View {
        let expanded = expandedOperatorLanes.contains(run.head)
        return Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                if expanded {
                    expandedOperatorLanes.remove(run.head)
                } else {
                    expandedOperatorLanes.insert(run.head)
                }
            }
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "terminal")
                    .accessibilityHidden(true)
                Text(run.summary)
                    .lineLimit(1)
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.caption)
                    .accessibilityHidden(true)
            }
            .font(WolfpackType.font(12, relativeTo: .caption))
            .foregroundStyle(palette.quiet)
            .padding(.horizontal, 11)
            .frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityLabel(run.summary)
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
        .accessibilityHint(expanded ? "Hides the operator updates" : "Shows the operator updates")
    }

    private func iconButton(_ label: String, icon: String, palette: WolfpackPalette, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var remainingAttachmentCount: Int { WolfpackChatAttachment.maxCount - composerDraft.attachments.count }

    private func importItems(_ items: [ChatImport.Item]) {
        guard canSend, !savingDraft, !loadingAttachments, pendingImport == nil, !items.isEmpty else { return }
        chatMenu = nil
        loadingAttachments = true
        pendingImport = ChatImport(items: items)
    }

    private func attachmentReader(_ file: WolfpackChatAttachment, event: String?) -> (() async throws -> Data)? {
        guard let event, let hash = file.hash, let read = actions.readAttachment else { return nil }
        return { try await read(event, hash) }
    }

    @ViewBuilder private func attachmentTile(_ file: WolfpackChatAttachment, event: String? = nil,
                                             palette: WolfpackPalette, photos: [WolfpackChatAttachment] = [],
                                             compactDraft: Bool = false) -> some View {
        if file.isImage {
            ChatPhotoTile(photo: file, palette: palette, read: attachmentReader(file, event: event), event: event,
                          expanded: event != nil && photos.count == 1, compact: compactDraft) { data in
                if compactDraft { holdComposerFocus() }
                else { composerFocused = false }
                openContent = .photos(photos, opened: file, data: data, event: event)
            }
        } else {
            ChatDocumentTile(file: file, palette: palette, compact: compactDraft) {
                if compactDraft { holdComposerFocus() }
                else { composerFocused = false }
                openContent = .document(file, event: event)
            }
        }
    }

    private var showsAttachmentStaging: Bool {
        !composerDraft.attachments.isEmpty || loadingAttachments || attachmentError != nil
    }

    private func attachmentStaging(_ palette: WolfpackPalette) -> some View {
        VStack(spacing: 0) {
            if showsAttachmentStaging {
                attachmentDraft(palette)
                    .padding(.horizontal, transcriptHorizontalInset)
                    .padding(.bottom, 6)
                    .frame(maxWidth: Self.transcriptMaxWidth)
                    .transition(.asymmetric(insertion: reduceMotion ? .identity : .move(edge: .bottom),
                                            removal: .identity))
            }
        }
        // Keep the entering card from drawing over the composer.
        .clipped()
    }

    private func attachmentDraft(_ palette: WolfpackPalette) -> some View {
        let photos = composerDraft.attachments.filter(\.isImage)
        let hasAttachments = !composerDraft.attachments.isEmpty
        let title = hasAttachments ? "Ready to attach" : (loadingAttachments ? "Preparing attachments…" : "Couldn’t add attachments")
        return VStack(alignment: .leading, spacing: 10) {
            Label("Attachments", systemImage: "paperclip")
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
            Text(title)
                .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if hasAttachments {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(composerDraft.attachments) { file in
                            HStack(spacing: 0) {
                                attachmentTile(file, palette: palette, photos: photos, compactDraft: true)
                                iconButton("Remove " + file.name, icon: "xmark", palette: palette) {
                                    composerDraft.attachments.removeAll { $0.id == file.id }
                                }
                                .disabled(loadingAttachments)
                            }
                            .padding(2)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
                        }
                    }
                }
                .scrollIndicators(.hidden)
                if canSend, actions.createDesignReview != nil, (2...4).contains(photos.count),
                   photos.count == composerDraft.attachments.count {
                    Button {
                        composerFocused = false
                        restoreComposerFocus = false
                        designReview = .init(files: photos, destination: groupRecipient?.name ?? group?.name ?? member.name,
                                             recipient: groupRecipient?.id)
                    } label: {
                        Label("Review designs", systemImage: "photo.on.rectangle.angled")
                    }
                    .buttonStyle(ChatCardActionStyle(palette: palette, pending: false))
                    .font(WolfpackType.font(14, relativeTo: .body, weight: .semibold))
                    .foregroundStyle(palette.ink)
                    .disabled(loadingAttachments || savingDraft || groupRecipientBlocked)
                    .accessibilityIdentifier("review-draft-designs")
                }
            }
            if loadingAttachments {
                if hasAttachments {
                    WolfpackLoadingLine("Preparing attachments…", palette: palette)
                } else {
                    WolfpackLoadingDots(palette: palette).accessibilityHidden(true)
                }
            }
            if let attachmentError {
                Text(attachmentError)
                    .foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Dismiss", systemImage: "xmark") { self.attachmentError = nil }
                    .buttonStyle(ChatCardActionStyle(palette: palette, pending: false))
                    .foregroundStyle(palette.quiet)
            }
        }
        .font(WolfpackType.font(14, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .chatCardSurface(palette)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-attachment-staging")
    }

    private func attachmentPhotos(_ photos: [WolfpackChatAttachment], event: String, palette: WolfpackPalette,
                                  columns: Int) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(0..<((photos.count + columns - 1) / columns), id: \.self) { row in
                HStack(spacing: 6) {
                    ForEach(photos.dropFirst(row * columns).prefix(columns)) { photo in
                        attachmentTile(photo, event: event, palette: palette, photos: photos)
                    }
                }
            }
        }
    }

    private func attachmentMessage(_ entry: WolfpackChatEntry, attachments: [WolfpackChatAttachment], caption: String?,
                                   delivery: WolfpackChatEntry.Delivery?, palette: WolfpackPalette,
                                   continuesRun: Bool = false) -> some View {
        let photos = attachments.filter(\.isImage)
        return VStack(alignment: .trailing, spacing: 6) {
            let received = entry.received || delivery == .accepted
            if let caption, !caption.isEmpty {
                bubble(entry, text: caption, by: nil, palette: palette,
                       received: received, selectable: !canDelete(delivery), photos: photos,
                       continuesRun: continuesRun)
            } else {
                // An image that opens a run still needs the label, as later messages will not repeat it.
                if received || !continuesRun {
                    byline(nil, timestamp: entry.timestamp, palette: palette, received: received, named: !continuesRun)
                }
                if !photos.isEmpty {
                    attachmentPhotos(photos, event: entry.id, palette: palette, columns: 3)
                }
            }
            ForEach(attachments.filter { !$0.isImage }) { file in
                attachmentTile(file, event: entry.id, palette: palette)
            }
            if delivery == .sending {
                Text("Uploading…")
            } else if delivery == .waitingForConnection || delivery == .paused {
                queuedDelivery(entry, paused: delivery == .paused, palette: palette)
            } else if case .failed(let reason) = delivery {
                if let retrySend = actions.retrySend {
                    Button("Retry upload") { retrySend(entry.id) }
                        .accessibilityHint(reason)
                }
                Text(reason).multilineTextAlignment(.trailing)
            }
        }
        .font(WolfpackType.font(13, relativeTo: .caption))
        .foregroundStyle(palette.quiet)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .modifier(UnsentMessageMenu(enabled: canDelete(delivery), text: caption ?? "",
                                    copy: { copyMessage(.init(id: entry.id, sender: "You", text: caption ?? "")) },
                                    delete: { deleteUnsent(entry.id) }))
    }

    private func queuedDelivery(_ entry: WolfpackChatEntry, paused: Bool, palette: WolfpackPalette) -> some View {
        HStack(spacing: 8) {
            Label(paused ? "Send paused" : "Waiting for connection", systemImage: paused ? "pause.circle" : "clock")
            if entry.canEditQueuedSend, let begin = actions.beginQueuedEdit, actions.saveQueuedEdit != nil {
                Button {
                    openingQueuedEdit = true
                    Task {
                        defer { openingQueuedEdit = false }
                        guard let edit = await begin(entry.id) else { return }
                        composerFocused = false
                        queuedEdit = edit
                    }
                } label: {
                    Text("Edit")
                        .fontWeight(.semibold)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .disabled(openingQueuedEdit)
                .accessibilityLabel("Edit queued message")
            }
            if let action = paused ? actions.retrySend : actions.pauseSend {
                Button {
                    action(entry.id)
                } label: {
                    Text(paused ? "Resume" : "Pause")
                        .fontWeight(.semibold)
                        .padding(.horizontal, 8)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .disabled(openingQueuedEdit)
                .accessibilityLabel(paused ? "Resume sending message" : "Pause sending message")
            }
        }
    }

    private var questList: SideSessionList? {
        questChat == actions.sides?.chat ? questReading.value : nil
    }

    @ViewBuilder private func sideStrip(_ palette: WolfpackPalette) -> some View {
        if let sides = actions.sides {
            SideSessionStrip(sides: questList?.open ?? [], focused: composerFocused, typing: composerFocused && !composerDraft.text.isEmpty,
                             palette: palette, open: openSide)
                .id(sides.chat)
                .padding(.horizontal, sizeClass == .compact ? 12 : 24)
        }
    }

    private func openSide(_ target: SideTarget) {
        restoreComposerFocus = false
        composerFocused = false
        sideTarget = target
    }

    private func composerDock(_ palette: WolfpackPalette) -> some View {
        let shape = RoundedRectangle(cornerRadius: 22)
        return VStack(spacing: 3) {
            if composerDraft.quote != nil || composerDraft.groupRecipient != nil || sendError != nil {
                composerContext(palette)
            }
            if LinkPreviewCard.firstLink(composerDraft.text) != nil {
                LinkPreviewCard(text: composerDraft.text, palette: palette)
            }
            if let query = mentionQuery {
                AgentMentionPicker(members: taggable(query), palette: palette) { member in
                    composerDraft.tag(member, at: query)
                } close: { closedMention = query.start }
            }
            if let query = slashQuery, let commands = actions.commands {
                SlashCommandPicker(query: query, load: commands.load, palette: palette) { command in
                    composerDraft.text = SlashCommands.insertion(command)
                }
                .id(commands.chat)
            }
            composer(palette)
        }
        .padding(4)
        .background(palette.surface, in: shape)
        .overlay { shape.strokeBorder(composerFocused ? palette.accent.opacity(0.65) : palette.line) }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: composerFocused)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-composer-dock")
        .padding(.horizontal, sizeClass == .compact ? 12 : 24)
        // The chat stack already ends at the home-indicator or keyboard safe area.
        .padding(.bottom, UIDevice.current.userInterfaceIdiom == .phone ? 0 : 7)
        .frame(maxWidth: 846)
    }

    private var slashQuery: String? {
        guard canSend, composerFocused, !savingDraft else { return nil }
        return SlashCommands.query(in: composerDraft.text)
    }

    private func taggable(_ query: AgentMentions.Query) -> [WolfpackMember] {
        (actions.tagging?.members ?? []).filter { AgentMentions.matches($0.name, query.text) }
    }

    private var mentionQuery: AgentMentions.Query? {
        guard canSend, composerFocused, !savingDraft, composerDraft.mentions.count < AgentMentions.limit,
              let query = AgentMentions.query(in: composerDraft.text, caret: mentionCaret, mentions: composerDraft.mentions),
              query.start != closedMention, !taggable(query).isEmpty else { return nil }
        return query
    }

    private func composerContext(_ palette: WolfpackPalette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if groupRecipientBlocked {
                Button("Use group default") { composerDraft.groupRecipient = nil }
                    .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .accessibilityHint("The selected wolf is unavailable for this message.")
            } else if let recipient = groupRecipient {
                HStack(spacing: 0) {
                    Button(action: chooseGroupRecipient) {
                        HStack(spacing: 7) {
                            face(recipient, size: 23)
                            Text("To " + recipient.name).lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.system(size: 9, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Choose who replies")
                    .accessibilityValue(recipient.name)
                    iconButton("Use group default", icon: "xmark", palette: palette) { composerDraft.groupRecipient = nil }
                }
            }
            if let reply = composerDraft.quote {
                HStack(spacing: 0) {
                    quotePreview(reply, palette: palette, excerptLines: 1)
                    Spacer(minLength: 0)
                    iconButton("Cancel reply", icon: "xmark", palette: palette) { composerDraft.quote = nil }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Replying to " + reply.sender)
            }
            if let sendError {
                Text(sendError).font(WolfpackType.font(13, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 4)
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 2)
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.bubble, in: RoundedRectangle(cornerRadius: 17))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-composer-context")
    }

    private func composer(_ palette: WolfpackPalette) -> some View {
        let text = composerDraft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let canAddAttachments = canSend && actions.sendAttachments != nil
        let enabled = canSend && !showsDraftEditor && !savingDraft && !loadingAttachments && !groupRecipientBlocked
            && (!text.isEmpty || !composerDraft.attachments.isEmpty)
        let destination = groupRecipient?.name ?? (group == nil ? member.name : "group")
        return HStack(alignment: .bottom, spacing: 6) {
            if canAskTeammate && actions.attach == nil && !canAddAttachments {
                iconButton("Ask a teammate", icon: "plus", palette: palette) {
                    teammateDraft = .init(text: composerDraft.text, failedID: nil)
                }
                .background(palette.bubble, in: Circle().inset(by: 3))
            } else if canAskTeammate || canAddAttachments {
                iconButton("Message actions", icon: "plus", palette: palette) {
                    if canAddAttachments {
                        holdComposerFocus()
                        chatMenu = .composer
                    } else { chatMenu = .options }
                }
                .disabled(loadingAttachments || savingDraft)
                .background(palette.bubble, in: Circle().inset(by: 3))
            } else if let attach = actions.attach {
                iconButton("Add attachment", icon: "plus", palette: palette, perform: attach)
                    .background(palette.bubble, in: Circle().inset(by: 3))
            }
            if canSend, group != nil, actions.sendToGroupMember != nil, composerDraft.groupRecipient == nil {
                iconButton("Choose who replies", icon: "at", palette: palette, perform: chooseGroupRecipient)
                    .background(palette.bubble, in: Circle().inset(by: 3))
                    .accessibilityValue("Group default")
            }
            TextField("Message " + destination + "…", text: $composerDraft.text, axis: .vertical)
                .font(WolfpackType.font(17, relativeTo: .body))
                .lineLimit(typeSize.isAccessibilitySize ? 1...2 : 1...5)
                .padding(.vertical, 11)
                .padding(.leading, actions.attach == nil && !canAskTeammate && !canAddAttachments ? 10 : 0)
                .accessibilityLabel("Message " + destination)
                .focused($composerFocused)
                .onChange(of: composerDraft.text) { before, after in
                    // SwiftUI on iOS 17 has no caret binding. Typing leaves the caret at the end of the edit.
                    mentionCaret = AgentMentions.editEnd(from: before, to: after)
                    if let closed = closedMention, mentionCaret <= closed { closedMention = nil }
                }
            if canSend && !savingDraft && (text.count >= (typeSize.isAccessibilitySize ? 35 : 80)
                || composerDraft.text.contains(where: \.isNewline)
                || (!canAskTeammate && !canAddAttachments && !text.isEmpty)) {
                iconButton("Expand draft", icon: "arrow.up.left.and.arrow.down.right", palette: palette,
                           perform: openDraftEditor)
            }
            Button {
                let outgoing = composerDraft
                let recipient = groupRecipient
                let sideGoal = actions.sides == nil ? nil : SideSessions.goal(in: text)
                if sideGoal == "", outgoing.attachments.isEmpty {
                    sendError = nil
                    composerDraft.text = ""
                    openSide(.init())
                    return
                }
                savingDraft = true
                sendError = nil
                sendFeedback += 1
                followsLatest = true
                Task {
                    defer { savingDraft = false }
                    do {
                        if sideGoal != nil, let start = actions.sides?.start {
                            // Not queued: a refused start leaves everything typed in the box, with the reason.
                            try await start(text, outgoing)
                        } else if !outgoing.mentions.isEmpty {
                            guard let tagging = actions.tagging else { throw AgentTagsUnavailable() }
                            try await tagging.send(text, AgentMentions.trimmed(outgoing.mentions, in: outgoing.text),
                                                   outgoing.attachments, outgoing.quote, recipient)
                        } else if let recipient, let sendToGroupMember = actions.sendToGroupMember {
                            try await sendToGroupMember(text, outgoing.attachments, outgoing.quote, recipient)
                        } else if outgoing.attachments.isEmpty {
                            try await actions.send(text, outgoing.quote)
                        } else if let sendAttachments = actions.sendAttachments {
                            try await sendAttachments(text, outgoing.attachments, outgoing.quote)
                        } else {
                            return
                        }
                        if composerDraft == outgoing {
                            composerDraft = .init()
                            attachmentError = nil
                        }
                    } catch {
                        sendError = error.localizedDescription
                    }
                }
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(palette.surface)
                    .frame(width: 34, height: 34)
                    .background(palette.ink.opacity(enabled ? 1 : 0.28), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
            .accessibilityLabel("Send message")
        }
    }

    @ViewBuilder
    private func menuContents(_ menu: ChatMenu, palette: WolfpackPalette) -> some View {
        switch menu {
        case .composer:
            ChatImportSheet(palette: palette, entries: entries, remaining: max(0, remainingAttachmentCount),
                            read: actions.readAttachment, canLinkPages: actions.readOwnerPage != nil,
                            add: importItems, link: { link in
                chatMenu = nil
                composerDraft.text += (composerDraft.text.isEmpty || composerDraft.text.last?.isWhitespace == true ? "" : " ") + link
            }, close: { chatMenu = nil }) {
                composerOptions(palette)
            }
        case .options:
            composerOptions(palette)
        case .message(let message, let react):
            let quote = message.quote
            if let react {
                HStack(spacing: 2) {
                    ForEach(QuickReaction.allCases, id: \.self) { emoji in
                        Button {
                            chatMenu = nil
                            react(emoji.rawValue)
                        } label: {
                            Text(emoji.rawValue).font(.title2)
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("React with " + emoji.label)
                    }
                }
                .frame(maxWidth: .infinity)
                Rectangle().fill(palette.line).frame(height: 1)
            }
            let tiles = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
            tiles {
                if canSend {
                    menuButton("Reply", icon: "arrowshape.turn.up.left", tile: true) { prepareReply(to: quote) }
                }
                if canSend && actions.handoff != nil && (!actions.handoffRecipients.isEmpty || actions.prepareChiefHandoff != nil) {
                    menuButton("Send to agent", icon: "paperplane", tile: true) {
                        composerFocused = false
                        handoffRecipient = nil
                        handoffQuote = quote
                    }
                }
                if actions.setSavedMessage != nil {
                    let saved = savedMessageIDs.contains(quote.id)
                    menuButton(saved ? "Remove saved message" : "Save message",
                               icon: saved ? "bookmark.slash" : "bookmark", tile: true) {
                        toggleSavedMessage(quote.id)
                    }
                    .disabled(changingSavedMessages.contains(quote.id))
                }
            }
            if canSend && actions.handoff != nil && !actions.handoffRecipients.isEmpty {
                MessageTeammateRow(members: actions.handoffRecipients, palette: palette) { member in
                    afterMessageMenu = {
                        composerFocused = false
                        handoffRecipient = member.id
                        handoffQuote = quote
                    }
                    chatMenu = nil
                }
            }
            VStack(spacing: 0) {
                menuButton("Copy message", icon: "doc.on.doc") { copyMessage(quote) }
                menuButton("Select text", icon: "text.cursor") { openContent = .message(message) }
                ShareLink(item: quote.text) {
                    Label("Share…", systemImage: "square.and.arrow.up")
                        .font(WolfpackType.font(15, relativeTo: .body))
                        .padding(.horizontal, 10)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .background(palette.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: 12))
            if actions.setMessageVisibility != nil, visibilityEligibleIDs.contains(quote.id) {
                menuButton("Hide from chat", icon: "eye.slash") { changeMessageVisibility(quote.id, visible: false) }
                    .disabled(changingVisibility.contains(quote.id))
                    .background(palette.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: 12))
            }
            if message.author == nil {
                Text("Sent messages can’t be deleted.")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
            }
        }
    }

    private func canDelete(_ delivery: WolfpackChatEntry.Delivery?) -> Bool {
        guard actions.discardQueuedSend != nil else { return false }
        switch delivery {
        case .failed?, .chooseTeammate?: return true
        default: return false
        }
    }

    private func deleteUnsent(_ id: String) {
        guard let discard = actions.discardQueuedSend else { return }
        Task {
            do {
                try await discard(id)
            } catch {
                let title = "Couldn’t delete message"
                messageSaveFeedback = .init(message: id, title: title, icon: "exclamationmark.circle", failed: true)
                UIAccessibility.post(notification: .announcement, argument: title)
            }
        }
    }

    private func changeMessageVisibility(_ id: String, visible: Bool) {
        guard let update = actions.setMessageVisibility, changingVisibility.insert(id).inserted else { return }
        visibilityError = nil
        Task {
            defer { changingVisibility.remove(id) }
            do {
                try await update(id, visible)
                if visible {
                    if lastHiddenMessage == id { lastHiddenMessage = nil }
                } else { lastHiddenMessage = id }
                let title = visible ? "Message restored" : "Message hidden"
                messageSaveFeedback = .init(message: id, title: title, icon: "checkmark", failed: false)
                UIAccessibility.post(notification: .announcement, argument: title)
            } catch {
                let title = visible ? "Couldn’t restore message" : "Couldn’t hide message"
                visibilityError = title
                messageSaveFeedback = .init(message: id, title: title, icon: "exclamationmark.circle", failed: true)
                UIAccessibility.post(notification: .announcement, argument: title)
            }
        }
    }

    private func toggleSavedMessage(_ id: String) {
        guard let update = actions.setSavedMessage, changingSavedMessages.insert(id).inserted else { return }
        let next = !savedMessageIDs.contains(id)
        Task {
            defer { changingSavedMessages.remove(id) }
            let feedback: MessageSaveFeedback
            do {
                try await update(id, next)
                feedback = .init(message: id, title: next ? "Message saved" : "Removed from saved messages",
                                 icon: next ? "bookmark.fill" : "bookmark.slash", failed: false)
            } catch {
                feedback = .init(message: id, title: next ? "Couldn’t save message" : "Couldn’t remove saved message",
                                 icon: "exclamationmark.circle", failed: true)
            }
            messageSaveFeedback = feedback
            UIAccessibility.post(notification: .announcement, argument: feedback.title)
        }
    }

    @ViewBuilder private func composerOptions(_ palette: WolfpackPalette) -> some View {
        if actions.setMessageVisibility != nil, !hiddenMessages.isEmpty {
            menuButton("Hidden messages", icon: "eye.slash") { showsHiddenMessages = true }
        }
        if canSend && !savingDraft {
            menuButton("Expand draft", icon: "arrow.up.left.and.arrow.down.right", action: openDraftEditor)
        }
        if canSend && actions.sendAttachments != nil {
            PasteButton(supportedContentTypes: [.image]) { items in
                importItems(items.map(ChatImport.Item.paste))
            }
            .tint(palette.accent)
            .frame(minHeight: 44)
            .padding(.leading, 10)
            .disabled(loadingAttachments || remainingAttachmentCount <= 0)
            .accessibilityLabel("Paste images")
        }
        if let attach = actions.attach {
            menuButton("Add attachment", icon: "paperclip", action: attach)
        }
        if canAskTeammate {
            menuButton("Ask a teammate", icon: "person.2") {
                composerFocused = false
                teammateDraft = .init(text: composerDraft.text, failedID: nil)
            }
            .disabled(!composerDraft.attachments.isEmpty || loadingAttachments)
        }
    }

    private func menuButton(_ title: String, icon: String, tile: Bool = false,
                            action: @escaping () -> Void) -> some View {
        Button {
            if case .message(_, _)? = chatMenu {
                // Run after the sheet has gone, so the reader, picker or keyboard it opens can appear.
                afterMessageMenu = action
                chatMenu = nil
            } else {
                chatMenu = nil
                action()
            }
        } label: {
            if tile {
                VStack(spacing: 6) {
                    Image(systemName: icon).font(.title3)
                    Text(title)
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .multilineTextAlignment(.center)
                }
                .padding(8)
                .frame(maxWidth: .infinity, minHeight: 72)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
            } else {
                Label(title, systemImage: icon)
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .padding(.horizontal, 10)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
    }
}

private struct UnsentMessageMenu: ViewModifier {
    let enabled: Bool
    let text: String
    let copy: () -> Void
    let delete: () -> Void
    @State private var confirming = false

    func body(content: Content) -> some View {
        if enabled {
            content
                .contextMenu {
                    if !text.isEmpty {
                        Button("Copy", systemImage: "doc.on.doc", action: copy)
                        ShareLink(item: text) { Label("Share…", systemImage: "square.and.arrow.up") }
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) { confirming = true }
                }
                .confirmationDialog("Delete this unsent message?", isPresented: $confirming, titleVisibility: .visible) {
                    Button("Delete", role: .destructive, action: delete)
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This removes the copy on this device. It does not unsend anything Wolfpack already received.")
                }
        } else {
            content
        }
    }
}

private struct MessageSaveFeedback: Equatable {
    let message: String
    let title: String
    let icon: String
    let failed: Bool
}

private struct TaskInstructionTarget {
    let id: String
    let title: String
}

private enum ChatMenu {
    case composer, options
    case message(ChatMessageReader.Message, react: ((String) -> Void)?)
}

private enum ChatContentPreview {
    case photos([WolfpackChatAttachment], opened: WolfpackChatAttachment, data: Data, event: String?)
    case ownerPage(String)
    case document(WolfpackChatAttachment, event: String?)
    case message(ChatMessageReader.Message)
    case design(PackDesignDecision, opened: PackDesignDecision.Variant, data: Data)
}

private struct ChatMessageSheet: Identifiable {
    let id: String
    let menu: ChatMenu
}

private struct ChatMenuOverlay<MenuContent: View>: ViewModifier {
    @Binding var active: ChatMenu?
    let palette: WolfpackPalette
    let dismissed: () -> Void
    @ViewBuilder var menu: (ChatMenu) -> MenuContent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var messageSheet: ChatMessageSheet? {
        guard let active, case .message(let message, _) = active else { return nil }
        return ChatMessageSheet(id: message.quote.id, menu: active)
    }

    func body(content: Content) -> some View {
        let isOpen = active != nil
        content
            .accessibilityHidden(isOpen)
            .overlay(alignment: .bottomLeading) {
                if let active, messageSheet == nil {
                    let importing = if case .composer = active { true } else { false }
                    Color.black.opacity(importing ? 0.59 : palette.dark ? 0.30 : 0.16)
                        .ignoresSafeArea()
                        .onTapGesture { self.active = nil }
                        .accessibilityHidden(true)
                    if importing {
                        menu(active)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                            .ignoresSafeArea(.container, edges: .bottom)
                            .transition(reduceMotion ? .opacity : .move(edge: .bottom))
                    } else {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(title(active))
                                    .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                                    .foregroundStyle(palette.quiet)
                                    .accessibilityAddTraits(.isHeader)
                                Spacer(minLength: 0)
                                Button("Close actions", systemImage: "xmark") { self.active = nil }
                                    .labelStyle(.iconOnly)
                                    .frame(width: 44, height: 44)
                            }
                            .padding(.leading, 9)
                            menu(active)
                        }
                        .buttonStyle(.plain)
                        .padding(7)
                        .frame(maxWidth: 290)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
                        .shadow(color: .black.opacity(0.18), radius: 16, y: 7)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 62)
                        .accessibilityAction(.escape) { self.active = nil }
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.96, anchor: .bottomLeading).combined(with: .opacity))
                    }
                }
            }
            .animation(reduceMotion ? .easeOut(duration: 0.1) : .spring(response: 0.26, dampingFraction: 0.84), value: isOpen)
            .sheet(item: Binding(get: { messageSheet }, set: { sheet in
                if sheet == nil, messageSheet != nil { active = nil }
            }), onDismiss: dismissed) { sheet in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text(title(sheet.menu))
                                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                                .foregroundStyle(palette.quiet)
                                .accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 0)
                            Button("Close actions", systemImage: "xmark") { active = nil }
                                .labelStyle(.iconOnly)
                                .frame(width: 44, height: 44)
                        }
                        menu(sheet.menu)
                    }
                    .buttonStyle(.plain)
                    .padding(16)
                }
                .foregroundStyle(palette.ink)
                .tint(palette.accent)
                .environment(\.colorScheme, palette.dark ? .dark : .light)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(palette.surface)
            }
    }

    private func title(_ menu: ChatMenu) -> String {
        switch menu {
        case .composer, .options: "Add to message"
        case .message: "Message actions"
        }
    }
}

private enum QuickReaction: String, CaseIterable {
    case like = "👍", love = "❤️", laugh = "😂", celebrate = "🎉", eyes = "👀"

    var label: String {
        switch self {
        case .like: "Thumbs up"
        case .love: "Heart"
        case .laugh: "Laugh"
        case .celebrate: "Celebrate"
        case .eyes: "Eyes"
        }
    }
}

private struct SentCheck: View {
    let palette: WolfpackPalette

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visible = false

    var body: some View {
        let settled = visible || reduceMotion
        Image(systemName: "checkmark")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(palette.accent)
            .frame(width: 15, height: 15)
            .background(palette.accent.opacity(0.13), in: Circle())
            .overlay { Circle().strokeBorder(palette.accent.opacity(0.2), lineWidth: 1) }
            .rotation3DEffect(.degrees(settled ? 0 : -55), axis: (x: 0, y: 1, z: 0), perspective: 0.55)
            .scaleEffect(settled ? 1 : 0.55)
            .opacity(settled ? 1 : 0)
            .accessibilityLabel("Sent")
            .onAppear {
                withAnimation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.62)) {
                    visible = true
                }
            }
    }
}

private struct ReplyGesture: ViewModifier {
    private static let threshold: CGFloat = 52
    let enabled: Bool
    let showsReadActions: Bool
    let swipeRight: Bool
    let start: LegacyChatPan.Start
    let chatWidth: CGFloat
    let palette: WolfpackPalette
    let reply: () -> Void
    let showActions: () -> Void
    @GestureState private var swiftUIDistance: CGFloat = 0
    @State private var legacyDistance: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var distance: CGFloat { max(swiftUIDistance, legacyDistance) }
    private var ready: Bool { distance >= Self.threshold }
    private var travel: CGFloat { min(44, distance * 0.65) }

    func body(content: Content) -> some View {
        if enabled {
            withLongPress(content)
                .accessibilityAction(named: Text("Message actions"), showActions)
                .offset(x: reduceMotion ? 0 : travel * (swipeRight ? 1 : -1))
                .background(alignment: swipeRight ? .leading : .trailing) {
                    if !reduceMotion {
                        Image(systemName: "arrowshape.turn.up.left")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ready ? palette.canvas : palette.accent)
                            .frame(width: 29, height: 29)
                            .background(ready ? palette.accent : palette.surface, in: Circle())
                            .scaleEffect(ready ? 1 : 0.84)
                            .opacity(min(1, Double(distance) / 36))
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                            .animation(.spring(response: 0.24, dampingFraction: 0.7), value: ready)
                    }
                }
                .animation(reduceMotion ? nil : .spring(response: 0.27, dampingFraction: 0.78), value: distance > 0)
                .sensoryFeedback(.impact(weight: .light), trigger: ready) { _, isReady in isReady }
                .simultaneousGesture(
                    DragGesture(minimumDistance: 24, coordinateSpace: .named(ChatSwipe.space))
                        .updating($swiftUIDistance) { value, state, _ in
                            state = replyDistance(value) ?? 0
                        }
                        .onEnded { value in
                            if let distance = replyDistance(value), distance >= Self.threshold { reply() }
                        }, including: ChatSwipe.usesLegacyPan ? .subviews : .all
                )
                .modifier(LegacyChatPan(enabled: ChatSwipe.usesLegacyPan, start: start,
                                        movesRight: swipeRight, changed: { legacyDistance = $0 },
                                        held: showActions) { distance, _ in
                    if distance >= Self.threshold { reply() }
                })
                .background {
                    if swipeRight {
                        NavigationPanExclusion(openingOnly: true)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                .accessibilityAction(named: Text("Reply"), reply)
        } else if showsReadActions {
            content.simultaneousGesture(LongPressGesture().onEnded { _ in showActions() })
                .accessibilityAction(named: Text("Message actions"), showActions)
        } else {
            content
        }
    }

    @ViewBuilder private func withLongPress(_ content: Content) -> some View {
        if #available(iOS 18, *) {
            content.onLongPressGesture(perform: showActions)
        } else {
            content
        }
    }

    private func replyDistance(_ value: DragGesture.Value) -> CGFloat? {
        guard start.contains(value.startLocation.x, width: chatWidth) else { return nil }
        let distance = swipeRight ? value.translation.width : -value.translation.width
        return ChatSwipe.isHorizontal(distance, vertical: value.translation.height) ? distance : nil
    }
}

private struct TeammateDraft: Identifiable {
    let id = UUID()
    let text: String
    let failedID: String?
}

private struct TeammateQuestion: View {
    typealias ChiefSend = WolfpackChat.Actions.ChiefSend
    typealias ChiefHandoff = WolfpackChat.Actions.ChiefHandoff
    let members: [WolfpackMember]
    let linkedMessage: WolfpackChatEntry.Quote?
    let palette: WolfpackPalette
    let close: () -> Void
    let send: (String, WolfpackMember) async throws -> Bool
    let prepareChief: (@MainActor () async throws -> ChiefHandoff?)?

    @State private var question: String
    @State private var submitting = false
    @State private var selected: String?
    @State private var chiefSelected = false
    @State private var chiefHandoff: ChiefHandoff?
    @State private var chiefAttempt: ChiefSend?
    @State private var error: String?

    init(members: [WolfpackMember], question: String, linkedMessage: WolfpackChatEntry.Quote? = nil,
         palette: WolfpackPalette, prepareChief: (@MainActor () async throws -> ChiefHandoff?)? = nil,
         recipient: String? = nil,
         close: @escaping () -> Void, send: @escaping (String, WolfpackMember) async throws -> Bool) {
        self.members = members
        _selected = State(initialValue: members.contains { $0.id == recipient } ? recipient : nil)
        self.linkedMessage = linkedMessage
        self.palette = palette
        self.close = close
        self.send = send
        self.prepareChief = prepareChief
        _question = State(initialValue: question)
    }

    var body: some View {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        let recipient = members.first { $0.id == selected }
        let recipientName = chiefSelected ? "Chief" : recipient?.name
        let canSend = !submitting && recipientName != nil && (!text.isEmpty || linkedMessage != nil) && text.utf16.count <= 4000
        let recoveringChief = chiefAttempt != nil || chiefHandoff?.pendingNote != nil
        let chiefLabel = chiefHandoff?.delivered == true ? "Open in Chief" : "Retry same send"
        MemberPanel(title: linkedMessage == nil ? "Ask a teammate" : "Send to agent", palette: palette, close: close) {
            VStack(alignment: .leading, spacing: 10) {
                if let linkedMessage {
                    VStack(alignment: .leading, spacing: 4) {
                        Label(linkedMessage.sender, systemImage: "link")
                            .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                            .foregroundStyle(palette.accent)
                        Text(linkedMessage.text)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(3)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(11)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                }
                ScrollView {
                    LazyVStack(spacing: 5) {
                        if chiefHandoff != nil {
                            Button {
                                chiefSelected = true
                                selected = nil
                            } label: {
                                Label("Chief", systemImage: chiefSelected ? "checkmark.circle.fill" : "circle")
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .padding(.horizontal, 12)
                            }
                            .buttonStyle(.plain)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityAddTraits(chiefSelected ? .isSelected : [])
                        }
                        ForEach(members) { member in
                            MemberRow(member: member, selected: member.id == selected, palette: palette) {
                                selected = member.id
                                chiefSelected = false
                            }
                        }
                    }
                }
                .frame(maxHeight: linkedMessage == nil ? .infinity : min(CGFloat(members.count + (chiefHandoff == nil ? 0 : 1)) * 55, 264))
                .disabled(submitting || recoveringChief)
                TextField(linkedMessage == nil ? "Question" : "Add a note (optional)", text: $question, axis: .vertical)
                    .accessibilityIdentifier(linkedMessage == nil ? "teammate-question" : "agent-handoff-note")
                    .lineLimit(linkedMessage == nil ? 3...8 : 2...5)
                    .padding(12)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
                    .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line) }
                    .disabled(submitting || recoveringChief)
                if let error {
                    Text(error).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                }
                if recoveringChief && chiefHandoff?.delivered != true, let chiefHandoff {
                    Button("Discard forward") {
                        submitting = true
                        Task {
                            defer { submitting = false }
                            do { try await chiefHandoff.discard(); close() }
                            catch { self.error = error.localizedDescription }
                        }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.quiet)
                    .disabled(submitting)
                }
                Button(recoveringChief ? chiefLabel : linkedMessage != nil && recipientName != nil ? "Send to " + (recipientName ?? "") : "Send") {
                    error = nil
                    submitting = true
                    Task {
                        defer { submitting = false }
                        do {
                            if chiefSelected, let chiefHandoff {
                                let attempt = chiefAttempt ?? chiefHandoff.send(text)
                                chiefAttempt = attempt
                                try await attempt()
                                close()
                            } else if let recipient, try await send(text.isEmpty ? "Review the linked message." : text, recipient) == false {
                                error = "The message or recipient is unavailable."
                            }
                        } catch let problem {
                            error = problem.localizedDescription
                        }
                    }
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .foregroundStyle(linkedMessage != nil && canSend ? palette.surface : palette.ink)
                .background(linkedMessage != nil && canSend ? palette.accent : palette.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(palette.line) }
                .buttonStyle(.plain)
                .disabled(!canSend)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
        }
        .task {
            guard let prepareChief else { return }
            do {
                chiefHandoff = try await prepareChief()
                if let note = chiefHandoff?.pendingNote {
                    chiefSelected = true
                    selected = nil
                    question = note
                }
            }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}

private struct MemberPanel<Content: View>: View {
    let title: String
    let palette: WolfpackPalette
    let close: () -> Void
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 4) {
                Text(title)
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            content()
        }
        .font(WolfpackType.font(16, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.rail.ignoresSafeArea())
        .tint(palette.accent)
    }
}

private struct MemberRow: View {
    let member: WolfpackMember
    let selected: Bool
    let palette: WolfpackPalette
    var unread = 0
    let choose: () -> Void

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 9) {
                WolfpackFace(color: member.color, glasses: member.glasses).frame(width: 28, height: 28)
                Text(member.name).fontWeight(.semibold)
                Spacer()
                ChatUnreadBadge(count: unread, palette: palette)
                if selected { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .background(selected ? palette.hover : palette.surface, in: RoundedRectangle(cornerRadius: 11))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(member.name)
        .accessibilityValue(ChatUnreadBadge.label(unread))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private extension Array where Element == WolfpackMember {
    var formattedNames: String { map(\.name).formatted(.list(type: .and)) }
}
