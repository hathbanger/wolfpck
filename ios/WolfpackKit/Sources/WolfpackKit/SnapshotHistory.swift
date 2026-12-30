import Foundation

public struct ChatHistoryMatch: Decodable, Hashable, Sendable {
    public let id: String
    public let thread: String
    public let at: Double
    public let text: String
    public let author: String?
    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct SnapshotSectionBase: Sendable {
    let version: String
    let snapshot: PackSnapshot

    init?(snapshot: PackSnapshot, pack: String) {
        guard let version = snapshot.raw["sectionVersion"]?.string, snapshot.raw["pack"]?["id"]?.string == pack else { return nil }
        self.version = version
        self.snapshot = snapshot
    }
}

struct SnapshotWindow: Sendable {
    let snapshot: PackSnapshot
    var cursors: [String: String] { snapshot.olderCursors }
}

struct OlderThread: Equatable, Sendable {
    var events: [ChatEvent]
    var tasks: [WorkTask]
    var roots: [JSONValue]
    var work: [JSONValue] = []
    var before: String?
}

struct HistoryPage: Decodable, Sendable {
    let thread: String
    let events: [ChatEvent]
    let tasks: [WorkTask]?
    let roots: [JSONValue]?
    let conversationWork: [JSONValue]?
    let historyBefore: String?
}

enum SnapshotHistory {
    private struct Lists: Decodable {
        let agents: [Agent]?
        let threads: [ChatThread]?
        let events: [ChatEvent]?
        let tasks: [WorkTask]?
    }

    private struct Envelope<T: Decodable>: Decodable { let result: T }

    static func snapshot(from data: Data, enveloped: Bool) throws -> SnapshotResult {
        let decoder = JSONDecoder()
        let raw = enveloped ? try decoder.decode(Envelope<JSONValue>.self, from: data).result
                            : try decoder.decode(JSONValue.self, from: data)
        let rev = Int(raw["rev"]?.number ?? 0)
        if raw["unchanged"]?.bool == true { return .unchanged(rev: rev) }
        let lists = enveloped ? try decoder.decode(Envelope<Lists>.self, from: data).result
                              : try decoder.decode(Lists.self, from: data)
        return .snapshot(PackSnapshot(rev: rev, agents: lists.agents ?? [], threads: lists.threads ?? [],
                                      events: lists.events ?? [], tasks: lists.tasks ?? [],
                                      cards: raw[.cards]?.array ?? [], raw: raw, olderCursors: cursors(in: raw)))
    }

    // Keep an exact server window, not one updated by the sync feed or older pages.
    // Nil means the response cannot be applied to this base and needs a full retry.
    static func sectionSnapshot(from data: Data, pack: String, base: SnapshotSectionBase?) throws -> SnapshotResult? {
        let decoder = JSONDecoder()
        let raw = try decoder.decode(Envelope<JSONValue>.self, from: data).result
        guard let patch = raw["sectionPatch"] else { return try snapshot(from: data, enveloped: true) }
        guard let base, patch["base"]?.string == base.version,
              let version = raw["sectionVersion"]?.string,
              let number = raw["rev"]?.number, let rev = Int(exactly: number), rev > 0,
              case .object(let set)? = patch["set"], let remove = patch["remove"]?.array,
              remove.allSatisfy({ $0.string != nil }),
              case .object(var fields) = base.snapshot.raw else { return nil }
        for (key, value) in set { fields[key] = value }
        for key in remove.compactMap(\.string) { fields.removeValue(forKey: key) }
        fields["rev"] = .number(number)
        fields["sectionVersion"] = .string(version)
        let combined = JSONValue.object(fields)
        guard combined["pack"]?["id"]?.string == pack else { return nil }
        let removed = Set(remove.compactMap(\.string))
        let encoder = JSONEncoder()
        func rows<T: Decodable>(_ key: String, _ previous: [T]) throws -> [T] {
            if removed.contains(key) { return [] }
            guard let changed = set[key] else { return previous }
            return try decoder.decode([T]?.self, from: encoder.encode(changed)) ?? []
        }
        let previous = base.snapshot
        return try .snapshot(PackSnapshot(rev: rev, agents: rows("agents", previous.agents),
                                          threads: rows("threads", previous.threads), events: rows("events", previous.events),
                                          tasks: rows("tasks", previous.tasks), cards: combined[.cards]?.array ?? [],
                                          raw: combined, olderCursors: cursors(in: combined)))
    }

    static func cursors(in raw: JSONValue) -> [String: String] {
        guard case .object(let map)? = raw[.eventHistory] else { return [:] }
        return map.compactMapValues(\.string)
    }

    static func merge(_ window: SnapshotWindow, older: [String: OlderThread]) -> PackSnapshot {
        let base = window.snapshot
        let fresh = Dictionary(base.events.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let hiddenKnown = base.raw[.hiddenEvents]?.array != nil
        let hidden = Set(base.raw[.hiddenEvents]?.array?.compactMap(\.string) ?? [])
        let live = Set(base.threads.map(\.id))
        var loaded = Set<String>()
        var events: [ChatEvent] = []
        var tasks = base.tasks
        var taskIDs = Set(tasks.map(\.id))
        var roots = base.raw[.roots]?.array ?? []
        var rootIDs = Set(roots.compactMap { $0["id"]?.string })
        // Settled work outside the window arrives with its history page, not with the snapshot.
        var work = base.raw[.conversationWork]?.array ?? []
        var workIDs = Set(work.compactMap { $0["id"]?.string })
        var cursors = base.olderCursors
        for thread in older.keys.sorted() where live.contains(thread) && base.olderCursors[thread] != nil {
            let entry = older[thread]!
            cursors[thread] = entry.before
            for event in entry.events where loaded.insert(event.id).inserted {
                let current = fresh[event.id] ?? event
                events.append(hiddenKnown ? current.hiding(hidden.contains(current.id)) : current)
            }
            for task in entry.tasks where taskIDs.insert(task.id).inserted { tasks.append(task) }
            for root in entry.roots {
                if let id = root["id"]?.string, rootIDs.insert(id).inserted { roots.append(root) }
            }
            for row in entry.work {
                if let id = row["id"]?.string, workIDs.insert(id).inserted { work.append(row) }
            }
        }
        var pinned = Set<String>()
        var byThread: [String: [ChatEvent]] = [:]
        for event in base.events where base.olderCursors[event.thread] != nil { byThread[event.thread, default: []].append(event) }
        for (thread, threadEvents) in byThread {
            guard let start = threadEvents.firstIndex(where: { $0.id == base.olderCursors[thread] }) else { continue }
            for event in threadEvents[..<start] where !loaded.contains(event.id) { pinned.insert(event.id) }
        }
        guard !loaded.isEmpty || !pinned.isEmpty else { return base }
        var raw = base.raw
        if !older.isEmpty, case .object(var fields) = raw {
            fields["roots"] = .array(roots)
            fields["conversationWork"] = .array(work)
            raw = .object(fields)
        }
        return PackSnapshot(rev: base.rev, agents: base.agents, threads: base.threads,
                            events: events + base.events.filter { !loaded.contains($0.id) },
                            tasks: tasks, cards: base.cards, raw: raw, olderCursors: cursors, pinnedEvents: pinned)
    }

    static func retain(_ older: [String: OlderThread], previous: SnapshotWindow, next: SnapshotWindow) -> [String: OlderThread] {
        var older = older
        let kept = Set(next.snapshot.events.map(\.id))
        var byThread: [String: [ChatEvent]] = [:]
        for event in previous.snapshot.events { byThread[event.thread, default: []].append(event) }
        for (thread, events) in byThread {
            guard let cursor = next.cursors[thread] else { continue }
            let start = previous.cursors[thread].flatMap { id in events.firstIndex { $0.id == id } } ?? events.startIndex
            let shown = events[start...]
            let boundary = shown.firstIndex { $0.id == cursor } ?? shown.endIndex
            let dropped = shown[..<boundary].filter { !kept.contains($0.id) }
            guard !dropped.isEmpty else { continue }
            var current = older[thread] ?? OlderThread(events: [], tasks: [], roots: [], before: previous.cursors[thread])
            let known = Set(current.events.map(\.id))
            current.events += dropped.filter { !known.contains($0.id) }
            let wanted = Set(dropped.compactMap(\.task))
            let knownTasks = Set(current.tasks.map(\.id))
            current.tasks += previous.snapshot.tasks.filter { wanted.contains($0.id) && !knownTasks.contains($0.id) }
            let origins = Set(dropped.map(\.id))
            let knownWork = Set(current.work.compactMap { $0["id"]?.string })
            current.work += (previous.snapshot.raw[.conversationWork]?.array ?? []).filter { row in
                guard let id = row["id"]?.string, !knownWork.contains(id) else { return false }
                return wanted.contains(id) || (row["origin"]?.string).map(origins.contains) ?? false
            }
            older[thread] = current
        }
        return older
    }

    static func add(_ page: HistoryPage, cursor: String, to older: inout [String: OlderThread]) -> Bool {
        let current = older[page.thread]
        if let current, current.before != cursor { return false }
        let known = Set(current?.events.map(\.id) ?? [])
        let knownTasks = Set(current?.tasks.map(\.id) ?? [])
        let knownRoots = Set(current?.roots.compactMap { $0["id"]?.string } ?? [])
        let knownWork = Set(current?.work.compactMap { $0["id"]?.string } ?? [])
        older[page.thread] = OlderThread(
            events: page.events.filter { !known.contains($0.id) } + (current?.events ?? []),
            tasks: (page.tasks ?? []).filter { !knownTasks.contains($0.id) } + (current?.tasks ?? []),
            roots: (page.roots ?? []).filter { $0["id"]?.string.map { !knownRoots.contains($0) } ?? false } + (current?.roots ?? []),
            work: (page.conversationWork ?? []).filter { $0["id"]?.string.map { !knownWork.contains($0) } ?? false } + (current?.work ?? []),
            before: page.historyBefore)
        return true
    }
}

extension ChatEvent {
    func hiding(_ hide: Bool) -> Self {
        .init(id: id, thread: thread, task: task, author: author, kind: kind, body: body, at: at, hidden: hide ? 1 : 0)
    }
}

extension PackSnapshot {
    public static func cached(from data: Data) -> PackSnapshot? {
        guard case .snapshot(let value)? = try? SnapshotHistory.snapshot(from: data, enveloped: false) else { return nil }
        return SnapshotHistory.merge(SnapshotWindow(snapshot: value), older: [:])
    }
}
