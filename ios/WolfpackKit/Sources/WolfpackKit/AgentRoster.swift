import Foundation

public struct ArchivedAgent: Decodable, Identifiable, Sendable {
    public let profile: Agent
    public let removedAt: Double
    public var id: String { profile.id }

    private enum CodingKeys: String, CodingKey { case removedAt = "removed_at" }

    public init(from decoder: Decoder) throws {
        profile = try Agent(from: decoder)
        removedAt = try decoder.container(keyedBy: CodingKeys.self).decode(Double.self, forKey: .removedAt)
    }
}

public extension PackSnapshot {
    var archivedAgents: [ArchivedAgent] {
        guard let value = raw["removed"], let data = try? JSONEncoder().encode(value) else { return [] }
        return (try? JSONDecoder().decode([ArchivedAgent].self, from: data)) ?? []
    }
}

public struct AgentArchiveImpact: Decodable, Sendable {
    public let token: String
    public let tasks: Int
    public let replies: Int
    public let chatRoutines: Int
    public let watches: Int
    public let packSchedules: Int
    public let monitoring: Bool
}

public enum AgentRosterChange: Sendable {
    case archive(expected: String)
    case restore(removedAt: Double)
}

public struct AgentRosterReceipt: Decodable, Sendable {
    public enum Status: String, Decodable, Sendable { case archived, restored, changed }
    public let status: Status
    public let impact: AgentArchiveImpact?
}
