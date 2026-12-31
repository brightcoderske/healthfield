import Foundation

/// The website this app shows, and what may be opened inside the app.
enum Site {
    static let home: URL = {
        #if DEBUG
        // The tests run against a copy of the website on the same computer: -site https://localhost:3443
        if let value = UserDefaults.standard.string(forKey: "site"), let url = URL(string: value) { return url }
        #endif
        return URL(string: "https://www.healthfieldpharmacy.co.ke")!
    }()

    /// Added to the browser name, so the website knows it is inside the app (app/iphone-app.ts).
    static let browserName: String = {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1"
        return "HealthfieldApp-iOS/\(version)"
    }()

    enum Place: Equatable {
        /// A page of the website, shown in the app.
        case page
        /// A document or picture of the website, shown in the phone's own viewer.
        case file
        /// Staff tools, which are not part of this app.
        case backOffice
        /// Another website or another app: WhatsApp, a phone number, an email address.
        case outside
        case blocked
    }

    private static let backOffice = ["/admin", "/staff", "/pos"]
    private static let files = ["/api", "/uploads"]
    /// Pages that show what somebody ordered, was prescribed or wrote.
    private static let personal = ["/account", "/chat", "/change-password"]
    /// Pages with something half filled in, which pulling down must not throw away.
    private static let forms = ["/checkout", "/prescriptions", "/login", "/register", "/change-password", "/chat", "/account/delete"]
    private static let otherApps: Set<String> = ["http", "https", "tel", "mailto", "sms", "whatsapp", "maps", "fb", "instagram"]

    static func isOwn(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased(), url.scheme == "https" || url.scheme == "http" else { return false }
        if host == home.host { return url.port == home.port || url.scheme == "http" }
        return "www.\(host)" == home.host
    }

    static func place(of url: URL) -> Place {
        if url.absoluteString == "about:blank" { return .page }
        if isOwn(url) {
            if isUnder(backOffice, url) { return .backOffice }
            return isUnder(files, url) ? .file : .page
        }
        return otherApps.contains(url.scheme?.lowercased() ?? "") ? .outside : .blocked
    }

    /// The same page at the address the customer is signed in at: links in messages may leave out "www".
    static func canonical(_ url: URL) -> URL {
        guard isOwn(url), var parts = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return url }
        parts.scheme = home.scheme
        parts.host = home.host
        parts.port = home.port
        return parts.url ?? url
    }

    /// A page from its path, such as "/account/orders/7". Refuses anything that would lead to another website.
    static func page(_ path: String) -> URL? {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
              let url = URL(string: path, relativeTo: home)?.absoluteURL, place(of: url) == .page else { return nil }
        return url
    }

    static func isPersonal(_ url: URL?) -> Bool { url.map { isOwn($0) && isUnder(personal, $0) } ?? false }
    static func isForm(_ url: URL?) -> Bool { url.map { isUnder(forms, $0) || $0.path.hasSuffix("/checkout") } ?? false }

    private static func isUnder(_ prefixes: [String], _ url: URL) -> Bool {
        let path = url.path
        return prefixes.contains { path == $0 || path.hasPrefix("\($0)/") }
    }
}

/// The bottom menu, the same five as the website's.
enum Tab: String, CaseIterable {
    case home = "Home", orders = "Orders", wishlist = "Wishlist", cart = "Cart", account = "Account"

    /// Somebody who is not signed in is sent to the sign-in page itself, so that they land on Home afterwards.
    func path(signedIn: Bool) -> String {
        switch self {
        case .home: return "/"
        case .orders: return signedIn ? "/account#orders" : "/login"
        case .wishlist: return "/wishlist"
        case .cart: return "/cart"
        case .account: return signedIn ? "/account" : "/login"
        }
    }

    /// Which tab a page belongs to. Orders and Account share a page, so the one that was tapped stays marked.
    static func showing(_ url: URL, tapped: Tab?) -> Tab? {
        let path = url.path
        switch path {
        case "", "/": return .home
        case "/wishlist": return .wishlist
        case "/cart", "/checkout": return .cart
        case "/account", "/login": return tapped == .orders ? .orders : .account
        default:
            if path.hasPrefix("/account/orders") { return .orders }
            return path.hasPrefix("/account/") ? .account : nil
        }
    }
}

/// What the website's cookies say, for the menu.
struct Visitor: Equatable {
    var signedIn = false
    var cartCount = 0

    init(cookies: [HTTPCookie] = []) {
        for cookie in cookies where Visitor.belongs(cookie.domain) {
            if cookie.name == "healthfield_session" { signedIn = !cookie.value.isEmpty }
            if cookie.name == "healthfield_cart" { cartCount = Visitor.count(cookie.value) }
        }
    }

    private static func belongs(_ domain: String) -> Bool {
        domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")) == Site.home.host
    }

    /// The cart cookie is {"p":{"12":2},"o":{"3":1}}: products and offers (lib/shopping-state.ts).
    static func count(_ cookie: String) -> Int {
        guard let data = (cookie.removingPercentEncoding ?? cookie).data(using: .utf8),
              let cart = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return 0 }
        let lines = cart["p"] == nil && cart["o"] == nil ? [cart] : ["p", "o"].compactMap { cart[$0] as? [String: Any] }
        return lines.flatMap(\.values).compactMap { ($0 as? NSNumber)?.intValue }.filter { $0 > 0 }.reduce(0, +)
    }
}
