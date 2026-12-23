import Foundation

/// A reference to an agent in an owner message. It never addresses or assigns work.
/// `start` counts UTF-16 units, matching the host and the desktop app.
public struct AgentMention: Codable, Hashable, Sendable {
    public let member: String
    public let name: String
    public let start: Int

    public init(member: String, name: String, start: Int) {
        self.member = member
        self.name = name
        self.start = start
    }

    public var end: Int { start + name.utf16.count + 1 }

    func moved(by offset: Int) -> Self { .init(member: member, name: name, start: start + offset) }
}

public enum AgentMentions {
    public static let limit = 20

    public struct Query: Equatable, Sendable {
        public let start: Int
        public let end: Int
        public let text: String
    }

    /// Keeps only tags whose exact label is still in the text at the recorded place.
    public static func valid(_ mentions: [AgentMention], in text: String) -> [AgentMention] {
        let units = Array(text.utf16)
        var end = 0
        return mentions.sorted { $0.start < $1.start }.filter { mention in
            guard mention.start >= end, mention.end <= units.count, startsTag(units, at: mention.start),
                  units[mention.start..<mention.end].elementsEqual(("@" + mention.name).utf16),
                  !isWord(text, at: mention.end) else { return false }
            end = mention.end
            return true
        }
    }

    /// Carries tags across one edit. An edit that touches a tag turns it back into plain text.
    public static func moved(_ mentions: [AgentMention], from before: String, to after: String) -> [AgentMention] {
        guard !mentions.isEmpty, before != after else { return valid(mentions, in: after) }
        let (head, tail) = unchanged(before, after)
        let offset = after.utf16.count - before.utf16.count
        let suffix = before.utf16.count - tail
        return valid(mentions.compactMap { mention in
            if mention.end <= head { return mention }
            return mention.start >= suffix ? mention.moved(by: offset) : nil
        }, in: after)
    }

    /// Where the last edit ended, which is where the caret sits after typing.
    public static func editEnd(from before: String, to after: String) -> Int {
        after.utf16.count - unchanged(before, after).tail
    }

    /// The tag being typed at the caret. Email addresses and existing tags do not open one.
    public static func query(in text: String, caret: Int, mentions: [AgentMention]) -> Query? {
        let units = Array(text.utf16)
        guard caret > 0, caret <= units.count, let start = units[..<caret].lastIndex(of: 64),
              startsTag(units, at: start), !mentions.contains(where: { $0.start <= start && start < $0.end })
        else { return nil }
        let query = String(decoding: units[(start + 1)..<caret], as: UTF16.self)
        guard query.count <= 60, !query.contains(where: \.isNewline), query.first?.isWhitespace != true else { return nil }
        return .init(start: start, end: caret, text: query)
    }

    public static func matches(_ name: String, _ query: String) -> Bool {
        (" " + name.lowercased()).contains(" " + query.lowercased())
    }

    public static func insert(member: String, name: String, at range: Query, in text: String,
                              mentions: [AgentMention]) -> (text: String, mentions: [AgentMention]) {
        let units = Array(text.utf16)
        let rest = String(decoding: units[range.end...], as: UTF16.self)
        let label = "@" + name + (rest.first?.isWhitespace == true ? "" : " ")
        let next = String(decoding: units[..<range.start], as: UTF16.self) + label + rest
        let offset = next.utf16.count - units.count
        let kept = mentions.compactMap { mention in
            mention.end <= range.start ? mention : mention.start >= range.end ? mention.moved(by: offset) : nil
        }
        return (next, valid(kept + [.init(member: member, name: name, start: range.start)], in: next))
    }

    public static func trimmed(_ mentions: [AgentMention], in text: String) -> [AgentMention] {
        let lead = text.prefix { $0.isWhitespace }.utf16.count
        return mentions.map { $0.moved(by: -lead) }
    }

    /// Reads the tags saved on an owner message.
    public static func saved(in body: JSONValue, text: String) -> [AgentMention] {
        valid((body["mentions"]?.array ?? []).compactMap { row in
            guard let member = row["member"]?.string, let name = row["name"]?.string,
                  let start = row["start"]?.number.flatMap(Int.init(exactly:)), start >= 0 else { return nil }
            return .init(member: member, name: name, start: start)
        }, in: text)
    }

    static func json(_ mentions: [AgentMention]) -> JSONValue {
        .array(mentions.map {
            .object(["member": .string($0.member), "name": .string($0.name), "start": .number(Double($0.start))])
        })
    }

    private static func unchanged(_ before: String, _ after: String) -> (head: Int, tail: Int) {
        let old = Array(before.utf16), new = Array(after.utf16)
        let shortest = min(old.count, new.count)
        var head = 0
        while head < shortest, old[head] == new[head] { head += 1 }
        var tail = 0
        while tail < shortest - head, old[old.count - 1 - tail] == new[new.count - 1 - tail] { tail += 1 }
        return (head, tail)
    }

    private static func startsTag(_ units: [UInt16], at index: Int) -> Bool {
        guard index > 0 else { return index == 0 }
        guard let scalar = Unicode.Scalar(units[index - 1]) else { return false }
        return scalar.properties.isWhitespace || "([{\"'“‘".unicodeScalars.contains(scalar)
    }

    private static func isWord(_ text: String, at offset: Int) -> Bool {
        let index = text.utf16.index(text.utf16.startIndex, offsetBy: offset)
        guard index < text.endIndex, let scalar = text.unicodeScalars[index...].first else { return false }
        if scalar == "_" { return true }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber: return true
        default: return false
        }
    }
}
