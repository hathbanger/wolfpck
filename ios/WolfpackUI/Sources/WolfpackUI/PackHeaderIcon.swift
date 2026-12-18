import SwiftUI
import WebKit

/// The renderer already serves every Game Icon selected on desktop as a static SVG.
public struct PackHeaderIcon: View {
    public init(url: URL?, size: Int = 22) {
        self.url = url
        self.size = size
    }

    let url: URL?
    let size: Int
    @Environment(\.colorScheme) private var colorScheme
    @State private var loaded: LoadedIcon?

    private struct LoadedIcon {
        let url: URL
        let image: String
    }

    public var body: some View {
        Group {
            if let loaded, loaded.url == url {
                StaticSVGIcon(image: loaded.image, inverted: colorScheme == .dark, size: size)
                    .equatable()
                    .id(loaded.image)
            } else {
                Image(systemName: "square.grid.2x2").font(.system(size: CGFloat(size - 2)))
            }
        }
        .frame(width: CGFloat(size), height: CGFloat(size))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task(id: url) {
            guard let url else { return }
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            let session = URLSession(configuration: config)
            defer { session.finishTasksAndInvalidate() }
            guard let (data, response) = try? await session.data(for: URLRequest(url: url, timeoutInterval: 8)),
                  !Task.isCancelled, let http = response as? HTTPURLResponse,
                  http.statusCode == 200, http.url == url, http.mimeType == "image/svg+xml",
                  data.count <= 64 * 1024 else { return }
            loaded = LoadedIcon(url: url, image: data.base64EncodedString())
        }
    }
}

private struct StaticSVGIcon: UIViewRepresentable, Equatable {
    let image: String
    let inverted: Bool
    let size: Int

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        // Treat the bytes as an inert image, not an SVG document. The document may not load any remote resources.
        view.loadHTMLString("""
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
            <body style="margin:0"><img width="\(size)" height="\(size)" style="filter:invert(\(inverted ? 1 : 0))"
                src="data:image/svg+xml;base64,\(image)" alt=""></body>
            """, baseURL: nil)
    }
}
