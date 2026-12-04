import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function config(phase: string): NextConfig {
  if (phase !== PHASE_DEVELOPMENT_SERVER) return { output: 'export' };
  const development: NextConfig = {
    devIndicators: false,
    agentRules: false,
    experimental: { agentUpgrade: false },
  };
  if (process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1') return development;
  return {
    ...development,
    async rewrites() {
      return [
        { source: '/api/:path*', destination: 'http://127.0.0.1:3000/api/:path*' },
        { source: '/download/:path*', destination: 'http://127.0.0.1:3000/download/:path*' },
      ];
    },
  };
}
