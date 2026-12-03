import { XLSX_MAX_COLUMNS, XLSX_MAX_ROWS, XlsxRange, type XlsxCellContent } from './file'

export function xlsxPoint(address: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(address.replaceAll('$', ''))
  if (!match) return
  let column = 0
  for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64
  const row = Number(match[2])
  return row <= XLSX_MAX_ROWS && column <= XLSX_MAX_COLUMNS ? { row, column } : undefined
}

export function xlsxBounds(range: string) {
  if (!XlsxRange.safeParse(range).success) return
  const [first, last = first] = range.split(':')
  const start = xlsxPoint(first), end = xlsxPoint(last)
  if (start && end && start.row <= end.row && start.column <= end.column) return { start, end }
}

export function xlsxAddress(row: number, column: number) {
  let letters = ''
  while (column > 0) {
    column--
    letters = String.fromCharCode(65 + column % 26) + letters
    column = Math.floor(column / 26)
  }
  return letters + row
}

export function xlsxAnchorText(cell: XlsxCellContent | undefined): string {
  return cell?.savedValue?.text ?? cell?.formula?.text ?? ''
}
