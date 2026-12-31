import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Set this early, or the notification that opened the app is lost.
        PhoneNotifications.shared.start()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        PhoneNotifications.shared.received(token: token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        #if DEBUG
        NSLog("Healthfield notifications: Apple gave no token: %@", String(describing: error))
        // Some simulators cannot reach Apple. The tests then carry on with a made-up token: -testToken
        if let made = UserDefaults.standard.string(forKey: "testToken") { return PhoneNotifications.shared.received(token: Data(made.utf8)) }
        #endif
        PhoneNotifications.shared.received(token: nil)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let shop = ShopViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        PhoneNotifications.shared.open = { [weak shop] url in shop?.open(url) }
        // A link or a shortcut goes straight to its page, without the opening animation.
        let link = options.userActivities.compactMap(\.webpageURL).first ?? options.urlContexts.first?.url
            ?? options.shortcutItem.flatMap { Site.page($0.type) }
        if let link { shop.open(link) }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = shop
        window.makeKeyAndVisible()
        self.window = window
    }

    func scene(_ scene: UIScene, continue activity: NSUserActivity) {
        if let url = activity.webpageURL { shop.open(url) }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url { shop.open(url) }
    }

    func windowScene(_ scene: UIWindowScene, performActionFor item: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        let url = Site.page(item.type)
        if let url { shop.open(url) }
        completionHandler(url != nil)
    }

    func sceneDidEnterBackground(_ scene: UIScene) { shop.didLeave() }
    func sceneWillEnterForeground(_ scene: UIScene) { shop.willReturn() }
    func sceneDidBecomeActive(_ scene: UIScene) { shop.didReturn() }
}
