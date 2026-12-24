import XCTest
@testable import WolfpackKit

final class AnswerPreviewPreferenceTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        suite = "AnswerPreviewPreferenceTests." + UUID().uuidString
        defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
    }

    func testARegisteredPhoneKeepsTheOldValueAcrossRelaunchUntilTheUploadSucceeds() {
        defaults.set(true, forKey: "wolfpack.answerPreviews")
        var preference = AnswerPreviewPreference(defaults: defaults)
        preference.request(false, mayBeRegistered: true)
        XCTAssertTrue(preference.confirmed)
        XCTAssertEqual(preference.pending, false)

        var relaunched = AnswerPreviewPreference(defaults: defaults)
        XCTAssertTrue(relaunched.confirmed)
        XCTAssertEqual(relaunched.pending, false)
        XCTAssertFalse(relaunched.requested)

        XCTAssertTrue(relaunched.uploaded(false))
        XCTAssertFalse(relaunched.confirmed)
        XCTAssertNil(relaunched.pending)
        let settled = AnswerPreviewPreference(defaults: defaults)
        XCTAssertFalse(settled.confirmed)
        XCTAssertNil(settled.pending)
    }

    func testAnOlderUploadCannotConfirmANewerChoice() {
        var preference = AnswerPreviewPreference(defaults: defaults)
        preference.request(true, mayBeRegistered: true)
        preference.request(false, mayBeRegistered: true)
        XCTAssertFalse(preference.uploaded(true))
        XCTAssertEqual(preference.pending, false)
        XCTAssertFalse(preference.confirmed)
    }

    func testRemovingTheRegistrationSettlesAWaitingChoice() {
        var preference = AnswerPreviewPreference(defaults: defaults)
        preference.request(true, mayBeRegistered: true)
        preference.registrationRemoved()
        XCTAssertTrue(preference.confirmed)
        XCTAssertNil(preference.pending)
    }

    func testAPhoneTheServerHasNeverRegisteredDoesNotWait() {
        var preference = AnswerPreviewPreference(defaults: defaults)
        preference.request(true, mayBeRegistered: false)
        XCTAssertTrue(preference.confirmed)
        XCTAssertNil(preference.pending)
    }
}
