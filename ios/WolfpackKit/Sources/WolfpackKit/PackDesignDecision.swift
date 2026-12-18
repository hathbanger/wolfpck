import Foundation

public struct PackDesignDecision: Equatable, Sendable {
    public struct Variant: Identifiable, Hashable, Sendable {
        public let id: String
        public let version: String
        public let label: String
        public let title: String

        init?(_ value: JSONValue) {
            guard let id = value["id"]?.string, UUID(uuidString: id) != nil,
                  let version = value["version"]?.string, version.utf8.count == 64,
                  let label = value["label"]?.string, !label.isEmpty,
                  let title = value["alt"]?.string, !title.isEmpty else { return nil }
            self.id = id
            self.version = version
            self.label = label
            self.title = title
        }
    }

    public enum Answer: Equatable, Sendable {
        case variant(String)
        case custom(String)

        var wireValue: (text: String, custom: Bool) {
            switch self {
            case .variant(let id): (id, false)
            case .custom(let text): (text, true)
            }
        }
    }

    public enum State: Equatable, Sendable {
        case pending
        case recorded(Answer)
        case closed
    }

    public let id: String
    public let event: String
    public let thread: String
    public let version: Int
    public let question: String
    public let variants: [Variant]
    public let recommended: String?
    public let reason: String?
    public let state: State

    public init?(card: JSONValue, event: ChatEvent, task: WorkTask, rootCancelled: Bool) {
        guard event.kind == "card", event.hidden != 1, event.task == task.id, event.thread == task.thread,
              card["kind"]?.string == "choice", card["task"]?.string == task.id,
              let id = card["id"]?.string, id == event.body["id"]?.string,
              let version = card["version"]?.number.flatMap({ Int(exactly: $0) }), version > 0,
              let scope = card["scope"], let question = scope["question"]?.string, !question.isEmpty,
              let options = scope["options"]?.array, !options.isEmpty else { return nil }
        let variants = options.compactMap(Variant.init)
        guard variants.count == options.count, Set(variants.map(\.id)).count == variants.count else { return nil }
        let recommended = scope["recommended"]?.string
        self.id = id
        self.event = event.id
        self.thread = event.thread
        self.version = version
        self.question = question
        self.variants = variants
        self.recommended = variants.first { $0.label == recommended }?.id
        self.reason = scope["reason"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        if card["state"]?.string == "submitted",
           card["answer"]?["version"]?.number == Double(version),
           let text = card["answer"]?["answer"]?.string, let custom = card["answer"]?["custom"]?.bool,
           custom || variants.contains(where: { $0.id == text }) {
            state = .recorded(custom ? .custom(text) : .variant(text))
        } else if card["state"]?.string == "pending", task.state == "waiting_for_input", !rootCancelled {
            state = .pending
        } else {
            state = .closed
        }
    }

    public init?(event id: String, in snapshot: PackSnapshot) {
        guard let event = snapshot.events.first(where: { $0.id == id }),
              snapshot.threads.contains(where: { $0.id == event.thread }),
              let task = snapshot.tasks.first(where: { $0.id == event.task }),
              let card = snapshot.cards.first(where: { $0["id"]?.string == event.body["id"]?.string }) else { return nil }
        let cancelled = (snapshot.raw["roots"]?.array ?? []).contains {
            $0["id"]?.string == task.root && ($0["cancelled"]?.number == 1 || $0["cancelled"]?.bool == true)
        }
        self.init(card: card, event: event, task: task, rootCancelled: cancelled)
    }

    public var searchableText: String {
        ([question] + variants.map(\.title)).joined(separator: " · ")
    }

    public func matchesRequest(_ other: Self) -> Bool {
        id == other.id && event == other.event && thread == other.thread && version == other.version
            && variants == other.variants
    }
}
