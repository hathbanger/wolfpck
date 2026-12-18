import Foundation

/// Read positions on this device. A Pack's first snapshot establishes its baseline.
public struct ChatUnreadLedger: Codable, Equatable, Sendable {
    private struct Position: Codable, Equatable, Sendable {
        let at: Double
        let ids: Set<String>

        func precedes(_ event: ChatEvent) -> Bool {
            at < event.at || (at == event.at && !ids.contains(event.id))
        }
    }

    private struct Conversation: Codable, Equatable, Sendable {
        var read: Position?
        var latest: Position?
        var firstUnread: String?
        var count = 0

        mutating func receive(_ event: ChatEvent) {
            if let latest, latest.at == event.at {
                self.latest = .init(at: event.at, ids: latest.ids.union([event.id]))
            } else if latest.map({ $0.at < event.at }) ?? true {
                latest = .init(at: event.at, ids: [event.id])
            }
            if read?.precedes(event) ?? true {
                if firstUnread == nil { firstUnread = event.id }
                count += 1
            }
        }
    }

    private var packs: [String: [String: Conversation]] = [:]

    public init() {}

    public func count(pack: String) -> Int {
        packs[pack]?.values.reduce(0) { $0 + $1.count } ?? 0
    }

    public func counts(pack: String) -> [String: Int] {
        packs[pack]?.compactMapValues { $0.count > 0 ? $0.count : nil } ?? [:]
    }

    public func count(pack: String, thread: String) -> Int {
        packs[pack]?[thread]?.count ?? 0
    }

    public func firstUnread(pack: String, thread: String) -> String? {
        packs[pack]?[thread]?.firstUnread
    }

    public mutating func retain(packs accessible: Set<String>) {
        packs = packs.filter { accessible.contains($0.key) }
    }

    public mutating func receive(pack: String, snapshot: PackSnapshot) {
        let previous = packs[pack]
        let groupIDs = Set((snapshot.raw["groups"]?.array ?? []).compactMap { $0["id"]?.string })
        let councilIDs = Set((snapshot.raw["councils"]?.array ?? []).compactMap { $0["id"]?.string })
        let personal = personalThreads(in: snapshot)
        let members = Set(snapshot.agents.map(\.id))
        var conversations = Dictionary(uniqueKeysWithValues:
            snapshot.threads.filter {
                !councilIDs.contains($0.id) && (groupIDs.contains($0.id) || personal[$0.owner]?.id == $0.id)
            }.map { ($0.id, Conversation(read: previous?[$0.id]?.read)) }
        )
        for event in snapshot.events where members.contains(event.author) && event.isAgentReply {
            if groupIDs.contains(event.thread) || personal[event.author]?.id == event.thread {
                conversations[event.thread]?.receive(event)
            }
        }
        if previous == nil {
            for thread in Array(conversations.keys) {
                let latest = conversations[thread]?.latest
                conversations[thread]?.read = latest
                conversations[thread]?.firstUnread = nil
                conversations[thread]?.count = 0
            }
        }
        packs[pack] = conversations
    }

    public mutating func markRead(pack: String, thread: String) {
        guard var conversation = packs[pack]?[thread], conversation.count > 0 else { return }
        conversation.read = conversation.latest
        conversation.firstUnread = nil
        conversation.count = 0
        packs[pack]?[thread] = conversation
    }
}
