const supabaseHost = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname
  : null;

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      ...["/verificar-email", "/cambiar-password", "/panel/profesional/integraciones/callback"].map(source => ({
        source,
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      })),
    ];
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      ...(supabaseHost
        ? [{ protocol: "https", hostname: supabaseHost, pathname: "/storage/v1/object/public/**" }]
        : []),
    ],
  },
  // IMPORTANTE: NO usar output: "export" si tenes /api y cookies
  // output: "export",

  // La guia editorial (SKILL.md) se lee en runtime como system prompt de la
  // redaccion asistida; forzamos su inclusion en el bundle de la route.
  // /nosotros pasó a ser /profesionales (S9). La URL vieja estaba en el sitemap
  // y probablemente indexada, así que redirige en vez de desaparecer.
  async redirects() {
    return [
      { source: "/nosotros", destination: "/profesionales", permanent: true },
      // Rutas cortas que circulan como si fueran páginas (rutas visibles de los
      // anuncios) y nunca existieron. Llevan al tema del hub de Raúl.
      { source: "/pareja/psicologo", destination: "/raul-olmedo-evans/conflictos-de-pareja", permanent: true },
      { source: "/psicologo/en-linea", destination: "/raul-olmedo-evans", permanent: true },
      { source: "/duelo/psicologo", destination: "/raul-olmedo-evans/duelo", permanent: true },
      { source: "/panico/psicologo", destination: "/raul-olmedo-evans/ataque-de-panico", permanent: true },
      { source: "/estres/psicologo", destination: "/raul-olmedo-evans/estres-laboral-y-burnout", permanent: true },
    ];
  },

  outputFileTracingIncludes: {
    "/api/admin/carousels/draft": [
      "./vendor/instagram-slides/SKILL.md",
      "./vendor/smcr-editorial/voz-marca.md",
    ],
    "/api/admin/editorial/export": [
      "./docs/gpt-smcr/01-identidad-y-marca.md",
      "./docs/gpt-smcr/10-instrucciones-gpt.md",
    ],
    // La tarjeta social se compone en runtime y lee el logo del disco. Lo que
    // vive en public/ lo sirve el CDN, no el sistema de archivos de la funcion:
    // sin esta linea el logo no esta ahi y la tarjeta sale sin marca.
    "/og": ["./public/logo.svg"],
    "/api/palig/templates/*": ["./public/forms/palig-cr-reclamo-2023.pdf"],
  },
};

export default nextConfig;
