// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "WolfpackUI",
    platforms: [.iOS(.v17)],
    products: [.library(name: "WolfpackUI", targets: ["WolfpackUI"])],
    dependencies: [.package(path: "../WolfpackKit")],
    targets: [
        .target(name: "WolfpackUI", dependencies: ["WolfpackKit"], resources: [.process("Resources")]),
        .testTarget(name: "WolfpackUITests", dependencies: ["WolfpackUI", "WolfpackKit"])
    ]
)
