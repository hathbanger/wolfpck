import Foundation
import CryptoKit
import Security
import LocalAuthentication
import SQLite3
import Darwin

enum VaultError: LocalizedError {
    case storage, conflict, invalid, biometric, damaged
    var errorDescription: String? {
        switch self {
        case .storage: return "Couldn’t open or save the vault. Check your disk space and file access."
        case .conflict: return "This vault changed in another window. Lock and reopen it before editing."
        case .invalid: return "Check the highlighted entry details before saving."
        case .biometric: return "Set up biometrics in System Settings to unlock this vault."
        case .damaged: return "Couldn’t decrypt this vault. It requires the original Mac and biometric enrollment."
        }
    }
}

enum SecretKind: String, Codable, CaseIterable {
    case card = "Credit card", phone = "Phone number", address = "Address", secret = "Custom secret"
    var icon: String {
        switch self { case .card: return "creditcard"; case .phone: return "phone"
        case .address: return "house"; case .secret: return "key" }
    }
}

struct Address: Codable {
    var recipient = "", line1 = "", line2 = "", city = "", region = "", postal = "", country = ""
    var complete: Bool { !line1.trimmed.isEmpty && !country.trimmed.isEmpty }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct Entry: Codable, Identifiable {
    var id = UUID()
    var kind: SecretKind
    var label = ""
    init(kind: SecretKind) { self.kind = kind }
    var cardholder = "", number = "", expiry = "", phone = "", value = ""
    var billing = Address(), shipping: Address?
    var problem: String? {
        if label.trimmed.isEmpty { return "Give this entry a name." }
        switch kind {
        case .card:
            if cardholder.trimmed.isEmpty { return "Enter the name on the card." }
            let digits = number.filter { $0 != " " && $0 != "-" }
            if !(12...19).contains(digits.count) || !digits.utf8.allSatisfy({ (48...57).contains($0) }) { return "Enter a valid card number." }
            if expiry.range(of: #"^(0[1-9]|1[0-2])/(\d{2}|\d{4})$"#, options: .regularExpression) == nil { return "Enter the expiration as MM/YY." }
            if !billing.complete { return "Enter the billing street address and country." }
            if let shipping, !shipping.complete { return "Enter the shipping street address and country." }
        case .address: if !billing.complete { return "Enter the street address and country." }
        case .phone: if phone.filter({ $0.isNumber }).count < 3 { return "Enter a phone number, including its country or area code." }
        case .secret: if value.isEmpty { return "Enter a secret value." }
        }
        return nil
    }
}

// Only the wrapped Secure Enclave key and an ephemeral public key are persisted.
struct KeyEnvelope: Codable {
    let wrapped: Data
    let peer: Data

    static func open(_ stored: Data?, scope: String, context: LAContext) throws -> (Data, SymmetricKey) {
        guard SecureEnclave.isAvailable else { throw VaultError.biometric }
        let privateKey: SecureEnclave.P256.KeyAgreement.PrivateKey
        let peer: P256.KeyAgreement.PublicKey
        let envelope: Data
        if let stored {
            let encoded = try JSONDecoder().decode(Self.self, from: stored)
            privateKey = try .init(dataRepresentation: encoded.wrapped, authenticationContext: context)
            peer = try .init(x963Representation: encoded.peer)
            envelope = stored
        } else {
            guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                               [.biometryCurrentSet, .privateKeyUsage], nil) else { throw VaultError.biometric }
            privateKey = try .init(accessControl: access, authenticationContext: context)
            peer = P256.KeyAgreement.PrivateKey().publicKey
            envelope = try JSONEncoder().encode(Self(wrapped: privateKey.dataRepresentation, peer: peer.x963Representation))
        }
        let shared = try privateKey.sharedSecretFromKeyAgreement(with: peer)
        return (envelope, shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("wolfpack.vault.v1".utf8),
                                                         sharedInfo: Data(scope.utf8), outputByteCount: 32))
    }
}

struct Snapshot {
    let revision: Int64, envelope: Data, contents: Data
    func entries(key: SymmetricKey, scope: String) throws -> [Entry] {
        do {
            let clear = try AES.GCM.open(AES.GCM.SealedBox(combined: contents), using: key, authenticating: Data(scope.utf8))
            return try JSONDecoder().decode([Entry].self, from: clear)
        } catch { throw VaultError.damaged }
    }
}

final class VaultStore {
    private let db: OpaquePointer
    let scope: String
    init(directory: URL, scope: String) throws {
        self.scope = scope
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // macOS exposes temporary profiles through /var -> /private/var. Resolve
        // the profile parent while keeping NOFOLLOW on the vault and its database.
        guard let parent = realpath(directory.deletingLastPathComponent().path, nil) else { throw VaultError.storage }
        defer { free(parent) }
        let file = String(cString: parent) + "/" + directory.lastPathComponent + "/vault.sqlite"
        var handle: OpaquePointer?
        let status = sqlite3_open_v2(file, &handle,
                                     SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW, nil)
        guard status == SQLITE_OK, let handle else { sqlite3_close(handle); throw VaultError.storage }
        db = handle
        sqlite3_busy_timeout(db, 3000)
        guard sqlite3_exec(db, "CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, envelope BLOB NOT NULL, contents BLOB NOT NULL)", nil,nil,nil) == SQLITE_OK else {
            throw VaultError.storage
        }
    }
    deinit { sqlite3_close(db) }

    private func statement(_ sql: String) throws -> OpaquePointer {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { throw VaultError.storage }
        return stmt
    }

    func read() throws -> Snapshot? {
        let stmt = try statement("SELECT revision,envelope,contents FROM vault WHERE id=1")
        defer { sqlite3_finalize(stmt) }
        switch sqlite3_step(stmt) {
        case SQLITE_DONE: return nil
        case SQLITE_ROW:
            func blob(_ i: Int32) throws -> Data {
                guard let bytes = sqlite3_column_blob(stmt, i) else { throw VaultError.damaged }
                return Data(bytes: bytes, count: Int(sqlite3_column_bytes(stmt, i)))
            }
            return try Snapshot(revision: sqlite3_column_int64(stmt, 0), envelope: blob(1), contents: blob(2))
        default: throw VaultError.storage
        }
    }

    func save(_ entries: [Entry], envelope: Data, key: SymmetricKey, revision: Int64) throws {
        guard entries.allSatisfy({ $0.problem == nil }) else { throw VaultError.invalid }
        let clear = try JSONEncoder().encode(entries)
        guard let ciphertext = try AES.GCM.seal(clear, using: key, authenticating: Data(scope.utf8)).combined else { throw VaultError.storage }
        let stmt = try statement(revision == 0
            ? "INSERT OR IGNORE INTO vault(id,envelope,contents,revision) VALUES(1,?1,?2,1)"
            : "UPDATE vault SET contents=?2, revision=revision+1 WHERE id=1 AND envelope=?1 AND revision=?3")
        defer { sqlite3_finalize(stmt) }
        for (index, data) in [envelope, ciphertext].enumerated() {
            let result = data.withUnsafeBytes { bytes in
                sqlite3_bind_blob64(stmt, Int32(index+1), bytes.baseAddress, UInt64(bytes.count), unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            }
            guard result == SQLITE_OK else { throw VaultError.storage }
        }
        if revision != 0 { sqlite3_bind_int64(stmt, 3, revision) }
        guard sqlite3_step(stmt) == SQLITE_DONE else { throw VaultError.storage }
        guard sqlite3_changes(db) == 1 else { throw VaultError.conflict }
    }
}
