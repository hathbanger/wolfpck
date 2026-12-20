import Foundation

struct SyncDelta: Sendable {
    let seq: Double
    let reset: Bool
    let events: [ChatEvent]
    let removedEvents: [String]
    let tasks: [WorkTask]
    let raw: JSONValue

    var isEmpty: Bool {
        events.isEmpty && removedEvents.isEmpty && tasks.isEmpty &&
            SyncFeed.sections.allSatisfy { raw[$0.name]?.array?.isEmpty ?? true }
    }

    private struct Lists: Decodable {
        let seq: Double
        let reset: Bool?
        let events: [ChatEvent]?
        let removedEvents: [String]?
        let tasks: [WorkTask]?
    }

    private struct Envelope<T: Decodable>: Decodable { let result: T }

    static func decode(_ data: Data) throws -> SyncDelta {
        let decoder = JSONDecoder()
        let lists = try decoder.decode(Envelope<Lists>.self, from: data).result
        let raw = try decoder.decode(Envelope<JSONValue>.self, from: data).result
        return SyncDelta(seq: lists.seq, reset: lists.reset == true, events: lists.events ?? [],
                         removedEvents: lists.removedEvents ?? [], tasks: lists.tasks ?? [], raw: raw)
    }
}

enum SyncFeed {
    static let sections: [(name: String, key: String)] = [
        ("roots", "id"), ("cards", "id"), ("conversationWork", "task"), ("conversationTurns", "id"), ("liveMessages", "id"),
    ]

    static func seq(of snapshot: PackSnapshot) -> Double? { snapshot.raw["syncSeq"]?.number }

    static func apply(_ delta: SyncDelta, to window: SnapshotWindow, older: inout [String: OlderThread]) -> SnapshotWindow? {
        let base = window.snapshot
        let live = Set(base.threads.map(\.id))
        guard !delta.reset,
              delta.events.allSatisfy({ live.contains($0.thread) }),
              delta.tasks.allSatisfy({ live.contains($0.thread) }) else { return nil }
        let removed = Set(delta.removedEvents)
        var events = base.events.filter { !removed.contains($0.id) }
        var newest: [String: Double] = [:]
        for event in events { newest[event.thread] = max(newest[event.thread] ?? -.infinity, event.at) }
        var index = Dictionary(events.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        var kept = Set<String>()
        for event in delta.events {
            if let at = index[event.id] {
                events[at] = event
                kept.insert(event.id)
            } else if let at = older[event.thread]?.events.firstIndex(where: { $0.id == event.id }) {
                older[event.thread]!.events[at] = event
            } else if base.olderCursors[event.thread] == nil || event.at >= (newest[event.thread] ?? -.infinity) {
                index[event.id] = events.count
                events.append(event)
                newest[event.thread] = max(newest[event.thread] ?? -.infinity, event.at)
                kept.insert(event.id)
            }
        }
        for thread in older.keys { older[thread]!.events.removeAll { removed.contains($0.id) } }
        var tasks = base.tasks
        let taskIndex = Dictionary(tasks.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        for task in delta.tasks {
            if let at = taskIndex[task.id] { tasks[at] = task } else { tasks.append(task) }
            for thread in older.keys {
                if let at = older[thread]!.tasks.firstIndex(where: { $0.id == task.id }) { older[thread]!.tasks[at] = task }
            }
        }
        guard case .object(var fields) = base.raw else { return nil }
        let rawEvents = (delta.raw["events"]?.array ?? []).filter { $0["id"]?.string.map(kept.contains) == true }
        fields["events"] = .array(upsert(rawEvents, into: (fields["events"]?.array ?? []).filter {
            !($0["id"]?.string.map(removed.contains) ?? false)
        }, key: "id"))
        fields["tasks"] = .array(upsert(delta.raw["tasks"]?.array ?? [], into: fields["tasks"]?.array ?? [], key: "id"))
        for section in sections {
            guard let rows = delta.raw[section.name]?.array, !rows.isEmpty else { continue }
            fields[section.name] = .array(upsert(rows, into: fields[section.name]?.array ?? [], key: section.key))
        }
        if let hiddenList = fields["hiddenEvents"]?.array {
            var hidden = Set(hiddenList.compactMap(\.string))
            for event in delta.events {
                if event.hidden == 1 { hidden.insert(event.id) } else { hidden.remove(event.id) }
            }
            hidden.subtract(removed)
            fields["hiddenEvents"] = .array(hidden.sorted().map(JSONValue.string))
        }
        fields["syncSeq"] = .number(delta.seq)
        let raw = JSONValue.object(fields)
        return SnapshotWindow(snapshot: PackSnapshot(rev: base.rev, agents: base.agents, threads: base.threads,
                                                     events: events, tasks: tasks, cards: raw["cards"]?.array ?? [],
                                                     raw: raw, olderCursors: base.olderCursors))
    }

    static func upsert(_ rows: [JSONValue], into existing: [JSONValue], key: String) -> [JSONValue] {
        guard !rows.isEmpty else { return existing }
        var result = existing
        var index: [String: Int] = [:]
        for (at, row) in result.enumerated() {
            if let id = row[key]?.string, index[id] == nil { index[id] = at }
        }
        for row in rows {
            guard let id = row[key]?.string else { continue }
            if let at = index[id] { result[at] = row } else {
                index[id] = result.count
                result.append(row)
            }
        }
        return result
    }
}
