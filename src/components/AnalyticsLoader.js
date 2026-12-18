"use client";

// Carga de GA4, Google Ads y Meta Pixel solo con consentimiento en páginas públicas.
// Reacciona al consentimiento sin recargar la página (escucha onConsentChange).

import Script from "next/script";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { getConsent, onConsentChange } from "@/lib/consent";

// No cargar nuevas etiquetas de terceros en rutas privadas o con credenciales.
const EXCLUDED = /^\/(?:panel|mi|pro|agendar|ingresar|registro|recuperar|verificar-email|cambiar-password)(\/|$)/;

export default function AnalyticsLoader({ gaId, metaPixelId, googleAdsId }) {
  const pathname = usePathname();
  const [granted, setGranted] = useState(false);

  useEffect(() => {
    setGranted(getConsent() === "granted");
    return onConsentChange((value) => setGranted(value === "granted"));
  }, []);

  if (!pathname || EXCLUDED.test(pathname)) return null;

  // Un solo gtag.js sirve para GA4 y Google Ads: se carga si hay al menos uno y
  // se configura cada destino por separado. Google Ads (ad_storage) respeta el
  // Consent Mode, y además este bloque solo se monta con consentimiento "granted".
  const gtagPrimaryId = gaId || googleAdsId;

  return (
    <>
      {granted && gtagPrimaryId && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${gtagPrimaryId}`}
            strategy="afterInteractive"
          />
          <Script id="gtag-config" strategy="afterInteractive">
            {[
              gaId && `gtag('config', '${gaId}');`,
              googleAdsId && `gtag('config', '${googleAdsId}');`,
            ]
              .filter(Boolean)
              .join("\n")}
          </Script>
        </>
      )}

      {granted && metaPixelId && (
        <Script id="meta-pixel-init" strategy="afterInteractive">
          {`
            !function(f,b,e,v,n,t,s)
            {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};
            if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
            n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];
            s.parentNode.insertBefore(t,s)}(window,document,'script',
            'https://connect.facebook.net/en_US/fbevents.js');
            fbq('init', '${metaPixelId}');
            fbq('track', 'PageView');
          `}
        </Script>
      )}
    </>
  );
}
