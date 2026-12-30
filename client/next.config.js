/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Never publish source maps: they would expose the original, readable code
  // in the browser's DevTools. Production must run `next build` + `next start`;
  // `next dev` always serves readable source.
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  webpack: (config) => {
    // pdfjs-dist (RFI markup viewer) has a Node-only require("canvas") that
    // never runs in the browser — tell webpack not to try to bundle it.
    config.resolve.alias.canvas = false;
    return config;
  },
};

module.exports = nextConfig;
