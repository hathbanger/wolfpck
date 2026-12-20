import Foundation

/// The owner's latest message routed into each task after the message that anchors the task's status row.
public enum TaskFollowUps {
    public static func task(of event: ChatEvent) -> String? {
        guard event.isOwner, event.kind == "text" else { return nil }
        return event.task ?? event.body["steeredTask"]?.string
    }

    /// Maps each task's latest follow-up event to the task. `anchors` maps a task to the event that carries its status row.
    public static func latest(in events: [ChatEvent], anchors: [String: String]) -> [String: String] {
        let origins = Dictionary(anchors.map { ($0.value, $0.key) }, uniquingKeysWith: { first, _ in first })
        var started = Set<String>()
        var latest: [String: String] = [:]
        for event in events {
            if let origin = origins[event.id] { started.insert(origin) }
            guard let id = task(of: event), started.contains(id), anchors[id] != event.id else { continue }
            latest[id] = event.id
        }
        return Dictionary(latest.map { ($0.value, $0.key) }, uniquingKeysWith: { first, _ in first })
    }
}
