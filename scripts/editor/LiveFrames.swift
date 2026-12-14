import AVFoundation
import AppKit

// Decode with the track transform applied, as it will appear during playback.
let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let dir = URL(fileURLWithPath: CommandLine.arguments[2])
let frames = AVAssetImageGenerator(asset: asset)
frames.appliesPreferredTrackTransform = true
frames.maximumSize = CGSize(width: 240, height: 240)
frames.requestedTimeToleranceBefore = CMTime(seconds: 0.08, preferredTimescale: 600)
frames.requestedTimeToleranceAfter = frames.requestedTimeToleranceBefore
for (index, fraction) in [0.32, 0.5, 0.68].enumerated() {
    let time = CMTimeMultiplyByFloat64(asset.duration, multiplier: fraction)
    let frame = try frames.copyCGImage(at: time, actualTime: nil)
    let image = NSBitmapImageRep(cgImage: frame)
    guard let data = image.representation(using: .png, properties: [:]) else { exit(1) }
    try data.write(to: dir.appendingPathComponent("frame-\(index).png"))
}
