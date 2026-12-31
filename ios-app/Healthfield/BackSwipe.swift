import UIKit
import WebKit

/// Going back by swiping from the left edge, one page at a time.
///
/// WKWebView has its own swipe, but that one passes over pages it thinks nobody chose. A page opened from the
/// bottom menu is one of those, so from the cart it went back two pages, or not at all.
final class BackSwipe: NSObject, UIGestureRecognizerDelegate {
    private let web: WKWebView
    private let isAllowed: () -> Bool
    private let backdrop = UIView()
    private var page: UIView?

    init(web: WKWebView, in view: UIView, isAllowed: @escaping () -> Bool) {
        self.web = web
        self.isAllowed = isAllowed
        super.init()
        backdrop.backgroundColor = UIColor(hex: 0xF7F4F8)
        let swipe = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(swiped))
        swipe.edges = .left
        swipe.delegate = self
        view.addGestureRecognizer(swipe)
        web.scrollView.panGestureRecognizer.require(toFail: swipe)
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        page == nil && web.backForwardList.backItem != nil && isAllowed()
    }

    @objc private func swiped(_ swipe: UIScreenEdgePanGestureRecognizer) {
        // It starts at the edge, so where the finger is now is also how far it went.
        let distance = max(0, swipe.location(in: web).x)
        switch swipe.state {
        case .began:
            lift()
            page?.transform = CGAffineTransform(translationX: distance, y: 0)
        case .changed:
            page?.transform = CGAffineTransform(translationX: distance, y: 0)
        case .ended where distance > web.bounds.width / 3 || swipe.velocity(in: web).x > 500:
            goBack()
        case .ended, .cancelled, .failed:
            putBack()
        default:
            break
        }
    }

    /// A picture of the page follows the finger.
    private func lift() {
        guard let holder = web.superview, let picture = web.snapshotView(afterScreenUpdates: false) else { return }
        backdrop.frame = web.frame
        backdrop.alpha = 1
        picture.frame = web.frame
        picture.layer.shadowOpacity = 0.2
        picture.layer.shadowRadius = 8
        holder.insertSubview(backdrop, aboveSubview: web)
        holder.insertSubview(picture, aboveSubview: backdrop)
        page = picture
    }

    private func goBack() {
        guard let item = web.backForwardList.backItem else { return putBack() }
        web.go(to: item)
        UIView.animate(withDuration: 0.2, animations: {
            self.page?.transform = CGAffineTransform(translationX: self.web.bounds.width + 10, y: 0)
        }, completion: { _ in
            self.page?.removeFromSuperview()
            self.page = nil
            self.show(item, tries: 10)
        })
    }

    /// Shows the website again once it is on the page before, or after a second for a slow one.
    private func show(_ item: WKBackForwardListItem, tries: Int) {
        guard web.backForwardList.currentItem == item || tries == 0 else {
            return DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.show(item, tries: tries - 1) }
        }
        UIView.animate(withDuration: 0.15, animations: { self.backdrop.alpha = 0 }, completion: { _ in
            if self.page == nil { self.backdrop.removeFromSuperview() }
        })
    }

    private func putBack() {
        UIView.animate(withDuration: 0.2, animations: { self.page?.transform = .identity }, completion: { _ in
            self.page?.removeFromSuperview()
            self.page = nil
            self.backdrop.removeFromSuperview()
        })
    }
}
