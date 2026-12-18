import XCTest
@testable import WolfpackKit

final class ServerConfigTests: XCTestCase {
    func testBundledServerUsesBuildSettings() {
        let config = ServerConfig.bundled(["WolfpackServerHost": "api.example.test", "WolfpackPasskeyDomain": "example.test"])
        XCTAssertEqual(config.api.absoluteString, "https://api.example.test")
        XCTAssertEqual(config.passkeyOrigin, "https://example.test")
        XCTAssertEqual(config.rpId, "example.test")
    }

    func testBundledServerUsesHostForPasskeysWithoutDomain() {
        let config = ServerConfig.bundled(["WolfpackServerHost": "wolfpack.example.test", "WolfpackPasskeyDomain": ""])
        XCTAssertEqual(config.rpId, "wolfpack.example.test")
        XCTAssertEqual(config.passkeyOrigin, "https://wolfpack.example.test")
    }

    func testUnconfiguredBuildTargetsLocalServer() {
        let config = ServerConfig.bundled(["WolfpackServerHost": "", "WolfpackPasskeyDomain": ""])
        XCTAssertEqual(config.api.absoluteString, "http://localhost:4318")
        XCTAssertEqual(ServerConfig.bundled([:]).rpId, "localhost")
    }
}
