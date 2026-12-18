import SwiftUI
import WolfpackKit
import WolfpackUI

struct IssueReader: View {
    let pack: String
    let repository: String
    let number: Int
    let agents: [IssueRecipient]
    let client: WolfpackClient
    let style: IssueStyle
    @Binding var question: String
    let back: () -> Void
    let signedOut: () async -> Void
    let ask: (IssueRecipient, String, RepositoryIssueDetail.Context) async throws -> Bool

    @State private var issue: RepositoryIssueDetail?
    @State private var comments: [RepositoryIssueDetail.Comment] = []
    @State private var nextComment: String?
    @State private var commentCursors: Set<String> = []
    @State private var commentTotal = 0
    @State private var attempt = 0
    @State private var error: String?
    @State private var commentsError: String?
    @State private var sendingError: String?
    @State private var sending = false
    @State private var sourceChanged = false
    @State private var loadingComments = false
    @State private var showsComposer = false
    @State private var gather = false
    @State private var agentID: String?
    @FocusState private var editing: Bool

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 15) {
                    if let issue {
                        if showsComposer { composer(issue) }
                        else { details(issue) }
                    } else if let error {
                        style.notice(error) { attempt += 1 }
                    } else {
                        WolfpackLoadingLine("Opening issue #\(number)", palette: style.palette)
                    }
                }
                .padding(15)
                .frame(maxWidth: 570, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .id(showsComposer)
            .scrollDismissesKeyboard(.interactively)
        }
        .task(id: attempt) { await load() }
        .task(id: gather) {
            guard gather, let issue else { return }
            // Small discussions fit in one request. Collect extra pages only
            // while the owner is composing and stop at the context budget.
            for _ in 0..<4 {
                guard !Task.isCancelled, nextComment != nil, commentsError == nil,
                      issue.context(in: repository, comments: comments, total: commentTotal)?.commentsIncluded == comments.count else { break }
                await loadMore()
            }
            if !Task.isCancelled { gather = false }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Button(showsComposer ? "Back to issue" : "All issues", systemImage: "chevron.left") {
                if showsComposer {
                    editing = false
                    gather = false
                    showsComposer = false
                    sendingError = nil
                } else {
                    back()
                }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.plain)
            .foregroundStyle(style.palette.accent)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            Text("Issue #\(number)")
                .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
            Spacer(minLength: 0)
            if editing {
                Button("Done") { editing = false }
                    .buttonStyle(.plain)
                    .foregroundStyle(style.palette.accent)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 44)
            } else if !showsComposer && issue != nil && !agents.isEmpty {
                style.action("Ask a wolf", icon: "text.bubble") {
                    showsComposer = true
                    if agents.count == 1 { agentID = agents.first?.id }
                    gather = nextComment != nil
                }
            }
        }
        .padding(.trailing, 12)
        .padding(.vertical, 4)
        .background(style.palette.canvas)
        .overlay(alignment: .bottom) { Rectangle().fill(style.palette.line).frame(height: 1) }
    }

    private func details(_ issue: RepositoryIssueDetail) -> some View {
        VStack(alignment: .leading, spacing: 15) {
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 7) {
                    Label(issue.state.capitalized, systemImage: issue.isOpen ? "circle.dotted" : "checkmark.circle")
                        .foregroundStyle(issue.isOpen ? style.palette.accent : style.palette.quiet)
                    if issue.archived { style.caption("Archived") }
                    if issue.locked { style.caption("Locked") }
                }
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                style.heading(issue.title, size: 23)
                if let author = issue.author { style.caption("Opened by " + author.login) }
                if let updated = issue.updated { style.caption("Updated " + updated.formatted(.dateTime.month(.abbreviated).day().hour().minute())) }
                if !issue.labels.nodes.isEmpty { style.caption("Labels · " + issue.labels.nodes.map(\.name).joined(separator: ", ")) }
                if !issue.assignees.nodes.isEmpty { style.caption("Assigned · " + issue.assignees.nodes.map(\.login).joined(separator: ", ")) }
                if let milestone = issue.milestone { style.caption("Milestone · " + milestone.title) }
                if let url = issue.url(in: repository) {
                    link("Open on GitHub", to: url, icon: "arrow.up.right")
                }
            }
            .padding(13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .issueSurface(style.palette)

            let description = RepositoryIssueDetail.displayBody(issue.body)
            if !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                style.heading("Description")
                LibraryText(source: description, palette: style.palette, baseURL: issue.url(in: repository))
                    .textSelection(.enabled)
            }
            if let pulls = issue.linkedPulls, !pulls.isEmpty {
                style.heading("Linked pull requests")
                ForEach(pulls) { pull in
                    if let url = pull.url {
                        link("PR #\(pull.number) · " + pull.title + " · " + pull.status, to: url, icon: "arrow.up.right")
                    }
                }
            }
            if commentTotal > 0 {
                style.heading("Discussion · \(commentTotal)")
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(comments) { comment in
                        VStack(alignment: .leading, spacing: 7) {
                            let name = comment.author?.login ?? "GitHub user"
                            style.caption(name + (comment.date.map { " · " + $0.formatted(.dateTime.month(.abbreviated).day()) } ?? ""))
                            LibraryText(source: RepositoryIssueDetail.displayBody(comment.body), palette: style.palette,
                                        baseURL: issue.url(in: repository))
                                .textSelection(.enabled)
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .issueSurface(style.palette)
                    }
                }
                if let commentsError {
                    style.notice(commentsError) { if sourceChanged { attempt += 1 } else { Task { await loadMore() } } }
                } else if nextComment != nil {
                    style.action(loadingComments ? "Loading discussion" : "Load more comments", icon: "chevron.down") {
                        Task { await loadMore() }
                    }
                    .disabled(loadingComments)
                }
            }
        }
    }

    private func composer(_ issue: RepositoryIssueDetail) -> some View {
        let context = issue.context(in: repository, comments: comments, total: commentTotal)
        let agent = agents.first { $0.id == agentID }
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 13) {
            VStack(alignment: .leading, spacing: 6) {
                style.caption(repository + " #" + String(issue.number))
                style.heading(issue.title)
                if gather {
                    WolfpackLoadingLine("Reading issue discussion", palette: style.palette)
                    style.action("Use loaded context", icon: "checkmark") { gather = false }
                } else if let context {
                    style.caption("Issue details attached" + (commentTotal > 0
                        ? " · \(context.commentsIncluded) of \(commentTotal) comments" : ""))
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .issueSurface(style.palette)

            if let commentsError {
                style.notice(commentsError) {
                    if sourceChanged { attempt += 1 }
                    else { gather = true; self.commentsError = nil }
                }
            }
            style.heading("Choose a wolf")
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    ForEach(agents) { item in
                        Button {
                            agentID = item.id
                            sendingError = nil
                        } label: {
                            HStack(spacing: 6) {
                                WolfpackFace(color: item.member.color, glasses: item.member.glasses)
                                    .frame(width: 23, height: 23)
                                    .accessibilityHidden(true)
                                Text(item.member.name)
                                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            }
                            .padding(.horizontal, 9)
                            .frame(minHeight: 44)
                            .background(agentID == item.id ? style.palette.surface : .clear, in: Capsule())
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(agentID == item.id ? style.palette.accent : style.palette.quiet)
                        .accessibilityAddTraits(agentID == item.id ? .isSelected : [])
                        .accessibilityIdentifier("issue-agent-" + item.id)
                    }
                }
            }
            .scrollIndicators(.hidden)
            TextField("What should they look at?", text: $question, axis: .vertical)
                .font(WolfpackType.font(16, relativeTo: .body))
                .lineLimit(2...5)
                .focused($editing)
                .padding(11)
                .issueSurface(style.palette)
                .accessibilityIdentifier("issue-question")
            style.action(agent.map { "Send to " + $0.member.name } ?? "Send question", icon: "arrow.up") {
                guard let agent, let context else { return }
                sending = true
                sendingError = nil
                Task {
                    defer { sending = false }
                    do {
                        if try await ask(agent, text, context) {
                            if question.trimmingCharacters(in: .whitespacesAndNewlines) == text { question = "" }
                        } else {
                            sendingError = "This wolf’s chat is unavailable. Choose a different wolf."
                        }
                    } catch {
                        sendingError = error.localizedDescription
                    }
                }
            }
            .disabled(sending || agent == nil || text.isEmpty || text.utf16.count > 16_000 || gather || context == nil || sourceChanged)
            .accessibilityIdentifier("issue-send")
            if let sendingError { style.caption(sendingError) }
        }
    }

    private func link(_ title: String, to url: URL, icon: String) -> some View {
        Link(destination: url) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(minHeight: 44, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .foregroundStyle(style.palette.accent)
        .buttonStyle(.plain)
    }

    private func load() async {
        do {
            let value = try await client.repositoryIssue(pack: pack, repository: repository, number: number)
            guard !Task.isCancelled else { return }
            guard value.number == number else { throw WolfpackError.invalidResponse }
            issue = value
            comments = value.comments.nodes
            commentTotal = value.comments.totalCount
            nextComment = value.comments.next
            commentCursors = []
            error = nil
            commentsError = nil
            sourceChanged = false
            if showsComposer { gather = nextComment != nil }
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            guard !Task.isCancelled else { return }
            if issue == nil { self.error = error.localizedDescription }
            else { commentsError = error.localizedDescription }
        }
    }

    private func loadMore() async {
        guard let issue, let cursor = nextComment, !loadingComments else { return }
        loadingComments = true
        defer { loadingComments = false }
        do {
            let value = try await client.repositoryIssue(pack: pack, repository: repository, number: number, cursor: cursor)
            guard !Task.isCancelled else { return }
            guard value.number == number else { throw WolfpackError.invalidResponse }
            guard value.updatedAt == issue.updatedAt else {
                sourceChanged = true
                commentsError = "The issue changed while loading its discussion. Refresh to attach the latest record."
                return
            }
            var known = Set(comments.map(\.id))
            comments += value.comments.nodes.filter { known.insert($0.id).inserted }
            commentTotal = value.comments.totalCount
            commentCursors.insert(cursor)
            nextComment = value.comments.next.flatMap { commentCursors.contains($0) ? nil : $0 }
            commentsError = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { commentsError = error.localizedDescription }
        }
    }
}
