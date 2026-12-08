import AppKit
import CoreGraphics
import Foundation

// MARK: - ColorPaletteEngine
// Extracts a rich, cinematic ambient color palette from album artwork or artist photography.

enum ColorPaletteEngine {
    static func extractPalette(from imageData: Data) -> ColorPalette {
        guard let image = NSImage(data: imageData) else { return .default }
        return extractPalette(from: image)
    }

    static func extractPalette(from image: NSImage) -> ColorPalette {
        guard let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return .default
        }

        let width = 72
        let height = 72
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return .default
        }

        ctx.interpolationQuality = .medium
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let data = ctx.data else { return .default }

        let total = width * height
        let buf = data.bindMemory(to: UInt8.self, capacity: total * 4)

        var hueBuckets = Array(repeating: (r: 0.0, g: 0.0, b: 0.0, weight: 0.0), count: 16)
        var sumR = 0.0, sumG = 0.0, sumB = 0.0

        for i in 0..<total {
            let off = i * 4
            let r = Double(buf[off]) / 255.0
            let g = Double(buf[off + 1]) / 255.0
            let b = Double(buf[off + 2]) / 255.0

            sumR += r
            sumG += g
            sumB += b

            let (h, s, v) = rgbToHSV(r: r, g: g, b: b)
            if s > 0.14 && v > 0.14 && v < 0.96 {
                let idx = min(Int(h * 16.0), 15)
                let w = pow(s, 1.4) * (0.4 + 0.6 * v)
                hueBuckets[idx].r += r * w
                hueBuckets[idx].g += g * w
                hueBuckets[idx].b += b * w
                hueBuckets[idx].weight += w
            }
        }

        let avgR = sumR / Double(total)
        let avgG = sumG / Double(total)
        let avgB = sumB / Double(total)
        let sortedBuckets = hueBuckets.filter { $0.weight > 0.5 }.sorted { $0.weight > $1.weight }

        var dominantHue: Double
        var dominantSat: Double
        var dominantVal: Double

        if let top = sortedBuckets.first {
            let dr = top.r / top.weight
            let dg = top.g / top.weight
            let db = top.b / top.weight
            (dominantHue, dominantSat, dominantVal) = rgbToHSV(r: dr, g: dg, b: db)
        } else {
            // Monochrome or very moody low-saturation art: craft a refined warm/cool slate tint
            let luma = avgR * 0.299 + avgG * 0.587 + avgB * 0.114
            dominantHue = luma > 0.45 ? 0.08 : 0.60 // warm amber-bronze or midnight indigo
            dominantSat = 0.26
            dominantVal = 0.55
        }

        var secondaryHue = fmod(dominantHue + 0.09, 1.0)
        if sortedBuckets.count > 1 {
            let second = sortedBuckets[1]
            let (sh, _, _) = rgbToHSV(
                r: second.r / second.weight,
                g: second.g / second.weight,
                b: second.b / second.weight
            )
            secondaryHue = sh
        }

        let satBase = max(0.28, min(0.78, dominantSat))
        let accentRGB = hsvToRGB(h: dominantHue, s: max(0.42, min(0.82, satBase + 0.12)), v: max(0.68, min(0.95, dominantVal + 0.18)))
        let highlightRGB = hsvToRGB(h: dominantHue, s: max(0.18, satBase * 0.42), v: 0.96)
        let primaryRGB = hsvToRGB(h: dominantHue, s: min(0.62, satBase * 0.85), v: 0.28)
        let secondaryRGB = hsvToRGB(h: secondaryHue, s: min(0.56, satBase * 0.78), v: 0.22)
        let bgRGB = hsvToRGB(h: dominantHue, s: min(0.42, satBase * 0.6), v: 0.07)
        let glassRGB = hsvToRGB(h: dominantHue, s: min(0.55, satBase * 0.72), v: 0.24)

        return ColorPalette(
            primary: toHex(primaryRGB),
            secondary: toHex(secondaryRGB),
            accent: toHex(accentRGB),
            highlight: toHex(highlightRGB),
            background: toHex(bgRGB),
            glassTint: String(
                format: "rgba(%d, %d, %d, 0.34)",
                Int(glassRGB.0 * 255),
                Int(glassRGB.1 * 255),
                Int(glassRGB.2 * 255)
            ),
            glowRgb: String(
                format: "%d, %d, %d",
                Int(accentRGB.0 * 255),
                Int(accentRGB.1 * 255),
                Int(accentRGB.2 * 255)
            )
        )
    }

    static func rgbToHSV(r: Double, g: Double, b: Double) -> (Double, Double, Double) {
        let maxC = max(r, g, b)
        let minC = min(r, g, b)
        let delta = maxC - minC

        var h = 0.0
        let s = maxC > 0 ? delta / maxC : 0
        let v = maxC

        if delta > 0 {
            if maxC == r {
                h = (g - b) / delta
            } else if maxC == g {
                h = 2.0 + (b - r) / delta
            } else {
                h = 4.0 + (r - g) / delta
            }
            h /= 6.0
            if h < 0 { h += 1.0 }
        }
        return (h, s, v)
    }

    static func hsvToRGB(h: Double, s: Double, v: Double) -> (Double, Double, Double) {
        if s <= 0 { return (v, v, v) }
        let wrappedH = h - floor(h)
        let i = Int(wrappedH * 6.0)
        let f = wrappedH * 6.0 - Double(i)
        let p = v * (1.0 - s)
        let q = v * (1.0 - f * s)
        let t = v * (1.0 - (1.0 - f) * s)
        switch i % 6 {
        case 0: return (v, t, p)
        case 1: return (q, v, p)
        case 2: return (p, v, t)
        case 3: return (p, q, v)
        case 4: return (t, p, v)
        default: return (v, p, q)
        }
    }

    private static func toHex(_ rgb: (Double, Double, Double)) -> String {
        String(
            format: "#%02x%02x%02x",
            max(0, min(255, Int(rgb.0 * 255))),
            max(0, min(255, Int(rgb.1 * 255))),
            max(0, min(255, Int(rgb.2 * 255)))
        )
    }
}
