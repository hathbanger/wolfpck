import SwiftUI
import XCTest
@testable import WolfpackUI

@MainActor final class ChatPresentationTests: XCTestCase {
    func testCompactDirectChatOpensFromPreviewAndSwitchesMembers() {
        let first = WolfpackMember(id: "a", name: "Juniper", color: "coral")
        let second = WolfpackMember(id: "b", name: "Moss", color: "mint")
        func chat(_ member: WolfpackMember, preview: Bool) -> some View {
            WolfpackChat(
                packName: "Studio", members: [first, second], member: member,
                entries: [.init(id: member.id, content: .reply(member, "Ready"))],
                personalWork: [], draft: .constant(.init()), chatSwitcherEnabled: !preview,
                showsChatDirectory: .constant(false), openWolfProfile: preview ? nil : {},
                actions: .init(selectMember: { _ in }, send: { _, _ in }, choosePack: {})
            )
            .environment(\.horizontalSizeClass, .compact)
        }

        let host = UIHostingController(rootView: chat(first, preview: true))
        let viewport = CGSize(width: 390, height: 800)
        XCTAssertGreaterThan(host.sizeThatFits(in: viewport).height, 0)
        host.rootView = chat(first, preview: false)
        XCTAssertGreaterThan(host.sizeThatFits(in: viewport).height, 0)
        host.rootView = chat(second, preview: false)
        XCTAssertGreaterThan(host.sizeThatFits(in: viewport).height, 0)
    }

    func testChatBodyLeavesSpaceForTheHeaderOnIPhone() {
        // The simulator can render a chat that exhausts the phone's 1 MiB main
        // stack. Each chained modifier copies this value in unoptimized builds.
        XCTAssertLessThan(MemoryLayout<WolfpackChat.Body>.stride, 4096)
    }
}
