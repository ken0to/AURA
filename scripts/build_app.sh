#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "▸ Building AURA (release)..."
swift build -c release

APP_DIR="$ROOT_DIR/AURA.app"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$ROOT_DIR/.build/release/AURA" "$APP_DIR/Contents/MacOS/AURA"
chmod +x "$APP_DIR/Contents/MacOS/AURA"

rm -rf "$APP_DIR/Contents/Resources/web"
cp -R "$ROOT_DIR/Sources/AURA/Resources/web" "$APP_DIR/Contents/Resources/web"

cat > "$APP_DIR/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>AURA</string>
	<key>CFBundleExecutable</key>
	<string>AURA</string>
	<key>CFBundleIconFile</key>
	<string>AppIcon</string>
	<key>CFBundleIdentifier</key>
	<string>com.aura.app</string>
	<key>CFBundleName</key>
	<string>AURA</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>3.0.0</string>
	<key>CFBundleSignature</key>
	<string>AURA</string>
	<key>CFBundleVersion</key>
	<string>3</string>
	<key>LSMinimumSystemVersion</key>
	<string>14.0</string>
	<key>LSUIElement</key>
	<false/>
	<key>NSAppTransportSecurity</key>
	<dict>
		<key>NSAllowsLocalNetworking</key>
		<true/>
		<key>NSAllowsArbitraryLoads</key>
		<true/>
	</dict>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSMicrophoneUsageDescription</key>
	<string>AURA can optionally capture live audio input for real-time frequency spectrum visualization and edge illumination.</string>
	<key>NSPrincipalClass</key>
	<string>NSApplication</string>
	<key>NSSupportsAutomaticGraphicsSwitching</key>
	<true/>
</dict>
</plist>
EOF

echo "✓ Built AURA.app successfully at $APP_DIR"

echo "▸ Signing & installing to /Applications/AURA.app..."
xattr -cr "$APP_DIR" 2>/dev/null || true
codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
rm -rf /Applications/AURA.app
cp -R "$APP_DIR" /Applications/AURA.app
xattr -cr /Applications/AURA.app 2>/dev/null || true
codesign --force --deep --sign - /Applications/AURA.app 2>/dev/null || true
echo "✓ Installed /Applications/AURA.app (available in Spotlight, Launchpad & Applications)"
