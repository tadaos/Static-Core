import type { OfficeZip } from '../file-extractor/zip'
import { imageType } from './ooxml'

// Pictures of an Office package as blob URLs, each part read once (PPTX slides, XLSX drawings).
export function imageUrls(zip: OfficeZip): (part: string) => Promise<string> {
  const urls = new Map<string, Promise<string>>()
  return part => {
    let url = urls.get(part)
    if (!url) urls.set(part, url = zip.xml(part).then(bytes => URL.createObjectURL(new Blob([bytes], { type: imageType(part) }))))
    return url
  }
}
