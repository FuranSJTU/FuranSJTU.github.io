#!/bin/zsh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
app="$tmp/光隙实况配对.app"
mkdir -p "$app/Contents/MacOS" "$HOME/Applications"
cat > "$app/Contents/Info.plist" <<'PLIST'
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.furan.PhotoPairing</string>
<key>CFBundleName</key><string>光隙实况配对</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>LiveMatch</string>
<key>CFBundleVersion</key><string>2</string>
<key>NSPhotoLibraryUsageDescription</key><string>为光隙照片工作台上传和历史照片查找匹配的实况视频，仅在本机处理，不修改图库。</string>
</dict></plist>
PLIST
swiftc -O PhotoPair.swift -o "$app/Contents/MacOS/LiveMatch"
codesign -s - "$app"
ditto "$app" "$HOME/Applications/光隙实况配对.app"
codesign --verify "$HOME/Applications/光隙实况配对.app"
