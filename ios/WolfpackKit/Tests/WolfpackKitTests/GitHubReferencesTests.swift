import XCTest
@testable import WolfpackKit

final class GitHubReferencesTests: XCTestCase {
    private func link(_ text: String, _ others: [String] = []) -> String {
        GitHubReferences.markdown(text, repositories: GitHubReferences.repositories(in: [text] + others))
    }

    func testShortensURLsAndLinksBareNumbersInTheSameRepository() {
        XCTAssertEqual(
            link("Merge https://github.com/Acme/app/pull/14863? Then #15487."),
            "Merge [#14863](https://github.com/Acme/app/pull/14863)? Then [#15487](https://github.com/acme/app/pull/15487).")
        XCTAssertEqual(
            link("(#2) is ready", ["https://github.com/acme/app/issues/1"]),
            "([#2](https://github.com/acme/app/pull/2)) is ready")
        XCTAssertEqual(
            link("<https://github.com/acme/app/pull/3/files>."),
            "[#3](https://github.com/acme/app/pull/3/files).")
    }

    func testNeverGuessesARepository() {
        XCTAssertEqual(link("Merge #12"), "Merge #12")
        let two = ["https://github.com/acme/app/pull/1", "https://github.com/acme/web/pull/1"]
        XCTAssertEqual(link("Merge #12", two), "Merge #12")
        XCTAssertEqual(link(two[1], two), "[web#1](https://github.com/acme/web/pull/1)")
    }

    func testLeavesCodeExistingLinksAndOtherURLsAlone() {
        let other = ["https://github.com/acme/app/pull/1"]
        for text in ["`#12`", "[PR #12](https://example.com/a)", "https://example.com/page#12",
                     "other/repo#12", "#12abc"] {
            XCTAssertEqual(link(text, other), text)
        }
    }
}
