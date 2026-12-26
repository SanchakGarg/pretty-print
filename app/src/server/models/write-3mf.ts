import { strToU8, zipSync } from "fflate";

/** One mesh object: vertices x y z, and triangles as vertex numbers three at a time. */
export type MeshObject = { name: string; vertices: ArrayLike<number>; triangles: ArrayLike<number> };

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A float with the digits a 32-bit float has, no more. */
const num = (n: number) => String(Number(n.toPrecision(8)));

/**
 * A minimal 3MF in millimetres: one named object and one build item per mesh,
 * every item placed as it is (no transform).
 */
export function write3mf(objects: readonly MeshObject[]): Uint8Array {
  const xml: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    "<resources>",
  ];
  objects.forEach((object, i) => {
    xml.push(`<object id="${i + 1}" type="model" name="${escapeXml(object.name)}"><mesh><vertices>`);
    for (let v = 0; v < object.vertices.length; v += 3) {
      xml.push(`<vertex x="${num(object.vertices[v])}" y="${num(object.vertices[v + 1])}" z="${num(object.vertices[v + 2])}"/>`);
    }
    xml.push("</vertices><triangles>");
    for (let t = 0; t < object.triangles.length; t += 3) {
      xml.push(`<triangle v1="${object.triangles[t]}" v2="${object.triangles[t + 1]}" v3="${object.triangles[t + 2]}"/>`);
    }
    xml.push("</triangles></mesh></object>");
  });
  xml.push("</resources><build>");
  objects.forEach((_, i) => xml.push(`<item objectid="${i + 1}"/>`));
  xml.push("</build></model>");

  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    ),
    "3D/3dmodel.model": strToU8(xml.join("\n")),
  });
}
