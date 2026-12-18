# Equipo y reparto de trabajo

Actualizado: 2026-11-27 · Prioridad: **la primera entrega es la tienda en línea con su panel** (contrato v4). La boletería y la landing del evento van después.

| Persona | Se encarga de |
|---|---|
| **Diego** | **Wompi e integración**: pagos, base de datos (Supabase), Worker (`/api/*`), seguridad, despliegues y salida a producción. |
| **Mateo** | **Front, contenido y calidad**: sitio, tienda, checkout y panel (diseño, responsive, accesibilidad), plantillas de correo, páginas legales, pruebas de punta a punta, analítica y contacto con One True por el contenido. |

---

## 1. Dónde vive cada cosa

| Carpeta / archivo | Dueño | Qué es |
|---|---|---|
| `supabase/migrations/`, `supabase/seed*.sql`, `scripts/` | Diego | Esquema, funciones SQL, semillas y el armador de SQL |
| `worker/` | Diego | API: tienda, órdenes, pagos, webhook, panel, alertas |
| `wrangler.jsonc`, `.github/workflows/`, `public/_headers` | Diego | Despliegue, entorno de pruebas, encabezados de seguridad |
| `src/features/*/lib/api.ts`, `checkout/lib/wompi.ts`, `admin/lib/session.ts`, `shop/lib/cart.ts` | Diego | La "costura" entre front y back: llamadas a la API, Widget de Wompi, sesión, carrito |
| `src/app/`, `src/features/*/views` y `components` (lo visual), `src/shared/`, `*.module.css`, `globals.css` | Mateo | Páginas, componentes, estilos, animaciones |
| `src/features/*/data/`, `src/shared/config/`, `public/` | Mateo (contenido) | Textos, fotos y datos del sitio estático (incluye páginas legales) |
| `emails/` | Mateo (diseño) · Diego (envío) | Plantillas HTML de los correos |
| `e2e/` | Mateo | Pruebas de punta a punta con Playwright |
| `docs/` | Los dos | Cada uno actualiza lo suyo |

**Regla de la costura:** si una pantalla necesita un dato nuevo o una acción nueva, Mateo lo pide y Diego agrega la función SQL, la ruta del Worker y el tipo en el `api.ts`. Mateo no llama a Supabase directo ni decide precios, stock o permisos en el navegador: eso lo decide siempre el servidor.

---

## 2. Lo que ya está hecho

### Integración y back (Diego)
- [x] **Esquema de base de datos** completo (`0001`–`0007`): catálogo deportivo, boletería, tienda, pedidos, pagos, panel, alertas.
- [x] **Tienda en el servidor**: catálogo vivo (`GET /api/shop/catalog`), pedidos con reserva de stock de 15 min (`POST /api/shop/orders`), envío, preventa con cupo. Probado contra compras simultáneas.
- [x] **Boletería en el servidor** (etapa 1): órdenes con reserva de sillas y precio por etapa. Va detrás de `NEXT_PUBLIC_CHECKOUT_MODE=live`.
- [x] **Pagos con Wompi**: referencia por intento, firma de integridad, verificación de la transacción en la API de Wompi, `confirm_payment` (sin efecto si el aviso llega repetido) y webhook firmado. Rechazo → se puede reintentar. Monto distinto, cobro doble y pago tardío → quedan para revisión. *Probado con Wompi simulado; falta con llaves sandbox reales.*
- [x] **Alertas a Cynocta por Telegram** (`worker/ops.ts`): fallas, base caída, Wompi caído, firma inválida, pagos raros, pagos pendientes, cron. `/api/health` y latido.
- [x] **Panel seguro**: Supabase Auth + TOTP obligatorio, sesiones en cookie HttpOnly, roles validados en Postgres, bitácora, bloqueo por intentos. 38/38 pruebas de ataque.
- [x] **API del panel**: pedidos (lista, detalle, despacho, revisión, exportar), inventario (stock, cupo de preventa), alertas, personal.
- [x] **Entorno de pruebas** `pruebas.onetrueinc.com`: despliegue manual, base separada de producción, `npm run db:bundle`. Guía: [entorno-desarrollo.md](entorno-desarrollo.md).

### Front (Mateo + lo que se armó funcional)
- [x] Sitio público: inicio, eventos, peleadores, rankings, noticias, boletas, contacto, historia (The True Times), `404`. Bilingüe ES/EN.
- [x] **Tienda funcional, sin pulir**: `/tienda`, `/tienda/[producto]`, `/tienda/carrito`, `/tienda/pedido` (resultado del pago), ícono de carrito en el menú. Siempre activa: el pago es solo con Wompi, sin WhatsApp.
- [x] Checkout de boletas (demo, con modo live para reservar en el servidor).
- [x] **Panel funcional, sin pulir**: login con TOTP, Pedidos tienda, Inventario tienda, Alertas, Personal. Las secciones de boletería (Resumen, Ventas, Compradores, Puerta) son maquetas con datos de ejemplo.

---

## 3. Lo que falta (reparto ajustado: Diego se concentra en Wompi)

Diego tiene la parte más delicada (pagos y datos), así que **Mateo toma todo lo que no toca dinero, base de datos ni secretos**: contenido, correos, páginas legales, pruebas de punta a punta, analítica y el trato con One True por el contenido.

| Se movió a Mateo | Por qué puede ir por fuera de Diego |
|---|---|
| Plantillas de los correos (confirmación, envío, aviso de venta) | Es HTML y diseño; Diego solo conecta el envío |
| Páginas legales con su contenido | Van como contenido estático, no hace falta base |
| Pruebas de punta a punta (Playwright) y correr la lista de pruebas sandbox | Usa el sitio como un comprador; no toca el código de pagos |
| Pedir y organizar el contenido de One True | Medidas, fotos, textos, reglas de envío |
| Resumen de ventas de la tienda en el panel | Usa la API que ya existe (exportar) |
| Analítica, SEO, sitemap | Todo es front |

### 3.1 Diego — Wompi e integración (enfocado)

**Para abrir la tienda**
- [ ] Montar el entorno de pruebas: proyecto Supabase `onetrue-pruebas`, secretos del Worker, primer despliegue y primer owner ([guía](entorno-desarrollo.md)).
- [ ] **Telegram**: crear el bot (@BotFather) y el grupo "OneTrue · Alertas" con el equipo de Cynocta; cargar token e id del grupo como secretos del Worker.
- [ ] **Wompi sandbox de punta a punta**: llaves, URL de eventos, tarjeta, PSE, Nequi, webhook, pestaña cerrada, reserva vencida. Corregir lo que salga.
- [x] **Conciliación** (etapa 4): cron que consulta en Wompi por referencia los pagos sin resultado. *Hecho; falta probar con llaves reales.*
- [x] **Devoluciones**: anulación desde Wompi automática y registro manual desde el panel (→ `refunded`, stock de vuelta). *Mateo: pulir el formulario en el detalle del pedido.*
- [x] **Sección Correos en el panel** (`0010_correos_panel.sql`, `worker/resend.ts`): copia de cada correo y eventos de Resend (entregado, rebotado, spam, abierto) por webhook firmado; alerta si rebota. *Mateo: diseño de la sección.*
- [x] **Envío de correos con Resend** (`worker/mail.ts`, `0009_correos.sql`): confirmación al pagar, aviso de venta a One True y "va en camino" al marcar enviado; sin duplicados, reintentos y alerta si falla; en pruebas todo va a un buzón (`MAIL_REDIRECT_TO`). *Falta: cuenta de Resend y dominio verificado.*
- [ ] Ajustar envío y preventa cuando One True decida (hoy 15.000 COP y cupo 30, provisionales).
- [ ] **Salida a producción**: Supabase de producción, llaves `pub_prod_…`, URL de eventos de producción, Worker en `onetrueinc.com`, compra real de bajo valor y devolución.

**Después**
- [ ] Boletería con Wompi: boletas con QR al pagar, envío y `scan_ticket` para la puerta.
- [ ] API de las secciones de boletería del panel.
- [ ] Endpoint para errores de JavaScript del navegador (`/api/ops/client-error`), Uptime Kuma y migración al VPS.
- [ ] PayPal y PPV, si entran.

### 3.2 Mateo — front, contenido, correos y pruebas

**Para abrir la tienda**
- [ ] **Diseño de la tienda**: catálogo, producto (galería, tallas, agotados, "Quedan N"), carrito y checkout (formulario, envío, resumen, reloj de la reserva), resultado del pago (aprobado, pendiente, rechazado, vencido). Hoy funciona, pero el diseño es básico.
- [ ] **Tabla de medidas** en el producto y fotos con fondo uniforme.
- [ ] Estados vacíos, de carga y de error; revisión en celular; accesibilidad (foco, teclado, contraste); textos en inglés (`src/features/shop/copy/`).
- [x] **Páginas legales** (borrador): términos, envíos, cambios y devoluciones (Ley 1480) y privacidad (Ley 1581) en `src/features/legal/`, `/es/legal/<página>/`, enlazadas desde el pie. *Falta: que One True valide los textos y completar razón social/NIT/dirección en `LEGAL_ENTITY`.*
- [x] **Diseño de los correos** en `emails/pedido.ts`: ya existen versiones básicas y funcionando de la confirmación, el "va en camino" y el aviso de venta. Hay que darles el diseño de marca (logo, tipografía, colores) sin romper las reglas del archivo: estilos en línea, ancho 600 px, `esc()` en todo dato. `npm run emails:preview` genera vistas en `emails/.preview/` para revisarlas. Probar en Gmail y Outlook en celular.
- [x] **Resumen de la tienda en el panel** (solo admin): ventas por día, por producto y por talla, medio de pago y total para liquidar la participación de Cynocta. Se arma con la API de exportar que ya existe; si hace falta un dato que no trae, pedírselo a Diego. *Hecho en `ShopSummary.tsx`.*
- [x] **Diseño del panel** (responsive y app instalable): login y TOTP, Pedidos (tabla, filtros, detalle), Inventario, Alertas, Personal. El encabezado del panel no debe mostrar el evento de boletería en las secciones de tienda, y el panel debe servir en celular para despachar. *Hecho: barra superior y pestañas inferiores en celular, tablas como tarjetas, tamaños táctiles, escritorio, y PWA (`public/admin/`, `src/features/admin/lib/pwa.ts`). Falta probarlo en un celular real contra el Worker.* Rediseño visual: tarjetas sin bordes pesados, esquinas redondeadas, más espacio y un único kit de gráficas (`charts.tsx`) para todo el panel.
- [ ] **Pruebas de punta a punta con Playwright** (en `e2e/`): catálogo → producto → carrito → checkout → resultado, más agotados, preventa llena y reserva vencida. Que corran contra `pruebas.onetrueinc.com`.
- [ ] **Probar en sandbox** cuando el entorno esté arriba: correr la lista de [entorno-desarrollo.md](entorno-desarrollo.md#lista-de-pruebas-de-pagos-sandbox) y reportar en un issue lo que falle.
- [ ] SEO e imágenes OG de tienda y productos y analítica sin cookies (Cloudflare Web Analytics). *`sitemap.xml` y `robots.txt` ya están (`src/app/sitemap.ts`, `robots.ts`).*
- [ ] **Contenido con One True**: ser el punto de contacto para medidas, fotos, stock por talla, textos legales, reglas de envío y preventa, y quién despacha. Llevar la lista en un issue.

**Después**
- [ ] Checkout de boletas con el Widget de Wompi, cuando Diego exponga el pago de boletas.
- [ ] Contenido real en `src/features/*/data` (peleadores, noticias, carteleras).
- [ ] Captura de errores de JavaScript en el navegador (la parte del cliente), cuando exista el endpoint.
- [ ] Formulario de contacto: mientras no haya correo, que abra WhatsApp con el mensaje armado; luego, el envío real.
- [ ] Secciones de boletería del panel con datos reales.

> Si Mateo necesita tocar `worker/` o `supabase/` para algo pequeño, puede hacerlo en su rama, pero ese PR lo revisa Diego.

### 3.3 Lo que hay que pedirle a One True (lo coordina Mateo)
- [ ] Reglas de envío (tarifa, cobertura, envío gratis, recogida) y de la preventa (cupo, fecha de entrega).
- [ ] Tabla de medidas, fotos de producto, stock por talla.
- [ ] Textos legales y política de cambios.
- [ ] Quién de One True recibe avisos de venta, despacha y aprueba devoluciones.
- [ ] Contenido real: logo SVG, datos y retratos de peleadores, patrocinadores.

---

## 4. Cómo trabajamos

- **Ramas:** cada uno trabaja en su rama (`front/...`, `back/...`) y abre PR a `develop`. Nadie sube directo a `main`.
- **Revisiones:** los PR que tocan la costura (`api.ts`, rutas del Worker, tipos) los revisa el otro.
- **Probar:** un push a `develop` solo revisa tipos y compila. Para ver los cambios en `pruebas.onetrueinc.com`, Diego (o quien tenga permiso) corre el despliegue manual.
- **Migraciones:** solo Diego las crea y las aplica (`npm run db:bundle -- --desde NNNN`).
- **Secretos:** nunca en el repo ni en el chat. Van en `.dev.vars` (local) o con `wrangler secret put`.
- **Producción (`main`):** solo con una lista de verificación de salida, nunca con un merge suelto.

### Para probar en local
```
npm install
npm run dev                 # sitio en localhost:3000 (sin API: la tienda muestra precios de respaldo)
npm run build && npx wrangler dev --port 8787   # sitio + API (requiere .dev.vars apuntando a la base de pruebas)
```

### Modo "solo tienda" (pruebas)
- La variable `NEXT_PUBLIC_SITE_MODE=tienda` (en `deploy.yml`, build de pruebas) hace que la portada sea la tienda y que solo existan tienda e historia. Eventos, peleadores, rankings, noticias, boletas y contacto siguen en el código pero ocultos (404). Sin la variable, el sitio completo funciona igual que antes.
- La tienda muestra **Nuevos lanzamientos** (productos con `isNew` en `merch.ts`) antes de las categorías; la categoría Preventa ya no existe.
