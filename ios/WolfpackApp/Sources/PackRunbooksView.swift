import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackRunbooksView: View {
    private enum Shelf: String, CaseIterable {
        case runbooks = "Runbooks"
        case candidates = "Candidates"
        case attention = "Retired and broken"
        case skipped = "Not runbooks"

        var emptyMessage: String {
            switch self {
            case .runbooks: "No active runbooks. Add a document under runbooks/ or review a candidate."
            case .candidates: "No other documents with procedures to review."
            case .attention: "No retired or broken runbooks."
            case .skipped: "No documents excluded from the shelf."
            }
        }
    }

    private enum Route: Hashable {
        case runbook(String)
        case document(LibraryDocumentRoute)
    }

    let pack: String
    let client: WolfpackClient
    let palette: WolfpackPalette
    let canRun: Bool
    let signedOut: () async -> Void
    let openChat: (String) -> Void
    let editWorkspace: (() -> Void)?

    @State private var catalog: PackRunbooks.Catalog?
    @State private var route: [Route] = []
    @State private var shelf: Shelf = .runbooks
    @State private var query = ""
    @State private var error: String?
    @FocusState private var searching: Bool

    var body: some View {
        NavigationStack(path: $route) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if let catalog {
                        if catalog.home.isEmpty {
                            Text("Choose a Pack homebase to find its runbooks.")
                                .foregroundStyle(palette.quiet)
                            if let editWorkspace {
                                Button("Edit Pack workspace", action: editWorkspace)
                                    .foregroundStyle(palette.accent)
                                    .frame(minHeight: 44)
                            }
                        } else {
                            controls(catalog)
                            results(catalog)
                        }
                    } else if error == nil {
                        WolfpackLoadingLine("Opening Runbooks", palette: palette)
                    }
                    if let error {
                        Text(error).foregroundStyle(palette.quiet)
                        Button("Reload Runbooks") { Task { await load() } }
                            .foregroundStyle(palette.accent)
                            .frame(minHeight: 44)
                    }
                }
                .padding(16)
                .frame(maxWidth: 560, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier("pack-runbooks-scroll")
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { destination in
                switch destination {
                case .runbook(let path):
                    RunbookDetailView(pack: pack, path: path, client: client, palette: palette,
                                      canRun: canRun, signedOut: signedOut, back: pop,
                                      openSource: { route.append(.document(.init(path: path))) },
                                      openChat: openChat, reloadShelf: load)
                case .document(let doc):
                    LibraryReader(pack: pack, route: doc, client: client, palette: palette, back: pop,
                                  open: { route.append(.document($0)) }, ask: nil)
                }
            }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .font(WolfpackType.font(15, relativeTo: .body))
        .buttonStyle(.plain)
        .task {
            if catalog == nil { await load() }
        }
    }

    private func cards(_ catalog: PackRunbooks.Catalog, on shelf: Shelf) -> [PackRunbooks.Card] {
        switch shelf {
        case .runbooks: catalog.runbooks.filter { $0.isShelved && !$0.health.state.needsAttention }
        case .candidates: catalog.runbooks.filter { !$0.isShelved && !$0.health.state.needsAttention }
        case .attention: catalog.runbooks.filter { $0.health.state.needsAttention }
        case .skipped: []
        }
    }

    private func controls(_ catalog: PackRunbooks.Catalog) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
                TextField("Find a runbook", text: $query)
                    .focused($searching)
                    .submitLabel(.search)
                    .onSubmit { searching = false }
                    .accessibilityIdentifier("runbooks-search")
                if !query.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                }
            }
            .padding(.leading, 12)
            .frame(minHeight: 44)
            .modifier(RunbookSurface(palette: palette))
            Menu {
                ForEach(Shelf.allCases, id: \.self) { item in
                    let count = item == .skipped ? catalog.skipped.count : cards(catalog, on: item).count
                    Button {
                        shelf = item
                    } label: {
                        Label(item.rawValue + " · " + count.formatted(), systemImage: shelf == item ? "checkmark" : "list.bullet")
                    }
                }
            } label: {
                Label(shelf.rawValue, systemImage: "chevron.down")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
            }
            .accessibilityLabel("Runbook shelf")
            .accessibilityValue(shelf.rawValue)
            .accessibilityIdentifier("runbooks-shelf")

        }
    }

    @ViewBuilder private func results(_ catalog: PackRunbooks.Catalog) -> some View {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if shelf == .skipped {
            let visible = catalog.skipped.filter { needle.isEmpty || ($0.path + " " + $0.reason).localizedCaseInsensitiveContains(needle) }
            if visible.isEmpty { empty(needle) }
            ForEach(visible) { doc in
                tile(doc.path, subtitle: doc.reason, meta: nil, badge: nil, symbol: "doc.text") {
                    route.append(.document(.init(path: doc.path)))
                }
                .accessibilityIdentifier("runbooks-excluded-" + doc.path)
            }
        } else {
            let visible = cards(catalog, on: shelf).filter {
                needle.isEmpty || ($0.title + " " + $0.summary + " " + $0.path).localizedCaseInsensitiveContains(needle)
            }
            if visible.isEmpty { empty(needle) }
            ForEach(visible) { card in
                let steps = card.steps.count
                let state = catalog.runs[card.path].map { RunbookStatus.title($0) }
                let meta = ([steps == 1 ? "1 step" : "\(steps) steps"] + (state.map { [$0] } ?? [])).joined(separator: " · ")
                tile(card.title, subtitle: card.summary, meta: meta, badge: card.health.state, symbol: "list.bullet.rectangle") {
                    route.append(.runbook(card.path))
                }
                .accessibilityIdentifier("runbooks-open-" + card.path)
            }
        }
    }

    private func empty(_ needle: String) -> some View {
        Text(needle.isEmpty ? shelf.emptyMessage : "No results on this shelf.")
            .foregroundStyle(palette.quiet)
            .padding(.vertical, 8)
    }

    private func tile(_ title: String, subtitle: String, meta: String?, badge: PackRunbooks.Health.State?,
                      symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            searching = false
            action()
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: symbol)
                    .foregroundStyle(palette.accent)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 5) {
                    if let badge { RunbookHealthLabel(state: badge, palette: palette) }
                    Text(title).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    if !subtitle.isEmpty { Text(subtitle).foregroundStyle(palette.quiet) }
                    if let meta {
                        Text(meta).font(WolfpackType.font(12, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading)
            .padding(12)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .modifier(RunbookSurface(palette: palette))
    }

    private func pop() {
        if !route.isEmpty { route.removeLast() }
    }

    private func load() async {
        do {
            let result = try await client.runbookCatalog(pack: pack)
            try Task.checkCancellation()
            catalog = result
            error = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }


}

struct RunbookSurface: ViewModifier {
    let palette: WolfpackPalette

    func body(content: Content) -> some View {
        content.background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
            .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}

struct RunbookHealthLabel: View {
    let state: PackRunbooks.Health.State
    let palette: WolfpackPalette

    var body: some View {
        let marker = switch state {
        case .ready: ("Ready", "checkmark.circle")
        case .needsInputs: ("Needs inputs", "circle.dotted")
        case .stale: ("Broken", "exclamationmark.triangle")
        case .retired: ("Retired", "archivebox")
        }
        Label(marker.0, systemImage: marker.1)
            .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
            .foregroundStyle(state == .retired ? palette.quiet : palette.accent)
    }
}

enum RunbookStatus {
    static func title(_ state: String) -> String {
        switch state {
        case "queued": "Queued"
        case "claimed", "running": "Running"
        case "waiting_for_input": "Needs your answer"
        case "waiting_for_approval": "Awaiting approval"
        case "waiting_for_teammate": "Waiting for a teammate"
        case "done": "Done"
        default: state.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}
