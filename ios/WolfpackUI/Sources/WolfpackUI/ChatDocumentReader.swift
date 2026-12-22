import PDFKit
import SwiftUI
import UniformTypeIdentifiers

struct ChatDocumentReader: View {
    let file: WolfpackChatAttachment
    let palette: WolfpackPalette
    let read: (() async throws -> Data)?
    let close: () -> Void

    @State private var downloaded: Data?
    @State private var error: String?
    @State private var attempt = 0
    @State private var exporting = false
    @State private var exportError: String?
    @State private var pdf: PDFDocument?
    private var data: Data? { file.data ?? downloaded }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                Image(systemName: file.icon).foregroundStyle(palette.accent).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name).lineLimit(1).truncationMode(.middle)
                        .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    if !file.detail.isEmpty {
                        Text(file.detail).font(WolfpackType.font(11, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                    }
                }
                Spacer(minLength: 0)
                if data != nil {
                    control("Save to Files", icon: "square.and.arrow.down") {
                        exportError = nil
                        exporting = true
                    }
                }
                control("Close file", icon: "xmark", action: close)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .frame(minHeight: 56)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            if let exportError {
                Text(exportError).font(.footnote).foregroundStyle(palette.quiet)
                    .padding(12)
            }
            if let error {
                VStack(spacing: 10) {
                    Text(error).multilineTextAlignment(.center)
                    Button("Retry loading file") { attempt += 1 }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                }
                .padding(22)
            } else if let data {
                preview(data)
            } else {
                WolfpackLoadingLine("Opening file…", palette: palette).padding(20)
            }
        }
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.canvas)
        .task(id: attempt) {
            if let data {
                if file.isPDF { pdf = PDFDocument(data: data) }
                return
            }
            error = nil
            do {
                guard let read else { throw WolfpackChatAttachment.ImportError.unreadable }
                let bytes = try await read()
                try Task.checkCancellation()
                if file.isPDF { pdf = PDFDocument(data: bytes) }
                downloaded = bytes
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
        .fileExporter(isPresented: $exporting, document: data.map(AttachmentExport.init),
                      contentType: file.exportType, defaultFilename: file.name) { result in
            if case .failure(let problem) = result { exportError = problem.localizedDescription }
        }
    }

    @ViewBuilder private func preview(_ data: Data) -> some View {
        if file.isClip {
            ChatClipPlayer(data: data, fileExtension: file.fileExtension)
        } else if file.isPDF {
            if let document = pdf, !document.isLocked, document.pageCount > 0 {
                AttachmentPDF(document: document, background: UIColor(palette.canvas))
            } else {
                Text("Preview is unavailable for this PDF.").padding(20)
            }
        } else if let text = String(data: data, encoding: .utf8) {
            let excerpt = String(text.prefix(50_000))
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if excerpt.isEmpty {
                        Text("This file is empty.").foregroundStyle(palette.quiet)
                    } else if file.isMarkdown {
                        ChatMessageText(text: excerpt, markdown: true, selectable: true, palette: palette)
                    } else {
                        Text(verbatim: excerpt)
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .textSelection(.enabled)
                    }
                    if excerpt != text {
                        Text("Save to Files for the full document.").foregroundStyle(palette.quiet)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(18)
            }
        } else {
            Text("Save to Files to open this document.").padding(20)
        }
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

private struct AttachmentPDF: UIViewRepresentable {
    let document: PDFDocument
    let background: UIColor

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.displayMode = .singlePageContinuous
        view.autoScales = true
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        view.backgroundColor = background
        if view.document !== document { view.document = document }
    }
}

struct AttachmentExport: FileDocument {
    static let readableContentTypes = WolfpackChatAttachment.exportTypes
    let data: Data

    init(_ data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else {
            throw WolfpackChatAttachment.ImportError.unreadable
        }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
