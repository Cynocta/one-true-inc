# One True Inc — Sitio web

Next.js 16 (App Router) + React 19 + TypeScript + framer-motion. Bilingüe ES/EN y exportable como sitio estático.

## Comandos
```bash
npm install        # primera vez
npm run dev        # desarrollo → http://localhost:3000
npm run build      # genera /out (HTML estático, se sube a cualquier hosting: Vercel, Netlify, cPanel…)
npm run lint       # chequeo de tipos
```

## Estructura
```
src/
  app/                          SOLO rutas de Next: cada page.tsx son 1-3 líneas que llaman a la vista del módulo
    (root)/                     "/" → redirige a /es/ o /en/
    [lang]/                     todas las páginas, por idioma (layout.tsx = fuentes, header y footer)
    admin/                      panel (layout propio)
    globals.css  fonts.ts       tokens de marca (colores, fuentes) y utilidades
  features/                     UN MÓDULO POR FUNCIÓN DEL SITIO (todo lo suyo vive dentro)
    <módulo>/
      views/                    la vista de cada ruta (XxxPage.tsx) + su generateMetadata
      components/               componentes del módulo y sus *.module.css
      data/                     contenido y datos del módulo
      lib/ · hooks/ · copy/     consultas, API, carrito, textos… (solo si el módulo lo necesita)
    home/ events/ fighters/ news/ tickets/ checkout/ shop/ story/ contact/ admin/
  shared/                       lo que usan varios módulos
    ui/                         animaciones (motion.tsx), Countdown, Carousel, Stats, PageHero, Ticker, Media, Brand (logo)
    layout/                     Header, Footer, SearchOverlay, transición entre páginas
    providers/  i18n/  lib/     idioma, textos de interfaz es.ts / en.ts, formatos (format.ts)
    config/site.ts              redes, contacto, SHOP_OPEN
    types.ts
public/
  images/                       historia/ · instagram/ · merch/ (fotos del sitio)
  _headers                      encabezados de seguridad (Cloudflare)
docs/                           toda la documentación; docs/tareas/ = reparto de trabajo
supabase/ · worker/ · emails/ · scripts/    base de datos, API (Worker), plantillas de correo y utilidades
```

**Dónde se edita el contenido:** `src/features/<módulo>/data/` (peleadores, eventos, noticias, tienda…) y `src/shared/config/site.ts`.

## Fotos de peleadores
Las fotos actuales son **de ejemplo**, de [Unsplash](https://unsplash.com/license) (uso comercial libre). Son atletas anónimos, **no** los peleadores de One True.
Están en `src/features/fighters/data/photos.ts`, cada una con el nombre de su fotógrafo.

Para poner la foto real de un peleador:
1. Copia la imagen a `public/fighters/<slug>.jpg` (vertical, ~1200×1500; idealmente PNG sin fondo).
2. En `src/features/fighters/data/photos.ts` cambia su `url` por `"/fighters/<slug>.jpg"`.

Si se borra la entrada, se muestra automáticamente la ilustración generada (`FighterArt`).

## Pendiente
- Logo oficial en SVG (hoy es una aproximación en CSS: `src/shared/ui/Brand.tsx`)
- Fotos y datos reales de peleadores, carteleras y precios
- Conectar boletería (hoy abre WhatsApp) y el formulario de contacto
- Textos legales
