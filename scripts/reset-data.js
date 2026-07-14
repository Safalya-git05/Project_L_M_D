const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const seedPath = path.join(root, "data", "seed.json");
const dbPath = path.join(root, "data", "db.json");

fs.copyFileSync(seedPath, dbPath);
console.log(`Seed data copied to ${dbPath}`);
