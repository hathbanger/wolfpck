import Foundation

public struct CommandCenterHome: Decodable, Sendable {
    public struct Target: Codable, Sendable, Equatable {
        public let pack: String
        public let thread: String
        public let event: String?

        public init(pack: String, thread: String, event: String? = nil) {
            self.pack = pack
            self.thread = thread
            self.event = event
        }
    }

    public struct PackCard: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let icon: String?
        public let colorTheme: String?
        public let paused: Bool
        public let running: Int
        public let queued: Int
        public let needsOwner: Int
    }

    public struct Activity: Decodable, Sendable, Identifiable {
        public let id: String
        public let pack: String
        public let packName: String
        public let thread: String
        public let agent: String
        public let avatarKey: String?
        public let title: String
        public let summary: String?
        public let event: String?
        public let state: String?
        public let at: Double

        public var date: Date { Date(timeIntervalSince1970: at / 1000) }
        public var target: Target { Target(pack: pack, thread: thread, event: event) }
        public var scopedID: String { pack + "/" + id }
    }

    public struct RecentChat: Codable, Sendable, Identifiable {
        public let pack: String
        public let packName: String
        public let thread: String
        public let title: String
        public let at: Double?
        public let preview: String?
        public let sender: String?
        public let avatarKey: String?
        public let color: String?
        public let glasses: Bool?
        public let isGroup: Bool?

        /// A noninteractive excerpt; keep link labels, never their destinations.
        public var plainPreview: String? {
            guard let preview else { return nil }
            // Legacy servers can cut the excerpt inside a Markdown link destination.
            let source = preview.replacingOccurrences(of: #"(?i)\[([^\[\]]+)\]\(\s*<?https?://[^\s)>]*\z"#,
                                                      with: "$1", options: .regularExpression)
            let parsed = try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
            let text = parsed.map { String($0.characters) } ?? source
            let compact = text.replacingOccurrences(of: #"(?i)<https?://[^\s<>]+>|https?://[^\s<>]+?(?=[.,;:!?)]*(?:\s|$|[<>]))"#,
                                                     with: "Link", options: .regularExpression)
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return compact.isEmpty ? nil : compact
        }

        public var date: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
        public var id: String { pack + "/" + thread }
        public var target: Target { Target(pack: pack, thread: thread) }
    }

    public struct Outcome: Decodable, Sendable, Identifiable {
        public let id: String
        public let pack: String
        public let packName: String
        public let thread: String
        public let event: String?
        public let name: String
        public let summary: String?
        public let state: String
        public let at: Double

        public var target: Target { Target(pack: pack, thread: thread, event: event) }
    }

    public struct VerifiedOutcome: Decodable, Sendable, Identifiable {
        public let kind: String
        public let sourceID: String
        public let pack: String
        public let packName: String
        public let url: URL
        public let title: String
        public let at: Double
        public let reporter: String

        public var id: String { pack + "/" + kind + "/" + sourceID }
        public var date: Date { Date(timeIntervalSince1970: at / 1000) }

        private enum CodingKeys: String, CodingKey {
            case kind, pack, packName, url, title, at, reporter
            case sourceID = "id"
        }
    }

    public let recentReports: [MobileReport]?
    public let mobileWork: MobileWork?
    public let verifiedOutcomes: [VerifiedOutcome]?
    public let peoplePending: Int?
    public let chief: Target?
    public let deck: PackDeck
    public let packs: [PackCard]
    public let recentChats: [RecentChat]?
    public let work: [Activity]
    public let upcoming: [Activity]
    public let outcomes: [Outcome]
}
