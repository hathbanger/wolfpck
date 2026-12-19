import Foundation
import XCTest
@testable import WolfpackKit

final class GroupRoomsTests: XCTestCase {
    private func raw(_ json: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    }

    func testDecodesSettingsAndGuestsFromSnapshot() throws {
        let value = try raw("""
        {
          "groupSettings": [
            {"thread":"g1","format":"roundtable"},
            {"thread":"g2","format":"work","hint":"Work session: Dibs splits each ask."},
            {"thread":"g3","format":"someday"},
            {"thread":"g4","format":"office_hours"},
            {"format":"open"}
          ],
          "groupGuests": [
            {"id":"s1","thread":"g1","label":"Scout","trust":"lead","disclosure":"open","state":"seated",
             "name":"Atlas","agent":"agt_1","source":"agent-key","created":1765800000000,"seated":1765800001000,
             "seen":1765800002000,"status":"Reading the brief"},
            {"id":"s2","thread":"g1","label":"Helper","trust":"advisor","disclosure":"guarded","state":"invited",
             "name":null,"agent":null,"source":null,"created":1765800003000,"seated":null,"seen":null,"status":null},
            {"id":"s3","thread":"g1","label":"Gone","trust":"source","disclosure":"guarded","state":"closed","created":1},
            {"id":"s4","thread":"g2","label":"Odd","trust":"overlord","disclosure":"secret","state":"waiting"},
            {"thread":"g2","label":"No id"}
          ]
        }
        """)
        let snapshot = PackSnapshot(rev: 1, agents: [], threads: [], events: [], tasks: [], cards: [], raw: value)
        let rooms = snapshot.groupRooms
        XCTAssertEqual(rooms.format("g1"), .roundtable)
        XCTAssertEqual(rooms.format("g2"), .work)
        XCTAssertEqual(rooms.format("g3"), .open)
        XCTAssertEqual(rooms.format("g4"), .officeHours)
        XCTAssertEqual(rooms.hint("g2"), "Work session: Dibs splits each ask.")
        XCTAssertEqual(rooms.hint("g4"), GroupFormat.officeHours.hint)
        XCTAssertEqual(rooms.format("missing"), .open)
        XCTAssertEqual(rooms.guests.map(\.id), ["s1", "s2", "s3", "s4"])
        XCTAssertEqual(rooms.guests(in: "g1").map(\.id), ["s1", "s2"])

        let seated = rooms.guests[0]
        XCTAssertEqual(seated.displayName, "Atlas")
        XCTAssertEqual(seated.trust, .lead)
        XCTAssertEqual(seated.disclosure, .open)
        XCTAssertEqual(seated.state, .seated)
        XCTAssertEqual(seated.status, "Reading the brief")
        XCTAssertEqual(seated.seen, 1765800002000)

        let invited = rooms.guests[1]
        XCTAssertEqual(invited.displayName, "Helper")
        XCTAssertEqual(invited.state.label, "Invited")
        XCTAssertNil(invited.status)

        let odd = rooms.guests[3]
        XCTAssertEqual(odd.trust, .source)
        XCTAssertEqual(odd.disclosure, .guarded)
        XCTAssertEqual(odd.state, .seated)
    }

    func testMissingKeysMeanOpenFloorAndNoGuests() {
        let rooms = GroupRooms(raw: .object([:]))
        XCTAssertEqual(rooms.format("g1"), .open)
        XCTAssertTrue(rooms.guests.isEmpty)
    }

    func testDecodesInvitationWithAndWithoutPublicAddress() throws {
        let reachable = try JSONDecoder().decode(GroupGuestInvitation.self, from: Data("""
        {"id":"s1","code":"abc","label":"Scout","trust":"advisor","disclosure":"guarded",
         "url":"https://example.test/v1/rooms/p/s1","prompt":"You are invited"}
        """.utf8))
        XCTAssertTrue(reachable.isReachable)
        XCTAssertEqual(reachable.prompt, "You are invited")

        let local = try JSONDecoder().decode(GroupGuestInvitation.self, from: Data("""
        {"id":"s2","code":"def","label":"Scout","trust":"lead","disclosure":"open","url":null,"prompt":null}
        """.utf8))
        XCTAssertFalse(local.isReachable)
        XCTAssertNil(local.url)
        XCTAssertEqual(local.trust, .lead)
    }

    func testOutsideAgentMessagesKeepTheirSender() throws {
        let wire = """
        [
          {"id":"a","thread":"g1","author":"guest:s1","kind":"text","at":1,
           "body":{"text":"Here is the plan.","guest":"Atlas (outside agent)","guestSeat":"s1"}},
          {"id":"b","thread":"g1","author":"guest:s2","kind":"text","at":2,"body":{"text":"No name."}},
          {"id":"c","thread":"g1","author":"rook","kind":"text","at":3,"body":{"text":"A member."}}
        ]
        """
        let events = try JSONDecoder().decode([ChatEvent].self, from: Data(wire.utf8))
        XCTAssertEqual(events[0].outsideAgentName, "Atlas")
        XCTAssertEqual(events[1].outsideAgentName, "Outside agent")
        XCTAssertNil(events[2].outsideAgentName)

        let snapshot = PackSnapshot(rev: 1, agents: [], threads: [], events: Array(events.prefix(1)),
                                    tasks: [], cards: [], raw: .object([:]))
        XCTAssertEqual(RecentChatMessage.latest(in: snapshot, threads: ["g1"])["g1"]?.sender, "Atlas")
    }

    func testFormatAndTrustCopyMatchesDesktop() {
        XCTAssertEqual(GroupFormat.allCases.map(\.label), ["Open floor", "Roundtable", "Work session", "Review", "Debate", "Brainstorm", "Standup", "Office hours", "Build"])
        XCTAssertEqual(GroupFormat.allCases.map(\.rawValue), ["open", "roundtable", "work", "review", "debate", "brainstorm", "standup", "office_hours", "build"])
        XCTAssertEqual(GroupGuestTrust.allCases.map(\.label), ["Lead", "Advisor", "Source"])
        XCTAssertEqual(GroupGuestDisclosure.allCases.map(\.label), ["Guarded", "Open"])
    }
}
