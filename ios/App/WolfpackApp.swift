import SwiftUI
import WolfpackKit

@main
struct WolfpackApp: App {
    @UIApplicationDelegateAdaptor(NotificationDelegate.self) private var notifications
    @State private var model = makeModel()

    @MainActor private static func makeModel() -> AppModel {
        #if DEBUG && targetEnvironment(simulator)
        if let port = UInt16(ProcessInfo.processInfo.environment["WOLFPACK_SHARE_PROOF_PORT"] ?? ""), port > 0,
           let url = URL(string: "http://127.0.0.1:\(port)") {
            var config = ServerConfig.production
            config.api = url
            return AppModel(client: WolfpackClient(config: config, store: MemoryTokenStore()))
        }
        #endif
        return AppModel()
    }

    var body: some Scene {
        WindowGroup {
            SessionGate(model: model)
                .task { await model.prepareSession() }
                .onOpenURL { model.open($0) }
        }
    }
}
