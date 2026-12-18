import SwiftUI
import WolfpackKit
import WolfpackUI

struct LibraryGardenView: View {
    let pack: String
    let client: WolfpackClient
    let folders: [String]
    let canManage: Bool
    let canEnableCleanup: Bool
    let palette: WolfpackPalette
    let openReview: (String) -> Void
    let indexFinished: () async -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var textSize
    @FocusState private var folderFocused: Bool
    @State private var garden: LibraryRecommendations?
    @State private var index: LibraryRecommendations.Status.Index?
    @State private var preview: LibraryGardenPreview?
    @State private var showPlate: Plate.Kind?
    @State private var folder = ""
    @State private var roundID: String?
    @State private var cleanupRequest: CleanupRequest?
    @State private var work: Work?
    @State private var error: String?
    @State private var previewError: String?
    @State private var refresh = 0

    private enum Work: String {
        case round = "Serving the round"
        case cleanup = "Reviewing documents"
        case reindex = "Queuing the index"
    }

    private struct CleanupRequest {
        let id = UUID().uuidString
        let folder: String
    }

    private struct Plate: Identifiable {
        enum Kind: String {
            case weeds = "Unused files"
            case tilling = "Stale docs"
            case twins = "Duplicate code"
            case exports = "Unused exports"
        }

        let id: Kind
        let symbol: String
        let items: [Item]

        struct Item {
            let title: String
            let proof: String
        }
    }

    private var plates: [Plate] {
        guard let preview else { return [] }
        return [
            Plate(id: .weeds, symbol: "leaf", items: preview.weeds.map { .init(title: $0.path, proof: $0.proof) }),
            Plate(id: .tilling, symbol: "doc.text", items: preview.tilling.map { .init(title: $0.doc + " · " + $0.target, proof: $0.proof) }),
            Plate(id: .twins, symbol: "doc.on.doc", items: preview.twins.map {
                .init(title: $0.places.map(\.path).joined(separator: " ↔ "), proof: $0.proof)
            }),
            Plate(id: .exports, symbol: "arrow.up.right", items: preview.deadExports.map {
                .init(title: $0.name + " · " + $0.path, proof: $0.proof)
            }),
        ]
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let garden {
                    if garden.home.isEmpty {
                        hint("Choose a homebase in Pack settings to open the Garden.")
                    } else {
                        if let tally = garden.status.tally { tallyRow(tally) }
                        if canManage { codeReview }
                        if canManage && (garden.cleanup == "ready" || (garden.cleanup == "enable" && canEnableCleanup)) {
                            cleanupCard(offersEnable: garden.cleanup == "enable")
                        }
                        savedReviews(garden.reviews)
                        indexCard
                    }
                } else if error == nil {
                    WolfpackLoadingLine("Opening the Garden", palette: palette)
                }
                if let work { WolfpackLoadingLine(work.rawValue, palette: palette) }
                if let error {
                    hint(error)
                    action("Refresh Garden", symbol: "arrow.clockwise") { refresh += 1 }
                }
            }
            .padding(16)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("library-garden-scroll")
        .refreshable { refresh += 1 }
        .task(id: refresh) { await load() }
        .task(id: work) {
            if let work { await perform(work) }
        }
        .task(id: index?.isWorking == true && scenePhase == .active) {
            guard index?.isWorking == true, scenePhase == .active else { return }
            await watchIndex()
        }
    }

    private func tallyRow(_ tally: LibraryRecommendations.Status.Tally) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: textSize.isAccessibilitySize ? 2 : 4), spacing: 8) {
            ForEach([("Rounds", tally.rounds), ("Assigned", tally.planted),
                     ("Done", tally.sprouted), ("Kept", tally.composted)], id: \.0) { name, count in
                VStack(alignment: .leading, spacing: 3) {
                    Text(count, format: .number)
                        .font(WolfpackType.font(21, relativeTo: .title3, weight: .semibold))
                        .monospacedDigit()
                    hint(name)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(name)
                .accessibilityValue(count.formatted())
                .accessibilityIdentifier("garden-tally-" + name)
            }
        }
        .accessibilityIdentifier("library-garden-tally")
    }

    private var codeReview: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Code review")
            if preview != nil {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: textSize.isAccessibilitySize ? 1 : 2), spacing: 8) {
                    ForEach(plates) { plate in
                        Button {
                            showPlate = showPlate == plate.id ? nil : plate.id
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Label(plate.id.rawValue, systemImage: plate.symbol)
                                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                    .foregroundStyle(palette.quiet)
                                HStack {
                                    Text(plate.items.count, format: .number)
                                        .font(WolfpackType.font(20, relativeTo: .title3, weight: .semibold))
                                    Spacer()
                                    Image(systemName: showPlate == plate.id ? "chevron.up" : "chevron.down")
                                        .font(.system(size: 11, weight: .semibold))
                                        .accessibilityHidden(true)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(11)
                            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(plate.id.rawValue)
                        .accessibilityValue(plate.items.count.formatted())
                        .accessibilityIdentifier("garden-plate-" + plate.id.rawValue)
                        .accessibilityAddTraits(showPlate == plate.id ? .isSelected : [])
                    }
                }
                if let plate = plates.first(where: { $0.id == showPlate }) {
                    VStack(alignment: .leading, spacing: 10) {
                        if plate.items.isEmpty { hint("No findings in this group.") }
                        ForEach(Array(plate.items.prefix(3).enumerated()), id: \.offset) { _, item in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title).font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                                LibraryText(source: item.proof, palette: palette)
                                    .foregroundStyle(palette.quiet)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
                action(work == .round ? "Serving the round…" : "Serve this round", symbol: "arrow.right") { work = .round }
                    .accessibilityIdentifier("library-garden-serve")
                    .disabled(work != nil)
            } else if let previewError {
                hint(previewError)
                action("Retry scan", symbol: "arrow.clockwise") { refresh += 1 }
            } else {
                WolfpackLoadingLine("Scanning the homebase", palette: palette)
            }
        }
        .modifier(Card(palette: palette))
    }

    private func cleanupCard(offersEnable: Bool) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            heading("Document cleanup")
            HStack(spacing: 4) {
                TextField("Entire homebase", text: $folder)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($folderFocused)
                    .submitLabel(.go)
                    .onSubmit(startCleanup)
                    .accessibilityLabel("Folder path")
                    .accessibilityIdentifier("library-garden-folder")
                    .padding(.leading, 10)
                    .frame(minHeight: 44)
                if !folders.isEmpty {
                    Menu {
                        Button("Entire homebase") { folder = "" }
                        ForEach(folders, id: \.self) { path in Button(path) { folder = path } }
                    } label: {
                        Image(systemName: "chevron.down")
                            .frame(width: 44, height: 44)
                    }
                    .foregroundStyle(palette.accent)
                    .accessibilityLabel("Choose a folder")
                }
            }
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
            .disabled(work != nil)
            let title = work == .cleanup ? "Reviewing documents…" : offersEnable ? "Enable cleanup and review" : "New cleanup review"
            action(title, symbol: "arrow.right", perform: startCleanup)
            .disabled(work != nil)
            .accessibilityIdentifier("library-garden-cleanup")
        }
        .modifier(Card(palette: palette))
    }

    private func startCleanup() {
        guard work == nil else { return }
        folderFocused = false
        work = .cleanup
    }

    private func savedReviews(_ reviews: [LibraryRecommendations.SavedReview]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            heading("Saved reviews")
            if reviews.isEmpty { hint("Reviews you start here will appear in this list.") }
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(reviews) { review in
                    Button { openReview(review.id) } label: {
                        HStack(spacing: 10) {
                            Text(review.question)
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                        .padding(.vertical, 4)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("garden-review-" + review.id)
                    if review.id != reviews.last?.id { Rectangle().fill(palette.line).frame(height: 1) }
                }
            }
        }
        .modifier(Card(palette: palette))
    }

    private var indexCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            heading("Homebase index")
            if let index {
                hint(indexMessage(index)).accessibilityIdentifier("garden-index-status")
                if !index.issue.isEmpty { hint(index.issue) }
            }
            if canManage {
                action("Reindex now", symbol: "arrow.clockwise") { work = .reindex }
                    .disabled(work != nil || index?.isWorking == true)
                    .accessibilityIdentifier("garden-reindex")
            }
        }
        .modifier(Card(palette: palette))
    }

    private func indexMessage(_ index: LibraryRecommendations.Status.Index) -> String {
        switch index.state {
        case "queued": "Reindex queued"
        case "indexing": "Indexing files…"
        case "failed": "Indexing failed"
        case "degraded": "Partially indexed"
        case "stale": "Index needs refreshing"
        case _ where index.updated > 0:
            "Last indexed " + Date(timeIntervalSince1970: index.updated / 1000).formatted(date: .abbreviated, time: .shortened)
        default: "Awaiting first index"
        }
    }

    private func load() async {
        do {
            let result = try await client.libraryRecommendations(pack: pack)
            try Task.checkCancellation()
            garden = result
            index = result.status.index
            error = nil
        } catch is CancellationError {
            return
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
            return
        }
        if canManage && garden?.home.isEmpty == false { await scan() }
    }

    private func scan() async {
        previewError = nil
        do {
            let result = try await client.libraryGardenPreview(pack: pack)
            if !Task.isCancelled { preview = result }
        } catch {
            if !Task.isCancelled { previewError = error.localizedDescription }
        }
    }

    private func watchIndex() async {
        do {
            while index?.isWorking == true {
                try await Task.sleep(for: .seconds(2))
                let result = try await client.libraryRecommendationStatus(pack: pack)
                try Task.checkCancellation()
                if result.index?.isWorking != true { await indexFinished() }
                index = result.index
            }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func perform(_ action: Work) async {
        defer { if !Task.isCancelled { work = nil } }
        guard let garden, !garden.home.isEmpty, canManage else { return }
        error = nil
        do {
            switch action {
            case .round:
                let request = roundID ?? UUID().uuidString
                roundID = request
                let id = try await client.serveLibraryGardenRound(pack: pack, home: garden.home, request: request)
                try Task.checkCancellation()
                roundID = nil
                openReview(id)
            case .cleanup:
                if garden.cleanup == "enable" && canEnableCleanup { try await client.enableLibraryCleanup(pack: pack) }
                let path = folder.trimmingCharacters(in: .whitespacesAndNewlines)
                let target = String(path.reversed().drop(while: { $0 == "/" }).reversed())
                let saved = cleanupRequest.flatMap { $0.folder == target ? $0 : nil } ?? CleanupRequest(folder: target)
                cleanupRequest = saved
                let scope = target.isEmpty ? "" : " in " + target
                let question = "Which documents\(scope) should we consolidate, cross-link, reorganize, or keep as they are?"
                let results = try await client.askLibrarian(pack: pack, id: saved.id, question: question,
                                                           keys: [], cleanup: true, folder: target)
                try Task.checkCancellation()
                guard let review = results.first(where: { $0.id.caseInsensitiveCompare(saved.id) == .orderedSame && !$0.answer.isEmpty }) else {
                    throw WolfpackError.invalidResponse
                }
                cleanupRequest = nil
                openReview(review.id)
            case .reindex:
                try await client.reindexLibraryGarden(pack: pack, home: garden.home)
                let result = try await client.libraryRecommendationStatus(pack: pack)
                try Task.checkCancellation()
                if result.index?.isWorking != true { await indexFinished() }
                index = result.index
            }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func action(_ title: String, symbol: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: symbol)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    private struct Card: ViewModifier {
        let palette: WolfpackPalette

        func body(content: Content) -> some View {
            content.padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 15))
                .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(palette.line).allowsHitTesting(false) }
        }
    }
}
