import XCTest
@testable import WolfpackKit

final class PackDenTests: XCTestCase {
    private func directory(recents: String = "[]") throws -> MobileNavigation {
        try JSONDecoder().decode(MobileNavigation.self, from: Data("""
        {"packs":[
         {"id":"quiet","name":"Archive","contacts":[{"member":"q","thread":"tq","name":"Quill"}],"groups":[]},
         {"id":"busy","name":"Field","contacts":[{"member":"b1","thread":"tb1","name":"Ash"},{"member":"b2","thread":"tb2","name":"Birch"}]},
         {"id":"needy","name":"Studio","alpha":{"member":"n1","thread":"tn1","name":"Juniper"},
          "contacts":[{"member":"n1","thread":"tn1","name":"Juniper"},{"member":"n2","thread":"tn2","name":"Moss"}],
          "groups":[{"thread":"g1","name":"Launch"}]}],
         "recentChats":\(recents)}
        """.utf8))
    }

    private func home(running: Int = 1) throws -> CommandCenterHome {
        try JSONDecoder().decode(CommandCenterHome.self, from: Data("""
        {"packs":[{"id":"quiet","name":"Archive","paused":false,"running":0,"queued":0,"needsOwner":0},
          {"id":"busy","name":"Field","paused":false,"running":\(running),"queued":0,"needsOwner":0},
          {"id":"needy","name":"Studio","paused":false,"running":0,"queued":0,"needsOwner":1}],
         "deck":{"items":[],"cleared":[],"superseded":[]},"upcoming":[],"outcomes":[],
         "work":[{"id":"w","pack":"busy","packName":"Field","thread":"tb2","agent":"Birch","avatarKey":"b2","title":"Tidy","state":"running","at":1000}],
         "mobileWork":{"decisions":[{"id":"d","pack":"needy","packName":"Studio","agent":"Moss","task":"t","thread":"tn2","event":"e",
            "title":"Ship it?","detail":"","state":"waiting_for_input","at":2000}],
          "finished":[{"id":"f","pack":"quiet","packName":"Archive","thread":"tq","event":"fe","agent":"Quill","title":"Filed notes","result":"","at":3000}]}}
        """.utf8))
    }

    func testPacksThatNeedYouLeadAndTheWolfAskingComesForward() throws {
        let dens = try PackDen.dens(in: directory(), home: home(), now: Date(timeIntervalSince1970: 10))
        XCTAssertEqual(dens.map(\.id), ["needy", "busy", "quiet"])
        XCTAssertEqual(dens[0].wolves.map(\.contact.name), ["Moss", "Juniper"])
        XCTAssertEqual(dens[0].wolves.map(\.state), [.asking, .resting])
        XCTAssertTrue(dens[0].wolves[1].isAlpha)
        XCTAssertEqual(dens[0].lines.first?.target, .init(pack: "needy", thread: "tn2", event: "e"))
        XCTAssertEqual(dens[1].wolves.map(\.state), [.working, .resting])
        XCTAssertEqual(dens[2].lines.first?.kind, .finished)
        XCTAssertEqual(dens.map(\.status), ["1 needs you", "1 working", "Resting"])
        let briefing = PackDen.briefing(dens)
        XCTAssertEqual(briefing.title, "1 thing needs you")
        XCTAssertEqual(briefing.detail, "Waiting in Studio. 1 working in Field.")
    }

    func testAWolfIsNotCalledRestingWhenItsWorkMayBeMissing() throws {
        let capped = try PackDen.dens(in: directory(), home: home(running: 3), now: Date(timeIntervalSince1970: 10))
        XCTAssertEqual(capped[1].wolves.map(\.state), [.working, .unknown])
        let offline = try PackDen.dens(in: directory(), home: nil)
        XCTAssertTrue(offline.flatMap(\.wolves).allSatisfy { $0.state == .unknown })
        XCTAssertEqual(offline.map(\.status), ["", "", ""])
    }

    func testPinnedChatsLeadTheListAndSurviveLeavingTheRecentWindow() throws {
        let recents = """
        [{"pack":"busy","packName":"Field","thread":"tb1","title":"Ash","at":9,"avatarKey":"b1"},
         {"pack":"needy","packName":"Studio","thread":"tn2","title":"Moss","at":8,"avatarKey":"n2"}]
        """
        let list = try directory(recents: recents).chatList(pins: ["needy": ["n2", "g1", "archived"], "quiet": ["q"], "busy": ["n2"]])
        XCTAssertEqual(list.pinned.map(\.title), ["Moss", "Launch", "Quill"])
        XCTAssertEqual(list.recent.map(\.title), ["Ash"])
        XCTAssertEqual(list.pinned.map(\.pinID), ["n2", "g1", "q"])
        XCTAssertEqual(list.pinned[1].target, .init(pack: "needy", thread: "g1"))
    }
}
