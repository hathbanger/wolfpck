import SwiftUI
import WolfpackKit
import WolfpackUI

struct WatchObservationEvidence: View {
    typealias Watch = PullRequestWatches.Watch

    enum Section: Hashable { case checks, allChecks, review }

    let watch: Watch
    let observation: Watch.Observation
    let palette: WolfpackPalette
    @Binding var sections: Set<Section>

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            disclosure("CI checks", icon: "checkmark.circle", summary: watch.checkCounts?.summary,
                       section: .checks, id: "pr-watch-all-checks")
            if sections.contains(.checks) { checks }
            Rectangle().fill(palette.line).frame(height: 1)
            disclosure("Review activity", icon: "bubble.left", summary: reviewSummary,
                       section: .review, id: "pr-watch-review-activity")
            if sections.contains(.review) { review }
        }
        .padding(.horizontal, 12)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
    }

    private func disclosure(_ title: String, icon: String, summary: String?, section: Section, id: String) -> some View {
        let expanded = sections.contains(section)
        return Button {
            if expanded { sections.remove(section) }
            else { sections.insert(section) }
        } label: {
            HStack(alignment: .center, spacing: 9) {
                Image(systemName: icon)
                    .frame(width: 17)
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).fontWeight(.semibold).foregroundStyle(palette.ink)
                    if let summary { Text(summary).foregroundStyle(palette.quiet) }
                }
                Spacer(minLength: 4)
                Image(systemName: expanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(expanded ? "Hide details" : "Show details")
        .accessibilityIdentifier(id)
    }

    private var checks: some View {
        let rows = observation.checks ?? []
        let followUp = rows.filter { $0.result == .attention } + rows.filter { $0.result == .pending }
        let ordered = followUp + rows.filter { $0.result == .passed || $0.result == .other }
        let preview = followUp.isEmpty ? ordered.prefix(4) : followUp.prefix(6)
        let shown = sections.contains(.allChecks) ? ordered : Array(preview)
        return VStack(alignment: .leading, spacing: 0) {
            if shown.isEmpty {
                Text(observation.checkCoverage ?? "Check results haven’t been reported.")
                    .padding(.vertical, 6)
            } else if let coverage = observation.checkCoverage,
                      coverage == "Check details incomplete" || coverage == "Head changed or check coverage unknown" {
                Text(coverage).padding(.vertical, 6)
            }
            ForEach(Array(shown.enumerated()), id: \.offset) { _, check in
                if let url = check.url, url.scheme == "https", url.host == "github.com" {
                    Link(destination: url) {
                        checkRow(check, linked: true)
                    }
                    .buttonStyle(.plain)
                } else {
                    checkRow(check, linked: false)
                }
            }
            if ordered.count > shown.count {
                Button("Show all \(ordered.count) checks") { sections.insert(.allChecks) }
                    .fontWeight(.semibold)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("pr-watch-show-all-checks")
            }
        }
        .padding(.bottom, 8)
    }

    private func checkRow(_ check: Watch.Observation.Check, linked: Bool) -> some View {
        let icon = switch check.result {
        case .attention: "exclamationmark.circle"
        case .pending: "clock"
        case .passed: "checkmark"
        case .other: "minus.circle"
        }
        return HStack(spacing: 8) {
            Image(systemName: icon)
                .frame(width: 17)
                .foregroundStyle(check.result == .attention ? palette.accent : palette.quiet)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(check.name).foregroundStyle(palette.ink)
                Text(WatchMergeEvidence.status(check.state))
            }
            Spacer(minLength: 0)
            if linked { Image(systemName: "arrow.up.right").accessibilityHidden(true) }
        }
        .frame(minHeight: linked ? 44 : 36)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var reviewSummary: String? {
        let decision = switch watch.review {
        case "APPROVED": "Approved"
        case "CHANGES_REQUESTED": "Changes requested"
        case "REVIEW_REQUIRED": "Awaiting review"
        default: nil as String?
        }
        let threads = watch.threads.map { "\($0) open \($0 == 1 ? "thread" : "threads")" }
        let comments = watch.comments.map { "\($0) \($0 == 1 ? "comment" : "comments")" }
        let summary = [decision, threads, comments].compactMap { $0 }.joined(separator: " · ")
        return summary.isEmpty ? nil : summary
    }

    private var review: some View {
        let feedback = observation.feedback.filter { $0.url.scheme == "https" && $0.url.host == "github.com" }
        return VStack(alignment: .leading, spacing: 0) {
            if feedback.isEmpty { Text("No review or comment links in this check.").padding(.vertical, 6) }
            ForEach(feedback, id: \.kind) { entry in
                let title = switch entry.kind {
                case "review": "Latest review"
                case "inline": "Latest open-thread reply"
                default: "Latest comment"
                }
                Link(destination: entry.url) {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title).foregroundStyle(palette.ink)
                            let date = (try? Date.ISO8601FormatStyle().parse(entry.at)) ??
                                (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(entry.at))
                            let author = entry.author.isEmpty ? nil : "@" + entry.author
                            let detail = [author, date?.formatted(.relative(presentation: .named))].compactMap { $0 }
                            if !detail.isEmpty { Text(detail.joined(separator: " · ")) }
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right").accessibilityHidden(true)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                    .accessibilityElement(children: .combine)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("pr-watch-feedback-" + entry.kind)
            }
        }
        .padding(.bottom, 8)
    }
}

extension PullRequestWatches.Watch.CheckCounts {
    var summary: String? {
        let parts = [(attention, attention == 1 ? "needs attention" : "need attention"),
                     (pending, "pending"), (passed, "passed"), (other, "other")]
            .filter { $0.0 > 0 }
            .map { "\($0.0) \($0.1)" }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}
