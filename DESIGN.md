# Dashboard design

The dashboard is an operator's work surface: see what the assistant asked, what it got, what was held back, and decide on drafts. It is plain HTML, CSS and JavaScript in [`src/dashboard`](src/dashboard), with no build step and no external requests.

## Layout

| Width | Arrangement |
| --- | --- |
| 1320 px and up | Three independent columns: tool calls, the selected call, drafts waiting for a decision |
| 900 to 1319 px | Tool calls on the left, drafts above the selected call on the right |
| Under 900 px | Drafts first, then tool calls. A call opens in place under its row |

The page uses the full window width.

## Tokens

- Base `#110e17`, panels `#18141f`, raised surfaces `#211c2b`.
- Accent purple `#7c3aed`, used for the primary action, selection and focus.
- State colors carry meaning only: green allowed, amber redacted, red refused or failed, lilac draft or decided by a person. Each also has an icon and a word.
- Type is Inter or Plus Jakarta Sans when installed, otherwise the system sans-serif, with tabular numerals. A monospace face appears only in code and JSON blocks.
- Body text 14 px, secondary text 12 to 13 px.

## Behaviour

Motion is limited to a short entrance for new calls and press feedback, and is switched off when reduced motion is requested. The call list is one tab stop with arrow key navigation. New data does not move focus. Removed values show as marks such as "card removed".

Checked on 2026-12-30 in headless Chromium at 390, 768, 1024, 1280, 1600 and 2560 px: no sideways scroll and no console errors. Screen readers were not tried.
