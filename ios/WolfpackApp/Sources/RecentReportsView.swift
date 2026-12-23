import SwiftUI
import WolfpackKit
import WolfpackUI

struct RecentReportsView: View {
    let reports: [MobileReport]
    let client: WolfpackClient
    let palette: WolfpackPalette
    @State private var reader: MobileReport?
    @State private var plan: MobileReport?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            shelf("Pages", systemImage: "doc.on.doc", category: "page")
            shelf("Reports", systemImage: "chart.bar.doc.horizontal", category: "report")
            shelf("Plans", systemImage: "checklist", category: "plan")
        }
        .sheet(item: $plan) { report in
            if let execution = report.execution {
                let showRunFirst = execution.runs.contains { $0.lastUpdate != nil } && execution.steps.allSatisfy { $0.status == "unreported" }
                NavigationStack {
                    List {
                        Section {
                            Text(report.title).font(.headline)
                            Text(showRunFirst ? "No individual step results were recorded." : execution.summary)
                            if let url = report.url {
                                Link(destination: url) { Label("Open Wolfplan", systemImage: "arrow.up.right.square") }
                            }
                        }
                        if showRunFirst { runHistory(execution.runs) }
                        Section("Steps") {
                            ForEach(execution.steps.indices, id: \.self) { i in
                                let step = execution.steps[i]
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("\(i + 1). " + step.label)
                                    Text(step.status == "unreported" ? "No result recorded" : step.status.capitalized)
                                        .font(.caption.weight(.semibold))
                                    if let detail = step.detail {
                                        Text([step.lead, detail].compactMap { $0 }.joined(separator: " · ")).font(.subheadline)
                                    }
                                }
                            }
                        }
                        if !showRunFirst { runHistory(execution.runs) }
                    }
                    .navigationTitle("Plan execution").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { plan = nil } } }
                }.tint(palette.accent)
            }
        }
        .sheet(item: $reader) { report in
            NavigationStack {
                WorkReportReader(report: report, client: client, palette: palette)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { reader = nil } } }
            }.tint(palette.accent)
        }
    }

    @ViewBuilder private func runHistory(_ runs: [MobileReport.Execution.Run]) -> some View {
        if !runs.isEmpty {
            Section("Recent assignments") {
                ForEach(runs.indices, id: \.self) { i in
                    let run = runs[i]
                    VStack(alignment: .leading) {
                        Text((run.kind == "start" ? "Plan review" : "Code changes") + " · " + run.state.replacingOccurrences(of: "_", with: " ").capitalized)
                        Text(run.lead + " · " + WolfpackDate.label(Date(timeIntervalSince1970: run.at / 1000)))
                            .font(.caption).foregroundStyle(.secondary)
                        if let update = run.lastUpdate {
                            WolfpackMarkdown(blocks: LibraryMarkdown.blocks(in: update, webLinksOnly: true),
                                             palette: palette, chat: true)
                                .padding(.top, 4)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func shelf(_ title: String, systemImage: String, category: String) -> some View {
        let items = reports.filter { $0.librarySection == category }
        if items.isEmpty {
            HStack {
                WorkSectionHeading(title, systemImage: systemImage, palette: palette)
                Spacer()
                Text("None yet").font(.caption).foregroundStyle(palette.quiet)
            }
        } else {
            WorkShelf(title: title, systemImage: systemImage, rows: items, id: \.scopedID, palette: palette) { report, _ in
                if let url = report.url {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(alignment: .top, spacing: 4) {
                            if report.execution != nil {
                                Button { plan = report } label: { label(report) }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("open-plan-" + report.id)
                            } else {
                                Link(destination: url) { label(report) }
                            }
                            Menu {
                                ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up") }
                                Button("Copy link", systemImage: "link") { UIPasteboard.general.url = url }
                            } label: {
                                Image(systemName: "ellipsis").frame(width: 44, height: 44)
                            }.accessibilityLabel("Options for " + report.title)
                        }
                        if let execution = report.execution {
                            Button { plan = report } label: {
                                Label(execution.summary, systemImage: "checklist")
                                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                            }
                            .accessibilityLabel("Plan execution: " + execution.summary)
                        }
                    }
                    .contextMenu { ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up") } }
                } else {
                    Button { reader = report } label: { label(report) }
                        .buttonStyle(.plain)
                }
            }
        }
    }

    private func label(_ report: MobileReport) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(report.title).lineLimit(3).font(.headline).foregroundStyle(palette.ink)
            Text(report.author + " · " + report.packName).font(.subheadline).foregroundStyle(palette.quiet)
            HStack {
                Text(WolfpackDate.label(Date(timeIntervalSince1970: report.at / 1000), .day))
                if let views = report.viewCount {
                    Text(views.formatted() + (views == 1 ? " view" : " views")).monospacedDigit()
                }
                if report.kind == "owner" { Text("Owner only") }
                else if report.restricted == true { Text("Sign-in required") }
            }.font(.caption).foregroundStyle(palette.quiet)
        }.multilineTextAlignment(.leading).padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading)
    }
}

private extension MobileReport {
    var scopedID: String { pack + "/" + kind + "/" + id }
}

private struct WorkReportReader: View {
    let report: MobileReport
    let client: WolfpackClient
    let palette: WolfpackPalette
    @State private var text: String?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        Group {
            if let text {
                ScrollView { LibraryText(source: text, palette: palette).padding().textSelection(.enabled) }
            } else if failed {
                VStack {
                    Text("This report is unavailable.")
                    Button("Try again") { attempt += 1 }
                }
            } else { WolfpackLoadingLine("Opening report", palette: palette) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(palette.canvas).foregroundStyle(palette.ink)
        .navigationTitle(report.title).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let text {
                ShareLink(item: text) { Label("Share a copy", systemImage: "square.and.arrow.up") }
                    .accessibilityLabel("Share a copy of the report")
            }
        }
        .task(id: attempt) {
            failed = false
            do {
                guard let thread = report.thread else { throw WolfpackError.invalidResponse }
                let result: String
                if report.kind == "owner" {
                    result = try await client.ownerPage(pack: report.pack, thread: thread, id: report.id).result
                } else {
                    guard case .snapshot(let snapshot) = try await client.snapshot(pack: report.pack),
                          let row = snapshot.raw[.councilReports]?.array?.first(where: { $0["id"]?.string == report.id }),
                          let markdown = row["markdown"]?.string else { throw WolfpackError.invalidResponse }
                    result = markdown
                }
                if !Task.isCancelled { text = result }
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}
