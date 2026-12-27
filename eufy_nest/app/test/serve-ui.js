"use strict";
// The page against the made-up house, for screenshots: node test/serve-ui.js <port> <dir> [guide]
const { make } = require("./fake-ui");

(async () => {
  const { ui } = make({ dir: process.argv[3], guideDone: process.argv[4] !== "guide", bigStore: true, lang: process.argv[5] || "da", rich: process.argv[6] === "rich" });
  await ui.listen(Number(process.argv[2]), "127.0.0.1");
  process.stdout.write(`ready ${process.pid}\n`);
})();
