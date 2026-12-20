import Foundation

public enum ModelProvider: String, Codable, CaseIterable, Identifiable, Sendable {
    case codexAccount = "codex-account"
    case ollama
    case codexLocal = "codex-local"
    case claudeCode = "claude-code"
    case antigravity
    case openAI = "openai"
    case anthropic
    case openRouter = "openrouter"
    case vercelTokenPass = "vercel-token-pass"

    public var id: String { rawValue }
    public var usesProviderKey: Bool {
        switch self {
        case .codexAccount, .ollama, .codexLocal, .claudeCode, .antigravity: false
        case .openAI, .anthropic, .openRouter, .vercelTokenPass: true
        }
    }
}

public struct AgentModelBinding: Codable, Equatable, Sendable {
    public let provider: ModelProvider
    public let model: String
    public let effort: String?

    public init(provider: ModelProvider, model: String, effort: String? = nil) {
        self.provider = provider
        self.model = model
        self.effort = effort
    }

    public init?(_ value: JSONValue?) {
        let binding: JSONValue?
        if let source = value?.string {
            binding = try? JSONDecoder().decode(JSONValue.self, from: Data(source.utf8))
        } else {
            binding = value
        }
        guard let provider = binding?["provider"]?.string.flatMap(ModelProvider.init(rawValue:)),
              let model = binding?["model"]?.string else { return nil }
        self.init(provider: provider, model: model, effort: binding?["effort"]?.string)
    }

    var commandValue: JSONValue {
        var value: [String: JSONValue] = ["provider": .string(provider.rawValue), "model": .string(model)]
        if let effort { value["effort"] = .string(effort) }
        return .object(value)
    }
}

public struct AgentModelCatalog: Decodable, Sendable {
    public struct Option: Decodable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let detail: String?
        public let efforts: [String]?
    }

    public let models: [Option]
    public let issue: String?
}

public enum AgentConversationMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case fast, inspect, execute
    public var id: String { rawValue }
}

public struct AgentModelSettings: Equatable, Sendable {
    public let work: AgentModelBinding
    public let pending: AgentModelBinding?
    public let mode: AgentConversationMode
    public let replyOverride: String?
    public let packDefault: String?
    public let lastReply: AgentModelBinding?
    public let authorized: Set<ModelProvider>

    public init?(snapshot: PackSnapshot, member: String, thread: String) {
        guard let channel = snapshot.raw["threads"]?.array?.first(where: {
            $0["id"]?.string == thread && $0["owner"]?.string == member
        }), let work = AgentModelBinding(channel["binding"]) else { return nil }
        self.work = work
        pending = AgentModelBinding(snapshot.raw["switches"]?.array?.first { $0["thread"]?.string == thread }?["binding"])
        mode = snapshot.raw["conversationModes"]?[member]?.string.flatMap(AgentConversationMode.init(rawValue:)) ?? .fast
        let replyModels = snapshot.raw["conversationModels"]
        replyOverride = replyModels?["conversation-model:" + member]?.string
        packDefault = replyModels?["conversation-model"]?.string
        let last = snapshot.raw["conversationTurns"]?.array?.first {
            $0["member"]?.string == member && $0["thread"]?.string == thread && $0["diagnostics"]?["binding"] != nil
        }?["diagnostics"]
        lastReply = AgentModelBinding(last?["binding"])
        authorized = Set((snapshot.raw["grants"]?.array ?? []).compactMap { row in
            guard row["member"]?.string == member,
                  row["enabled"]?.number == 1 || row["enabled"]?.bool == true else { return nil }
            return row["scope"]?.string.flatMap(ModelProvider.init(rawValue:))
        })
    }
}
