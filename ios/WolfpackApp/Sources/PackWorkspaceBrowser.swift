import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackWorkspaceBrowser: View {
    private struct Request: Equatable {
        var path: String?
        var attempt = 0
    }

    let title: String
    let markdown: Bool
    let palette: WolfpackPalette
    let load: (String?, Bool) async throws -> PackWorkspaceFolder
    let choose: (String) -> Void
    let back: () -> Void

    @State private var request = Request()
    @State private var listing: PackWorkspaceFolder?
    @State private var problem: String?
    @State private var query = ""
    @State private var loading = true

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 7) {
                Button("Back to workspace", systemImage: "chevron.left", action: back)
                    .labelStyle(.iconOnly).buttonStyle(.plain)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
                Text(title)
                    .font(WolfpackType.font(19, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 7)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if loading {
                        WolfpackLoadingLine("Opening folder…", palette: palette).padding(.vertical, 10)
                    } else if let problem {
                        caption(problem)
                        row("Try again", icon: "arrow.clockwise") { request.attempt += 1 }
                        if request.path != nil { row("Approved folders", icon: "folder") { open(nil) } }
                    } else if let listing {
                        browser(listing)
                    }
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            if let listing, !markdown, !loading, problem == nil {
                Button("Use this folder") { choose(listing.path) }
                    .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                    .frame(maxWidth: 520, minHeight: 48)
                    .foregroundStyle(palette.canvas)
                    .background(palette.accent, in: Capsule())
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
            }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .task(id: request) {
            let path = request.path
            loading = true
            problem = nil
            do {
                let folder = try await load(path, markdown)
                guard !Task.isCancelled else { return }
                listing = folder
            } catch {
                guard !Task.isCancelled else { return }
                listing = nil
                problem = error.localizedDescription
            }
            loading = false
        }
        .accessibilityAction(.escape, back)
    }

    private func browser(_ listing: PackWorkspaceFolder) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if listing.roots.count > 1 {
                Text("Approved folders")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                ForEach(listing.roots, id: \.self) { root in
                    row(root, icon: "folder") { open(root) }
                }
            }
            caption(listing.path).textSelection(.enabled).accessibilityIdentifier("pack-browser-folder")
            if let parent = listing.parent {
                row("Parent folder", icon: "arrow.up") { open(parent) }
            }
            if listing.entries.count > 8 {
                TextField("Filter this folder", text: $query)
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
            }
            let entries = listing.entries.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
            if entries.isEmpty {
                caption(query.isEmpty ? (markdown ? "No folders or Markdown files here." : "No subfolders here.") : "No matches.")
            }
            LazyVStack(spacing: 5) {
                ForEach(entries) { entry in
                    row(entry.name, icon: entry.folder ? "folder" : "doc.text", opensFolder: entry.folder) {
                        if entry.folder { open(entry.path) } else { choose(entry.path) }
                    }
                }
            }
        }
    }

    private func row(_ title: String, icon: String, opensFolder: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon).foregroundStyle(palette.accent).accessibilityHidden(true)
                Text(title).multilineTextAlignment(.leading)
                Spacer(minLength: 6)
                if opensFolder { Image(systemName: "chevron.right").foregroundStyle(palette.quiet).accessibilityHidden(true) }
            }
            .font(WolfpackType.font(15, relativeTo: .body))
            .padding(.horizontal, 12).padding(.vertical, 7).frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func caption(_ title: String) -> some View {
        Text(title).font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func open(_ path: String?) {
        query = ""
        request = .init(path: path, attempt: request.attempt + 1)
    }
}
