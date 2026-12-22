# Changelog

## 3.0.1 · Stabilization preview

- Added a static hosting output alongside the portable Node build. Keep the existing origin when moving hosts.
- Separated local extension packaging from website delivery. The Install page explains how to build from reviewed source.
- Reworked temporary memory handling during encrypted backup. Existing capacity and recovery limitations still apply.
- Documented [timer delays and high memory use during large library recovery](KNOWN_ISSUES.md). The owner waived these two release checks for 3.0.1. Both limitations remain open. Live services and capture are unverified.

## 3.0.0 · Earlier review

### Added

- Google Meet and Zoom transcript source choices for authorized text and subtitle imports. Timed text supports elapsed speaker lines and shared Meet time markers.
- A searchable, offline-readable guide and direct help from setup, settings, import, review and recovery.
- A shared capture adapter interface and an independent synthetic source for development.
- Local build instructions, a self-hostable companion server and extension artifact verification.

### Compatibility

Microsoft Teams on the web is the only implemented live integration. Google Meet and Zoom are limited to authorized transcript imports. Use the corresponding restore workflow for existing Minutes archives. Optional OpenAI, Gemini and OpenRouter integrations require your own provider connection and can incur charges. See [platform limits](docs/PLATFORMS.md) and [privacy and permissions](SUPPORT.md#privacy-and-permissions).

### Verification limits

The local review used fictional examples and simulated services. Live Teams behavior, real provider acceptance, native permission prompts and billing remain unverified for this candidate. The throttled responsiveness check missed its target. Larger recovery failures remain open despite smaller successful runs. Accessibility testing is paused.

### Before upgrading

Back up the original vault and project files. Verify a representative restore in a separate profile. Read the [installation and rollback instructions](docs/INSTALL.md). No store or hosted release is announced here.
