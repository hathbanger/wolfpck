import SwiftUI
import WolfpackKit
import WolfpackUI

struct RecentReportsView: View {
    let reports: [MobileReport]
    let client: WolfpackClient
    let palette: WolfpackPalette
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            HStack(spacing: 12) {
                Image(systemName: "doc.on.doc").foregroundStyle(palette.accent)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Recent reports").font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    Text(reports.first?.title ?? "No recent reports").font(.subheadline)
                        .foregroundStyle(palette.quiet).lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(palette.quiet)
            }
            .padding(14).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .accessibilityIdentifier("work-reports")
        .sheet(isPresented: $showing) {
            NavigationStack {
                List(reports, id: \.scopedID) { report in
                    HStack(spacing: 8) {
                        if let url = report.url {
                            Link(destination: url) { label(report) }
                            ShareLink(item: url) {
                                Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Share link to " + report.title)
                        } else {
                            NavigationLink(value: report.scopedID) { label(report) }
                        }
                    }
                    .listRowBackground(palette.surface)
                }
                .scrollContentBackground(.hidden).background(palette.canvas)
                .overlay { if reports.isEmpty { Text("No recent reports").foregroundStyle(palette.quiet) } }
                .navigationTitle("Recent reports")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showing = false } } }
                .navigationDestination(for: String.self) { id in
                    if let report = reports.first(where: { $0.scopedID == id }) {
                        WorkReportReader(report: report, client: client, palette: palette)
                    }
                }
            }
            .tint(palette.accent)
        }
    }

    private func label(_ report: MobileReport) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(report.title).font(.headline).foregroundStyle(palette.ink)
            Text(report.author + " · " + report.packName).font(.subheadline).foregroundStyle(palette.quiet)
            HStack {
                Text(Date(timeIntervalSince1970: report.at / 1000), style: .date)
                if report.kind == "owner" { Text("Owner only") }
                else if report.restricted == true { Text("Sign-in required") }
            }.font(.caption).foregroundStyle(palette.quiet)
        }.padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading)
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
