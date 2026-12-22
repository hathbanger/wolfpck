import Foundation

/// Shared with the signed-in event stream. A normal hello or Pack change alone
/// does not mean the server follows the separate external message log.
@MainActor public final class ExternalConversationUpdates {
    public private(set) var historyRevision = 0
    private var connection: UUID?
    private var validUntil: ContinuousClock.Instant?
    private var observers: [UUID: AsyncStream<Void>.Continuation] = [:]
    private let fallback: Duration
    private let timeout: Duration

    public init(fallback: Duration = .seconds(2), timeout: Duration = .seconds(35)) {
        self.fallback = fallback
        self.timeout = timeout
    }

    public func connected() -> UUID {
        let id = UUID()
        connection = id
        historyRevision &+= 1
        validUntil = nil
        return id
    }

    public func receive(_ event: ServerEvent, on id: UUID) {
        guard connection == id else { return }
        switch event {
        case .other(type: "externalHistory"):
            historyRevision &+= 1
            notify()
        case .other(type: "externalConversations"):
            if validUntil == nil { historyRevision &+= 1 }
            validUntil = .now + timeout
            notify()
        case .other(type: "ping") where validUntil != nil:
            validUntil = .now + timeout
        default: break
        }
    }

    public func disconnected(_ id: UUID) {
        guard connection == id else { return }
        connection = nil
        validUntil = nil
        notify()
    }

    private func notify() {
        for listener in observers.values { listener.yield() }
    }

    /// Keep a single queued invalidation while loading. When the stream is
    /// healthy its heartbeats extend the deadline without another HTTP read.
    public func follow(load: () async -> Bool) async {
        let id = UUID()
        let (updates, listener) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        observers[id] = listener
        var timer: Task<Void, Never>?
        defer {
            timer?.cancel()
            observers[id] = nil
            listener.finish()
        }
        listener.yield()
        for await _ in updates {
            timer?.cancel()
            guard !Task.isCancelled else { return }
            let success = await load()
            guard !Task.isCancelled else { return }
            timer = Task {
                do {
                    if success, let deadline = validUntil, deadline > .now {
                        while let until = validUntil, until > .now {
                            try await Task.sleep(until: until, clock: .continuous)
                        }
                    } else {
                        try await Task.sleep(for: fallback)
                    }
                    if !Task.isCancelled { listener.yield() }
                } catch { return }
            }
        }
    }
}
