// Customer reviews. POST saves one, GET gives the list that the website shows. A review appears by itself as soon as it is sent,
// if the customer agreed and the words pass the check below. Everything also arrives in Netlify > Forms > review.
// To remove one right away: Netlify > Data & Storage > Blobs > reviews, delete its key.
import { getStore } from "@netlify/blobs"
import { createHash, randomUUID } from "node:crypto"

// Photos wait until someone looked at them. true = every photo appears by itself; or list the review ids whose photos are fine
const ALL_PHOTOS = false
const PHOTOS_OK: string[] = []
const PER_DAY = 3, SHOWN = 60

const store = () => getStore({ name: "reviews", consistency: "strong" })
const json = (o: unknown, status = 200, more: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...more } })
const clean = (v: unknown, n: number) => String(typeof v === "string" ? v : "").normalize("NFC").replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, " ").replace(/\n{3,}/g, "\n\n").replace(/ {2,}/g, " ").trim().slice(0, n)

// "mohamed ali el bili" becomes "Mohamed B."
export const shortName = (v: string) => {
  const w = v.split(/\s+/).filter(Boolean), up = (s: string) => { const [a, ...r] = [...s]; return a.toLocaleUpperCase("fr") + r.join("") }
  if (!w.length) return ""
  const last = w.length > 1 ? [...w[w.length - 1].replace(/^ال(?=..)/, "").replace(/[^\p{L}]/gu, "")][0] : ""
  return up([...w[0]].slice(0, 24).join("")) + (last ? ` ${last.toLocaleUpperCase("fr")}.` : "")
}
// Links, phone numbers, emails and insults do not appear by themselves
const BAD = /\b(fuck\w*|shit\w*|bitch\w*|asshole|cunt|nigg\w+|fagg?ot\w*|putes?|putain|salopes?|salauds?|connards?|connasses?|encul\w+|niqu\w+|nique|merde\w*|zeb+i?|zamel|zaml?a|9a7ba|97ab|qa7ba|kahba|lkahba|l9a7ba|t7an|tahan|9lawi|qlawi|tab+on|tabo+n)\b/iu
const BADAR = /(قحب|زامل|الزب|زبي|طبون|القلاوي|نيك|شرموط|كلب ابن|ولد القح|طحان)/u
export const holds = (t: string) => {
  const d = t.replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x660))
  return /https?:|www\.|\b[\w-]+\.(com|net|org|ma|fr|io|ru|xyz|shop|info|me|ly)\b|@[\w.]{3,}/i.test(d) || /(?:\d[\s().-]*){8,}/.test(d) || BAD.test(d) || BADAR.test(d.replace(/[\u064b-\u0652\u0640]/g, "")) || !/\p{L}{2,}/u.test(d)
}

export default async (req: Request, context: any) => {
  const s = store(), url = new URL(req.url)
  if (req.method === "GET") {
    const p = context.params ?? {}
    if (p.id) {
      if (!/^[\w-]{10,60}$/.test(p.id) || !/^[1-3]$/.test(p.n) || !(ALL_PHOTOS || PHOTOS_OK.includes(p.id)) || !(await s.getMetadata("r/" + p.id))) return new Response("Not found", { status: 404 })
      const b = await s.get(`p/${p.id}/${p.n}`, { type: "arrayBuffer" })
      return b ? new Response(b, { headers: { "content-type": "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" } }) : new Response("Not found", { status: 404 })
    }
    const { blobs } = await s.list({ prefix: "r/" })
    const all = await Promise.all(blobs.map(b => b.key).sort().slice(0, SHOWN).map(k => s.get(k, { type: "json" }).catch(() => null)))
    // Kept for a minute, so a busy day costs little
    return json(all.filter(Boolean).map((r: any) => ({ s: r.s, t: r.t, n: r.n, p: ALL_PHOTOS || PHOTOS_OK.includes(r.id) ? Array.from({ length: r.photos || 0 }, (_, i) => `/api/reviews/${r.id}/${i + 1}`) : [] })), 200, { "cache-control": "public, max-age=0, must-revalidate", "netlify-cdn-cache-control": "public, max-age=60" })
  }
  const from = req.headers.get("origin")
  if (from && new URL(from).host !== url.host) return json({ error: "origin" }, 403)
  if (+(req.headers.get("content-length") || 0) > 4_400_000) return json({ error: "size" }, 413)
  let f: FormData
  try { f = await req.formData() } catch { return json({ error: "form" }, 400) }
  if (f.get("bot-field")) return json({ shown: false })
  const stars = Number(f.get("stars")), t = clean(f.get("review"), 1000), full = clean(f.get("name"), 80), name = shortName(full)
  if (![1, 2, 3, 4, 5].includes(stars) || t.length < 2 || !name) return json({ error: "fields" }, 400)
  if (f.get("may_we_show_it") !== "yes" || holds(t) || holds(full)) return json({ shown: false })
  // The same connection can show three reviews a day
  const day = new Date().toISOString().slice(0, 10), who = createHash("sha256").update(day + (context.ip || "") + url.host).digest("hex").slice(0, 24)
  let slot = false
  for (let i = 1; i <= PER_DAY && !slot; i++) slot = !!(await s.set(`day/${day}/${who}/${i}`, "1", { onlyIfNew: true })).modified
  if (!slot) return json({ shown: false })
  const id = String(9999999999999 - Date.now()) + "-" + randomUUID().slice(0, 8)
  let photos = 0
  for (const k of ["photo1", "photo2", "photo3"]) {
    const v = f.get(k)
    if (!v || typeof v === "string" || v.size > 2_500_000) continue
    const a = await v.arrayBuffer(), h = new Uint8Array(a, 0, Math.min(3, a.byteLength))
    if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) await s.set(`p/${id}/${++photos}`, a)
  }
  await s.setJSON("r/" + id, { id, s: stars, t, n: name, photos, at: new Date().toISOString() })
  return json({ shown: true, id, photos, n: name })
}

export const config = { path: ["/api/reviews", "/api/reviews/:id/:n"], method: ["GET", "POST"], rateLimit: { windowSize: 60, windowLimit: 60, aggregateBy: ["ip", "domain"] } }
