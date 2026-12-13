export async function onRequest(context) {
  const { request, env } = context;
  const token = env.GITHUB_TOKEN;
  if (!token) return Response.json({ error: "لوحة التشغيل غير مفعّلة بعد: أضف GITHUB_TOKEN إلى Cloudflare Pages Environment Variables." }, { status: 503 });

  const headers = {
    Authorization: `Bearer ${token}`,
    "User-Agent": "LUMORA-Load-Test/1.0",
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  const base = "https://api.github.com/repos/abdellahjoka-dev/LUMORA";
  try {
    if (request.method === "POST") {
      const body = await request.json();
      const vus = Number(body.maxVus);
      if (!Number.isInteger(vus) || vus < 1 || vus > 100) {
        return Response.json({ error: "اختر عدداً صحيحاً بين 1 و100 في هذه المرحلة." }, { status: 400 });
      }
      const res = await fetch(base + "/actions/workflows/lumora-load-test.yml/dispatches", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { max_vus: String(vus) } })
      });
      if (!res.ok) return Response.json({ error: "تعذر بدء الاختبار من GitHub Actions.", detail: await res.text() }, { status: 502 });
      return Response.json({ ok: true, message: "تم إرسال طلب بدء الاختبار.", maxVus: vus }, { status: 202 });
    }
    if (request.method === "GET") {
      const res = await fetch(base + "/actions/workflows/lumora-load-test.yml/runs?per_page=5", { headers });
      if (!res.ok) return Response.json({ error: "تعذر قراءة حالة الاختبار." }, { status: 502 });
      const data = await res.json();
      const runs = (data.workflow_runs || []).map(r => ({
        id: r.id, status: r.status, conclusion: r.conclusion,
        created_at: r.created_at, updated_at: r.updated_at,
        html_url: r.html_url, run_number: r.run_number
      }));
      return Response.json({ ok: true, runs });
    }
    return new Response("Method Not Allowed", { status: 405 });
  } catch (e) {
    return Response.json({ error: "حدث خطأ في الاتصال بخدمة الاختبار.", detail: String(e) }, { status: 500 });
  }
}