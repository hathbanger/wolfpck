import Foundation

public struct PackWorkspace: Codable, Equatable, Sendable {
    public enum InstructionMode: String, Codable, CaseIterable, Identifiable, Sendable {
        case none, inline, file
        public var id: String { rawValue }
    }

    public struct Instructions: Equatable, Sendable {
        public var mode: InstructionMode
        public var text: String
        public var file: String

        var commandValue: JSONValue {
            .object([
                "instructionMode": .string(mode.rawValue),
                "instructionText": .string(text),
                "instructionFile": .string(file),
            ])
        }

        public var prepared: Self {
            var value = self
            if value.mode != .inline { value.text = "" }
            if value.mode != .file { value.file = "" }
            else { value.file = value.file.trimmingCharacters(in: .whitespacesAndNewlines) }
            return value
        }
    }

    public var homebase: String
    public var instructionMode: InstructionMode
    public var instructionText: String
    public var instructionFile: String
    public let location: String?
    public let repository: String?

    public var instructions: Instructions {
        get { .init(mode: instructionMode, text: instructionText, file: instructionFile) }
        set {
            instructionMode = newValue.mode
            instructionText = newValue.text
            instructionFile = newValue.file
        }
    }

    private var fields: [String: JSONValue] {
        [
            "homebase": .string(homebase),
            "instructionMode": .string(instructionMode.rawValue),
            "instructionText": .string(instructionText),
            "instructionFile": .string(instructionFile),
        ]
    }

    func previewArguments(pack: String) -> [String: JSONValue] {
        var result = fields
        result["pack"] = .string(pack)
        if instructionMode != .file { result["instructionMode"] = .string("none") }
        return result
    }
}

public struct PackWorkspaceSettings: Codable, Equatable, Sendable {
    public enum Field: String, Codable, Sendable {
        case name, homebase, instructions
    }

    public var name: String
    public var workspace: PackWorkspace

    public init?(snapshot: PackSnapshot) {
        guard let pack = snapshot.raw["pack"], let name = pack["name"]?.string,
              let value = pack["workspace"], let data = try? JSONEncoder().encode(value),
              let workspace = try? JSONDecoder().decode(PackWorkspace.self, from: data) else { return nil }
        self.name = name
        self.workspace = workspace
    }

    private enum CodingKeys: String, CodingKey { case name, workspace }

    public func replacing(_ field: Field, with other: Self) -> Self {
        var value = self
        switch field {
        case .name: value.name = other.name
        case .homebase: value.workspace.homebase = other.workspace.homebase
        case .instructions: value.workspace.instructions = other.workspace.instructions
        }
        return value
    }

    func edits(from baseline: Self) -> [String: JSONValue] {
        func change(_ base: JSONValue, _ value: JSONValue) -> JSONValue {
            .object(["base": base, "value": value])
        }

        var edits: [String: JSONValue] = [:]
        let instructions = workspace.instructions.prepared
        let changedInstructions = instructions != baseline.workspace.instructions.prepared
        let relativeLink = changedInstructions && instructions.mode == .file && !instructions.file.hasPrefix("/")
        if name != baseline.name { edits["name"] = change(.string(baseline.name), .string(name)) }
        if workspace.homebase != baseline.workspace.homebase || relativeLink {
            edits["homebase"] = change(.string(baseline.workspace.homebase), .string(workspace.homebase))
        }
        if changedInstructions {
            edits["instructions"] = change(baseline.workspace.instructions.commandValue, instructions.commandValue)
        }
        return edits
    }
}

public struct PackWorkspaceReceipt: Decodable, Sendable {
    public let settings: PackWorkspaceSettings
    public let conflicts: [PackWorkspaceSettings.Field]
}

public struct PackWorkspacePreview: Decodable, Equatable, Sendable {
    public let homebase: String
    public let file: String
    public let preview: String
}

public struct PackWorkspaceFolder: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public let name: String
        public let path: String
        public let folder: Bool
        public var id: String { path }
    }

    public let path: String
    public let parent: String?
    public let roots: [String]
    public let entries: [Entry]
}
