import SwiftUI
import WolfpackKit

/// Owned by one signed-in workspace. Only server-backed chat photos enter this
/// cache. Drafts and design reviews continue to use their own sources.
@MainActor public final class ChatPhotoCache {
    struct Key: Hashable {
        let pack: String
        let thread: String
        let event: String
        let hash: String
    }

    @MainActor private final class Entry {
        let download: Task<Data, Error>
        var previews: [Int: Task<UIImage?, Never>] = [:]
        var bytes = 0
        var readers = 0
        var pixels: [Int: Int] = [:]
        var revoked = false

        init(_ read: @escaping () async throws -> Data) {
            download = Task { @MainActor in try await read() }
        }

        func revoke() {
            revoked = true
            download.cancel()
            for preview in previews.values { preview.cancel() }
        }
    }

    private var entries: [Key: Entry] = [:]
    private var order: [Key] = []
    private let byteLimit: Int
    private let decodedLimit: Int

    public init(byteLimit: Int = 12 * 1024 * 1024, decodedLimit: Int = 8 * 1024 * 1024) {
        self.byteLimit = byteLimit
        self.decodedLimit = decodedLimit
    }

    func photo(_ key: Key, size: Int, read: @escaping () async throws -> Data) async throws -> (Data, UIImage) {
        try Task.checkCancellation()
        let entry = entries[key] ?? Entry(read)
        entries[key] = entry
        order.removeAll { $0 == key }
        order.append(key)
        entry.readers += 1
        defer {
            entry.readers -= 1
            trim()
        }
        do {
            let bytes = try await entry.download.value
            guard !entry.revoked else { throw CancellationError() }
            entry.bytes = bytes.count
            let preview = entry.previews[size] ?? Task.detached(priority: .userInitiated) {
                WolfpackChatAttachment.preview(bytes, size: size)
            }
            entry.previews[size] = preview
            let result = await preview.value
            guard !entry.revoked else { throw CancellationError() }
            guard let image = result, let bitmap = image.cgImage else { throw WolfpackChatAttachment.PhotoError.unreadable }
            entry.pixels[size] = bitmap.bytesPerRow * bitmap.height
            return (bytes, image)
        } catch {
            if entries[key] === entry {
                entries[key] = nil
                order.removeAll { $0 == key }
            }
            throw error
        }
    }

    /// Active downloads stay registered until their callers finish, so a
    /// simultaneous access change can still revoke them during eviction.
    public func releaseUnused() {
        for key in order where entries[key]?.readers == 0 { entries[key] = nil }
        order.removeAll { entries[$0] == nil }
    }

    private func trim() {
        var bytes = 0, decoded = 0, count = 0
        for key in order.reversed() {
            guard let entry = entries[key], entry.readers == 0 else { continue }
            let cost = entry.pixels.values.reduce(0, +)
            if bytes + entry.bytes > byteLimit || decoded + cost > decodedLimit || count >= 48 {
                entries[key] = nil
            } else {
                count += 1
                bytes += entry.bytes
                decoded += cost
            }
        }
        order.removeAll { entries[$0] == nil }
    }

    public func retainVisible(in snapshot: PackSnapshot?, pack: String?) {
        guard !entries.isEmpty else { return }
        guard let snapshot, let pack else { clear(); return }
        var removed = Set(entries.keys)
        for event in snapshot.events where event.kind == "upload" && event.hidden != 1 {
            for file in event.body["files"]?.array ?? [] {
                guard let hash = file["hash"]?.string else { continue }
                removed.remove(Key(pack: pack, thread: event.thread, event: event.id, hash: hash))
            }
        }
        for key in removed { entries.removeValue(forKey: key)?.revoke() }
        order.removeAll { removed.contains($0) }
    }

    public func clear() {
        for entry in entries.values { entry.revoke() }
        entries.removeAll()
        order.removeAll()
    }
}

struct ChatPhotoScope: Sendable {
    let cache: ChatPhotoCache
    let pack: String
    let thread: String
}

private struct ChatPhotoScopeKey: EnvironmentKey {
    static let defaultValue: ChatPhotoScope? = nil
}

extension EnvironmentValues {
    var chatPhotoScope: ChatPhotoScope? {
        get { self[ChatPhotoScopeKey.self] }
        set { self[ChatPhotoScopeKey.self] = newValue }
    }
}

public extension View {
    func chatPhotoCache(_ cache: ChatPhotoCache, pack: String, thread: String?) -> some View {
        environment(\.chatPhotoScope, thread.map { ChatPhotoScope(cache: cache, pack: pack, thread: $0) })
    }
}
