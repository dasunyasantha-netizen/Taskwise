// QR code made in the browser (qrcode-generator, MIT). No external service is called.
import qrcode from 'qrcode-generator'

function matrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)))
}

export function QrCode({ text, size = 220, title }: { text: string; size?: number; title: string }) {
  const m = matrix(text)
  const n = m.length + 8 // 4-module quiet zone
  let d = ''
  m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + 4} ${r + 4}h1v1h-1z` }))
  return (
    <svg role="img" aria-label={title} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="rounded-lg">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

/** PNG of the QR code (white background), for printing on posters. */
export function qrPngBlob(text: string, scale = 12): Promise<Blob | null> {
  const m = matrix(text)
  const n = m.length + 8
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = n * scale
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#000'
  m.forEach((row, r) => row.forEach((dark, c) => { if (dark) ctx.fillRect((c + 4) * scale, (r + 4) * scale, scale, scale) }))
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png'))
}
