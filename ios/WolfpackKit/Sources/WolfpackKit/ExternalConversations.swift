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

    public struct Message: Decodable, Identifiable, Equatable, Sendable {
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

    public struct Window: Sendable {
        public let messages: [Message]
        public let before: Int?
    }

    /// Fetch across a reconnect gap before publishing the latest page. A
    /// visibility change revalidates the full range the reader has loaded.
    public func updating(_ previous: Window?, recheckHistory: Bool,
                         earlier: (Int) async throws -> ExternalConversations) async throws -> Window {
        guard let previous, !previous.messages.isEmpty else { return Window(messages: messages, before: before) }
        let oldest = previous.before ?? 0
        let target = recheckHistory ? oldest : (previous.messages.last?.number ?? oldest)
        var pages = [messages]
        var cursor = before
        while let next = cursor, next > target {
            try Task.checkCancellation()
            let page = try await earlier(next)
            if let older = page.before, older >= next { throw WolfpackError.invalidResponse }
            pages.append(page.messages)
            cursor = page.before
        }
        let current = pages.reversed().flatMap { $0 }
        guard let cursor else { return Window(messages: current, before: nil) }
        let retained = previous.messages.filter { ($0.number ?? Int.max) < cursor }
        return Window(messages: retained + current,
                      before: previous.before.map { min($0, cursor) })
    }

    public func prepending(to window: Window) -> Window {
        Window(messages: messages + window.messages, before: before)
    }
}

private extension ExternalConversations.Message {
    var number: Int? { id.split(separator: "-").first.flatMap { Int($0) } }
}

/// A pull-to-refresh may finish after a newer stream-triggered read.
@MainActor public final class ExternalConversationRequests {
    private var latest = 0

    public init() {}

    public func load<Value>(_ fetch: @MainActor () async throws -> Value) async throws -> Value? {
        latest &+= 1
        let request = latest
        do {
            let result = try await fetch()
            guard request == latest, !Task.isCancelled else { return nil }
            return result
        } catch {
            guard request == latest, !Task.isCancelled else { return nil }
            throw error
        }
    }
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
