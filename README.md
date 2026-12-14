<p align="center">
  <img src=".github/assets/banner.jpg" alt="Instagram Browser" width="100%">
</p>

# Instagram Browser

A focused Android browser for Instagram: the official website in a single WebView, with downloads, a proper video player, gesture controls and a clean, distraction-free interface. No account automation, no private APIs, no replacement frontend: you sign in on Instagram's own site and everything else is local.

## Features

- **Downloads:** save Reels, photos, carousels, stories and shared media (including from DMs) from the ⋯ menu, with quality choices and clean filenames
- **Player controls:** translucent on-player bar with seek, play/pause, speed, volume, mute and loop, plus picture-in-picture and full-page view
- **Hold to pause, immersive:** press and hold anywhere on a Reel to pause it with a clean, interface-free view; release to resume
- **Clean view:** the eye button swaps into the bottom-nav Reels slot for a chrome-free look that stays put while scrolling
- **Double-tap to like:** on Reels, photos, videos and carousels, with a subtle heart; never unlikes
- **Gesture navigation:** swipe sideways to switch tabs, long-press Home to open Settings (no floating buttons anywhere)
- **Autoplay & sound controls:** per-Reel auto-play toggle and sound on/off preferences that apply even without the player bar
- **Less clutter:** sponsored-content and tracker blocking, declutter options, auto-scroll after each Reel, ad skipping
- **Everyday tools:** find in page, bookmarks, pull-to-refresh, daily usage limits, settings backup/restore

## Usage

1. Install the APK from [Releases](https://github.com/0xarchit-void/Instagram-Browser/releases) and sign in with your own Instagram account.
2. The app always opens on Home when freshly launched; deep links (shared/reposted Instagram links) open where they point, and returning from the background keeps your place.
3. Gestures:

   | Gesture | What happens |
   | --- | --- |
   | Tap Home (bottom nav) | Instagram Home, as usual |
   | **Long-press Home** | Open app Settings |
   | Hold a Reel | Pause + immersive view; release resumes |
   | Double-tap media | Like (with heart), never unlike |
   | Swipe sideways | Switch Instagram tabs |
   | ⋯ menu on a post/Reel | Download options |
   | Eye button (player bar) | Clean view: eye swaps into the nav Reels slot; tap it again to exit |

### Settings: long-press Home

There is no floating settings button. To open Settings, press and hold (about half a second) the **Home icon in Instagram's bottom navigation bar**. A normal tap still goes Home as usual, and holding does not trigger Home navigation. This works from any main tab where the bottom bar is visible.

## Build from source

Requirements: JDK 17, Android SDK 36 (platforms + build-tools), and Node.js (JavaScript assets are minified with Terser at build time).

```bash
./gradlew assembleDebug     # signed with the debug key, for development
./gradlew assembleRelease   # unsigned; sign it yourself (below)
```

To produce a signed release locally, align and sign the unsigned APK with your own
keystore (kept outside the repo, e.g. `__local__/release.jks`):

```bash
zipalign -f -p 4 app/build/outputs/apk/release/app-release-unsigned.apk aligned.apk
apksigner sign --ks __local__/release.jks --ks-key-alias release \
  --ks-pass env:STORE_PASSWORD --key-pass env:KEY_PASSWORD \
  --out app/build/outputs/apk/release/app-release.apk aligned.apk
```

Releases are cut from version tags (`v1.2.3`) by GitHub Actions, which signs with the keystore stored in repository secrets. See [`.github/workflows/release.yml`](.github/workflows/release.yml).

> **Disclaimer:** Instagram Browser is an unofficial, open-source browser wrapper and is not affiliated with Instagram or Meta. It only loads Instagram's official website and performs no automation, scraping or private API calls, so accounts cannot be actioned by using it. However, no third-party tool can guarantee zero risk with any service, so **use it at your own risk**.

## License

[GNU General Public License v3.0](LICENSE)
