import UIKit
import WebKit

/// A page the website opens in a new window, such as the terms while registering: on top, with a Done button.
final class PageSheet: UIViewController, WKNavigationDelegate {
    private let url: URL
    private lazy var web = WKWebView(frame: .zero, configuration: ShopViewController.configuration())
    private let waiting = UIActivityIndicatorView(style: .large)
    private var titleObserver: NSKeyValueObservation?

    init(url: URL) {
        self.url = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        view.tintColor = .brand
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        web.navigationDelegate = self
        web.translatesAutoresizingMaskIntoConstraints = false
        waiting.translatesAutoresizingMaskIntoConstraints = false
        waiting.color = .brand
        waiting.startAnimating()
        view.addSubview(web)
        view.addSubview(waiting)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            waiting.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            waiting.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        titleObserver = web.observe(\.title) { [weak self] web, _ in
            self?.title = web.title?.components(separatedBy: " | ").first
        }
        Trackers.block(in: web.configuration.userContentController) { [weak self] in
            guard let self else { return }
            self.web.load(URLRequest(url: self.url))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
        switch Site.place(of: url) {
        case .page:
            if action.targetFrame == nil { webView.load(action.request); return .cancel }
            return .allow
        case .outside:
            await UIApplication.shared.open(url)
            return .cancel
        case .file, .backOffice, .blocked:
            return .cancel
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) { waiting.stopAnimating() }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?, withError error: Error) {
        let error = error as NSError
        guard error.domain == NSURLErrorDomain, error.code != NSURLErrorCancelled else { return }
        Task { @MainActor in
            await ask("This page could not be opened. Check your connection and try again.", cancel: nil)
            dismiss(animated: true)
        }
    }
}
