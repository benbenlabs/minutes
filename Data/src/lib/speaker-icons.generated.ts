/*!
 * Speaker glyphs from Lucide v0.510.0 — ISC License.
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022
 * as part of Feather (MIT). All other copyright (c) for Lucide are held
 * by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/* Generated from the root speaker-icons.js. Do not edit by hand. */
/* canonical-sha256: a7a248f8c7a7531414d4b5e041ac2d4db5c6500829347aa12853fa83da666135 */
import type { SpeakerKind } from "./transcript-contract.generated";

type SpeakerIcon = {
  readonly name: string;
  readonly nodes: readonly (readonly ["path" | "circle", Readonly<Record<string, string>>])[];
};
export const SPEAKER_ICONS: Readonly<Record<SpeakerKind, SpeakerIcon>> = {
  "person": {
    "name": "user-round",
    "nodes": [
      [
        "circle",
        {
          "cx": "12",
          "cy": "8",
          "r": "5"
        }
      ],
      [
        "path",
        {
          "d": "M20 21a8 8 0 0 0-16 0"
        }
      ]
    ]
  },
  "room": {
    "name": "building-2",
    "nodes": [
      [
        "path",
        {
          "d": "M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"
        }
      ],
      [
        "path",
        {
          "d": "M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"
        }
      ],
      [
        "path",
        {
          "d": "M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"
        }
      ],
      [
        "path",
        {
          "d": "M10 6h4"
        }
      ],
      [
        "path",
        {
          "d": "M10 10h4"
        }
      ],
      [
        "path",
        {
          "d": "M10 14h4"
        }
      ],
      [
        "path",
        {
          "d": "M10 18h4"
        }
      ]
    ]
  },
  "dial-in": {
    "name": "phone",
    "nodes": [
      [
        "path",
        {
          "d": "M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"
        }
      ]
    ]
  },
  "group": {
    "name": "users-round",
    "nodes": [
      [
        "path",
        {
          "d": "M18 21a8 8 0 0 0-16 0"
        }
      ],
      [
        "circle",
        {
          "cx": "10",
          "cy": "8",
          "r": "5"
        }
      ],
      [
        "path",
        {
          "d": "M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"
        }
      ]
    ]
  },
  "unknown": {
    "name": "circle-help",
    "nodes": [
      [
        "circle",
        {
          "cx": "12",
          "cy": "12",
          "r": "10"
        }
      ],
      [
        "path",
        {
          "d": "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"
        }
      ],
      [
        "path",
        {
          "d": "M12 17h.01"
        }
      ]
    ]
  }
};
