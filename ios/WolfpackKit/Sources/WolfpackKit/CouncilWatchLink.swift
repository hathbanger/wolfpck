import Foundation

public struct CouncilWatchLink: Decodable, Identifiable, Sendable {
    public let id: String
    // Only the creation receipt contains the URL. Listing never recovers the token.
    public let url: URL?
    private let created: Double
    private let expires: Double?

    public var createdAt: Date { Date(timeIntervalSince1970: created / 1000) }
    public var expiresAt: Date? { expires.map { Date(timeIntervalSince1970: $0 / 1000) } }
}
