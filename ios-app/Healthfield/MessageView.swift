import UIKit

/// A whole-screen message in place of the page: no connection, or a locked account.
final class MessageView: UIView {
    enum Kind { case offline, busy, locked, hidden }

    private let icon = UIImageView()
    private let title = UILabel()
    private let text = UILabel()
    private let main = UIButton(configuration: .filled())
    private let second = UIButton(configuration: .plain())
    var mainAction: (() -> Void)?
    /// What this covers. The screen reader must not read it out while it is covered.
    weak var covered: UIView?
    override var isHidden: Bool { didSet { covered?.accessibilityElementsHidden = !isHidden } }
    var secondAction: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .white
        icon.tintColor = .brand
        icon.contentMode = .scaleAspectFit
        icon.preferredSymbolConfiguration = .init(pointSize: 46, weight: .regular)
        title.font = .preferredFont(forTextStyle: .title2).bold()
        title.textColor = UIColor(hex: 0x211C24)
        text.font = .preferredFont(forTextStyle: .body)
        text.textColor = UIColor(hex: 0x6B6272)
        for label in [title, text] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }
        main.configuration?.baseBackgroundColor = .brand
        main.configuration?.cornerStyle = .capsule
        main.configuration?.contentInsets = .init(top: 14, leading: 34, bottom: 14, trailing: 34)
        second.configuration?.baseForegroundColor = .brand
        main.addAction(UIAction { [weak self] _ in self?.mainAction?() }, for: .touchUpInside)
        second.addAction(UIAction { [weak self] _ in self?.secondAction?() }, for: .touchUpInside)
        let column = UIStackView(arrangedSubviews: [icon, title, text, main, second])
        column.axis = .vertical
        column.alignment = .center
        column.spacing = 12
        column.setCustomSpacing(26, after: text)
        column.translatesAutoresizingMaskIntoConstraints = false
        addSubview(column)
        NSLayoutConstraint.activate([
            column.centerYAnchor.constraint(equalTo: centerYAnchor),
            column.centerXAnchor.constraint(equalTo: centerXAnchor),
            column.widthAnchor.constraint(lessThanOrEqualToConstant: 340),
            column.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 28),
        ])
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    func show(_ kind: Kind) {
        switch kind {
        case .offline: set(UIImage(systemName: "wifi.slash"), "You're offline", "Check your Wi-Fi or mobile data. Your cart is safe, and this page opens again as soon as you are connected.", "Try again", nil)
        case .busy: set(UIImage(systemName: "clock.arrow.circlepath"), "Can't connect right now", "Healthfield is not answering. This is usually over in a minute or two.", "Try again", nil)
        case .locked: set(UIImage(systemName: "lock.fill"), "Your account is locked", "Only you can open your orders and prescriptions on this phone.", "Unlock", "Go to Home")
        case .hidden: set(UIImage(named: "MenuHome"), "Healthfield Pharmacy", "", nil, nil)
        }
        accessibilityIdentifier = "message.\(kind)"
        isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: title)
    }

    private func set(_ image: UIImage?, _ title: String, _ text: String, _ main: String?, _ second: String?) {
        icon.image = image
        self.title.text = title
        self.text.text = text
        self.main.configuration?.title = main
        self.main.isHidden = main == nil
        self.second.configuration?.title = second
        self.second.isHidden = second == nil
    }
}

private extension UIFont {
    func bold() -> UIFont { fontDescriptor.withSymbolicTraits(.traitBold).map { UIFont(descriptor: $0, size: 0) } ?? self }
}
