import UIKit

extension UIColor {
    convenience init(hex: Int) {
        self.init(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }

    static let brand = UIColor(hex: 0x8B238E)
    static let statusStrip = UIColor(hex: 0x5E2075)
}

/// The bottom menu, in the website's own colours and icons.
final class MenuBar: UIView {
    static let height: CGFloat = 56

    var tapped: ((Tab) -> Void)?
    var selected: Tab? { didSet { items.forEach { $1.isSelected = $0 == selected } } }
    var cartCount = 0 {
        didSet { items[.cart]?.set(title: cartCount > 0 ? "Cart (\(cartCount))" : "Cart") }
    }

    private var items: [Tab: MenuItem] = [:]
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        if let gradient = layer as? CAGradientLayer {
            gradient.colors = [UIColor(hex: 0x5B2073).cgColor, UIColor(hex: 0x85268B).cgColor]
            gradient.startPoint = CGPoint(x: 0, y: 0.4)
            gradient.endPoint = CGPoint(x: 1, y: 0.6)
        }
        accessibilityTraits = .tabBar
        accessibilityIdentifier = "menu"
        let row = UIStackView()
        row.distribution = .fillEqually
        for tab in Tab.allCases {
            let item = MenuItem(title: tab.rawValue, image: UIImage(named: "Menu\(tab.rawValue)"))
            item.accessibilityIdentifier = "menu.\(tab.rawValue)"
            item.addAction(UIAction { [weak self] _ in self?.tapped?(tab) }, for: .touchUpInside)
            items[tab] = item
            row.addArrangedSubview(item)
        }
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: topAnchor),
            row.heightAnchor.constraint(equalToConstant: MenuBar.height),
            row.leadingAnchor.constraint(equalTo: leadingAnchor),
            row.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError("Not used") }
}

private final class MenuItem: UIControl {
    private let icon = UIImageView()
    private let label = UILabel()

    init(title: String, image: UIImage?) {
        super.init(frame: .zero)
        icon.image = image
        icon.contentMode = .scaleAspectFit
        label.font = .systemFont(ofSize: 11, weight: .medium)
        label.textAlignment = .center
        label.adjustsFontSizeToFitWidth = true
        let column = UIStackView(arrangedSubviews: [icon, label])
        column.axis = .vertical
        column.alignment = .center
        column.spacing = 3
        column.isUserInteractionEnabled = false
        column.translatesAutoresizingMaskIntoConstraints = false
        addSubview(column)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 22),
            icon.heightAnchor.constraint(equalToConstant: 22),
            column.centerYAnchor.constraint(equalTo: centerYAnchor),
            column.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 2),
            column.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -2),
        ])
        isAccessibilityElement = true
        // The label is small, so holding a finger on it shows it large for those who use large text.
        showsLargeContentViewer = true
        largeContentImage = image
        addInteraction(UILargeContentViewerInteraction())
        set(title: title)
        colour()
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    func set(title: String) {
        label.text = title
        accessibilityLabel = title
        largeContentTitle = title
    }

    override var isSelected: Bool { didSet { colour() } }
    override var isHighlighted: Bool { didSet { alpha = isHighlighted ? 0.6 : 1 } }

    private func colour() {
        let colour = isSelected ? UIColor(hex: 0x42C75E) : UIColor.white.withAlphaComponent(0.78)
        icon.tintColor = colour
        label.textColor = colour
        accessibilityTraits = isSelected ? [.button, .selected] : .button
    }
}
