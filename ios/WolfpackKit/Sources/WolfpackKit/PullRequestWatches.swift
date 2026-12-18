import Foundation

public struct PullRequestWatches: Decodable, Equatable, Sendable {
    public struct Watch: Decodable, Equatable, Identifiable, Sendable {
        public struct Care: Decodable, Equatable, Sendable {
            public let group: String
            public let summary: String?
        }

        public struct Requirements: Decodable, Equatable, Sendable {
            public struct Check: Decodable, Equatable, Sendable {
                public let name: String
                public let state: String
                public let met: Bool
            }

            public let met: Int
            public let total: Int
            public let checks: [Check]?
        }

        public struct Merge: Decodable, Equatable, Sendable {
            public let enabled: Bool
            public let target: String?
            public let detail: String?
        }

        public struct CheckCounts: Decodable, Equatable, Sendable {
            public let attention: Int
            public let pending: Int
            public let passed: Int
            public let other: Int
        }

        public struct Observation: Decodable, Equatable, Sendable {
            public struct Check: Decodable, Equatable, Sendable {
                public enum Result: String, Decodable, Sendable { case attention, pending, passed, other }

                public let name: String
                public let state: String
                public let result: Result
                public let url: URL?
            }

            public struct Feedback: Decodable, Equatable, Sendable {
                public let kind: String
                public let author: String
                public let at: String
                public let url: URL
            }

            public let checks: [Check]?
            public let checkCoverage: String?
            public let feedback: [Feedback]
        }

        public let id: String
        public let title: String
        public let number: Int
        public let repository: String
        public let url: URL
        public let watcher: String
        public let thread: String
        public let status: String
        public let state: String
        public let checked: Double
        public let next: Double?
        public let pollState: String?
        public let error: String?
        public let base: String?
        public let head: String?
        public let draft: Bool?
        public let ci: String?
        public let review: String?
        public let conflicts: Bool
        public let threads: Int?
        public let comments: Int?
        public let failed: [String]
        public let checkCounts: CheckCounts?
        public let observation: Observation?
        public let care: Care?
        public let required: Requirements?
        public let merge: Merge?
        public let mergeRevision: String?
        public let controlRevision: String?

        public var finished: Bool { state == "MERGED" || state == "CLOSED" }
        public var watching: Bool { status == "watching" && state == "OPEN" }
        public var checksFailed: Bool {
            !failed.isEmpty || ["FAILURE", "ERROR", "ACTION_REQUIRED", "TIMED_OUT", "CANCELLED"].contains(ci)
        }
    }

    public let paused: Bool
    public let watches: [Watch]
}

public struct StartedPullRequestWatch: Decodable, Sendable {
    public let watchId: String
    public let status: String
    public let watcher: String
}
