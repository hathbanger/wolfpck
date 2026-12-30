import Foundation

public enum WolfpackError: Error, Equatable, LocalizedError {
    case signedOut
    case server(status: Int, code: String)
    case unreachable
    case invalidResponse

    public var errorDescription: String? {
        switch self {
        case .signedOut: return "Sign in to Wolfpack again."
        case .unreachable: return "The server did not respond. Check the connection and try again."
        case .invalidResponse: return "The server sent a response this app does not understand."
        case .server(let status, let code):
            if Self.connectionDropped(status), code == "HTTP \(status)" { return "The connection to the server dropped. Try again." }
            return Self.messages[code] ?? code
        }
    }

    public var isTransientConnectionFailure: Bool {
        switch self {
        case .unreachable: true
        case .server(let status, _): status == 408 || status == 429 || (500..<600).contains(status)
        default: false
        }
    }

    public var canRetryMessageOnReconnect: Bool {
        switch self {
        case .unreachable: true
        case .server(let status, let code):
            Self.connectionDropped(status) ||
                (status == 400 && code == "The server is finishing active work for an update. Try again after it reconnects.")
        default: false
        }
    }

    /// A gateway or tunnel between the phone and the server answered instead of the server.
    private static func connectionDropped(_ status: Int) -> Bool {
        status == 408 || (502...504).contains(status) || (520...524).contains(status) || status == 530
    }

    static let messages = [
        "remote_disabled": "Remote access is off on the server.",
        "lockdown": "The server is locked down.",
        "rate_limited": "Too many attempts. Wait a minute and try again.",
        "flow_expired": "That passkey prompt expired. Try again.",
        "passkey_unknown": "This passkey is not registered with the server.",
        "passkey_rejected": "The passkey was not accepted.",
        "passkey_cloned": "This passkey looked copied, so the server revoked it.",
        "origin_not_allowed": "This server does not accept passkeys from the app yet.",
    ]
}

public struct ServerConfig: Sendable {
    public var api: URL
    /// The passkey site. iOS signs `https://<rpId>` into passkey responses, so passkey requests send it as Origin.
    public var passkeyOrigin: String
    public var rpId: String
    public static let production = bundled(Bundle.main.infoDictionary ?? [:])
    public static func bundled(_ info: [String: Any]) -> ServerConfig {
        let host = (info["WolfpackServerHost"] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        let domain = (info["WolfpackPasskeyDomain"] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        guard !host.isEmpty, let api = URL(string: "https://" + host) else {
            return ServerConfig(api: URL(string: "http://localhost:4318")!, passkeyOrigin: "http://localhost", rpId: "localhost")
        }
        let rpId = domain.isEmpty ? host : domain
        return ServerConfig(api: api, passkeyOrigin: "https://" + rpId, rpId: rpId)
    }
    public init(api: URL, passkeyOrigin: String, rpId: String) {
        self.api = api
        self.passkeyOrigin = passkeyOrigin
        self.rpId = rpId
    }
}

/// The app's connection to wolfpackd: device session, token refresh, commands and the live event stream.
/// Access tokens last minutes; the refresh token rotates on every use. Concurrent requests that see an
/// expired token share one refresh. Any other 401, or a rejected refresh, signs the device out.
public actor WolfpackClient {
    public nonisolated let config: ServerConfig
    private let store: TokenStore
    private let session: URLSession
    private var tokens: SessionTokens?
    private var refreshing: Task<Void, Error>?
    private var shareGeneration = UUID()
    private var shareConfiguring = false
    private var windows: [String: SnapshotWindow] = [:]
    private var snapshotSectionBases: [String: SnapshotSectionBase] = [:]
    private var snapshotRequests: [String: UUID] = [:]
    private var windowFetchedAt: [String: Date] = [:]
    static let windowRefreshInterval: TimeInterval = 10
    private struct HandoffKey: Hashable {
        let pack: String
        let attempt: WorkshopAttempt
        let note: String?
    }
    private var workshopRequests: [HandoffKey: UUID] = [:]
    private var olderByPack: [String: [String: OlderThread]] = [:]

    public init(config: ServerConfig = .production, store: TokenStore = KeychainTokenStore(), session: URLSession = .shared) {
        self.config = config
        self.store = store
        self.session = session
    }

    public var isSignedIn: Bool { tokens != nil }

    public func hasSavedSession() async -> Bool { await store.hasSavedSession() }

    /// Reads the stored session, which asks for Face ID. Returns false when the device has never signed in.
    public func unlock(reason: String = "Unlock Wolfpack") async throws -> Bool {
        tokens = try await store.load(reason: reason)
        return tokens != nil
    }

    public func signOut() {
        windows = [:]
        snapshotSectionBases = [:]
        snapshotRequests = [:]
        windowFetchedAt = [:]
        olderByPack = [:]
        workshopRequests = [:]
        tokens = nil
        store.clear()
        forgetShareHandoff()
        WidgetFeed.clear()
    }

    /// Gives the Home Screen widgets their own read-only credential. Returns true when they should reload.
    public func prepareWidgets(_ device: DeviceSession.Device) async -> Bool {
        guard tokens != nil else { return false }
        guard ["operator", "admin"].contains(device.role), !device.control else {
            WidgetFeed.clear()
            return true
        }
        if let grant = WidgetFeed.Grant.load(), grant.device == device.id, grant.server == config.api,
           grant.expires.timeIntervalSinceNow > 3 * 24 * 3600 { return true }
        guard let result = try? await post("/v1/device/widget", [:], timeout: 10), tokens != nil, !Task.isCancelled,
              let token = result["token"]?.string, let expires = result["expires"]?.number else { return false }
        return (try? WidgetFeed.Grant.store(.init(server: config.api, device: device.id, token: token,
                                                  expires: Date(timeIntervalSince1970: expires / 1000)))) != nil
    }

    public func disableWidgets() async {
        WidgetFeed.clear()
        if tokens != nil {
            _ = try? await send("/v1/device/widget", method: "DELETE", body: nil, auth: true, origin: false, timeout: 5)
        }
    }

    public func prepareShareHandoff(_ device: DeviceSession.Device) async {
        guard !shareConfiguring, tokens != nil, let store = ShareHandoff.Store() else { return }
        guard ShareHandoff.writableRoles.contains(device.role), !device.control else {
            forgetShareHandoff()
            return
        }
        if let previous = store.profile(), previous.device != device.id || previous.server != config.api {
            forgetShareHandoff()
        }
        let generation = shareGeneration
        shareConfiguring = true
        defer { shareConfiguring = false }
        do {
            if let profile = store.profile(), let capability = ShareHandoff.Capability.load(),
               capability.device == device.id, capability.server == config.api,
               capability.expires.timeIntervalSinceNow > 12 * 3600,
               let recipients = try? await ShareHandoff.Remote(profile).recipients() {
                guard !Task.isCancelled, generation == shareGeneration else { return }
                try store.saveProfile(.init(server: config.api, device: device.id, recipients: recipients))
                return
            }
            guard !Task.isCancelled, generation == shareGeneration else { return }
            let result = try await post("/v1/device/share", [:], timeout: 10)
            guard !Task.isCancelled, generation == shareGeneration, tokens != nil,
                  let value = result["recipients"], let token = result["token"]?.string,
                  let expires = result["expires"]?.number else { return }
            let recipients = try decode([ShareHandoff.Recipient].self, from: value)
            try store.saveProfile(.init(server: config.api, device: device.id, recipients: recipients))
            try ShareHandoff.Capability.store(.init(server: config.api, device: device.id, token: token,
                                                    expires: Date(timeIntervalSince1970: expires / 1000)))
        } catch { return }
    }

    public func disableShareHandoff() async {
        forgetShareHandoff()
        if tokens != nil {
            _ = try? await send("/v1/device/share", method: "DELETE", body: nil, auth: true, origin: false, timeout: 5)
        }
    }

    private func forgetShareHandoff() {
        shareGeneration = UUID()
        ShareHandoff.Capability.clear()
        ShareHandoff.Store()?.clear()
    }

    public func sendIncomingShare(_ delivery: ShareHandoff.Delivery, device: String) async throws {
        guard delivery.server == config.api, delivery.device == device else { throw WolfpackError.signedOut }
        let result = try await post("/v1/share", delivery.body, timeout: 25)
        guard let id = result["result"]?.string, UUID(uuidString: id) != nil else { throw WolfpackError.invalidResponse }
    }

    // MARK: Sign-in

    public func pair(code: String, name: String) async throws {
        let paired = try await post("/v1/pair", ["code": .string(code), "name": .string(name)], auth: false)
        try adopt(paired)
    }

    public struct PasskeyChallenge: Sendable {
        public let flow: String
        public let options: JSONValue
    }

    public func passkeyLoginOptions() async throws -> PasskeyChallenge {
        try challenge(try await post("/v1/passkeys/login/options", [:], auth: false, origin: true))
    }

    public func finishPasskeyLogin(_ challenge: PasskeyChallenge, response: JSONValue, name: String) async throws {
        let signed = try await post("/v1/passkeys/login/verify", ["flow": .string(challenge.flow), "response": response, "name": .string(name)], auth: false, origin: true)
        try adopt(signed)
    }

    /// Starts registering a passkey for this device at its own role.
    public func passkeyRegistrationOptions(name: String) async throws -> PasskeyChallenge {
        try challenge(try await post("/v1/passkeys/register/options", ["name": .string(name)], origin: true))
    }

    public func finishPasskeyRegistration(_ challenge: PasskeyChallenge, response: JSONValue) async throws {
        _ = try await post("/v1/passkeys/register/verify", ["flow": .string(challenge.flow), "response": response], origin: true)
    }

    // MARK: Data

    public func deviceSession() async throws -> DeviceSession {
        try decode(DeviceSession.self, from: try await get("/v1/session", timeout: 12))
    }

    public func pushConfigured() async throws -> Bool {
        try await get("/v1/device/push", timeout: 8)["configured"]?.bool == true
    }

    public func registerPush(token: String, environment: String, answerPreviews: Bool? = nil) async throws {
        var registration: [String: JSONValue] = ["token": .string(token), "environment": .string(environment)]
        if let answerPreviews { registration["answerPreviews"] = .bool(answerPreviews) }
        _ = try await send("/v1/device/push", method: "PUT", body: .object(registration),
                           auth: true, origin: false, timeout: 8)
    }

    public func removePush() async throws {
        _ = try await send("/v1/device/push", method: "DELETE", body: nil, auth: true, origin: false, timeout: 5)
    }

    private func commandData(_ action: String, _ args: [String: JSONValue], timeout: TimeInterval? = nil) async throws -> Data {
        try await sendData("/v1/command", method: "POST", body: .object(["action": .string(action), "args": .object(args)]),
                           auth: true, origin: false, timeout: timeout)
    }

    public func command(_ action: String, _ args: [String: JSONValue] = [:], timeout: TimeInterval? = nil) async throws -> JSONValue {
        let reply = try await post("/v1/command", ["action": .string(action), "args": .object(args)], timeout: timeout)
        return reply["result"] ?? .null
    }

    public func command(_ action: WolfpackCommand, _ args: [String: JSONValue] = [:], timeout: TimeInterval? = nil) async throws -> JSONValue {
        try await command(action.rawValue, args, timeout: timeout)
    }

    public func packs() async throws -> [Pack] {
        try decode([Pack].self, from: try await command("packs", ["client": .string("ios")], timeout: 12))
    }

    public struct ChiefIntakePreview: Decodable, Sendable {
        public struct Quote: Decodable, Sendable {
            public let id: String
            public let text: String
            private enum CodingKeys: String, CodingKey { case id = "event", text }
        }
        public let revision: String
        public let quote: Quote
    }

    public func chatCommands(pack: String, thread: String) async throws -> [SlashCommand] {
        try decode([SlashCommand].self, from: try await command(.chatCommands, ["pack": .string(pack), "thread": .string(thread)]))
    }

    public func chiefIntakeOptions(pack: String, thread: String, event: String) async throws -> ChiefIntakePreview? {
        do {
            let value = try await command("chiefIntakeOptions", ["pack": .string(pack),
                "linkedMessage": .object(["thread": .string(thread), "event": .string(event)])])
            if case .null = value { return nil }
            return try decode(ChiefIntakePreview.self, from: value)
        } catch WolfpackError.server(403, _) {
            return nil
        }
    }

    public func sendToChief(pack: String, thread: String, event: String, revision: String, key: String, note: String) async throws -> CommandCenterHome.Target {
        try decode(CommandCenterHome.Target.self, from: try await command("chiefIntakeSend", ["pack": .string(pack),
            "linkedMessage": .object(["thread": .string(thread), "event": .string(event)]),
            "revision": .string(revision), "key": .string(key), "text": .string(note)]))
    }

    public struct ChiefIntakeRecovery: Decodable, Sendable {
        public enum Status: String, Decodable, Sendable { case pending, accepted, cancelled }
        public let status: Status
        public let receipt: CommandCenterHome.Target?
    }

    public func chiefIntakeRecovery(pack: String, key: String, cancel: Bool = false) async throws -> ChiefIntakeRecovery {
        try decode(ChiefIntakeRecovery.self, from: try await command(cancel ? "chiefIntakeCancel" : "chiefIntakeStatus",
            ["pack": .string(pack), "key": .string(key)]))
    }

    public func chiefIntakeSource(event: String) async throws -> CommandCenterHome.Target {
        try decode(CommandCenterHome.Target.self, from: try await command("chiefIntakeSource", ["event": .string(event)]))
    }

    public func councilWatchLinks(pack: String, thread: String) async throws -> [CouncilWatchLink] {
        try decode([CouncilWatchLink].self, from: try await command("councilWatchList", [
            "pack": .string(pack), "thread": .string(thread),
        ], timeout: 12))
    }

    public func createCouncilWatchLink(pack: String, thread: String, days: Int) async throws -> CouncilWatchLink {
        let link = try decode(CouncilWatchLink.self, from: try await command("councilWatchCreate", [
            "pack": .string(pack), "thread": .string(thread), "days": .number(Double(days)),
        ], timeout: 12))
        guard let url = link.url, LibraryDocumentRoute.webLink(url) else { throw WolfpackError.invalidResponse }
        return link
    }

    public func revokeCouncilWatchLink(pack: String, id: String) async throws -> Bool {
        guard let revoked = try await command("councilWatchRevoke", [
            "pack": .string(pack), "id": .string(id),
        ], timeout: 12).bool else { throw WolfpackError.invalidResponse }
        return revoked
    }

    public func pullRequestWatches(pack: String, expanded: String? = nil) async throws -> PullRequestWatches {
        var args: [String: JSONValue] = ["pack": .string(pack)]
        if let expanded { args["expanded"] = .string(expanded) }
        return try decode(PullRequestWatches.self, from: try await command("packPullRequestWatches", args, timeout: 10))
    }

    public func startPullRequestWatch(pack: String, target: String, watcher: String, request: String) async throws -> StartedPullRequestWatch {
        try decode(StartedPullRequestWatch.self, from: try await command("startPullRequestWatch", [
            "pack": .string(pack), "target": .string(target), "watcher": .string(watcher), "requestId": .string(request),
        ], timeout: 55))
    }

    public func checkPullRequestWatch(pack: String, watch: String) async throws {
        let task = try await command("watchCheck", ["pack": .string(pack), "id": .string(watch)], timeout: 10)
        guard task.string != nil else { throw WolfpackError.invalidResponse }
    }

    public func setPullRequestWatchPaused(pack: String, watch: String, revision: String, paused: Bool) async throws -> Bool {
        let receipt = try await command("setPullRequestWatchPaused", [
            "pack": .string(pack), "id": .string(watch), "revision": .string(revision), "paused": .bool(paused),
        ], timeout: 10)
        guard let applied = receipt.bool else { throw WolfpackError.invalidResponse }
        return applied
    }

    public func setPullRequestWatchMerge(pack: String, watch: String, revision: String, enabled: Bool) async throws -> Bool {
        let receipt = try await command("setPullRequestWatchMerge", [
            "pack": .string(pack), "id": .string(watch), "revision": .string(revision), "enabled": .bool(enabled),
        ], timeout: 10)
        guard let applied = receipt.bool else { throw WolfpackError.invalidResponse }
        return applied
    }

    public func reviewInboxUpdate(pack: String, event: String, reviewed: Bool) async throws {
        let receipt = try await command("inboxReview", [
            "pack": .string(pack), "events": .array([.string(event)]), "reviewed": .bool(reviewed),
        ], timeout: 12)
        guard receipt.bool == true else { throw WolfpackError.invalidResponse }
    }

    public func agentArchiveImpact(pack: String, member: String) async throws -> AgentArchiveImpact {
        try decode(AgentArchiveImpact.self, from: try await command("agentArchiveImpact", [
            "pack": .string(pack), "id": .string(member),
        ], timeout: 12))
    }

    public func changeAgentRoster(pack: String, member: String, change: AgentRosterChange) async throws -> AgentRosterReceipt {
        var args: [String: JSONValue] = ["pack": .string(pack), "id": .string(member)]
        let action: String
        switch change {
        case .archive(let expected):
            action = "removeMember"
            args["expected"] = .string(expected)
        case .restore(let removedAt):
            action = "restoreMember"
            args["expectedRemovedAt"] = .number(removedAt)
        }
        return try decode(AgentRosterReceipt.self, from: try await command(action, args, timeout: 15))
    }

    public func packWorkspaceFolder(path: String?, markdown: Bool) async throws -> PackWorkspaceFolder {
        var args: [String: JSONValue] = ["kind": .string(markdown ? "markdown" : "folder")]
        if let path { args["path"] = .string(path) }
        return try decode(PackWorkspaceFolder.self, from: try await post("/v1/files", args, timeout: 12))
    }

    public func needsHomebaseApproval(pack: String, expected: String) async throws -> Bool {
        let state = try await command("toolkitState", ["pack": .string(pack)], timeout: 12)
        let homebase = state["homebase"]
        return homebase?["path"]?.string == expected && homebase?["needsApproval"]?.bool == true
    }

    public func reapproveHomebase(pack: String, expected: String) async throws {
        let receipt = try await command("toolkitHomebase", [
            "pack": .string(pack), "expected": .string(expected), "reapprove": .bool(true),
        ], timeout: 12)
        guard let source = receipt.string, !source.isEmpty else { throw WolfpackError.invalidResponse }
    }

    public func previewPackWorkspace(pack: String, workspace: PackWorkspace) async throws -> PackWorkspacePreview {
        try decode(PackWorkspacePreview.self, from: try await command(
            "previewPackWorkspace", workspace.previewArguments(pack: pack), timeout: 12))
    }

    public func editPackWorkspace(pack: String, baseline: PackWorkspaceSettings,
                                  draft: PackWorkspaceSettings) async throws -> PackWorkspaceReceipt {
        try decode(PackWorkspaceReceipt.self, from: try await command("editPack", [
            "pack": .string(pack), "edits": .object(draft.edits(from: baseline)),
        ], timeout: 25))
    }

    public func createPack(name: String, repository: String, instructions: String, request: String) async throws -> String {
        var workspace: [String: JSONValue] = [:]
        if !repository.isEmpty { workspace["repositoryUrl"] = .string(repository) }
        if !instructions.isEmpty {
            workspace["instructionMode"] = .string("inline")
            workspace["instructionText"] = .string(instructions)
        }
        let result = try await command("createPack", [
            "name": .string(name), "workspace": .object(workspace), "request": .string(request),
        ], timeout: repository.isEmpty ? 20 : 135)
        guard let id = result.string, UUID(uuidString: id) != nil else { throw WolfpackError.invalidResponse }
        return id
    }

    public func createAgent(pack: String, name: String, instructions: String, binding: AgentModelBinding,
                            request: String) async throws -> String {
        let result = try await command("agent", [
            "pack": .string(pack), "name": .string(name), "role": .string(instructions),
            "avatar": .string(name.first.map(String.init) ?? "W"), "binding": binding.commandValue,
            "request": .string(request),
        ], timeout: 20)
        guard let thread = result.string, UUID(uuidString: thread) != nil else { throw WolfpackError.invalidResponse }
        return thread
    }

    public func createGroup(pack: String, members: [String], title: String = "", request: String) async throws -> String {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "members": .array(members.map(JSONValue.string)), "request": .string(request),
        ]
        if !title.isEmpty { args["title"] = .string(title) }
        let result = try await command("group", args)
        guard let thread = result.string, UUID(uuidString: thread) != nil else { throw WolfpackError.invalidResponse }
        return thread
    }

    @discardableResult
    public func groupFormat(pack: String, thread: String, format: GroupFormat) async throws -> GroupFormat {
        let result = try await command("groupFormat", [
            "pack": .string(pack), "thread": .string(thread), "format": .string(format.rawValue),
        ], timeout: 12)
        guard let saved = result.string else { throw WolfpackError.invalidResponse }
        return GroupFormat(rawValue: saved) ?? format
    }

    public func groupGuestInvite(pack: String, thread: String, label: String, trust: GroupGuestTrust,
                                 disclosure: GroupGuestDisclosure) async throws -> GroupGuestInvitation {
        try decode(GroupGuestInvitation.self, from: try await command("groupGuestInvite", [
            "pack": .string(pack), "thread": .string(thread), "label": .string(label),
            "trust": .string(trust.rawValue), "disclosure": .string(disclosure.rawValue),
        ], timeout: 12))
    }

    @discardableResult
    public func groupGuestEnd(pack: String, guest: String) async throws -> Bool {
        guard let ended = try await command("groupGuestEnd", ["pack": .string(pack), "guest": .string(guest)], timeout: 12).bool else {
            throw WolfpackError.invalidResponse
        }
        return ended
    }

    public func renameGroup(pack: String, thread: String, title: String, previous: String) async throws {
        let result = try await command("renameGroup", [
            "pack": .string(pack), "thread": .string(thread), "title": .string(title), "previous": .string(previous),
        ])
        guard result.string == title else { throw WolfpackError.invalidResponse }
    }

    public func agentModelCatalog(pack: String, provider: ModelProvider) async throws -> AgentModelCatalog {
        try decode(AgentModelCatalog.self, from: try await command("modelOptions", [
            "pack": .string(pack), "provider": .string(provider.rawValue),
        ], timeout: 45))
    }

    public func setWorkModel(pack: String, thread: String, binding: AgentModelBinding) async throws {
        _ = try await command("bind", [
            "pack": .string(pack), "thread": .string(thread), "binding": binding.commandValue,
        ], timeout: 45)
    }

    public func cancelWorkModelSwitch(pack: String, thread: String, expected: AgentModelBinding) async throws {
        _ = try await command("cancelSwitch", [
            "pack": .string(pack), "thread": .string(thread), "expected": expected.commandValue,
        ], timeout: 12)
    }

    public func setAgentConversationMode(pack: String, member: String, mode: AgentConversationMode) async throws {
        _ = try await command("conversationMode", [
            "pack": .string(pack), "member": .string(member), "mode": .string(mode.rawValue),
        ], timeout: 12)
    }

    public func setAgentReplyModel(pack: String, member: String, model: String?) async throws {
        _ = try await command("conversationModel", [
            "pack": .string(pack), "member": .string(member), "model": model.map(JSONValue.string) ?? .null,
        ], timeout: 12)
    }

    public func agentWorkExamples(pack: String, member: String) async throws -> [AgentWorkExample] {
        try decode([AgentWorkExample].self, from: try await command("agentWorkExamples", [
            "pack": .string(pack), "id": .string(member),
        ], timeout: 10))
    }

    public func agentNote(pack: String, member: String, kind: AgentNoteKind, version: String? = nil) async throws -> AgentNote {
        var args: [String: JSONValue] = ["pack": .string(pack), "id": .string(member), "working": .bool(kind == .working)]
        if let version { args["version"] = .string(version) }
        return try decode(AgentNote.self, from: try await command("readMemory", args, timeout: 12))
    }

    public func saveAgentNote(pack: String, member: String, kind: AgentNoteKind, base: String, text: String) async throws -> AgentNote {
        try decode(AgentNote.self, from: try await command("saveMemory", [
            "pack": .string(pack), "id": .string(member), "working": .bool(kind == .working),
            "base": .string(base), "text": .string(text),
        ], timeout: 12))
    }

    public func shareAgentNote(pack: String, member: String, kind: AgentNoteKind, version: String,
                               filename: String, request: String) async throws {
        let revision = try await command("shareMemory", [
            "pack": .string(pack), "id": .string(member), "working": .bool(kind == .working),
            "version": .string(version), "name": .string(filename), "key": .string(request),
        ], timeout: 12)
        guard revision.string != nil else { throw WolfpackError.invalidResponse }
    }

    public func exportAgentNote(pack: String, member: String, kind: AgentNoteKind, version: String) async throws -> Data {
        guard let pack = UUID(uuidString: pack), let member = UUID(uuidString: member),
              version.range(of: #"\A[a-f0-9]{32}\z"#, options: .regularExpression) != nil else {
            throw WolfpackError.invalidResponse
        }
        let path = "v1/files/memory/\(pack.uuidString.lowercased())/\(member.uuidString.lowercased())/\(version)/\(kind.rawValue)"
        let url = config.api.appendingPathComponent(path)
        let session = self.session
        let (data, response) = try await authorized { (access: String) -> (Data, URLResponse, Data?) in
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
            request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
            let (data, response) = try await session.data(for: request)
            return (data, response, data)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            let message = (try? JSONDecoder().decode(JSONValue.self, from: data))?["error"]?.string
            throw WolfpackError.server(status: status, code: message ?? "HTTP \(status)")
        }
        guard response.mimeType == "text/markdown", data.count <= kind.textLimit * 4 else {
            throw WolfpackError.invalidResponse
        }
        return data
    }

    public func saveAgentProfile(pack: String, member: String,
                                 changes: [AgentProfileField: AgentProfileFields.Change]) async throws -> AgentProfileReceipt {
        let fields = Dictionary(uniqueKeysWithValues: changes.map { field, change in
            (field.rawValue, JSONValue.object(["base": .string(change.base), "value": .string(change.value)]))
        })
        return try decode(AgentProfileReceipt.self, from: try await command("agentProfileEdit", [
            "pack": .string(pack), "id": .string(member), "changes": .object(fields),
        ], timeout: 12))
    }

    public struct Upload: Sendable {
        public let name: String
        public let data: Data

        public init(name: String, data: Data) {
            self.name = name
            self.data = data
        }
    }

    public func sendPhotos(pack: String, thread: String, key: String, caption: String,
                           replyTo: String?, photos: [Upload]) async throws -> String {
        try await sendAttachments(pack: pack, thread: thread, key: key, caption: caption, replyTo: replyTo, files: photos)
    }

    public func sendAttachments(pack: String, thread: String, key: String, caption: String,
                                replyTo: String?, files: [Upload], groupRecipient: String? = nil,
                                mentions: [AgentMention] = []) async throws -> String {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "thread": .string(thread), "key": .string(key),
            "caption": .string(caption), "send": .bool(true),
            "files": .array(files.map { .object(["name": .string($0.name), "bytes": .string($0.data.base64EncodedString())]) }),
        ]
        if let replyTo {
            args["linkedMessage"] = .object(["thread": .string(thread), "event": .string(replyTo)])
        }
        if let groupRecipient { args["groupRecipient"] = .string(groupRecipient) }
        if !mentions.isEmpty { args["mentions"] = AgentMentions.json(mentions) }
        return try decode(String.self, from: try await command("attachFiles", args, timeout: 90))
    }

    public func readPhoto(pack: String, thread: String, event: String, hash: String) async throws -> Data {
        try await readAttachment(pack: pack, thread: thread, event: event, hash: hash)
    }

    public func readAttachment(pack: String, thread: String, event: String, hash: String) async throws -> Data {
        let file = try await command("readAttachment", [
            "pack": .string(pack), "thread": .string(thread), "event": .string(event), "hash": .string(hash),
        ])
        guard let bytes = file["bytes"]?.string, let data = Data(base64Encoded: bytes) else {
            throw WolfpackError.invalidResponse
        }
        return data
    }

    public func packNetwork(pack: String) async throws -> PackNetworkSnapshot {
        try decode(PackNetworkSnapshot.self, from: try await command("packDashboard", ["pack": .string(pack)], timeout: 10))
    }

    public func packRoutines(pack: String) async throws -> PackRoutines {
        try decode(PackRoutines.self, from: try await command("routineState", [
            "pack": .string(pack), "overview": .bool(true),
        ], timeout: 10))
    }

    public func scheduleTask(pack: String, member: String, instruction: String, everyMinutes: Int, firstAt: Date) async throws -> PackRoutines.Chat {
        let milliseconds = (firstAt.timeIntervalSince1970 * 1000).rounded()
        do {
            return try decode(PackRoutines.Chat.self, from: try await command("routineCreate", [
                "pack": .string(pack),
                "routine": .object([
                    "member": .string(member), "instruction": .string(instruction),
                    "everyMinutes": .number(Double(everyMinutes)), "firstAt": .number(milliseconds),
                ]),
            ], timeout: 12))
        } catch let error as WolfpackError where error.isTransientConnectionFailure || error == .invalidResponse {
            let routines = try? await packRoutines(pack: pack)
            guard let saved = routines?.chatRoutines.first(where: {
                $0.member == member && $0.instruction == instruction && $0.everyMinutes == everyMinutes
                    && $0.occurrences == nil && $0.nextAt == milliseconds && $0.status == "scheduled"
            }) else { throw error }
            return saved
        }
    }

    public func issueRepository(pack: String) async throws -> IssueRepository? {
        try decode(IssueRepository?.self, from: try await command("issueRemote", ["pack": .string(pack)], timeout: 14))
    }

    public func repositoryIssues(pack: String, repository: String, state: IssueFilter, sort: IssueSort,
                                 search: String, cursor: String? = nil) async throws -> IssuePage {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "repository": .string(repository), "state": .string(state.rawValue),
            "sort": .string(sort.rawValue), "text": .string(search),
        ]
        if let cursor { args["cursor"] = .string(cursor) }
        return try decode(IssuePage.self, from: try await command("repositoryIssues", args, timeout: 40))
    }

    public func repositoryIssue(pack: String, repository: String, number: Int, cursor: String? = nil) async throws -> RepositoryIssueDetail {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "repository": .string(repository), "number": .number(Double(number)),
        ]
        if let cursor { args["cursor"] = .string(cursor) }
        return try decode(RepositoryIssueDetail.self, from: try await command("repositoryIssueDetail", args, timeout: 40))
    }

    public func library(pack: String) async throws -> ProjectLibrary {
        try decode(ProjectLibrary.self, from: try await command("projectLibrary", ["pack": .string(pack)]))
    }

    public func askOwnerPage(pack: String, thread: String, id: String, text: String, key: String) async throws -> WolfpackOwnerPage {
        guard WolfpackOwnerPage.isValidID(id) else { throw WolfpackError.invalidResponse }
        let page = try decode(WolfpackOwnerPage.self, from: try await command("ownerPageAsk", [
            "pack": .string(pack), "thread": .string(thread), "id": .string(id),
            "text": .string(text), "key": .string(key),
        ], timeout: 55))
        guard page.id == id, !page.source.isEmpty else { throw WolfpackError.invalidResponse }
        return page
    }

    public func ownerPage(pack: String, thread: String, id: String) async throws -> WolfpackOwnerPage {
        guard WolfpackOwnerPage.isValidID(id) else { throw WolfpackError.invalidResponse }
        let page = try decode(WolfpackOwnerPage.self, from: try await command("ownerPageRead", [
            "pack": .string(pack), "thread": .string(thread), "id": .string(id),
        ]))
        guard page.id == id, !page.source.isEmpty else { throw WolfpackError.invalidResponse }
        return page
    }

    public func linkPreview(pack: String, url: String) async throws -> WolfpackLinkPreview? {
        try decode(WolfpackLinkPreview?.self, from: try await command("linkPreview", ["pack": .string(pack), "url": .string(url)], timeout: 10))
    }

    public func libraryDocument(pack: String, path: String) async throws -> LibraryDocument {
        try decode(LibraryDocument.self, from: try await command("libraryDocument", ["pack": .string(pack), "path": .string(path)]))
    }

    public func libraryImage(pack: String, path: String) async throws -> Data {
        let response = try await command("libraryImage", ["pack": .string(pack), "path": .string(path)])
        return try imageData(response)
    }

    public func designImage(pack: String, decision: PackDesignDecision, variant: PackDesignDecision.Variant,
                            allowsLegacyRead: Bool) async throws -> Data {
        guard decision.variants.contains(variant) else { throw WolfpackError.invalidResponse }
        let artifact: [String: JSONValue] = ["pack": .string(pack), "id": .string(variant.id),
                                             "version": .string(variant.version)]
        let response: JSONValue
        do {
            response = try await command("choiceArtifact", artifact.merging([
                "card": .string(decision.id), "cardVersion": .number(Double(decision.version)),
                "event": .string(decision.event), "thread": .string(decision.thread),
            ]) { _, proof in proof }, timeout: 15)
        } catch WolfpackError.server(status: 403, code: "Unavailable operation") {
            guard allowsLegacyRead else {
                throw WolfpackError.server(status: 403, code: "This server needs an update to show designs on a viewer device.")
            }
            response = try await command("artifact", artifact, timeout: 15)
        }
        return try imageData(response)
    }

    public func submitDesignDecision(pack: String, decision: PackDesignDecision, answer: PackDesignDecision.Answer) async throws {
        let value = answer.wireValue
        try await sendAnswer("choice", [
            "pack": .string(pack), "id": .string(decision.id), "version": .number(Double(decision.version)),
            "answer": .string(value.text), "custom": .bool(value.custom),
        ])
    }

    public func createDesignReview(pack: String, thread: String, request: String,
                                   recipient: String?, files: [Upload]) async throws -> String {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "thread": .string(thread), "request": .string(request),
            "files": .array(files.map { .object(["name": .string($0.name), "png": .string($0.data.base64EncodedString())]) }),
        ]
        if let recipient { args["recipient"] = .string(recipient) }
        let response = try await command("createDesignReview", args, timeout: 90)
        guard let event = response["event"]?.string, UUID(uuidString: event) != nil else {
            throw WolfpackError.invalidResponse
        }
        return event
    }

    private func imageData(_ response: JSONValue) throws -> Data {
        guard let value = response.string, value.hasPrefix("data:image/"),
              let separator = value.firstIndex(of: ","), value[..<separator].hasSuffix(";base64"),
              let bytes = Data(base64Encoded: String(value[value.index(after: separator)...])) else {
            throw WolfpackError.invalidResponse
        }
        return bytes
    }

    public func librarianHistory(pack: String) async throws -> [LibrarianExchange] {
        try decode([LibrarianExchange].self, from: try await command("librarianHistory", ["pack": .string(pack)]))
    }

    public func librarianDesk(pack: String) async throws -> LibrarianDesk {
        try decode(LibrarianDesk.self, from: try await command("librarianDesk", ["pack": .string(pack)]))
    }

    public func librarianQuestions(pack: String) async throws -> [LibrarianQuestion] {
        try decode([LibrarianQuestion].self, from: try await command("librarianQuestions", ["pack": .string(pack)], timeout: 150))
    }

    public func askLibrarian(pack: String, id: String, question: String, document: String?) async throws -> [LibrarianExchange] {
        try await askLibrarian(pack: pack, id: id, question: question, keys: document.map { ["doc/" + $0] } ?? [])
    }

    public func askLibrarian(pack: String, id: String, question: String, keys: [String], cleanup: Bool = false,
                             folder: String = "") async throws -> [LibrarianExchange] {
        try decode([LibrarianExchange].self, from: try await command("librarianAsk", [
            "pack": .string(pack), "id": .string(id), "question": .string(question), "keys": .array(keys.map(JSONValue.string)),
            "cleanup": .bool(cleanup), "folder": .string(folder),
        ], timeout: 150))
    }

    public func enableLibraryCleanup(pack: String) async throws {
        _ = try await command("enableLibraryCleanup", ["pack": .string(pack)])
    }

    public func libraryRecommendations(pack: String, review: String? = nil) async throws -> LibraryRecommendations {
        var args: [String: JSONValue] = ["pack": .string(pack)]
        if let review { args["review"] = .string(review) }
        return try decode(LibraryRecommendations.self, from: try await command("libraryGarden", args))
    }

    public func libraryRecommendationStatus(pack: String, review: String? = nil) async throws -> LibraryRecommendations.Status {
        var args: [String: JSONValue] = ["pack": .string(pack)]
        if let review { args["review"] = .string(review) }
        return try decode(LibraryRecommendations.Status.self, from: try await command("libraryGardenStatus", args))
    }

    public func libraryGardenPreview(pack: String) async throws -> LibraryGardenPreview {
        try decode(LibraryGardenPreview.self, from: try await command("codeGardenPreview", ["pack": .string(pack)], timeout: 60))
    }

    public func serveLibraryGardenRound(pack: String, home: String, request: String) async throws -> String {
        let result = try await command("codeGardenRound", ["pack": .string(pack), "home": .string(home), "request": .string(request)], timeout: 90)
        guard let id = result["id"]?.string else { throw WolfpackError.invalidResponse }
        return id
    }

    public func reindexLibraryGarden(pack: String, home: String) async throws {
        _ = try await command("reindexGarden", ["pack": .string(pack), "home": .string(home)])
    }

    public func runbookCatalog(pack: String) async throws -> PackRunbooks.Catalog {
        try decode(PackRunbooks.Catalog.self, from: try await command("runbookCatalog", ["pack": .string(pack)], timeout: 60))
    }

    public func runbookPlan(pack: String, path: String) async throws -> PackRunbooks.Plan {
        try decode(PackRunbooks.Plan.self, from: try await command("runbookPlan", ["pack": .string(pack), "path": .string(path)]))
    }

    public func runbookHistory(pack: String, path: String) async throws -> [PackRunbooks.Run] {
        try decode([PackRunbooks.Run].self, from: try await command("libraryRuns", ["pack": .string(pack), "path": .string(path)]))
    }

    public func startRunbook(pack: String, path: String, revision: String, member: String, request: String,
                             inputs: [String: String]) async throws -> String {
        let result = try await command("startRunbook", [
            "pack": .string(pack), "path": .string(path), "revision": .string(revision),
            "member": .string(member), "request": .string(request), "inputs": .object(inputs.mapValues(JSONValue.string)),
        ])
        guard let task = result.string else { throw WolfpackError.invalidResponse }
        return task
    }

    public func saveRunbookSchema(pack: String, path: String, revision: String, inputs: [PackRunbooks.Input],
                                  status: String? = nil) async throws -> PackRunbooks.Plan {
        let fields = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(inputs))
        var metadata: [String: JSONValue] = ["inputs": fields]
        if let status { metadata["status"] = .string(status) }
        return try decode(PackRunbooks.Plan.self, from: try await command("saveRunbookSchema", [
            "pack": .string(pack), "path": .string(path), "revision": .string(revision), "meta": .object(metadata),
        ]))
    }

    public func assignLibraryRecommendations(pack: String, home: String, review: String, items: [Int],
                                             member: String, request: String, instruction: String = "") async throws -> String {
        let result = try await command("tendLibrary", [
            "pack": .string(pack), "home": .string(home), "review": .string(review),
            "items": .array(items.map { .number(Double($0)) }), "action": .string("assign"),
            "member": .string(member), "request": .string(request), "instruction": .string(instruction),
        ])
        return try decode(String.self, from: result)
    }

    public func keepLibraryRecommendations(pack: String, home: String, review: String, items: [Int],
                                           restore: Bool = false) async throws {
        _ = try await command("tendLibrary", [
            "pack": .string(pack), "home": .string(home), "review": .string(review),
            "items": .array(items.map { .number(Double($0)) }), "action": .string(restore ? "restore" : "keep"),
        ])
    }

    /// Pass the last rev you rendered; the server answers `.unchanged` when nothing moved.
    /// `held` is what the caller shows. A result it dropped is sent again instead of reported as unchanged.
    public func snapshot(pack: String, rev: Int? = nil, held: PackSnapshot? = nil) async throws -> SnapshotResult {
        let request = UUID()
        snapshotRequests[pack] = request
        if rev != nil, let synced = await syncWindow(pack: pack, request: request, held: held) { return synced }
        guard snapshotRequests[pack] == request else { return .unchanged(rev: windows[pack]?.snapshot.rev ?? 0) }
        let base = snapshotSectionBases[pack]
        var args: [String: JSONValue] = ["pack": .string(pack), "history": .string("window"),
                                         "sectionVersion": base.map { .string($0.version) } ?? .null]
        if let rev, base?.snapshot.rev == rev { args["rev"] = .number(Double(rev)) }
        let data = try await commandData("snapshot", args, timeout: 15)
        let decoded = try await Self.decodeSectionSnapshot(data, pack: pack, base: base)
        guard snapshotRequests[pack] == request else { return .unchanged(rev: windows[pack]?.snapshot.rev ?? 0) }
        let result: SnapshotResult
        if let decoded { result = decoded }
        else {
            args["sectionVersion"] = .null
            args["rev"] = nil
            let fresh = try await commandData("snapshot", args, timeout: 15)
            guard let full = try await Self.decodeSectionSnapshot(fresh, pack: pack, base: nil) else {
                throw URLError(.cannotParseResponse)
            }
            result = full
        }
        guard snapshotRequests[pack] == request else { return .unchanged(rev: windows[pack]?.snapshot.rev ?? 0) }
        windowFetchedAt[pack] = Date()
        guard case .snapshot(let value) = result else { return result }
        snapshotSectionBases[pack] = SnapshotSectionBase(snapshot: value, pack: pack)
        let next = SnapshotWindow(snapshot: value)
        if let previous = windows[pack] {
            olderByPack[pack] = SnapshotHistory.retain(olderByPack[pack] ?? [:], previous: previous, next: next)
        }
        windows[pack] = next
        return .snapshot(SnapshotHistory.merge(next, older: olderByPack[pack] ?? [:]))
    }

    private func syncWindow(pack: String, request: UUID, held: PackSnapshot?) async -> SnapshotResult? {
        guard let window = windows[pack], let seq = SyncFeed.seq(of: window.snapshot),
              let fetched = windowFetchedAt[pack], Date().timeIntervalSince(fetched) < Self.windowRefreshInterval,
              let data = try? await commandData("sync", ["pack": .string(pack), "since": .number(seq)], timeout: 8),
              let delta = try? await Self.decodeSync(data),
              snapshotRequests[pack] == request, let current = windows[pack], SyncFeed.seq(of: current.snapshot) == seq else { return nil }
        var older = olderByPack[pack] ?? [:]
        guard let next = SyncFeed.apply(delta, to: current, older: &older) else { return nil }
        windows[pack] = next
        olderByPack[pack] = older
        if delta.isEmpty, held.map({ SyncFeed.seq(of: $0) == seq }) ?? true { return .unchanged(rev: next.snapshot.rev) }
        return .snapshot(SnapshotHistory.merge(next, older: older))
    }

    private nonisolated static func decodeSectionSnapshot(_ data: Data, pack: String, base: SnapshotSectionBase?) async throws -> SnapshotResult? {
        try SnapshotHistory.sectionSnapshot(from: data, pack: pack, base: base)
    }

    private nonisolated static func decodeSync(_ data: Data) async throws -> SyncDelta {
        try SyncDelta.decode(data)
    }

    public func chatList(pack: String, timeout: TimeInterval = 8) async throws -> PackSnapshot? {
        let data = try await commandData("snapshot", ["pack": .string(pack), "history": .string("list")], timeout: timeout)
        guard case .snapshot(let value) = try await Self.decodeSnapshot(data),
              value.raw["history"]?.string == "list" else { return nil }
        return value
    }

    private nonisolated static func decodeSnapshot(_ data: Data) async throws -> SnapshotResult {
        try SnapshotHistory.snapshot(from: data, enveloped: true)
    }

    public func olderMessages(pack: String, thread: String) async throws -> PackSnapshot? {
        try await loadHistory(pack: pack, thread: thread, through: nil)
    }

    public func messages(pack: String, thread: String, through event: String) async throws -> PackSnapshot? {
        try await loadHistory(pack: pack, thread: thread, through: event)
    }

    private func loadHistory(pack: String, thread: String, through event: String?) async throws -> PackSnapshot? {
        guard let window = windows[pack] else { return nil }
        let loaded = olderByPack[pack]?[thread]
        guard let cursor = loaded == nil ? window.cursors[thread] : loaded?.before else { return nil }
        var args: [String: JSONValue] = ["pack": .string(pack), "thread": .string(thread), "before": .string(cursor)]
        if let event { args["through"] = .string(event) }
        let page = try decode(HistoryPage.self, from: try await command("history", args, timeout: 15))
        guard page.thread == thread, let current = windows[pack] else { return nil }
        var older = olderByPack[pack] ?? [:]
        if SnapshotHistory.add(page, cursor: cursor, to: &older) { olderByPack[pack] = older }
        return SnapshotHistory.merge(current, older: olderByPack[pack] ?? [:])
    }

    public func searchMessages(pack: String, query: String, limit: Int = 40) async throws -> [ChatHistoryMatch] {
        struct Matches: Decodable { let matches: [ChatHistoryMatch] }
        return try decode(Matches.self, from: try await command("messageSearch", [
            "pack": .string(pack), "query": .string(query), "limit": .number(Double(limit)),
        ], timeout: 15)).matches
    }

    /// Sends an owner message to a chat. The key makes a retried send idempotent.
    @discardableResult
    public func sendMessage(pack: String, thread: String, text: String, recipient: String? = nil, replyTo: String? = nil,
                            issue: RepositoryIssueDetail.Context? = nil, linkedMessage: LinkedChatMessage? = nil,
                            key: String = UUID().uuidString, groupRecipient: String? = nil, chief: Bool = false,
                            mentions: [AgentMention] = []) async throws -> String {
        var args: [String: JSONValue] = [
            "pack": .string(pack), "thread": .string(thread), "text": .string(text),
            "key": .string(key), "client": .string("ios"),
        ]
        if let recipient { args["recipient"] = .string(recipient) }
        if let groupRecipient { args["groupRecipient"] = .string(groupRecipient) }
        if !mentions.isEmpty { args["mentions"] = AgentMentions.json(mentions) }
        if let replyTo { args["replyTo"] = .string(replyTo) }
        if let issue { args["copiedQuote"] = issue.quote }
        if let linkedMessage {
            args["linkedMessage"] = .object(["thread": .string(linkedMessage.thread), "event": .string(linkedMessage.event)])
        }
        let result = try await command(chief ? "chiefMessage" : "message", args)
        guard let id = result.string else { throw WolfpackError.invalidResponse }
        return id
    }

    public func decide(pack: String, card: String, decision: String) async throws {
        _ = try await command("approve", ["pack": .string(pack), "id": .string(card), "decision": .string(decision)])
    }

    public func answerInput(pack: String, card: String, version: Int, answer: String) async throws {
        try await sendAnswer("answerInput", [
            "pack": .string(pack), "id": .string(card), "version": .number(Double(version)), "answer": .string(answer),
        ])
    }

    /// The server accepts a repeat of a saved answer, so a dropped connection can be tried again.
    private func sendAnswer(_ action: String, _ args: [String: JSONValue]) async throws {
        for pause in [1, 3] {
            do {
                _ = try await command(action, args, timeout: 12)
                return
            } catch let error as WolfpackError where error.canRetryMessageOnReconnect {
                try await Task.sleep(for: .seconds(pause))
            }
        }
        _ = try await command(action, args, timeout: 12)
    }

    public func handOffAssignment(pack: String, attempt: WorkshopAttempt, note: String?) async throws {
        // Keep the same request across ambiguous failures, even if Workshop has since finished.
        let key = HandoffKey(pack: pack, attempt: attempt, note: note)
        let request = workshopRequests[key] ?? UUID()
        workshopRequests[key] = request
        var args: [String: JSONValue] = ["pack": .string(pack), "task": .string(attempt.task),
                                         "attempt": attempt.payload(request: request)]
        if let note { args["note"] = .string(note) }
        let receipt = try await command("handOffAssignment", args)
        guard receipt["handoff"]?.string?.isEmpty == false else { throw WolfpackError.invalidResponse }
        if workshopRequests[key] == request { workshopRequests[key] = nil }
    }

    public func stopQuestion(pack: String, card: String, version: Int) async throws {
        _ = try await command("cancelCard", ["pack": .string(pack), "id": .string(card), "version": .number(Double(version))])
    }

    public func mobileNavigation(admin: Bool) async throws -> MobileNavigation {
        let response = try await command(admin ? "commandCenter" : "packs", [
            "navigationOnly": .bool(true), "home": .bool(true), "recentChats": .bool(true), "conversationInbox": .bool(true),
        ])
        if let navigation = try? decode(MobileNavigation.self, from: response) {
            return navigation
        }
        return try MobileNavigation(legacyPacks: decode([Pack].self, from: response))
    }

    public func mobileChatActivity(admin: Bool) async throws -> MobileChatActivity? {
        let response = try await command(admin ? .commandCenter : .packs, [
            "navigationOnly": .bool(true), "activeChatsOnly": .bool(true),
        ], timeout: 5)
        guard response["activeChats"] != nil else { return nil }
        return try decode(MobileChatActivity.self, from: response)
    }

    public func setPackTheme(pack: String, color: String) async throws -> String {
        try decode(String.self, from: try await command("packThemeSet", [
            "pack": .string(pack), "colorTheme": .string(color),
        ]))
    }

    public func setPackAlpha(pack: String, member: String) async throws -> MobileNavigation.Contact {
        try decode(MobileNavigation.Contact.self, from: try await command("packAlphaSet", [
            "pack": .string(pack), "member": .string(member),
        ]))
    }

    public func commandCenterCost() async throws -> CommandCenterCost {
        try decode(CommandCenterCost.self, from: try await command("commandCenterCost"))
    }

    public func commandCenterHome(admin: Bool = false, activityFeed: Bool = false, workFeed: Bool = false, recentReports: Bool = false) async throws -> CommandCenterHome {
        try decode(CommandCenterHome.self, from: try await command(admin ? "commandCenter" : "commandCenterHome", [
            "home": .bool(true), "workSummaries": .bool(true), "recentChats": .bool(!activityFeed), "activityFeed": .bool(activityFeed), "workFeed": .bool(workFeed), "recentReports": .bool(recentReports), "workLibrary": .bool(recentReports),
        ]))
    }

    public func externalConversations(pack: String? = nil, conversation: String? = nil,
                                      before: Int? = nil) async throws -> ExternalConversations {
        var args: [String: JSONValue] = ["historicalReplies": .bool(true)]
        if let pack { args["pack"] = .string(pack) }
        if let conversation { args["conversation"] = .string(conversation) }
        if let before { args["before"] = .number(Double(before)) }
        let result = try decode(ExternalConversations.self, from: try await command("externalConversations", args))
        if let pack, result.pack != pack {
            throw WolfpackError.server(status: 409, code: "Update the Wolfpack server to view this Pack’s external conversations.")
        }
        return result
    }

    public func externalForwardOptions(_ source: ExternalForward.Source) async throws -> ExternalForward.Options {
        let result = try await command("externalForwardOptions", [
            "conversation": .string(source.conversation), "message": .string(source.message),
        ])
        return try decode(ExternalForward.Options.self, from: result)
    }

    public func externalForwardSend(_ request: ExternalForward.Request) async throws -> ExternalForward.Result {
        let result = try await command("externalForwardSend", [
            "conversation": .string(request.source.conversation), "message": .string(request.source.message),
            "revision": .string(request.revision), "key": .string(request.key.uuidString.lowercased()),
            "destination": .string(request.destination), "instruction": .string(request.instruction),
        ])
        if let status = result["status"] {
            guard status.string == "target-unavailable-unreserved", let destinations = result["destinations"] else {
                throw WolfpackError.invalidResponse
            }
            return .targetUnavailableUnreserved(try decode([ExternalForward.Destination].self, from: destinations))
        }
        let receipt = try decode(ExternalForward.Receipt.self, from: result)
        guard !receipt.pack.isEmpty, !receipt.thread.isEmpty, !receipt.event.isEmpty, !receipt.task.isEmpty else {
            throw WolfpackError.invalidResponse
        }
        return .sent(receipt)
    }

    public func peopleDirectory() async throws -> PeopleDirectory {
        try decode(PeopleDirectory.self, from: try await command("peopleDirectory"))
    }

    public func setupChief() async throws -> CommandCenterHome.Target {
        try decode(CommandCenterHome.Target.self, from: try await command("commandCenterSetup"))
    }

    public func deck(pack: String) async throws -> PackDeck {
        try decode(PackDeck.self, from: try await command("deck", ["pack": .string(pack)], timeout: 20))
    }

    public func deckClear(pack: String, root: String, note: String? = nil) async throws -> Bool {
        var args: [String: JSONValue] = ["pack": .string(pack), "root": .string(root)]
        if let note { args["note"] = .string(note) }
        guard let cleared = try await command("deckClear", args, timeout: 12).bool else { throw WolfpackError.invalidResponse }
        return cleared
    }

    public func deckRestore(pack: String, root: String) async throws -> Bool {
        guard let restored = try await command("deckRestore", ["pack": .string(pack), "root": .string(root)], timeout: 12).bool else {
            throw WolfpackError.invalidResponse
        }
        return restored
    }

    public func deckResume(pack: String, root: String) async throws -> Bool {
        guard let resumed = try await command("deckResume", ["pack": .string(pack), "root": .string(root)], timeout: 12).bool else {
            throw WolfpackError.invalidResponse
        }
        return resumed
    }

    public func retry(pack: String, task: String) async throws {
        _ = try await command("retry", ["pack": .string(pack), "id": .string(task)], timeout: 12)
    }

    public func addInstruction(pack: String, thread: String, task: String, text: String) async throws {
        let receipt = try await command("conversationSteer", [
            "pack": .string(pack), "thread": .string(thread), "id": .string(task), "text": .string(text),
        ], timeout: 12)
        guard receipt.bool == true else { throw WolfpackError.invalidResponse }
    }

    /// Live server events. Ends when the device is revoked or the server locks down; reconnect by calling again.
    public func events(externalConversations: Bool = false) async throws -> AsyncThrowingStream<ServerEvent, Error> {
        let config = self.config
        let session = self.session
        let (bytes, response) = try await authorized { (access: String) -> (URLSession.AsyncBytes, URLResponse, Data?) in
            var query = [URLQueryItem(name: "presence", value: "1")]
            if externalConversations { query.append(.init(name: "external", value: "1")) }
            var request = URLRequest(url: config.api.appendingPathComponent("v1/events").appending(queryItems: query))
            request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            // The server emits a heartbeat every 25 seconds.
            request.timeoutInterval = 65
            let (bytes, response) = try await session.bytes(for: request)
            var errorBody: Data?
            if (response as? HTTPURLResponse)?.statusCode != 200 {
                var body = Data()
                for try await byte in bytes.prefix(4096) { body.append(byte) }
                errorBody = body
            }
            return (bytes, response, errorBody)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw WolfpackError.server(status: status, code: "HTTP \(status)") }
        return AsyncThrowingStream { continuation in
            let task = Task {
                var parser = EventStreamParser()
                do {
                    var line: [UInt8] = []
                    for try await byte in bytes {
                        if byte == 10 {
                            if line.last == 13 { line.removeLast() }
                            for event in parser.feed(String(decoding: line, as: UTF8.self) + "\n") {
                                continuation.yield(event)
                            }
                            line.removeAll(keepingCapacity: true)
                        } else {
                            line.append(byte)
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: Transport

    private func adopt(_ value: JSONValue) throws {
        guard let access = value["access"]?.string, let refresh = value["refresh"]?.string else { throw WolfpackError.invalidResponse }
        let next = SessionTokens(access: access, refresh: refresh)
        tokens = next
        try store.save(next)
    }

    private func challenge(_ value: JSONValue) throws -> PasskeyChallenge {
        guard let flow = value["flow"]?.string, let options = value["options"] else { throw WolfpackError.invalidResponse }
        return PasskeyChallenge(flow: flow, options: options)
    }

    private func decode<T: Decodable>(_ type: T.Type, from value: JSONValue) throws -> T {
        try JSONDecoder().decode(T.self, from: try JSONEncoder().encode(value))
    }

    private func get(_ path: String, timeout: TimeInterval? = nil) async throws -> JSONValue {
        try await send(path, method: "GET", body: nil, auth: true, origin: false, timeout: timeout)
    }

    private func post(_ path: String, _ body: [String: JSONValue], auth: Bool = true, origin: Bool = false, timeout: TimeInterval? = nil) async throws -> JSONValue {
        try await send(path, method: "POST", body: .object(body), auth: auth, origin: origin, timeout: timeout)
    }

    private func send(_ path: String, method: String, body: JSONValue?, auth: Bool, origin: Bool, timeout: TimeInterval? = nil) async throws -> JSONValue {
        let data = try await sendData(path, method: method, body: body, auth: auth, origin: origin, timeout: timeout)
        return (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
    }

    private func sendData(_ path: String, method: String, body: JSONValue?, auth: Bool, origin: Bool, timeout: TimeInterval? = nil) async throws -> Data {
        let config = self.config
        let build = { @Sendable (access: String?) -> URLRequest in
            var request = URLRequest(url: config.api.appendingPathComponent(String(path.dropFirst())))
            request.httpMethod = method
            if let timeout { request.timeoutInterval = timeout }
            request.cachePolicy = .reloadIgnoringLocalCacheData
            if let body {
                request.httpBody = try? JSONEncoder().encode(body)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            if origin { request.setValue(config.passkeyOrigin, forHTTPHeaderField: "Origin") }
            if let access { request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization") }
            return request
        }
        let data: Data
        let response: URLResponse
        if auth {
            let session = self.session
            (data, response) = try await authorized { (access: String) -> (Data, URLResponse, Data?) in
                let (data, response) = try await session.data(for: build(access))
                return (data, response, data)
            }
        } else {
            do { (data, response) = try await session.data(for: build(nil)) } catch { throw WolfpackError.unreachable }
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let value = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
            throw WolfpackError.server(status: status, code: value["error"]?.string ?? "HTTP \(status)")
        }
        return data
    }

    /// Runs a request with the current access token; on `token_expired` refreshes once and retries once.
    private func authorized<T>(_ run: @Sendable (String) async throws -> (T, URLResponse, Data?)) async throws -> (T, URLResponse) {
        for retried in [false, true] {
            guard let access = tokens?.access else { throw WolfpackError.signedOut }
            let (value, response, data): (T, URLResponse, Data?)
            do { (value, response, data) = try await run(access) } catch is CancellationError { throw CancellationError() } catch { throw WolfpackError.unreachable }
            guard (response as? HTTPURLResponse)?.statusCode == 401 else { return (value, response) }
            let code = data.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }?["error"]?.string
            // Another request may have renewed the login while this one was in flight.
            let renewed = tokens != nil && tokens?.access != access
            if !retried, code == "token_expired" || renewed {
                try await refresh(spent: access)
                continue
            }
            if tokens?.access == access { signOut() }
            throw WolfpackError.signedOut
        }
        throw WolfpackError.signedOut
    }

    private func refresh(spent: String) async throws {
        if let current = tokens?.access, current != spent { return }
        if let refreshing { return try await refreshing.value }
        guard let token = tokens?.refresh else { throw WolfpackError.signedOut }
        let task = Task<Void, Error> {
            var request = URLRequest(url: config.api.appendingPathComponent("v1/devices/refresh"))
            request.httpMethod = "POST"
            request.timeoutInterval = 12
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["refresh": token])
            let responseBody: Data
            let response: URLResponse
            do {
                (responseBody, response) = try await session.data(for: request)
            } catch {
                throw WolfpackError.unreachable
            }
            guard tokens?.refresh == token else { return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let value = try? JSONDecoder().decode(JSONValue.self, from: responseBody)
            if status == 401 { signOut(); throw WolfpackError.signedOut }
            guard status == 200 else {
                throw WolfpackError.server(status: status, code: value?["error"]?.string ?? "HTTP \(status)")
            }
            guard let access = value?["access"]?.string, let refresh = value?["refresh"]?.string else {
                throw WolfpackError.invalidResponse
            }
            let next = SessionTokens(access: access, refresh: refresh)
            tokens = next
            try? store.save(next)
        }
        refreshing = task
        defer { refreshing = nil }
        try await task.value
    }
}
