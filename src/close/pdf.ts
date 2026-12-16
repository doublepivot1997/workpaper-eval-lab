/** A minimal PDF writer: fixed-width text, one string per page. Same bytes every time, with no extra package. */
const clean = (s: string) => {
  if (/[^\x20-\x7e]/.test(s)) throw new Error(`PDF text must be plain ASCII: ${s}`);
  return s.replace(/[\\()]/g, (m) => `\\${m}`);
};

export function textPdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
  pages.forEach((page, i) => {
    const lines = page.split("\n");
    if (lines.length > 70) throw new Error(`Page ${i + 1} has ${lines.length} lines; 70 fit`);
    const wide = lines.find((l) => l.length > 104);
    if (wide) throw new Error(`Line too wide for the page: ${wide}`);
    const body = `BT /F1 8.2 Tf 10.4 TL 48 752 Td\n${lines.map((l) => `(${clean(l)}) Tj T*`).join("\n")}\nET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
