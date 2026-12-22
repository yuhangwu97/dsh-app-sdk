# Third-party notices for the enterprise workbench

The Studio enterprise workbench vendors small, locally adapted copies of DSH
client UI sources so its bundle does not import DSH package internals at build
time. The adapted files keep upstream behavior; only their imports, prop types
and unused stylesheet rules are local. The upstream packages below are
distributed under the MIT License.

## Adapted files

| Local file | Upstream package | Version | Upstream source |
| --- | --- | --- | --- |
| `AppFrame.tsx` | `@deepseek-ai/dsh-client-ui-layout` | 0.2.2-rc.5 | `src/client/AppFrame.tsx` |
| `DocumentTitle.tsx` | `@deepseek-ai/dsh-client-ui-layout` | 0.2.2-rc.5 | `src/client/DocumentTitle.tsx` |
| `columns.ts` | `@deepseek-ai/dsh-client-ui-layout` | 0.2.2-rc.5 | `src/client/columns.ts` |
| `AppFrame.module.css` | `@deepseek-ai/dsh-client-ui-layout` | 0.2.2-rc.5 | `src/client/AppFrame.module.css` |
| `HeroShell.module.css` | `@deepseek-ai/dsh-client-ui-conversation` | 0.2.2-rc.5 | `src/client/skeleton/HeroShell.module.css` (`.root`, `.stack`, `.headline` subset) |
| `control-row-layout.ts` | `@deepseek-ai/dsh-client-ui-conversation` | 0.2.2-rc.5 | `src/client/skeleton/control-row-layout.ts` |
| `message-clock.ts` | `@deepseek-ai/dsh-client-ui-chat` | 0.2.2-rc.5 | `src/client/chat/message-chrome.ts` (`formatMessageClock` subset) |

`frame-types.ts` is a hand-written local projection of the shell props these
files consume; it copies no upstream code.

The upstream sources are from DeepSeek Harness 0.2.2-rc.5,
<https://github.com/deepseek-ai/deepseek-harness>. Each adapted file carries a
header comment naming its source and license. React, React DOM and Scheduler are
covered by `NOTICE.txt`.

## MIT License

Copyright (c) 2026 DeepSeek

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
