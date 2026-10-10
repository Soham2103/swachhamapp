import { printPdfAs } from './pdfFile';
import { getLogoDataUri } from './businessOrderPdf';
import {
  buildLinenPendingPdfHtml,
  buildLinenPendingFileName,
  LinenPendingDocument,
} from './linenPendingPdfHtml';

export * from './linenPendingPdfHtml';

/**
 * LINEN PENDING REPORT PDF — rendered on the device by expo-print, the same
 * way as the Dispatched Gate Pass and Socked Details documents.
 */
export async function generateLinenPendingPdf(
  data: LinenPendingDocument
): Promise<{ uri: string; fileName: string }> {
  const logo = await getLogoDataUri();
  const fileName = buildLinenPendingFileName(data.order_number);
  return printPdfAs(buildLinenPendingPdfHtml(data, logo), fileName);
}
