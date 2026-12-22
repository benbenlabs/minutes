# Roadmap

The 3.0.1 source preview is feature-frozen. Current priorities are capture reliability, responsiveness and recovery. The ideas below are for discussion after this review. None implies a release date or a commitment to build a feature.

## Next

- Improve handling of ambiguous speaker labels, mixed-language text and incomplete exports without silently changing the original.
- Make it easier to see the last confirmed save and to check a restore against its source.
- Expand synthetic coverage of repeated speakers, interruptions, long meetings, browser restarts and project file round trips.
- Keep the companion, guide and extension buildable from a clean checkout.

## Explore

- More documented file conventions with explicit preview controls.
- Optional on-device summaries where the browser and hardware support them. Keep downloads opt-in.
- Additional platform adapters only where a supported, authorized path preserves user control and core features work independently.

## Good first contributions

| Task | How to demonstrate it |
| --- | --- |
| Improve an import error | Add a short fictional input, assert the line number, and verify the error omits the words. |
| Add a multilingual speaker fixture | Show that exact labels and corrections survive a JSON round trip. |
| Improve a guide search term | Add a common synonym and show the expected topic is discoverable offline. |
| Clarify backup instructions | Compare project and library contents with one fictional example and link the related recovery article. |

Check [existing issues](https://github.com/benbenlabs/minutes/issues) first. Follow [Security](../SECURITY.md) for confidential concerns. Describe the task you intend to take and agree on its scope with a maintainer.
