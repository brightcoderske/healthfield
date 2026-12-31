import XCTest

/// Uses the app like a customer, against the copy of the website in test-site/. Any of them can be run alone, or in any order.
final class ShopTests: XCTestCase {
    private let app = XCUIApplication()
    private let phone = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var web: XCUIElement { app.webViews.firstMatch }

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-site", "https://localhost:3443", "-testToken", String(repeating: "ab12", count: 16)]
        control("mode?value=up")
    }

    override func tearDown() {
        if let run = testRun, run.failureCount + run.unexpectedExceptionCount > 0 {
            picture("failed-\(name.filter { $0.isLetter || $0.isNumber })")
            print(app.debugDescription.prefix(12000))
        }
        control("mode?value=up")
    }

    // MARK: Help

    /// Asks test-site/serve.mjs, on the Mac the simulator runs on, for something a test cannot do itself.
    @discardableResult
    private func control(_ path: String, body: Data? = nil) -> String {
        var request = URLRequest(url: URL(string: "https://localhost:3443/__test/\(path)")!)
        if let body { request.httpMethod = "POST"; request.httpBody = body }
        let answered = expectation(description: path)
        var answer = ""
        URLSession.shared.dataTask(with: request) { data, _, error in
            answer = data.flatMap { String(data: $0, encoding: .utf8) } ?? "no answer: \(String(describing: error))"
            answered.fulfill()
        }.resume()
        wait(for: [answered], timeout: 90)
        return answer
    }

    private func picture(_ name: String) {
        // The screen is drawn a moment after the words are there to be read.
        usleep(700_000)
        control("screenshot?name=\(name)", body: XCUIScreen.main.screenshot().pngRepresentation)
    }

    @discardableResult
    private func see(_ element: XCUIElement, _ seconds: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        XCTAssertTrue(element.waitForExistence(timeout: seconds), "Not on the screen: \(element)", file: file, line: line)
        return element
    }

    private func text(_ part: String, in place: XCUIElement? = nil) -> XCUIElement {
        (place ?? web).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch
    }

    private func menu(_ name: String) -> XCUIElement { app.buttons["menu.\(name)"] }

    private func start() {
        app.launch()
        see(menu("Home"))
        XCTAssertTrue(app.otherElements["splash"].waitForNonExistence(timeout: 90))
    }

    /// Taps where something is now. An ordinary tap looks for it again afterwards, and by then it may have changed.
    /// A notification has to be tapped as part of the phone: when the app is tapped, the tests swipe notifications away.
    private func tapOnce(_ element: XCUIElement, on screen: XCUIApplication? = nil) {
        let frame = see(element).frame
        (screen ?? app).coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
    }

    /// A page that is still settling can lose the first tap, and typing without the cursor in the field stops the test.
    private func type(_ words: String, into field: XCUIElement) {
        see(field)
        for _ in 0..<5 {
            field.tap()
            let focused = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)
            if XCTWaiter().wait(for: [focused], timeout: 5) == .completed { break }
        }
        field.typeText(words)
    }

    private func signIn(_ email: String) {
        menu("Account").tap()
        type(email, into: web.textFields.firstMatch)
        type("simulator-only-1\n", into: web.secureTextFields.firstMatch)
        // iPhone's own offer to save the password.
        let notNow = app.buttons["Not Now"].exists ? app.buttons["Not Now"] : phone.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 4) { notNow.tap() }
    }

    private func signInIfNeeded() {
        menu("Account").tap()
        let greeting = text("Hello, Amina"), password = web.secureTextFields.firstMatch
        for _ in 0..<30 where !password.exists { if greeting.waitForExistence(timeout: 1) { return } }
        signIn("customer@example.test")
        see(text("Panadol"))
        menu("Account").tap()
        see(greeting)
    }

    private func openProduct(_ name: String) {
        menu("Home").tap()
        see(text("View \(name)")).tap()
        see(text("Share \(name)"))
    }

    private func swipeBack() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.7)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.7)))
    }

    /// Ends in the cart, with at least one thing in it.
    private func openCart() {
        openProduct("Vitamin C")
        tapOnce(web.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'Add' AND label CONTAINS[c] 'to cart'")).firstMatch)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Cart ('")).firstMatch.waitForExistence(timeout: 15), "The menu does not count the cart")
        menu("Cart").tap()
        see(text("Proceed to checkout"))
    }

    // MARK: Tests

    func test01Opening() {
        app.launch()
        see(app.otherElements["splash"], 10)
        picture("01-opening")
        XCTAssertTrue(app.otherElements["splash"].waitForNonExistence(timeout: 20))
        see(text("Panadol"))
        picture("02-home")
        XCTAssertTrue(menu("Home").isSelected)
        // The website's own bottom menu gave up its place.
        XCTAssertFalse(web.links["Wishlist"].exists)
    }

    func test02MenuAndCart() {
        start()
        see(text("Panadol"))
        menu("Wishlist").tap()
        see(text("No saved products"))
        XCTAssertTrue(menu("Wishlist").isSelected)
        picture("03-wishlist")
        menu("Home").tap()
        openCart()
        XCTAssertEqual(menu("Cart").label, "Cart (1)")
        picture("04-cart")
        // Swiping from the left edge goes back, one page at a time.
        swipeBack()
        see(text("Share Vitamin C"))
        sleep(1)
        picture("04-swiped-back")
        swipeBack()
        see(text("Featured products"))
        XCTAssertTrue(menu("Home").isSelected)
    }

    func test03SignInLastsAfterClosing() {
        start()
        signIn("customer@example.test")
        see(text("Panadol"))
        XCTAssertTrue(menu("Home").isSelected, "Signing in should end on Home")
        picture("05-home-signed-in")
        menu("Account").tap()
        see(text("Hello, Amina"))
        picture("06-account")
        app.terminate()
        start()
        menu("Orders").tap()
        see(text("HF-TEST-1"))
        XCTAssertTrue(menu("Orders").isSelected)
    }

    func test04OrderAndQuestion() {
        start()
        signInIfNeeded()
        see(text("HF-TEST-2")).tap()
        // The button is there a moment before the page listens to it.
        for _ in 0..<4 {
            see(text("Mark as received")).tap()
            if app.alerts.firstMatch.waitForExistence(timeout: 8) { break }
        }
        // The website's own question, in the phone's own box.
        let box = see(app.alerts.firstMatch)
        XCTAssertTrue(box.staticTexts["Confirm that this order has been delivered to you?"].exists)
        picture("07-question")
        box.buttons["Cancel"].tap()
        XCTAssertEqual(control("order?number=HF-TEST-2"), "OUT_FOR_DELIVERY")
        text("Mark as received").tap()
        see(app.alerts.firstMatch).buttons["OK"].tap()
        see(text("COMPLETED"))
        XCTAssertEqual(control("order?number=HF-TEST-2"), "COMPLETED")
    }

    func test05Notifications() {
        start()
        signInIfNeeded()
        see(text("Know when your order moves"))
        web.buttons["Turn on"].firstMatch.tap()
        let allow = phone.buttons["Allow"]
        if allow.waitForExistence(timeout: 10) {
            picture("08-notification-permission")
            allow.tap()
        }
        see(text("Notifications are on"), 40)
        XCTAssertEqual(control("devices"), "api.sandbox.push.apple.com")
        picture("09-notifications-on")

        menu("Home").tap()
        see(text("Panadol"))
        let banner = phone.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Out for delivery'")).firstMatch
        control("push?path=/account/orders/1")
        // The banner is there for five seconds, so it is tapped where the phone always shows it, without looking again.
        if banner.waitForExistence(timeout: 15) {
            let shot = XCUIScreen.main.screenshot()
            phone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.105)).tap()
            control("screenshot?name=10-notification", body: shot.pngRepresentation)
        }
        // A busy Mac misses it. The phone keeps the notification in its list, where customers find it later too.
        for _ in 0..<4 where !text("HF-TEST-1").waitForExistence(timeout: 10) {
            XCUIDevice.shared.press(.home)
            sleep(2)
            phone.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.001)).press(forDuration: 0.1, thenDragTo: phone.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.9)))
            if banner.waitForExistence(timeout: 10) {
                sleep(1)
                picture("10-notification-in-the-list")
                banner.tap()
                // Several of them are a pile, which the first tap only opens.
                if !app.wait(for: .runningForeground, timeout: 5), banner.exists { banner.tap() }
            } else {
                control("push?path=/account/orders/1")
            }
            app.activate()
        }
        see(text("HF-TEST-1"))
        XCTAssertTrue(menu("Orders").isSelected)
    }

    func test06Prescription() {
        start()
        signInIfNeeded()
        // The cards above it arrive a moment later, and move it down.
        see(text("Lock with Face ID"))
        sleep(1)
        see(text("Upload another")).tap()
        see(text("Select prescription"))
        see(web.buttons["Select prescription"]).tap()
        see(app.buttons["Take Photo"].exists ? app.buttons["Take Photo"] : app.descendants(matching: .any)["Photo Library"], 10)
        picture("11-choose-a-photo")
        app.descendants(matching: .any)["Photo Library"].firstMatch.tap()
        let photo = see(app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch, 30)
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        for name in ["Add", "Done", "Choose"] where app.navigationBars.buttons[name].exists { app.navigationBars.buttons[name].tap(); break }
        see(web.buttons["Send for review"])
        see(web.buttons.matching(NSPredicate(format: "value CONTAINS[c] '.jp'")).firstMatch)
        sleep(2)
        let send = web.buttons["Send for review"]
        XCTAssertLessThanOrEqual(send.frame.maxX, app.frame.maxX, "The page is wider than the screen")
        tapOnce(send)
        // The list of photos may still be closing, and then takes the tap.
        if !text("Track this request").waitForExistence(timeout: 20), send.exists { tapOnce(send) }
        see(text("Track this request"), 40)
        picture("12-prescription-sent")
        text("Track this request").tap()
        see(text("View prescription")).tap()
        // The phone's own viewer, with its own Done and Share.
        let done = app.navigationBars.buttons.matching(NSPredicate(format: "label IN {'Done', 'Close', 'close'}")).firstMatch
        see(done, 90)
        // The phone draws the document in a process of its own, which has to start first.
        sleep(15)
        picture("13-prescription-viewer")
        // The viewer hides its buttons after a few seconds; a tap on the picture brings them back.
        for _ in 0..<3 where !done.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = done.waitForExistence(timeout: 5)
        }
        see(done).tap()
        see(text("Prescription request"))
    }

    func test07FaceID() {
        control("enrol?value=1")
        start()
        signInIfNeeded()
        see(text("Lock with Face ID"))
        // The card below the one for notifications.
        web.buttons.matching(NSPredicate(format: "label == 'Turn on'")).allElementsBoundByIndex.last?.tap()
        allowFaceIDIfAsked()
        showFace(until: text("Locked with Face ID"))
        picture("14-lock-on")

        app.terminate()
        start()
        // Nothing asks while shopping.
        see(text("Panadol"))
        menu("Account").tap()
        see(app.staticTexts["Your account is locked"])
        sleep(1)
        control("face?value=0")
        sleep(2)
        if phone.buttons["Cancel"].firstMatch.exists { phone.buttons["Cancel"].firstMatch.tap() }
        see(app.buttons["Unlock"])
        XCTAssertFalse(text("Hello, Amina").exists, "The screen reader can read a locked account")
        picture("15-locked")
        app.buttons["Unlock"].tap()
        showFace(until: app.staticTexts["Your account is locked"], isGone: true)
        see(text("Hello, Amina"))
        // Off again, for the tests that follow.
        web.buttons.matching(NSPredicate(format: "label == 'Turn off'")).allElementsBoundByIndex.last?.tap()
        showFace(until: text("Lock with Face ID"))
    }

    /// Face ID may take a while to start looking, and does not notice a face shown before that.
    private func showFace(until element: XCUIElement, isGone: Bool = false, line: UInt = #line) {
        for _ in 0..<6 {
            sleep(1)
            control("face?value=1")
            if isGone ? element.waitForNonExistence(timeout: 5) : element.waitForExistence(timeout: 5) { return }
        }
        XCTFail("Face ID did not finish", line: line)
    }

    private func allowFaceIDIfAsked() {
        for button in [phone.buttons["OK"], phone.buttons["Allow"]] where button.waitForExistence(timeout: 4) { button.tap(); return }
    }

    func test08NoConnection() {
        start()
        openCart()
        menu("Home").tap()
        see(text("Panadol"))
        control("mode?value=down")
        menu("Cart").tap()
        see(app.buttons["Try again"], 40)
        picture("16-no-connection")
        app.buttons["Try again"].tap()
        see(app.buttons["Try again"], 20)
        control("mode?value=up")
        app.buttons["Try again"].tap()
        see(text("Proceed to checkout"))
        XCTAssertFalse(app.buttons["Try again"].exists)

        // The website restarting, and starting the app while it does.
        control("mode?value=busy")
        app.terminate()
        app.launch()
        see(app.staticTexts["Can't connect right now"], 30)
        control("mode?value=up")
        app.buttons["Try again"].tap()
        see(text("Panadol"))
    }

    func test09CheckoutLocation() {
        start()
        signInIfNeeded()
        openCart()
        text("Proceed to checkout").tap()
        let here = see(text("Use my current location"))
        picture("17-checkout")
        here.tap()
        // The phone asks for the app, then once more for the website.
        for _ in 0..<2 {
            let allow = phone.buttons["Allow While Using App"], site = app.alerts.buttons["Allow"]
            if allow.waitForExistence(timeout: 6) { picture("18-location-permission"); allow.tap() }
            if site.waitForExistence(timeout: 6) { site.tap() }
        }
        let pinned = web.staticTexts.matching(NSPredicate(format: "label CONTAINS '-1.10'")).firstMatch
        see(pinned, 30)
        picture("19-location")
    }

    func test10Share() {
        start()
        openProduct("Panadol")
        text("Share Panadol").tap()
        see(web.buttons["More apps"]).tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10) || phone.otherElements["ActivityListView"].exists, "The phone's share sheet did not open")
        picture("20-share")
    }

    func test11SignOutThenTerms() {
        start()
        signInIfNeeded()
        web.buttons["Sign out"].tap()
        see(text("Panadol"))
        XCTAssertEqual(control("devices"), "", "Signing out must stop the notifications")
        menu("Account").tap()
        see(web.secureTextFields.firstMatch)
        picture("21-sign-in")
        web.links.matching(NSPredicate(format: "label CONTAINS[c] 'sign up'")).firstMatch.tap()
        let name = see(web.textFields.firstMatch)
        name.tap()
        name.typeText("Wanjiku")
        picture("22-keyboard")
        XCTAssertLessThanOrEqual(name.frame.maxX, app.frame.maxX, "The page zoomed in while typing")
        // The keyboard covers the link.
        app.toolbars.buttons["Done"].firstMatch.exists ? app.toolbars.buttons["Done"].firstMatch.tap() : app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        web.links.matching(NSPredicate(format: "label CONTAINS[c] 'terms'")).firstMatch.tap()
        see(app.navigationBars.buttons["Done"])
        see(app.navigationBars.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'terms'")).firstMatch)
        XCTAssertTrue(app.activityIndicators.firstMatch.waitForNonExistence(timeout: 30))
        picture("23-terms")
        app.navigationBars.buttons["Done"].tap()
        // What was typed is still there.
        XCTAssertEqual(web.textFields.firstMatch.value as? String, "Wanjiku")
    }

    func test12StaffAreSentToTheWebsite() {
        start()
        menu("Account").tap()
        for _ in 0..<30 where !web.secureTextFields.firstMatch.exists {
            guard web.buttons["Sign out"].waitForExistence(timeout: 1) else { continue }
            web.buttons["Sign out"].tap()
            see(text("Panadol"))
            menu("Account").tap()
        }
        signIn("staff@example.test")
        see(app.alerts["This app is for customers"])
        picture("24-staff")
        app.alerts.buttons["OK"].tap()
        see(text("Panadol"))
        menu("Account").tap()
        see(web.secureTextFields.firstMatch)
    }
}
