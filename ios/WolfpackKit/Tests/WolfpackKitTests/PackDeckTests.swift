import Foundation
import XCTest
@testable import WolfpackKit

final class PackDeckTests: XCTestCase {
    func testDecodesDeckItemsAndRecentlyCleared() throws {
        let json = """
        {
          "items": [
            {"root":"r1","task":"t1","thread":"h1","agent":{"id":"a1","name":"Cairn"},"state":"blocked","kind":"decide",
             "fromOwner":true,"ask":"Ship the release notes","reason":"Needs a decision","said":"",
             "refs":[{"url":"https://github.com/o/r/pull/7","label":"PR #7","state":"Open"}],"at":1765800000000},
            {"root":"r2","task":"t2","thread":"h2","agent":{"id":"a2","name":"Iris"},"state":"waiting_for_input","kind":"question",
             "fromOwner":false,"ask":"Tidy docs","reason":"Waiting","said":"Which folder?","refs":[],
             "question":{"card":"c2","version":3,"text":"Which folder?"},"at":1765800001000},
            {"root":"r3","task":"t3","thread":"h3","agent":{"id":"a1","name":"Cairn"},"state":"interrupted","kind":"retry",
             "fromOwner":true,"ask":"Rerun","reason":"initialize timed out","said":"","refs":[],"at":1},
            {"root":"r4","task":"t4","thread":"h4","agent":{"id":"a1","name":"Cairn"},"state":"interrupted","kind":"finished",
             "fromOwner":true,"ask":"Merge","reason":"Stopped","said":"","refs":[],"at":2},
            {"root":"r5","task":"t5","thread":"h5","agent":{"id":"a1","name":"Cairn"},"state":"blocked","kind":"later",
             "fromOwner":false,"ask":"New kind","reason":"Stopped","said":"","refs":[],"at":3}
          ],
          "cleared": [
            {"root":"r9","agent":"Cairn","ask":"Old work","note":"Cleared automatically: PR #2 merged.","at":1765700000000,"automatic":true}
          ]
        }
        """
        let deck = try JSONDecoder().decode(PackDeck.self, from: Data(json.utf8))
        XCTAssertEqual(deck.items.map(\.kind), [.decide, .question, .retry, .finished, .decide])
        XCTAssertEqual(deck.needsOwner.map(\.id), ["r1", "r2", "r5"])
        XCTAssertEqual(deck.retrying, 1)
        XCTAssertEqual(deck.finishing, 1)
        XCTAssertNil(deck.items[0].question)
        XCTAssertEqual(deck.items[0].refs.first?.label, "PR #7")
        XCTAssertEqual(deck.items[1].question, .init(card: "c2", version: 3, text: "Which folder?", context: nil, choices: nil))
        XCTAssertEqual(deck.items[0].date, Date(timeIntervalSince1970: 1_765_800_000))
        XCTAssertEqual(deck.cleared.first?.automatic, true)
        XCTAssertEqual(deck.cleared.first?.id, "r9")
    }
}
