/** @type {import("next").NextConfig} */
const nextConfig = {
  turbopack: {
    // Prevent Next from guessing the monorepo root when multiple lockfiles exist.
    root: __dirname,
  },
};

module.exports = nextConfig;

