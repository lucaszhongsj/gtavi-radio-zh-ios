import SwiftUI
import UIKit

/// 单行自动滚动文字（跑马灯）
struct MarqueeText: View {
    let text: String
    let font: Font
    let color: Color
    /// 每秒滑动点数
    var speed: CGFloat = 40

    @State private var containerWidth: CGFloat = 0
    @State private var textWidth: CGFloat = 0
    @State private var offset: CGFloat = 0
    @State private var animationToken = UUID()

    private var needsScroll: Bool { textWidth > containerWidth + 1 }

    var body: some View {
        GeometryReader { geo in
            let gap: CGFloat = 48
            HStack(spacing: gap) {
                label
                if needsScroll {
                    label
                }
            }
            .offset(x: offset)
            .frame(width: geo.size.width, alignment: .leading)
            .clipped()
            .onAppear {
                containerWidth = geo.size.width
                restartAnimation(token: animationToken)
            }
            .onChange(of: geo.size.width) { _, newValue in
                containerWidth = newValue
                restartAnimation(token: UUID())
            }
            .onChange(of: text) { _, _ in
                restartAnimation(token: UUID())
            }
        }
        .frame(height: 24)
        .clipped()
    }

    private var label: some View {
        Text(text)
            .font(font)
            .foregroundStyle(color)
            .lineLimit(1)
            .fixedSize()
            .background(
                GeometryReader { g in
                    Color.clear
                        .onAppear { textWidth = g.size.width }
                        .onChange(of: text) { _, _ in textWidth = g.size.width }
                }
            )
    }

    private func restartAnimation(token: UUID) {
        animationToken = token
        offset = 0
        guard needsScroll, textWidth > 0 else { return }
        let distance = textWidth + 48
        let duration = Double(distance / max(speed, 1))
        withAnimation(.linear(duration: duration).repeatForever(autoreverses: false)) {
            offset = -distance
        }
    }
}
