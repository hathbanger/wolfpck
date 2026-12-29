extension PackSnapshot {
    /// A history cursor permits a lookup; it does not confirm the notified message is visible.
    public func notificationMessageID(thread: String, event: String) -> String? {
        events.first { $0.id == event && $0.thread == thread && $0.hidden != 1 }?.id
    }
}
