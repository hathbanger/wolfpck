import Foundation

public struct ProjectLibrary: Decodable, Sendable {
    public let configured: Bool
    public let cards: [LibraryCard]
}

public struct LibraryCard: Decodable, Identifiable, Sendable {
    public let path: String
    public let title: String
    public let bullets: [String]
    public let state: String
    public var id: String { path }
}

public struct LibraryDocument: Decodable, Sendable {
    public let path: String
    public let text: String
}

public struct LibrarianQuestion: Decodable, Sendable {
    public let text: String
    public let topic: String
    public let keys: [String]
}

public struct LibrarianDesk: Decodable, Sendable {
    public let questions: [LibrarianQuestion]
    public let generating: Bool
    public let cleanup: String?
}

public struct LibraryRecommendations: Decodable, Sendable {
    public struct SavedReview: Decodable, Identifiable, Sendable {
        public let id: String
        public let question: String
    }

    public struct Review: Decodable, Sendable {
        public struct Finding: Decodable, Identifiable, Sendable {
            public let id: Int
            public let title: String
            public let body: String
        }

        public let id: String
        public let question: String?
        public let sources: [LibrarianExchange.Source]?
        public let findings: [Finding]
    }

    public struct Status: Decodable, Sendable {
        public struct Tally: Decodable, Sendable {
            public let planted: Int
            public let sprouted: Int
            public let composted: Int
            public let rounds: Int
        }

        public struct Index: Decodable, Sendable {
            public let state: String
            public let updated: Double
            public let issue: String
            public var isWorking: Bool { state == "queued" || state == "indexing" }
        }

        public struct Item: Decodable, Sendable {
            public let id: Int
            public let task: String?
        }

        public struct Run: Decodable, Identifiable, Sendable {
            public let task: String
            public let thread: String
            public let agent: String
            public let state: String
            public let accessible: Bool
            public let indexState: String
            public var id: String { task }
        }

        public let items: [Item]
        public let runs: [Run]
        public let tally: Tally?
        public let index: Index?
    }

    public let home: String
    public let review: Review?
    public let reviews: [SavedReview]
    public let cleanup: String?
    public let status: Status

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        home = try fields.decode(String.self, forKey: .home)
        review = try fields.decodeIfPresent(Review.self, forKey: .review)
        reviews = try fields.decodeIfPresent([SavedReview].self, forKey: .reviews) ?? []
        cleanup = try fields.decodeIfPresent(String.self, forKey: .cleanup)
        status = try Status(from: decoder)
    }

    private enum CodingKeys: String, CodingKey { case home, review, reviews, cleanup }
}

public struct LibraryGardenPreview: Decodable, Sendable {
    public struct Weed: Decodable, Sendable {
        public let path: String
        public let proof: String
    }

    public struct Pruning: Decodable, Sendable {
        public let name: String
        public let path: String
        public let proof: String
    }

    public struct Tilling: Decodable, Sendable {
        public let doc: String
        public let target: String
        public let proof: String
    }

    public struct Twin: Decodable, Sendable {
        public struct Place: Decodable, Sendable { public let path: String }
        public let places: [Place]
        public let proof: String
    }

    public let weeds: [Weed]
    public let deadExports: [Pruning]
    public let tilling: [Tilling]
    public let twins: [Twin]
}

public struct LibrarianExchange: Decodable, Equatable, Identifiable, Sendable {
    public struct Source: Decodable, Equatable, Identifiable, Sendable {
        public let key: String
        public let title: String
        public let paths: [String]
        public var id: String { key }
    }

    public struct FollowUp: Decodable, Equatable, Sendable {
        public let text: String
        public let kind: String
        public let keys: [String]?
    }

    public let id: String
    public let question: String
    public let answer: String
    public let notes: String?
    public let next: [FollowUp]?
    public let sources: [Source]
    public let pending: Bool

    public init(id: String, pendingQuestion: String) {
        self.id = id
        self.question = pendingQuestion
        self.answer = ""
        self.notes = nil
        self.next = nil
        self.sources = []
        self.pending = true
    }
}
