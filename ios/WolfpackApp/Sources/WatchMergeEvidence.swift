import SwiftUI
import WolfpackKit
import WolfpackUI

struct WatchMergeEvidence: View {
    let watch: PullRequestWatches.Watch
    let paused: Bool
    let palette: WolfpackPalette

    @State private var showsChecks = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if let merge = watch.merge {
                VStack(alignment: .leading, spacing: 4) {
                    headline("Merge when ready", value: merge.enabled ? (paused ? "Paused" : "On") : "Off")
                    if let target = merge.target ?? watch.base {
                        Text("Target · \(target)").foregroundStyle(palette.quiet)
                    }
                    if let explanation = mergeExplanation(merge) {
                        Text(explanation).foregroundStyle(palette.quiet)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("pr-watch-merge-status")
            }
            if let required = watch.required {
                if watch.merge != nil { Rectangle().fill(palette.line).frame(height: 1) }
                requiredChecks(required)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
    }

    private func mergeExplanation(_ merge: PullRequestWatches.Watch.Merge) -> String? {
        guard merge.enabled && !paused else { return nil }
        if watch.error != nil { return "Waiting for a successful GitHub check" }
        return merge.detail ?? "Checking merge requirements"
    }

    @ViewBuilder private func requiredChecks(_ required: PullRequestWatches.Watch.Requirements) -> some View {
        let progress = "\(required.met) of \(required.total) met"
        if let checks = required.checks, !checks.isEmpty {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { showsChecks.toggle() }
            } label: {
                HStack(spacing: 8) {
                    headline("Required checks", value: progress)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(showsChecks ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint(showsChecks ? "Hide check results" : "Show check results")
            .accessibilityIdentifier("pr-watch-required-checks")
            if showsChecks {
                let ordered = checks.filter { !$0.met } + checks.filter(\.met)
                ForEach(Array(ordered.enumerated()), id: \.offset) { _, check in
                    headline(check.name, value: Self.status(check.state), emphasized: !check.met)
                        .accessibilityElement(children: .combine)
                }
            }
        } else {
            headline("Required checks", value: progress)
        }
    }

    private func headline(_ title: String, value: String, emphasized: Bool = false) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title).fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: 0)
                Text(value).foregroundStyle(emphasized ? palette.accent : palette.quiet)
                    .fixedSize(horizontal: true, vertical: false)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(value).foregroundStyle(emphasized ? palette.accent : palette.quiet)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
        .foregroundStyle(palette.ink)
    }

    static func status(_ value: String) -> String {
        switch value {
        case "SUCCESS": "Passed"
        case "FAILURE": "Failed"
        case "EXPECTED": "Awaiting result"
        case "IN_PROGRESS": "Running"
        case "ACTION_REQUIRED": "Action required"
        case "UNKNOWN": "Unknown"
        default: value.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}
