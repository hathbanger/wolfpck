import SwiftUI
import UniformTypeIdentifiers

public struct WolfpackChatAttachment: Identifiable, Equatable, Sendable, Codable {
    public let id: String
    public let name: String
    public let type: String
    public let size: Int?
    public let hash: String?
    public let data: Data?

    public init(id: String, name: String, type: String, size: Int?, hash: String) {
        self.id = id
        self.name = name
        self.type = type
        self.size = size
        self.hash = hash
        self.data = nil
    }

    init(name: String, type: String, data: Data) {
        self.id = UUID().uuidString
        self.name = name
        self.type = type
        self.size = data.count
        self.hash = nil
        self.data = data
    }

    var isImage: Bool { type.hasPrefix("image/") }
    var isPDF: Bool { type == "application/pdf" }
    var isMarkdown: Bool { type == "text/markdown" }
    var isClip: Bool { type.hasPrefix("video/") || type.hasPrefix("audio/") }
    var icon: String {
        if isClip { return type.hasPrefix("audio/") ? "waveform" : "video" }
        return isImage ? "photo" : isPDF ? "doc.richtext" : "doc.text"
    }
    var fileExtension: String { (name as NSString).pathExtension.lowercased() }
    var exportType: UTType { UTType(filenameExtension: fileExtension) ?? UTType(mimeType: type) ?? .data }
    static let exportTypes = [.data] + types.keys.sorted().compactMap { UTType(filenameExtension: $0) }

    var detail: String {
        let kind = isMarkdown ? "Markdown" : fileExtension.uppercased()
        let bytes = size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }
        return [kind.isEmpty ? nil : kind, bytes].compactMap { $0 }.joined(separator: " · ")
    }

    static let maxCount = 8
    static let maxFileBytes = 5 * 1024 * 1024
    static let maxBatchBytes = 12 * 1024 * 1024

    // Keep in sync with runtime/upload-types.ts. The server verifies contents and names.
    private static let types: [String: String] = [
        "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif",
        "m4a": "audio/mp4", "mp4": "video/mp4", "mov": "video/quicktime",
        "pdf": "application/pdf", "txt": "text/plain", "md": "text/markdown", "csv": "text/csv", "json": "application/json",
        "yaml": "text/plain", "yml": "text/plain", "ts": "text/plain", "tsx": "text/plain", "js": "text/plain",
        "jsx": "text/plain", "css": "text/plain", "py": "text/plain", "rs": "text/plain", "go": "text/plain",
    ]

    static func prepareFile(_ url: URL, remainingBytes: Int) throws -> Self {
        let name = url.lastPathComponent
        guard let type = types[url.pathExtension.lowercased()] else { throw ImportError.unsupported }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        let limit = min(remainingBytes, maxFileBytes)
        var error: NSError?
        var result: Result<Data, Error>?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { selected in
            result = Result {
                let values = try selected.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
                guard values.isRegularFile == true else { throw ImportError.unreadable }
                if let size = values.fileSize, size > limit { throw ImportError.tooLarge }
                let file = try FileHandle(forReadingFrom: selected)
                defer { try? file.close() }
                let data = try file.read(upToCount: limit + 1) ?? Data()
                guard data.count <= limit else { throw ImportError.tooLarge }
                return data
            }
        }
        if let error { throw error }
        guard let result else { throw ImportError.unreadable }
        return .init(name: name, type: type, data: try result.get())
    }

    enum ImportError: LocalizedError {
        case unsupported, unreadable, tooLarge, tooMany

        var errorDescription: String? {
            switch self {
            case .unsupported: "Choose photos, M4A, MP4, MOV, PDFs, Markdown, text, data, or source files."
            case .unreadable: "This file couldn’t be opened."
            case .tooLarge: "Choose files up to 5 MB each and 12 MB total."
            case .tooMany: "Choose up to eight attachments per message."
            }
        }
    }
}

struct ChatDocumentTile: View {
    let file: WolfpackChatAttachment
    let palette: WolfpackPalette
    var compact = false
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: compact ? 7 : 10) {
                Image(systemName: file.icon)
                    .foregroundStyle(palette.accent)
                    .frame(width: compact ? 28 : 34, height: compact ? 28 : 34)
                    .background(palette.hover, in: RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name)
                        .font(WolfpackType.font(14, relativeTo: .body, weight: .semibold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if !file.detail.isEmpty {
                        Text(file.detail).font(WolfpackType.font(11, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(compact ? 1 : nil)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.quiet)
            }
            .padding(compact ? 6 : 9)
            .frame(width: compact ? 184 : 254, alignment: .leading)
            .frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { if !compact { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open " + file.name)
        .accessibilityHint(file.detail)
    }
}
