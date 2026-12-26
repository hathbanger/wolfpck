import Foundation

/// Turns the pull requests and issues an agent mentions into short Markdown links.
public enum GitHubReferences {
    private static let repositoryPattern = #"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}"#
    private static let itemPattern =
        "https://github\\.com/(" + repositoryPattern + #")/(?:pull|issues)/([0-9]{1,9})(?!\w)(?:[/?#][^\s<>()\[\]`]*[A-Za-z0-9_/=-])?"#
    // Code, existing links and other URLs match first so nothing inside them is rewritten.
    private static let pattern = try! NSRegularExpression(pattern:
        #"(`[^`]*`|\[[^\]\n]*\]\([^)\s]*\))"# + "|<?" + itemPattern + ">?" +
        #"|(https?://[^\s<>]+)|(?<![\w/#&.-])#([0-9]{1,9})(?![\w-])"#)
    private static let items = try! NSRegularExpression(pattern: itemPattern)

    /// Every repository named by a pull request or issue URL in these texts.
    public static func repositories(in texts: [String]) -> Set<String> {
        Set(texts.flatMap { text in
            let source = text as NSString
            return items.matches(in: text, range: NSRange(location: 0, length: source.length))
                .map { source.substring(with: $0.range(at: 1)).lowercased() }
        })
    }

    /// A bare `#12` links only when exactly one repository is named; it is never guessed.
    public static func markdown(_ text: String, repositories: Set<String>) -> String {
        let source = text as NSString
        var result = text as NSString
        for match in pattern.matches(in: text, range: NSRange(location: 0, length: source.length)).reversed() {
            func group(_ index: Int) -> String? {
                let range = match.range(at: index)
                return range.location == NSNotFound ? nil : source.substring(with: range)
            }
            let link: String
            if let repository = group(2), let number = group(3) {
                let url = source.substring(with: match.range).trimmingCharacters(in: CharacterSet(charactersIn: "<>"))
                let name = repositories.count > 1 ? String(repository.split(separator: "/").last ?? "") : ""
                link = "[\(name)#\(number)](\(url))"
            } else if let number = group(5), repositories.count == 1, let repository = repositories.first,
                      let value = Int(number),
                      let url = IssueRepository.githubURL(repository: repository, kind: "pull", number: value) {
                // GitHub redirects a pull URL to the issue when the number is an issue.
                link = "[#\(number)](\(url.absoluteString))"
            } else {
                continue
            }
            result = result.replacingCharacters(in: match.range, with: link) as NSString
        }
        return result as String
    }
}
