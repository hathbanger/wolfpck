import Foundation

/// Messages sent by an automated operator session (`wolfpackctl chat`) and the agent's receipts to it.
/// The owner's chat folds consecutive operator-lane messages into one quiet row.
public enum OperatorLane {
    public static let defaultLabel = "Operator"

    public struct Run: Equatable, Sendable {
        public let head: String
        public let label: String
        public let ids: [String]

        public var summary: String { label + " · \(ids.count) " + (ids.count == 1 ? "update" : "updates") }
    }

    public static func label(_ body: JSONValue) -> String? {
        guard body["lane"]?.string == "operator" else { return nil }
        let label = body["operator"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return label.isEmpty ? defaultLabel : label
    }

    /// Maps each operator-lane item to its run of consecutive items with the same label.
    public static func runs<Item>(_ items: [Item], id: (Item) -> String, label: (Item) -> String?) -> [String: Run] {
        var runs: [String: Run] = [:]
        var current: (head: String, label: String, ids: [String])?
        func close() {
            guard let current else { return }
            let run = Run(head: current.head, label: current.label, ids: current.ids)
            for id in current.ids { runs[id] = run }
        }
        for item in items {
            guard let name = label(item) else {
                close()
                current = nil
                continue
            }
            if current?.label != name {
                close()
                current = (id(item), name, [])
            }
            current?.ids.append(id(item))
        }
        close()
        return runs
    }
}

extension ChatEvent {
    public var operatorLane: String? { kind == "text" ? OperatorLane.label(body) : nil }
}
