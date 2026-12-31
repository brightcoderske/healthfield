import UIKit
import UserNotifications

/// Apple's notifications. The website decides who is told what (api-service/src/apns.ts); this asks for
/// permission, gets the phone's token from Apple and opens the right page when one is tapped.
final class PhoneNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PhoneNotifications()

    private let centre = UNUserNotificationCenter.current()
    private let store = UserDefaults.standard
    private var waiting: [CheckedContinuation<String?, Never>] = []
    private var tapped: URL?

    /// Opens a page. A notification that started the app may be tapped before there is anything to open it in.
    var open: ((URL) -> Void)? {
        didSet {
            if let tapped { open?(tapped) }
            tapped = nil
        }
    }

    func start() { centre.delegate = self }

    /// Read by the website: app/iphone-app.ts, NotificationAnswer.
    private func answer(token: String?) async -> [String: Any] {
        let permission: String
        switch await centre.notificationSettings().authorizationStatus {
        case .notDetermined: permission = "undetermined"
        case .denied: permission = "denied"
        default: permission = "granted"
        }
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        return ["permission": permission, "on": store.bool(forKey: "notifications"), "token": token ?? NSNull(), "sandbox": sandbox]
    }

    func state() async -> [String: Any] { await answer(token: nil) }

    @MainActor
    func enable() async -> [String: Any] {
        guard (try? await centre.requestAuthorization(options: [.alert, .sound])) == true else { return await answer(token: nil) }
        let token = await freshToken()
        if token != nil { store.set(true, forKey: "notifications") }
        return await answer(token: token)
    }

    @MainActor
    func disable() async -> [String: Any] {
        store.set(false, forKey: "notifications")
        UIApplication.shared.unregisterForRemoteNotifications()
        let token = store.string(forKey: "token")
        store.removeObject(forKey: "token")
        return await answer(token: token)
    }

    /// Apple may change the token, so it is asked for each time and not remembered as the truth.
    @MainActor
    private func freshToken() async -> String? {
        await withCheckedContinuation { continuation in
            waiting.append(continuation)
            guard waiting.count == 1 else { return }
            UIApplication.shared.registerForRemoteNotifications()
            // Without a connection Apple may not answer at all.
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.finish(nil) }
        }
    }

    func received(token: Data?) { finish(token.map { $0.map { String(format: "%02x", $0) }.joined() }) }

    private func finish(_ answer: String?) {
        var token = answer
        #if DEBUG
        // GitHub's simulators get no answer from Apple. The tests then carry on with a made-up token: -testToken abab12
        if token == nil, !waiting.isEmpty { token = store.string(forKey: "testToken") }
        #endif
        if let token { store.set(token, forKey: "token") }
        let everyone = waiting
        waiting = []
        everyone.forEach { $0.resume(returning: token) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let path = response.notification.request.content.userInfo["path"] as? String ?? "/account"
        guard let url = Site.page(path) ?? Site.page("/account") else { return }
        if let open { open(url) } else { tapped = url }
    }
}
