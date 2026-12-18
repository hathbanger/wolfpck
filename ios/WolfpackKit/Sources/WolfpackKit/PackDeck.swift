import Foundation

public struct PackDeck: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable {
        case decide, question, retry, finished

        public init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .decide
        }
    }

    public struct Ref: Decodable, Sendable, Equatable, Hashable {
        public let url: String
        public let label: String
        public let state: String
    }

    public struct Question: Decodable, Sendable, Equatable {
        public struct Choice: Decodable, Sendable, Equatable {
            public let label: String
            public let answer: String
        }
        public let card: String
        public let version: Int
        public let text: String
        public let context: String?
        public let choices: [Choice]?
    }

    public struct Unconfirmed: Decodable, Sendable, Equatable, Hashable {
        public let tool: String
        public let count: Int
    }

    public struct Agent: Decodable, Sendable, Equatable {
        public let id: String
        public let name: String
    }

    public struct Item: Decodable, Identifiable, Sendable, Equatable {
        public let pack: String?
        public let packName: String?
        public let root: String
        public let task: String
        public let thread: String
        public let agent: Agent
        public let state: String
        public let kind: Kind
        public let fromOwner: Bool
        public let canResume: Bool?
        public let ask: String
        public let reason: String
        public let technicalReason: String?
        public let said: String
        public let refs: [Ref]
        public let unconfirmed: [Unconfirmed]?
        public let question: Question?
        public let at: Double

        public var id: String { (pack.map { $0 + "/" } ?? "") + root }
        public var date: Date { Date(timeIntervalSince1970: at / 1000) }
        public var needsOwner: Bool { kind == .decide || kind == .question }
    }

    public struct Cleared: Decodable, Identifiable, Sendable, Equatable {
        public let pack: String?
        public let packName: String?
        public let root: String
        public let agent: String
        public let ask: String
        public let note: String
        public let at: Double
        public let automatic: Bool

        public var id: String { (pack.map { $0 + "/" } ?? "") + root }
        public var date: Date { Date(timeIntervalSince1970: at / 1000) }
    }

    public let items: [Item]
    public let cleared: [Cleared]

    public init(items: [Item] = [], cleared: [Cleared] = []) {
        self.items = items
        self.cleared = cleared
    }

    public var needsOwner: [Item] { items.filter(\.needsOwner) }
    public var finishing: Int { items.filter { $0.kind == .finished }.count }
    public var retrying: Int { items.filter { $0.kind == .retry }.count }
}
