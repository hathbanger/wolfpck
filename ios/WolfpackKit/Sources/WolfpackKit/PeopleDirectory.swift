import Foundation

public struct PeopleDirectory: Decodable, Sendable {
    public struct Pack: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
    }

    public struct Membership: Codable, Sendable, Identifiable {
        public let pack: String
        public var context: String
        public var email: String
        public var telegram: String
        public var github: String
        public var x: String?

        public var id: String { pack }

        public init(pack: String, context: String = "", email: String = "", telegram: String = "", github: String = "", x: String? = nil) {
            self.pack = pack
            self.context = context
            self.email = email
            self.telegram = telegram
            self.github = github
            self.x = x
        }
    }

    public struct Fields: Codable, Sendable {
        public var name: String
        public var aliases: [String]
        public var memberships: [Membership]

        public init(name: String = "", aliases: [String] = [], memberships: [Membership] = []) {
            self.name = name
            self.aliases = aliases
            self.memberships = memberships
        }
    }

    public struct Person: Decodable, Sendable, Identifiable {
        public let id: String
        public let version: Int
        public let fields: Fields

        private enum CodingKeys: String, CodingKey { case id, version }

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            id = try container.decode(String.self, forKey: .id)
            version = try container.decode(Int.self, forKey: .version)
            fields = try Fields(from: decoder)
        }
    }

    public struct Suggestion: Decodable, Sendable, Identifiable {
        public let id: String
        public let fields: Fields
        public let source: String
    }

    public let packs: [Pack]
    public let people: [Person]
    public let suggestions: [Suggestion]
}
