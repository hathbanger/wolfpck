import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackIssuesView: View {
    private struct Query: Equatable {
        let repository: String?
        let state: IssueFilter
        let sort: IssueSort
        let search: String
        let attempt: Int
    }

    let pack: String
    let agents: [IssueRecipient]
    let client: WolfpackClient
    let style: IssueStyle
    let signedOut: () async -> Void
    let draft: (String) -> Binding<String>
    let ask: (IssueRecipient, String, RepositoryIssueDetail.Context) async throws -> Bool

    @State private var remote: IssueRepository?
    @State private var discovered = false
    @State private var sourceError: String?
    @State private var discovery = 0
    @State private var filter: IssueFilter = .open
    @State private var sort: IssueSort = .updated
    @State private var search = ""
    @State private var showOptions = false
    @State private var attempt = 0
    @State private var selected: Int?
    @State private var returnTo: Int?
    @State private var loadedQuery: Query?
    @State private var enabled = true
    @State private var issues: [RepositoryIssue] = []
    @State private var total = 0
    @State private var limited = false
    @State private var next: String?
    @State private var cursors: Set<String> = []
    @State private var loadingMore = false
    @State private var problem: String?
    @FocusState private var searching: Bool

    private var query: Query {
        Query(repository: remote?.repository, state: filter, sort: sort,
              search: search.trimmingCharacters(in: .whitespacesAndNewlines), attempt: attempt)
    }

    var body: some View {
        Group {
            if let repository = remote?.repository, let selected {
                IssueReader(pack: pack, repository: repository, number: selected, agents: agents, client: client,
                            style: style, question: draft("issue/" + repository + "/" + String(selected)),
                            back: { self.selected = nil }, signedOut: signedOut, ask: ask)
                    .id(repository + "/" + String(selected))
            } else {
                list
            }
        }
        .task(id: discovery) { await discover() }
        .task(id: query) { await readFirst(query) }
    }

    private var list: some View {
        VStack(spacing: 0) {
            if let repository = remote?.repository {
                toolbar(repository)
            }
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 13) {
                        if let sourceError {
                            style.notice(sourceError, retry: { discovery += 1 })
                        } else if !discovered {
                            WolfpackLoadingLine("Finding the Pack’s repository", palette: style.palette)
                        } else if remote?.repository == nil {
                            noRepository
                        } else {
                            results
                        }
                    }
                    .padding(14)
                    .frame(maxWidth: 570, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
                .task {
                    guard let returnTo, issues.contains(where: { $0.number == returnTo }) else { return }
                    await Task.yield()
                    reader.scrollTo(returnTo, anchor: .center)
                }
            }
        }
    }

    private func toolbar(_ repository: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                Image(systemName: "tray")
                    .foregroundStyle(style.palette.accent)
                    .accessibilityHidden(true)
                Text(repository)
                    .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if searching {
                    Button("Done") { searching = false }
                        .buttonStyle(.plain)
                        .foregroundStyle(style.palette.accent)
                        .frame(minHeight: 44)
                } else {
                    Button("Refresh issues", systemImage: "arrow.clockwise") {
                        discovery += 1
                        attempt += 1
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(style.palette.accent)
                    .frame(width: 44, height: 44)
                }
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(style.palette.quiet).accessibilityHidden(true)
                TextField("Search or enter an issue number", text: $search)
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .focused($searching)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.search)
                    .onSubmit {
                        if let number = typedNumber { show(number) }
                        else { searching = false }
                    }
                    .accessibilityIdentifier("issues-search")
                if !search.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { search = "" }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .foregroundStyle(style.palette.quiet)
                        .frame(width: 36, height: 44)
                }
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .issueSurface(style.palette)
            if !searching {
                HStack(spacing: 5) {
                    ForEach(IssueFilter.allCases, id: \.self) { state in
                        Button(state.label) { filter = state }
                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(state == filter ? style.palette.accent : style.palette.quiet)
                            .background(state == filter ? style.palette.surface : .clear, in: RoundedRectangle(cornerRadius: 9))
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(state == filter ? .isSelected : [])
                    }
                    Button("Sort issues", systemImage: "arrow.up.arrow.down") { showOptions.toggle() }
                        .labelStyle(.iconOnly)
                        .foregroundStyle(style.palette.quiet)
                        .buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                        .accessibilityValue(sort.label)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(style.palette.canvas)
        .overlay(alignment: .bottom) { Rectangle().fill(style.palette.line).frame(height: 1) }
    }

    private var typedNumber: Int? {
        let value = query.search
        guard let number = Int(value.hasPrefix("#") ? String(value.dropFirst()) : value),
              number > 0, number < 1_000_000_000 else { return nil }
        return number
    }

    @ViewBuilder private var results: some View {
        if showOptions && !searching {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(IssueSort.allCases, id: \.self) { item in
                    Button {
                        sort = item
                        showOptions = false
                    } label: {
                        HStack {
                            Text(item.label)
                            Spacer()
                            if sort == item { Image(systemName: "checkmark") }
                        }
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(sort == item ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
            .issueSurface(style.palette)
        }
        if let number = typedNumber {
            style.action("Open issue #\(number)", icon: "arrow.up.right") { show(number) }
        } else if loadedQuery != query {
            WolfpackLoadingLine(query.search.isEmpty ? "Loading issues" : "Searching GitHub", palette: style.palette)
        } else {
            if let problem { style.notice(problem, retry: { attempt += 1 }) }
            if !enabled {
                style.heading("Issues are disabled for this repository")
            } else if issues.isEmpty, problem == nil {
                style.heading(query.search.isEmpty ? "No " + (filter == .all ? "" : filter.rawValue + " ") + "issues" : "No matching issues")
            } else if !issues.isEmpty {
                style.caption(total.formatted() + (total == 1 ? " issue" : " issues"))
                    .accessibilityIdentifier("issues-total")
                LazyVStack(spacing: 0) {
                    ForEach(issues) { issue in
                        if issue.id != issues.first?.id {
                            Rectangle().fill(style.palette.line).frame(height: 1).padding(.leading, 14)
                        }
                        issueRow(issue)
                    }
                }
                .issueSurface(style.palette)
                if next != nil, !limited || issues.count < 1000 {
                    style.action(loadingMore ? "Loading more" : "Load more issues", icon: "chevron.down") {
                        Task { await more(query) }
                    }
                    .disabled(loadingMore)
                } else if limited {
                    style.caption("GitHub shows the first 1,000 matches. Narrow your search to see more.")
                }
            }
        }
    }

    private var noRepository: some View {
        VStack(alignment: .leading, spacing: 8) {
            style.heading("No GitHub repository connected")
            style.caption("Issues uses the GitHub remote from this Pack’s approved homebase.")
            style.action("Check again", icon: "arrow.clockwise") { discovery += 1 }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .issueSurface(style.palette)
    }

    private func issueRow(_ issue: RepositoryIssue) -> some View {
        Button {
            show(issue.number)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: issue.isOpen ? "circle.dotted" : "checkmark.circle")
                    .foregroundStyle(issue.isOpen ? style.palette.accent : style.palette.quiet)
                    .frame(width: 20, height: 22)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    style.caption("#" + String(issue.number) + " · " + issue.state.capitalized)
                    Text(issue.title)
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .lineLimit(3)
                    let summary = [issue.labels.nodes.prefix(2).map(\.name).joined(separator: ", "),
                                   issue.comments.totalCount > 0 ? "\(issue.comments.totalCount) comments" : "",
                                   issue.linkedPulls?.contains { $0.state == "OPEN" } == true ? "PR open" : "",
                                   issue.assignees.nodes.first?.login ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
                    if !summary.isEmpty { style.caption(summary).lineLimit(2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(style.palette.quiet)
                    .accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading)
            .padding(12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("#\(issue.number) " + issue.title)
        .accessibilityValue(issue.state.capitalized)
        .accessibilityIdentifier("issue-row-" + String(issue.number))
        .id(issue.number)
    }

    private func show(_ number: Int) {
        searching = false
        returnTo = number
        selected = number
    }

    private func discover() async {
        do {
            let found = try await client.issueRepository(pack: pack)
            guard !Task.isCancelled else { return }
            if remote?.repository != found?.repository {
                selected = nil
                returnTo = nil
            }
            remote = found
            sourceError = nil
            discovered = true
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { sourceError = error.localizedDescription }
        }
    }

    private func readFirst(_ request: Query) async {
        guard let repository = request.repository, typedNumber == nil else { return }
        do {
            if !request.search.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
            let result = try await client.repositoryIssues(pack: pack, repository: repository, state: request.state,
                                                           sort: request.sort, search: String(request.search.prefix(180)))
            guard !Task.isCancelled, request == query else { return }
            issues = result.issues
            total = result.total
            enabled = result.enabled
            limited = result.searchLimited
            cursors = []
            next = result.next
            problem = nil
            loadedQuery = request
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            guard !Task.isCancelled, request == query else { return }
            issues = []
            next = nil
            enabled = true
            problem = error.localizedDescription
            loadedQuery = request
        }
    }

    private func more(_ request: Query) async {
        guard let repository = request.repository, let cursor = next, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let result = try await client.repositoryIssues(pack: pack, repository: repository, state: request.state,
                                                           sort: request.sort, search: String(request.search.prefix(180)), cursor: cursor)
            guard request == query else { return }
            var known = Set(issues.map(\.id))
            issues += result.issues.filter { known.insert($0.id).inserted }
            cursors.insert(cursor)
            next = result.next.flatMap { cursors.contains($0) ? nil : $0 }
            total = result.total
            limited = result.searchLimited
            problem = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            if request == query { problem = error.localizedDescription }
        }
    }
}

struct IssueRecipient: Identifiable {
    let member: WolfpackMember
    let thread: String
    var id: String { member.id }
}

@MainActor
struct IssueStyle {
    let palette: WolfpackPalette

    func heading(_ title: String, size: CGFloat = 17) -> some View {
        Text(title)
            .font(WolfpackType.font(size, relativeTo: size > 19 ? .title2 : .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    func caption(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    func action(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(palette.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(palette.line) }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    func notice(_ message: String, retry: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(message, systemImage: "exclamationmark.circle")
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
            action("Retry", icon: "arrow.clockwise", action: retry)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .issueSurface(palette)
    }
}

extension View {
    func issueSurface(_ palette: WolfpackPalette) -> some View {
        background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
            .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}
