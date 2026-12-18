import Foundation
import LocalAuthentication
import Security

public struct SessionTokens: Codable, Equatable, Sendable {
    public var access: String
    public var refresh: String
    public init(access: String, refresh: String) {
        self.access = access
        self.refresh = refresh
    }
}

public protocol TokenStore: Sendable {
    func hasSavedSession() async -> Bool
    func load(reason: String) async throws -> SessionTokens?
    func save(_ tokens: SessionTokens) throws
    func clear()
}

public extension TokenStore {
    func hasSavedSession() async -> Bool { false }
}

public enum TokenStoreError: Error, Equatable, LocalizedError {
    case biometryUnavailable
    case cancelled
    case keychain(OSStatus)

    public var errorDescription: String? {
        switch self {
        case .biometryUnavailable: return "Set up Face ID and a passcode on this iPhone to keep Wolfpack signed in."
        case .cancelled: return "Unlock was cancelled."
        case .keychain(let status): return "The saved sign-in could not be read (Keychain \(status)). Sign in again."
        }
    }
}

/// Keeps the device's tokens in the Keychain, readable only after Face ID (or Touch ID) on this device.
/// Enrolling a new face invalidates the item, so the owner signs in again.
public final class KeychainTokenStore: TokenStore, @unchecked Sendable {
    private let service: String
    private let account = "session"

    public init(service: String = "dev.wolfpck.app.session") {
        self.service = service
    }

    public func hasSavedSession() async -> Bool {
        await Task.detached {
            let context = LAContext()
            context.interactionNotAllowed = true
            var attributes = self.base()
            attributes[kSecReturnAttributes as String] = true
            attributes[kSecUseAuthenticationContext as String] = context
            let status = SecItemCopyMatching(attributes as CFDictionary, nil)
            return status == errSecSuccess || status == errSecInteractionNotAllowed
        }.value
    }

    public func load(reason: String) async throws -> SessionTokens? {
        let context = LAContext()
        context.localizedReason = reason
        var query = base()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecUseAuthenticationContext as String] = context
        let (status, data): (OSStatus, Data?) = await Task.detached {
            var out: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &out)
            return (status, out as? Data)
        }.value
        if status == errSecItemNotFound { return nil }
        if status == errSecUserCanceled || status == errSecAuthFailed { throw TokenStoreError.cancelled }
        guard status == errSecSuccess, let data else { throw TokenStoreError.keychain(status) }
        return try JSONDecoder().decode(SessionTokens.self, from: data)
    }

    public func save(_ tokens: SessionTokens) throws {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, &error) else {
            throw TokenStoreError.biometryUnavailable
        }
        SecItemDelete(base() as CFDictionary)
        var item = base()
        item[kSecValueData as String] = try JSONEncoder().encode(tokens)
        item[kSecAttrAccessControl as String] = access
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw TokenStoreError.keychain(status) }
    }

    public func clear() {
        SecItemDelete(base() as CFDictionary)
    }

    private func base() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }
}

/// For previews, tests and the simulator without enrolled biometrics.
public final class MemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: SessionTokens?
    public init(_ tokens: SessionTokens? = nil) { self.tokens = tokens }
    public func hasSavedSession() async -> Bool { lock.withLock { tokens != nil } }
    public func load(reason: String) async throws -> SessionTokens? { lock.withLock { tokens } }
    public func save(_ tokens: SessionTokens) throws { lock.withLock { self.tokens = tokens } }
    public func clear() { lock.withLock { tokens = nil } }
}
