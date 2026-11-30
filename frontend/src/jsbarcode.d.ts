declare module 'jsbarcode' {
  function JsBarcode(
    element: SVGElement,
    value: string,
    options?: {
      format?: string;
      displayValue?: boolean;
      margin?: number;
      height?: number;
    },
  ): void;
  export default JsBarcode;
}
