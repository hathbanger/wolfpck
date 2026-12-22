import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WolfpackKit

extension WolfpackChatAttachment {
    @MainActor
    static func pastedPhotoData(_ provider: NSItemProvider) async throws -> Data {
        guard let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true }) else {
            throw PhotoError.unreadable
        }
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadDataRepresentation(forTypeIdentifier: type) { data, _ in
                if let data { continuation.resume(returning: data) }
                else { continuation.resume(throwing: PhotoError.unreadable) }
            }
        }
    }

    static func preparePhoto(_ data: Data, number: Int) throws -> Self {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw PhotoError.unreadable }
        let isPNG = CGImageSourceGetType(source) == UTType.png.identifier as CFString
        for size in [2600, 1800, 1200] {
            guard let image = thumbnail(source, size: size) else { throw PhotoError.unreadable }
            if isPNG, let result = encoded(image, as: .png), result.count <= maxFileBytes {
                return .init(name: "Photo \(number).png", type: "image/png", data: result)
            }
            if let result = encoded(image, as: .jpeg), result.count <= maxFileBytes {
                return .init(name: "Photo \(number).jpg", type: "image/jpeg", data: result)
            }
        }
        throw PhotoError.tooLarge
    }

    func designUpload() throws -> WolfpackClient.Upload {
        guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) == 1 else { throw PhotoError.stillImage }
        let limit = 2_000_000
        let isPNG = CGImageSourceGetType(source) == UTType.png.identifier as CFString
        if isPNG, data.count <= limit,
           let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           let width = properties[kCGImagePropertyPixelWidth] as? Double,
           let height = properties[kCGImagePropertyPixelHeight] as? Double,
           width > 0, height > 0, width * height <= 16_000_000 {
            return .init(name: name, data: data)
        }
        for size in [2400, 1800, 1200, 800] {
            guard let image = Self.thumbnail(source, size: size) else { throw PhotoError.unreadable }
            if let bytes = Self.encoded(image, as: .png), bytes.count <= limit {
                return .init(name: name, data: bytes)
            }
        }
        throw PhotoError.designSize
    }

    public static func preview(_ data: Data, size: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = thumbnail(source, size: size) else { return nil }
        return UIImage(cgImage: image)
    }

    private static func thumbnail(_ source: CGImageSource, size: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size,
        ] as CFDictionary)
    }

    private static func encoded(_ image: CGImage, as type: UTType) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
        let options: CFDictionary? = type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.89] as CFDictionary : nil
        CGImageDestinationAddImage(destination, image, options)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    enum PhotoError: LocalizedError {
        case unreadable, tooLarge, stillImage, designSize
        var errorDescription: String? {
            switch self {
            case .unreadable: "This photo couldn’t be opened."
            case .tooLarge: "This photo couldn’t be reduced to the 5 MB limit."
            case .stillImage: "Choose still images for a design review."
            case .designSize: "This design couldn’t be prepared within the 2 MB limit."
            }
        }
    }
}

struct ChatPhotoTile: View {
    let photo: WolfpackChatAttachment
    let palette: WolfpackPalette
    let read: (() async throws -> Data)?
    var event: String?
    var expanded = false
    var compact = false
    var previewHeight: CGFloat?
    let open: ((Data) -> Void)?

    @Environment(\.chatPhotoScope) private var scope
    @State private var loaded: LoadRequest?
    @State private var downloaded: Data?
    @State private var thumbnail: UIImage?
    @State private var failed = false
    @State private var attempt = 0

    private struct LoadRequest: Equatable {
        let id: String
        let attempt: Int
        let hasSource: Bool
        let key: ChatPhotoCache.Key?
        let size: Int
    }

    private var cacheKey: ChatPhotoCache.Key? {
        guard let scope, let event, let hash = photo.hash, read != nil else { return nil }
        return .init(pack: scope.pack, thread: scope.thread, event: event, hash: hash)
    }

    private var tileSize: CGSize {
        if compact { return CGSize(width: 54, height: 54) }
        guard expanded, let size = thumbnail?.size, size.width > 0, size.height > 0 else {
            return expanded ? CGSize(width: 176, height: 110) : CGSize(width: 91, height: 91)
        }
        let scale = min(216 / size.width, 156 / size.height)
        return CGSize(width: max(64, size.width * scale), height: max(56, size.height * scale))
    }

    var body: some View {
        let key = cacheKey
        let size = compact ? 162 : expanded || previewHeight != nil ? 520 : 330
        let request = LoadRequest(id: photo.id, attempt: attempt, hasSource: photo.data != nil || read != nil, key: key, size: size)
        Button {
            if failed { attempt += 1 }
            else if let data = photo.data ?? downloaded { open?(data) }
        } label: {
            Group {
                if let previewHeight {
                    Color.clear.frame(height: previewHeight)
                        .overlay { imageContent }
                } else {
                    imageContent.frame(width: tileSize.width, height: tileSize.height)
                }
            }
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(palette.line) }
        }
        .buttonStyle(.plain)
        .disabled(!failed && (thumbnail == nil || open == nil))
        .accessibilityLabel(failed ? "Retry loading " + photo.name : photo.name)
        .task(id: request) {
            if loaded == request, thumbnail != nil { return }
            loaded = nil
            downloaded = nil
            thumbnail = nil
            // A saved transcript can show the tile before the server is ready for downloads.
            guard request.hasSource else { return }
            failed = false
            do {
                if let scope, let key, let read {
                    let (data, image) = try await scope.cache.photo(key, size: size, read: read)
                    try Task.checkCancellation()
                    loaded = request
                    downloaded = data
                    thumbnail = image
                    return
                }
                let data: Data
                if let local = photo.data { data = local }
                else if let read { data = try await read() }
                else { throw WolfpackChatAttachment.PhotoError.unreadable }
                let image = await Task.detached(priority: .userInitiated) {
                    WolfpackChatAttachment.preview(data, size: size)
                }.value
                try Task.checkCancellation()
                guard let image else { throw WolfpackChatAttachment.PhotoError.unreadable }
                loaded = request
                thumbnail = image
                if photo.data == nil { downloaded = data }
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }

    @ViewBuilder private var imageContent: some View {
        if let thumbnail {
            Image(uiImage: thumbnail).resizable().aspectRatio(contentMode: expanded || previewHeight != nil ? .fit : .fill)
        } else if failed {
            Image(systemName: "arrow.clockwise").foregroundStyle(palette.quiet)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            WolfpackLoadingLine("Loading photo…", palette: palette)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
