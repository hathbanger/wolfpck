import Foundation

public struct WolfpackOwnerPage: Decodable, Sendable {
    public let id: String
    public let source: String
    public let result: String
    public let lead: String?
    public let messages: [Exchange]?

    public struct Exchange: Decodable, Sendable {
        public let question: String
        public let answer: String
        public let author: String
    }

    public static func id(for link: URL) -> String? {
        guard link.baseURL == nil, link.relativeString.hasPrefix("#owner-page/") else { return nil }
        let id = String(link.relativeString.dropFirst("#owner-page/".count))
        return isValidID(id) ? id : nil
    }

    static func isValidID(_ id: String) -> Bool {
        id.utf8.count == 48 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}
