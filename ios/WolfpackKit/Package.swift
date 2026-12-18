// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "WolfpackKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "WolfpackKit", targets: ["WolfpackKit"])],
    targets: [
        .target(name: "WolfpackKit"),
        .testTarget(name: "WolfpackKitTests", dependencies: ["WolfpackKit"]),
    ]
)
