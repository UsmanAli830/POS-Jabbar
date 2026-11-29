import { useCallback, type RefObject } from 'react';
import { useReactToPrint } from 'react-to-print';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import type { ReceiptPageSize } from '../context/SettingsContext';

/** Paper width in mm for each size (thermal rolls have no fixed height). */
const PAPER_MM: Record<ReceiptPageSize, { w: number; h: number | null; margin: number }> = {
  '58mm': { w: 58, h: null, margin: 2 },
  '80mm': { w: 80, h: null, margin: 3 },
  'A5': { w: 148, h: 210, margin: 8 },
  'A4': { w: 210, h: 297, margin: 10 },
  'Letter': { w: 215.9, h: 279.4, margin: 10 },
};

/**
 * Print and PDF actions for a receipt. Printing opens the browser's print
 * dialog with the receipt laid out for the chosen paper size; the PDF is made
 * at the same size (a single long page for thermal rolls).
 */
export function useReceiptActions(
  contentRef: RefObject<HTMLDivElement | null>,
  options: { pageSize?: ReceiptPageSize; onAfterPrint?: () => void } = {},
) {
  const handlePrint = useReactToPrint({
    contentRef,
    onAfterPrint: options.onAfterPrint,
  });

  const handleDownloadPDF = useCallback(async (filename?: string) => {
    const el = contentRef.current;
    if (!el) return;

    const prevDisplay = el.style.display;
    el.style.display = 'block';

    try {
      const canvas = await html2canvas(el, { scale: 2, useCORS: true, logging: false, backgroundColor: '#ffffff' });
      const imgData = canvas.toDataURL('image/png');
      const paper = PAPER_MM[options.pageSize || 'A4'] || PAPER_MM.A4;
      const imgWidth = paper.w - paper.margin * 2;
      const imgHeight = (canvas.height * imgWidth) / canvas.width;

      if (paper.h === null) {
        // Thermal roll: one page exactly as long as the receipt.
        const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: [paper.w, imgHeight + paper.margin * 2] });
        pdf.addImage(imgData, 'PNG', paper.margin, paper.margin, imgWidth, imgHeight);
        pdf.save(filename || 'receipt.pdf');
        return;
      }

      const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: [paper.w, paper.h] });
      const usable = paper.h - paper.margin * 2;
      let heightLeft = imgHeight;
      let position = paper.margin;
      pdf.addImage(imgData, 'PNG', paper.margin, position, imgWidth, imgHeight);
      heightLeft -= usable;
      while (heightLeft > 0) {
        position = heightLeft - imgHeight + paper.margin;
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', paper.margin, position, imgWidth, imgHeight);
        heightLeft -= usable;
      }
      pdf.save(filename || 'receipt.pdf');
    } finally {
      el.style.display = prevDisplay;
    }
  }, [contentRef, options.pageSize]);

  return { handlePrint, handleDownloadPDF };
}
