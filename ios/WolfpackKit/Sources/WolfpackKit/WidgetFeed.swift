import Foundation
import Security

/// The Home Screen widgets' read-only view of Wolfpack. Its credential can fetch this summary and nothing else.
public enum WidgetFeed {
    public static let keychainGroupKey = "WolfpackWidgetKeychainGroup"

    public struct Item: Codable, Identifiable, Equatable, Sendable {
        public let id, pack, packName, agent, thread, title: String
        public let event: String?
        public let at: Double
        public let queued: Bool?
        public let color: String?
        public let glasses: Bool

        public var date: Date? { at > 0 ? Date(timeIntervalSince1970: at / 1000) : nil }
        public var link: URL { WidgetLink.chat(pack: pack, thread: thread, event: event).url }
    }

    public struct Chat: Codable, Identifiable, Equatable, Sendable {
        public let pack, packName, thread, title: String
        public let at: Double
        public let group: Bool
        public let color: String?
        public let glasses: Bool

        public var id: String { pack + "/" + thread }
        public var date: Date { Date(timeIntervalSince1970: at / 1000) }
        public var link: URL { WidgetLink.chat(pack: pack, thread: thread, event: nil).url }
    }

    public struct Pack: Codable, Identifiable, Equatable, Sendable {
        public let id, name: String
        public let colorTheme, thread: String?
        public let paused: Bool
        public let running, queued, needs: Int

        public var link: URL { (thread.map { WidgetLink.chat(pack: id, thread: $0, event: nil) } ?? .activity).url }
    }

    public struct Needs: Codable, Equatable, Sendable {
        public let count: Int
        public let items: [Item]
    }

    public struct Work: Codable, Equatable, Sendable {
        public let running, queued: Int
        public let items: [Item]
    }

    public struct Summary: Codable, Equatable, Sendable {
        public let at: Double
        public let needs: Needs
        public let work: Work
        public let chats: [Chat]
        public let packs: [Pack]

        public var date: Date { Date(timeIntervalSince1970: at / 1000) }
    }

    public enum State: Equatable, Sendable {
        case signedOut
        case unavailable
        case ready(Summary)
    }

    struct Grant: Codable, Sendable {
        let server: URL
        let device: String
        let token: String
        let expires: Date

        private static var query: [String: Any]? {
            guard let group = Bundle.main.object(forInfoDictionaryKey: WidgetFeed.keychainGroupKey) as? String,
                  !group.isEmpty, !group.contains("$(") else { return nil }
            return [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccessGroup as String: group,
                kSecAttrService as String: "dev.wolfpck.app.widgets",
                kSecAttrAccount as String: "summary-v1",
            ]
        }

        static func store(_ grant: Self) throws {
            guard let query else { throw WolfpackError.signedOut }
            let data = try JSONEncoder().encode(grant)
            let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            if updated == errSecSuccess { return }
            guard updated == errSecItemNotFound else { throw TokenStoreError.keychain(updated) }
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let added = SecItemAdd(item as CFDictionary, nil)
            guard added == errSecSuccess else { throw TokenStoreError.keychain(added) }
        }

        static func load() -> Self? {
            guard var query else { return nil }
            query[kSecReturnData as String] = true
            var value: CFTypeRef?
            guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let bytes = value as? Data else { return nil }
            return try? JSONDecoder().decode(Self.self, from: bytes)
        }

        static func clear() {
            if let query { SecItemDelete(query as CFDictionary) }
        }
    }

    /// The last summary, kept so a failed refresh still shows something with its true age.
    struct Cache: Sendable {
        let url: URL

        init?(container: URL? = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: ShareHandoff.group)) {
            guard let container else { return nil }
            url = container.appendingPathComponent("Widgets", isDirectory: true).appendingPathComponent("summary-v1.json")
        }

        func read() -> Summary? {
            (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(Summary.self, from: $0) }
        }

        func write(_ summary: Summary) throws {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(summary)
                .write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }

        func clear() { try? FileManager.default.removeItem(at: url) }
    }

    public static func cached() -> State {
        guard Grant.load() != nil else { return .signedOut }
        return Cache()?.read().map(State.ready) ?? .unavailable
    }

    public static func load() async -> State {
        guard let grant = Grant.load(), grant.expires > Date() else { return .signedOut }
        do {
            let summary = try await fetch(grant)
            // Signing out while the request was in flight must not restore the summary.
            guard Grant.load()?.token == grant.token else { return cached() }
            try? Cache()?.write(summary)
            return .ready(summary)
        } catch WolfpackError.signedOut {
            Cache()?.clear()
            return .signedOut
        } catch {
            return Cache()?.read().map(State.ready) ?? .unavailable
        }
    }

    static func clear() {
        Grant.clear()
        Cache()?.clear()
    }

    static func fetch(_ grant: Grant) async throws -> Summary {
        #if DEBUG && targetEnvironment(simulator)
        let localProof = grant.server.scheme == "http" && grant.server.host == "127.0.0.1"
        #else
        let localProof = false
        #endif
        guard localProof || grant.server.scheme == "https" else { throw WolfpackError.signedOut }
        var request = URLRequest(url: grant.server.appendingPathComponent("v1/widget"))
        request.timeoutInterval = 12
        request.setValue("Bearer " + grant.token, forHTTPHeaderField: "Authorization")
        let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (bytes, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw WolfpackError.signedOut }
        guard status == 200 else { throw WolfpackError.server(status: status, code: "HTTP \(status)") }
        return try JSONDecoder().decode(Summary.self, from: bytes)
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}

/// Where a widget tap lands. iOS hands these URLs to the containing app, so the scheme stays unregistered.
public enum WidgetLink: Equatable, Sendable {
    case activity
    case chat(pack: String, thread: String, event: String?)

    public var url: URL {
        var parts = URLComponents()
        parts.scheme = "wolfpack-widget"
        switch self {
        case .activity:
            parts.host = "activity"
        case let .chat(pack, thread, event):
            parts.host = "chat"
            parts.queryItems = [.init(name: "pack", value: pack), .init(name: "thread", value: thread)]
                + (event.map { [.init(name: "event", value: $0)] } ?? [])
        }
        return parts.url!
    }

    public init?(_ url: URL) {
        guard url.scheme == "wolfpack-widget", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        func id(_ name: String) -> String? {
            parts.queryItems?.first { $0.name == name }?.value.flatMap { UUID(uuidString: $0) == nil ? nil : $0 }
        }
        switch parts.host {
        case "activity": self = .activity
        case "chat":
            guard let pack = id("pack"), let thread = id("thread") else { return nil }
            self = .chat(pack: pack, thread: thread, event: id("event"))
        default: return nil
        }
    }
}
