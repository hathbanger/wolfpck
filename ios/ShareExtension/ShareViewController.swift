import ImageIO
import Intents
import SwiftUI
import UniformTypeIdentifiers
import WolfpackKit
import WolfpackUI

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        guard let context = extensionContext else { return }
        let profile = ShareHandoff.Store()?.profile()
        let suggested = (context.intent as? INSendMessageIntent)?.conversationIdentifier
        let host = UIHostingController(rootView: ShareComposer(items: context.inputItems.compactMap { $0 as? NSExtensionItem },
            profile: profile, suggested: suggested, finish: { [weak context] in
                context?.completeRequest(returningItems: nil)
            }, cancel: { [weak context] in
                context?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
            }))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)
    }
}

private struct ShareComposer: View {
    let items: [NSExtensionItem]
    let profile: ShareHandoff.Profile?
    let suggested: String?
    let finish: () -> Void
    let cancel: () -> Void
    @State private var catalog: ShareHandoff.Profile?
    @State private var catalogLoading = true
    @State private var draft: SharePayload?
    @State private var recipient: ShareHandoff.Recipient?
    @State private var note = ""
    @State private var search = ""
    @State private var choosing = false
    @State private var sending = false
    @State private var pending: ShareHandoff.Delivery?
    @State private var error: String?
    @State private var mayQueue = false
    @State private var result: String?

    var body: some View {
        NavigationStack {
            Group {
                if let result {
                    ContentUnavailableView(result, systemImage: "checkmark.circle.fill")
                } else if let catalog, !catalog.recipients.isEmpty {
                    Form {
                        Section("To") {
                            Button {
                                search = ""
                                choosing = true
                            } label: {
                                HStack {
                                    if let recipient { recipientLabel(recipient) }
                                    else { Label("Choose a chat", systemImage: "bubble.left.and.bubble.right") }
                                    Spacer()
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                                }
                            }.disabled(pending != nil || sending)
                        }
                        Section("Shared content") {
                            if let draft {
                                if !draft.text.isEmpty {
                                    Text(draft.text).textSelection(.enabled)
                                }
                                ForEach(draft.files.indices, id: \.self) { i in
                                    let file = draft.files[i]
                                    HStack {
                                        if let preview = draft.previews[i] {
                                            Image(uiImage: preview).resizable().scaledToFit()
                                                .frame(width: 40, height: 40).accessibilityHidden(true)
                                        } else { Image(systemName: "doc") }
                                        Text(file.name).truncationMode(.middle)
                                    }
                                }
                            } else if error == nil { ProgressView("Preparing share…") }
                        }
                        Section("Note") {
                            TextField("Optional note", text: $note, axis: .vertical)
                                .lineLimit(1...7)
                                .disabled(pending != nil || sending)
                        }
                        if let error {
                            Section {
                                Text(error).font(.footnote)
                                if mayQueue { Button("Queue for Wolfpack", action: enqueue).disabled(sending) }
                            }
                        }
                    }
                    .navigationDestination(isPresented: $choosing) { destinations(catalog.recipients) }
                } else if catalogLoading {
                    ProgressView("Finding chats…")
                } else {
                    ContentUnavailableView("No chats available", systemImage: "bubble.left.and.bubble.right",
                        description: Text("Open Wolfpack and sign in to a server that supports sharing."))
                }
            }
            .navigationTitle("Share to Wolfpack")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(sending)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if result == nil { Button("Cancel", role: .cancel, action: cancel).disabled(sending) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if result != nil {
                        Button("Done", action: finish)
                    } else {
                        Button(sending ? "Sending…" : pending == nil ? "Send" : "Retry") {
                            guard !sending else { return }
                            sending = true
                            Task { await send() }
                        }
                        .disabled(sending || recipient == nil || draft == nil)
                    }
                }
            }
        }
        .task { await loadCatalog() }
        .task {
            guard draft == nil, profile != nil else { return }
            do { draft = try await SharePayload.load(items) }
            catch is CancellationError { return }
            catch { self.error = error.localizedDescription }
        }
    }

    private func loadCatalog() async {
        defer { catalogLoading = false }
        guard var current = profile else { return }
        do { current.recipients = try await ShareHandoff.Remote(current).recipients() }
        catch let issue as WolfpackError where issue == .signedOut || issue.isTransientConnectionFailure { }
        catch { current.recipients = [] }
        guard !Task.isCancelled else { return }
        catalog = current
        recipient = current.suggestedRecipient(suggested)
    }

    private func recipientLabel(_ choice: ShareHandoff.Recipient) -> some View {
        HStack(spacing: 10) {
            WolfpackFace(color: choice.color ?? "coral", glasses: choice.glasses.map { $0 != "none" } ?? false)
                .frame(width: 28, height: 28)
            VStack(alignment: .leading) {
                Text(choice.name)
                Text(choice.packName).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func destinations(_ people: [ShareHandoff.Recipient]) -> some View {
        let groups = Dictionary(grouping: people.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) ||
            $0.packName.localizedCaseInsensitiveContains(search) }, by: \.pack)
        return List {
            ForEach(groups.keys.sorted { a, b in
                let x = groups[a]?.first
                let y = groups[b]?.first
                if x?.chief != y?.chief { return x?.chief == true }
                return (x?.packName ?? "", a) < (y?.packName ?? "", b)
            }, id: \.self) { key in
                if let choices = groups[key], let first = choices.first {
                    Section {
                        ForEach(choices.sorted { ($0.name, $0.id) < ($1.name, $1.id) }) { choice in
                            Button {
                                recipient = choice
                                choosing = false
                            } label: {
                                HStack {
                                    recipientLabel(choice)
                                    Spacer()
                                    if recipient?.id == choice.id { Image(systemName: "checkmark") }
                                }
                            }
                        }
                    } header: {
                        HStack {
                            if let server = catalog?.server {
                                PackHeaderIcon(url: PackHome.iconURL(icon: first.packIcon, server: server), size: 15)
                            }
                            Text(first.packName)
                        }
                    }
                }
            }
        }
        .searchable(text: $search, prompt: "Wolves or Packs")
        .navigationTitle("Share with")
        .navigationBarTitleDisplayMode(.inline)
    }

    @MainActor private func send() async {
        defer { sending = false }
        guard let catalog, let recipient, let draft else { return }
        let caption = [draft.text, note.trimmingCharacters(in: .whitespacesAndNewlines)]
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        guard caption.utf16.count <= 16_000 else { error = "Keep the message and note under 16,000 characters."; return }
        let delivery = pending ?? .init(id: UUID(), profile: catalog, recipient: recipient, text: caption, files: draft.files)
        error = nil
        mayQueue = false
        do {
            let remote = try ShareHandoff.Remote(catalog)
            pending = delivery
            try await remote.send(delivery)
            donateShare(to: recipient, device: delivery.device)
            result = "Sent to " + delivery.recipient.name
        } catch let problem as WolfpackError where problem == .signedOut || problem == .invalidResponse ||
            problem.isTransientConnectionFailure || problem.canRetryMessageOnReconnect {
            pending = delivery
            mayQueue = true
            error = "Delivery isn’t confirmed. Retry this share, or queue it to send after you open Wolfpack."
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func enqueue() {
        guard !sending, let pending, let catalog, let store = ShareHandoff.Store() else { return }
        do {
            try store.enqueue(pending, catalog: catalog)
            result = "Queued for \(pending.recipient.name). Open Wolfpack to finish sending."
        } catch {
            self.error = error.localizedDescription
        }
    }
}

@MainActor private func donateShare(to recipient: ShareHandoff.Recipient, device: String) {
    let renderer = ImageRenderer(content: WolfpackFace(color: recipient.color ?? "coral",
        glasses: recipient.glasses.map { $0 != "none" } ?? false).frame(width: 64, height: 64))
    renderer.scale = 2
    ShareHandoff.donate(to: recipient, device: device, image: renderer.uiImage?.pngData())
}

private enum ShareImportError: LocalizedError {
    case empty, tooLarge, unreadable, unsupported

    var errorDescription: String? {
        switch self {
        case .empty: "Share a link, text, image, or supported file."
        case .tooLarge: "Share up to eight files, 5 MB each and 12 MB total."
        case .unsupported: "Choose images, PDFs, text, Markdown, data or source-code files."
        case .unreadable: "This item couldn’t be read. Try sharing it from Files."
        }
    }
}

private struct SharePayload {
    private static let each = 5 * 1024 * 1024
    private static let total = 12 * 1024 * 1024
    let text: String
    let files: [ShareHandoff.File]
    let previews: [Int: UIImage]

    static func load(_ items: [NSExtensionItem]) async throws -> Self {
        var lines: [String] = []
        var files: [ShareHandoff.File] = []
        var remaining = total
        for item in items {
            let caption = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !caption.isEmpty, !lines.contains(caption) { lines.append(caption) }
            for provider in item.attachments ?? [] {
                try Task.checkCancellation()
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                   let url = try? await url(provider), url.isFileURL {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    files.append(try file(at: url, name: url.lastPathComponent, image: imageFile(url), remaining: remaining))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                          let link = try? await url(provider), ["http", "https"].contains(link.scheme?.lowercased() ?? "") {
                    if !lines.contains(link.absoluteString) { lines.append(link.absoluteString) }
                    continue
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) &&
                            !provider.registeredTypeIdentifiers.contains(where: {
                                UTType($0)?.preferredFilenameExtension.map { $0 != "txt" && $0 != "text" } ?? false
                            }), let value = try? await plainText(provider) {
                    if !lines.contains(value) { lines.append(value) }
                    continue
                } else {
                    files.append(try await importedFile(provider, remaining: remaining))
                }
                guard files.count <= 8, let added = files.last, added.data.count <= remaining else {
                    throw ShareImportError.tooLarge
                }
                remaining -= added.data.count
            }
        }
        let text = lines.joined(separator: "\n\n")
        guard !text.isEmpty || !files.isEmpty else { throw ShareImportError.empty }
        let previews = Dictionary(uniqueKeysWithValues: files.enumerated().compactMap { index, file -> (Int, UIImage)? in
            guard let source = CGImageSourceCreateWithData(file.data as CFData, nil),
                  let types = CGImageSourceGetType(source), UTType(types as String)?.conforms(to: .image) == true,
                  let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 80,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                  ] as CFDictionary) else { return nil }
            return (index, UIImage(cgImage: thumbnail))
        })
        return .init(text: text, files: files, previews: previews)
    }

    private static func url(_ provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: NSURL.self) { item, error in
                if let item = item as? NSURL { continuation.resume(returning: item as URL) }
                else { continuation.resume(throwing: error ?? ShareImportError.unreadable) }
            }
        }
    }

    private static func plainText(_ provider: NSItemProvider) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: NSString.self) { item, error in
                if let item = item as? NSString { continuation.resume(returning: item as String) }
                else { continuation.resume(throwing: error ?? ShareImportError.unreadable) }
            }
        }
    }

    private static func importedFile(_ provider: NSItemProvider, remaining: Int) async throws -> ShareHandoff.File {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        guard let type = types.first(where: { $0.conforms(to: .image) || $0.conforms(to: .audiovisualContent) })
                ?? types.first(where: { $0.conforms(to: .data) }) else { throw ShareImportError.unreadable }
        let suggestion = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                guard let url else {
                    continuation.resume(throwing: error ?? ShareImportError.unreadable)
                    return
                }
                let fallback = type.preferredFilenameExtension.map { "Attachment." + $0 } ?? url.lastPathComponent
                let base = suggestion.flatMap { $0.isEmpty ? nil : $0 }
                let name = base.map { value in
                    guard (value as NSString).pathExtension.isEmpty else { return value }
                    let ext = type.preferredFilenameExtension ?? url.pathExtension
                    return ext.isEmpty ? value : value + "." + ext
                } ?? fallback
                continuation.resume(with: Result {
                    try file(at: url, name: name, image: type.conforms(to: .image) || imageFile(url), remaining: remaining)
                })
            }
        }
    }

    private static func imageFile(_ url: URL) -> Bool {
        UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true
    }

    private static func file(at url: URL, name: String, image: Bool, remaining: Int) throws -> ShareHandoff.File {
        let limit = min(each, remaining)
        guard limit > 0 else { throw ShareImportError.tooLarge }
        let ext = (name as NSString).pathExtension.lowercased()
        if image, let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
           size <= limit, ["png", "jpg", "jpeg", "webp", "gif"].contains(ext) {
            return .init(name: name, data: try read(url, limit: limit))
        }
        if image {
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceThumbnailMaxPixelSize: 1600,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                  ] as CFDictionary),
                  let data = UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.8) else {
                throw ShareImportError.unreadable
            }
            guard data.count <= limit else { throw ShareImportError.tooLarge }
            return .init(name: (name as NSString).deletingPathExtension + ".jpg", data: data)
        }
        guard ["pdf", "txt", "md", "csv", "json", "yaml", "yml", "ts", "tsx", "js", "jsx", "css", "py", "rs", "go"]
            .contains(ext) else { throw ShareImportError.unsupported }
        return .init(name: name, data: try read(url, limit: limit))
    }

    private static func read(_ url: URL, limit: Int) throws -> Data {
        guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw ShareImportError.unreadable
        }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: limit + 1) ?? Data()
        guard data.count <= limit else { throw ShareImportError.tooLarge }
        return data
    }
}
