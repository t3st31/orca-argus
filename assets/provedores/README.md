# Provider icons

`scripts/build-icons.mjs` builds these files from `scripts/marcas/`.

- `marcas/<key>.webp`: a provider's logo on a light or dark tile. Most logos (the SVG files in
  `scripts/marcas/`) come from [lobe-icons](https://github.com/lobehub/lobe-icons), under the MIT
  license below. The rest (the PNG files) come from the ARGUS Desktop icon set. Each logo is a
  trademark of its owner and is shown only to identify the provider you connect to.
- `gerados/<letter>-<color>.webp`: icons for providers without a logo. Each one is a white initial on
  a two-color field, in several colors per letter, so every provider gets an icon of its own. They
  are part of this plugin (MIT).

## lobe-icons license

```
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
