// Every mote-file response carries nosniff. A successful file response also carries a
// Content-Security-Policy, because an SVG or HTML opened as a page must not run scripts.
// The protocol module builds responses only through these helpers, so a new branch cannot
// forget the headers.
const nosniff = { 'X-Content-Type-Options': 'nosniff' }

export type FileHeaders = Record<string, string> & { 'Content-Security-Policy': string }

export function refusal(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...nosniff, ...headers } })
}

export function fileResponse(body: Buffer, headers: FileHeaders, status = 200): Response {
  return new Response(new Uint8Array(body), { status, headers: { ...nosniff, ...headers } })
}
