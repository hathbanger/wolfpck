import Foundation
import XCTest
@testable import WolfpackKit

final class RepositoryIssuesTests: XCTestCase {
    func testIssueContextKeepsCanonicalAndCrossRepositoryLinksAndRecentEvidence() throws {
        let wire = """
        {
          "number":42,"title":"Retry one delivery","body":"Describe the retry.\\n<!-- wolfpack:abc-123 -->","state":"OPEN",
          "updatedAt":"2026-12-10T12:15:00.180Z","author":{"login":"maintainer"},"milestone":{"title":"Beta","number":2},
          "linkedPulls":[{"number":9,"title":"Test the retry","state":"OPEN","isDraft":true,"repository":{"nameWithOwner":"example/other"}}],
          "labels":{"nodes":[{"name":"help wanted"}]},"assignees":{"nodes":[{"login":"builder"}]},
          "comments":{"totalCount":5,"pageInfo":{"hasNextPage":true,"endCursor":"cursor-1"},
                      "nodes":[{"id":"comment-1","body":"The expected receipt is durable.","createdAt":"2026-12-11T12:15:00Z","author":null}]},
          "archived":false,"locked":false
        }
        """
        let issue = try JSONDecoder().decode(RepositoryIssueDetail.self, from: Data(wire.utf8))
        XCTAssertEqual(issue.comments.next, "cursor-1")
        XCTAssertNotNil(issue.updated)
        let context = try XCTUnwrap(issue.context(in: "example/wolfpack", comments: issue.comments.nodes, total: issue.comments.totalCount))
        XCTAssertEqual(context.url.absoluteString, "https://github.com/example/wolfpack/issues/42")
        XCTAssertEqual(context.title, issue.title)
        XCTAssertEqual(context.sender, "example/wolfpack #42")
        XCTAssertTrue(context.evidence.contains("Draft · https://github.com/example/other/pull/9"))
        XCTAssertTrue(context.evidence.contains("The expected receipt is durable."))
        XCTAssertTrue(context.evidence.contains("Comments (1 of 5)"))
        XCTAssertFalse(context.evidence.contains("<!-- wolfpack:"))
        XCTAssertNil(issue.url(in: "example/.."))
        XCTAssertNil(issue.url(in: "example/a?repo=other"))
    }
}
