import AuthenticationServices
import Foundation

/// Runs the system passkey sheet (Face ID on iPhone, Touch ID on a Mac) for options from wolfpackd,
/// and returns the response in the WebAuthn JSON shape the server verifies.
@MainActor
public final class PasskeyAuthenticator: NSObject {
    public enum Failure: Error, Equatable, LocalizedError {
        case invalidOptions
        case cancelled
        case failed(String)
        public var errorDescription: String? {
            switch self {
            case .invalidOptions: return "The server sent passkey options this app cannot use."
            case .cancelled: return "Passkey sign-in was cancelled."
            case .failed(let detail): return detail
            }
        }
    }

    private let anchor: () -> ASPresentationAnchor
    private var pending: CheckedContinuation<ASAuthorization, Error>?

    public init(anchor: @escaping () -> ASPresentationAnchor) {
        self.anchor = anchor
    }

    public func signIn(options: JSONValue) async throws -> JSONValue {
        guard let rpId = options["rpId"]?.string, let challenge = options["challenge"]?.string.flatMap(Base64URL.decode) else { throw Failure.invalidOptions }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId).createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .required
        request.allowedCredentials = (options["allowCredentials"]?.array ?? []).compactMap {
            $0["id"]?.string.flatMap(Base64URL.decode).map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
        }
        let authorization = try await perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else { throw Failure.failed("Unexpected passkey response.") }
        return Self.assertionJSON(id: credential.credentialID, clientData: credential.rawClientDataJSON,
                                  authenticatorData: credential.rawAuthenticatorData, signature: credential.signature, userHandle: credential.userID)
    }

    public func register(options: JSONValue) async throws -> JSONValue {
        guard let rpId = options["rp"]?["id"]?.string,
              let challenge = options["challenge"]?.string.flatMap(Base64URL.decode),
              let userId = options["user"]?["id"]?.string.flatMap(Base64URL.decode),
              let name = options["user"]?["name"]?.string else { throw Failure.invalidOptions }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
            .createCredentialRegistrationRequest(challenge: challenge, name: name, userID: userId)
        request.userVerificationPreference = .required
        let authorization = try await perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let attestation = credential.rawAttestationObject else { throw Failure.failed("Unexpected passkey response.") }
        return Self.registrationJSON(id: credential.credentialID, clientData: credential.rawClientDataJSON, attestation: attestation)
    }

    nonisolated static func assertionJSON(id: Data, clientData: Data, authenticatorData: Data, signature: Data, userHandle: Data) -> JSONValue {
        let encoded = Base64URL.encode(id)
        return .object([
            "id": .string(encoded), "rawId": .string(encoded), "type": .string("public-key"),
            "authenticatorAttachment": .string("platform"), "clientExtensionResults": .object([:]),
            "response": .object([
                "clientDataJSON": .string(Base64URL.encode(clientData)),
                "authenticatorData": .string(Base64URL.encode(authenticatorData)),
                "signature": .string(Base64URL.encode(signature)),
                "userHandle": .string(Base64URL.encode(userHandle)),
            ]),
        ])
    }

    nonisolated static func registrationJSON(id: Data, clientData: Data, attestation: Data) -> JSONValue {
        let encoded = Base64URL.encode(id)
        return .object([
            "id": .string(encoded), "rawId": .string(encoded), "type": .string("public-key"),
            "authenticatorAttachment": .string("platform"), "clientExtensionResults": .object([:]),
            "response": .object([
                "clientDataJSON": .string(Base64URL.encode(clientData)),
                "attestationObject": .string(Base64URL.encode(attestation)),
                "transports": .array([.string("internal"), .string("hybrid")]),
            ]),
        ])
    }

    private func perform(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }
}

extension PasskeyAuthenticator: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        MainActor.assumeIsolated {
            pending?.resume(returning: authorization)
            pending = nil
        }
    }

    public nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        MainActor.assumeIsolated {
            let cancelled = (error as? ASAuthorizationError)?.code == .canceled
            pending?.resume(throwing: cancelled ? Failure.cancelled : Failure.failed(error.localizedDescription))
            pending = nil
        }
    }

    public nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated { anchor() }
    }
}

/// Signs in with a passkey end to end: options from the server, the Face ID sheet, then verification.
public extension WolfpackClient {
    @MainActor
    func signInWithPasskey(using authenticator: PasskeyAuthenticator, deviceName: String) async throws {
        let challenge = try await passkeyLoginOptions()
        let response = try await authenticator.signIn(options: challenge.options)
        try await finishPasskeyLogin(challenge, response: response, name: deviceName)
    }

    @MainActor
    func addPasskey(using authenticator: PasskeyAuthenticator, name: String) async throws {
        let challenge = try await passkeyRegistrationOptions(name: name)
        let response = try await authenticator.register(options: challenge.options)
        try await finishPasskeyRegistration(challenge, response: response)
    }
}
