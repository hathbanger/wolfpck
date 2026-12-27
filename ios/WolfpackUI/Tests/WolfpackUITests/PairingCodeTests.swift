import XCTest
@testable import WolfpackUI

final class PairingCodeTests: XCTestCase {
    func testTypingAndPastingACode() {
        XCTAssertEqual(PairingCode.accept("ab2", replacing: "AB"), "AB2")
        XCTAssertEqual(PairingCode.accept(" abcd-ef23 ", replacing: ""), "ABCDEF23")
        XCTAssertEqual(PairingCode.accept("ABCD", replacing: "ABCDE"), "ABCD")
    }

    func testTextThatIsNotACodeIsIgnored() {
        XCTAssertEqual(PairingCode.accept("please pair this phone", replacing: "AB"), "AB")
        XCTAssertEqual(PairingCode.accept("é1", replacing: ""), "1")
    }
}
