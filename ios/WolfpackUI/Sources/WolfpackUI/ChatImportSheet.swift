import AVFoundation
@preconcurrency import Photos
import PhotosUI
import SwiftUI
import WolfpackKit

struct ChatImportSheet<More: View>: View {
    let palette: WolfpackPalette
    let entries: [WolfpackChatEntry]
    let remaining: Int
    let read: ((String, String) async throws -> Data)?
    let canLinkPages: Bool
    let add: ([ChatImport.Item]) -> Void
    let link: (String) -> Void
    let close: () -> Void
    @ViewBuilder let more: () -> More

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var expanded = false
    @State private var height: CGFloat = 440
    @State private var extraHeight: CGFloat = 0
    @State private var recents: [PHAsset] = []
    @State private var selection: [PHAsset] = []
    @State private var permission = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    @State private var showLibrary = false
    @State private var library: [PhotosPickerItem] = []
    @State private var showFiles = false
    @State private var panel: Panel?
    @State private var camera: ClipCamera.Mode?
    @State private var problem: String?
    @State private var requestingCamera = false

    private enum Panel: String, Identifiable {
        case audio, files, canvases
        var id: String { rawValue }
    }

    private var tint: Color { palette.dark ? Color(red: 0.32, green: 0.69, blue: 0.85) : Color(red: 0.01, green: 0.39, blue: 0.56) }
    private var background: Color { palette.dark ? Color(red: 0.108, green: 0.116, blue: 0.13) : .white }
    private var ink: Color { palette.dark ? Color(white: 0.97) : Color(white: 0.1) }
    private var disabled: Bool { remaining < 1 || !selection.isEmpty }
    private var motion: Animation? { reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.88) }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(motion) { expanded.toggle() }
            } label: {
                Capsule().fill(ink.opacity(0.25)).frame(width: 35, height: 4)
                    .frame(maxWidth: .infinity, minHeight: 24).contentShape(Rectangle())
            }
            .accessibilityLabel(expanded ? "Fewer message actions" : "More message actions")
            ScrollView {
                VStack(spacing: 0) {
                    primary
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                    if expanded {
                        VStack(alignment: .leading, spacing: 0) {
                            separator
                            more().padding(.horizontal, 6).disabled(!selection.isEmpty)
                        }
                        .padding(.bottom, 20)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { extraHeight = $0 }
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(idealHeight: height + (expanded ? extraHeight : 0), maxHeight: height + (expanded ? extraHeight : 0))
        }
        .font(.callout)
        .buttonStyle(.plain)
        .foregroundStyle(ink)
        .tint(tint)
        .background(background, in: RoundedRectangle(cornerRadius: 37, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 37, style: .continuous).strokeBorder(ink.opacity(0.11), lineWidth: 0.5) }
        .clipShape(RoundedRectangle(cornerRadius: 37, style: .continuous))
        .frame(maxWidth: 540)
        .padding(8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Add to message")
        .accessibilityAction(.escape, close)
        .simultaneousGesture(DragGesture(minimumDistance: 24).onEnded { value in
            let delta = value.translation.height
            guard abs(delta) > abs(value.translation.width) * 1.4, !typeSize.isAccessibilitySize else { return }
            if delta < -38 { withAnimation(motion) { expanded = true } }
            if delta > 52 {
                if expanded { withAnimation(motion) { expanded = false } }
                else { close() }
            }
        })
        .task(id: scenePhase) { if scenePhase == .active { refreshRecents() } }
        .photosPicker(isPresented: $showLibrary, selection: $library, maxSelectionCount: max(1, remaining),
                      selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .onChange(of: library) { _, items in
            if !items.isEmpty { add(items.map(ChatImport.Item.library)) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): if !urls.isEmpty { add(urls.map(ChatImport.Item.file)) }
            case .failure(let error): problem = error.localizedDescription
            }
        }
        .sheet(item: $panel) { panel in
            switch panel {
            case .audio:
                AudioClipRecorder { add([.attachment($0)]) }
            case .files:
                recentFiles
            case .canvases:
                recentCanvases
            }
        }
        .fullScreenCover(item: $camera) { mode in
            ClipCamera(mode: mode) { result in
                camera = nil
                switch result {
                case .success(let item): if let item { add([item]) }
                case .failure(let error): problem = error.localizedDescription
                }
            }.ignoresSafeArea()
        }
        .alert("Can’t add attachment", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(problem ?? "") }
    }

    private var primary: some View {
        VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack { heading; Spacer(); libraryAction }
                VStack(alignment: .leading) { heading; libraryAction }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            if remaining == 0 {
                Text("Remove an attachment to add another.").font(.footnote).padding()
            } else {
                photoStrip
            }
            separator.padding(.top, 12)
            VStack(spacing: 0) {
                row("Record an Audio Clip", "mic") { panel = .audio }
                row("Record a Video Clip", "video") { openCamera(.video) }
                row("Upload a File", "doc") { showFiles = true }
            }.padding(.vertical, 6).disabled(disabled)
            separator
            VStack(spacing: 0) {
                if canLinkPages { row("Recent Canvases", "square.on.square") { panel = .canvases } }
                row("Recent Files", "square.3.layers.3d") { panel = .files }.disabled(remaining == 0)
            }.padding(.top, 6).padding(.bottom, 23).disabled(!selection.isEmpty)
        }
    }

    private var heading: some View {
        Text("Photos & Videos").font(.callout.bold()).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    private var libraryAction: some View {
        Button {
            if selection.isEmpty { showLibrary = true } else { add(selection.map(ChatImport.Item.recent)) }
        } label: {
            Text(selection.isEmpty ? "View Library" : "Add (\(selection.count))")
                .font(.callout.bold()).foregroundStyle(tint).frame(minHeight: 44).contentShape(Rectangle())
        }
        .disabled(remaining == 0)
    }

    private var separator: some View {
        Rectangle().fill(ink.opacity(0.14)).frame(height: 0.5)
    }

    private func row(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 17)).frame(width: 22).accessibilityHidden(true)
                Text(title).multilineTextAlignment(.leading)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
    }

    private var photoStrip: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 8) {
                Button { openCamera(.photo) } label: {
                    Image(systemName: "camera").font(.system(size: 21, weight: .medium))
                        .frame(width: 92, height: 92)
                        .overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(ink.opacity(0.16)) }
                        .contentShape(Rectangle())
                }
                .disabled(disabled)
                .accessibilityLabel("Take a Photo")
                ForEach(recents, id: \.localIdentifier) { asset in
                    let index = selection.firstIndex(of: asset)
                    Button {
                        if let index { selection.remove(at: index) }
                        else if selection.count < remaining { selection.append(asset) }
                        else { problem = WolfpackChatAttachment.ImportError.tooMany.localizedDescription }
                    } label: { MediaThumbnail(asset: asset, index: index, tint: tint) }
                    .accessibilityLabel(asset.mediaType == .video ? "Video" : "Photo")
                    .accessibilityValue(index.map { "Selected \($0 + 1)" } ?? asset.creationDate.map { WolfpackDate.label($0) } ?? "")
                    .accessibilityAddTraits(index == nil ? [] : .isSelected)
                }
                if permission == .notDetermined || permission == .limited {
                    Button {
                        if permission == .limited {
                            showLibrary = true
                        } else {
                            Task {
                                _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
                                refreshRecents()
                            }
                        }
                    } label: {
                        Label(permission == .limited ? "Choose More" : "Show Recents", systemImage: "photo.on.rectangle")
                            .font(.subheadline.weight(.medium)).padding(.horizontal, 16).frame(height: 92)
                            .background(ink.opacity(0.06), in: RoundedRectangle(cornerRadius: 22))
                    }.disabled(disabled)
                } else if recents.isEmpty {
                    Text(permission == .authorized ? "No recent photos or videos" : "Use View Library to choose photos and videos.")
                        .font(.subheadline).foregroundStyle(.secondary).frame(width: 200, alignment: .leading)
                }
            }
            .padding(.horizontal, 16)
        }
        .frame(height: 92)
        .scrollIndicators(.hidden)
    }

    private func refreshRecents() {
        permission = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        guard permission == .authorized || permission == .limited else {
            recents = []
            selection = []
            return
        }
        let options = PHFetchOptions()
        options.fetchLimit = 40
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.predicate = NSPredicate(format: "mediaType == %d OR mediaType == %d",
                                        PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
        let result = PHAsset.fetchAssets(with: options)
        recents = result.objects(at: IndexSet(integersIn: 0..<result.count))
        selection.removeAll { !recents.contains($0) }
    }

    private func openCamera(_ mode: ClipCamera.Mode) {
        guard !requestingCamera else { return }
        // A camera can offer still photos only. Assigning an unsupported media type
        // to UIImagePickerController raises an Objective-C exception.
        guard UIImagePickerController.isSourceTypeAvailable(.camera),
              UIImagePickerController.availableMediaTypes(for: .camera)?.contains(mode.mediaType) == true else {
            problem = mode == .photo
                ? "This camera can’t take photos. Use View Library to choose an existing photo."
                : "This camera can’t record video. Use View Library to choose an existing clip."
            return
        }
        requestingCamera = true
        Task {
            defer { requestingCamera = false }
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                problem = "Allow camera access for Wolfpack in Settings."
                return
            }
            if mode == .video, !(await AVAudioApplication.requestRecordPermission()) {
                problem = "Allow microphone access for Wolfpack in Settings to record video with sound."
                return
            }
            camera = mode
        }
    }

    private var recentFiles: some View {
        let files = read == nil ? [] : ChatImport.files(in: entries)
        return NavigationStack {
            List(files) { recent in
                Button {
                    if let read { add([.previous(recent, read)]) }
                } label: {
                    Label {
                        VStack(alignment: .leading) {
                            Text(recent.file.name).lineLimit(1).truncationMode(.middle)
                            Text(recent.file.detail).font(.caption).foregroundStyle(.secondary)
                        }
                    } icon: { Image(systemName: recent.file.icon) }
                }
            }
            .overlay {
                if files.isEmpty {
                    ContentUnavailableView("No Recent Files", systemImage: "doc",
                        description: Text("Files shared in this chat will appear here."))
                }
            }
            .navigationTitle("Recent Files").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { panel = nil } }
        }
    }

    private var recentCanvases: some View {
        let pages = ChatImport.canvases(in: entries)
        return NavigationStack {
            List {
                if !pages.isEmpty {
                    Section("Insert a link to a Wolfpage in this chat") {
                        ForEach(pages) { page in
                            Button { link(page.link) } label: { Label(page.title, systemImage: "doc.text") }
                        }
                    }
                }
            }
            .overlay {
                if pages.isEmpty {
                    ContentUnavailableView("No Recent Canvases", systemImage: "square.on.square",
                        description: Text("Wolfpages linked in this chat will appear here."))
                }
            }
            .navigationTitle("Recent Canvases").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { panel = nil } }
        }
    }
}

private struct MediaThumbnail: View {
    let asset: PHAsset
    let index: Int?
    let tint: Color
    @Environment(\.displayScale) private var scale
    @State private var thumbnail: UIImage?
    @State private var request: PHImageRequestID?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Rectangle().fill(.secondary.opacity(0.18))
                .overlay {
                    if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() }
                    else { Image(systemName: "photo") }
                }
                .frame(width: 92, height: 92)
                .clipShape(RoundedRectangle(cornerRadius: 22))
            Circle().fill(index == nil ? Color.black.opacity(0.2) : tint)
                .overlay { Circle().strokeBorder(.white, lineWidth: 2) }
                .overlay { if let index { Text("\(index+1)").font(.system(size: 13, weight: .bold)).foregroundStyle(.white) } }
                .frame(width: 20, height: 20).padding(6)
        }
        .overlay(alignment: .bottomTrailing) {
            if asset.mediaType == .video {
                Text(Duration.seconds(asset.duration).formatted(.time(pattern: .minuteSecond)))
                    .font(.caption2.monospacedDigit()).foregroundStyle(.white)
                    .padding(.horizontal, 5).padding(.vertical, 2).background(.black.opacity(0.65), in: Capsule()).padding(6)
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: 22))
        .onAppear {
            let options = PHImageRequestOptions()
            options.deliveryMode = .opportunistic
            options.resizeMode = .fast
            request = PHImageManager.default().requestImage(for: asset,
                targetSize: CGSize(width: 92 * scale, height: 92 * scale), contentMode: .aspectFill, options: options) { image, _ in
                    if let image { Task { @MainActor in thumbnail = image } }
                }
        }
        .onDisappear {
            if let request { PHImageManager.default().cancelImageRequest(request) }
        }
    }
}
