import SwiftUI
import WolfpackKit
import WolfpackUI

struct RecentReportsView: View {
    let reports: [MobileReport]
    let client: WolfpackClient
    let palette: WolfpackPalette
    @State private var reader: MobileReport?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            shelf("Pages", systemImage: "doc.on.doc", category: "page")
            shelf("Reports", systemImage: "chart.bar.doc.horizontal", category: "report")
            shelf("Plans", systemImage: "checklist", category: "plan")
        }
        .sheet(item: $reader) { report in
            NavigationStack {
                WorkReportReader(report: report, client: client, palette: palette)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { reader = nil } } }
            }.tint(palette.accent)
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
                    HStack(alignment: .top, spacing: 4) {
                        Link(destination: url) { label(report) }
                        Menu {
                            ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up") }
                            Button("Copy link", systemImage: "link") { UIPasteboard.general.url = url }
                        } label: {
                            Image(systemName: "ellipsis").frame(width: 44, height: 44)
                        }.accessibilityLabel("Options for " + report.title)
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
                Text(Date(timeIntervalSince1970: report.at / 1000), style: .date)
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
