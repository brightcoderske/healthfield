import WebKit
import XCTest
@testable import Healthfield

final class SiteTests: XCTestCase {
    private func url(_ text: String) -> URL { URL(string: text)! }

    func testWhatOpensWhere() {
        let site = "https://www.healthfieldpharmacy.co.ke"
        XCTAssertEqual(Site.place(of: url("\(site)/products/12")), .page)
        XCTAssertEqual(Site.place(of: url("https://healthfieldpharmacy.co.ke/offers")), .page)
        for path in ["/admin", "/admin/orders/1", "/staff", "/pos/till"] { XCTAssertEqual(Site.place(of: url(site + path)), .backOffice, path) }
        // Only the staff tools themselves, not a page whose name happens to start the same.
        XCTAssertEqual(Site.place(of: url("\(site)/postage")), .page)
        XCTAssertEqual(Site.place(of: url("\(site)/api/prescriptions/4/download")), .file)
        for link in ["https://wa.me/254700000000", "tel:0700000000", "mailto:a@example.test", "https://healthfieldpharmacy.co.ke.evil.example/", "https://evil.example/www.healthfieldpharmacy.co.ke"] {
            XCTAssertEqual(Site.place(of: url(link)), .outside, link)
        }
        for link in ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"] { XCTAssertEqual(Site.place(of: url(link)), .blocked, link) }
    }

    func testNotificationPathsStayOnTheWebsite() {
        XCTAssertEqual(Site.page("/account/orders/7")?.absoluteString, "https://www.healthfieldpharmacy.co.ke/account/orders/7")
        XCTAssertEqual(Site.page("/account#orders")?.fragment, "orders")
        for path in ["https://evil.example", "//evil.example", "/\\evil.example", "account", "", "/admin", "/api/orders"] { XCTAssertNil(Site.page(path), path) }
    }

    func testLinksGoToTheAddressTheCustomerIsSignedInAt() {
        XCTAssertEqual(Site.canonical(url("http://healthfieldpharmacy.co.ke/account/orders/7?a=1#top")).absoluteString, "https://www.healthfieldpharmacy.co.ke/account/orders/7?a=1#top")
        XCTAssertEqual(Site.canonical(url("https://wa.me/1")).absoluteString, "https://wa.me/1")
    }

    func testMenuFollowsThePage() {
        let site = "https://www.healthfieldpharmacy.co.ke"
        XCTAssertEqual(Tab.showing(url(site), tapped: nil), .home)
        XCTAssertEqual(Tab.showing(url("\(site)/account"), tapped: .orders), .orders)
        XCTAssertEqual(Tab.showing(url("\(site)/account"), tapped: .home), .account)
        XCTAssertEqual(Tab.showing(url("\(site)/account/orders/7"), tapped: .account), .orders)
        XCTAssertEqual(Tab.showing(url("\(site)/checkout"), tapped: nil), .cart)
        XCTAssertNil(Tab.showing(url("\(site)/products/1"), tapped: .cart))
        // Signing in from the menu ends on Home, so nobody is sent to /account first.
        XCTAssertEqual(Tab.account.path(signedIn: false), "/login")
    }

    func testPersonalPagesAndForms() {
        let site = "https://www.healthfieldpharmacy.co.ke"
        for path in ["/account", "/account/prescriptions/3", "/chat"] { XCTAssertTrue(Site.isPersonal(url(site + path)), path) }
        for path in ["/", "/cart", "/accounts"] { XCTAssertFalse(Site.isPersonal(url(site + path)), path) }
        for path in ["/checkout", "/account/prescriptions/3/checkout", "/prescriptions/upload"] { XCTAssertTrue(Site.isForm(url(site + path)), path) }
        XCTAssertFalse(Site.isForm(url("\(site)/account")))
    }

    func testCartCount() {
        XCTAssertEqual(Visitor.count("%7B%22p%22%3A%7B%2212%22%3A2%2C%2215%22%3A1%7D%2C%22o%22%3A%7B%223%22%3A1%7D%7D"), 4)
        XCTAssertEqual(Visitor.count(#"{"12":2}"#), 2)
        XCTAssertEqual(Visitor.count(#"{"p":{},"o":{}}"#), 0)
        XCTAssertEqual(Visitor.count("nonsense"), 0)
    }

    /// Loads Facebook's own script on a page of the website, with and without the rules.
    @MainActor
    func testTrackersAreNotLoaded() async throws {
        func load(blocked: Bool) async throws -> String {
            let web = WKWebView()
            if blocked { await withCheckedContinuation { done in Trackers.block(in: web.configuration.userContentController) { done.resume() } } }
            web.loadHTMLString("<script src='https://connect.facebook.net/en_US/fbevents.js' onload=\"document.title='loaded'\" onerror=\"document.title='stopped'\"></script>",
                               baseURL: URL(string: "https://www.healthfieldpharmacy.co.ke/"))
            for _ in 0..<60 where (web.title ?? "").isEmpty { try await Task.sleep(nanoseconds: 500_000_000) }
            return web.title ?? ""
        }
        let free = try await load(blocked: false)
        try XCTSkipUnless(free == "loaded", "Facebook cannot be reached from here, so this shows nothing")
        let stopped = try await load(blocked: true)
        XCTAssertEqual(stopped, "stopped")
    }
}
