import Foundation

public struct ExternalConversations: Decodable, Sendable {
    public struct Conversation: Decodable, Identifiable, Hashable, Sendable {
        public let id: String
        public let channel: String
        public let participant: String
        public let pack: String
        public let agent: String
        public let at: Double?
    }

    public struct Message: Decodable, Identifiable, Sendable {
        public enum Direction: String, Decodable, Sendable {
            case incoming
            case outgoing
        }

        public enum Delivery: String, Decodable, Sendable {
            case confirmed, unverified
        }

        public let id: String
        public let direction: Direction
        public let text: String
        public let sender: String?
        public let delivery: Delivery?
        public let position: Int?
        public let at: Double?
    }

    public let pack: String?
    public let conversations: [Conversation]
    public let messages: [Message]
    public let before: Int?
}

public enum ExternalForward {
    public struct Source: Hashable, Sendable {
        public let conversation: String
        public let message: String

        public init(conversation: String, message: String) {
            self.conversation = conversation
            self.message = message
        }
    }

    public struct Quote: Decodable, Sendable {
        public let sender: String
        public let text: String
        public let channel: String
        public let direction: ExternalConversations.Message.Direction
        public let delivery: ExternalConversations.Message.Delivery
    }

    public struct Destination: Decodable, Identifiable, Sendable {
        public enum Kind: String, Decodable, Sendable {
            case chief, agent
        }

        public let id: String
        public let pack: String
        public let thread: String
        public let member: String
        public let name: String
        public let packName: String
        public let kind: Kind
    }

    public struct Options: Decodable, Sendable {
        public let quote: Quote
        public let revision: String
        public let destinations: [Destination]

        public func replacingDestinations(_ destinations: [Destination]) -> Self {
            .init(quote: quote, revision: revision, destinations: destinations)
        }
    }

    public struct Request: Sendable {
        public let source: Source
        public let revision: String
        public let key: UUID
        public let destination: String
        public let instruction: String

        public init(source: Source, revision: String, key: UUID, destination: String, instruction: String) {
            self.source = source
            self.revision = revision
            self.key = key
            self.destination = destination
            self.instruction = instruction
        }
    }

    public struct Receipt: Decodable, Sendable {
        public let pack: String
        public let thread: String
        public let event: String
        public let task: String
    }

    public enum Result: Sendable {
        case sent(Receipt)
        case targetUnavailableUnreserved([Destination])
    }
}
