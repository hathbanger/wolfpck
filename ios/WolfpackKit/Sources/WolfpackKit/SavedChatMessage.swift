import Foundation

/// A device-local reference. The message body is always read from a current Pack snapshot.
public struct SavedChatMessage: Identifiable, Codable, Equatable, Sendable {
    public struct Key: Hashable, Codable, Sendable {
        public let pack: String
        public let thread: String
        public let event: String

        public init(pack: String, thread: String, event: String) {
            self.pack = pack
            self.thread = thread
            self.event = event
        }
    }

    public let id: Key
    public let savedAt: Date

    public init(id: Key, savedAt: Date = .now) {
        self.id = id
        self.savedAt = savedAt
    }

    public static func visibleEvents(in snapshot: PackSnapshot, for references: [Self]) -> [Key: ChatEvent] {
        let agents = Set(snapshot.agents.map(\.id))
        let privateThreads = Set((snapshot.raw["councils"]?.array ?? []).compactMap { $0["id"]?.string })
        let visibleThreads = Set(snapshot.threads.filter {
            $0.peer == nil && agents.contains($0.owner) && !privateThreads.contains($0.id)
        }.map(\.id))
        let referencesByEvent = Dictionary(grouping: references.map(\.id), by: \.event)
        var result: [Key: ChatEvent] = [:]
        for event in snapshot.events {
            guard let keys = referencesByEvent[event.id], (event.hidden ?? 0) == 0,
                  visibleThreads.contains(event.thread), event.kind == "text", event.text?.isEmpty == false,
                  event.isOwner || agents.contains(event.author) || event.isOutsideAgent else { continue }
            for key in keys where key.thread == event.thread {
                result[key] = event
            }
        }
        return result
    }
}
