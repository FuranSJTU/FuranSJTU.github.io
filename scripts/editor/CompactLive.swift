import AVFoundation
import Foundation

// Keep the encoded audio, the track orientation and the variable frame timestamps.
enum ClipError: Error { case invalidInput, conversion, quality }

func readerOutput(_ reader: AVAssetReader, _ track: AVAssetTrack) throws -> AVAssetReaderTrackOutput {
    let settings: [String: Any]? = track.mediaType == .video
        ? [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange] : nil
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw ClipError.invalidInput }
    reader.add(output)
    return output
}

func encode(_ asset: AVAsset, to destination: URL, rate: Int) throws {
    let reader = try AVAssetReader(asset: asset)
    let writer = try AVAssetWriter(outputURL: destination, fileType: .mp4)
    writer.shouldOptimizeForNetworkUse = true
    var channels: [(AVAssetReaderTrackOutput, AVAssetWriterInput)] = []
    for track in asset.tracks where track.mediaType == .video || track.mediaType == .audio {
        let output = try readerOutput(reader, track)
        var settings: [String: Any]?
        if track.mediaType == .video {
            let description = track.formatDescriptions.first as! CMFormatDescription
            let size = CMVideoFormatDescriptionGetDimensions(description)
            let aperture = CMVideoFormatDescriptionGetCleanAperture(description, originIsAtTopLeft: true)
            settings = [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: Int(size.width), AVVideoHeightKey: Int(size.height),
                AVVideoCleanApertureKey: [
                    AVVideoCleanApertureWidthKey: aperture.width, AVVideoCleanApertureHeightKey: aperture.height,
                    AVVideoCleanApertureHorizontalOffsetKey: aperture.midX - Double(size.width)/2,
                    AVVideoCleanApertureVerticalOffsetKey: Double(size.height)/2 - aperture.midY
                ],
                AVVideoCompressionPropertiesKey: [
                    AVVideoAverageBitRateKey: rate,
                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                    AVVideoMaxKeyFrameIntervalDurationKey: 1.0
                ] as [String: Any]
            ]
        }
        let format = track.formatDescriptions.first as! CMFormatDescription
        let input = AVAssetWriterInput(mediaType: track.mediaType, outputSettings: settings, sourceFormatHint: format)
        if track.mediaType == .video {
            input.transform = track.preferredTransform
            input.mediaTimeScale = track.naturalTimeScale
        }
        guard writer.canAdd(input) else { throw ClipError.invalidInput }
        writer.add(input)
        channels.append((output, input))
    }
    guard writer.startWriting(), reader.startReading() else { throw ClipError.conversion }
    writer.startSession(atSourceTime: .zero)
    while !channels.isEmpty {
        guard writer.status == .writing else { throw writer.error ?? ClipError.conversion }
        var progressed = false
        for i in channels.indices.reversed() {
            let (output, input) = channels[i]
            guard input.isReadyForMoreMediaData else { continue }
            progressed = true
            if let sample = output.copyNextSampleBuffer() {
                guard input.append(sample) else { throw writer.error ?? ClipError.conversion }
            } else {
                input.markAsFinished()
                channels.remove(at: i)
            }
        }
        if !progressed { Thread.sleep(forTimeInterval: 0.001) }
    }
    guard reader.status == .completed else { throw reader.error ?? ClipError.conversion }
    writer.endSession(atSourceTime: asset.duration)
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    guard writer.status == .completed else { throw writer.error ?? ClipError.conversion }
}

// Compare decoded luma in 8x8 blocks across the clip. Reject visible outliers.
func similarity(_ a: CVPixelBuffer, _ b: CVPixelBuffer) throws -> Double {
    let width = CVPixelBufferGetWidth(a), height = CVPixelBufferGetHeight(a)
    guard width == CVPixelBufferGetWidth(b), height == CVPixelBufferGetHeight(b) else { throw ClipError.quality }
    CVPixelBufferLockBaseAddress(a, .readOnly)
    CVPixelBufferLockBaseAddress(b, .readOnly)
    defer {
        CVPixelBufferUnlockBaseAddress(a, .readOnly)
        CVPixelBufferUnlockBaseAddress(b, .readOnly)
    }
    let left = CVPixelBufferGetBaseAddressOfPlane(a, 0)!.assumingMemoryBound(to: UInt8.self)
    let right = CVPixelBufferGetBaseAddressOfPlane(b, 0)!.assumingMemoryBound(to: UInt8.self)
    let strideA = CVPixelBufferGetBytesPerRowOfPlane(a, 0)
    let strideB = CVPixelBufferGetBytesPerRowOfPlane(b, 0)
    var sum = 0.0, count = 0.0
    for y in stride(from: 0, through: height - 8, by: 16) {
        for x in stride(from: 0, through: width - 8, by: 16) {
            var sa = 0.0, sb = 0.0, squares = 0.0, product = 0.0
            for row in y..<(y + 8) {
                for col in x..<(x + 8) {
                    let u = Double(left[row * strideA + col]), v = Double(right[row * strideB + col])
                    sa += u
                    sb += v
                    squares += u*u + v*v
                    product += u*v
                }
            }
            let meanProduct = 2*sa*sb/4096, meanSquares = (sa*sa + sb*sb)/4096
            let brightness = (meanProduct + 6.5025) / (meanSquares + 6.5025)
            sum += brightness * (product/32 - meanProduct + 58.5225) / (squares/64 - meanSquares + 58.5225)
            count += 1
        }
    }
    return sum/count
}

func verify(_ source: AVAsset, _ result: AVAsset) throws {
    guard let before = source.tracks(withMediaType: .video).first,
          let after = result.tracks(withMediaType: .video).first,
          before.naturalSize == after.naturalSize, before.preferredTransform == after.preferredTransform,
          source.tracks(withMediaType: .audio).count == result.tracks(withMediaType: .audio).count,
          abs(source.duration.seconds - result.duration.seconds) < 0.05 else { throw ClipError.quality }
    for (audio, copy) in zip(source.tracks(withMediaType: .audio), result.tracks(withMediaType: .audio)) {
        guard abs(audio.timeRange.duration.seconds - copy.timeRange.duration.seconds) < 0.05 else { throw ClipError.quality }
    }
    let original = try AVAssetReader(asset: source), compact = try AVAssetReader(asset: result)
    let left = try readerOutput(original, before), right = try readerOutput(compact, after)
    guard original.startReading(), compact.startReading() else { throw ClipError.quality }
    var scores: [Double] = []
    while let a = left.copyNextSampleBuffer() {
        guard let b = right.copyNextSampleBuffer(),
              abs(a.presentationTimeStamp.seconds - b.presentationTimeStamp.seconds) < 0.005,
              let first = a.imageBuffer, let second = b.imageBuffer else { throw ClipError.quality }
        scores.append(try similarity(first, second))
    }
    guard right.copyNextSampleBuffer() == nil, original.status == .completed, compact.status == .completed,
          let worst = scores.min() else { throw ClipError.quality }
    let mean = scores.reduce(0,+)/Double(scores.count)
    print(scores.count, mean, worst)
    guard mean >= 0.97 && worst >= 0.94 else { throw ClipError.quality }
}

do {
    let source = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
    let destination = URL(fileURLWithPath: CommandLine.arguments[2])
    try encode(source, to: destination, rate: Int(CommandLine.arguments[3])!)
    try verify(source, AVURLAsset(url: destination))
} catch {
    print(error)
    exit(1)
}
