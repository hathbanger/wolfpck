import Foundation
import XCTest
@testable import WolfpackKit

final class MobileNavigationTests: XCTestCase {
    func testAlphaAndRecentDestinationsAreScopedToTheirPack() throws {
        let json = """
        {"packs":[{"id":"delivery","name":"Delivery","paused":false,"alpha":{"member":"lead","thread":"chat-lead","name":"Harbor"},
        "contacts":[{"member":"lead","thread":"chat-lead","name":"Harbor"},{"member":"tr","thread":"chat-tr","name":"Triage"}], "groups":[{"thread":"group-old","name":"Old review"}]},
        {"id":"support","name":"Support","paused":true,"alpha":null,"contacts":[]}],
        "chief":{"pack":"chief-pack","thread":"chief-chat"},
        "recentChats":[{"pack":"support","packName":"Support","thread":"chat-tr","title":"Scout","preview":"Working"}]}
        """
        let received = try JSONDecoder().decode(MobileNavigation.self, from: Data(json.utf8))
        // The on-device directory cache must preserve the exact Pack/thread targets.
        let data = try JSONDecoder().decode(MobileNavigation.self, from: JSONEncoder().encode(received))
        let delivery = try XCTUnwrap(data.packs.first)
        let alpha = try XCTUnwrap(delivery.alpha)
        XCTAssertEqual(delivery.target(for: alpha), .init(pack:"delivery",thread:"chat-lead"))
        let oldGroup = try XCTUnwrap(delivery.groups?.first)
        XCTAssertEqual(delivery.target(for: oldGroup), .init(pack:"delivery",thread:"group-old"))
        XCTAssertFalse((data.recentChats ?? []).contains { $0.thread == oldGroup.thread })
        XCTAssertEqual(data.recentChats?.first?.target, .init(pack:"support",thread:"chat-tr"))
        XCTAssertEqual(data.chief, .init(pack:"chief-pack",thread:"chief-chat"))
        XCTAssertNil(data.packs[1].alpha)
    }

    func testActivityMatchesTheExactPackAndChatAndClearsWithAnEmptyUpdate() throws {
        let active = Data(#"{"activeChats":[{"pack":"support","thread":"agent-chat"}]}"#.utf8)
        let activity = try JSONDecoder().decode(MobileChatActivity.self, from: active)
        let target = CommandCenterHome.Target(pack: "support", thread: "agent-chat")
        XCTAssertTrue(activity.isWorking(target))
        XCTAssertFalse(activity.isWorking(.init(pack: "delivery", thread: "agent-chat")))
        XCTAssertFalse(activity.isWorking(.init(pack: "support", thread: "another-chat")))
        XCTAssertFalse(activity.isWorking(nil))
        let empty = Data(#"{"activeChats":[]}"#.utf8)
        XCTAssertFalse(try JSONDecoder().decode(MobileChatActivity.self, from: empty).isWorking(target))
    }

    func testLegacyDirectoryReturnsAllPacksWithoutGuessingAlpha() {
        let data = MobileNavigation(legacyPacks:[.init(id:"support",name:"Support",paused:1)])
        XCTAssertEqual(data.packs.first?.id,"support")
        XCTAssertEqual(data.packs.first?.paused,true)
        XCTAssertNil(data.packs.first?.alpha)
    }
}
