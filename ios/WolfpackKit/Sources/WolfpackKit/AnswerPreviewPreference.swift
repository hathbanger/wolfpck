import Foundation

/// Whether answers appear in iPhone notifications. While the server may hold a
/// registration, a change waits until the server confirms or removes it.
public struct AnswerPreviewPreference {
    private static let confirmedKey = "wolfpack.answerPreviews"
    private static let pendingKey = "wolfpack.pendingAnswerPreviews"
    private let defaults: UserDefaults
    public private(set) var confirmed: Bool
    public private(set) var pending: Bool?

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        confirmed = defaults.bool(forKey: Self.confirmedKey)
        pending = defaults.object(forKey: Self.pendingKey) as? Bool
    }

    public var requested: Bool { pending ?? confirmed }

    public mutating func request(_ next: Bool, mayBeRegistered: Bool) {
        guard mayBeRegistered else { settle(next); return }
        defaults.set(next, forKey: Self.pendingKey)
        pending = next
    }

    /// Returns false when the choice changed while the upload was in flight.
    public mutating func uploaded(_ sent: Bool) -> Bool {
        guard sent == requested else { return false }
        settle(sent)
        return true
    }

    public mutating func registrationRemoved() { settle(requested) }

    private mutating func settle(_ value: Bool) {
        defaults.set(value, forKey: Self.confirmedKey)
        defaults.removeObject(forKey: Self.pendingKey)
        confirmed = value
        pending = nil
    }
}
