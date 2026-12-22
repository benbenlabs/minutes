# Dependency notices

The extension uses Lucide and Feather artwork and an adaptation of Microsoft Fluent UI theme tokens. See [NOTICE](NOTICE) for the runtime credits. The companion and build tools also use packages from two lockfiles. This inventory covers packages found in the Windows installation, including installed peers. A package can be used in multiple places. The App and Tools labels describe dependency paths and do not establish which files a build ships. Check each platform and bundle before redistribution.

## Installed database peer

`@electric-sql/pglite@0.5.8` — Installed peer of db0. The package includes Apache 2.0. Its README also identifies PostgreSQL terms for changes to Postgres. Confirm matching upstream notices before distributing database code. The [upstream PostgreSQL notice](https://github.com/electric-sql/pglite/blob/main/POSTGRES-LICENSE) is a reference to the current branch. Verify it against the exact release.

## Direct packages

| Component | Use | Package | Version | Declared license |
| --- | --- | --- | --- | --- |
| Extension tools | Tools | @eslint/js | 9.39.5 | MIT |
| Extension tools | Tools | @types/chrome | 0.1.43 | MIT |
| Extension tools | Tools | eslint | 9.39.5 | MIT |
| Extension tools | Tools | globals | 15.15.0 | MIT |
| Extension tools | Tools | prettier | 3.9.6 | MIT |
| Extension tools | Tools | typescript | 5.9.3 | Apache-2.0 |
| Companion | App | @radix-ui/react-dialog | 1.1.23 | MIT |
| Companion | App | @radix-ui/react-slot | 1.3.3 | MIT |
| Companion | App | @radix-ui/react-tooltip | 1.2.16 | MIT |
| Companion | App | @tailwindcss/vite | 4.3.3 | MIT |
| Companion | App | @tanstack/react-router | 1.170.42 | MIT |
| Companion | App | @tanstack/react-start | 1.168.61 | MIT |
| Companion | App | class-variance-authority | 0.7.1 | Apache-2.0 |
| Companion | App | clsx | 2.1.1 | MIT |
| Companion | App | lucide-react | 0.510.0 | ISC |
| Companion | App | react | 19.2.8 | MIT |
| Companion | App | react-dom | 19.2.8 | MIT |
| Companion | App | sonner | 2.0.8 | MIT |
| Companion | App | tailwind-merge | 3.6.0 | MIT |
| Companion | App | tailwindcss | 4.3.3 | MIT |
| Companion | App | tw-animate-css | 1.4.0 | MIT |
| Companion | App | zod | 4.6.7 | MIT |
| Companion | App | zustand | 5.0.15 | MIT |
| Companion | Tools | @axe-core/playwright | 4.13.0 | MPL-2.0 |
| Companion | Tools | @eslint/js | 10.0.1 | MIT |
| Companion | Tools | @types/node | 22.20.1 | MIT |
| Companion | Tools | @types/react | 19.2.18 | MIT |
| Companion | Tools | @types/react-dom | 19.2.5 | MIT |
| Companion | Tools | @vitejs/plugin-react | 5.2.0 | MIT |
| Companion | Tools | eslint | 10.9.1 | MIT |
| Companion | Tools | eslint-config-prettier | 10.1.8 | MIT |
| Companion | Tools | eslint-plugin-react-hooks | 7.1.1 | MIT |
| Companion | Tools | eslint-plugin-react-refresh | 0.5.6 | MIT |
| Companion | Tools | globals | 17.12.0 | MIT |
| Companion | Tools | lightningcss | 1.33.0 | MPL-2.0 |
| Companion | Tools | nitro | 3.0.260610-beta | MIT |
| Companion | Tools | playwright | 1.62.1 | Apache-2.0 |
| Companion | Tools | prettier | 3.9.6 | MIT |
| Companion | Tools | typescript | 5.9.3 | Apache-2.0 |
| Companion | Tools | typescript-eslint | 8.69.0 | MIT |
| Companion | Tools | vite | 8.2.6 | MIT |

## Where the notices came from

The [installed-package inventory](docs/DEPENDENCIES.json) records the license declared in each package manifest. Each entry links by identifier to one or more [license texts](docs/DEPENDENCY-LICENSES.txt). Preserve all embedded notices in JavaScript, SVG, CSS and generated sources.

Most texts come from license or notice files in the package itself. The inventory maps additional credit files and bundled notices to their text IDs under `additionalNotices`, including the decompressed Nitro notice. The `noticeSource` field explains README and supplemental sources below.

### License text included in the package README

- `esrecurse@4.3.0` — The License section of README.md contains the two BSD conditions and disclaimer.
- `imurmurhash@0.1.4` — The License (MIT) section of README.md credits Gary Court and Jens Taylor.

### Supplemental license text

The following packages declare a license but omit a standalone copy. The additional texts follow the declared terms. The [MIT permission and warranty terms](https://opensource.org/license/mit) for Keyv, natural-compare and react-remove-scroll-bar use the standard wording from the installed imurmurhash README. Each package keeps its own attribution. The [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) text comes from the same project as the type definitions.

- `@humanfs/types@0.15.0` — README.md identifies Apache 2.0. The standard text comes from the LICENSE file in @humanfs/core@0.19.2.
- `@rolldown/binding-win32-x64-msvc@1.2.19` — The binding declares MIT. The matching rolldown@1.2.19 supplies LICENSE and THIRD-PARTY-LICENSE, including the Rollup and esbuild credits.
- `keyv@4.5.4` — README.md credits Jared Wray under MIT. The permission and warranty terms are supplemental.
- `natural-compare@1.4.0` — The Licence section of README.md credits Lauri Rooden for 2012–2015 and links to MIT. The permission and warranty terms are supplemental.
- `react-remove-scroll-bar@2.3.8` — The manifest names Anton Korzunov as author. README.md declares MIT and credits react-scroll-locky. Neither file supplies a copyright year. The permission and warranty terms are supplemental.

## Lucide and Feather icons

The [Lucide React 0.510.0 notice](https://github.com/lucide-icons/lucide/blob/0.510.0/LICENSE) accompanies `interface-icons.css`, `interface-icons.svg`, `speaker-icons.js` and derived companion assets. Keep the CSS with the SVG sprite. The supplemental MIT text uses the [Feather credit published by Lucide](https://lucide.dev/license) and the same standard terms as above.

ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

MIT License for Feather-derived icons

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Microsoft Fluent UI

Keep the [Fluent UI](https://github.com/microsoft/fluentui/blob/master/LICENSE) attribution in `theme.js`, `theme.css` and the generated companion theme files.

Palette/typography adapted from Microsoft Fluent UI's Teams themes.
Copyright (c) Microsoft Corporation. MIT License.
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
