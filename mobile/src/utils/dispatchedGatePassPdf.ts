import { printPdfAs } from './pdfFile';
import { getLogoDataUri } from './businessOrderPdf';
import {
  buildDispatchedGatePassPdfHtml,
  buildDispatchedGatePassFileName,
  DispatchedGatePassDocument,
} from './dispatchedGatePassPdfHtml';

export * from './dispatchedGatePassPdfHtml';

/**
 * DISPATCHED GATE PASS PDF — rendered on the device by expo-print, the same
 * way as the Socked Details document, and cached under a readable name.
 * Read-only: it prints quantities the app already loaded for the order.
 */
export async function generateDispatchedGatePassPdf(
  data: DispatchedGatePassDocument
): Promise<{ uri: string; fileName: string }> {
  const logo = await getLogoDataUri();
  const fileName = buildDispatchedGatePassFileName(data.order_number);
  return printPdfAs(buildDispatchedGatePassPdfHtml(data, logo), fileName);
}
