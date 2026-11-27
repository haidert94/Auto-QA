import type { NextConfig } from 'next';

// Las rutas de detalle de proyecto se reorganizaron por módulo (ver commit de reorganización).
// Estos redirects evitan 404 en marcadores o enlaces externos a las URLs anteriores.
const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: '/projects/:id/icsp', destination: '/projects/:id/calidad/icsp', permanent: false },
      { source: '/projects/:id/ipa', destination: '/projects/:id/calidad/ipa', permanent: false },
      { source: '/projects/:id/performance', destination: '/projects/:id/calidad/performance', permanent: false },
      { source: '/projects/:id/page-objects', destination: '/projects/:id/calidad/page-objects', permanent: false },
      { source: '/projects/:id/code-health', destination: '/projects/:id/calidad/code-health', permanent: false },
      { source: '/projects/:id/automate', destination: '/projects/:id/automatizacion/automate', permanent: false },
      { source: '/projects/:id/load', destination: '/projects/:id/automatizacion/load', permanent: false },
      { source: '/projects/:id/monitors', destination: '/projects/:id/automatizacion/monitors', permanent: false },
      { source: '/projects/:id/monitors/:monitorId', destination: '/projects/:id/automatizacion/monitors/:monitorId', permanent: false },
      { source: '/projects/:id/report', destination: '/projects/:id/reporte', permanent: false },
      { source: '/projects/:id/scenarios/:scenarioId', destination: '/projects/:id/escenarios/:scenarioId', permanent: false },
      { source: '/projects/:id/explorations/:expId', destination: '/projects/:id/exploracion/:expId', permanent: false },
    ];
  },
};

export default nextConfig;
