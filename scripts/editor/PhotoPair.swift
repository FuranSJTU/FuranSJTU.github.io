import Photos
import AppKit
import CryptoKit

struct Target: Decodable {
    let day: String
    let name: String
    let stamp: Double?
    let width: Int
    let height: Int
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
guard let arg = CommandLine.arguments.last, let uuid = UUID(uuidString: arg) else { exit(1) }
let folder = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Caches/PhotoPair-" + uuid.uuidString)
let targets = try JSONDecoder().decode([Target].self, from: Data(contentsOf:folder.appendingPathComponent("targets.json")))
func save(_ states: [String]) {
    try? JSONEncoder().encode(states).write(to:folder.appendingPathComponent("result.json"),options:.atomic)
}
@Sendable func pixels(_ image:NSImage) -> [UInt8]? {
    guard let data=image.tiffRepresentation, let cg=NSBitmapImageRep(data:data)?.cgImage else {return nil}
    var bytes=[UInt8](repeating:0,count:32*32*4)
    return bytes.withUnsafeMutableBytes { buf -> Bool in
        guard let ctx=CGContext(data:buf.baseAddress,width:32,height:32,bitsPerComponent:8,bytesPerRow:128,
            space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else {return false}
        ctx.interpolationQuality = .high
        ctx.draw(cg,in:CGRect(x:0,y:0,width:32,height:32))
        return true
    } ? bytes : nil
}
func scan(){
    let fmt=DateFormatter()
    fmt.dateFormat="yyyy-MM-dd"
    let opts=PHFetchOptions()
    opts.predicate=NSPredicate(format:"(mediaSubtypes & %d) != 0",PHAssetMediaSubtype.photoLive.rawValue)
    let items=PHAsset.fetchAssets(with:.image,options:opts)
    var dates=[String:[PHAsset]]()
    var sizes=[String:[PHAsset]]()
    for i in 0..<items.count {
        let a=items.object(at:i)
        if let date=a.creationDate {dates[fmt.string(from:date),default:[]].append(a)}
        sizes["\(a.pixelWidth)x\(a.pixelHeight)",default:[]].append(a)
    }
    let req=PHImageRequestOptions()
    req.isSynchronous=true
    req.deliveryMode = .highQualityFormat
    req.resizeMode = .exact
    req.isNetworkAccessAllowed=true
    var cache=[String:[UInt8]]()
    var states=[String]()
    for (i,t) in targets.enumerated(){
        let state:String=autoreleasepool {
            guard let im=NSImage(contentsOf:folder.appendingPathComponent("\(i).jpg")),let ref=pixels(im) else {return "error"}
            // EXIF uses camera-local time. Photos displays dates in the Mac's timezone.
            var pool=dates[t.day] ?? []
            if let date=fmt.date(from:t.day) {
                for offset in [-1,1] {
                    let adjacent=fmt.string(from:date.addingTimeInterval(Double(offset)*86400))
                    pool += dates[adjacent] ?? []
                }
            } else {
                pool=sizes["\(t.width)x\(t.height)"] ?? []
            }
            var exact=[PHAsset]()
            var precise=[PHAsset]()
            var matches=[PHAsset]()
            var missing=false
            for a in pool {
                if abs(Double(a.pixelWidth)/Double(a.pixelHeight)-Double(t.width)/Double(t.height)) > 0.025 {continue}
                var close=false
                var timed=false
                if let stamp=t.stamp, let when=a.creationDate {
                    let diff=abs(when.timeIntervalSince1970-stamp)
                    let zone=(diff/900).rounded()
                    timed=zone <= 56 && abs(diff-zone*900) <= 3
                    close=timed && abs(diff-zone*900) <= 1
                    if !timed && fmt.string(from:when) != t.day {continue}
                }
                let k=a.localIdentifier
                if cache[k] == nil {
                    PHImageManager.default().requestImage(for:a,targetSize:CGSize(width:256,height:256),contentMode:.aspectFit,options:req){ img,_ in
                        if let img=img {cache[k]=pixels(img)}
                    }
                }
                guard let test=cache[k] else {missing=true;continue}
                var delta=0
                for j in ref.indices { delta += abs(Int(ref[j])-Int(test[j])) }
                let error=Double(delta)/3072
                if error > 12 {continue}
                let resources=PHAssetResource.assetResources(for:a)
                let named=resources.contains{ (($0.filename ?? "") as NSString).deletingPathExtension.uppercased()==t.name }
                if error < 5 || ((named || timed) && error < 12) {
                    if (named && timed) || (close && error < 5) {exact.append(a)}
                    if named || timed {precise.append(a)}
                    if named || timed || t.stamp == nil {matches.append(a)}
                }
            }
            if !exact.isEmpty {matches=exact}
            else if !precise.isEmpty {matches=precise}
            if matches.isEmpty {return missing ? "unavailable" : "none"}
            // Personal and shared libraries may both hold a copy. Accept identical clips only.
            if matches.count>1 && (exact.isEmpty || matches.count>4) {return "ambiguous"}
            var digest:SHA256.Digest?
            for (index,a) in matches.enumerated() {
                guard let mov=PHAssetResource.assetResources(for:a).first(where:{$0.type == .pairedVideo}) else {return "unavailable"}
                let o=PHAssetResourceRequestOptions()
                o.isNetworkAccessAllowed=true
                let sem=DispatchSemaphore(value:0)
                var ok=false
                let file=folder.appendingPathComponent(index == 0 ? "\(i).MOV" : "\(i)-\(index).MOV")
                PHAssetResourceManager.default().writeData(for:mov,toFile:file,options:o){err in
                    ok=err == nil
                    sem.signal()
                }
                if sem.wait(timeout:.now()+90) == .timedOut || !ok {return "unavailable"}
                if matches.count>1 {
                    guard let bytes=try? Data(contentsOf:file, options:.mappedIfSafe) else {return "unavailable"}
                    let hash=SHA256.hash(data:bytes)
                    if let previous=digest, previous != hash {return "ambiguous"}
                    digest=hash
                }
            }
            return "matched"
        }
        states.append(state)
        save(states)
    }
}
DispatchQueue.main.async {
    PHPhotoLibrary.requestAuthorization(for:.readWrite){ status in
        guard status == .authorized || status == .limited else {save(["denied"]);exit(2)}
        DispatchQueue.global(qos:.userInitiated).async {scan();exit(0)}
    }
}
app.run()
