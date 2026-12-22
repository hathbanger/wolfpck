import Foundation

public struct MobileWork: Decodable, Sendable {
    public struct Decision: Decodable, Sendable, Identifiable {
        public struct Question: Decodable, Hashable, Sendable {
            public let id: String
            public let version: Int
        }
        public let id, pack, packName, agent, task, thread, title, detail, state: String
        public let event, approval: String?
        public let at: Double
        public let epoch: Int?
        public let question: Question?
        public let canStopQuestion: Bool?
        public var target: CommandCenterHome.Target { .init(pack: pack, thread: thread, event: event) }
        public var handoff: WorkshopAttempt? { WorkshopAttempt(decision: self) }
        public var stop: AssignmentStop? {
            guard question == nil, approval == nil, let epoch, ["blocked", "interrupted"].contains(state) else { return nil }
            return .task(epoch: epoch, state: state)
        }
    }

    public struct Finished: Decodable, Sendable, Identifiable {
        public let id, pack, packName, thread, event, agent, title, result: String
        public let at: Double
        public var target: CommandCenterHome.Target { .init(pack: pack, thread: thread, event: event) }

        /// Only promote a single, explicitly linked deliverable. Otherwise its message supplies the context.
        public var artifact: (label: String, url: URL)? {
            guard let text = try? AttributedString(markdown: result, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return nil }
            let links = text.runs.compactMap { run -> (String, URL)? in
                guard let url = run.link, url.scheme?.lowercased() == "https", url.host != nil,
                      url.user == nil, url.password == nil else { return nil }
                let label = String(text[run.range].characters)
                return (label.hasPrefix("https://") || label.count > 70 ? "Open result" : label, url)
            }
            guard let first = links.first, links.allSatisfy({ $0.1 == first.1 }) else { return nil }
            return first
        }
    }
    public let decisions: [Decision]
    public let finished: [Finished]
}

public struct MobileReport: Decodable, Identifiable, Sendable {
    public let id, kind, title, pack, packName, author: String
    public let at: Double
    public let thread: String?
    public let url: URL?
    public let restricted: Bool?
    public struct Execution: Decodable, Sendable {
        public struct Step: Decodable, Sendable {
            public let label, status: String
            public let detail, lead: String?
        }
        public struct Run: Decodable, Sendable {
            public let kind, lead, state: String
            public let lastUpdate: String?
            public let at: Double
        }
        public let summary: String
        public let steps: [Step]
        public let runs: [Run]
    }
    public let execution: Execution?
    public let viewCount: Int?
    public let category: String?
    public var librarySection: String { category ?? (kind == "page" ? "page" : "report") }
}
