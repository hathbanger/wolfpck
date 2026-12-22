@preconcurrency import AVFoundation
import CoreTransferable
@preconcurrency import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import WolfpackKit

// Keep the bytes out of the draft until the entire selection fits.
struct ChatImport: Identifiable {
    let id = UUID()
    let items: [Item]

    enum Item {
        case library(PhotosPickerItem)
        case recent(PHAsset)
        case photo(Data)
        case movie(ImportedMovie)
        case paste(NSItemProvider)
        case file(URL)
        case attachment(WolfpackChatAttachment)
        case previous(RecentFile, (String, String) async throws -> Data)
    }

    struct RecentFile: Identifiable {
        let file: WolfpackChatAttachment
        let event: String
        var id: String { file.hash ?? file.id }
    }

    struct Canvas: Identifiable, Equatable {
        let id: String
        let title: String
        var link: String { "[\(title)](#owner-page/\(id))" }
    }

    static func files(in entries: [WolfpackChatEntry]) -> [RecentFile] {
        var seen = Set<String>()
        var files: [RecentFile] = []
        for entry in entries.reversed() {
            guard case .attachments(let attachments, _, nil) = entry.content else { continue }
            for file in attachments {
                guard let hash = file.hash, seen.insert(hash).inserted else { continue }
                files.append(RecentFile(file: file, event: entry.id))
                if files.count == 40 { return files }
            }
        }
        return files
    }

    static func canvases(in entries: [WolfpackChatEntry]) -> [Canvas] {
        var seen = Set<String>()
        var pages: [Canvas] = []
        for entry in entries.reversed() {
            guard case .reply(_, let text) = entry.content else { continue }
            for match in text.matches(of: /\[([^\[\]\n]{1,200})\]\(#owner-page\/([0-9a-f]{48})\)/) {
                let id = String(match.2)
                if seen.insert(id).inserted { pages.append(Canvas(id: id, title: String(match.1))) }
                if pages.count == 40 { return pages }
            }
        }
        return pages
    }

    @MainActor
    func prepare(for draft: WolfpackChatDraft) async throws -> WolfpackChatDraft {
        typealias File = WolfpackChatAttachment
        guard items.count <= File.maxCount - draft.attachments.count else { throw File.ImportError.tooMany }
        var result = draft
        var remaining = File.maxBatchBytes - draft.attachments.reduce(0) { $0 + ($1.size ?? 0) }
        for item in items {
            try Task.checkCancellation()
            let number = result.nextPhotoNumber
            let file: File
            switch item {
            case .attachment(let attachment):
                file = attachment
            case .file(let url):
                let budget = remaining
                file = try await Task.detached(priority: .userInitiated) {
                    try File.prepareFile(url, remainingBytes: budget)
                }.value
            case .previous(let recent, let read):
                guard let hash = recent.file.hash else { throw File.ImportError.unreadable }
                let data = try await read(recent.event, hash)
                file = .init(name: recent.file.name, type: recent.file.type, data: data)
            case .movie(let movie):
                file = try await movie.attachment()
            case .recent(let asset) where asset.mediaType == .video:
                let movie = try await Self.video(asset)
                file = try await Self.export(movie)
            case .library(let picker) where picker.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }):
                guard let movie = try await picker.loadTransferable(type: ImportedMovie.self) else {
                    throw File.ImportError.unreadable
                }
                file = try await movie.attachment()
            default:
                let data: Data
                switch item {
                case .photo(let photo): data = photo
                case .paste(let provider): data = try await File.pastedPhotoData(provider)
                case .recent(let asset): data = try await Self.image(asset)
                case .library(let picker):
                    guard let photo = try await picker.loadTransferable(type: Data.self) else { throw File.PhotoError.unreadable }
                    data = photo
                default: throw File.ImportError.unreadable
                }
                file = try await Task.detached(priority: .userInitiated) {
                    try File.preparePhoto(data, number: number)
                }.value
                result.nextPhotoNumber += 1
            }
            guard let size = file.size, size <= min(remaining, File.maxFileBytes) else { throw File.ImportError.tooLarge }
            remaining -= size
            result.attachments.append(file)
        }
        try Task.checkCancellation()
        return result
    }

    private static func image(_ asset: PHAsset) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            let options = PHImageRequestOptions()
            options.isNetworkAccessAllowed = true
            options.deliveryMode = .highQualityFormat
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
                if let data { continuation.resume(returning: data) }
                else { continuation.resume(throwing: WolfpackChatAttachment.PhotoError.unreadable) }
            }
        }
    }

    private static func video(_ asset: PHAsset) async throws -> AVAsset {
        try await withCheckedThrowingContinuation { continuation in
            let options = PHVideoRequestOptions()
            options.isNetworkAccessAllowed = true
            PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { asset, _, _ in
                if let asset { continuation.resume(returning: asset) }
                else { continuation.resume(throwing: WolfpackChatAttachment.ImportError.unreadable) }
            }
        }
    }

    static func export(_ asset: AVAsset) async throws -> WolfpackChatAttachment {
        let limit = WolfpackChatAttachment.maxFileBytes
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetMediumQuality) else {
            throw WolfpackChatAttachment.ImportError.unreadable
        }
        session.outputURL = url
        session.outputFileType = .mp4
        session.fileLengthLimit = Int64(limit)
        let duration = try await asset.load(.duration)
        await session.export()
        try Task.checkCancellation()
        guard session.status == .completed else {
            if session.status == .cancelled { throw CancellationError() }
            throw WolfpackChatAttachment.ImportError.tooLarge
        }
        // Some exporters stop at the size limit. Never silently send a shortened clip.
        let saved = try await AVURLAsset(url: url).load(.duration)
        guard saved.seconds + 0.15 >= duration.seconds else { throw WolfpackChatAttachment.ImportError.tooLarge }
        let file = try WolfpackChatAttachment.prepareFile(url, remainingBytes: limit)
        guard let data = file.data else { throw WolfpackChatAttachment.ImportError.unreadable }
        return .init(name: "Video clip.mp4", type: "video/mp4", data: data)
    }
}

// Picker-owned movie URLs expire when the callback returns. Keep a private copy
// only until export completes or the user leaves this chat.
final class ImportedMovie: Transferable, Sendable {
    private let url: URL

    init(copying original: URL) throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathExtension(original.pathExtension)
        try FileManager.default.copyItem(at: original, to: url)
    }

    deinit { try? FileManager.default.removeItem(at: url) }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { try ImportedMovie(copying: $0.file) }
    }

    func attachment() async throws -> WolfpackChatAttachment {
        try await ChatImport.export(AVURLAsset(url: url))
    }
}
