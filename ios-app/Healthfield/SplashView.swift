import UIKit

/// The logo grows in, then the slogan arrives word by word. The same picture and timing as the Android
/// app's SplashView.java; all of it is cut from one picture.
final class SplashView: UIView {
    static let duration: TimeInterval = 1.45

    /// Parts of the 1080 x 1080 picture. Measure them again if splash.png changes.
    private static let logo = CGRect(x: 0, y: 0, width: 1080, height: 680)
    private static let words = [
        CGRect(x: 200, y: 700, width: 229, height: 60),
        CGRect(x: 429, y: 700, width: 246, height: 60),
        CGRect(x: 675, y: 700, width: 215, height: 60),
    ]

    private let picture = UIImage(named: "Splash")?.cgImage
    private let waiting = UIActivityIndicatorView(style: .medium)
    private var parts: [CALayer] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .white
        isAccessibilityElement = true
        accessibilityLabel = "Healthfield Pharmacy. Caring beyond drugs."
        accessibilityIdentifier = "splash"
        for part in [SplashView.logo] + SplashView.words {
            let layer = CALayer()
            layer.contents = picture
            layer.contentsRect = CGRect(x: part.minX / 1080, y: part.minY / 1080, width: part.width / 1080, height: part.height / 1080)
            self.layer.addSublayer(layer)
            parts.append(layer)
        }
        waiting.color = .brand
        addSubview(waiting)
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    private var unit: CGFloat { min(bounds.width, bounds.height) / 1080 }

    override func layoutSubviews() {
        super.layoutSubviews()
        let origin = CGPoint(x: bounds.midX - 540 * unit, y: bounds.midY - 540 * unit)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (layer, part) in zip(parts, [SplashView.logo] + SplashView.words) {
            layer.frame = CGRect(x: origin.x + part.minX * unit, y: origin.y + part.minY * unit, width: part.width * unit, height: part.height * unit)
        }
        CATransaction.commit()
        waiting.center = CGPoint(x: bounds.midX, y: origin.y + 850 * unit)
    }

    func play() {
        layoutIfNeeded()
        animate(parts[0], "transform.scale", after: 0, for: 0.55) { time in
            let t = time - 1
            return 0.82 + 0.18 * (t * t * (2.4 * t + 1.4) + 1)
        }
        animate(parts[0], "opacity", after: 0, for: 0.55) { min(1, $0 * 1.6) }
        let drop = 46 * unit
        for (index, word) in parts.dropFirst().enumerated() {
            let start = 0.48 + Double(index) * 0.19
            let ease = { (time: Double) in 1 - pow(1 - time, 3.6) }
            animate(word, "opacity", after: start, for: 0.38, ease)
            animate(word, "transform.translation.y", after: start, for: 0.38) { Double(drop) * (1 - ease($0)) }
        }
    }

    /// The page is taking longer than the animation.
    func showWaiting() { waiting.startAnimating() }

    private func animate(_ layer: CALayer, _ key: String, after: TimeInterval, for length: TimeInterval, _ value: (Double) -> Double) {
        let animation = CAKeyframeAnimation(keyPath: key)
        animation.values = (0...30).map { value(Double($0) / 30) }
        animation.duration = length
        animation.beginTime = layer.convertTime(CACurrentMediaTime(), from: nil) + after
        animation.fillMode = .backwards
        layer.add(animation, forKey: key)
    }
}
