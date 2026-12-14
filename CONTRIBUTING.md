# Contributing

Thanks for helping improve Instagram Browser. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first.

## Setup

- JDK 17
- Android SDK 36 (`platforms;android-36`, `build-tools;36.0.0`)
- Node.js 20+ (JavaScript assets are minified with Terser at build time)

```bash
./gradlew assembleDebug    # development build
./gradlew assembleRelease  # unsigned release build
```

JavaScript in `app/src/main/assets/` is the source of truth — edit it there and
let the build minify it. Generated copies land in `build/generated/assets/minified`;
never edit those.

## Ground rules

- **No secrets in the repo, ever.** Keystores live in the gitignored `__local__/`
  directory locally and in GitHub Actions secrets for releases. If a keystore or
  password ever lands in a commit, treat it as compromised and rotate it.
- Keep the browser architecture: one official-site WebView, no private APIs, no
  request rewriting, no automation of account actions. See `docs` planning notes
  in the project history for why.
- Reuse existing handlers and infrastructure instead of adding new layers.
  Gesture conflicts should be resolved at their source, and new page behavior
  should dispose of itself on route change, Original Mode, and teardown.
- Prefer event-driven code over timers and polling. Avoid layout reads inside
  scroll and animation paths.

## Commits

Atomic commits with a plain sentence subject (see `git log` for the style) and a
body explaining *why*, not just what. No attribution trailers.

## Testing

- Build both variants: `./gradlew assembleDebug assembleRelease`
- Install on a device or emulator and exercise the affected surface end-to-end
  (sign-in flows normally can't be automated — test with your own account).
- For gesture/player changes, check the interactions around them: scrolling,
  carousels, long-hold, player bar buttons, and tab navigation.
- Include screenshots or screen recordings for UI changes.

## Pull requests

Fill in the PR template, keep changes focused, and call out anything that could
affect sign-in, scrolling, playback or downloads — regressions there outrank new
features.
