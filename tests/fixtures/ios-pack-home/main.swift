import Foundation

let now = Date(timeIntervalSince1970: 2_000_000_000)
let agents = [Agent(id: "builder", name: "Builder", role: nil, avatar: nil, color: nil,
                    pattern: nil, glasses: nil, portraitIndex: nil, description: nil,
                    specialties: nil, ownership: nil, dayToDay: nil,
                    denId: "studio", denName: "Studio", denMission: "Test journeys")]
let threads = [ChatThread(id: "chat", owner: "builder", peer: nil, root: nil),
               ChatThread(id: "private", owner: "builder", peer: "teammate", root: nil)]

func task(_ id: String, _ state: String, thread: String = "chat") -> WorkTask {
    WorkTask(id: id, root: id, owner: "builder", thread: thread, parent: nil, depth: 0,
             state: state, input: "PRIVATE TASK INPUT", started: nil, epoch: nil)
}

func event(_ id: String, _ task: String, _ secondsAgo: Double, text: String = "", kind: String = "text",
           card: String? = nil, thread: String = "chat", hidden: Int? = nil) -> ChatEvent {
    var body: [String: JSONValue] = ["text": .string(text)]
    if let card { body["id"] = .string(card) }
    return ChatEvent(id: id, thread: thread, task: task, author: "builder", kind: kind, body: .object(body),
                     at: (now.timeIntervalSince1970 - secondsAgo) * 1000, hidden: hidden)
}

func snapshot(_ events: [ChatEvent], _ tasks: [WorkTask], cards: [JSONValue] = [], approvals: [JSONValue] = []) -> PackSnapshot {
    PackSnapshot(rev: 1, agents: agents, threads: threads, events: events, tasks: tasks, cards: cards,
                 raw: .object(["operations": .array(approvals)]))
}

let card: JSONValue = .object(["id": .string("question"), "task": .string("release"), "kind": .string("input"),
    "state": .string("pending"), "version": .number(1), "scope": .object(["question": .string("Which build should go to TestFlight?")])])
let decision: JSONValue = .object(["id": .string("approval"), "kind": .string("team.assignment"),
    "state": .string("denied"), "args": .object(["question": .string("Should the preview go live?")])])
let events = [event("first", "fix", 60, text: "The fix is in review."),
              event("finish", "fix", 10, text: "The fix landed. The old crash is gone."),
              event("hidden", "fix", 1, text: "Hidden result.", hidden: 1),
              event("peer", "fix", 1, text: "Private conversation.", thread: "private"),
              event("private-result", "private-task", 2, text: "Private task result.", thread: "private"),
              event("anchor", "release", 30, kind: "card", card: "question"),
              event("choice", "decision", 15, kind: "approval", card: "approval"),
              event("old", "old", 8 * 86400, text: "An old milestone."),
              event("log", "log", 1, text: "ERROR Build system emitted this message."),
              event("long", "long", 5, text: String(repeating: "a", count: 281) + ".")]
let tasks = [task("release", "waiting_for_input"), task("fix", "completed"), task("decision", "completed"),
             task("private-task", "completed", thread: "private"), task("old", "completed"),
             task("log", "completed"), task("long", "completed")]
let stories = PackHome.stories(in: snapshot(events, tasks, cards: [card], approvals: [decision]), now: now)
precondition(stories.map(\.id) == ["release", "fix", "decision"])
precondition(stories.map(\.entry) == ["anchor", "finish", "choice"])
precondition(stories.map(\.summary) == ["Work is waiting on your answer. Which build should go to TestFlight?",
    "The fix landed.", "The assignment was declined. Should the preview go live?"])
precondition(stories.allSatisfy { $0.summary.count <= 280 && $0.thread == "chat" && $0.member == "builder" })

let secondPack = snapshot([event("second", "second", 10, text: "The second Pack shipped its update.")], [task("second", "completed")])
precondition(PackHome.stories(in: secondPack, now: now).map(\.entry) == ["second"])
precondition(PackHome.stories(in: snapshot([], []), now: now).isEmpty)
precondition(PackHome.stories(in: snapshot([event("private-card", "release", 1, kind: "card", card: "question", hidden: 1)],
                                               [task("release", "waiting_for_input")], cards: [card]), now: now).isEmpty)
let server = URL(string: "https://example.test")!
precondition(PackHome.iconURL(icon: "GiCircleForest", server: server)?.path == "/game-icons/-gi-circle-forest.svg")
precondition(PackHome.iconURL(icon: "GiJetPack", server: server) != PackHome.iconURL(icon: "GiJetpack", server: server))
precondition(PackHome.iconURL(icon: nil, server: server) == nil)
precondition(PackHome.iconURL(icon: "Gi../outside", server: server) == nil)
