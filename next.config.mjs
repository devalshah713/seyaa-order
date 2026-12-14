/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack(config, { isServer }) {
    // The Excel reader for the Stock Book import runs in the browser only.
    // Next.js would otherwise also bundle it into the server's copy of the
    // import page, and from there into the Worker, where it can never run and
    // only adds weight. On the server it is an empty module.
    if (isServer) {
      config.resolve.alias = { ...config.resolve.alias, "read-excel-file/universal": false };
    }
    return config;
  },
};

export default nextConfig;
