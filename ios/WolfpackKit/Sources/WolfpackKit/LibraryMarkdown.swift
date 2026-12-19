import Foundation

public struct LibraryDocumentRoute: Hashable, Sendable {
    public let path: String
    public let heading: String?

    public init(path: String, heading: String? = nil) {
        self.path = path
        self.heading = heading
    }

    public static func document(from source: String, link: URL) -> Self? {
        guard let route = resolve(from: source, link: link) else { return nil }
        let name = route.path.split(separator: "/").last?.lowercased() ?? ""
        let suffix = (name as NSString).pathExtension
        guard name == "readme" || ["md", "markdown", "mdx", "txt", "rst", "adoc"].contains(suffix) else { return nil }
        return route
    }

    public static func image(from source: String, link: URL) -> String? {
        guard let route = resolve(from: source, link: link) else { return nil }
        let suffix = (route.path as NSString).pathExtension.lowercased()
        return ["png", "jpg", "jpeg", "gif", "webp"].contains(suffix) ? route.path : nil
    }

    public static func webLink(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return false }
        return parts.host?.isEmpty == false && parts.user == nil && parts.password == nil
    }

    private static func resolve(from source: String, link: URL) -> Self? {
        guard link.baseURL == nil,
              let parts = URLComponents(url: link, resolvingAgainstBaseURL: false),
              parts.scheme == nil, parts.host == nil,
              !parts.path.hasPrefix("/"),
              !parts.path.contains("\\"),
              !parts.path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return nil }
        let heading = parts.fragment.flatMap { $0.isEmpty ? nil : $0 }
        if parts.path.isEmpty {
            return heading.map { .init(path: source, heading: $0) }
        }
        var result = source.split(separator: "/").dropLast().map(String.init)
        for part in parts.path.split(separator: "/") where part != "." {
            if part == ".." {
                guard !result.isEmpty else { return nil }
                result.removeLast()
            } else {
                guard !part.hasPrefix(".") else { return nil }
                result.append(String(part))
            }
        }
        guard !result.isEmpty else { return nil }
        return .init(path: result.joined(separator: "/"), heading: heading)
    }
}

public enum LibraryMarkdown {
    public struct Row: Identifiable, Sendable {
        public let id: Int
        public let header: Bool
        public var cells: [AttributedString]
    }

    public struct Block: Identifiable, Sendable {
        public enum Style: Sendable {
            case paragraph
            case heading(level: Int, anchor: String)
            case list(marker: String?, depth: Int)
            case quote
            case code(language: String?)
            case table([Row])
            case divider
            case image(URL)
        }

        public let id: Int
        public var text: AttributedString
        public var style: Style
    }

    public static func plainText(_ source: String) -> [Block] {
        source.isEmpty ? [] : [.init(id: 0, text: AttributedString(source), style: .paragraph)]
    }

    public static func replyPreview(in blocks: [Block]) -> [Block] {
        var remaining = 420
        var preview: [Block] = []
        for block in blocks.prefix(4) {
            switch block.style {
            case .paragraph, .heading, .list, .quote:
                let length = block.text.characters.count
                guard length <= remaining else { return preview }
                remaining -= length
                preview.append(block)
            case .code, .table, .divider, .image:
                return preview
            }
        }
        return preview
    }

    public static func blocks(in source: String, webLinksOnly: Bool = false, ownerPageLinks: Bool = false) -> [Block] {
        guard var parsed = try? AttributedString(markdown: source, options: .init(interpretedSyntax: .full)) else {
            return plainText(source)
        }
        if webLinksOnly {
            let unsafe = parsed.runs.compactMap { run in
                run.link.flatMap { link in
                    LibraryDocumentRoute.webLink(link) || (ownerPageLinks && WolfpackOwnerPage.id(for: link) != nil) ? nil : run.range
                }
            }
            for range in unsafe { parsed[range].link = nil }
        }

        // Foundation supplies a shared presentation identity for all inline runs in one block.
        var leaves: [(id: Int, text: AttributedString, hierarchy: [PresentationIntent.IntentType])] = []
        for run in parsed.runs {
            let hierarchy = run.presentationIntent?.components ?? []
            let id = hierarchy.first?.identity ?? 0
            let slice = AttributedString(parsed[run.range])
            if leaves.last?.id == id {
                leaves[leaves.count - 1].text += slice
            } else {
                leaves.append((id, slice, hierarchy))
            }
        }
        var result: [Block] = []
        var headings: [String: Int] = [:]
        var usedAnchors: Set<String> = []
        var listItems: Set<Int> = []
        var currentTable: (id: Int, rows: [Row])?
        func finishTable() {
            if let table = currentTable {
                result.append(.init(id: table.id, text: AttributedString(), style: .table(table.rows)))
                currentTable = nil
            }
        }
        for leaf in leaves {
            let kinds = leaf.hierarchy.map(\.kind)
            let first = kinds.first ?? .paragraph
            if case .tableCell = first,
               let table = leaf.hierarchy.first(where: { if case .table = $0.kind { return true }; return false }),
               let row = leaf.hierarchy.dropFirst().first {
                if currentTable?.id != table.identity {
                    finishTable()
                    currentTable = (table.identity, [])
                }
                if let last = currentTable?.rows.indices.last, currentTable?.rows[last].id == row.identity {
                    currentTable?.rows[last].cells.append(leaf.text)
                } else {
                    let header: Bool
                    if case .tableHeaderRow = row.kind { header = true } else { header = false }
                    currentTable?.rows.append(.init(id: row.identity, header: header, cells: [leaf.text]))
                }
                continue
            }
            finishTable()
            let style: Block.Style
            switch first {
            case .header(let level):
                let slug = slug(for: String(leaf.text.characters))
                var count = headings[slug, default: 0]
                var anchor = count == 0 ? slug : slug + "-\(count)"
                while !usedAnchors.insert(anchor).inserted {
                    count += 1
                    anchor = slug + "-\(count)"
                }
                headings[slug] = count + 1
                style = .heading(level: level, anchor: anchor)
            case .codeBlock(let language): style = .code(language: language)
            case .thematicBreak: style = .divider
            default:
                if let itemIndex = kinds.firstIndex(where: { if case .listItem = $0 { return true }; return false }),
                   case .listItem(let ordinal) = kinds[itemIndex] {
                    let isFirst = listItems.insert(leaf.hierarchy[itemIndex].identity).inserted
                    let lists = kinds.filter { $0 == .orderedList || $0 == .unorderedList }
                    style = .list(marker: isFirst ? (lists.first == .orderedList ? "\(ordinal)." : "•") : nil, depth: lists.count)
                } else if kinds.contains(.blockQuote) {
                    style = .quote
                } else if let image = leaf.text.imageURL {
                    style = .image(image)
                } else {
                    style = .paragraph
                }
            }
            result.append(.init(id: leaf.id, text: leaf.text, style: style))
        }
        finishTable()
        return result
    }

    private static func slug(for title: String) -> String {
        title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            .filter { $0.isLetter || $0.isNumber || $0 == " " || $0 == "-" || $0 == "_" }
            .replacingOccurrences(of: " ", with: "-")
    }
}
