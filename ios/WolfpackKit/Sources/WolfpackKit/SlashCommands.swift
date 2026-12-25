import Foundation

/// A skill or extension tool that one conversation can invoke with `/id`.
public struct SlashCommand: Decodable, Equatable, Identifiable, Sendable {
    public struct Member: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
    }

    public let id: String
    public let kind: String
    public let description: String
    public let members: [Member]
    public let everyone: Bool

    /// The second line of a row. Names the members when not everyone in the chat can use it.
    public var detail: String {
        everyone ? description : members.map(\.name).joined(separator: ", ") + " only · " + description
    }
}

public enum SlashCommands {
    private static let nameCharacters = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")

    /// The name being typed, lowercased, or nil when the menu stays closed.
    /// Built-in commands are sent as typed, never completed to something similar.
    public static func query(in draft: String) -> String? {
        guard draft.unicodeScalars.first == "/" else { return nil }
        let name = draft.unicodeScalars.dropFirst()
        guard name.allSatisfy(nameCharacters.contains) else { return nil }
        let query = String(String.UnicodeScalarView(name)).lowercased()
        return query == "note" || query == "goal" ? nil : query
    }

    public static func matches(_ commands: [SlashCommand], query: String) -> [SlashCommand] {
        query.isEmpty ? commands : commands.filter { $0.id.lowercased().contains(query) }
    }

    /// The draft after a command is picked.
    public static func insertion(_ command: SlashCommand) -> String { "/" + command.id + " " }
}
