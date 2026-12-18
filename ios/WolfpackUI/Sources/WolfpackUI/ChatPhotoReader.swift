import SwiftUI
import UIKit

struct ChatPhotoGallery: View {
    let files: [WolfpackChatAttachment]
    let palette: WolfpackPalette
    let read: (WolfpackChatAttachment) -> (() async throws -> Data)?
    let close: () -> Void

    @State private var index: Int
    @State private var originals: [String: Data]

    init(files: [WolfpackChatAttachment], opened: WolfpackChatAttachment, data: Data, palette: WolfpackPalette,
         read: @escaping (WolfpackChatAttachment) -> (() async throws -> Data)?, close: @escaping () -> Void) {
        self.files = files.isEmpty ? [opened] : files
        self.palette = palette
        self.read = read
        self.close = close
        _index = State(initialValue: files.firstIndex { $0.id == opened.id } ?? 0)
        _originals = State(initialValue: [opened.id: data])
    }

    var body: some View {
        let file = files[index]
        ChatPhotoReader(file: file, original: originals[file.id] ?? file.data, palette: palette,
                        load: {
                            guard let read = read(file) else { throw WolfpackChatAttachment.PhotoError.unreadable }
                            let data = try await read()
                            try Task.checkCancellation()
                            originals[file.id] = data
                            return data
                        },
                        navigation: files.count > 1 ? .init(index: index, count: files.count, move: move) : nil,
                        close: close)
            .id(file.id)
    }

    private func move(_ step: Int) {
        let next = index + step
        if files.indices.contains(next) { index = next }
    }
}

private struct PhotoNavigation {
    let index: Int
    let count: Int
    let move: (Int) -> Void
}

private struct ChatPhotoReader: View {
    let file: WolfpackChatAttachment
    let original: Data?
    let palette: WolfpackPalette
    let load: () async throws -> Data
    let navigation: PhotoNavigation?
    let close: () -> Void

    @State private var image: UIImage?
    @State private var attempted = 0
    @State private var loadError: String?
    @State private var zoomed = false
    @State private var zoomRequest = 0
    @State private var exporting = false
    @State private var exportError: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Image(systemName: "photo").foregroundStyle(palette.accent).accessibilityHidden(true)
                Text(file.name)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if image != nil {
                    control(zoomed ? "Fit photo" : "Zoom in", icon: zoomed ? "minus.magnifyingglass" : "plus.magnifyingglass") {
                        zoomRequest += 1
                    }
                }
                if original != nil {
                    control("Save photo to Files", icon: "square.and.arrow.down") {
                        exportError = nil
                        exporting = true
                    }
                }
                control("Close photo", icon: "xmark", action: close)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .frame(minHeight: 54)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            if let exportError {
                Text(exportError).font(.footnote).foregroundStyle(palette.quiet)
                    .padding(12)
            }
            if let image {
                ChatPhotoZoom(image: image, name: file.name, request: zoomRequest, browse: navigation?.move, zoomed: $zoomed)
                    .padding(12)
            } else {
                Group {
                    if let loadError {
                        VStack(spacing: 8) {
                            Text(loadError).foregroundStyle(palette.quiet)
                            if original == nil {
                                Button("Retry photo") { attempted += 1 }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(palette.accent)
                                    .frame(minHeight: 44)
                            }
                        }
                        .multilineTextAlignment(.center)
                    } else {
                        WolfpackLoadingLine("Opening photo…", palette: palette)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if let navigation {
                photoControls(navigation)
            }
        }
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.canvas)
        .task(id: attempted) {
            loadError = nil
            do {
                let bytes: Data
                if let original { bytes = original }
                else { bytes = try await load() }
                let decoded = await Task.detached(priority: .userInitiated) {
                    WolfpackChatAttachment.preview(bytes, size: 2600)
                }.value
                try Task.checkCancellation()
                if let decoded { image = decoded }
                else { loadError = WolfpackChatAttachment.PhotoError.unreadable.localizedDescription }
            } catch {
                if !Task.isCancelled { loadError = "This photo couldn’t be downloaded." }
            }
        }
        .fileExporter(isPresented: $exporting, document: original.map(AttachmentExport.init),
                      contentType: file.exportType, defaultFilename: file.name) { result in
            if case .failure(let error) = result { exportError = error.localizedDescription }
        }
    }

    private func photoControls(_ navigation: PhotoNavigation) -> some View {
        HStack(spacing: 8) {
            control("Previous photo", icon: "chevron.left") { navigation.move(-1) }
                .disabled(navigation.index == 0)
                .opacity(navigation.index == 0 ? 0.35 : 1)
            Text("\(navigation.index + 1) of \(navigation.count)")
                .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(palette.quiet)
                .accessibilityLabel("Photo \(navigation.index + 1) of \(navigation.count)")
            control("Next photo", icon: "chevron.right") { navigation.move(1) }
                .disabled(navigation.index == navigation.count - 1)
                .opacity(navigation.index == navigation.count - 1 ? 0.35 : 1)
        }
        .padding(.horizontal, 4)
        .background(palette.surface, in: Capsule())
        .overlay { Capsule().strokeBorder(palette.line).allowsHitTesting(false) }
        .padding(.bottom, 10)
    }

    private func control(_ label: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct ChatPhotoZoom: UIViewRepresentable {
    let image: UIImage
    let name: String
    let request: Int
    let browse: ((Int) -> Void)?
    @Binding var zoomed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> PhotoScrollView { PhotoScrollView(image: image, name: name) }

    func updateUIView(_ view: PhotoScrollView, context: Context) {
        let binding = $zoomed
        view.zoomDidChange = { zoomed in
            if binding.wrappedValue != zoomed { binding.wrappedValue = zoomed }
        }
        view.browse = browse
        view.animateZoom = !reduceMotion
        if view.lastRequest != request {
            view.lastRequest = request
            view.toggleZoom(at: nil)
        }
    }
}

private final class PhotoScrollView: UIScrollView, UIScrollViewDelegate {
    private let photo: UIImageView
    private var viewport = CGSize.zero
    private lazy var nextPhoto = photoSwipe(.left)
    private lazy var previousPhoto = photoSwipe(.right)
    var lastRequest = 0
    var animateZoom = true
    var zoomDidChange: ((Bool) -> Void)?
    var browse: ((Int) -> Void)? {
        didSet { updateNavigationGestures() }
    }

    init(image: UIImage, name: String) {
        photo = UIImageView(image: image)
        super.init(frame: .zero)
        delegate = self
        maximumZoomScale = 6
        accessibilityIdentifier = "chat-photo-viewport"
        contentInsetAdjustmentBehavior = .never
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        photo.isAccessibilityElement = true
        photo.accessibilityLabel = name
        photo.accessibilityTraits = .image
        addSubview(photo)
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
        doubleTap.numberOfTapsRequired = 2
        addGestureRecognizer(doubleTap)
        addGestureRecognizer(nextPhoto)
        addGestureRecognizer(previousPhoto)
        updateNavigationGestures()
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0, bounds.size != viewport,
              let size = photo.image?.size, size.width > 0, size.height > 0 else { return }
        viewport = bounds.size
        setZoomScale(minimumZoomScale, animated: false)
        let scale = min(viewport.width / size.width, viewport.height / size.height)
        photo.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
        contentSize = photo.frame.size
        centerPhoto()
        contentOffset = CGPoint(x: -contentInset.left, y: -contentInset.top)
        DispatchQueue.main.async { [weak self] in self?.reportZoom() }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }

    func scrollViewDidZoom(_ scrollView: UIScrollView) { centerPhoto() }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        reportZoom()
    }

    private var isZoomed: Bool { zoomScale > minimumZoomScale + 0.01 }

    private func reportZoom() {
        updateNavigationGestures()
        zoomDidChange?(isZoomed)
    }

    private func updateNavigationGestures() {
        let canBrowse = browse != nil && !isZoomed
        nextPhoto.isEnabled = canBrowse
        previousPhoto.isEnabled = canBrowse
        panGestureRecognizer.isEnabled = !canBrowse
    }

    private func photoSwipe(_ direction: UISwipeGestureRecognizer.Direction) -> UISwipeGestureRecognizer {
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(photoSwiped))
        swipe.direction = direction
        return swipe
    }

    @objc private func photoSwiped(_ swipe: UISwipeGestureRecognizer) {
        if !isZoomed { browse?(swipe.direction == .left ? 1 : -1) }
    }

    private func centerPhoto() {
        let x = max(0, (bounds.width - photo.frame.width) / 2)
        let y = max(0, (bounds.height - photo.frame.height) / 2)
        let centered = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
        if contentInset != centered { contentInset = centered }
    }

    @objc private func doubleTapped(_ recognizer: UITapGestureRecognizer) {
        toggleZoom(at: recognizer.location(in: photo))
    }

    func toggleZoom(at location: CGPoint?) {
        guard !photo.bounds.isEmpty else { return }
        if isZoomed {
            setZoomScale(minimumZoomScale, animated: animateZoom)
        } else {
            let width = bounds.width / 2.5
            let height = bounds.height / 2.5
            let center = location ?? CGPoint(x: photo.bounds.midX, y: photo.bounds.midY)
            zoom(to: CGRect(x: center.x - width / 2, y: center.y - height / 2, width: width, height: height),
                 animated: animateZoom)
        }
        if !animateZoom { DispatchQueue.main.async { [weak self] in self?.reportZoom() } }
    }
}
