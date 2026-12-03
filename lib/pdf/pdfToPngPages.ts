"use client";

export interface PngPage {
  blob: Blob;
  width: number;
  height: number;
  pageNumber: number;
  totalPages: number;
}

/** El PDF no se pudo leer o convertir: el mensaje ya está pensado para mostrárselo a quien lo subió. */
export class PdfNoLegibleError extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "PdfNoLegibleError";
  }
}

type Pdfjs = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<Pdfjs> | null = null;
let worker: Worker | null = null;

/**
 * Se usa la versión "legacy" de pdfjs: la normal exige funciones de JavaScript muy nuevas (Promise.withResolvers,
 * Chrome 119+ / Safari 17.4+). En celulares con el navegador un poco desactualizado el worker se caía al arrancar
 * sin dar ningún error, y la solicitud quedaba colgada para siempre en "Preparando: Últimos 3 recibos…".
 */
export function loadPdfjs(): Promise<Pdfjs> {
  pdfjsPromise ??= (import("pdfjs-dist/legacy/build/pdf.mjs") as Promise<Pdfjs>)
    .then((mod) => {
      // El worker se crea acá a mano y con `type: "module"`. Si en cambio se usa
      // `workerSrc`, pdfjs lo instancia como script clásico, el archivo ESM no
      // carga, y cae a su "fake worker", que bajo Turbopack deja page.render()
      // colgado para siempre en vez de dar un error.
      worker = new Worker("/pdfjs/pdf.worker.legacy.min.mjs", { type: "module" });
      mod.GlobalWorkerOptions.workerPort = worker;
      return mod;
    })
    .catch((error) => {
      // Si falló la descarga (mala señal), que el próximo intento vuelva a probar.
      pdfjsPromise = null;
      throw error;
    });
  return pdfjsPromise;
}

/** Descarta el worker (por ejemplo, si quedó trabado) para que el próximo PDF arranque con uno nuevo. */
function reiniciarPdfjs() {
  worker?.terminate();
  worker = null;
  pdfjsPromise = null;
}

/** Corta una espera que no termina nunca (worker caído, celular sin memoria) con un error entendible. */
function conLimite<T>(promesa: Promise<T>, ms: number, mensaje: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PdfNoLegibleError(mensaje)), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(timer));
}

const MS_ABRIR = 45_000;
const MS_PAGINA = 60_000;
/** Lado mayor de cada página convertida: alcanza para leer un recibo y no satura la memoria del celular. */
const LADO_MAX = 2000;
const MAX_PAGINAS = 20;

interface Lienzo {
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  canvas: HTMLCanvasElement | OffscreenCanvas;
  toBlob: () => Promise<Blob | null>;
}

/**
 * Preferimos OffscreenCanvas: con un canvas normal pdfjs avanza su render con
 * requestAnimationFrame, que no dispara si la pestaña está en segundo plano y
 * deja el render colgado. Con OffscreenCanvas usa temporizadores.
 *
 * Se codifica en JPEG (no PNG): Netlify Functions corta el request en 6MB, y
 * un PNG de una página escaneada a resolución alta pesa varias veces más que
 * el mismo contenido en JPEG con calidad alta.
 */
function crearLienzo(width: number, height: number): Lienzo {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    return { ctx, canvas, toBlob: () => canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 }) };
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  return {
    ctx,
    canvas,
    toBlob: () => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82)),
  };
}

/**
 * Rasteriza cada página de un PDF a JPEG usando el Canvas del navegador.
 *
 * Lo hacemos en el cliente a propósito: pdfjs necesita APIs de canvas que
 * node-canvas no expone, y con las que las páginas salían en blanco. Además
 * nos evita un módulo nativo en el servidor.
 */
export async function pdfToPngPages(
  file: File,
  scale = 1.5,
  onPagina?: (pagina: number, total: number) => void
): Promise<PngPage[]> {
  let pdfjsLib: Pdfjs;
  try {
    pdfjsLib = await conLimite(loadPdfjs(), MS_ABRIR, "No se pudo preparar el lector de PDF.");
  } catch {
    reiniciarPdfjs();
    throw new PdfNoLegibleError(
      "No pudimos abrir el PDF en este celular. Probá de nuevo con buena señal o, si sigue igual, sacale una foto al documento."
    );
  }

  const tarea = pdfjsLib.getDocument({
    data: await file.arrayBuffer(),
    // Servidos desde public/pdfjs; sin esto pdfjs los busca en una ruta
    // relativa que termina en file:// y el render nunca resuelve.
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
  });

  let doc: Awaited<typeof tarea.promise>;
  try {
    doc = await conLimite(tarea.promise, MS_ABRIR, "El PDF tardó demasiado en abrirse.");
  } catch (error) {
    // Si se trabó (y no que el archivo esté dañado), el worker se descarta para que el reintento arranque limpio.
    if (error instanceof PdfNoLegibleError) reiniciarPdfjs();
    else void tarea.destroy();
    throw new PdfNoLegibleError(
      error instanceof PdfNoLegibleError
        ? "El PDF tardó demasiado en abrirse. Probá de nuevo o sacale una foto al documento."
        : (error as { name?: string })?.name === "PasswordException"
          ? "El PDF tiene contraseña. Subí una versión sin contraseña o sacale una foto."
          : "No pudimos leer este PDF (puede estar dañado). Probá con otro o sacale una foto al documento."
    );
  }

  try {
    if (doc.numPages > MAX_PAGINAS) {
      throw new PdfNoLegibleError(
        `El PDF tiene ${doc.numPages} páginas (máximo ${MAX_PAGINAS}). Subí sólo las páginas que hacen falta.`
      );
    }

    const pages: PngPage[] = [];

    for (let i = 1; i <= doc.numPages; i++) {
      onPagina?.(i, doc.numPages);
      const page = await doc.getPage(i);
      // Algunos PDF escaneados declaran páginas enormes: sin tope, el lienzo pasa los límites del celular y el
      // render no termina nunca. Se achica para que el lado mayor no supere LADO_MAX.
      const base = page.getViewport({ scale: 1 });
      const escala = Math.min(scale, LADO_MAX / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale: escala });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);
      const lienzo = crearLienzo(width, height);

      try {
        // Fondo blanco: los PDF no traen fondo y el canvas arranca transparente.
        lienzo.ctx.fillStyle = "#ffffff";
        lienzo.ctx.fillRect(0, 0, width, height);

        const render = page.render({
          canvasContext: lienzo.ctx as CanvasRenderingContext2D,
          canvas: lienzo.canvas as HTMLCanvasElement,
          viewport,
          // Con el intent "display", pdfjs avanza el render con
          // requestAnimationFrame, que no dispara si la pestaña está en segundo
          // plano y deja la promesa colgada. "print" usa temporizadores, y además
          // es el modo adecuado para un documento que se va a archivar/imprimir.
          intent: "print",
        });
        try {
          await conLimite(render.promise, MS_PAGINA, "La página tardó demasiado.");
        } catch (error) {
          render.cancel();
          throw error instanceof PdfNoLegibleError
            ? new PdfNoLegibleError(
                "El PDF es muy pesado para este celular. Cerrá otras aplicaciones y probá de nuevo, o sacale una foto al documento."
              )
            : new PdfNoLegibleError("No pudimos leer una página del PDF. Probá con otro o sacale una foto al documento.");
        }

        const blob = await lienzo.toBlob();
        if (!blob) {
          throw new PdfNoLegibleError(
            "El celular no tiene memoria suficiente para este PDF. Cerrá otras aplicaciones y probá de nuevo."
          );
        }
        pages.push({ blob, width, height, pageNumber: i, totalPages: doc.numPages });
      } finally {
        // Libera la memoria de la página y del lienzo enseguida: importa en celulares con poca memoria.
        page.cleanup();
        lienzo.canvas.width = 0;
        lienzo.canvas.height = 0;
      }
    }

    return pages;
  } finally {
    void doc.destroy();
  }
}

/**
 * Abre el PDF y cuenta sus páginas, sin convertirlas. Se usa apenas el cliente lo elige: si su celular no lo
 * puede abrir se entera en ese momento (y puede sacarle una foto), y de paso el lector queda cargado para después.
 */
export async function verificarPdf(file: File): Promise<number> {
  let pdfjsLib: Pdfjs;
  try {
    pdfjsLib = await conLimite(loadPdfjs(), MS_ABRIR, "lector");
  } catch {
    reiniciarPdfjs();
    throw new PdfNoLegibleError(
      "No pudimos abrir el PDF en este celular. Probá de nuevo con buena señal o, si sigue igual, sacale una foto al documento."
    );
  }
  const tarea = pdfjsLib.getDocument({ data: await file.arrayBuffer() });
  try {
    const doc = await conLimite(tarea.promise, MS_ABRIR, "abrir");
    if (doc.numPages > MAX_PAGINAS) {
      throw new PdfNoLegibleError(
        `El PDF tiene ${doc.numPages} páginas (máximo ${MAX_PAGINAS}). Subí sólo las páginas que hacen falta.`
      );
    }
    return doc.numPages;
  } catch (error) {
    if (error instanceof PdfNoLegibleError && (error.message === "abrir" || error.message === "lector")) {
      reiniciarPdfjs();
      throw new PdfNoLegibleError("El PDF tardó demasiado en abrirse. Probá de nuevo o sacale una foto al documento.");
    }
    if (error instanceof PdfNoLegibleError) throw error;
    throw new PdfNoLegibleError(
      (error as { name?: string })?.name === "PasswordException"
        ? "El PDF tiene contraseña. Subí una versión sin contraseña o sacale una foto."
        : "No pudimos leer este PDF (puede estar dañado). Probá con otro o sacale una foto al documento."
    );
  } finally {
    void tarea.destroy();
  }
}

/** Dimensiones reales de un archivo de imagen, para dimensionarla en el documento. */
export function imageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ width: 800, height: 600 });
    };
    img.src = url;
  });
}
