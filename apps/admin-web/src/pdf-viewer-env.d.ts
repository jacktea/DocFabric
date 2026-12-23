// pdfjs-dist@5.4.530 exposes build/pdf.mjs without a declaration file under
// that subpath, which @jacktea/pdf-viewer-component/dist/pdfjs.d.ts imports.
// Keeping skipLibCheck: false in tsconfig.json requires this minimal shim.
declare module "pdfjs-dist/build/pdf.mjs";
