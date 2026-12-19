declare module 'unpdf' {
  export interface Bounds {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  export interface LinkItem {
    url: string | null;
    targetPageNumber: number | null;
    bounds: Bounds;
  }

  export interface PdfPageProxy {
    getViewport(params: { scale: number }): { width: number; height: number };
    getTextContent(): Promise<{
      items: Array<{
        str?: string;
        transform?: number[];
        width?: number;
        height?: number;
        fontName?: string;
        hasEOL?: boolean;
      }>;
      styles: Record<
        string,
        { fontFamily?: string; ascent?: number; descent?: number; vertical?: boolean }
      >;
    }>;
  }

  export interface PDFDocumentProxy {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfPageProxy>;
    destroy?: () => Promise<void>;
    cleanup?: () => Promise<void>;
  }

  export function getDocumentProxy(source: Uint8Array): Promise<PDFDocumentProxy>;
  export function extractLinkItems(
    source: Uint8Array | PDFDocumentProxy
  ): Promise<{ totalPages: number; links: LinkItem[][] }>;
}
