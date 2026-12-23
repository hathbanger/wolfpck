import Foundation
import XCTest
@testable import WolfpackKit

final class WidgetFeedTests: XCTestCase {
    func testLinksRoundTripAndRejectAnythingElse() {
        let pack = UUID().uuidString, thread = UUID().uuidString, event = UUID().uuidString
        for link in [WidgetLink.activity, .chat(pack: pack, thread: thread, event: event), .chat(pack: pack, thread: thread, event: nil)] {
            XCTAssertEqual(WidgetLink(link.url), link)
        }
        for text in ["https://example.test/chat?pack=\(pack)&thread=\(thread)", "wolfpack-widget://settings",
                     "wolfpack-widget://chat?pack=\(pack)", "wolfpack-widget://chat?pack=../x&thread=\(thread)"] {
            XCTAssertNil(WidgetLink(URL(string: text)!), text)
        }
    }

    func testSummaryDecodesTheServerShape() throws {
        let summary = try JSONDecoder().decode(WidgetFeed.Summary.self, from: Data("""
        {"at":1766480400000,
         "needs":{"count":7,"items":[{"id":"r","pack":"p","packName":"Studio","agent":"Moss","thread":"t","title":"Ship it?","at":1766480000000,"color":null,"glasses":false}]},
         "work":{"running":1,"queued":1,"items":[{"id":"w","pack":"p","packName":"Studio","agent":"Moss","thread":"t","title":"Tidy","at":0,"queued":true,"color":"sage","glasses":true}]},
         "chats":[{"pack":"p","packName":"Studio","thread":"t","title":"Moss","at":1766480000000,"group":false,"color":"sage","glasses":true}],
         "packs":[{"id":"p","name":"Studio","colorTheme":null,"paused":false,"running":1,"queued":1,"needs":7,"thread":null}]}
        """.utf8))
        XCTAssertEqual(summary.needs.count, 7)
        XCTAssertNil(summary.work.items[0].date, "Queued work that never started has no start time")
        XCTAssertEqual(WidgetLink(summary.packs[0].link), .activity)
    }

    func testCacheKeepsAndClearsTheLastSummary() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = try XCTUnwrap(WidgetFeed.Cache(container: folder))
        XCTAssertNil(cache.read())
        let sample = WidgetFeed.Summary.sample
        try cache.write(sample)
        XCTAssertEqual(cache.read(), sample)
        cache.clear()
        XCTAssertNil(cache.read())
    }
}
