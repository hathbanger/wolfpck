import AVKit
import SwiftUI
import UniformTypeIdentifiers

struct ClipCamera: UIViewControllerRepresentable {
    enum Mode: String, Identifiable {
        case photo, video
        var id: String { rawValue }
        var mediaType: String { self == .photo ? UTType.image.identifier : UTType.movie.identifier }
    }
    let mode: Mode
    let finish: (Result<ChatImport.Item?, Error>) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [mode.mediaType]
        picker.cameraCaptureMode = mode == .photo ? .photo : .video
        picker.videoMaximumDuration = 30
        picker.videoQuality = .typeMedium
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let finish: (Result<ChatImport.Item?, Error>) -> Void
        init(finish: @escaping (Result<ChatImport.Item?, Error>) -> Void) { self.finish = finish }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(.success(nil)) }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(Result {
                if let url = info[.mediaURL] as? URL { return .movie(try ImportedMovie(copying: url)) }
                if let photo = info[.originalImage] as? UIImage, let data = photo.jpegData(compressionQuality: 0.94) {
                    return .photo(data)
                }
                throw WolfpackChatAttachment.ImportError.unreadable
            })
        }
    }
}

struct AudioClipRecorder: View {
    let attach: (WolfpackChatAttachment) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var recorder: AVAudioRecorder?
    @State private var previousCategory: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    @State private var clip: WolfpackChatAttachment?
    @State private var error: String?
    @State private var asking = false
    @State private var duration = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 22) {
                if let clip, let data = clip.data {
                    ChatClipPlayer(data: data, fileExtension: "m4a")
                        .frame(maxHeight: 180)
                    Button("Record Again") { self.clip = nil }
                } else {
                    Image(systemName: recorder == nil ? "mic" : "waveform")
                        .font(.system(size: 42)).foregroundStyle(.secondary)
                    Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                        .font(.largeTitle.monospacedDigit())
                    Button(recorder == nil ? "Start Recording" : "Stop Recording",
                           systemImage: recorder == nil ? "record.circle" : "stop.circle.fill") {
                        if recorder == nil { Task { await start() } } else { stop() }
                    }
                    .buttonStyle(.borderedProminent).tint(.red).disabled(asking)
                }
                if let error { Text(error).font(.footnote).multilineTextAlignment(.center) }
            }
            .padding()
            .navigationTitle("Record an Audio Clip").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { if let clip { attach(clip) } }.disabled(clip == nil)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(recorder != nil || asking)
        .onChange(of: phase) { _, state in if state == .background { stop() } }
        .task(id: recorder?.url) {
            guard let recorder else { return }
            while recorder.isRecording {
                duration = Int(recorder.currentTime)
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
            }
            if self.recorder === recorder { stop() }
        }
        .onDisappear { asking = false; stop(discard: true) }
    }

    private func start() async {
        guard recorder == nil, !asking else { return }
        asking = true
        defer { asking = false }
        error = nil
        guard await AVAudioApplication.requestRecordPermission() else {
            error = "Allow microphone access for Wolfpack in Settings."
            return
        }
        guard asking, phase != .background else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        let session = AVAudioSession.sharedInstance()
        previousCategory = (session.category, session.mode, session.categoryOptions)
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let recording = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96000,
            ])
            guard recording.record(forDuration: 300) else { throw WolfpackChatAttachment.ImportError.unreadable }
            recorder = recording
        } catch {
            try? FileManager.default.removeItem(at: url)
            endSession()
            self.error = "Recording couldn’t start. Check the microphone and try again."
        }
    }

    private func stop(discard: Bool = false) {
        guard let recorder else { return }
        recorder.stop()
        self.recorder = nil
        duration = 0
        endSession()
        defer { try? FileManager.default.removeItem(at: recorder.url) }
        guard !discard else { return }
        do {
            let data = try Data(contentsOf: recorder.url)
            guard !data.isEmpty else { throw WolfpackChatAttachment.ImportError.unreadable }
            clip = .init(name: "Audio clip.m4a", type: "audio/mp4", data: data)
        } catch { self.error = error.localizedDescription }
    }

    private func endSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        if let (category, mode, options) = previousCategory {
            try? session.setCategory(category, mode: mode, options: options)
            previousCategory = nil
        }
    }
}

struct ChatClipPlayer: View {
    let data: Data
    let fileExtension: String
    @State private var player: AVPlayer?
    @State private var url: URL?
    @State private var failed = false

    var body: some View {
        Group {
            if let player { VideoPlayer(player: player) }
            else if failed { Text("Couldn’t open this clip.") }
            else { ProgressView() }
        }
        .onAppear {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(fileExtension)
            do {
                try data.write(to: file, options: [.atomic, .completeFileProtection])
                url = file
                player = AVPlayer(url: file)
            } catch { failed = true }
        }
        .onDisappear {
            player?.pause()
            player = nil
            if let url { try? FileManager.default.removeItem(at: url) }
            url = nil
        }
    }
}
