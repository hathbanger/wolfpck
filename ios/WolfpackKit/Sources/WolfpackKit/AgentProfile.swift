import Foundation

public enum AgentProfileField: String, CaseIterable, Identifiable, Codable, Sendable {
    case name, description, ownership, specialties, dayToDay, role
    public var id: String { rawValue }

    public var characterLimit: Int {
        switch self {
        case .name: 60
        case .role: 4000
        default: 360
        }
    }

    public var isRequired: Bool { self == .name || self == .role }

    fileprivate var keyPath: WritableKeyPath<AgentProfileFields, String> {
        switch self {
        case .name: \.name
        case .description: \.description
        case .ownership: \.ownership
        case .specialties: \.specialties
        case .dayToDay: \.dayToDay
        case .role: \.role
        }
    }
}

public struct AgentProfileFields: Decodable, Equatable, Sendable {
    public var name: String
    public var description: String
    public var ownership: String
    public var specialties: String
    public var dayToDay: String
    public var role: String

    public init(agent: Agent) {
        name = agent.name
        description = agent.description ?? ""
        ownership = agent.ownership ?? ""
        specialties = agent.specialties ?? ""
        dayToDay = agent.dayToDay ?? ""
        role = agent.role ?? ""
    }

    public subscript(field: AgentProfileField) -> String {
        get { self[keyPath: field.keyPath] }
        set { self[keyPath: field.keyPath] = newValue }
    }

    public struct Change: Equatable, Sendable {
        public let base: String
        public let value: String
    }

    public func changes(from original: Self) -> [AgentProfileField: Change] {
        Dictionary(uniqueKeysWithValues: AgentProfileField.allCases.compactMap { field in
            let value = self[field].trimmingCharacters(in: .whitespacesAndNewlines)
            let base = original[field]
            return value == base.trimmingCharacters(in: .whitespacesAndNewlines) ? nil : (field, .init(base: base, value: value))
        })
    }
}

public struct AgentProfileReceipt: Decodable, Equatable, Sendable {
    public let profile: AgentProfileFields
    public let conflicts: [AgentProfileField]
}
