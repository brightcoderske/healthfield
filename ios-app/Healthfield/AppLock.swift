import Foundation
import LocalAuthentication

/// Face ID (or Touch ID, or the phone's passcode) before the account is shown. Off until the customer turns it on.
final class AppLock {
    private let store = UserDefaults.standard
    private var unlocked = false
    private var leftAt: Date?
    /// Long enough to look at a WhatsApp message and come back.
    private let grace: TimeInterval = 60

    var isOn: Bool { store.bool(forKey: "lock") }

    func covers(_ url: URL?) -> Bool { isOn && !unlocked && Site.isPersonal(url) }

    func left() { leftAt = Date() }

    func returned() {
        if let leftAt, Date().timeIntervalSince(leftAt) > grace { unlocked = false }
        leftAt = nil
    }

    /// Read by the website: app/iphone-app.ts, LockAnswer.
    func state() -> [String: Any] {
        let context = LAContext()
        let available = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        // Which of them the phone has is known only after asking whether it can be used.
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        let name: String
        switch context.biometryType {
        case .faceID: name = "Face ID"
        case .touchID: name = "Touch ID"
        default: name = "your passcode"
        }
        return ["available": available || isOn, "on": isOn, "name": name]
    }

    /// Turning it off needs the owner as much as turning it on does.
    @MainActor
    func change() async -> [String: Any] {
        if await isOwner(isOn ? "Turn off the lock on your account." : "Lock your account on this phone.") {
            store.set(!isOn, forKey: "lock")
            unlocked = true
        }
        return state()
    }

    @MainActor
    func unlock() async -> Bool {
        if await isOwner("Open your orders and prescriptions.") { unlocked = true }
        return unlocked
    }

    private func isOwner(_ reason: String) async -> Bool {
        let context = LAContext()
        // A phone whose passcode was removed can no longer ask, and must not shut its owner out for good.
        var problem: NSError?
        if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) { return problem?.code == LAError.passcodeNotSet.rawValue }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}
