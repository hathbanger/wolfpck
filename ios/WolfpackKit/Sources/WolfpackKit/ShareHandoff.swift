import Foundation
import Intents
import Security

public enum ShareHandoff {
    public static let group = "group.dev.wolfpck.app"
    public static let writableRoles = ["admin", "operator", "member"]

    public struct Recipient: Codable, Equatable, Identifiable, Sendable {
        public let pack: String
        public let packName: String
        public let thread: String
        public let member: String
        public let name: String
        public let color: String?
        public let glasses: String?
        public let packIcon: String?
        public let chief: Bool
        public var id: String { pack + "/" + thread }

        public init(pack: String, packName: String, thread: String, member: String, name: String,
                    color: String? = nil, glasses: String? = nil, packIcon: String? = nil, chief: Bool = false) {
            self.pack = pack
            self.packName = packName
            self.thread = thread
            self.member = member
            self.name = name
            self.color = color
            self.glasses = glasses
            self.packIcon = packIcon
            self.chief = chief
        }

        fileprivate func conversationID(device: String) -> String { device + "/" + id }
    }

    public struct Profile: Codable, Equatable, Sendable {
        public let server: URL
        public let device: String
        public var recipients: [Recipient]

        public init(server: URL, device: String, recipients: [Recipient] = []) {
            self.server = server
            self.device = device
            self.recipients = recipients
        }

        public func suggestedRecipient(_ identifier: String?) -> Recipient? {
            recipients.first { $0.conversationID(device: device) == identifier }
        }
    }

    public struct File: Codable, Sendable {
        public let name: String
        public let data: Data
        public init(name: String, data: Data) {
            self.name = name
            self.data = data
        }
    }

    public struct Delivery: Codable, Identifiable, Sendable {
        public let id: UUID
        public let server: URL
        public let device: String
        public let recipient: Recipient
        public let text: String
        public let files: [File]

        public init(id: UUID, profile: Profile, recipient: Recipient, text: String, files: [File]) {
            self.id = id
            self.server = profile.server
            self.device = profile.device
            self.recipient = recipient
            self.text = text
            self.files = files
        }

        var body: [String: JSONValue] {
            ["device": .string(device), "pack": .string(recipient.pack), "thread": .string(recipient.thread),
             "member": .string(recipient.member), "key": .string(id.uuidString), "text": .string(text),
             "files": .array(files.map { .object(["name": .string($0.name), "bytes": .string($0.data.base64EncodedString())]) })]
        }
    }

    public struct Store: Sendable {
        let directory: URL

        public init?(container: URL? = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: ShareHandoff.group)) {
            guard let container else { return nil }
            directory = container.appendingPathComponent("Sharing", isDirectory: true)
        }

        private var profileURL: URL { directory.appendingPathComponent("recipients-v2.json") }
        private var outboxURL: URL { directory.appendingPathComponent("outbox", isDirectory: true) }

        public func profile() -> Profile? { try? decode(Profile.self, at: profileURL) }

        public func saveProfile(_ profile: Profile) throws {
            if self.profile() != profile { try write(profile, at: profileURL) }
        }

        public func enqueue(_ delivery: Delivery, catalog: Profile? = nil) throws {
            guard let profile = profile(), profile.server == delivery.server, profile.device == delivery.device else {
                throw WolfpackError.signedOut
            }
            let catalog = catalog ?? profile
            guard catalog.server == profile.server, catalog.device == profile.device,
                  catalog.recipients.contains(where: { $0.id == delivery.recipient.id && $0.member == delivery.recipient.member }) else {
                throw WolfpackError.signedOut
            }
            let existing = deliveryURLs()
            guard existing.count < 8 || existing.contains(where: { $0.lastPathComponent == delivery.id.uuidString + ".json" }) else {
                throw WolfpackError.server(status: 409, code: "Open Wolfpack to finish the shares already queued.")
            }
            try write(delivery, at: deliveryURL(delivery.id))
            guard self.profile()?.device == delivery.device, self.profile()?.server == delivery.server else {
                remove(delivery.id)
                throw WolfpackError.signedOut
            }
        }

        public func pending(_ profile: Profile) -> [Delivery] {
            deliveryURLs().compactMap { try? decode(Delivery.self, at: $0) }
                .filter { $0.device == profile.device && $0.server == profile.server }
        }

        public func remove(_ id: UUID) { try? FileManager.default.removeItem(at: deliveryURL(id)) }

        public func clear() {
            if let profile = profile() {
                INInteraction.delete(with: "wolfpack-share-" + profile.device, completion: nil)
            }
            try? FileManager.default.removeItem(at: directory)
        }

        private func deliveryURLs() -> [URL] {
            let URLs = (try? FileManager.default.contentsOfDirectory(at: outboxURL, includingPropertiesForKeys: [.creationDateKey],
                                                                     options: [.skipsHiddenFiles])) ?? []
            return URLs.filter { UUID(uuidString: $0.deletingPathExtension().lastPathComponent) != nil && $0.pathExtension == "json" }
                .sorted { creationDate($0) < creationDate($1) }
        }

        private func creationDate(_ url: URL) -> Date {
            (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
        }

        private func deliveryURL(_ id: UUID) -> URL { outboxURL.appendingPathComponent(id.uuidString + ".json") }

        private func decode<T: Decodable>(_ type: T.Type, at url: URL) throws -> T {
            try JSONDecoder().decode(type, from: Data(contentsOf: url))
        }

        private func write<T: Encodable>(_ value: T, at url: URL) throws {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(value).write(to: url, options: [.atomic, .completeFileProtection])
        }
    }

    struct Capability: Codable, Sendable {
        let server: URL
        let device: String
        let token: String
        let expires: Date

        private static var query: [String: Any]? {
            guard let group = Bundle.main.object(forInfoDictionaryKey: "WolfpackShareKeychainGroup") as? String,
                  !group.isEmpty, !group.contains("$(") else { return nil }
            return [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccessGroup as String: group,
                kSecAttrService as String: "dev.wolfpck.app.share",
                kSecAttrAccount as String: "capability-v1",
            ]
        }

        static func store(_ capability: Self) throws {
            guard let query else { throw WolfpackError.signedOut }
            let data = try JSONEncoder().encode(capability)
            let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            if updated == errSecSuccess { return }
            guard updated == errSecItemNotFound else { throw TokenStoreError.keychain(updated) }
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
            #if targetEnvironment(simulator)
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            #endif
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

    public struct Remote: Sendable {
        let capability: Capability

        public init(_ profile: Profile) throws {
            guard let value = Capability.load(), value.device == profile.device, value.server == profile.server,
                  value.expires > Date() else { throw WolfpackError.signedOut }
            capability = value
        }

        public func recipients() async throws -> [Recipient] {
            let value = try await request(method: "GET")
            guard let list = value["recipients"] else { throw WolfpackError.invalidResponse }
            return try JSONDecoder().decode([Recipient].self, from: JSONEncoder().encode(list))
        }

        public func send(_ delivery: Delivery) async throws {
            guard delivery.server == capability.server, delivery.device == capability.device else {
                throw WolfpackError.signedOut
            }
            let value = try await request(method: "POST", body: delivery.body)
            guard let id = value["result"]?.string, UUID(uuidString: id) != nil else { throw WolfpackError.invalidResponse }
        }

        private func request(method: String, body: [String: JSONValue]? = nil) async throws -> JSONValue {
            #if DEBUG && targetEnvironment(simulator)
            let localProof = capability.server.scheme == "http" && capability.server.host == "127.0.0.1"
            #else
            let localProof = false
            #endif
            guard localProof || capability.server.scheme == "https" else { throw WolfpackError.signedOut }
            var request = URLRequest(url: capability.server.appendingPathComponent("v1/share"))
            request.httpMethod = method
            request.timeoutInterval = body == nil ? 7 : 20
            request.setValue("Bearer " + capability.token, forHTTPHeaderField: "Authorization")
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONEncoder().encode(body)
            }
            let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }
            let response: URLResponse
            let bytes: Data
            do { (bytes, response) = try await session.data(for: request) }
            catch {
                try Task.checkCancellation()
                throw WolfpackError.unreachable
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 401 { throw WolfpackError.signedOut }
            let value = try? JSONDecoder().decode(JSONValue.self, from: bytes)
            guard (200..<300).contains(status) else {
                throw WolfpackError.server(status: status, code: value?["error"]?.string ?? "HTTP \(status)")
            }
            guard let value else { throw WolfpackError.invalidResponse }
            return value
        }
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    public static func donate(to recipient: Recipient, device: String, image: Data? = nil) {
        let handle = INPersonHandle(value: recipient.id, type: .unknown)
        let person = INPerson(personHandle: handle, nameComponents: nil, displayName: recipient.name,
                              image: image.map { INImage(imageData: $0) }, contactIdentifier: nil, customIdentifier: recipient.id)
        let intent = INSendMessageIntent(recipients: [person], outgoingMessageType: .outgoingMessageText, content: nil,
                                         speakableGroupName: nil, conversationIdentifier: recipient.conversationID(device: device),
                                         serviceName: nil, sender: nil, attachments: nil)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.groupIdentifier = "wolfpack-share-" + device
        interaction.donate(completion: nil)
    }
}
