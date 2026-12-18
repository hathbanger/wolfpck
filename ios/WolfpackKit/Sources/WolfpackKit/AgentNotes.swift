import Foundation

public enum AgentNoteKind: String, Sendable {
    case `private`, working

    public var textLimit: Int { self == .working ? 2400 : 8000 }

    public var exportFilename: String { self == .working ? "Working note" : "Private note" }
}

public struct AgentNote: Decodable, Equatable, Sendable {
    public struct Revision: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let author: String
        public let at: Double
        public let empty: Int
    }

    public let head: String
    public let version: String
    public let text: String
    public let author: String
    public let at: Double
    public let stale: Bool?
    public let history: [Revision]

    public var isCurrent: Bool { head == version }
    public var needsReview: Bool { stale == true }
}
