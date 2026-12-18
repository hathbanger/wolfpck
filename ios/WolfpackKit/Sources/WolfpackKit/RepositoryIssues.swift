import Foundation

public struct IssueRepository: Decodable, Equatable, Sendable {
    public let name: String
    public let repository: String?

    public static func githubURL(repository: String, kind: String, number: Int) -> URL? {
        guard number > 0, number < 1_000_000_000, ["issues", "pull"].contains(kind),
              repository.range(of: #"\A[a-z0-9][a-z0-9-]{0,38}/[a-z0-9._-]{1,100}\z"#, options: [.regularExpression, .caseInsensitive]) != nil,
              let name = repository.split(separator: "/").last, name != ".", name != ".." else { return nil }
        return URL(string: "https://github.com/" + repository + "/" + kind + "/" + String(number))
    }
}

public enum IssueFilter: String, CaseIterable, Sendable {
    case open, closed, all

    public var label: String { rawValue.capitalized }
}

public enum IssueSort: String, CaseIterable, Sendable {
    case updated, oldest, newest, comments

    public var label: String {
        switch self {
        case .updated: "Recently updated"
        case .oldest: "Oldest"
        case .newest: "Newest"
        case .comments: "Most discussed"
        }
    }
}

public struct IssuePage: Decodable, Sendable {
    public let repository: String
    public let enabled: Bool
    public let total: Int
    public let searchLimited: Bool
    public let next: String?
    public let issues: [RepositoryIssue]
}

public struct RepositoryIssue: Decodable, Identifiable, Sendable {
    public struct Actor: Decodable, Sendable {
        public let login: String
    }

    public struct Label: Decodable, Sendable {
        public let name: String
    }

    public struct Milestone: Decodable, Sendable {
        public let title: String
    }

    public struct Nodes<Element: Decodable & Sendable>: Decodable, Sendable {
        public let nodes: [Element]
    }

    public struct Count: Decodable, Sendable {
        public let totalCount: Int
    }

    public struct Pull: Decodable, Identifiable, Sendable {
        public struct Repository: Decodable, Sendable {
            public let nameWithOwner: String
        }

        public let number: Int
        public let title: String
        public let state: String
        public let isDraft: Bool
        public let repository: Repository

        public var id: String { repository.nameWithOwner + "/pull/" + String(number) }
        public var url: URL? { IssueRepository.githubURL(repository: repository.nameWithOwner, kind: "pull", number: number) }
        public var status: String { isDraft && state == "OPEN" ? "Draft" : state.capitalized }
    }

    public let number: Int
    public let state: String
    public let title: String
    public let updatedAt: String
    public let author: Actor?
    public let milestone: Milestone?
    public let linkedPulls: [Pull]?
    public let comments: Count
    public let labels: Nodes<Label>
    public let assignees: Nodes<Actor>

    public var id: Int { number }
    public var isOpen: Bool { state == "OPEN" }
    public var updated: Date? { Self.date(updatedAt) }

    fileprivate static func date(_ value: String) -> Date? {
        (try? Date(value, strategy: .iso8601)) ?? (try? Date(value, strategy: .iso8601.time(includingFractionalSeconds: true)))
    }
}

public struct RepositoryIssueDetail: Decodable, Sendable {
    public struct Comment: Decodable, Identifiable, Sendable {
        public let id: String
        public let body: String
        public let createdAt: String
        public let author: RepositoryIssue.Actor?
        public var date: Date? { RepositoryIssue.date(createdAt) }
    }

    public struct CommentPage: Decodable, Sendable {
        public struct PageInfo: Decodable, Sendable {
            public let hasNextPage: Bool
            public let endCursor: String?
        }

        public let totalCount: Int
        public let pageInfo: PageInfo
        public let nodes: [Comment]

        public var next: String? { pageInfo.hasNextPage ? pageInfo.endCursor : nil }
    }

    public let number: Int
    public let title: String
    public let body: String
    public let state: String
    public let updatedAt: String
    public let author: RepositoryIssue.Actor?
    public let milestone: RepositoryIssue.Milestone?
    public let linkedPulls: [RepositoryIssue.Pull]?
    public let labels: RepositoryIssue.Nodes<RepositoryIssue.Label>
    public let assignees: RepositoryIssue.Nodes<RepositoryIssue.Actor>
    public let comments: CommentPage
    public let archived: Bool
    public let locked: Bool

    public var isOpen: Bool { state == "OPEN" }
    public var updated: Date? { RepositoryIssue.date(updatedAt) }

    public func url(in repository: String) -> URL? {
        IssueRepository.githubURL(repository: repository, kind: "issues", number: number)
    }

    public static func displayBody(_ text: String) -> String {
        text.replacingOccurrences(of: #"\n*<!-- wolfpack:[a-f0-9-]+ -->\s*\z"#, with: "", options: .regularExpression)
    }

    public struct Context: Equatable, Sendable, Codable {
        public let sender: String
        public let title: String
        public let url: URL
        public let evidence: String
        public let commentsIncluded: Int

        var quote: JSONValue {
            .object([
                "sender": .string(sender), "text": .string(title),
                "issue": .object(["url": .string(url.absoluteString), "evidence": .string(evidence)]),
            ])
        }
    }

    /// Keep the structured source compact enough for chat. The canonical link
    /// stays attached when a long issue or discussion exceeds the context budget.
    public func context(in repository: String, comments loaded: [Comment], total: Int) -> Context? {
        guard let url = url(in: repository), !title.isEmpty else { return nil }
        func prefix(_ value: String, utf16 limit: Int) -> String {
            String(decoding: value.utf16.prefix(limit), as: UTF16.self)
        }
        let title = prefix(title, utf16: 500)
        var header = [
            "#\(number) " + title,
            "Repository: " + repository,
            "Status: " + state.capitalized + (archived ? " · Archived" : "") + (locked ? " · Locked" : ""),
            "Updated: " + updatedAt,
        ]
        if let author { header.append("Author: " + author.login) }
        if let milestone { header.append("Milestone: " + milestone.title) }
        if !labels.nodes.isEmpty { header.append("Labels: " + labels.nodes.map(\.name).joined(separator: ", ")) }
        if !assignees.nodes.isEmpty { header.append("Assignees: " + assignees.nodes.map(\.login).joined(separator: ", ")) }
        if let linkedPulls, !linkedPulls.isEmpty {
            header.append("Linked pull requests:")
            for pull in linkedPulls {
                guard let link = pull.url else { continue }
                header.append("- " + pull.status + " · " + link.absoluteString + " · " + pull.title)
            }
        }
        let description = Self.displayBody(body)
        let descriptionExcerpt = prefix(description, utf16: 16_000)
        let metadata = prefix(header.joined(separator: "\n"), utf16: 5700)
        let base = metadata + "\n\nIssue description:\n" + descriptionExcerpt
            + (description.utf16.count > descriptionExcerpt.utf16.count ? "\n[Description excerpt. See the linked issue for the rest.]" : "")
        var selected: [String] = []
        var remaining = 30_000 - base.utf16.count
        for comment in loaded.reversed() {
            let body = Self.displayBody(comment.body)
            let excerpt = prefix(body, utf16: 4500)
            let text = (comment.author?.login ?? "GitHub user") + " · " + comment.createdAt + "\n" + excerpt
                + (body.utf16.count > excerpt.utf16.count ? "\n[Comment excerpt. See the linked issue for the rest.]" : "")
            let length = text.utf16.count + 2
            guard length <= remaining else { break }
            selected.append(text)
            remaining -= length
        }
        let count = max(total, loaded.count)
        let evidence = base + "\n\nComments (\(selected.count) of \(count)):"
            + (selected.count < count ? " Read any remaining context at the linked issue." : "")
            + (selected.isEmpty ? "" : "\n\n" + selected.reversed().joined(separator: "\n\n"))
        return Context(sender: repository + " #" + String(number), title: title, url: url, evidence: evidence,
                       commentsIncluded: selected.count)
    }
}
