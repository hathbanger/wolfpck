import Foundation
import LocalAuthentication
import CryptoKit

func require(_ value: @autoclosure () throws -> Bool, _ message: String) throws {
    if try !value() { fatalError(message) }
}
func refused(_ operation: () throws -> Void) -> Bool {
    do { try operation(); return false } catch { return true }
}

let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let global = try VaultStore(directory: root.appendingPathComponent("global"), scope: "global")
let packID = UUID().uuidString
let pack = try VaultStore(directory: root.appendingPathComponent(packID), scope: packID)
let key = SymmetricKey(size: .bits256), otherKey = SymmetricKey(size: .bits256)
let envelope = Data(UUID().uuidString.utf8)

var card = Entry(kind: .card)
card.label = "Synthetic travel card"
card.cardholder = "Example Owner"
card.number = "4242 4242 4242 4242"
card.expiry = "10/32"
card.billing = Address(line1: "100 Synthetic Way", country: "US")
card.shipping = Address(line1: "200 Delivery Road", country: "CA")
try require(card.problem == nil, "valid card")
var invalid = card
invalid.number = "123"
try require(invalid.problem != nil, "short card")
invalid = card
invalid.shipping = Address()
try require(invalid.problem != nil, "missing alternate shipping")
var phone = Entry(kind: .phone)
phone.label = "Example phone"
phone.phone = "+1 202 555 0142"
var address = Entry(kind: .address)
address.label = "Home"
address.billing = card.billing
var custom = Entry(kind: .secret)
custom.label = "Example token"
custom.value = "synthetic-vault-value"
try global.save([card, phone, address, custom], envelope: envelope, key: key, revision: 0)
try pack.save([phone], envelope: Data([1]), key: otherKey, revision: 0)
let row = try global.read()!
let entries = try row.entries(key: key, scope: "global")
try require(entries.count == 4 && entries[0].shipping?.line1 == "200 Delivery Road", "card and shipping round trip")
try require(try pack.read()?.entries(key: otherKey, scope: packID).count == 1, "pack isolation")
try require(refused { _ = try row.entries(key: otherKey, scope: "global") }, "wrong key")
try require(refused { _ = try row.entries(key: key, scope: packID) }, "wrong scope")
var corrupted = row.contents
corrupted[0] ^= 1
try require(refused { _ = try Snapshot(revision: 1, envelope: envelope, contents: corrupted).entries(key: key, scope: "global") }, "authenticated encryption")
try require(refused { try global.save([], envelope: envelope, key: key, revision: 0) }, "concurrent first save")
try require(refused { try global.save([invalid], envelope: envelope, key: key, revision: 1) }, "invalid input")
let dbBytes = try Data(contentsOf: root.appendingPathComponent("global/vault.sqlite"))
for value in [card.label, card.number, card.billing.line1, phone.phone, custom.value] {
    try require(dbBytes.range(of: Data(value.utf8)) == nil, "plaintext leaked into SQLite")
}
card.shipping = nil
try global.save([card], envelope: envelope, key: key, revision: 1)
try require(refused { try global.save([phone], envelope: envelope, key: key, revision: 1) }, "stale edit")
let reopened = try VaultStore(directory: root.appendingPathComponent("global"), scope: "global")
let afterEdit = try reopened.read()!.entries(key: key, scope: "global")
try require(afterEdit.count == 1 && afterEdit[0].shipping == nil, "persist deletion and use billing for shipping")
try reopened.save([], envelope: envelope, key: key, revision: 2)
try require(try global.read()!.entries(key: key, scope: "global").isEmpty, "delete last item")

// Exercise the production enclave code with UI explicitly disabled. This must never unlock.
let context = LAContext()
context.interactionNotAllowed = true
try require(refused { _ = try KeyEnvelope.open(nil, scope: "global", context: context) }, "biometric lock")
