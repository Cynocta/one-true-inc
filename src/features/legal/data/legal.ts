import type { L10n } from "@/shared/types";

/**
 * Textos legales del sitio y de la tienda.
 *
 * BORRADOR DE BASE: los redactó el equipo de desarrollo a partir de la normativa colombiana
 * (Ley 1480 de 2011, Ley 1581 de 2012) y de cómo funciona hoy la tienda. Antes de salir a producción
 * los debe validar One True (y su abogado), y completar razón social, NIT y dirección en `LEGAL_ENTITY`.
 */

export const LEGAL_UPDATED = "2026-12-06";

/** Datos del responsable. Completar con los reales antes de producción. */
export const LEGAL_ENTITY = {
  name: "One True Inc.",
  site: "onetrueinc.com",
  /** Canal de contacto para solicitudes legales: la página /contacto del sitio. */
  contactPath: "contacto",
};

export interface LegalBlock { h?: L10n; p?: L10n[]; ul?: L10n[] }
export interface LegalDoc { slug: LegalSlug; title: L10n; intro: L10n; blocks: LegalBlock[] }

export const LEGAL_SLUGS = ["terminos", "envios", "devoluciones", "privacidad"] as const;
export type LegalSlug = (typeof LEGAL_SLUGS)[number];

const b = (es: string, en: string): L10n => ({ es, en });

export const LEGAL: Record<LegalSlug, LegalDoc> = {
  terminos: {
    slug: "terminos",
    title: b("Términos y condiciones", "Terms and conditions"),
    intro: b(
      "Estas reglas aplican al uso del sitio onetrueinc.com y a las compras que haces en él (tienda y, más adelante, boletas).",
      "These rules apply to your use of onetrueinc.com and to purchases made on it (store and, later, tickets).",
    ),
    blocks: [
      {
        h: b("1. Quiénes somos", "1. Who we are"),
        p: [b(
          "One True Inc. organiza los eventos de boxeo TrueBoxing y TrueKnuckles y vende su mercancía oficial a través de este sitio.",
          "One True Inc. organizes the TrueBoxing and TrueKnuckles boxing events and sells its official merchandise through this site.",
        )],
      },
      {
        h: b("2. Precios y disponibilidad", "2. Prices and availability"),
        ul: [
          b("Los precios están en pesos colombianos (COP) e incluyen los impuestos que apliquen. El costo de envío se muestra antes de pagar.", "Prices are in Colombian pesos (COP) and include applicable taxes. Shipping is shown before you pay."),
          b("La disponibilidad se confirma en el servidor al crear el pedido. Si un producto se agota mientras compras, te lo indicamos antes del pago.", "Availability is confirmed on our server when the order is created. If an item sells out while you shop, we tell you before payment."),
          b("Al iniciar un pedido reservamos las unidades por 15 minutos. Si el pago no se completa en ese tiempo, la reserva se libera.", "When you start an order we hold the units for 15 minutes. If payment is not completed in that time, the hold is released."),
        ],
      },
      {
        h: b("3. Pagos", "3. Payments"),
        p: [b(
          "Los pagos se procesan con Wompi (Bancolombia). One True no ve ni guarda los datos de tu tarjeta ni de tu cuenta. El pedido queda confirmado cuando Wompi aprueba el pago y te llega el correo de confirmación.",
          "Payments are processed by Wompi (Bancolombia). One True never sees or stores your card or account details. The order is confirmed when Wompi approves the payment and you receive the confirmation email.",
        )],
      },
      {
        h: b("4. Preventa", "4. Pre-sale"),
        p: [b(
          "Los productos marcados como Preventa se fabrican después de la venta y tienen un cupo limitado. La fecha estimada de entrega se informa en el producto y puede ajustarse por causas de producción; si cambia de forma importante, te avisamos por correo.",
          "Products marked Pre-sale are produced after the sale and have a limited quota. The estimated delivery date is shown on the product and may shift for production reasons; if it changes significantly, we will email you.",
        )],
      },
      {
        h: b("5. Boletas y eventos", "5. Tickets and events"),
        p: [b(
          "La venta de boletas tiene condiciones propias (ingreso, edad, cambios de fecha o cancelación del evento) que se publican junto a cada evento antes de comprar.",
          "Ticket sales have their own conditions (entry, age, date changes or event cancellation), published with each event before you buy.",
        )],
      },
      {
        h: b("6. Propiedad intelectual", "6. Intellectual property"),
        p: [b(
          "Las marcas One True, TrueBoxing y TrueKnuckles, los textos, fotos y diseños del sitio pertenecen a One True Inc. o a sus autores. No se pueden copiar ni usar con fines comerciales sin autorización escrita.",
          "The One True, TrueBoxing and TrueKnuckles marks, and the site's texts, photos and designs belong to One True Inc. or their authors. They may not be copied or used commercially without written permission.",
        )],
      },
      {
        h: b("7. Cambios y ley aplicable", "7. Changes and governing law"),
        p: [
          b("Podemos actualizar estos términos; la versión vigente es la publicada aquí, con su fecha de actualización. Se rigen por las leyes de Colombia.", "We may update these terms; the current version is the one published here, with its update date. They are governed by the laws of Colombia."),
          b("Para consultas o reclamos, escríbenos desde la página de contacto.", "For questions or claims, write to us from the contact page."),
        ],
      },
    ],
  },

  envios: {
    slug: "envios",
    title: b("Política de envíos", "Shipping policy"),
    intro: b(
      "Cómo, cuándo y a dónde enviamos los pedidos de la tienda.",
      "How, when and where we ship store orders.",
    ),
    blocks: [
      {
        h: b("Cobertura y costo", "Coverage and cost"),
        p: [b(
          "Enviamos dentro de Colombia. El costo se calcula en el checkout según tu pedido y se suma al total antes de pagar; no hay cobros adicionales después.",
          "We ship within Colombia. The cost is calculated at checkout based on your order and added to the total before you pay; there are no extra charges afterwards.",
        )],
      },
      {
        h: b("Tiempos", "Timing"),
        ul: [
          b("Productos en existencia: despachamos una vez confirmado el pago y la entrega depende de la transportadora y de la ciudad.", "In-stock items: we dispatch once payment is confirmed; delivery depends on the carrier and city."),
          b("Preventa: se despachan cuando termina la producción, en la fecha estimada que ves en el producto.", "Pre-sale: dispatched when production ends, on the estimated date shown on the product."),
        ],
      },
      {
        h: b("Seguimiento", "Tracking"),
        p: [b(
          "Cuando despachamos tu pedido te enviamos un correo con la transportadora y el número de guía.",
          "When we dispatch your order we email you the carrier and tracking number.",
        )],
      },
      {
        h: b("Dirección", "Address"),
        p: [b(
          "Revisa bien tu dirección y celular antes de pagar. Si la transportadora no puede entregar por datos incorrectos, el reenvío puede tener un costo adicional.",
          "Please double-check your address and phone before paying. If the carrier cannot deliver because of incorrect details, re-shipping may carry an extra cost.",
        )],
      },
    ],
  },

  devoluciones: {
    slug: "devoluciones",
    title: b("Cambios y devoluciones", "Returns and exchanges"),
    intro: b(
      "Tus derechos como consumidor y cómo ejercerlos (Ley 1480 de 2011, Estatuto del Consumidor).",
      "Your consumer rights and how to use them (Law 1480 of 2011, Colombian Consumer Statute).",
    ),
    blocks: [
      {
        h: b("Derecho de retracto", "Right of withdrawal"),
        p: [b(
          "Al ser una compra a distancia, puedes retractarte y pedir la devolución de tu dinero dentro de los 5 días hábiles siguientes a la entrega del producto. El producto debe estar sin uso, con sus etiquetas y empaque.",
          "As a distance purchase, you can withdraw and request a refund within 5 business days after delivery. The item must be unused, with tags and packaging.",
        )],
      },
      {
        h: b("Excepciones", "Exceptions"),
        ul: [
          b("Productos hechos a la medida o personalizados.", "Made-to-measure or personalized items."),
          b("Productos usados, lavados o sin sus etiquetas.", "Used or washed items, or items without tags."),
        ],
      },
      {
        h: b("Cambio de talla", "Size exchange"),
        p: [b(
          "Si la talla no te queda, escríbenos desde la página de contacto con tu número de pedido. Hacemos el cambio sujeto a existencias; en preventa, sujeto al cupo de la talla.",
          "If the size doesn't fit, write to us from the contact page with your order number. We exchange subject to stock; for pre-sale, subject to that size's quota.",
        )],
      },
      {
        h: b("Producto con defecto", "Defective item"),
        p: [b(
          "Si recibes un producto defectuoso o distinto al que pediste, tienes derecho a la garantía legal: lo cambiamos o te devolvemos el dinero. Envíanos fotos del producto y de la guía.",
          "If you receive a defective item or one different from what you ordered, you are entitled to the legal warranty: we replace it or refund you. Send us photos of the item and the shipping label.",
        )],
      },
      {
        h: b("Cómo te devolvemos el dinero", "How we refund you"),
        p: [b(
          "El reembolso se hace por el mismo medio con el que pagaste (a través de Wompi) y tu banco puede tardar algunos días hábiles en reflejarlo. Te avisamos por correo cuando lo registramos.",
          "Refunds go back to the original payment method (through Wompi), and your bank may take a few business days to show it. We email you when it is processed.",
        )],
      },
    ],
  },

  privacidad: {
    slug: "privacidad",
    title: b("Política de privacidad", "Privacy policy"),
    intro: b(
      "Cómo tratamos tus datos personales, conforme a la Ley 1581 de 2012 y sus decretos reglamentarios.",
      "How we handle your personal data, under Colombian Law 1581 of 2012 and its regulations.",
    ),
    blocks: [
      {
        h: b("Responsable", "Data controller"),
        p: [b(
          "One True Inc. es la responsable del tratamiento de tus datos. Puedes contactarnos desde la página de contacto del sitio.",
          "One True Inc. is the controller of your data. You can reach us from the site's contact page.",
        )],
      },
      {
        h: b("Qué datos recogemos", "What we collect"),
        ul: [
          b("Al comprar: nombre, correo, celular, ciudad, departamento y dirección de envío, y el detalle del pedido.", "When you buy: name, email, phone, city, state and shipping address, and the order details."),
          b("Del pago: el medio de pago y el estado de la transacción. Los datos de tarjeta o cuenta los maneja solo Wompi.", "From payment: the payment method and transaction status. Card or account details are handled only by Wompi."),
          b("Si nos escribes: lo que incluyas en el formulario de contacto.", "If you write to us: what you include in the contact form."),
        ],
      },
      {
        h: b("Para qué los usamos", "What we use them for"),
        ul: [
          b("Procesar y despachar tu pedido, y enviarte los correos de confirmación y de envío.", "To process and ship your order, and send you confirmation and shipping emails."),
          b("Atender soporte, cambios, devoluciones y garantías.", "To handle support, exchanges, returns and warranty."),
          b("Cumplir obligaciones legales y contables, y prevenir fraude.", "To meet legal and accounting obligations and prevent fraud."),
        ],
      },
      {
        h: b("Con quién los compartimos", "Who we share them with"),
        p: [b(
          "Solo con los proveedores necesarios para operar: Wompi (pagos), la transportadora (entrega), Resend (correos) y la infraestructura donde se aloja el sitio y la base de datos (Cloudflare y Supabase). No vendemos tus datos.",
          "Only with providers needed to operate: Wompi (payments), the carrier (delivery), Resend (email) and the infrastructure hosting the site and database (Cloudflare and Supabase). We do not sell your data.",
        )],
      },
      {
        h: b("Tus derechos", "Your rights"),
        p: [b(
          "Puedes conocer, actualizar, rectificar y pedir la supresión de tus datos, y revocar tu autorización, cuando no haya un deber legal de conservarlos. También puedes presentar quejas ante la Superintendencia de Industria y Comercio. Para ejercer tus derechos escríbenos desde la página de contacto.",
          "You may access, update, correct and request deletion of your data, and withdraw your consent, where we have no legal duty to keep it. You may also file complaints with the Superintendencia de Industria y Comercio. To exercise your rights, write to us from the contact page.",
        )],
      },
      {
        h: b("Conservación y seguridad", "Retention and security"),
        p: [b(
          "Guardamos los datos el tiempo necesario para las finalidades anteriores y las obligaciones legales. El acceso al panel interno exige autenticación de dos pasos y queda en una bitácora.",
          "We keep data as long as needed for the purposes above and legal obligations. Access to the internal panel requires two-step authentication and is logged.",
        )],
      },
      {
        h: b("Cookies y analítica", "Cookies and analytics"),
        p: [b(
          "El sitio guarda en tu navegador solo lo necesario para funcionar (por ejemplo, tu carrito y tu idioma). Si usamos analítica, será sin cookies y sin identificarte.",
          "The site stores in your browser only what it needs to work (for example, your cart and language). If we use analytics, it will be cookie-free and will not identify you.",
        )],
      },
    ],
  },
};
