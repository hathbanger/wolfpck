import Foundation

public enum PackRunbooks {
    public struct Health: Decodable, Sendable {
        public enum State: String, Decodable, Sendable {
            case ready
            case needsInputs = "needs-inputs"
            case stale
            case retired

            public var needsAttention: Bool { self == .stale || self == .retired }
        }

        public let state: State
        public let proofs: [String]
    }

    public struct Catalog: Decodable, Sendable {
        public let home: String
        public let runbooks: [Card]
        public let skipped: [Skipped]
        public let runs: [String: String]
    }

    public struct Card: Decodable, Identifiable, Sendable {
        public let path: String
        public let title: String
        public let summary: String
        public let declared: Bool
        public let steps: [String]
        public let health: Health

        public var id: String { path }
        public var isShelved: Bool { declared || path.split(separator: "/").dropLast().contains("runbooks") }
    }

    public struct Skipped: Decodable, Identifiable, Sendable {
        public let path: String
        public let reason: String

        public var id: String { path }
    }

    public struct Input: Codable, Hashable, Identifiable, Sendable {
        public enum Kind: String, Codable, CaseIterable, Sendable {
            case text, number, boolean, choice, url, path, version
        }

        public var name: String
        public var type: Kind
        public var description: String
        public var required: Bool
        public var options: [String]?
        public var example: String?
        public var defaultValue: JSONValue?

        public var id: String { name }

        public init(name: String, type: Kind = .text, description: String = "", required: Bool = true) {
            self.name = name
            self.type = type
            self.description = description
            self.required = required
        }

        public var defaultText: String? {
            switch defaultValue {
            case .bool(let value): value ? "true" : "false"
            case .number(let value): Self.numberText(value)
            case .string(let value): value
            default: nil
            }
        }

        private static func numberText(_ value: Double) -> String {
            if let integer = Int64(exactly: value) { return String(integer) }
            return String(value)
        }

        enum CodingKeys: String, CodingKey {
            case name, type, description, required, options, example
            case defaultValue = "default"
        }
    }

    public struct Agent: Decodable, Identifiable, Sendable {
        public let id: String
        public let name: String
    }

    public struct Run: Decodable, Identifiable, Sendable {
        public struct Step: Decodable, Sendable {
            public let label: String
            public let status: String
            public let detail: String
        }

        public let task: String
        public let thread: String
        public let agent: String
        public let state: String
        public let started: Double
        public let revision: String
        public let steps: [Step]

        public var id: String { task }
        public var ongoing: Bool { !["completed", "cancelled", "blocked", "interrupted", "failed"].contains(state) }
        public var finishedSteps: Int { steps.filter { $0.status == "done" }.count }
        public var date: Date { Date(timeIntervalSince1970: started / 1000) }
    }

    public struct Plan: Decodable, Sendable {
        public let path: String
        public let home: String
        public let revision: String
        public let title: String
        public let summary: String
        public let declared: Bool
        public let steps: [String]
        public let inputs: [Input]
        public let health: Health
        public let agents: [Agent]
        public let runs: [Run]
    }
}
