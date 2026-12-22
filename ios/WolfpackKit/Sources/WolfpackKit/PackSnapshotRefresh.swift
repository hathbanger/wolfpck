import Foundation

/// A change notice can be satisfied by a read already in flight, including the
/// read following a local action. A write receipt or reconnect has no safe
/// revision bound, so it always gets a fresh read.
@MainActor public final class PackSnapshotRefresh {
    private final class Read {
        var waiting: [AsyncStream<Void>.Continuation] = []
    }
    private var latest: [String: Read] = [:]

    public init() {}

    public func run(pack: String, through revision: Int?, current: () -> Int?,
                    load: () async throws -> Void) async rethrows {
        if let revision {
            while let pending = latest[pack] {
                if let value = current(), value >= revision { return }
                let (completion, signal) = AsyncStream<Void>.makeStream()
                pending.waiting.append(signal)
                for await _ in completion {}
                guard !Task.isCancelled else { return }
            }
            if let value = current(), value >= revision { return }
        }
        let read = Read()
        latest[pack] = read
        defer {
            if latest[pack] === read { latest[pack] = nil }
            for signal in read.waiting { signal.finish() }
        }
        try await load()
    }
}
