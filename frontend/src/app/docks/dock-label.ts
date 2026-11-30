import JsBarcode from 'jsbarcode';

/** One printed label. The browser draws it; nothing is stored. */
export interface ItemLabel {
  itemCode: string;
  barcode: string;
  description: string;
  unit: string;
  weight: string;
  shipmentCode: string;
  routeNumber: string;
}

/** Draws one Code 128 label per row and opens the print dialog. */
export function printLabels(labels: ItemLabel[]): void {
  if (labels.length === 0) {
    return;
  }
  const sheets = labels
    .map(
      (label) => `<article>
        <p>${escapeText(label.itemCode)}</p>
        ${code128(label.barcode)}
        <p>${escapeText(label.barcode)}</p>
        <p>${escapeText(label.description)}</p>
        <p>${escapeText(label.unit)}</p>
        <p>${escapeText(label.weight)}</p>
        <p>${escapeText(label.shipmentCode)}</p>
        <p>${escapeText(label.routeNumber)}</p>
      </article>`,
    )
    .join('');
  const html = `<!DOCTYPE html><html><head><title>Labels</title></head><body>${sheets}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const popup = window.open(url, '_blank');
  if (!popup) {
    URL.revokeObjectURL(url);
    return;
  }
  popup.addEventListener('load', () => {
    popup.print();
    URL.revokeObjectURL(url);
  });
}

function code128(value: string): string {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, value, {
    format: 'CODE128',
    displayValue: false,
    margin: 0,
    height: 64,
  });
  return svg.outerHTML;
}

function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const encoded: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return encoded[char];
  });
}
