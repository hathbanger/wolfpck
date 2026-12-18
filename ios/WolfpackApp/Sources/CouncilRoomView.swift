import SwiftUI
import WolfpackKit
import WolfpackUI

struct CouncilRoomView: View {
    private enum Section: String, CaseIterable {
        case overview = "Overview"
        case docket = "Docket"
        case discussion = "Discussion"
    }

    private enum Field: Hashable {
        case sessionTitle
        case proposal
        case question
    }

    let series: PackCouncils.Series
    let sitting: PackCouncils.Sitting
    let snapshot: PackSnapshot
    let members: [WolfpackMember]
    let style: CouncilStyle
    let canWrite: Bool
    let canSubmit: Bool
    let busy: Bool
    @Binding var proposal: String
    @Binding var message: String
    let close: () -> Void
    let select: (String) -> Void
    let openWatchLinks: () -> Void
    let perform: (CouncilAction, @escaping (Bool) -> Void) -> Void

    @FocusState private var focus: Field?
    @State private var section: Section = .overview
    @State private var showSessions = false
    @State private var showNewSession = false
    @State private var newTitle = ""
    @State private var showProposal = false
    @State private var reviewID: String?
    @State private var reportID: String?
    @State private var selectedSeat: String?
    @State private var replyTo: ChatEvent?
    @State private var docketPointID: String?
    @State private var recentRequest: QuestionRequest?

    private struct QuestionRequest {
        let text: String
        let replyTo: String?
        let docketQuote: String?
        let key = UUID().uuidString
    }

    private var review: PackCouncils.Review? {
        sitting.reviews.first { $0.id == reviewID } ?? sitting.latest
    }

    var body: some View {
        VStack(spacing: 0) {
            if let report = sitting.reviews.lazy.flatMap(\.reports).first(where: { $0.id == reportID }) {
                reportReader(report)
            } else {
                if focus == nil { header }
                else { editingHeader }
                ScrollView {
                    VStack(alignment: .leading, spacing: 13) {
                        if showSessions { sessions }
                        if busy { WolfpackLoadingLine("Updating Council", palette: style.palette) }
                        switch section {
                        case .overview: overview
                        case .docket:
                            CouncilDocketView(hearings: review?.hearings ?? [], seats: sitting.seats, style: style,
                                              memberToAsk: canWrite ? memberToAsk : nil,
                                              ask: askAboutPoint)
                                .id(review?.id)
                        case .discussion: discussion
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: 520, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .id(section)
                .scrollDismissesKeyboard(.interactively)
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                style.back("All councils", action: close)
                Spacer()
                Button("Watch links", systemImage: "link", action: openWatchLinks)
                    .labelStyle(.iconOnly)
                    .foregroundStyle(style.palette.accent)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("council-watch-links")
            }
            .disabled(busy)
            style.heading(series.name, size: 23)
            Button {
                showSessions.toggle()
            } label: {
                Label(sitting.caption, systemImage: showSessions ? "chevron.up" : "chevron.down")
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(style.palette.accent)
                    .multilineTextAlignment(.leading)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("council-sessions")
            .disabled(busy)
            HStack(spacing: 6) {
                ForEach(Section.allCases, id: \.self) { item in
                    Button {
                        section = item
                    } label: {
                        Text(item.rawValue)
                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(item == section ? style.palette.surface : .clear, in: RoundedRectangle(cornerRadius: 10))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(item == section ? style.palette.ink : style.palette.quiet)
                    .accessibilityAddTraits(item == section ? .isSelected : [])
                    .accessibilityIdentifier("council-section-" + item.rawValue.lowercased())
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .frame(maxWidth: 520, alignment: .leading)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) { Rectangle().fill(style.palette.line).frame(height: 1) }
    }

    private var editingHeader: some View {
        HStack(spacing: 10) {
            style.heading(series.name)
                .lineLimit(1)
            Spacer(minLength: 0)
            Button("Done") { focus = nil }
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(style.palette.accent)
                .buttonStyle(.plain)
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .accessibilityIdentifier("council-finish-editing")
        }
        .padding(.horizontal, 16)
        .overlay(alignment: .bottom) { Rectangle().fill(style.palette.line).frame(height: 1) }
    }

    private var sessions: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(series.sittings.reversed()) { session in
                Button {
                    if session.id == sitting.id { showSessions = false }
                    else { select(session.id) }
                } label: {
                    HStack {
                        Text(session.caption)
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        Spacer()
                        if session.id == sitting.id { Image(systemName: "checkmark").foregroundStyle(style.palette.accent) }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("council-sitting-" + session.id)
                .disabled(busy)
            }
            if canWrite {
                if showNewSession {
                    style.field("Session title (optional)", text: $newTitle)
                        .focused($focus, equals: .sessionTitle)
                    style.action("Create session", symbol: "plus") {
                        focus = nil
                        perform(.newSession(thread: sitting.id, title: newTitle.trimmingCharacters(in: .whitespacesAndNewlines))) { _ in }
                    }
                    .disabled(!canSubmit || newTitle.utf16.count > 80)
                } else {
                    style.action("New session", symbol: "plus") { showNewSession = true }
                        .disabled(!canSubmit || sitting.seats.count < 2)
                }
            }
        }
        .padding(12)
        .councilSurface(style.palette)
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 14) {
            if sitting.reviews.count > 1 { reviewPicker }
            if let review {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 7) {
                        if review.isWorking { WolfpackLoadingDots(palette: style.palette) }
                        style.heading(review.status)
                        Spacer(minLength: 0)
                        if let round = review.round, let rounds = review.rounds {
                            style.caption("Round \(round) of \(rounds)")
                        }
                    }
                    Text(review.objective)
                        .font(WolfpackType.font(16, relativeTo: .body))
                        .textSelection(.enabled)
                    if review.hearings.contains(where: \.isOpen) {
                        style.action("Open hearing docket", symbol: "list.bullet.rectangle") { section = .docket }
                    }
                }
                .padding(13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .councilSurface(style.palette)
                if !review.reports.isEmpty { reports(review.reports) }
            } else {
                style.heading("Ready for a proposal")
                style.caption("Bring a decision to the Council and get an assessment from each lens.")
            }
            if canWrite && review?.id == sitting.latest?.id { proposalActions }
            bench
            if !sitting.documents.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    style.heading("Submitted evidence")
                    ForEach(sitting.documents) { document in
                        Label(document.name, systemImage: "doc.text")
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                        if let pages = document.pages { style.caption("\(pages) pages") }
                    }
                }
                .padding(13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .councilSurface(style.palette)
            }
        }
    }

    private var reviewPicker: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(Array(sitting.reviews.enumerated()).reversed(), id: \.element.id) { index, item in
                    Button("Review \(index + 1)") { reviewID = item.id }
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(review?.id == item.id ? style.palette.surface : .clear, in: Capsule())
                        .foregroundStyle(review?.id == item.id ? style.palette.ink : style.palette.quiet)
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(review?.id == item.id ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private var proposalActions: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showProposal {
                style.field("Proposal or GitHub issue link", text: $proposal, axis: .vertical)
                    .lineLimit(3...7)
                    .focused($focus, equals: .proposal)
                HStack(spacing: 8) {
                    style.action("Assess proposal", symbol: "arrow.up") {
                        focus = nil
                        let text = proposal.trimmingCharacters(in: .whitespacesAndNewlines)
                        perform(.assess(thread: sitting.id, objective: text)) { accepted in
                            if accepted {
                                if proposal.trimmingCharacters(in: .whitespacesAndNewlines) == text { proposal = "" }
                                reviewID = nil
                                showProposal = false
                            }
                        }
                    }
                    .disabled(!canSubmit || proposal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                              || proposal.utf16.count > 16000 || review?.isWorking == true)
                    Button("Cancel") {
                        focus = nil
                        showProposal = false
                    }
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                        .disabled(busy)
                }
            } else if review?.isWorking != true {
                style.action(review == nil ? "Assess a proposal" : "New proposal", symbol: "text.bubble") { showProposal = true }
                    .disabled(!canSubmit)
                if review?.phase == "assessed", review?.reports.isEmpty == true {
                    style.action("Request report", symbol: "doc.text") {
                        perform(.report(thread: sitting.id)) { _ in }
                    }
                    .disabled(!canSubmit)
                }
            }
        }
    }

    private var bench: some View {
        VStack(alignment: .leading, spacing: 9) {
            style.heading("Council seats")
            ForEach(sitting.seats) { seat in
                CouncilSeatSummary(seat: seat, member: members.first { $0.id == seat.id },
                                   status: review?.progress[seat.id],
                                   assessment: review?.assessments.first { $0.id == seat.id }, style: style)
            }
        }
    }

    private func reports(_ reports: [PackCouncils.Report]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            style.heading(reports.count == 1 ? "Council report" : "Council reports")
            ForEach(reports.reversed()) { report in
                Button {
                    reportID = report.id
                } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "doc.text").foregroundStyle(style.palette.accent)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(reports.count == 1 ? "Read report" : "Read version \(report.version)")
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            if let headline = report.headline { style.caption(headline) }
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right").foregroundStyle(style.palette.quiet)
                    }
                    .padding(12)
                    .frame(minHeight: 44, alignment: .leading)
                    .multilineTextAlignment(.leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .councilSurface(style.palette)
                .accessibilityIdentifier("council-report-" + report.id)
            }
        }
    }

    private func reportReader(_ report: PackCouncils.Report) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            style.back("Back to session") { reportID = nil }
                .padding(.horizontal, 16)
            ScrollView {
                LibraryText(source: report.markdown, palette: style.palette)
                    .padding(17)
                    .frame(maxWidth: 590, alignment: .leading)
                    .frame(maxWidth: .infinity)
                    .textSelection(.enabled)
            }
        }
    }

    private var discussion: some View {
        let events = PackCouncils.discussion(in: snapshot, sitting: sitting)
        return VStack(alignment: .leading, spacing: 12) {
            if canWrite { questionComposer(events: events) }
            if events.isEmpty && review?.posts.isEmpty != false {
                style.caption("Council messages will appear here.")
            }
            if let posts = review?.posts, !posts.isEmpty {
                style.heading("Closing statements")
                ForEach(posts) { post in
                    messageCard(name: name(post.id), text: post.text, author: post.id)
                }
            }
            if !events.isEmpty { style.heading("Recent messages") }
            LazyVStack(alignment: .leading, spacing: 8) {
                ForEach(events.reversed()) { event in
                    VStack(alignment: .leading, spacing: 5) {
                        messageCard(name: event.isOwner ? "You" : name(event.author),
                                    text: event.text ?? "", author: event.author)
                        if canWrite, !event.isOwner,
                           let seat = sitting.seats.first(where: { $0.id == event.author }),
                           sitting.mention(for: seat) != nil {
                            style.action("Reply to " + seat.name, symbol: "arrowshape.turn.up.left") {
                                selectedSeat = seat.id
                                replyTo = event
                                docketPointID = nil
                            }
                            .disabled(busy)
                            .accessibilityIdentifier("council-reply-" + event.id)
                        }
                    }
                }
            }
        }
    }

    private func questionComposer(events: [ChatEvent]) -> some View {
        let eligible = sitting.seats.filter { sitting.mention(for: $0) != nil }
        let seat = eligible.first { $0.id == selectedSeat } ?? eligible.first
        let context = replyTo.flatMap { quoted in events.first { $0.id == quoted.id } }
        let evidence = review?.hearings.lazy.flatMap(\.points).first { $0.id == docketPointID }
        let evidenceKey = evidence.map { [$0.id, $0.detail, $0.answer, $0.status.rawValue, $0.reason].compactMap { $0 }.joined(separator: "\n") }
        return VStack(alignment: .leading, spacing: 8) {
            style.heading("Ask a council member")
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    ForEach(eligible) { item in
                        Button {
                            selectedSeat = item.id
                            if docketPointID == nil { replyTo = nil }
                        } label: {
                            HStack(spacing: 5) {
                                style.face(members.first { $0.id == item.id }, size: 20)
                                Text(item.name).font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                            }
                            .padding(.horizontal, 9)
                            .frame(minHeight: 44)
                            .background(seat?.id == item.id ? style.palette.surface : .clear, in: Capsule())
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(seat?.id == item.id ? .isSelected : [])
                        .accessibilityIdentifier("council-ask-" + item.id)
                        .disabled(busy)
                    }
                }
            }
            .scrollIndicators(.hidden)
            if let contextTitle = evidence.map({ "Docket item \($0.number) · " + $0.title }) ?? context.map({ "Replying to " + name($0.author) }) {
                HStack {
                    style.caption(contextTitle)
                    Spacer()
                    Button("Clear reply", systemImage: "xmark") {
                        replyTo = nil
                        docketPointID = nil
                    }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                        .disabled(busy)
                }
            }
            if let seat, let mention = sitting.mention(for: seat) {
                style.field("Question for " + seat.name, text: $message, axis: .vertical)
                    .lineLimit(2...5)
                    .focused($focus, equals: .question)
                let input = message.trimmingCharacters(in: .whitespacesAndNewlines)
                let text = "@" + mention + " " + input
                style.action("Send question", symbol: "arrow.up") {
                    focus = nil
                    let request = recentRequest.flatMap { previous in
                        previous.text == text && previous.replyTo == context?.id && previous.docketQuote == evidenceKey ? previous : nil
                    } ?? QuestionRequest(text: text, replyTo: context?.id, docketQuote: evidenceKey)
                    recentRequest = request
                    perform(.question(thread: sitting.id, text: text, key: request.key, replyTo: request.replyTo, evidence: evidence)) { accepted in
                        if accepted {
                            if message.trimmingCharacters(in: .whitespacesAndNewlines) == input { message = "" }
                            replyTo = nil
                            docketPointID = nil
                            recentRequest = nil
                        }
                    }
                }
                .disabled(!canSubmit || input.isEmpty || text.utf16.count > 16000)
            } else {
                style.caption("No member has a unique name or lens to address.")
            }
        }
    }

    private func memberToAsk(_ point: PackCouncils.Point) -> PackCouncils.Seat? {
        let eligible = sitting.seats.filter { sitting.mention(for: $0) != nil }
        return eligible.first { $0.id == point.owner } ?? eligible.first { $0.isChair }
    }

    private func askAboutPoint(_ point: PackCouncils.Point) {
        guard let member = memberToAsk(point) else { return }
        selectedSeat = member.id
        replyTo = nil
        docketPointID = point.id
        if message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            message = "What evidence would settle this point?"
        }
        section = .discussion
    }

    private func name(_ agent: String) -> String {
        sitting.seats.first { $0.id == agent }?.name ?? "Council"
    }

    private func messageCard(name: String, text: String, author: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                if author != "owner" { style.face(members.first { $0.id == author }, size: 21) }
                style.caption(name)
            }
            Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                 ?? AttributedString(text))
                .font(WolfpackType.font(15, relativeTo: .body))
                .textSelection(.enabled)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .councilSurface(style.palette)
    }
}

private struct CouncilSeatSummary: View {
    let seat: PackCouncils.Seat
    let member: WolfpackMember?
    let status: String?
    let assessment: PackCouncils.Assessment?
    let style: CouncilStyle

    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                style.face(member)
                VStack(alignment: .leading, spacing: 4) {
                    Text(seat.name).font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    style.caption([seat.isChair ? "Chair" : nil, seat.lens.isEmpty ? nil : seat.lens, assessment?.verdict]
                        .compactMap { $0 }.joined(separator: " · "))
                    if let status { style.caption(status) }
                }
                Spacer(minLength: 0)
                if let assessment, !assessment.findings.isEmpty || !assessment.risks.isEmpty {
                    Button(expanded ? "Hide assessment" : "Read assessment", systemImage: expanded ? "chevron.up" : "chevron.down") {
                        expanded.toggle()
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(style.palette.accent)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
            }
            if expanded, let assessment {
                ForEach(assessment.findings) { finding in
                    Text(finding.claim).font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    if let basis = finding.basis { style.caption(basis) }
                }
                ForEach(Array(assessment.risks.enumerated()), id: \.offset) { _, risk in
                    Label(risk, systemImage: "exclamationmark.circle")
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(style.palette.quiet)
                }
            }
        }
        .padding(11)
        .councilSurface(style.palette)
    }
}
