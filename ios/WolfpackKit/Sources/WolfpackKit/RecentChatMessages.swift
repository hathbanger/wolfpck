import Foundation

public struct RecentChatMessage: Equatable, Sendable {
    public let sender: String
    public let isOwner: Bool
    public let text: String
    public let date: Date

    /// Snapshots order conversation events by insertion, earliest first.
    public static func latest(in snapshot: PackSnapshot, threads: Set<String>, ownerOnly: Bool = false) -> [String: Self] {
        let agents = Dictionary(snapshot.agents.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        var remaining = threads
        var previews: [String: Self] = [:]
        for event in snapshot.events.reversed() {
            if remaining.isEmpty || Task.isCancelled { break }
            guard remaining.contains(event.thread), (event.hidden ?? 0) == 0,
                  !ownerOnly || event.isOwner, event.operatorLane == nil,
                  let sender = event.isOwner ? "You" : agents[event.author] ?? event.outsideAgentName else { continue }
            let text: String
            switch event.kind {
            case "text":
                guard let body = event.text else { continue }
                text = String(body.prefix(200)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
            case "upload":
                let names = event.body["files"]?.array?.compactMap { file in
                    file["hash"]?.string == nil ? nil : file["name"]?.string
                } ?? []
                guard let name = names.first else { continue }
                text = names.count == 1 ? String(name.prefix(160)) : "\(names.count) attachments"
            default:
                continue
            }
            guard !text.isEmpty else { continue }
            previews[event.thread] = .init(sender: sender, isOwner: event.isOwner, text: text, date: event.date)
            remaining.remove(event.thread)
        }
        return previews
    }
}
