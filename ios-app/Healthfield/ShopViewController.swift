import Network
import UIKit
import WebKit

/// The website, with the phone's own menu, messages, lock and opening animation around it.
final class ShopViewController: UIViewController {
    private lazy var web = WKWebView(frame: .zero, configuration: ShopViewController.configuration(app: self))
    private let menu = MenuBar()
    private let progress = UIProgressView(progressViewStyle: .bar)
    private let refresh = UIRefreshControl()
    private let problem = MessageView()
    private let cover = MessageView()
    private var splash: SplashView?
    private var backSwipe: BackSwipe?

    private let lock = AppLock()
    private let connection = NWPathMonitor()
    private var visitor = Visitor()
    private var tapped: Tab?
    private var observers: [NSKeyValueObservation] = []
    /// The page that could not be opened, and is tried again.
    private var failed: URL?
    private var isUnlocking = false
    private var isLeaving = false
    private var firstPageIsReady = false
    private var requested: URL?
    let documents = DocumentOpener()

    /// What the app cannot do without, also when the website's own rules for it (app/app-experience.css) are missing:
    /// one bottom menu instead of two, and no zooming in on a field, which cuts off the page.
    private static let appStyle = """
        try {
          const rules = new CSSStyleSheet();
          rules.replaceSync('.approved-nav { display: none !important }'
            + '.approved-app { padding-bottom: 12px !important }'
            + ':is(input:not([type=checkbox], [type=radio], [type=file], .two-factor-code-input), select, textarea) { font-size: 16px !important }');
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, rules];
        } catch {}
        """

    /// Shared with the pages that open in a sheet, which have no `app` to talk to.
    static func configuration(app: WKScriptMessageHandlerWithReply? = nil) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = Site.browserName
        configuration.allowsInlineMediaPlayback = true
        // The website's own bottom menu is hidden before anything is drawn (app/app-experience.css).
        configuration.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.app = 'ios';" + appStyle, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if let app { configuration.userContentController.addScriptMessageHandler(app, contentWorld: .page, name: "healthfield") }
        return configuration
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    // MARK: Screen

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .statusStrip
        documents.presenter = self

        web.navigationDelegate = self
        web.uiDelegate = self
        web.accessibilityIdentifier = "shop"
        web.isOpaque = false
        web.backgroundColor = .white
        web.scrollView.backgroundColor = .white
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        refresh.tintColor = .brand
        refresh.addAction(UIAction { [weak self] _ in self?.web.reload() }, for: .valueChanged)
        web.scrollView.refreshControl = refresh
        progress.progressTintColor = UIColor(hex: 0x42C75E)
        progress.trackTintColor = .clear
        progress.isHidden = true

        menu.tapped = { [weak self] in self?.choose($0) }
        problem.mainAction = { [weak self] in self?.tryAgain() }
        cover.mainAction = { [weak self] in self?.askToUnlock() }
        cover.secondAction = { [weak self] in self?.choose(.home) }
        cover.covered = web
        problem.isHidden = true
        cover.isHidden = true

        for part in [web, progress, problem, cover, menu] {
            part.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(part)
        }
        let top = view.safeAreaLayoutGuide.topAnchor
        var constraints = [
            menu.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            menu.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            menu.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            progress.topAnchor.constraint(equalTo: top),
            progress.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progress.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ]
        for page in [web, problem, cover] {
            constraints += [
                page.topAnchor.constraint(equalTo: top),
                page.bottomAnchor.constraint(equalTo: menu.topAnchor),
                page.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                page.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            ]
        }
        NSLayoutConstraint.activate(constraints)

        backSwipe = BackSwipe(web: web, in: view) { [weak self] in
            guard let self else { return false }
            return self.problem.isHidden && self.cover.isHidden && self.splash == nil
        }

        observers = [
            web.observe(\.url) { [weak self] _, _ in self?.pageChanged() },
            web.observe(\.estimatedProgress) { [weak self] web, _ in self?.progress.setProgress(Float(web.estimatedProgress), animated: true) },
            web.observe(\.isLoading) { [weak self] web, _ in self?.progress.isHidden = !web.isLoading },
        ]
        web.configuration.websiteDataStore.httpCookieStore.add(self)
        connection.pathUpdateHandler = { [weak self] path in
            // Back online: open the page that failed, without waiting for a tap.
            if path.status == .satisfied, let self, self.failed != nil { self.tryAgain() }
        }
        connection.start(queue: .main)

        if requested == nil { playSplash() }
        Trackers.block(in: web.configuration.userContentController) { [weak self] in
            // A tapped notification or link may have opened a page already.
            guard let self, self.web.url == nil, !self.web.isLoading else { return }
            self.load(self.requested ?? Site.home)
            self.requested = nil
        }
    }

    private func playSplash() {
        let splash = SplashView()
        splash.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(splash)
        NSLayoutConstraint.activate([
            splash.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            splash.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            splash.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            splash.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        self.splash = splash
        view.layoutIfNeeded()
        // The still picture for those who asked their phone for less movement.
        if !UIAccessibility.isReduceMotionEnabled { splash.play() }
        DispatchQueue.main.asyncAfter(deadline: .now() + SplashView.duration) { [weak self] in
            guard let self else { return }
            if self.firstPageIsReady { self.endSplash() } else { splash.showWaiting() }
            self.splashMayEnd = true
        }
        // On a very slow connection the page is shown while it arrives, but never an empty screen.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self else { return }
            self.isSlow = true
            if self.pageHasBegun { self.endSplash() }
        }
    }

    private var splashMayEnd = false
    private var isSlow = false
    private var pageHasBegun = false

    private func firstPageReady() {
        firstPageIsReady = true
        if splashMayEnd { endSplash() }
    }

    private func endSplash() {
        guard let splash else { return }
        self.splash = nil
        UIView.animate(withDuration: 0.25, animations: { splash.alpha = 0 }, completion: { _ in splash.removeFromSuperview() })
    }

    // MARK: Going to pages

    /// From a link, a notification or a shortcut.
    func open(_ link: URL) {
        let url = Site.canonical(link)
        guard isViewLoaded else {
            if Site.place(of: url) == .page { requested = url }
            return
        }
        presentedViewController?.dismiss(animated: false)
        switch Site.place(of: url) {
        case .page: load(url)
        case .file: documents.open(url, with: web)
        case .outside where !Site.isOwn(url): openOutside(url)
        default: break
        }
    }

    private func load(_ url: URL) {
        tapped = Tab.showing(url, tapped: url.fragment == "orders" ? .orders : nil)
        web.load(URLRequest(url: url))
    }

    private func choose(_ tab: Tab) {
        guard let url = Site.page(tab.path(signedIn: visitor.signedIn)) else { return }
        let alreadyThere = problem.isHidden && web.url?.path == url.path && menu.selected == tab
        tapped = tab
        menu.selected = tab
        if alreadyThere {
            web.scrollView.setContentOffset(CGPoint(x: 0, y: -web.scrollView.adjustedContentInset.top), animated: true)
            return
        }
        guard problem.isHidden else { return load(url, keeping: tab) }
        // The website changes page without loading everything again. If it cannot, the page is loaded normally.
        let path = tab.path(signedIn: visitor.signedIn)
        web.callAsyncJavaScript("if (!window.healthfieldGo) return false; window.healthfieldGo(path); return true;",
                                arguments: ["path": path], in: nil, in: .page) { [weak self] result in
            if (try? result.get()) as? Bool != true { self?.load(url, keeping: tab) }
        }
    }

    private func load(_ url: URL, keeping tab: Tab) {
        load(url)
        tapped = tab
    }

    /// Runs for every change of page, also those the website makes by itself.
    private func pageChanged() {
        guard let url = web.url else { return }
        if Site.place(of: url) == .backOffice { return leaveBackOffice() }
        menu.selected = Tab.showing(url, tapped: tapped)
        web.scrollView.refreshControl = Site.isForm(url) ? nil : refresh
        showLockIfNeeded()
        readCookies()
    }

    /// Staff use the website. Their sign-in is ended here, so the app is never left half signed in.
    private func leaveBackOffice() {
        guard !isLeaving else { return }
        isLeaving = true
        web.stopLoading()
        web.callAsyncJavaScript("await fetch('/api/auth/logout', { method: 'POST' })", arguments: [:], in: nil, in: .page) { [weak self] _ in
            self?.isLeaving = false
            self?.load(Site.home)
        }
        tell("This app is for customers", "Staff can sign in at healthfieldpharmacy.co.ke in a web browser.")
    }

    private func openOutside(_ url: URL) {
        UIApplication.shared.open(url) { [weak self] opened in
            if !opened { self?.tell("That could not be opened", "There is no app for it on this phone.") }
        }
    }

    // MARK: Problems

    private func fail(_ url: URL?, _ kind: MessageView.Kind) {
        // An address that only receives forms cannot be opened again; the page it was sent from can.
        failed = url.flatMap { Site.place(of: $0) == .page ? $0 : nil } ?? web.url ?? Site.home
        problem.show(kind)
        refresh.endRefreshing()
        firstPageReady()
    }

    private func tryAgain() {
        guard let url = failed else { return }
        web.load(URLRequest(url: url))
    }

    private func tell(_ title: String?, _ message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        front.present(alert, animated: true)
    }

    /// Whatever is on top now: a sheet, or this screen.
    private var front: UIViewController {
        var controller: UIViewController = self
        while let next = controller.presentedViewController, !next.isBeingDismissed { controller = next }
        return controller
    }

    // MARK: Lock and privacy

    private func showLockIfNeeded() {
        guard lock.covers(web.url) else {
            cover.isHidden = true
            return
        }
        guard cover.isHidden || cover.accessibilityIdentifier != "message.locked" else { return }
        cover.show(.locked)
        askToUnlock()
    }

    private func askToUnlock() {
        guard !isUnlocking, UIApplication.shared.applicationState != .background else { return }
        isUnlocking = true
        Task { @MainActor in
            _ = await lock.unlock()
            isUnlocking = false
            if !lock.covers(web.url) { cover.isHidden = true }
        }
    }

    /// iPhone keeps a picture of the app for the app switcher; it must not show anybody's orders.
    func didLeave() {
        lock.left()
        if Site.isPersonal(web.url) { cover.show(.hidden) }
    }

    func willReturn() { lock.returned() }

    func didReturn() {
        // Asked once the app is in front, because Face ID cannot start before that.
        if cover.accessibilityIdentifier == "message.hidden" { cover.isHidden = true }
        showLockIfNeeded()
    }

    // MARK: Cookies

    private func readCookies() {
        web.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self else { return }
            self.visitor = Visitor(cookies: cookies)
            if self.menu.cartCount != self.visitor.cartCount { self.menu.cartCount = self.visitor.cartCount }
        }
    }
}

extension ShopViewController: WKHTTPCookieStoreObserver {
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) { readCookies() }
}

// MARK: - What the website may ask the app

extension ShopViewController: WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        // Only the website's own page, never something embedded in it.
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.host == Site.home.host, origin.protocol == Site.home.scheme,
              let action = (message.body as? [String: Any])?["action"] as? String else { return replyHandler(nil, "Not allowed") }
        Task { @MainActor in
            switch action {
            case "notifications.state": replyHandler(await PhoneNotifications.shared.state(), nil)
            case "notifications.enable": replyHandler(await PhoneNotifications.shared.enable(), nil)
            case "notifications.disable": replyHandler(await PhoneNotifications.shared.disable(), nil)
            case "lock.state": replyHandler(lock.state(), nil)
            case "lock.change": replyHandler(await lock.change(), nil)
            default: replyHandler(nil, "Unknown request")
            }
        }
    }
}

// MARK: - Which pages open, and where

extension ShopViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        // Parts of a page, such as the map.
        if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
        if action.shouldPerformDownload { return .download }
        let newWindow = action.targetFrame == nil
        switch Site.place(of: url) {
        case .page:
            guard newWindow else {
                // Only the address the customer is signed in at.
                if Site.canonical(url) != url, action.request.httpMethod == "GET" {
                    load(Site.canonical(url))
                    return .cancel
                }
                return .allow
            }
            // Its own sheet, so that a half filled in form (Terms, while registering) stays as it is.
            present(UINavigationController(rootViewController: PageSheet(url: Site.canonical(url))), animated: true)
            return .cancel
        case .file:
            guard newWindow else { return .allow }
            documents.open(Site.canonical(url), with: webView)
            return .cancel
        case .backOffice:
            leaveBackOffice()
            return .cancel
        case .outside:
            openOutside(url)
            return .cancel
        case .blocked:
            return .cancel
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame else { return .allow }
        if let answer = response.response as? HTTPURLResponse, [502, 503, 504].contains(answer.statusCode) {
            // The website is restarting: our own message instead of the host's.
            fail(answer.url, .busy)
            return .cancel
        }
        return DocumentOpener.isDocument(response) ? .download : .allow
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { documents.follow(download) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { documents.follow(download) }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation?) {
        failed = nil
        problem.isHidden = true
        pageHasBegun = true
        if isSlow { endSplash() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
        refresh.endRefreshing()
        firstPageReady()
        readCookies()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation?, withError error: Error) { refresh.endRefreshing() }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?, withError error: Error) {
        refresh.endRefreshing()
        let error = error as NSError
        // Stopped by another page opening, or by one of the decisions above: nothing is wrong.
        guard error.domain == NSURLErrorDomain, error.code != NSURLErrorCancelled else { return }
        let offline = [NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorDataNotAllowed, NSURLErrorInternationalRoamingOff].contains(error.code)
        fail(error.userInfo[NSURLErrorFailingURLErrorKey] as? URL, offline || connection.currentPath.status != .satisfied ? .offline : .busy)
    }

    /// iPhone stops the page when it runs out of memory, which otherwise leaves a white screen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

// MARK: - Messages of the website

extension ShopViewController: WKUIDelegate {
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        await front.ask(message, cancel: nil)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await front.ask(message, cancel: "Cancel")
    }

    /// Only the staff tools film (barcodes). Photos of a prescription use the phone's own camera screen instead.
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        .deny
    }
}

extension UIViewController {
    @MainActor @discardableResult
    func ask(_ message: String, cancel: String?) async -> Bool {
        await withCheckedContinuation { answer in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if let cancel { alert.addAction(UIAlertAction(title: cancel, style: .cancel) { _ in answer.resume(returning: false) }) }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in answer.resume(returning: true) })
            present(alert, animated: true)
        }
    }
}
