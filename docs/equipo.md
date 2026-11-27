# Equipo y reparto de trabajo

Actualizado: 2026-11-27 · Prioridad: **la primera entrega es la tienda en línea con su panel** (contrato v4). La boletería y la landing del evento van después.

| Persona | Se encarga de |
|---|---|
| **Diego** | **Integración y back**: base de datos (Supabase), Worker (`/api/*`), pagos (Wompi), seguridad, alertas, despliegues y entorno de pruebas. |
| **Mateo** | **Front**: todo lo que se ve y se usa en el navegador (sitio público, tienda, checkout, panel), diseño, responsive, accesibilidad y contenido visual. |

---

## 1. Dónde vive cada cosa

| Carpeta / archivo | Dueño | Qué es |
|---|---|---|
| `supabase/migrations/`, `supabase/seed*.sql`, `scripts/` | Diego | Esquema, funciones SQL, semillas y el armador de SQL |
| `worker/` | Diego | API: tienda, órdenes, pagos, webhook, panel, alertas |
| `wrangler.jsonc`, `.github/workflows/`, `public/_headers` | Diego | Despliegue, entorno de pruebas, encabezados de seguridad |
| `src/components/**/api.ts`, `checkout/wompi.ts`, `admin/auth/session.ts`, `shop/cart.ts` | Diego | La "costura" entre front y back: llamadas a la API, Widget de Wompi, sesión, carrito |
| `src/app/`, `src/components/` (lo visual), `*.module.css`, `globals.css` | Mateo | Páginas, componentes, estilos, animaciones |
| `src/data/`, `public/` | Mateo (contenido) | Textos, fotos y datos del sitio estático |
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
- [x] **Tienda funcional, sin pulir**: `/tienda`, `/tienda/[producto]`, `/tienda/carrito`, `/tienda/pedido` (resultado del pago), ícono de carrito en el menú. Va detrás de `NEXT_PUBLIC_SHOP=on`.
- [x] Checkout de boletas (demo, con modo live para reservar en el servidor).
- [x] **Panel funcional, sin pulir**: login con TOTP, Pedidos tienda, Inventario tienda, Alertas, Personal. Las secciones de boletería (Resumen, Ventas, Compradores, Puerta) son maquetas con datos de ejemplo.

---

## 3. Lo que falta

### 3.1 Integración y back — Diego

**Para abrir la tienda (primera entrega)**
- [ ] Montar el entorno de pruebas: proyecto Supabase `onetrue-pruebas`, llaves sandbox de Wompi, bot de Telegram, secretos del Worker, primer despliegue y primer owner ([guía](entorno-desarrollo.md)).
- [ ] Probar pagos reales en sandbox: tarjeta, PSE, Nequi, webhook, pestaña cerrada, reserva vencida.
- [ ] **Correo de confirmación** al comprador (pedido, tallas, envío) y aviso de venta a One True. Falta elegir proveedor: Cloudflare Email, Resend u otro.
- [ ] **Aviso de envío** al comprador cuando se marca "enviado" con la guía (correo o WhatsApp).
- [ ] **Conciliación** (etapa 4): cron que consulta en Wompi los pedidos pendientes por referencia, con llave privada, por si se perdió un webhook.
- [ ] Registro de **devoluciones** hechas en Wompi (pedido → `refunded`).
- [ ] Reportes para liquidar la participación de Cynocta (ventas de tienda separadas de boletas).
- [ ] Reemplazar los **valores provisionales** cuando One True decida: envío (15.000 COP), recoger en punto físico, preventa (cupo 30).
- [ ] Contenido legal en la tabla `pages` (términos, envíos, cambios y devoluciones, privacidad) y la ruta para leerlo.
- [ ] Salida a producción: proyecto Supabase de producción, llaves `pub_prod_…`, URL de eventos de producción, configuración del Worker para `onetrueinc.com`, compra real de bajo valor y devolución.

**Después (boletería y otros)**
- [ ] Boletería con Wompi: emisión de boletas con QR al pagar, envío por correo y `scan_ticket` para la puerta.
- [ ] API real para las secciones de boletería del panel (Resumen, Ventas, Compradores, Puerta).
- [ ] Decidir si eventos, peleadores y noticias pasan del sitio estático (`src/data`) a la base, y cómo se actualiza el sitio.
- [ ] Formulario de contacto: hoy no envía nada (`ContactForm.tsx` tiene un TODO).
- [ ] Monitoreo M2–M4: errores de JavaScript del navegador, Uptime Kuma en el VPS, resumen diario y Sentry/GlitchTip si hace falta.
- [ ] Migrar Supabase al VPS cuando esté listo (solo cambian URL y llave).
- [ ] PayPal para compradores internacionales y PPV, si entra.

### 3.2 Front — Mateo

**Para abrir la tienda (primera entrega)**
- [ ] **Diseño de la tienda**: catálogo, página de producto (galería, selector de talla, agotados, "Quedan N"), carrito y checkout (formulario, envío, resumen, reloj de la reserva), página de resultado del pago (aprobado / pendiente / rechazado / vencido). Hoy es funcional pero básico.
- [ ] **Tabla de medidas** en la página de producto. El dato falta en la hoja de la tienda; pedirlo a One True.
- [ ] Fotos de producto con fondo uniforme. Hoy son fotos de ambiente recortadas con `cover`.
- [ ] Estados vacíos, de carga y de error con buen diseño (sin conexión, agotado, preventa llena, reserva vencida).
- [ ] Revisión en celular de todo el flujo de compra, más accesibilidad: foco, teclado, contraste y lectores de pantalla.
- [ ] Textos en inglés de la tienda y el checkout (revisar `src/components/shop/copy.ts`).
- [ ] **Páginas legales**: términos, envíos, cambios y devoluciones, privacidad. Hoy el pie de página enlaza a `#`.
- [ ] **Panel**:
  - Diseño de login y TOTP, Pedidos (tabla, filtros, detalle), Inventario, Alertas y Personal.
  - El encabezado del panel todavía muestra el evento de boletería en las secciones de tienda.
  - Versión móvil para despachar desde el celular.
- [ ] SEO e imágenes para compartir (OG) de la tienda y los productos.

**Después**
- [ ] Checkout de boletas con el Widget de Wompi, cuando Diego exponga el pago de boletas.
- [ ] Reemplazar el contenido de ejemplo: peleadores, noticias y carteleras inventadas (`src/data`). Lo real lo entrega One True: retratos, récords, fechas.
- [ ] Secciones de boletería del panel con datos reales, cuando exista su API.
- [ ] Formulario de contacto con estados de envío, cuando exista el envío.

### 3.3 Pendientes de One True (los pedimos los dos)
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
