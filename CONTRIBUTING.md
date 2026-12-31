# Working on the example

Use Node.js 24 or newer. Before proposing a change, run `npm ci --ignore-scripts`, `npm run check`, `npm test` and `npm run demo -- --once`.

Keep the data invented, the tool scope narrow and the examples runnable. When you change a boundary, add a test that tries to get past it. Update the README and SECURITY.md when behaviour changes. Do not commit secrets, customer data, `.support-data` or `node_modules`.

MIT licensed. Please open an issue to discuss a change before sending a pull request.
