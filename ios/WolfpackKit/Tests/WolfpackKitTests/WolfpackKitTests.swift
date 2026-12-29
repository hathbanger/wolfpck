import XCTest
@testable import WolfpackKit

final class StubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) -> (Int, Data))?
    nonisolated(unsafe) static var requests: [URLRequest] = []
    nonisolated(unsafe) static var delay: ((Int, Data) -> TimeInterval)?
    static let lock = NSLock()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var request = request
        if request.httpBody == nil, let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
            stream.close()
            request.httpBody = data
        }
        let (status, body) = Self.lock.withLock { Self.requests.append(request); return Self.handler!(request) }
        if let wait = Self.delay?(status, body), wait > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + wait) { self.deliver(request.url!, status, body) }
        } else {
            deliver(request.url!, status, body)
        }
    }
    private func deliver(_ url: URL, _ status: Int, _ body: Data) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class WolfpackKitTests: XCTestCase {
    let access = { (c: Character) in String(repeating: c, count: 43) }

    func testTranscriptPreviewKeepsMessageReceiptAndDropsTaskDetails() {
        let full = ChatEvent(id: "message", thread: "thread", task: "job", author: "owner", kind: "text",
                             body: .object([
                                "text": .string("Review the update."),
                                "requestKey": .string("send"),
                                "groupRecipient": .string("rook"),
                                "quote": .object(["sender": .string("GitHub"), "text": .string("Stored title"),
                                                 "issue": .object(["evidence": .string("Full issue evidence")])]),
                                "requestDiagnostics": .object(["runtime": .string("internal")]),
                             ]), at: 1000, hidden: 0)
        let preview = full.transcriptPreview()
        XCTAssertEqual(preview.text, full.text)
        XCTAssertEqual(preview.body["requestKey"], .string("send"))
        XCTAssertEqual(preview.body["groupRecipient"], .string("rook"))
        XCTAssertEqual(preview.body["quote"]?["text"], .string("Stored title"))
        XCTAssertEqual(preview.body["quote"]?["issue"], .bool(true))
        XCTAssertNil(preview.task)
        XCTAssertNil(preview.body["requestDiagnostics"])
    }

    func testAgentModelSettingsKeepWorkSwitchAndReplyPreferencesSeparate() throws {
        let work: JSONValue = .string(#"{"provider":"codex-account","model":"executing-model"}"#)
        let queued: JSONValue = .string(#"{"provider":"ollama","model":"next-model"}"#)
        let raw: JSONValue = .object([
            "threads": .array([.object(["id": .string("chat"), "owner": .string("wolf"), "binding": work])]),
            "switches": .array([.object(["thread": .string("chat"), "binding": queued])]),
            "conversationModes": .object(["wolf": .string("inspect")]),
            "conversationModels": .object(["conversation-model": .string("default-model"), "conversation-model:wolf": .string("fast-reply")]),
            "conversationTurns": .array([
                .object(["thread": .string("other"), "member": .string("wolf"),
                         "diagnostics": .object(["binding": work])]),
                .object(["thread": .string("chat"), "member": .string("wolf"),
                         "diagnostics": .object(["binding": .object(["provider": .string("codex-account"), "model": .string("last-reply")])])]),
            ]),
            "grants": .array([
                .object(["member": .string("wolf"), "scope": .string("anthropic"), "enabled": .number(1)]),
                .object(["member": .string("other"), "scope": .string("openai"), "enabled": .number(1)]),
            ]),
        ])
        let snapshot = PackSnapshot(rev: 1, agents: [], threads: [], events: [], tasks: [], cards: [], raw: raw)
        let settings = try XCTUnwrap(AgentModelSettings(snapshot: snapshot, member: "wolf", thread: "chat"))
        XCTAssertEqual(settings.work, .init(provider: .codexAccount, model: "executing-model"))
        XCTAssertEqual(settings.pending, .init(provider: .ollama, model: "next-model"))
        XCTAssertEqual(settings.mode, .inspect)
        XCTAssertEqual(settings.replyOverride, "fast-reply")
        XCTAssertEqual(settings.packDefault, "default-model")
        XCTAssertEqual(settings.lastReply?.model, "last-reply")
        XCTAssertEqual(settings.authorized, [.anthropic])
        XCTAssertNil(AgentModelSettings(snapshot: snapshot, member: "other", thread: "chat"))
    }

    func client(_ tokens: SessionTokens?) -> (WolfpackClient, MemoryTokenStore) {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubProtocol.self]
        let store = MemoryTokenStore(tokens)
        StubProtocol.requests = []
        return (WolfpackClient(config: ServerConfig(api: URL(string: "https://api.example.test")!, passkeyOrigin: "https://example.test", rpId: "example.test"),
                               store: store, session: URLSession(configuration: config)), store)
    }
    func json(_ value: Any) -> Data { try! JSONSerialization.data(withJSONObject: value) }
    func body(_ request: URLRequest) -> [String: Any] { (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:] }

    func testAgentNoteRequestsKeepRevisionsAndNoteKindsSeparate() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { request in
            let body = self.body(request)
            let action = body["action"] as? String
            let args = body["args"] as? [String: Any]
            XCTAssertEqual(args?["pack"] as? String, "pack")
            XCTAssertEqual(args?["id"] as? String, "wolf")
            switch action {
            case "readMemory":
                XCTAssertEqual(args?["working"] as? Bool, true)
                XCTAssertEqual(args?["version"] as? String, "old")
            case "saveMemory":
                XCTAssertEqual(args?["working"] as? Bool, false)
                XCTAssertEqual(args?["base"] as? String, "current")
                XCTAssertEqual(args?["text"] as? String, "")
            case "shareMemory":
                XCTAssertEqual(args?["version"] as? String, "current")
                XCTAssertEqual(args?["name"] as? String, "Notes.md")
                XCTAssertEqual(args?["key"] as? String, "retry-key")
                return (200, self.json(["result": "shared-revision"]))
            default:
                XCTFail("Unexpected request")
            }
            return (200, self.json(["result": [
                "head": "current", "version": action == "readMemory" ? "old" : "current",
                "text": action == "readMemory" ? "Earlier note" : "", "author": "Owner", "at": 1000.25,
                "stale": action == "readMemory", "history": [["id": "current", "author": "Owner", "at": 1001, "empty": 1]],
            ]]))
        }
        _ = try await client.unlock()
        let old = try await client.agentNote(pack: "pack", member: "wolf", kind: .working, version: "old")
        XCTAssertFalse(old.isCurrent)
        XCTAssertTrue(old.needsReview)
        XCTAssertEqual(old.at, 1000.25)
        let saved = try await client.saveAgentNote(pack: "pack", member: "wolf", kind: .private, base: old.head, text: "")
        XCTAssertTrue(saved.isCurrent)
        XCTAssertEqual(saved.history.first?.empty, 1)
        try await client.shareAgentNote(pack: "pack", member: "wolf", kind: .private, version: saved.version,
                                        filename: "Notes.md", request: "retry-key")
    }

    func testConcurrentExpiredRequestsShareOneRefresh() async throws {
        let (c, store) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { request in
            if request.url!.path == "/v1/devices/refresh" {
                Thread.sleep(forTimeInterval: 0.05)
                return (200, self.json(["access": self.access("b"), "refresh": "r2", "expiresIn": 900]))
            }
            return request.value(forHTTPHeaderField: "Authorization") == "Bearer " + self.access("b")
                ? (200, self.json(["result": [["id": "p1", "name": "Wolfpack", "paused": 0, "icon": "wolf"]]]))
                : (401, self.json(["error": "token_expired"]))
        }
        _ = try await c.unlock()
        async let one = c.packs()
        async let two = c.packs()
        async let three = c.packs()
        let results = try await [one, two, three]
        XCTAssertEqual(results.map { $0.first?.name }, ["Wolfpack", "Wolfpack", "Wolfpack"])
        XCTAssertEqual(StubProtocol.requests.filter { $0.url!.path == "/v1/devices/refresh" }.count, 1)
        let saved = try await store.load(reason: "")
        XCTAssertEqual(saved, SessionTokens(access: access("b"), refresh: "r2"))
    }

    func testRequestRefusedAfterAnotherRenewedTheLoginRetriesInsteadOfSigningOut() async throws {
        let (c, store) = client(SessionTokens(access: access("a"), refresh: "r1"))
        let late = self.json(["error": "unauthorized"])
        var refused = 0
        StubProtocol.delay = { _, body in body == late ? 0.5 : 0 }
        defer { StubProtocol.delay = nil }
        StubProtocol.handler = { request in
            if request.url!.path == "/v1/devices/refresh" {
                return (200, self.json(["access": self.access("b"), "refresh": "r2", "expiresIn": 900]))
            }
            if request.value(forHTTPHeaderField: "Authorization") == "Bearer " + self.access("b") {
                return (200, self.json(["result": []]))
            }
            refused += 1
            return (401, refused == 1 ? self.json(["error": "token_expired"]) : late)
        }
        _ = try await c.unlock()
        async let one = c.packs()
        async let two = c.packs()
        _ = try await (one, two)
        XCTAssertEqual(refused, 2)
        let signedIn = await c.isSignedIn
        XCTAssertTrue(signedIn)
        let saved = try await store.load(reason: "")
        XCTAssertEqual(saved, SessionTokens(access: access("b"), refresh: "r2"))
    }

    func testTemporaryRefreshFailurePreservesCredentialsAndCanRecover() async throws {
        let initial = SessionTokens(access: access("a"), refresh: "r1")
        let (client, store) = client(initial)
        var refreshCount = 0
        StubProtocol.handler = { request in
            if request.url!.path == "/v1/devices/refresh" {
                refreshCount += 1
                if refreshCount == 1 { return (503, self.json(["error": "temporarily_unavailable"])) }
                return (200, self.json(["access": self.access("b"), "refresh": "r2"]))
            }
            return request.value(forHTTPHeaderField: "Authorization") == "Bearer " + self.access("b")
                ? (200, self.json(["result": []]))
                : (401, self.json(["error": "token_expired"]))
        }
        _ = try await client.unlock()
        do {
            _ = try await client.packs()
            XCTFail("Expected temporary connection failure")
        } catch let problem as WolfpackError {
            XCTAssertTrue(problem.isTransientConnectionFailure)
        }
        let retained = try await store.load(reason: "")
        XCTAssertEqual(retained, initial)

        _ = try await client.packs()
        let rotated = try await store.load(reason: "")
        XCTAssertEqual(rotated, SessionTokens(access: access("b"), refresh: "r2"))
    }

    func testRevokedDeviceSignsOut() async throws {
        let (c, store) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (401, self.json(["error": "unauthorized"])) }
        _ = try await c.unlock()
        do { _ = try await c.packs(); XCTFail("expected sign-out") } catch { XCTAssertEqual(error as? WolfpackError, .signedOut) }
        let signedIn = await c.isSignedIn
        XCTAssertFalse(signedIn)
        let saved = try await store.load(reason: "")
        XCTAssertNil(saved)
    }

    func testAnswerInputSendsTheDisplayedCardVersion() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": true])) }
        _ = try await c.unlock()
        try await c.answerInput(pack: "p1", card: "c1", version: 3, answer: "Use the built-in diagnostics.")
        let request = try XCTUnwrap(StubProtocol.requests.first)
        let payload = body(request)
        let args = try XCTUnwrap(payload["args"] as? [String: Any])
        XCTAssertEqual(payload["action"] as? String, "answerInput")
        XCTAssertEqual(args["pack"] as? String, "p1")
        XCTAssertEqual(args["id"] as? String, "c1")
        XCTAssertEqual(args["version"] as? Int, 3)
        XCTAssertEqual(args["answer"] as? String, "Use the built-in diagnostics.")
    }

    func testAddingAnInstructionUsesTheSelectedTaskAndRequiresAReceipt() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": true])) }
        _ = try await client.unlock()
        try await client.addInstruction(pack: "p1", thread: "t1", task: "job-2", text: "Include the timeout count.")
        let payload = body(try XCTUnwrap(StubProtocol.requests.first))
        XCTAssertEqual(payload["action"] as? String, "conversationSteer")
        XCTAssertEqual(payload["args"] as? [String: String], [
            "pack": "p1", "thread": "t1", "id": "job-2", "text": "Include the timeout count.",
        ])

        StubProtocol.handler = { _ in (200, self.json(["unrelated": true])) }
        do {
            try await client.addInstruction(pack: "p1", thread: "t1", task: "job-2", text: "Check the receipt.")
            XCTFail("Expected a missing receipt to be unconfirmed")
        } catch {
            XCTAssertEqual(error as? WolfpackError, .invalidResponse)
        }
    }

    func testAssignmentStopsIncludeTheObservedAttemptAndRejectStaleResponses() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": true])) }
        _ = try await client.unlock()
        try await client.stopAssignment(pack: "p", thread: "t", id: "task", attempt: .task(epoch: 3, state: "blocked"))
        try await client.stopAssignment(pack: "p", thread: "t", id: "reply", attempt: .reply(queued: 42))
        let requests = StubProtocol.requests.map(body)
        XCTAssertEqual(requests.compactMap { $0["action"] as? String }, ["conversationCancel", "conversationStop"])
        let task = try XCTUnwrap(requests[0]["args"] as? [String: Any])
        XCTAssertEqual(task["expectedState"] as? String, "blocked")
        XCTAssertEqual(task["attempt"] as? Int, 3)
        XCTAssertEqual(task["thread"] as? String, "t")
        let reply = try XCTUnwrap(requests[1]["args"] as? [String: Any])
        XCTAssertEqual(reply["attempt"] as? Int, 42)
        XCTAssertNil(reply["expectedState"])
        StubProtocol.handler = { _ in (200, self.json(["result": false])) }
        do {
            try await client.stopAssignment(pack: "p", thread: "t", id: "reply", attempt: .reply(queued: 42))
            XCTFail("Expected a stale attempt to fail")
        } catch { XCTAssertTrue(error.localizedDescription.contains("changed")) }
    }

    private func workshopTask(_ state: String) -> WorkTask {
        WorkTask(id: "task", root: "root", owner: "agent", thread: "thread", parent: nil,
                 depth: 0, state: state, input: "Fixture", started: nil, epoch: 3)
    }

    func testWorkshopHandoffOmitsTheNoteUnlessProvided() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": ["handoff": "receipt"]])) }
        _ = try await client.unlock()
        let attempt = try XCTUnwrap(WorkshopAttempt(task: workshopTask("blocked"), question: nil))
        try await client.handOffAssignment(pack: "p1", attempt: attempt, note: nil)
        try await client.handOffAssignment(pack: "p1", attempt: attempt, note: "Check the log.")
        let requests = StubProtocol.requests.map(body)
        XCTAssertEqual(requests.compactMap { $0["action"] as? String }, ["handOffAssignment", "handOffAssignment"])
        let args = requests.compactMap { $0["args"] as? [String: Any] }
        XCTAssertEqual(args.compactMap { $0["task"] as? String }, ["task", "task"])
        XCTAssertNil(args[0]["note"])
        XCTAssertEqual(args[1]["note"] as? String, "Check the log.")
        let sent = try XCTUnwrap(args[0]["attempt"] as? [String: Any])
        XCTAssertTrue(sent["question"] is NSNull)
        XCTAssertEqual(sent["state"] as? String, "blocked")
    }

    func testMissingWorkshopReceiptReusesTheRequestAndDisplayedQuestionOnRetry() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": [:]])) }
        _ = try await client.unlock()
        let task = workshopTask("waiting_for_input")
        let card = JSONValue.object(["task": .string(task.id), "state": .string("pending"), "kind": .string("input"),
                                    "id": .string("q"), "version": .number(2)])
        XCTAssertNil(WorkshopAttempt(task: task, question: nil))
        XCTAssertNil(WorkshopAttempt(task: workshopTask("running"), question: card))
        let attempt = try XCTUnwrap(WorkshopAttempt(task: task, question: card))
        do {
            try await client.handOffAssignment(pack: "p1", attempt: attempt, note: nil)
            XCTFail("An empty response does not confirm the handoff")
        } catch { XCTAssertEqual(error as? WolfpackError, .invalidResponse) }
        StubProtocol.handler = { _ in (200, self.json(["result": ["handoff": "receipt"]])) }
        try await client.handOffAssignment(pack: "p1", attempt: attempt, note: nil)
        try await client.handOffAssignment(pack: "p1", attempt: attempt, note: nil)
        let sent = StubProtocol.requests.map(body).compactMap { ($0["args"] as? [String: Any])?["attempt"] as? [String: Any] }
        XCTAssertEqual(sent.count, 3)
        let requests = sent.compactMap { $0["request"] as? String }.compactMap(UUID.init(uuidString:))
        XCTAssertEqual(requests.count, 3)
        guard requests.count == 3 else { return }
        XCTAssertEqual(requests[0], requests[1])
        XCTAssertNotEqual(requests[1], requests[2])
        for payload in sent {
            XCTAssertEqual(payload["epoch"] as? Int, 3)
            XCTAssertEqual(payload["state"] as? String, "waiting_for_input")
            let question = try XCTUnwrap(payload["question"] as? [String: Any])
            XCTAssertEqual(question["id"] as? String, "q")
            XCTAssertEqual(question["version"] as? Int, 2)
        }
    }

    func testHandoffSendsAReferenceToTheOriginalChatEvent() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": "destination-message"])) }
        _ = try await client.unlock()
        let receipt = try await client.sendMessage(pack: "p1", thread: "recipient", text: "Review this finding.",
                                                   linkedMessage: .init(thread: "source", event: "original"), key: "handoff-key")
        XCTAssertEqual(receipt, "destination-message")
        let payload = body(try XCTUnwrap(StubProtocol.requests.first))
        let args = try XCTUnwrap(payload["args"] as? [String: Any])
        XCTAssertEqual(payload["action"] as? String, "message")
        XCTAssertEqual(args["thread"] as? String, "recipient")
        XCTAssertEqual(args["linkedMessage"] as? [String: String], ["thread": "source", "event": "original"])
        XCTAssertEqual(args["key"] as? String, "handoff-key")
        XCTAssertNil(args["replyTo"])
        XCTAssertNil(args["copiedQuote"])
    }

    func testTeamProfileFieldsAreOptionalAndSharedWorkIsScopedToTheSelectedMember() async throws {
        let old = try JSONDecoder().decode(Agent.self, from: json(["id": "old", "name": "Scout"]))
        XCTAssertNil(old.ownership)
        let current = try JSONDecoder().decode(Agent.self, from: json([
            "id": "ios", "name": "Kestrel", "ownership": "Native iPhone app",
            "specialties": "Simulator", "dayToDay": "Check the signed build",
        ]))
        XCTAssertEqual(current.ownership, "Native iPhone app")
        XCTAssertEqual(current.specialties, "Simulator")
        XCTAssertEqual(current.dayToDay, "Check the signed build")

        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": [
            ["id": "note-1", "kind": "note", "title": "Simulator receipt", "thread": "ios-chat", "event": "receipt"],
            ["id": "note-1", "kind": "memory", "title": "Build record", "thread": "ios-chat", "event": NSNull()],
        ]])) }
        _ = try await c.unlock()
        let examples = try await c.agentWorkExamples(pack: "release-pack", member: current.id)
        XCTAssertEqual(examples.map(\.id), ["note/note-1", "memory/note-1"])
        XCTAssertEqual(examples.first?.event, "receipt")
        XCTAssertNil(examples.last?.event)
        let args = body(try XCTUnwrap(StubProtocol.requests.first))
        XCTAssertEqual(args["action"] as? String, "agentWorkExamples")
        XCTAssertEqual(args["args"] as? [String: String], ["pack": "release-pack", "id": "ios"])
    }

    func testAgentProfileSaveSendsOnlyEditedFieldsAndDecodesConflicts() async throws {
        let agent = try JSONDecoder().decode(Agent.self, from: json(["id": "ios", "name": "Kestrel", "ownership": "Release tests"]))
        let base = AgentProfileFields(agent: agent)
        var edited = base
        edited[.ownership] = "  Native build evidence  "
        let changes = edited.changes(from: base)
        XCTAssertEqual(changes.keys.sorted(by: { $0.rawValue < $1.rawValue }), [.ownership])

        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": ["conflicts": ["ownership"], "profile": [
            "name": "Kestrel", "description": "", "ownership": "Updated on desktop",
            "specialties": "", "dayToDay": "", "role": "",
        ]]])) }
        _ = try await c.unlock()
        let result = try await c.saveAgentProfile(pack: "release", member: agent.id, changes: changes)
        XCTAssertEqual(result.profile[.ownership], "Updated on desktop")
        XCTAssertEqual(result.conflicts, [.ownership])
        let payload = body(try XCTUnwrap(StubProtocol.requests.first))
        XCTAssertEqual(payload["action"] as? String, "agentProfileEdit")
        let args = try XCTUnwrap(payload["args"] as? [String: Any])
        XCTAssertEqual(args["pack"] as? String, "release")
        XCTAssertEqual(args["id"] as? String, "ios")
        XCTAssertEqual(args["changes"] as? [String: [String: String]], [
            "ownership": ["base": "Release tests", "value": "Native build evidence"],
        ])
    }

    func testPhotosUseTheChatUploadCommandAndKeepTheirBytes() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in (200, self.json(["result": "u1"])) }
        _ = try await c.unlock()
        let photo = WolfpackClient.Upload(name: "Photo 1.png", data: Data([137, 80, 78, 71]))
        let result = try await c.sendPhotos(pack: "p1", thread: "t1", key: "upload-key", caption: "Describe this",
                                            replyTo: "e1", photos: [photo])
        XCTAssertEqual(result, "u1")
        let payload = body(try XCTUnwrap(StubProtocol.requests.first))
        let args = try XCTUnwrap(payload["args"] as? [String: Any])
        XCTAssertEqual(payload["action"] as? String, "attachFiles")
        XCTAssertEqual(args["pack"] as? String, "p1")
        XCTAssertEqual(args["thread"] as? String, "t1")
        XCTAssertEqual(args["key"] as? String, "upload-key")
        XCTAssertEqual(args["caption"] as? String, "Describe this")
        XCTAssertEqual(args["send"] as? Bool, true)
        XCTAssertEqual(args["linkedMessage"] as? [String: String], ["thread": "t1", "event": "e1"])
        XCTAssertEqual(args["files"] as? [[String: String]], [["name": photo.name, "bytes": photo.data.base64EncodedString()]])
    }

    func testDocumentsShareTheUploadReceiptAndScopedReadPath() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        let file = WolfpackClient.Upload(name: "Recovery report.md", data: Data("# Recovery".utf8))
        StubProtocol.handler = { request in
            let action = self.body(request)["action"] as? String
            return action == "attachFiles"
                ? (200, self.json(["result": "upload-event"]))
                : (200, self.json(["result": ["bytes": file.data.base64EncodedString()]]))
        }
        _ = try await c.unlock()
        let event = try await c.sendAttachments(pack: "p1", thread: "t1", key: "files-key", caption: "",
                                                replyTo: nil, files: [file])
        let fileData = try await c.readAttachment(pack: "p1", thread: "t1", event: event, hash: "file-hash")
        XCTAssertEqual(fileData, file.data)
        let requests = StubProtocol.requests.map(body)
        XCTAssertEqual(requests.compactMap { $0["action"] as? String }, ["attachFiles", "readAttachment"])
        let upload = try XCTUnwrap(requests.first?["args"] as? [String: Any])
        XCTAssertEqual(upload["files"] as? [[String: String]], [["name": file.name, "bytes": file.data.base64EncodedString()]])
        XCTAssertEqual(upload["key"] as? String, "files-key")
        XCTAssertEqual(upload["send"] as? Bool, true)
        XCTAssertEqual(requests.last?["args"] as? [String: String],
                       ["pack": "p1", "thread": "t1", "event": "upload-event", "hash": "file-hash"])
    }

    func testSendReturnsTheServerMessageIDAndKeepsTheRetryKey() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { _ in
            StubProtocol.requests.count == 1
                ? (503, self.json(["error": "temporarily_unavailable"]))
                : (200, self.json(["result": "server-message-id"]))
        }
        _ = try await c.unlock()
        do {
            try await c.sendMessage(pack: "p1", thread: "t1", text: "Hello", key: "client-key")
            XCTFail("expected the server error")
        } catch {
            XCTAssertEqual(error as? WolfpackError, .server(status: 503, code: "temporarily_unavailable"))
            XCTAssertTrue((error as? WolfpackError)?.canRetryMessageOnReconnect == true)
        }
        let receipt = try await c.sendMessage(pack: "p1", thread: "t1", text: "Hello", key: "client-key")
        XCTAssertEqual(receipt, "server-message-id")
        XCTAssertEqual(StubProtocol.requests.map { (body($0)["args"] as? [String: String])?["key"] },
                       ["client-key", "client-key"])
    }

    func testReusedRefreshSignsOut() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { request in
            request.url!.path == "/v1/devices/refresh" ? (401, self.json(["error": "refresh_reused"])) : (401, self.json(["error": "token_expired"]))
        }
        _ = try await c.unlock()
        do { _ = try await c.packs(); XCTFail("expected sign-out") } catch { XCTAssertEqual(error as? WolfpackError, .signedOut) }
    }

    func testSnapshotDecodesAndReportsUnchanged() async throws {
        let (c, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        StubProtocol.handler = { request in
            let args = (self.body(request)["args"] as? [String: Any]) ?? [:]
            if args["rev"] as? Double == 7 { return (200, self.json(["result": ["unchanged": true, "rev": 7]])) }
            return (200, self.json(["result": [
                "rev": 7,
                "sectionVersion": "one",
                "pack": ["id": "p1", "name": "Atlas"],
                "agents": [["id": "a1", "name": "Tally", "role": "Lead", "portrait_index": 3, "color": NSNull()]],
                "threads": [["id": "t1", "owner": "a1", "peer": NSNull(), "root": NSNull()]],
                "events": [["id": "e1", "thread": "t1", "task": NSNull(), "author": "owner", "kind": "text", "body": ["text": "hi"], "at": 1797102179881, "hidden": 0]],
                "tasks": [["id": "k1", "root": "k1", "owner": "a1", "thread": "t1", "parent": NSNull(), "depth": 0, "state": "running", "input": "go", "started": NSNull()]],
                "cards": [],
            ]]))
        }
        _ = try await c.unlock()
        guard case .snapshot(let snap) = try await c.snapshot(pack: "p1") else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(snap.rev, 7)
        XCTAssertEqual(snap.agents.first?.portraitIndex, 3)
        XCTAssertEqual(snap.events.first?.text, "hi")
        XCTAssertTrue(snap.events.first!.isOwner)
        XCTAssertEqual(snap.tasks.first?.state, "running")
        guard case .unchanged(let rev) = try await c.snapshot(pack: "p1", rev: 7) else { return XCTFail("expected unchanged") }
        XCTAssertEqual(rev, 7)
    }

    func testPasskeyRequestsCarryTheAppOrigin() async throws {
        let (c, _) = client(nil)
        StubProtocol.handler = { request in
            request.url!.path == "/v1/passkeys/login/options"
                ? (200, self.json(["flow": "f1", "options": ["rpId": "example.test", "challenge": "AAAA", "allowCredentials": []]]))
                : (200, self.json(["id": "d1", "name": "Phone", "role": "operator", "access": self.access("p"), "refresh": "rp", "expiresIn": 900]))
        }
        let challenge = try await c.passkeyLoginOptions()
        try await c.finishPasskeyLogin(challenge, response: .object(["id": .string("x")]), name: "Phone")
        XCTAssertEqual(StubProtocol.requests.map { $0.value(forHTTPHeaderField: "Origin") }, ["https://example.test", "https://example.test"])
        XCTAssertEqual(body(StubProtocol.requests[1])["flow"] as? String, "f1")
        let signedIn = await c.isSignedIn
        XCTAssertTrue(signedIn)
    }

    func testServerErrorsAreReadable() async throws {
        let (c, _) = client(nil)
        StubProtocol.handler = { _ in (403, self.json(["error": "remote_disabled"])) }
        do { try await c.pair(code: "AAAA-AAAA", name: "Phone"); XCTFail() } catch {
            XCTAssertEqual(error as? WolfpackError, .server(status: 403, code: "remote_disabled"))
            XCTAssertEqual(error.localizedDescription, "Remote access is off on the server.")
        }
    }

    func testEventStreamParsing() {
        var parser = EventStreamParser()
        XCTAssertEqual(parser.feed("data: {\"type\":\"hello\"}\n\ndata: {\"type\":\"chan"), [.hello])
        XCTAssertEqual(parser.feed("ged\",\"pack\":\"p1\",\"rev\":4}\n\n: keepalive\n\ndata: {\"type\":\"data\",\"pack\":\"p2\"}\n\n"), [.changed(pack: "p1", rev: 4), .data(pack: "p2")])
        XCTAssertEqual(parser.feed("data:{\"type\":\"écho\"}\n\n"), [.other(type: "écho")])
    }

    func testMessageRetriesDistinguishDrainsFromOtherRejections() {
        XCTAssertTrue(WolfpackError.unreachable.canRetryMessageOnReconnect)
        XCTAssertTrue(WolfpackError.server(status: 400, code: "The server is finishing active work for an update. Try again after it reconnects.").canRetryMessageOnReconnect)
        for status in [400, 403, 413, 429, 500] {
            XCTAssertFalse(WolfpackError.server(status: status, code: "rejected").canRetryMessageOnReconnect)
        }
    }

    func testAnswerIsSentAgainAfterADroppedConnectionButNotAfterARejection() async throws {
        let (client, _) = client(SessionTokens(access: access("a"), refresh: "r1"))
        _ = try await client.unlock()
        StubProtocol.handler = { _ in StubProtocol.requests.count == 1 ? (502, Data("<html>".utf8)) : (200, self.json(["result": NSNull()])) }
        try await client.answerInput(pack: "p", card: "c", version: 1, answer: "Yes")
        XCTAssertEqual(StubProtocol.requests.count, 2)
        XCTAssertEqual(body(StubProtocol.requests[0]) as NSDictionary, body(StubProtocol.requests[1]) as NSDictionary)

        StubProtocol.requests = []
        StubProtocol.handler = { _ in (400, self.json(["error": "This question is already closed."])) }
        do {
            try await client.answerInput(pack: "p", card: "c", version: 1, answer: "Yes")
            XCTFail("a rejection is reported")
        } catch {
            XCTAssertEqual(error as? WolfpackError, .server(status: 400, code: "This question is already closed."))
        }
        XCTAssertEqual(StubProtocol.requests.count, 1)
        XCTAssertEqual(WolfpackError.server(status: 502, code: "HTTP 502").localizedDescription, "The connection to the server dropped. Try again.")
    }

    func testBase64URLAndPasskeyJSON() {
        let bytes = Data([0xfb, 0xff, 0x00, 0x10])
        XCTAssertEqual(Base64URL.encode(bytes), "-_8AEA")
        XCTAssertEqual(Base64URL.decode("-_8AEA"), bytes)
        let json = PasskeyAuthenticator.assertionJSON(id: bytes, clientData: Data("{}".utf8), authenticatorData: Data([1]), signature: Data([2]), userHandle: Data([3]))
        XCTAssertEqual(json["id"]?.string, "-_8AEA")
        XCTAssertEqual(json["response"]?["userHandle"]?.string, "Aw")
        XCTAssertEqual(json["type"]?.string, "public-key")
    }
}
