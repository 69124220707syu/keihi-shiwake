// 経費かんたん仕分け：レシート読み取りサーバー（Cloudflare Worker）
// アプリから画像を受け取り、Claude に読み取らせて JSON を返します。
// APIキーはこのサーバーの中だけにあり、アプリ（スマホ）には渡りません。
//
// 必要な設定（wrangler secret / vars）
//   ANTHROPIC_API_KEY : Claude API のキー（secret）
//   ACCESS_CODES      : 使う人に配る合言葉。カンマ区切りで複数可（secret）例 "tanaka-7f3k,suzuki-9q2m"
//   ALLOWED_ORIGIN    : アプリの公開URL（例 https://yourname.github.io）
//   MODEL             : 使うモデル（省略時 claude-opus-5-5）
import Anthropic from "@anthropic-ai/sdk";

const MAX_IMAGE_B64 = 7_000_000; // 約5MB

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["date", "vendor", "amount", "amount8", "invoice", "biz", "account", "memo", "confidence", "reason"],
  properties: {
    date: { type: "string", description: "YYYY-MM-DD" },
    vendor: { type: "string" },
    amount: { type: "integer", description: "税込合計" },
    amount8: { type: "integer", description: "8%対象の税込額。なければ0" },
    invoice: { type: "string", description: "T+13桁。なければ空文字" },
    biz: { type: "string" },
    account: { type: "string" },
    memo: { type: "string" },
    confidence: { type: "string", enum: ["high", "mid", "low"] },
    reason: { type: "string" },
  },
};

function cors(env, req) {
  const origin = req.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    "access-control-allow-origin": allowed.includes(origin) ? origin : allowed[0] || "null",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-access-code",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}
const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json; charset=utf-8" } });

const clip = (s, n) => String(s ?? "").slice(0, n);

function buildPrompt(bizs, year) {
  const list = bizs
    .map((b) => `- "${b.id}"：${b.name}（${b.kind}）${b.hint ? "。よくある支払い：" + b.hint : ""}\n  勘定科目：${b.accounts.join("、")}`)
    .join("\n");
  return `添付画像はレシート・領収書・請求書・ネット購入明細のどれかです。日本の経理担当として読み取ってください。
持ち主は次の事業を営んでいます。どの事業の支払いか、または私的な支払い（"pv"）かを判断してください。
${list}
- "pv"：プライベート（食料品・日用品・衣料品など明らかに私的なもの）　勘定科目：プライベート（経費にしない）

- account は、選んだ事業の勘定科目一覧から必ず1つ選ぶ
- 判断がつかなければ最も可能性の高いものを選び、confidence を "low" にする
- 和暦は西暦に直す。年が読めない場合は ${year} 年とする
- 読めない金額は0、memo は20字以内、reason（判断理由）は30字以内`;
}

export default {
  async fetch(req, env) {
    const h = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== "/read") return json({ error: "not_found" }, 404, h);

    // 合言葉の確認
    const codes = (env.ACCESS_CODES || "").split(",").map((s) => s.trim()).filter(Boolean);
    const code = req.headers.get("x-access-code") || "";
    if (!codes.length || !codes.includes(code)) return json({ error: "unauthorized" }, 401, h);

    let body;
    try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400, h); }
    const image = String(body.image || "");
    const mediaType = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(body.mediaType) ? body.mediaType : "image/jpeg";
    if (!image || image.length > MAX_IMAGE_B64) return json({ error: "bad_image" }, 400, h);

    const bizs = (Array.isArray(body.bizs) ? body.bizs : []).slice(0, 6).map((b) => ({
      id: clip(b.id, 40),
      name: clip(b.name, 40),
      kind: clip(b.kind, 20),
      hint: clip(b.hint, 200),
      accounts: (Array.isArray(b.accounts) ? b.accounts : []).slice(0, 40).map((a) => clip(a, 20)),
    }));
    const year = Number(body.year) || new Date().getFullYear();

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    try {
      const res = await client.beta.messages.create({
        model: env.MODEL || "claude-opus-5-5",
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
            { type: "text", text: buildPrompt(bizs, year) },
          ],
        }],
      });
      if (res.stop_reason === "refusal") return json({ error: "refused" }, 422, h);
      const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      return json(JSON.parse(text), 200, h);
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) return json({ error: "busy" }, 429, h);
      if (e instanceof Anthropic.APIError) return json({ error: "upstream", status: e.status }, 502, h);
      return json({ error: "failed" }, 500, h);
    }
  },
};
